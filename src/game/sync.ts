// World sync: pedestrians, traffic, cop cars and the police helicopter shared between players.
//
// Each client simulates its own NPCs (the ones it spawned, near itself). Every 200 ms it sends the
// ones standing near another player along with its state message. The others draw them as
// "proxies": interpolated puppets with no AI. Hits on a proxy are sent to its owner ('wd'),
// who applies them; a kill is applied at once by the shooter (so it feels instant) and confirmed
// to the owner. A car taken by another player is handed over through its network key.
import * as THREE from 'three';
import type { Game } from './game';
import type { Ped, Role } from './peds';
import { CAR_KINDS, type Driver, type Vehicle } from './vehicles';
import type { Remote } from './net';
import type { WeaponKind } from './humans';
import { clamp, rand, raySphere } from '../util';
import { groundY } from '../world/layout';

const ROLES: Role[] = ['civ', 'cop', 'gang'];
const PTYPE: Partial<Record<Driver, number>> = { ai: 0, parked: 1, cop: 2, none: 3 };
const DRIVERS: Driver[] = ['ai', 'parked', 'cop', 'none'];
/** the owner sends what stands this close to another player */
const SEND_PED = 150,
  SEND_CAR = 220;
/** a receiver keeps proxies this close to itself */
const KEEP_PED = 200,
  KEEP_CAR = 260,
  KEEP_HELI = 700;
const MAX_PEDS = 90,
  MAX_CARS = 60;
/** world snapshots come every 200 ms: draw them this far behind */
const DELAY_MS = 330;
const MAX_EXTRAP_MS = 300;
const KEY = 1e6;

const r1 = (v: number) => Math.round(v * 10) / 10;
const r2 = (v: number) => Math.round(v * 100) / 100;
const r3 = (v: number) => Math.round(v * 1000) / 1000;
const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
function lerpAngle(a: number, b: number, k: number) {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return a + d * k;
}

interface PSnap {
  t: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  sp: number;
  ap: number;
  f: number;
}
interface PedProxy {
  p: Ped;
  owner: number;
  snaps: PSnap[];
  shots: number;
}
interface CSnap {
  t: number;
  x: number;
  y: number;
  z: number;
  h: number;
  vx: number;
  vz: number;
  st: number;
}
interface CarProxy {
  v: Vehicle;
  owner: number;
  snaps: CSnap[];
}
interface HSnap {
  t: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
}
type EngineSound = { setRpm(r: number): void; setThrottle(t: number): void; setPosition(p: { x: number; y: number; z: number }): void; setVolume(v: number): void; dispose(): void };
interface HeliProxy {
  owner: number;
  root: THREE.Object3D;
  rotor: THREE.Object3D | null;
  tail: THREE.Object3D | null;
  snaps: HSnap[];
  crashing: boolean;
  engine: EngineSound | null;
  x: number;
  y: number;
  z: number;
}

const VO = new THREE.Vector3(),
  VD = new THREE.Vector3(),
  VC = new THREE.Vector3();

function pick<T extends { t: number }>(s: T[], rt: number) {
  let a = s[0],
    b = s[0];
  for (let i = s.length - 1; i >= 0; i--) {
    if (s[i].t <= rt) {
      a = s[i];
      b = s[i + 1] ?? s[i];
      break;
    }
  }
  const k = a === b ? 0 : clamp((rt - a.t) / (b.t - a.t), 0, 1);
  const ext = a === b ? clamp(rt - a.t, 0, MAX_EXTRAP_MS) / 1000 : 0;
  return { a, b, k, ext };
}

export class Sync {
  private peds = new Map<number, PedProxy>();
  private cars = new Map<number, CarProxy>();
  private helis = new Map<number, HeliProxy>();
  /** keys we no longer draw (dead, taken, duplicate) → when */
  private ignore = new Map<number, number>();
  private ctr = 0;
  private pruneT = 0;
  /** owner of the helicopter the last heliRay hit (0 = none) */
  rayOwner = 0;

  constructor(private g: Game) {}

  // ------------------------------------------------------------------ keys
  private key() {
    this.ctr = (this.ctr % (KEY - 1)) + 1;
    return this.g.net.myId * KEY + this.ctr;
  }
  /** a key we handed out under our current id */
  private ours(nk: number) {
    return nk > 0 && Math.floor(nk / KEY) === this.g.net.myId;
  }

