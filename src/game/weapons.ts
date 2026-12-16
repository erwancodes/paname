// Weapons: hitscan guns, shotgun pellets, rockets, fists. Shared by the player and NPCs.
import * as THREE from 'three';
import { raycast, Mat, type RayHit } from '../world/colliders';
import { groundY, inWater, RIVER } from '../world/layout';
import { clamp, rand } from '../util';
import type { Game } from './game';
import type { Ped } from './peds';
import { rayHuman } from './peds';
import type { Vehicle } from './vehicles';
import type { Human, WeaponKind } from './humans';
import type { Remote } from './net';

export interface WeaponDef {
  name: string;
  dmg: number;
  rate: number;
  clip: number;
  range: number;
  spread: number;
  pellets: number;
  auto: boolean;
  sound: 'pistol' | 'smg' | 'shotgun' | 'rocket' | null;
  maxAmmo: number;
}

export const WEAPONS: WeaponDef[] = [
  { name: 'Poings', dmg: 15, rate: 0.45, clip: 0, range: 1.7, spread: 0, pellets: 1, auto: false, sound: null, maxAmmo: 0 },
  { name: 'Pistolet', dmg: 34, rate: 0.26, clip: 12, range: 140, spread: 0.006, pellets: 1, auto: false, sound: 'pistol', maxAmmo: 240 },
  { name: 'Uzi', dmg: 22, rate: 0.075, clip: 30, range: 110, spread: 0.022, pellets: 1, auto: true, sound: 'smg', maxAmmo: 600 },
  { name: 'Fusil à pompe', dmg: 18, rate: 0.9, clip: 6, range: 60, spread: 0.065, pellets: 9, auto: false, sound: 'shotgun', maxAmmo: 96 },
  { name: 'Lance-roquettes', dmg: 0, rate: 1.4, clip: 1, range: 400, spread: 0, pellets: 1, auto: false, sound: 'rocket', maxAmmo: 20 },
];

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

export class Weapons {
  rockets: Rocket[] = [];
  private rocketGeo: THREE.BufferGeometry;
  private rocketMat: THREE.MeshStandardMaterial;
  private flameMat: THREE.MeshBasicMaterial;
  constructor(private g: Game) {
    const body = new THREE.CylinderGeometry(0.055, 0.055, 0.7, 8);
    body.rotateX(Math.PI / 2);
    this.rocketGeo = body;
    this.rocketMat = new THREE.MeshStandardMaterial({ color: 0x4a5040, roughness: 0.5, metalness: 0.4 });
    this.flameMat = new THREE.MeshBasicMaterial({ color: 0xffc070, toneMapped: false });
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
    g.fx.muzzle(m.x, m.y, m.z, kind === 3 ? 1.5 : kind === 2 ? 0.85 : 1);
    g.fx.flash(m.x, m.y, m.z, kind === 3 ? 5 : 3, 0.06, 0xffb060, kind === 3 ? 16 : 12);
    g.noise(m.x, m.z, kind === 4 ? 60 : 45, byPlayer);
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

  /** What the crosshair points at (ignores the player). */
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
    return { x: cx + dx * t, y: cy + dy * t, z: cz + dz * t, t };
  }

  /** NPC shoots at a target point with accuracy based on distance and target speed. */
  npcFire(p: Ped, kind: WeaponKind, tx: number, ty: number, tz: number, d: number) {
    const g = this.g;
    const h = p.h;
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
    // deliberately miss often so firefights last
    const miss = Math.random() > p.accuracy * (1 - clamp(d / 70, 0, 0.7));
    const e = miss ? err * 2.5 + 0.025 : err * 0.4;
    for (let i = 0; i < def.pellets; i++) {
      const s = e + def.spread;
      const ddx = D.x + rand(-s, s),
        ddy = D.y + rand(-s, s) * 0.7,
        ddz = D.z + rand(-s, s);
      const l = Math.hypot(ddx, ddy, ddz);
      this.shoot(MUZ.x, MUZ.y, MUZ.z, ddx / l, ddy / l, ddz / l, def.range, def.dmg * 0.55, false, h, MUZ, i < 2);
    }
    this.bang(kind, MUZ, false);
    p.shots = (p.shots + 1) & 15;
  }

  /** Looks and sounds of a shot fired by an NPC another player's game simulates (no damage here). */
  npcShotFx(h: Human, kind: WeaponKind) {
    const g = this.g;
    g.peds.renderer.muzzle(h, MUZ);
    h.recoil = 1;
    this.bang(kind, MUZ, false);
    if (kind === 4) return;
    const cp = Math.cos(h.aimPitch);
    const L = 40;
    g.fx.tracer(MUZ.x, MUZ.y, MUZ.z, MUZ.x + Math.sin(h.yaw) * cp * L, MUZ.y + Math.sin(h.aimPitch) * L, MUZ.z + Math.cos(h.yaw) * cp * L, 1.2);
  }

  /** Melee punch from attacker towards its yaw. */
  punch(att: Human, byPlayer: boolean) {
    const g = this.g;
    att.punch = 1;
    const fx = Math.sin(att.yaw),
      fz = Math.cos(att.yaw);
    let best: Ped | null = null,
      bd = 1.9;
    for (const p of g.peds.list) {
      const h = p.h;
      if (h === att) continue;
      const dx = p.x - att.x,
        dz = p.z - att.z;
      const d = Math.hypot(dx, dz);
      if (d > bd || d < 0.01) continue;
      if ((dx * fx + dz * fz) / d < 0.45) continue;
      if (h.dead && d > 1.4) continue;
      best = p;
      bd = d;
    }
    if (!best) return false;
    const h = best.h;
    const y = h.dead ? h.py : h.y + 1.45;
    g.audio.punch({ x: best.x, y, z: best.z });
    if (h.dead) {
      h.kill(fx * 2, 1, fz * 2);
      return true;
    }
    g.peds.damage(best, WEAPONS[0].dmg + rand(0, 8), fx, 0.1, fz, best.x, y, best.z, byPlayer, false);
    if (!h.dead) {
      h.x += fx * 0.35;
      h.z += fz * 0.35;
      if (best.hp < 40 && Math.random() < 0.5) g.peds.kill(best, fx * 3, 1.5, fz * 3, byPlayer, 1);
    }
    return true;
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
