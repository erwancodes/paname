// Weapons: hitscan guns, shotgun pellets, rockets, fists / bat, thrown grenades and Molotovs (with the
// ground fires they leave). Shared by the player and NPCs.
import * as THREE from 'three';
import { raycast, Mat, type RayHit } from '../world/colliders';
import { groundY, inWater, RIVER } from '../world/layout';
import { clamp, rand } from '../util';
import type { Game } from './game';
import type { Ped } from './peds';
import { rayHuman } from './peds';
import type { Vehicle } from './vehicles';
import { gunGeo, type Human, type WeaponKind } from './humans';
import type { Remote } from './net';
import type { LoopSound } from '../audio';

export interface WeaponDef {
  name: string;
  dmg: number;
  rate: number;
  clip: number;
  range: number;
  spread: number;
  pellets: number;
  auto: boolean;
  sound: 'pistol' | 'smg' | 'shotgun' | 'rocket' | 'rifle' | 'sniper' | null;
  maxAmmo: number;
}

// index = weapon slot (WeaponKind); throwables hold 1 "in the clip", the rest in reserve
export const WEAPONS: WeaponDef[] = [
  { name: 'Poings', dmg: 15, rate: 0.45, clip: 0, range: 1.7, spread: 0, pellets: 1, auto: false, sound: null, maxAmmo: 0 },
  { name: 'Pistolet', dmg: 34, rate: 0.26, clip: 12, range: 140, spread: 0.006, pellets: 1, auto: false, sound: 'pistol', maxAmmo: 240 },
  { name: 'Uzi', dmg: 22, rate: 0.075, clip: 30, range: 110, spread: 0.022, pellets: 1, auto: true, sound: 'smg', maxAmmo: 600 },
  { name: 'Fusil à pompe', dmg: 18, rate: 0.9, clip: 6, range: 60, spread: 0.065, pellets: 9, auto: false, sound: 'shotgun', maxAmmo: 96 },
  { name: 'Lance-roquettes', dmg: 0, rate: 1.4, clip: 1, range: 400, spread: 0, pellets: 1, auto: false, sound: 'rocket', maxAmmo: 20 },
  { name: 'Batte', dmg: 42, rate: 0.62, clip: 0, range: 2.5, spread: 0, pellets: 1, auto: false, sound: null, maxAmmo: 0 },
  { name: "Fusil d'assaut", dmg: 26, rate: 0.1, clip: 30, range: 180, spread: 0.012, pellets: 1, auto: true, sound: 'rifle', maxAmmo: 450 },
  { name: 'Fusil de précision', dmg: 120, rate: 1.25, clip: 5, range: 500, spread: 0.0006, pellets: 1, auto: false, sound: 'sniper', maxAmmo: 60 },
  { name: 'Grenade', dmg: 0, rate: 0.85, clip: 1, range: 45, spread: 0, pellets: 1, auto: false, sound: null, maxAmmo: 12 },
  { name: 'Cocktail Molotov', dmg: 0, rate: 0.85, clip: 1, range: 45, spread: 0, pellets: 1, auto: false, sound: null, maxAmmo: 12 },
];

/** Melee (no ammo): fists and bat. */
export const isMelee = (k: number): k is 0 | 5 => k === 0 || k === 5;
/** Thrown by hand (grenade, Molotov). */
export const isThrowable = (k: number): k is 8 | 9 => k === 8 || k === 9;

const GRAV = 9.81;
const THROW_SPEED = 22; // max launch speed (≈ 49 m range at 45°)
const THROW_MAX = 16; // pooled projectiles in flight
const FIRE_MAX = 8; // pooled ground fires
const FIRE_R = 2.6; // ground fire radius (m)
const NADE_R = 0.06; // projectile collision radius

interface Throwable {
  on: boolean;
  kind: 8 | 9;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  fuse: number;
  rest: boolean;
  byPlayer: boolean;
  /** multiplayer: id of the remote player who threw it (0 = local player or one of our NPCs) */
  owner: number;
  rx: number;
  ry: number;
  spin: number;
  clinkT: number;
  age: number;
}

interface GroundFire {
  on: boolean;
  x: number;
  y: number;
  z: number;
  life: number;
  t: number;
  byPlayer: boolean;
  owner: number;
  sound: LoopSound | null;
  tickT: number;
  puffT: number;
  smokeT: number;
  lightT: number;
}

interface Rocket {
  mesh: THREE.Object3D;
  x: number;
  y: number;
  z: number;
  dx: number;
  dy: number;
  dz: number;
  life: number;
  byPlayer: boolean;
  skip: Vehicle | null;
  /** multiplayer: id of the remote player who fired it (0 = local) */
  owner: number;
  sound: { setPosition(p: { x: number; y: number; z: number }): void; dispose(): void } | null;
  smokeT: number;
}

export type HitKind = 'none' | 'world' | 'vehicle' | 'ped' | 'player' | 'remote' | 'heli' | 'ground' | 'water';
export interface ShotHit {
  kind: HitKind;
  t: number;
  x: number;
  y: number;
  z: number;
}

/** what a remote client draws where our bullet landed: 0 nothing, 1 dust, 2 blood, 3 sparks, 4 water */
const HIT_FX: Record<HitKind, number> = { none: 0, world: 1, ground: 1, vehicle: 3, heli: 3, ped: 2, player: 2, remote: 2, water: 4 };

const RH: RayHit = { t: 0, x: 0, y: 0, z: 0, nx: 0, ny: 0, nz: 0, mat: Mat.Stone };
const MUZ = new THREE.Vector3();
const D = new THREE.Vector3();
const VEL = new THREE.Vector3();
const TM = new THREE.Matrix4();
const TQ = new THREE.Quaternion();
const TE = new THREE.Euler();
const TP = new THREE.Vector3();
const TS = new THREE.Vector3(1, 1, 1);
const PREVIEW_N = 48;
const AIM = { x: 0, y: 0, z: 0, t: 0 };

/** Muzzle flash size per gun (also used by net.ts for other players' shots). */
export const muzzleSize = (k: number) => (k === 3 ? 1.5 : k === 7 ? 1.3 : k === 2 ? 0.85 : 1);

/**
 * Launch velocity from (ox,oy,oz) to land on (tx,ty,tz): a ~26° lob when it can, otherwise the
 * low arc at full speed, otherwise 45° (max range). Written into `out`.
 */