  // ------------------------------------------------------------------ outgoing
  /** What we simulate near the other players; rides on the state message. */
  payload() {
    const g = this.g;
    const net = g.net;
    if (!net.connected || !net.myId || net.remotes.size === 0) return null;
    const pl = g.player;
    const P: number[][] = [];
    for (const p of g.peds.list) {
      if (p.proxy || p.nk < 0) continue;
      const h = p.h;
      // corpses: only the moment they fall, and only if the others already knew them
      if (h.dead && (h.deadTime > 3 || !this.ours(p.nk))) continue;
      if (net.minRemoteDist(p.x, p.z) > SEND_PED) continue;
      if (P.length >= MAX_PEDS) break;
      if (!this.ours(p.nk)) p.nk = this.key();
      let f = ROLES.indexOf(p.role) & 3;
      if (h.dead) f |= 4;
      if (h.aim > 0.5) f |= 8;
      f |= (h.weapon & 7) << 4;
      f |= ((h.weapon >> 3) & 1) << 12;
      f |= (p.outfit & 7) << 13;
      if (h.sit) f |= h.rest ? 0x30000 : 0x10000;
      if (h.cower > 0.5) f |= 128;
      f |= (p.shots & 15) << 8;
      P.push([p.nk, r1(p.x), r2(h.y), r1(p.z), r2(h.yaw), r1(h.speed), Math.max(0, Math.round(p.hp)), f, p.seed, r2(h.aimPitch)]);
    }
    const C: number[][] = [];
    for (const v of g.vehicles.list) {
      if (v.proxyOf || v.owner || v === net.myCar || v === pl.inCar || v === pl.lastCar) continue;
      const pt = PTYPE[v.driver];
      if (pt === undefined) continue;
      // empty and burnt-out cars: only those the others already know
      if ((pt === 3 || v.exploded) && !this.ours(v.nk)) continue;
      if (net.minRemoteDist(v.x, v.z) > SEND_CAR) continue;
      if (C.length >= MAX_CARS) break;
      if (!this.ours(v.nk)) v.nk = this.key();
      v.ptype = pt;
      let f = pt;
      if (v.siren) f |= 4;
      if (v.onFire) f |= 8;
      if (v.exploded) f |= 16;
      C.push([v.nk, CAR_KINDS.indexOf(v.kind), v.paintIdx, r2(v.x), r2(v.y), r2(v.z), r3(v.h), r2(v.vx), r2(v.vz), r2(v.steer), f, Math.round(v.health)]);
    }
    const hh = g.police.heli;
    const wo: { p: number[][]; c: number[][]; h?: number[] } = { p: P, c: C };
    if (hh) wo.h = [r1(hh.x), r1(hh.y), r1(hh.z), r2(hh.yaw), hh.crashing ? 1 : 0];
    return wo;
  }