export function solveThrow(ox: number, oy: number, oz: number, tx: number, ty: number, tz: number, out: THREE.Vector3, vmax = THROW_SPEED) {
  const dx = tx - ox,
    dz = tz - oz,
    dy = ty - oy;
  const d = Math.max(0.5, Math.hypot(dx, dz));
  const hx = dx / d,
    hz = dz / d;
  const th0 = 0.45;
  const c0 = Math.cos(th0);
  const den = 2 * c0 * c0 * (d * Math.tan(th0) - dy);
  let v = den > 0 ? Math.sqrt((GRAV * d * d) / den) : Infinity;
  let th = th0;
  if (!(v <= vmax)) {
    v = vmax;
    const disc = v ** 4 - GRAV * (GRAV * d * d + 2 * dy * v * v);
    th = disc >= 0 ? Math.atan((v * v - Math.sqrt(disc)) / (GRAV * d)) : Math.PI / 4;
  }
  const ch = Math.cos(th) * v;
  return out.set(hx * ch, Math.sin(th) * v, hz * ch);
}

export class Weapons {
  rockets: Rocket[] = [];
  /** A Molotov fire just started at (x,z) (local throws and our NPCs' only): alert the fire brigade. */
  onGroundFire: ((x: number, z: number) => void) | null = null;
  private rocketGeo: THREE.BufferGeometry;
  private rocketMat: THREE.MeshStandardMaterial;
  private flameMat: THREE.MeshBasicMaterial;
  private throws: Throwable[] = [];
  private fires: GroundFire[] = [];
  /** in-flight grenades / bottles: one instanced mesh per kind (count = active, 0 = no draw call) */
  private throwMesh: Record<8 | 9, THREE.InstancedMesh>;
  private preview: THREE.Line;
  private previewPos: Float32Array;
  private previewOn = false;
  constructor(private g: Game) {
    const body = new THREE.CylinderGeometry(0.055, 0.055, 0.7, 8);
    body.rotateX(Math.PI / 2);
    this.rocketGeo = body;
    this.rocketMat = new THREE.MeshStandardMaterial({ color: 0x4a5040, roughness: 0.5, metalness: 0.4 });
    this.flameMat = new THREE.MeshBasicMaterial({ color: 0xffc070, toneMapped: false });
    // pools
    for (let i = 0; i < THROW_MAX; i++)
      this.throws.push({ on: false, kind: 8, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, fuse: 0, rest: false, byPlayer: false, owner: 0, rx: 0, ry: 0, spin: 0, clinkT: 0, age: 0 });
    for (let i = 0; i < FIRE_MAX; i++)
      this.fires.push({ on: false, x: 0, y: 0, z: 0, life: 0, t: 0, byPlayer: false, owner: 0, sound: null, tickT: 0, puffT: 0, smokeT: 0, lightT: 0 });
    const propMat = new THREE.MeshStandardMaterial({ roughness: 0.5, metalness: 0.1, vertexColors: true });
    const mk = (k: 8 | 9) => {
      const geo = gunGeo(k);
      geo.center(); // spin around the middle, not the grip
      const m = new THREE.InstancedMesh(geo, propMat, THROW_MAX);
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      m.frustumCulled = false;
      m.castShadow = true;
      m.count = 0;
      g.scene.add(m);
      return m;
    };
    this.throwMesh = { 8: mk(8), 9: mk(9) };
    // throw arc preview (one line, drawn only while aiming a throwable)
    this.previewPos = new Float32Array(PREVIEW_N * 3);
    const pg = new THREE.BufferGeometry();
    pg.setAttribute('position', new THREE.BufferAttribute(this.previewPos, 3).setUsage(THREE.DynamicDrawUsage));
    this.preview = new THREE.Line(pg, new THREE.LineBasicMaterial({ color: 0xffe6b0, transparent: true, opacity: 0.55, depthWrite: false }));
    this.preview.frustumCulled = false;
    this.preview.visible = false;
    this.preview.renderOrder = 5;
    g.scene.add(this.preview);
  }

  /** Fire one hitscan ray and apply its effects. Returns what was hit. */
  shoot(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, range: number, dmg: number, byPlayer: boolean, shooter: Human | null, tracerFrom: THREE.Vector3 | null, tracer = true): ShotHit {
    const g = this.g;
    let best: ShotHit = { kind: 'none', t: range, x: 0, y: 0, z: 0 };
    // world
    const wh = raycast(ox, oy, oz, dx, dy, dz, range, RH);
    if (wh && wh.t < best.t) best = { kind: 'world', t: wh.t, x: wh.x, y: wh.y, z: wh.z };
    // ground / water
    if (dy < -1e-4) {
      let t = (0.05 - oy) / dy;
      if (t > 0 && t < best.t) {
        const gx = ox + dx * t,
          gz = oz + dz * t;
        const gy = groundY(gx, gz);
        if (gy < -1) {
          t = (RIVER.water - oy) / dy;
          if (t > 0 && t < best.t) best = { kind: 'water', t, x: ox + dx * t, y: RIVER.water, z: oz + dz * t };
        } else {
          t = (gy - oy) / dy;
          if (t > 0 && t < best.t) best = { kind: 'ground', t, x: ox + dx * t, y: gy, z: oz + dz * t };
        }
      }
    }
    // vehicles
    const skipV = shooter === g.player.h && g.player.inCar ? g.player.inCar : null;
    const vh = g.vehicles.raycast(ox, oy, oz, dx, dy, dz, best.t, skipV);
    let hitV: Vehicle | null = null;
    if (vh && vh.t < best.t) {
      best = { kind: 'vehicle', t: vh.t, x: ox + dx * vh.t, y: oy + dy * vh.t, z: oz + dz * vh.t };
      hitV = vh.v;
    }
    // peds
    const ph = g.peds.raycast(ox, oy, oz, dx, dy, dz, best.t, shooter);
    let hitP: Ped | null = null,
      head = false;
    if (ph && ph.t < best.t) {
      best = { kind: 'ped', t: ph.t, x: ox + dx * ph.t, y: oy + dy * ph.t, z: oz + dz * ph.t };
      hitP = ph.p;
      head = ph.head;
    }
    // player
    const pl = g.player;
    if (shooter !== pl.h && !pl.inCar && pl.h.visible) {
      const r = rayHuman(pl.h, ox, oy, oz, dx, dy, dz, best.t);
      if (r && r.t < best.t) {
        best = { kind: 'player', t: r.t, x: ox + dx * r.t, y: oy + dy * r.t, z: oz + dz * r.t };
        head = r.head;
      }
    }
    // other players (multiplayer): only our own bullets, the victim's client applies the damage
    let hitR: Remote | null = null;
    if (g.net.connected && (byPlayer || shooter)) {
      const r = g.net.ray(ox, oy, oz, dx, dy, dz, best.t);
      if (r && r.t < best.t) {
        best = { kind: 'remote', t: r.t, x: ox + dx * r.t, y: oy + dy * r.t, z: oz + dz * r.t };
        head = r.head;
        hitR = r.r;
      }
    }
    // helicopter
    const ht = g.police.heliRay(ox, oy, oz, dx, dy, dz, best.t);
    if (ht >= 0 && ht < best.t) best = { kind: 'heli', t: ht, x: ox + dx * ht, y: oy + dy * ht, z: oz + dz * ht };

    if (best.kind === 'none') best = { kind: 'none', t: range, x: ox + dx * range, y: oy + dy * range, z: oz + dz * range };
    const P = { x: best.x, y: best.y, z: best.z };
    switch (best.kind) {
      case 'world': {
        const m = wh!.mat;
        if (m === Mat.Metal) {
          g.fx.sparks(P.x, P.y, P.z, wh!.nx, wh!.ny, wh!.nz, 6);
          g.audio.impact('metal', P);
        } else if (m === Mat.Glass) {
          g.fx.sparks(P.x, P.y, P.z, wh!.nx, wh!.ny, wh!.nz, 3);
          g.audio.impact('glass', P);
        } else {
          g.fx.dust(P.x, P.y, P.z, wh!.nx, wh!.ny, wh!.nz, 5, m === Mat.Wood);
          if (Math.random() < 0.6) g.audio.impact('concrete', P);
        }
        g.fx.bulletHole(P.x + wh!.nx * 0.01, P.y + wh!.ny * 0.01, P.z + wh!.nz * 0.01, wh!.nx, wh!.ny, wh!.nz);
        break;
      }
      case 'ground':
        g.fx.dust(P.x, P.y, P.z, 0, 1, 0, 4);
        g.fx.bulletHole(P.x, P.y + 0.01, P.z, 0, 1, 0);
        if (Math.random() < 0.4) g.audio.impact('concrete', P);
        break;
      case 'water':
        g.fx.water(P.x, P.y, P.z, 6);
        g.audio.impact('water', P);
        break;
      case 'vehicle': {
        const v = hitV!;
        g.fx.sparks(P.x, P.y, P.z, -dx, -dy, -dz, 7);
        const high = P.y > v.y + v.spec.height * 0.58;
        if (high && !v.glassBroken) {
          v.breakGlass();
          g.audio.impact('glass', P);
        } else g.audio.impact('metal', P);
        v.damage(dmg * 1.1, byPlayer);
        if (v.proxyOf) {
          // a car another client simulates: its owner applies the damage
          if (byPlayer) {
            g.sync.hitCar(v, dmg * 1.1, high);
            pl.hitMark = 1;
          }
        } else if (v.driver === 'remote') {
          if (byPlayer) {
            g.net.carShot(v, dmg * 1.1, high, ox, oz);
            pl.hitMark = 1;
          }
        } else if (v === g.player.inCar) {
          if (Math.random() < (high ? 0.5 : 0.18)) pl.damage(dmg * 0.5, ox, oz, true);
        } else if (v.driver === 'ai' || v.driver === 'cop') {
          if (high && Math.random() < 0.22) {
            // driver shot dead: car rolls on
            g.fx.bloodSplat(P.x, P.y, P.z, -dx, -dy, -dz, 0.9);
            g.audio.scream(P, 'death');
            v.driver = 'none';
            v.inThrottle = 0;
            v.inBrake = 0;
            v.inSteer = rand(-0.4, 0.4);
            if (byPlayer) g.crime(2, v.x, v.z);
          } else if (v.driver === 'ai' && byPlayer) g.traffic.scare(v);
        }
        break;
      }
      case 'ped':
        g.peds.damage(hitP!, dmg, dx, dy, dz, P.x, P.y, P.z, byPlayer, head);
        if (byPlayer) pl.hitMark = 1;
        break;
      case 'player':
        g.fx.blood_(P.x, P.y, P.z, dx, dy, dz, 0.8);
        g.audio.impact('flesh', P);
        pl.damage(dmg * (head ? 1.6 : 1), ox, oz, true);
        break;
      case 'remote':
        g.fx.blood_(P.x, P.y, P.z, dx, dy, dz, head ? 1.4 : 0.8);
        g.audio.impact('flesh', P);
        g.net.hitPlayer(hitR!, dmg * (head ? 1.6 : 1), head, ox, oz, !byPlayer);
        if (byPlayer) pl.hitMark = 1;
        break;
      case 'heli':
        g.fx.sparks(P.x, P.y, P.z, -dx, -dy, -dz, 6);
        if (Math.random() < 0.5) g.audio.impact('metal', P);
        g.police.heliHit(dmg, byPlayer);
        break;
    }
    if (tracer && tracerFrom && (byPlayer ? Math.random() < 0.7 : Math.random() < 0.85)) {
      g.fx.tracer(tracerFrom.x, tracerFrom.y, tracerFrom.z, P.x, P.y, P.z, byPlayer ? 0.8 : 1.2);
    }
    return best;
  }

  /** Muzzle flash + sound + noise for a gun fired from `m`. */
  private bang(kind: WeaponKind, m: THREE.Vector3, byPlayer: boolean) {
    const g = this.g;
    const def = WEAPONS[kind];
    if (def.sound) g.audio.gunshot(def.sound, m, byPlayer);
    g.fx.muzzle(m.x, m.y, m.z, muzzleSize(kind));
    const big = kind === 3 || kind === 7;
    g.fx.flash(m.x, m.y, m.z, big ? 5 : 3, 0.06, 0xffb060, big ? 16 : 12);
    g.noise(m.x, m.z, kind === 4 || kind === 7 ? 60 : 45, byPlayer);
  }