  // ------------------------------------------------------------------ incoming
  onWorld(r: Remote, wo: any, ts: number) {
    if (!wo || typeof wo !== 'object' || typeof ts !== 'number') return;
    const g = this.g;
    const pl = g.player;
    const owner = r.id;
    const now = performance.now();
    // pedestrians
    const seenP = new Set<number>();
    if (Array.isArray(wo.p)) {
      for (const e of wo.p) {
        if (!Array.isArray(e) || e.length < 10) continue;
        const [k, x, y, z, yaw, sp, hp, f, seed, ap] = e as number[];
        if (typeof k !== 'number' || Math.floor(k / KEY) !== owner || this.ignore.has(k)) continue;
        if (!Number.isFinite(x) || !Number.isFinite(z)) continue;
        const dead = (f & 4) !== 0;
        let px = this.peds.get(k);
        if (Math.hypot(x - pl.x, z - pl.z) > KEEP_PED) continue;
        if (!px) {
          if (dead) {
            this.ignore.set(k, now);
            continue;
          }
          const p = g.peds.spawn(ROLES[f & 3] ?? 'civ', x, z, seed | 0 || 1, (f >> 13) & 7);
          if (!p) continue;
          p.proxy = owner;
          p.nk = k;
          p.h.y = y;
          p.h.yaw = yaw;
          p.hpEst = hp;
          p.shots = (f >> 8) & 15;
          px = { p, owner, snaps: [], shots: p.shots };
          this.peds.set(k, px);
        }
        seenP.add(k);
        if (dead) {
          this.pedDied(k, px);
          continue;
        }
        px.p.hpEst = Math.min(px.p.hpEst, hp);
        const s = px.snaps;
        if (s.length && ts <= s[s.length - 1].t) continue;
        s.push({ t: ts, x, y, z, yaw, sp, ap, f });
        if (s.length > 5) s.shift();
      }
    }
    for (const [k, px] of this.peds) if (px.owner === owner && !seenP.has(k)) this.dropPed(k, px);
    // cars
    const seenC = new Set<number>();
    if (Array.isArray(wo.c)) {
      for (const e of wo.c) {
        if (!Array.isArray(e) || e.length < 12) continue;
        const [k, ki, paint, x, y, z, hd, vx, vz, st, f, hl] = e as number[];
        if (typeof k !== 'number' || Math.floor(k / KEY) !== owner || this.ignore.has(k)) continue;
        if (!Number.isFinite(x) || !Number.isFinite(z)) continue;
        const exploded = (f & 16) !== 0;
        let cx = this.cars.get(k);
        if (Math.hypot(x - pl.x, z - pl.z) > KEEP_CAR) continue;
        if (!cx) {
          const kind = CAR_KINDS[ki];
          if (exploded || !kind || this.dupe(k, owner, x, z)) continue;
          const v = g.vehicles.spawn(kind, x, z, hd, paint | 0);
          v.y = y;
          v.driver = 'remote';
          v.owner = 0;
          v.proxyOf = owner;
          v.nk = k;
          v.ai = null;
          v.inThrottle = v.inBrake = v.inSteer = 0;
          v.handbrake = false;
          cx = { v, owner, snaps: [] };
          this.cars.set(k, cx);
        }
        seenC.add(k);
        const v = cx.v;
        v.ptype = f & 3;
        v.siren = (f & 4) !== 0;
        if (v.siren) v.lightsOn = true;
        v.health = hl;
        if (f & 8 && !v.onFire && !v.exploded) {
          v.onFire = true;
          v.fireT = 1e9; // the owner says when it blows
        } else if (!(f & 8) && v.onFire && !v.exploded) v.onFire = false; // put out by the firemen
        if (exploded && !v.exploded) {
          v.x = x;
          v.z = z;
          g.vehicles.explode(v);
        }
        const s = cx.snaps;
        if (s.length && ts <= s[s.length - 1].t) continue;
        s.push({ t: ts, x, y, z, h: hd, vx, vz, st });
        if (s.length > 5) s.shift();
      }
    }
    for (const [k, cx] of this.cars) if (cx.owner === owner && !seenC.has(k)) this.dropCar(k, cx);
    // helicopter
    const H = wo.h;
    let hp = this.helis.get(owner);
    if (Array.isArray(H) && H.length >= 5 && Number.isFinite(H[0]) && Math.hypot(H[0] - pl.x, H[2] - pl.z) < KEEP_HELI) {
      if (!hp) {
        const m = g.police.makeHeliRoot();
        m.root.position.set(H[0], H[1], H[2]);
        g.scene.add(m.root);
        let engine: EngineSound | null = null;
        if (g.audio.ready) {
          engine = g.audio.createEngine('heli');
          engine.setRpm(0.8);
          engine.setThrottle(0.7);
        }
        hp = { owner, root: m.root, rotor: m.rotor, tail: m.tail, snaps: [], crashing: false, engine, x: H[0], y: H[1], z: H[2] };
        this.helis.set(owner, hp);
      }
      hp.crashing = !!H[4];
      const s = hp.snaps;
      if (!s.length || ts > s[s.length - 1].t) {
        s.push({ t: ts, x: H[0], y: H[1], z: H[2], yaw: H[3] });
        if (s.length > 5) s.shift();
      }
    } else if (hp) this.dropHeli(owner, hp, true);
  }