  /**
   * Player fires: ray from the camera (origin c, dir d) finds the aim point; bullets leave the muzzle.
   * Returns false if it could not fire.
   */
  playerFire(kind: WeaponKind, muzzle: THREE.Vector3, cx: number, cy: number, cz: number, dx: number, dy: number, dz: number, spreadK = 1) {
    const g = this.g;
    const def = WEAPONS[kind];
    if (kind === 4) {
      // aim point first
      const aim = this.aimPoint(cx, cy, cz, dx, dy, dz, 300);
      D.set(aim.x - muzzle.x, aim.y - muzzle.y, aim.z - muzzle.z).normalize();
      this.fireRocket(muzzle.x, muzzle.y, muzzle.z, D.x, D.y, D.z, true, g.player.inCar);
      g.net.rocket(muzzle, D);
      this.bang(kind, muzzle, true);
      g.fx.smokePuff(muzzle.x - D.x * 1.2, muzzle.y, muzzle.z - D.z * 1.2, 0.4, 1.2, 0.5);
      return true;
    }
    const aim = this.aimPoint(cx, cy, cz, dx, dy, dz, def.range);
    D.set(aim.x - muzzle.x, aim.y - muzzle.y, aim.z - muzzle.z);
    let first: ShotHit | null = null;
    const len = D.length();
    if (len < 0.01) D.set(dx, dy, dz);
    else D.divideScalar(len);
    for (let i = 0; i < def.pellets; i++) {
      const s = def.spread * spreadK;
      const ddx = D.x + rand(-s, s),
        ddy = D.y + rand(-s, s),
        ddz = D.z + rand(-s, s);
      const l = Math.hypot(ddx, ddy, ddz);
      const hit = this.shoot(muzzle.x, muzzle.y, muzzle.z, ddx / l, ddy / l, ddz / l, def.range, def.dmg, true, g.player.h, muzzle, i < 3);
      if (i === 0) first = hit;
    }
    if (first) g.net.fire(kind, muzzle, first, HIT_FX[first.kind]);
    this.bang(kind, muzzle, true);
    return true;
  }

  /** What the crosshair points at (ignores the player). Shared result: read it before the next call. */
  aimPoint(cx: number, cy: number, cz: number, dx: number, dy: number, dz: number, range: number) {
    const g = this.g;
    let t = range;
    const wh = raycast(cx, cy, cz, dx, dy, dz, t, RH);
    if (wh) t = wh.t;
    if (dy < -1e-4) {
      const tg = (0.1 - cy) / dy;
      if (tg > 0 && tg < t) t = tg;
    }
    const vh = g.vehicles.raycast(cx, cy, cz, dx, dy, dz, t, g.player.inCar);
    if (vh) t = vh.t;
    const ph = g.peds.raycast(cx, cy, cz, dx, dy, dz, t, g.player.h);
    if (ph) t = ph.t;
    // other players: without this the bullet flies past them towards the wall behind
    if (g.net.connected) {
      const rr = g.net.ray(cx, cy, cz, dx, dy, dz, t);
      if (rr) t = rr.t;
    }
    const ht = g.police.heliRay(cx, cy, cz, dx, dy, dz, t);
    if (ht >= 0) t = ht;
    // never aim behind the muzzle
    t = Math.max(t, 2.5);
    AIM.x = cx + dx * t;
    AIM.y = cy + dy * t;
    AIM.z = cz + dz * t;
    AIM.t = t;
    return AIM;
  }


  /** NPC attacks a target point: guns (accuracy from distance and target speed), bat swing or a lobbed grenade / Molotov. */
  npcFire(p: Ped, kind: WeaponKind, tx: number, ty: number, tz: number, d: number) {
    const g = this.g;
    const h = p.h;
    if (isMelee(kind)) {
      this.npcSwing(p, kind, d);
      p.shots = (p.shots + 1) & 15;
      return;
    }
    if (isThrowable(kind)) {
      // lob it at the target's feet, a bit short or long
      this.handOrigin(h, MUZ);
      const miss = (1 - p.accuracy) * 4 + d * 0.04;
      const gx = tx + rand(-miss, miss),
        gz = tz + rand(-miss, miss);
      const gy = groundY(gx, gz);
      solveThrow(MUZ.x, MUZ.y, MUZ.z, gx, gy > -1 ? gy : ty - 1.1, gz, VEL);
      h.punch = 1;
      this.throwProjectile(kind, MUZ.x, MUZ.y, MUZ.z, VEL.x, VEL.y, VEL.z, false, 0);
      g.net.throwable(kind, MUZ, VEL, true);
      g.audio.throwWhoosh(MUZ);
      p.shots = (p.shots + 1) & 15;
      return;
    }
    g.peds.renderer.muzzle(h, MUZ);
    h.recoil = 1;
    if (kind === 4) {
      D.set(tx - MUZ.x, ty - MUZ.y, tz - MUZ.z).normalize();
      this.fireRocket(MUZ.x, MUZ.y, MUZ.z, D.x, D.y, D.z, false, null);
      this.bang(kind, MUZ, false);
      p.shots = (p.shots + 1) & 15;
      return;
    }
    const def = WEAPONS[kind];
    const pl = g.player;
    const moving = clamp((p.target ? g.net.speedOf(p.target) : pl.speed) / 8, 0, 1.5);
    const err = (1 - p.accuracy) * 0.06 + moving * 0.03 + d * 0.0009;
    D.set(tx - MUZ.x, ty - MUZ.y, tz - MUZ.z).normalize();
    // deliberately miss often so firefights last (the sniper misses less at range: it is its job)
    const far = kind === 7 ? clamp(d / 200, 0, 0.5) : clamp(d / 70, 0, 0.7);
    const miss = Math.random() > p.accuracy * (1 - far);
    const e = miss ? err * 2.5 + 0.025 : err * 0.4;
    for (let i = 0; i < def.pellets; i++) {
      const s = e + def.spread;
      const ddx = D.x + rand(-s, s),
        ddy = D.y + rand(-s, s) * 0.7,
        ddz = D.z + rand(-s, s);
      const l = Math.hypot(ddx, ddy, ddz);
      this.shoot(MUZ.x, MUZ.y, MUZ.z, ddx / l, ddy / l, ddz / l, def.range, def.dmg * (kind === 7 ? 0.45 : 0.55), false, h, MUZ, i < 2);
    }
    this.bang(kind, MUZ, false);
    p.shots = (p.shots + 1) & 15;
  }

  /** NPC melee (fists / bat) on its target, if it is close enough. */
  private npcSwing(p: Ped, kind: WeaponKind, d: number) {
    const g = this.g;
    const h = p.h;
    const bat = kind === 5;
    h.punch = 1;
    if (bat) g.audio.batSwing({ x: h.x, y: h.y + 1.3, z: h.z });
    if (d > (bat ? 2.6 : 1.9)) return;
    const dmg = bat ? rand(24, 32) : rand(8, 14);
    const fx = Math.sin(h.yaw),
      fz = Math.cos(h.yaw);
    if (p.target === 0) {
      const pl = g.player;
      if (pl.dead || pl.inCar) return;
      const P = { x: pl.x, y: pl.y + 1.4, z: pl.z };
      if (bat) g.audio.batHit(P);
      else g.audio.punch(P);
      pl.damage(dmg, h.x, h.z, false);
      if (bat) {
        pl.kvx += fx * 4;
        pl.kvz += fz * 4;
        g.fx.shake = Math.max(g.fx.shake, 0.25);
      }
    } else {
      const r = g.net.remotes.get(p.target);
      if (!r || r.h.dead || r.inCar) return;
      const P = { x: r.h.x, y: r.h.y + 1.4, z: r.h.z };
      if (bat) g.audio.batHit(P);
      else g.audio.punch(P);
      g.net.hitPlayer(r, dmg, false, h.x, h.z, true);
    }
  }

  /** Looks and sounds of a shot / swing / throw by an NPC another player's game simulates (no damage here). */
  npcShotFx(h: Human, kind: WeaponKind) {
    const g = this.g;
    if (isMelee(kind)) {
      h.punch = 1;
      if (kind === 5) g.audio.batSwing({ x: h.x, y: h.y + 1.3, z: h.z });
      return;
    }
    // the projectile itself arrives as a net 'g' message
    if (isThrowable(kind)) {
      h.punch = 1;
      return;
    }
    g.peds.renderer.muzzle(h, MUZ);
    h.recoil = 1;
    this.bang(kind, MUZ, false);
    if (kind === 4) return;
    const cp = Math.cos(h.aimPitch);
    const L = 40;
    g.fx.tracer(MUZ.x, MUZ.y, MUZ.z, MUZ.x + Math.sin(h.yaw) * cp * L, MUZ.y + Math.sin(h.aimPitch) * L, MUZ.z + Math.cos(h.yaw) * cp * L, 1.2);
  }

  /** Melee hit (fists, or the bat when kind = 5) from attacker towards its yaw. */
  punch(att: Human, byPlayer: boolean, kind: WeaponKind = 0) {
    const g = this.g;
    const bat = kind === 5;
    att.punch = 1;
    if (bat) g.audio.batSwing({ x: att.x, y: att.y + 1.3, z: att.z });
    const fx = Math.sin(att.yaw),
      fz = Math.cos(att.yaw);
    let best: Ped | null = null,
      bd = bat ? WEAPONS[5].range : 1.9;
    for (const p of g.peds.list) {
      const h = p.h;
      if (h === att) continue;
      const dx = p.x - att.x,
        dz = p.z - att.z;
      const d = Math.hypot(dx, dz);
      if (d > bd || d < 0.01) continue;
      if ((dx * fx + dz * fz) / d < (bat ? 0.35 : 0.45)) continue;
      if (h.dead && d > 1.4) continue;
      best = p;
      bd = d;
    }
    if (!best) return false;
    const h = best.h;
    const y = h.dead ? h.py : h.y + 1.45;
    if (bat) g.audio.batHit({ x: best.x, y, z: best.z });
    else g.audio.punch({ x: best.x, y, z: best.z });
    if (h.dead) {
      const k = bat ? 4 : 2;
      h.kill(fx * k, bat ? 2 : 1, fz * k);
      return true;
    }
    const dmg = bat ? WEAPONS[5].dmg + rand(0, 10) : WEAPONS[0].dmg + rand(0, 8);
    g.peds.damage(best, dmg, fx, 0.1, fz, best.x, y, best.z, byPlayer, false);
    if (!h.dead) {
      const push = bat ? 0.8 : 0.35;
      h.x += fx * push;
      h.z += fz * push;
      if (bat ? best.hp < 60 && Math.random() < 0.6 : best.hp < 40 && Math.random() < 0.5) {
        const k = bat ? 7 : 3;
        g.peds.kill(best, fx * k, bat ? 2.5 : 1.5, fz * k, byPlayer, bat ? 3 : 1);
      }
    }
    return true;
  }

  // ------------------------------------------------------------------ thrown weapons

  /** Where a thrown object leaves the hand (above the right shoulder). */
  private handOrigin(h: Human, out: THREE.Vector3) {
    const s = Math.sin(h.yaw),
      c = Math.cos(h.yaw);
    return out.set(h.x + s * 0.3 - c * 0.28, h.y + 1.75, h.z + c * 0.3 + s * 0.28);
  }

  /** Player throws a grenade / Molotov, lobbed so it lands where the crosshair points. */
  playerThrow(kind: 8 | 9, cx: number, cy: number, cz: number, dx: number, dy: number, dz: number) {
    const g = this.g;
    const h = g.player.h;
    this.handOrigin(h, MUZ);
    const aim = this.aimPoint(cx, cy, cz, dx, dy, dz, WEAPONS[kind].range);
    solveThrow(MUZ.x, MUZ.y, MUZ.z, aim.x, aim.y, aim.z, VEL);
    this.throwProjectile(kind, MUZ.x, MUZ.y, MUZ.z, VEL.x, VEL.y, VEL.z, true, 0);
    g.net.throwable(kind, MUZ, VEL, false);
    h.punch = 1;
    g.audio.throwWhoosh(MUZ);
    return true;
  }

  /** Throw arc preview: call every frame while the player aims a grenade / Molotov (hidden otherwise). */
  aimThrow(cx: number, cy: number, cz: number, dx: number, dy: number, dz: number) {
    const h = this.g.player.h;
    this.handOrigin(h, MUZ);
    const aim = this.aimPoint(cx, cy, cz, dx, dy, dz, WEAPONS[8].range);
    solveThrow(MUZ.x, MUZ.y, MUZ.z, aim.x, aim.y, aim.z, VEL);
    const P = this.previewPos;
    const st = 0.045;
    let x = MUZ.x,
      y = MUZ.y,
      z = MUZ.z,
      vy = VEL.y;
    P[0] = x;
    P[1] = y;
    P[2] = z;
    let n = 1;
    for (; n < PREVIEW_N; n++) {
      vy -= GRAV * st;
      let nx = x + VEL.x * st,
        ny = y + vy * st,
        nz = z + VEL.z * st;
      const sx = nx - x,
        sy = ny - y,
        sz = nz - z;
      const L = Math.hypot(sx, sy, sz) || 1e-6;
      let stop = false;
      const wh = raycast(x, y, z, sx / L, sy / L, sz / L, L, RH);
      if (wh) {
        nx = wh.x;
        ny = wh.y;
        nz = wh.z;
        stop = true;
      }
      const gy = groundY(nx, nz);
      const floor = gy < -1 ? RIVER.water : gy;
      if (ny <= floor + 0.03) {
        ny = floor + 0.03;
        stop = true;
      }
      P[n * 3] = x = nx;
      P[n * 3 + 1] = y = ny;
      P[n * 3 + 2] = z = nz;
      if (stop) {
        n++;
        break;
      }
    }
    this.preview.geometry.setDrawRange(0, n);
    this.preview.geometry.attributes.position.needsUpdate = true;
    this.preview.visible = true;
    this.previewOn = true;
  }