  /** Our own parked car sits where theirs appears: keep only one (the lower id wins). */
  private dupe(k: number, owner: number, x: number, z: number) {
    const g = this.g;
    const pl = g.player;
    for (const v of g.vehicles.list) {
      if (v.proxyOf || v.owner || v.exploded) continue;
      if (v.driver !== 'parked' && v.driver !== 'none') continue;
      if (v === pl.inCar || v === pl.lastCar || v === g.net.myCar) continue;
      if (Math.abs(v.x - x) > 3 || Math.abs(v.z - z) > 3) continue;
      if (g.net.myId > owner) {
        this.removeVehicle(v);
        return false;
      }
      this.ignore.set(k, performance.now());
      return true;
    }
    return false;
  }

  private removeVehicle(v: Vehicle) {
    const g = this.g;
    if (!g.vehicles.list.includes(v)) return;
    g.vehicles.remove(v);
    g.onVehicleRemoved(v);
  }

  /** Its owner says it died: it becomes our own corpse. */
  private pedDied(k: number, px: PedProxy) {
    this.peds.delete(k);
    this.ignore.set(k, performance.now());
    const p = px.p;
    p.proxy = 0;
    p.nk = -1;
    const h = p.h;
    if (h.dead) return;
    const s = px.snaps;
    let vx = 0,
      vz = 0;
    if (s.length >= 2) {
      const a = s[s.length - 2],
        b = s[s.length - 1];
      const dt = (b.t - a.t) / 1000;
      if (dt > 0.01) {
        vx = clamp((b.x - a.x) / dt, -8, 8);
        vz = clamp((b.z - a.z) / dt, -8, 8);
      }
    }
    h.kill(vx + rand(-1.5, 1.5), rand(1, 3), vz + rand(-1.5, 1.5));
    p.state = 'dead';
    p.hp = 0;
    p.cash = 0;
    p.pooled = false;
  }

  private dropPed(k: number, px: PedProxy) {
    this.peds.delete(k);
    if (px.p.proxy) this.g.peds.remove(px.p);
  }

  private dropCar(k: number, cx: CarProxy) {
    this.cars.delete(k);
    if (cx.v.proxyOf) this.removeVehicle(cx.v);
  }

  private dropHeli(owner: number, hp: HeliProxy, crash: boolean) {
    const g = this.g;
    this.helis.delete(owner);
    g.scene.remove(hp.root);
    hp.engine?.dispose();
    if (crash && hp.crashing) g.explode(hp.x, Math.max(groundY(hp.x, hp.z) + 1, Math.min(hp.y, groundY(hp.x, hp.z) + 4)), hp.z, 2.2, false);
  }

  /** A hit we dealt to something another client simulates. */
  onWd(m: any) {
    const g = this.g;
    const d = clamp(Number(m.d) || 0, 0, 2000);
    const e = Number(m.e) || 0;
    const from = Number(m.i) || 0;
    if (m.k === 'p') {
      const p = g.peds.list.find((q) => !q.proxy && q.nk === e);
      if (!p || p.h.dead) return;
      let dx = p.x - (Number(m.x) || 0),
        dz = p.z - (Number(m.z) || 0);
      const l = Math.hypot(dx, dz) || 1;
      dx /= l;
      dz /= l;
      if (m.kill) {
        // the shooter already dropped the loot on their side
        p.cash = 0;
        g.peds.damage(p, 0, dx, 0, dz, p.x, p.h.y + 1.2, p.z, false, !!m.h, from);
        if (!p.h.dead) g.peds.kill(p, dx * 6, 3, dz * 6, false);
      } else g.peds.damage(p, d, dx, 0, dz, p.x, p.h.y + 1.2, p.z, false, !!m.h, from);
    } else if (m.k === 'v') {
      const v = g.vehicles.list.find((c) => !c.proxyOf && c.nk === e && c.driver !== 'remote');
      if (!v || v.exploded) return;
      v.damage(d, false);
      if (v.driver === 'ai') g.traffic.scare(v);
    } else if (m.k === 'h') g.police.heliDamage(d, false);
  }

  private wd(to: number, e: number, k: 'p' | 'v' | 'h', d: number, head: boolean, kill = false) {
    const pl = this.g.player;
    const m: Record<string, unknown> = { t: 'wd', to, e, k, d: Math.round(d), h: head ? 1 : 0, x: r1(pl.x), z: r1(pl.z) };
    if (kill) m.kill = 1;
    this.g.net.send(m);
  }

  // ------------------------------------------------------------------ our hits on proxies
  hitPed(p: Ped, dmg: number, head: boolean, dx: number, dy: number, dz: number) {
    const g = this.g;
    p.hpEst -= dmg * (head ? 3 : 1);
    if (p.hpEst <= 0) {
      const k = clamp(dmg / 10, 1.2, 5) * (head ? 1.3 : 1);
      g.peds.kill(p, dx * k, Math.max(0.5, dy * k + 1), dz * k, true); // → killPed
      return;
    }
    this.wd(p.proxy, p.nk, 'p', dmg, head);
    if (p.role === 'cop') g.crime(1, p.h.x, p.h.z);
  }

  /** We killed a proxy: it is ours from now on, its owner hears about it. */
  killPed(p: Ped) {
    if (!p.proxy) return;
    this.wd(p.proxy, p.nk, 'p', 100, false, true);
    this.peds.delete(p.nk);
    this.ignore.set(p.nk, performance.now());
    p.proxy = 0;
    p.nk = -1;
  }

  hitCar(v: Vehicle, dmg: number, high: boolean) {
    if (!v.proxyOf) return;
    v.lastHitByPlayer = true;
    this.wd(v.proxyOf, v.nk, 'v', dmg, high);
  }

  hitHeli(owner: number, dmg: number) {
    if (this.helis.has(owner)) this.wd(owner, 0, 'h', dmg, false);
  }

  /** Our explosion near cars and helicopters other clients simulate. */
  blast(x: number, y: number, z: number, r: number) {
    for (const cx of this.cars.values()) {
      const v = cx.v;
      if (v.exploded) continue;
      const d = Math.hypot(v.x - x, v.z - z, (v.y + 0.8 - y) * 0.5);
      if (d < r * 0.7) this.hitCar(v, 2000, false);
      else if (d < r * 1.5) this.hitCar(v, 400 * (1 - d / (r * 1.5)), false);
    }
    for (const hp of this.helis.values()) {
      if (hp.crashing) continue;
      const d = Math.hypot(hp.x - x, hp.y + 1.5 - y, hp.z - z);
      if (d < r + 3) this.hitHeli(hp.owner, 700 * (1 - d / (r + 3)) + 200);
    }
  }

  /** We get into a car another client simulates: it becomes ours; our state tells them (its key). */
  takeCar(v: Vehicle) {
    const k = v.nk;
    this.cars.delete(k);
    this.ignore.set(k, performance.now());
    v.proxyOf = 0;
    v.driver = DRIVERS[v.ptype] ?? 'none';
    v.ai = null;
    if (v.onFire && v.fireT > 100) v.fireT = rand(3, 6);
  }

  /** Nearest proxy helicopter on a ray (sets rayOwner). */
  heliRay(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, maxT: number) {
    let best = -1;
    this.rayOwner = 0;
    if (!this.helis.size) return -1;
    VO.set(ox, oy, oz);
    VD.set(dx, dy, dz);
    for (const hp of this.helis.values()) {
      if (hp.crashing) continue;
      VC.set(hp.x, hp.y + 1.5, hp.z);
      const t = raySphere(VO, VD, VC, 3.4);
      if (t >= 0 && t < maxT && (best < 0 || t < best)) {
        best = t;
        this.rayOwner = hp.owner;
      }
    }
    return best;
  }

  // ------------------------------------------------------------------ housekeeping
  removeOwner(id: number) {
    for (const [k, px] of this.peds) if (px.owner === id) this.dropPed(k, px);
    for (const [k, cx] of this.cars) if (cx.owner === id) this.dropCar(k, cx);
    const hp = this.helis.get(id);
    if (hp) this.dropHeli(id, hp, false);
  }

  clear() {
    for (const [k, px] of this.peds) this.dropPed(k, px);
    for (const [k, cx] of this.cars) this.dropCar(k, cx);
    for (const [id, hp] of this.helis) this.dropHeli(id, hp, false);
    this.ignore.clear();
  }