  /**
   * Spawn a grenade / Molotov in flight. owner: id of the remote player who threw it, 0 = us or one of
   * our NPCs, -1 = an NPC simulated by another client.
   */
  throwProjectile(kind: 8 | 9, x: number, y: number, z: number, vx: number, vy: number, vz: number, byPlayer: boolean, owner = 0) {
    let T: Throwable | null = null;
    for (const t of this.throws)
      if (!t.on) {
        T = t;
        break;
      }
    if (!T) {
      // pool full: recycle the oldest
      T = this.throws[0];
      for (const t of this.throws) if (t.age > T.age) T = t;
    }
    T.on = true;
    T.kind = kind;
    T.x = x;
    T.y = y;
    T.z = z;
    T.vx = vx;
    T.vy = vy;
    T.vz = vz;
    T.fuse = kind === 8 ? 2.5 : 8;
    T.rest = false;
    T.byPlayer = byPlayer;
    T.owner = owner;
    T.rx = 0;
    T.ry = Math.atan2(vx, vz);
    T.spin = rand(9, 14);
    T.clinkT = 0;
    T.age = 0;
  }

  private stepThrows(dt: number) {
    let n8 = 0,
      n9 = 0;
    const m8 = this.throwMesh[8],
      m9 = this.throwMesh[9];
    for (const T of this.throws) {
      if (!T.on) continue;
      T.fuse -= dt;
      T.age += dt;
      T.clinkT -= dt;
      if (!T.rest) this.flyThrow(T, dt);
      if (!T.on) continue; // shattered
      if (T.fuse <= 0) {
        if (T.kind === 8) this.detonate(T);
        else this.shatter(T, T.x, T.y, T.z, null, 1);
        continue;
      }
      if (!T.rest) T.rx += T.spin * dt;
      TE.set(T.rx, T.ry, 0, 'YXZ');
      TQ.setFromEuler(TE);
      TP.set(T.x, T.y, T.z);
      TM.compose(TP, TQ, TS);
      if (T.kind === 8) m8.setMatrixAt(n8++, TM);
      else m9.setMatrixAt(n9++, TM);
    }
    if (n8 || m8.count) {
      m8.count = n8;
      m8.instanceMatrix.needsUpdate = true;
    }
    if (n9 || m9.count) {
      m9.count = n9;
      m9.instanceMatrix.needsUpdate = true;
    }
  }

  /** Move one projectile: gravity, then walls / cars / bodies / ground / water along the way. */
  private flyThrow(T: Throwable, dt: number) {
    const g = this.g;
    T.vy -= GRAV * dt;
    const sp = Math.hypot(T.vx, T.vy, T.vz);
    const step = sp * dt;
    if (step < 1e-6) return;
    const dx = T.vx / sp,
      dy = T.vy / sp,
      dz = T.vz / sp;
    let t = step,
      nx = 0,
      ny = 1,
      nz = 0;
    let hit = 0; // 1 solid, 2 car, 3 body, 4 ground, 5 water
    let hv: Vehicle | null = null;
    const wh = raycast(T.x, T.y, T.z, dx, dy, dz, step + NADE_R, RH);
    if (wh) {
      t = Math.max(0, wh.t - NADE_R);
      nx = wh.nx;
      ny = wh.ny;
      nz = wh.nz;
      hit = 1;
    }
    const vh = g.vehicles.raycast(T.x, T.y, T.z, dx, dy, dz, t + NADE_R);
    if (vh && vh.t - NADE_R < t) {
      t = Math.max(0, vh.t - NADE_R);
      hit = 2;
      hv = vh.v;
      if (dy < -0.6) {
        nx = 0;
        ny = 1;
        nz = 0;
      } else {
        const l = Math.hypot(dx, dz) || 1;
        nx = -dx / l;
        ny = 0;
        nz = -dz / l;
      }
    }
    // bottles break on people (not in the thrower's hand though)
    if (T.kind === 9 && T.age > 0.12) {
      const ph = g.peds.raycast(T.x, T.y, T.z, dx, dy, dz, t, T.byPlayer ? g.player.h : null);
      if (ph) {
        t = ph.t;
        hit = 3;
        hv = null;
      }
      const pl = g.player;
      if (!T.byPlayer && !pl.inCar && !pl.dead) {
        const pr = rayHuman(pl.h, T.x, T.y, T.z, dx, dy, dz, t);
        if (pr) {
          t = pr.t;
          hit = 3;
          hv = null;
        }
      }
      if (g.net.remotes.size) {
        const rr = g.net.ray(T.x, T.y, T.z, dx, dy, dz, t, Math.max(0, T.owner));
        if (rr) {
          t = rr.t;
          hit = 3;
          hv = null;
        }
      }
    }
    const px = T.x + dx * t,
      pz = T.z + dz * t;
    let py = T.y + dy * t;
    const gy = groundY(px, pz);
    if (gy < -1) {
      if (py <= RIVER.water) {
        hit = 5;
        py = RIVER.water;
      }
    } else if (py <= gy + NADE_R) {
      hit = 4;
      py = gy + NADE_R;
      nx = 0;
      ny = 1;
      nz = 0;
      hv = null;
    }
    T.x = px;
    T.y = py;
    T.z = pz;
    if (!hit) return;
    if (T.kind === 9) {
      this.shatter(T, px, py, pz, hv, hit === 1 || hit === 2 || hit === 4 ? ny : 0);
      return;
    }
    if (hit === 5) {
      // sinks and goes off under water
      g.fx.water(px, RIVER.water, pz, 8);
      g.audio.impact('water', T);
      T.rest = true;
      T.y = RIVER.water - 0.4;
      return;
    }
    // bounce: lose most of the normal speed, some of the tangential one
    const vn = T.vx * nx + T.vy * ny + T.vz * nz;
    if (vn < 0) {
      const tx = T.vx - vn * nx,
        ty = T.vy - vn * ny,
        tz = T.vz - vn * nz;
      T.vx = tx * 0.7 - 0.4 * vn * nx;
      T.vy = ty * 0.7 - 0.4 * vn * ny;
      T.vz = tz * 0.7 - 0.4 * vn * nz;
      T.spin *= 0.6;
      if (-vn > 1.5 && T.clinkT <= 0) {
        g.audio.grenadeBounce(T, -vn / 8);
        T.clinkT = 0.08;
      }
    }
    if (ny > 0.7 && Math.hypot(T.vx, T.vy, T.vz) < 1.2) {
      T.rest = true;
      T.vx = T.vy = T.vz = 0;
    }
  }