  // ------------------------------------------------------------------ per frame
  update(dt: number) {
    const g = this.g;
    const net = g.net;
    const now = performance.now();
    this.pruneT -= dt;
    if (this.pruneT <= 0) {
      this.pruneT = 5;
      for (const [k, t] of this.ignore) if (now - t > 60000) this.ignore.delete(k);
    }
    // pedestrians
    for (const [k, px] of this.peds) {
      const p = px.p;
      const r = net.remotes.get(px.owner);
      if (p.proxy !== px.owner || !r || !g.peds.list.includes(p)) {
        this.peds.delete(k);
        if (p.proxy) g.peds.remove(p);
        continue;
      }
      const s = px.snaps;
      if (!s.length) continue;
      const { a, b, k: t } = pick(s, now - (r.off ?? 0) - DELAY_MS);
      const h = p.h;
      h.x = lerp(a.x, b.x, t);
      h.z = lerp(a.z, b.z, t);
      h.y = lerp(a.y, b.y, t);
      h.yaw = lerpAngle(a.yaw, b.yaw, t);
      h.speed = lerp(a.sp, b.sp, t);
      h.aimPitch = lerp(a.ap, b.ap, t);
      const f = a.f;
      h.aim = f & 8 ? 1 : 0;
      h.weapon = (((f >> 4) & 7) | (((f >> 12) & 1) << 3)) as WeaponKind;
      h.cower = f & 128 ? 1 : 0;
      h.sit = (f & 0x10000) !== 0;
      h.rest = (f & 0x20000) !== 0;
      p.lastX = h.x;
      p.lastZ = h.z;
      const shots = (f >> 8) & 15;
      if (shots !== px.shots) {
        px.shots = shots;
        if (h.weapon) g.weapons.npcShotFx(h, h.weapon);
      }
    }
    // cars
    for (const [k, cx] of this.cars) {
      const v = cx.v;
      const r = net.remotes.get(cx.owner);
      if (!v.proxyOf || !r || !g.vehicles.list.includes(v)) {
        this.cars.delete(k);
        if (v.proxyOf) this.removeVehicle(v);
        continue;
      }
      const s = cx.snaps;
      if (!s.length) continue;
      if (v.exploded) {
        const l = s[s.length - 1];
        v.x = l.x;
        v.z = l.z;
        v.y = l.y;
        v.h = l.h;
        v.vx = v.vz = v.w = 0;
        continue;
      }
      const { a, b, k: t, ext } = pick(s, now - (r.off ?? 0) - DELAY_MS);
      v.x = lerp(a.x, b.x, t) + b.vx * ext;
      v.z = lerp(a.z, b.z, t) + b.vz * ext;
      v.y = lerp(a.y, b.y, t);
      v.h = lerpAngle(a.h, b.h, t);
      v.vx = lerp(a.vx, b.vx, t);
      v.vz = lerp(a.vz, b.vz, t);
      v.w = 0;
      v.steer = lerp(a.st, b.st, t);
    }
    // helicopters
    for (const [id, hp] of this.helis) {
      const r = net.remotes.get(id);
      if (!r) {
        this.dropHeli(id, hp, false);
        continue;
      }
      if (hp.rotor) hp.rotor.rotation.y += dt * (hp.crashing ? 18 : 32);
      if (hp.tail) hp.tail.rotation.x += dt * 50;
      const s = hp.snaps;
      if (!s.length) continue;
      const { a, b, k: t } = pick(s, now - (r.off ?? 0) - DELAY_MS);
      hp.x = lerp(a.x, b.x, t);
      hp.y = lerp(a.y, b.y, t);
      hp.z = lerp(a.z, b.z, t);
      hp.root.position.set(hp.x, hp.y, hp.z);
      hp.root.rotation.set(0, lerpAngle(a.yaw, b.yaw, t), 0);
      if (hp.crashing) {
        if (Math.random() < dt * 30) g.fx.smokePuff(hp.x, hp.y + 1.5, hp.z, 1, 1.6, 1);
        if (Math.random() < dt * 20) g.fx.firePuff(hp.x, hp.y + 1.5, hp.z, 1.2);
      }
      if (hp.engine) {
        hp.engine.setPosition({ x: hp.x, y: hp.y, z: hp.z });
        hp.engine.setVolume(1);
      }
    }
  }
}