  /** Grenade goes off: every client flies every grenade, each one only hurts its own player (credited to the thrower). */
  private detonate(T: Throwable) {
    const g = this.g;
    T.on = false;
    g.net.blastBy = T.owner || -1;
    if (inWater(T.x, T.z) && T.y < RIVER.water + 0.5) {
      g.fx.water(T.x, RIVER.water, T.z, 30);
      g.audio.splash(T);
      g.explode(T.x, RIVER.water + 0.3, T.z, 0.6, T.byPlayer);
    } else g.explode(T.x, T.y + 0.25, T.z, 1, T.byPlayer);
    g.net.blastBy = 0;
    g.noise(T.x, T.z, 70, T.byPlayer);
  }

  /** Molotov breaks: flames burst out, the car it hit catches fire, a pool of fire is left behind. ny: up-facing of the surface hit. */
  private shatter(T: Throwable, x: number, y: number, z: number, hv: Vehicle | null, ny: number) {
    const g = this.g;
    T.on = false;
    const P = { x, y, z };
    g.audio.bottleBreak(P);
    // the fuel burns on what it hit if that is flat (roof, ledge), else it runs down to the ground
    const gy = groundY(x, z);
    const fy = ny > 0.7 && !hv ? y - NADE_R : gy;
    if (fy < -1 || (inWater(x, z) && y < RIVER.water + 0.6)) {
      g.fx.water(x, RIVER.water, z, 12);
      g.audio.splash(P);
      return;
    }
    g.fx.molotovBurst(x, y, z);
    if (hv) this.burnCar(hv, 2000, T.byPlayer);
    this.startFire(x, fy, z, T.byPlayer, T.owner);
    g.noise(x, z, 30, T.byPlayer);
  }

  /** A Molotov smashed on a car: set it alight, through whoever simulates it. */
  private burnCar(v: Vehicle, dmg: number, byPlayer: boolean) {
    const g = this.g;
    if (v.exploded || v.onFire) return;
    if (v.driver === 'remote') {
      if (byPlayer) g.net.carBurn(v, dmg);
    } else if (v.proxyOf) {
      if (byPlayer) g.sync.hitCar(v, dmg, false);
    } else v.damage(dmg, byPlayer);
  }

  private startFire(x: number, y: number, z: number, byPlayer: boolean, owner: number) {
    const g = this.g;
    let F: GroundFire | null = null;
    for (const f of this.fires)
      if (!f.on) {
        F = f;
        break;
      }
    if (!F) {
      // pool full: the one closest to burning out makes room
      F = this.fires[0];
      for (const f of this.fires) if (f.life - f.t < F.life - F.t) F = f;
      this.endFire(F);
    }
    F.on = true;
    F.x = x;
    F.y = y;
    F.z = z;
    F.life = rand(6.5, 8);
    F.t = 0;
    F.byPlayer = byPlayer;
    F.owner = owner;
    F.tickT = 0.1;
    F.puffT = 0;
    F.smokeT = 0;
    F.lightT = 0;
    F.sound = g.audio.ready ? g.audio.fire({ x, y: y + 0.5, z }) : null;
    g.fx.scorchMark(x, y, z, FIRE_R * 2.3);
    // the fire brigade only needs to hear about it once: from the client that threw it
    if (owner === 0) this.onGroundFire?.(x, z);
  }

  private endFire(F: GroundFire) {
    F.on = false;
    F.sound?.dispose();
    F.sound = null;
  }

  /** Water on the ground (fire hoses): ground fires within r die out fast. */
  douse(x: number, z: number, r: number, dt: number) {
    for (const F of this.fires) if (F.on && Math.hypot(F.x - x, F.z - z) < r) F.t = Math.max(F.t + dt * 4, F.life - 1.5);
  }

  private stepFires(dt: number) {
    const g = this.g;
    const cam = g.camera.position;
    for (const F of this.fires) {
      if (!F.on) continue;
      F.t += dt;
      const left = F.life - F.t;
      if (left <= 0) {
        this.endFire(F);
        continue;
      }
      // flare up, then die down at the end
      const k = clamp(left / 1.5, 0, 1) * (0.4 + 0.6 * clamp(F.t / 0.3, 0, 1));
      const r = FIRE_R * (0.5 + 0.5 * clamp(F.t / 0.4, 0, 1));
      if (left < 1.5) F.sound?.setVolume(k);
      const cd = Math.hypot(cam.x - F.x, cam.z - F.z);
      if (cd < 160) {
        F.puffT -= dt;
        for (let n = 0; F.puffT <= 0 && n < 4; n++) {
          F.puffT += cd < 60 ? 0.03 : 0.08;
          const a = rand(0, 6.28),
            rr = Math.sqrt(Math.random()) * r * 0.85;
          g.fx.firePuff(F.x + Math.cos(a) * rr, F.y + 0.1, F.z + Math.sin(a) * rr, rand(0.5, 0.95) * (0.35 + 0.65 * k));
        }
        if (F.puffT < 0) F.puffT = 0;
        F.smokeT -= dt;
        if (F.smokeT <= 0) {
          F.smokeT = 0.18;
          g.fx.smokePuff(F.x + rand(-r, r) * 0.5, F.y + 1.4, F.z + rand(-r, r) * 0.5, 0.85, 1.1 * k + 0.3, 2);
        }
        F.lightT -= dt;
        if (F.lightT <= 0 && cd < 70) {
          F.lightT = 0.28;
          g.fx.flash(F.x, F.y + 1, F.z, rand(10, 16) * k, 0.34, 0xff7a2a, 12);
        }
      }
      F.tickT -= dt;
      if (F.tickT <= 0) {
        F.tickT = 0.3;
        this.burn(F, r);
      }
    }
  }

  /** Damage tick of a ground fire: our player, the peds we simulate, cars standing in it. */
  private burn(F: GroundFire, r: number) {
    const g = this.g;
    const R2 = r * r;
    // our own player only: every client runs every fire
    const pl = g.player;
    if (!pl.dead && !pl.inCar && Math.abs(pl.y - F.y) < 1.6 && (pl.x - F.x) ** 2 + (pl.z - F.z) ** 2 < R2) {
      g.net.blastBy = F.owner || -1;
      pl.damage(7, F.x, F.z, false);
      g.net.blastBy = 0;
      g.fx.firePuff(pl.x, pl.y + 0.7, pl.z, 0.6);
    }
    for (const p of g.peds.list) {
      const h = p.h;
      if (h.dead || p.proxy) continue; // a proxy burns in its owner's game
      const dx = p.x - F.x,
        dz = p.z - F.z;
      if (dx * dx + dz * dz > R2 || Math.abs(h.y - F.y) > 1.6) continue;
      p.hp -= 10;
      g.fx.firePuff(p.x, h.y + 0.9, p.z, 0.7);
      if (p.hp <= 0) {
        const l = Math.hypot(dx, dz) || 1;
        g.peds.kill(p, (dx / l) * 2, 2, (dz / l) * 2, F.byPlayer, 2);
        continue;
      }
      g.peds.flee(p, F.x, F.z, 8);
      if (p.role !== 'civ' && !p.post) {
        if (F.byPlayer) p.target = 0;
        else if (F.owner > 0) p.target = F.owner;
      }
    }
    // cars parked in it catch fire after ~2 s (every client burns its own cars: all of them run the fire)
    const RC = r + 1.6;
    for (const v of g.vehicles.list) {
      if (v.exploded || v.onFire || v.proxyOf || v.driver === 'remote') continue;
      const dx = v.x - F.x,
        dz = v.z - F.z;
      if (dx * dx + dz * dz > RC * RC || Math.abs(v.y - F.y) > 2) continue;
      v.damage(160, F.byPlayer);
    }
  }

  fireRocket(x: number, y: number, z: number, dx: number, dy: number, dz: number, byPlayer: boolean, skip: Vehicle | null, owner = 0) {
    const g = this.g;
    const mesh = new THREE.Group();
    const b = new THREE.Mesh(this.rocketGeo, this.rocketMat);
    mesh.add(b);
    const fl = new THREE.Mesh(new THREE.SphereGeometry(0.09, 6, 4), this.flameMat);
    fl.position.z = -0.4;
    fl.scale.set(1, 1, 2.2);
    mesh.add(fl);
    mesh.position.set(x, y, z);
    mesh.lookAt(x + dx, y + dy, z + dz);
    g.scene.add(mesh);
    let sound: Rocket['sound'] = null;
    if (g.audio.ready) {
      const s = g.audio.rocketWhoosh();
      s.setPosition({ x, y, z });
      sound = s;
    }
    this.rockets.push({ mesh, x, y, z, dx, dy, dz, life: 6, byPlayer, skip, owner, sound, smokeT: 0 });
  }

  update(dt: number) {
    const g = this.g;
    this.stepThrows(dt);
    this.stepFires(dt);
    if (!this.previewOn) this.preview.visible = false;
    this.previewOn = false;
    const SPEED = 48;
    for (let i = this.rockets.length - 1; i >= 0; i--) {
      const r = this.rockets[i];
      r.life -= dt;
      const step = SPEED * dt;
      // slight gravity
      r.dy -= 0.25 * dt;
      const l = Math.hypot(r.dx, r.dy, r.dz);
      r.dx /= l;
      r.dy /= l;
      r.dz /= l;
      let t = step;
      let hit = false;
      const wh = raycast(r.x, r.y, r.z, r.dx, r.dy, r.dz, step, RH);
      if (wh) {
        t = wh.t;
        hit = true;
      }
      const vh = g.vehicles.raycast(r.x, r.y, r.z, r.dx, r.dy, r.dz, t, r.skip);
      if (vh) {
        t = vh.t;
        hit = true;
      }
      const ph = g.peds.raycast(r.x, r.y, r.z, r.dx, r.dy, r.dz, t, r.byPlayer ? g.player.h : null);
      if (ph) {
        t = ph.t;
        hit = true;
      }
      if (!r.byPlayer && !g.player.inCar) {
        const pr = rayHuman(g.player.h, r.x, r.y, r.z, r.dx, r.dy, r.dz, t);
        if (pr) {
          t = pr.t;
          hit = true;
        }
      }
      const ht = g.police.heliRay(r.x, r.y, r.z, r.dx, r.dy, r.dz, t);
      if (ht >= 0) {
        t = ht;
        hit = true;
      }
      // other players' bodies (every client flies every rocket, so they all blow up at the same place)
      if (g.net.remotes.size) {
        const rr = g.net.ray(r.x, r.y, r.z, r.dx, r.dy, r.dz, t, r.owner);
        if (rr) {
          t = rr.t;
          hit = true;
        }
      }
      const nx = r.x + r.dx * t,
        ny = r.y + r.dy * t,
        nz = r.z + r.dz * t;
      const gy = groundY(nx, nz);
      if (ny <= gy + 0.05) {
        hit = true;
      }
      r.x = nx;
      r.y = Math.max(ny, gy + 0.05);
      r.z = nz;
      r.mesh.position.set(r.x, r.y, r.z);
      r.mesh.lookAt(r.x + r.dx, r.y + r.dy, r.z + r.dz);
      r.sound?.setPosition(r);
      // trail
      r.smokeT -= dt;
      if (r.smokeT <= 0) {
        r.smokeT = 0.018;
        g.fx.smokePuff(r.x - r.dx * 0.5, r.y - r.dy * 0.5, r.z - r.dz * 0.5, 0.15, rand(0.35, 0.55), 0.3);
      }
      if (Math.random() < 0.5) g.fx.firePuff(r.x - r.dx * 0.45, r.y - r.dy * 0.45, r.z - r.dz * 0.45, 0.25);
      if (hit || r.life <= 0) {
        // the rocket exists on every client: each one only hurts its own player, credited to the shooter
        g.net.blastBy = r.owner || -1;
        if (inWater(r.x, r.z) && r.y < RIVER.water + 0.5) {
          g.fx.water(r.x, RIVER.water, r.z, 40);
          g.audio.splash(r);
          g.explode(r.x, RIVER.water + 0.3, r.z, 0.7, r.byPlayer);
        } else g.explode(r.x - r.dx * 0.3, r.y - r.dy * 0.3, r.z - r.dz * 0.3, 1.25, r.byPlayer);
        g.net.blastBy = 0;
        this.removeRocket(i);
      }
    }
  }

  private removeRocket(i: number) {
    const r = this.rockets[i];
    this.g.scene.remove(r.mesh);
    (r.mesh.children[1] as THREE.Mesh).geometry.dispose();
    r.sound?.dispose();
    this.rockets.splice(i, 1);
  }
}
