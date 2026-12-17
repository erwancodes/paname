// Pedestrians: civilians walking the sidewalks, gang members, foot cops. Panic, fights, ragdoll deaths.
import * as THREE from 'three';
import { CELLS, gridCell, cellAt, groundY, type Cell } from '../world/layout';
import { pushCircle, lineClear, raycast } from '../world/colliders';
import { Human, HumanRenderer, randomLook, copLook, outfitLook, OUTFIT, type WeaponKind } from './humans';
import { placeAt, type Place } from '../world/places';
import { Rng, clamp, rand, wrapAngle, dampAngle, rayCapsule, raySphere } from '../util';
import type { Game } from './game';
import type { Vehicle } from './vehicles';

export type Role = 'civ' | 'cop' | 'gang';
export type PState = 'walk' | 'idle' | 'flee' | 'cower' | 'fight' | 'shoot' | 'chase' | 'dead';

const VA = new THREE.Vector3(),
  VB = new THREE.Vector3(),
  VO = new THREE.Vector3(),
  VD = new THREE.Vector3(),
  VU = new THREE.Vector3();

export class Ped {
  hp = 100;
  state: PState = 'walk';
  cash = 0;
  fireCD = 0;
  cell: Cell | null = null;
  corner = 0;
  dirStep = 1;
  tx = 0;
  tz = 0;
  crossing = false;
  walkSpeed = rand(1.25, 1.6);
  fleeT = 0;
  fromX = 0;
  fromZ = 0;
  stateT = 0;
  pooled = false;
  hostile = false;
  stuckT = 0;
  lastX = 0;
  lastZ = 0;
  idleT = 0;
  spawnTime = 0;
  /** cop: car it came from */
  car: Vehicle | null = null;
  accuracy = 0.5;
  /** world sync: id of the client that simulates this ped (0 = us) */
  proxy = 0;
  /** world sync key (-1 = never broadcast) */
  nk = 0;
  /** look seed: the same seed gives the same look on every client */
  seed = 0;
  /** remote player id this ped is after (0 = the local player) */
  target = 0;
  /** proxy: health as last reported by its owner, minus our own hits */
  hpEst = 100;
  /** shots fired, wraps at 16: lets other clients replay the muzzle flashes */
  shots = 0;
  /** clerk: the spot it keeps (behind its counter) and the way it faces; null = ordinary ped */
  post: { x: number; z: number; yaw: number } | null = null;
  /** clerk: index of its place (places.ts), -1 = not a clerk */
  place = -1;
  /** clerk: carries a gun (gun shop, bank guard): fights back instead of cowering */
  armed = false;
  /** uniform / child (humans.ts OUTFIT), synced so friends see the same person */
  outfit = 0;
  /** external brain (emergency crews, partner, family...): runs instead of the built-in AI */
  brain: ((p: Ped, dt: number) => void) | null = null;
  /** never despawned by distance: the module that spawned it removes it */
  keep = false;
  constructor(
    public h: Human,
    public role: Role,
  ) {}
  get x() {
    return this.h.dead ? this.h.px : this.h.x;
  }
  get z() {
    return this.h.dead ? this.h.pz : this.h.z;
  }
}

function cornerOf(c: Cell, k: number, out: { x: number; z: number }) {
  const sx = k === 1 || k === 2 ? 1 : -1;
  const sz = k >= 2 ? 1 : -1;
  out.x = sx < 0 ? c.x0 + c.sw.w * 0.55 : c.x1 - c.sw.e * 0.55;
  out.z = sz < 0 ? c.z0 + c.sw.n * 0.55 : c.z1 - c.sw.s * 0.55;
  return out;
}
function cornerIdx(sx: number, sz: number) {
  if (sz < 0) return sx < 0 ? 0 : 1;
  return sx < 0 ? 3 : 2;
}
function walkable(c: Cell | null): c is Cell {
  return !!c && c.kind !== 'outer' && !c.etoile && c.x1 - c.x0 > 14 && c.z1 - c.z0 > 14;
}
const TMP = { x: 0, z: 0 };

export function nearestCell(x: number, z: number) {
  const c = cellAt(x, z);
  if (walkable(c)) return c;
  let best: Cell | null = null,
    bd = Infinity;
  for (const k of CELLS) {
    if (!walkable(k)) continue;
    const nx = clamp(x, k.x0, k.x1),
      nz = clamp(z, k.z0, k.z1);
    const d = (nx - x) ** 2 + (nz - z) ** 2;
    if (d < bd) {
      bd = d;
      best = k;
    }
  }
  return best;
}

// ---- foot navigation: A* over the sidewalk corners (the graph civilians walk), budgeted per frame
/** corner k (0 NW, 1 NE, 2 SE, 3 SW) lies on these sides: n 1, s 2, w 4, e 8 */
const SIDES_OF = [1 | 4, 1 | 8, 2 | 8, 2 | 4];
const NAV_EXPAND = 2500;
const TMP2 = { x: 0, z: 0 };
let nG = new Float32Array(0),
  nVia = new Int32Array(0),
  nSeen = new Uint32Array(0),
  nDone = new Uint32Array(0),
  nStamp = 0;
let qN = new Int32Array(256),
  qF = new Float32Array(256),
  qLen = 0;

function qPush(n: number, f: number) {
  if (qLen >= qN.length) {
    const a = new Int32Array(qN.length * 2),
      b = new Float32Array(qN.length * 2);
    a.set(qN);
    b.set(qF);
    qN = a;
    qF = b;
  }
  let i = qLen++;
  while (i > 0) {
    const up = (i - 1) >> 1;
    if (qF[up] <= f) break;
    qN[i] = qN[up];
    qF[i] = qF[up];
    i = up;
  }
  qN[i] = n;
  qF[i] = f;
}
function qPop() {
  const top = qN[0];
  const n = qN[--qLen],
    f = qF[qLen];
  let i = 0;
  for (;;) {
    let c = 2 * i + 1;
    if (c >= qLen) break;
    if (c + 1 < qLen && qF[c + 1] < qF[c]) c++;
    if (qF[c] >= f) break;
    qN[i] = qN[c];
    qF[i] = qF[c];
    i = c;
  }
  qN[i] = n;
  qF[i] = f;
  return top;
}

/** Sides of cell c reachable in a straight line from x,z (all of them across a square or garden). */
function sideMask(c: Cell, x: number, z: number) {
  if (c.kind === 'square' || c.kind === 'garden') return 15;
  let m = 0;
  if (x < c.x0) m |= 4;
  else if (x > c.x1) m |= 8;
  if (z < c.z0) m |= 1;
  else if (z > c.z1) m |= 2;
  if (m) return m;
  const w = x - c.x0,
    e = c.x1 - x,
    n = z - c.z0,
    s = c.z1 - z;
  const lo = Math.min(w, e, n, s) + 4;
  return (n < lo ? 1 : 0) | (s < lo ? 2 : 0) | (w < lo ? 4 : 0) | (e < lo ? 8 : 0);
}

function navCell(c: Cell | null): c is Cell {
  return walkable(c) && CELLS[c.id] === c;
}

function relax(c: Cell, k: number, from: number, fx: number, fz: number, extra: number, bx: number, bz: number) {
  const n = c.id * 4 + k;
  if (nDone[n] === nStamp) return;
  cornerOf(c, k, TMP2);
  const g = nG[from] + Math.hypot(TMP2.x - fx, TMP2.z - fz) + extra;
  if (nSeen[n] === nStamp && nG[n] <= g) return;
  nSeen[n] = nStamp;
  nG[n] = g;
  nVia[n] = from;
  qPush(n, g + Math.hypot(TMP2.x - bx, TMP2.z - bz));
}

/**
 * Sidewalk route from a to b as corner ids (cell.id * 4 + corner) in `out`.
 * Returns false when there is none; true with an empty `out` when b is straight ahead along a shared side.
 */
function cornerRoute(ax: number, az: number, bx: number, bz: number, out: number[]) {
  out.length = 0;
  const a = nearestCell(ax, az),
    b = nearestCell(bx, bz);
  if (!navCell(a) || !navCell(b)) return false;
  const am = sideMask(a, ax, az),
    bm = sideMask(b, bx, bz);
  if (a === b && am & bm) return true;
  const N = CELLS.length * 4;
  if (nG.length < N) {
    nG = new Float32Array(N);
    nVia = new Int32Array(N);
    nSeen = new Uint32Array(N);
    nDone = new Uint32Array(N);
    nStamp = 0;
  }
  nStamp++;
  qLen = 0;
  for (let k = 0; k < 4; k++) {
    if (!(SIDES_OF[k] & am)) continue;
    cornerOf(a, k, TMP2);
    const n = a.id * 4 + k,
      g = Math.hypot(TMP2.x - ax, TMP2.z - az);
    nSeen[n] = nStamp;
    nG[n] = g;
    nVia[n] = -1;
    qPush(n, g + Math.hypot(TMP2.x - bx, TMP2.z - bz));
  }
  let best = -1,
    bestF = Infinity,
    it = 0;
  while (qLen && it++ < NAV_EXPAND) {
    const n = qPop();
    if (nDone[n] === nStamp) continue;
    nDone[n] = nStamp;
    const c = CELLS[n >> 2],
      k = n & 3;
    cornerOf(c, k, TMP2);
    const cx = TMP2.x,
      cz = TMP2.z;
    const h = Math.hypot(cx - bx, cz - bz);
    if (nG[n] + h >= bestF) break;
    if (c === b && SIDES_OF[k] & bm) {
      best = n;
      bestF = nG[n] + h;
    }
    relax(c, (k + 1) & 3, n, cx, cz, 0, bx, bz);
    relax(c, (k + 3) & 3, n, cx, cz, 0, bx, bz);
    // cross the street to the facing corner of a neighbouring block
    const sx = k === 1 || k === 2 ? 1 : -1,
      sz = k >= 2 ? 1 : -1;
    let m = gridCell(c.i + sx, c.j);
    if (navCell(m)) relax(m, cornerIdx(-sx, sz), n, cx, cz, 3, bx, bz);
    m = gridCell(c.i, c.j + sz);
    if (navCell(m)) relax(m, cornerIdx(sx, -sz), n, cx, cz, 3, bx, bz);
  }
  if (best < 0) return false;
  for (let n = best; n >= 0; n = nVia[n]) out.push(n);
  out.reverse();
  return true;
}

/** Per-ped navigation and combat memory (cops, gangs, clerks). */
interface Nav {
  path: number[];
  pi: number;
  ok: boolean;
  planT: number;
  gx: number;
  gz: number;
  dirT: number;
  direct: boolean;
  /** stuck sampling and the side-step that gets us out */
  sx: number;
  sz: number;
  sampT: number;
  stuck: number;
  sideT: number;
  side: number;
  /** ignore "straight line is clear" for a while (it lied: we got stuck) */
  forceT: number;
  lastT: number;
  placeT: number;
  mine: Place | null;
  theirs: Place | null;
  // combat
  losT: number;
  los: boolean;
  seenT: number;
  strafeT: number;
  strafe: number;
  burst: number;
  // search around the last known position
  lkx: number;
  lkz: number;
  searchT: number;
  srx: number;
  srz: number;
}

const GANG_SHIRTS =[0x111111, 0x1b1f2a, 0xe8e8e8, 0x2b3d1f];
/** Deterministic look from a seed, so every client draws the same person. */
export function pedLook(role: Role, seed: number, outfit = 0) {
  const r = new Rng(seed);
  const look = role === 'cop' ? copLook(r) : randomLook(r);
  if (role === 'gang') {
    // gang look: dark hoodies / tracksuits
    look.shirt.setHex(r.pick(GANG_SHIRTS)).convertSRGBToLinear();
    look.longSleeve = true;
  }
  return outfit ? outfitLook(look, outfit) : look;
}
const FOE = { x: 0, y: 0, z: 0 };

export interface PedHit {
  p: Ped;
  t: number;
  head: boolean;
}

export class Peds {
  list: Ped[] = [];
  renderer: HumanRenderer;
  target = 70;
  private spawnT = 0;
  private screamT = 0;
  private time = 0;
  private navs = new WeakMap<Ped, Nav>();
  private navStamp = -1;
  private navLeft = 0;
  /** last loud noise (gunshot, explosion) heard: heists.ts watches it for shots fired in a shop */
  lastNoise = { x: 0, z: 0, n: 0 };
  /** heists.ts: a clerk was hurt or killed (byPlayer = by the local player) */
  onClerk: ((p: Ped, dead: boolean, byPlayer: boolean) => void) | null = null;
  constructor(private g: Game) {
    this.renderer = new HumanRenderer(240);
  }

  /** A shop clerk / bank guard: local only (never broadcast), same look on every client (seed). */
  spawnClerk(place: number, x: number, z: number, yaw: number, weapon: number, seed: number, guard = false) {
    const look = pedLook('civ', seed);
    if (guard) {
      // security guard: dark navy uniform
      look.shirt.setHex(0x1d2433).convertSRGBToLinear();
      look.pants.setHex(0x15171c).convertSRGBToLinear();
      look.longSleeve = true;
    }
    const h = new Human(look);
    if (!this.renderer.add(h)) return null;
    h.x = x;
    h.z = z;
    h.y = groundY(x, z);
    h.yaw = yaw;
    h.weapon = Math.max(0, Math.min(9, weapon)) as WeaponKind;
    const p = new Ped(h, 'civ');
    p.seed = seed;
    p.nk = -1;
    p.place = place;
    p.post = { x, z, yaw };
    p.armed = weapon > 0;
    p.state = 'idle';
    p.idleT = 1e9;
    p.cash = Math.round(rand(20, 80));
    p.accuracy = guard ? 0.45 : 0.55;
    if (p.armed) p.hp = 140;
    p.lastX = x;
    p.lastZ = z;
    p.spawnTime = this.time;
    this.list.push(p);
    return p;
  }

  /** Clerk reaction to a threat: armed ones fight the attacker (0 = local player, -1 = unknown) when
   *  close, unarmed ones put their hands up. */
  scareClerk(p: Ped, attacker: number, cowerT = rand(5, 8)) {
    if (p.h.dead || !p.post) return;
    if (p.armed) {
      if (attacker < 0) return;
      let ax: number, az: number;
      if (attacker === 0) {
        if (this.g.player.dead) return;
        ax = this.g.player.x;
        az = this.g.player.z;
      } else {
        const r = this.g.net.remotes.get(attacker);
        if (!r || r.h.dead) return;
        ax = r.h.x;
        az = r.h.z;
      }
      if (Math.hypot(ax - p.post.x, az - p.post.z) > 14) return;
      p.hostile = true;
      p.target = attacker;
      p.state = 'idle';
      return;
    }
    if (p.state !== 'cower') this.scream(p.h, 'panic');
    p.state = 'cower';
    p.stateT = Math.max(p.stateT, cowerT);
  }

  // ------------------------------------------------------------------ spawning
  spawn(role: Role, x: number, z: number, seed = 1 + Math.floor(Math.random() * 2147483000), outfit = 0) {
    const h = new Human(pedLook(role, seed, outfit));
    if (!this.renderer.add(h)) return null;
    h.x = x;
    h.z = z;
    h.y = groundY(x, z);
    h.yaw = rand(-Math.PI, Math.PI);
    const p = new Ped(h, role);
    p.seed = seed;
    p.outfit = outfit;
    p.cash = role === 'civ' ? Math.round(rand(5, 60)) : role === 'gang' ? Math.round(rand(40, 150)) : Math.round(rand(10, 40));
    p.lastX = x;
    p.lastZ = z;
    p.spawnTime = this.time;
    if (role === 'gang') {
      p.accuracy = 0.35;
    }
    if (role === 'cop') {
      const swat = outfit === OUTFIT.swat;
      p.hp = swat ? 160 : 120;
      p.accuracy = (swat ? 0.5 : 0.2) + 0.06 * this.g.police.stars;
      if (swat) h.weapon = 6;
    }
    this.list.push(p);
    this.assignWalk(p);
    return p;
  }

  private assignWalk(p: Ped) {
    const c = nearestCell(p.h.x, p.h.z);
    p.cell = c;
    if (!c) return;
    // nearest corner, walking direction random
    let best = 0,
      bd = Infinity;
    for (let k = 0; k < 4; k++) {
      cornerOf(c, k, TMP);
      const d = (TMP.x - p.h.x) ** 2 + (TMP.z - p.h.z) ** 2;
      if (d < bd) {
        bd = d;
        best = k;
      }
    }
    p.dirStep = Math.random() < 0.5 ? 1 : 3;
    p.corner = (best + p.dirStep) % 4;
    // first target: project onto the side towards the next corner
    cornerOf(c, p.corner, TMP);
    p.tx = TMP.x;
    p.tz = TMP.z;
    p.crossing = false;
    p.state = 'walk';
  }

  randomSidewalkPoint(ox: number, oz: number, dMin: number, dMax: number) {
    // only cells that can hold a point in range
    const near: typeof CELLS = [];
    for (const c of CELLS) {
      if (!walkable(c)) continue;
      const dx = Math.max(c.x0 - ox, 0, ox - c.x1),
        dz = Math.max(c.z0 - oz, 0, oz - c.z1);
      if (dx * dx + dz * dz > dMax * dMax) continue;
      near.push(c);
    }
    if (!near.length) return null;
    for (let i = 0; i < 16; i++) {
      const c = near[Math.floor(Math.random() * near.length)];
      const k = Math.floor(Math.random() * 4);
      cornerOf(c, k, VA as unknown as { x: number; z: number });
      const ax = VA.x,
        az = VA.z;
      cornerOf(c, (k + 1) % 4, TMP);
      const t = Math.random();
      const x = ax + (TMP.x - ax) * t,
        z = az + (TMP.z - az) * t;
      const d = Math.hypot(x - ox, z - oz);
      if (d < dMin || d > dMax) continue;
      return { x, z };
    }
    return null;
  }

  // ------------------------------------------------------------------ hits
  /** Ray against all humans (peds only). */
  raycast(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, maxT: number, skip?: Human | null): PedHit | null {
    let best: PedHit | null = null;
    let bt = maxT;
    VO.set(ox, oy, oz);
    VD.set(dx, dy, dz);
    for (const p of this.list) {
      const h = p.h;
      if (h === skip || !h.visible) continue;
      const r = humanRay(h, bt);
      if (r && r.t < bt) {
        bt = r.t;
        best = { p, t: r.t, head: r.head };
      }
    }
    return best;
  }

  /** Bullet / melee damage. (dx,dy,dz) is the shot direction; (hx,hy,hz) the hit point. */
  damage(p: Ped, dmg: number, dx: number, dy: number, dz: number, hx: number, hy: number, hz: number, byPlayer: boolean, head = false, attacker = 0) {
    const g = this.g;
    const h = p.h;
    g.fx.blood_(hx, hy, hz, dx, dy * 0.5 + 0.1, dz, clamp(dmg / 25, 0.6, 2.2) * (head ? 1.6 : 1));
    if (Math.random() < 0.5) g.audio?.impact('flesh', { x: hx, y: hy, z: hz });
    if (h.dead) {
      const k = clamp(dmg / 12, 0.5, 4);
      h.kill(dx * k, dy * k + 0.6, dz * k);
      return;
    }
    // another client simulates this ped: tell it, it decides
    if (p.proxy) {
      if (byPlayer) g.sync.hitPed(p, dmg, head, dx, dy, dz);
      return;
    }
    p.hp -= dmg * (head ? 3 : 1);
    // blood spray onto a wall behind
    if (Math.random() < 0.5) {
      const hit = raycast(hx, hy, hz, dx, dy, dz, 3);
      if (hit) g.fx.bloodSplat(hit.x, hit.y, hit.z, hit.nx, hit.ny, hit.nz, rand(0.5, 1.1));
    }
    if (p.hp <= 0) {
      const k = clamp(dmg / 10, 1.2, 5) * (head ? 1.3 : 1);
      this.kill(p, dx * k, Math.max(0.5, dy * k + 1), dz * k, byPlayer);
      return;
    }
    if (Math.random() < 0.6) this.scream(h, 'pain');
    if (p.post) {
      // clerk: fights back (armed) or puts its hands up, never runs off
      this.scareClerk(p, byPlayer ? 0 : attacker > 0 ? attacker : -1);
      this.onClerk?.(p, false, byPlayer);
      return;
    }
    if (byPlayer) {
      p.target = 0;
      if (p.role === 'civ') {
        if (p.state === 'fight' || Math.random() < 0.25) {
          p.state = 'fight';
          p.stateT = 12;
        } else this.flee(p, g.player.x, g.player.z, rand(10, 16));
      } else {
        p.hostile = true;
        if (p.role === 'cop') g.crime(1, h.x, h.z);
      }
    } else if (attacker && p.role !== 'civ') {
      // shot by another player: go after them
      p.hostile = true;
      p.target = attacker;
    } else if (p.role === 'civ') this.flee(p, hx - dx * 10, hz - dz * 10, attacker ? rand(10, 16) : 10);
  }

  kill(p: Ped, vx: number, vy: number, vz: number, byPlayer: boolean, spin = 2) {
    const g = this.g;
    const h = p.h;
    if (h.dead) {
      h.kill(vx, vy, vz, spin);
      return;
    }
    if (p.proxy) {
      // only our own kills count; the owner hears about it and drops the ped to us
      if (!byPlayer) return;
      g.sync.killPed(p);
    }
    const x = h.x,
      z = h.z;
    h.kill(vx, vy, vz, spin);
    p.state = 'dead';
    p.hp = 0;
    p.pooled = false;
    if (Math.random() < 0.7) this.scream(h, 'death', true);
    if (p.cash > 0) g.pickups.cash(x + rand(-0.6, 0.6), z + rand(-0.6, 0.6), p.cash);
    if (p.role === 'cop') g.pickups.weaponDrop(x + rand(-1, 1), z + rand(-1, 1), p.outfit === OUTFIT.swat ? 6 : g.police.stars >= 4 ? 3 : 1);
    else if (p.role === 'gang') g.pickups.weaponDrop(x + rand(-1, 1), z + rand(-1, 1), Math.random() < 0.3 ? 2 : 1);
    else if (p.armed && h.weapon > 0) g.pickups.weaponDrop(x + rand(-0.5, 0.5), z + rand(-0.5, 0.5), h.weapon);
    p.cash = 0;
    if (p.post) {
      p.hostile = false;
      this.onClerk?.(p, true, byPlayer);
    }
    if (byPlayer) {
      g.stats.kills++;
      if (p.role === 'cop') g.stats.cops++;
      g.crime(p.role === 'cop' ? 5 : 2, x, z);
      g.hud.kill(p.role);
    }
    this.panic(x, z, 30, false);
  }

  private scream(h: Human, kind: 'panic' | 'death' | 'pain', force = false) {
    if (!force && this.screamT > 0) return;
    this.screamT = kind === 'panic' ? 0.35 : 0.12;
    this.g.audio?.scream({ x: h.x, y: h.y + 1.6, z: h.z }, kind, h.look.female ? 1 : 0);
  }

  flee(p: Ped, fx: number, fz: number, t: number) {
    if (p.h.dead || p.proxy) return;
    if (p.post) {
      // clerks stay behind their counter; an armed one turns on the local player if it is close
      this.scareClerk(p, this.g.player.near(fx, fz, 4) ? 0 : -1);
      return;
    }
    if (p.role !== 'civ') {
      p.hostile = true;
      return;
    }
    if (p.state !== 'flee' && p.state !== 'cower' && Math.random() < 0.5) this.scream(p.h, 'panic');
    p.state = 'flee';
    p.fleeT = Math.max(p.fleeT, t);
    p.fromX = fx;
    p.fromZ = fz;
  }

  /** Gunshots / explosions nearby. */
  panic(x: number, z: number, radius: number, loud = true) {
    if (loud) {
      this.lastNoise.x = x;
      this.lastNoise.z = z;
      this.lastNoise.n++;
    }
    for (const p of this.list) {
      if (p.h.dead || p.proxy) continue;
      const d = Math.hypot(p.h.x - x, p.h.z - z);
      if (d > radius) continue;
      if (p.post) {
        if (d > 18) continue;
        // who fired? the local player or a remote one standing at the noise
        let who = -1;
        if (this.g.player.near(x, z, 2.5)) who = 0;
        else
          for (const r of this.g.net.remotes.values())
            if (!r.h.dead && Math.hypot(r.h.x - x, r.h.z - z) < 2.5) {
              who = r.id;
              break;
            }
        if (loud || p.armed) this.scareClerk(p, who);
        continue;
      }
      if (p.role === 'gang') {
        if (d < 30 && this.g.player.near(p.h.x, p.h.z, 40)) p.hostile = true;
        continue;
      }
      if (p.role === 'cop') continue;
      if (p.state === 'fight') continue;
      if (loud && d < 9 && p.state !== 'flee' && Math.random() < 0.3) {
        p.state = 'cower';
        p.stateT = rand(3, 7);
        this.scream(p.h, 'panic');
        continue;
      }
      if (p.state !== 'cower') this.flee(p, x, z, rand(8, 15));
    }
  }

  // ------------------------------------------------------------------ update
  update(dt: number) {
    this.time += dt;
    this.screamT -= dt;
    const g = this.g;
    const pl = g.player;
    // population
    this.spawnT -= dt;
    if (this.spawnT <= 0) {
      this.spawnT = 0.2;
      let civ = 0,
        dead = 0;
      // count everyone around us, ours or another client's
      for (const p of this.list) {
        if (p.h.dead) dead++;
        else if (p.role !== 'cop' && !p.post && !p.keep && Math.abs(p.h.x - pl.x) < 160 && Math.abs(p.h.z - pl.z) < 160) civ++;
      }
      const tgt = Math.round(this.target * (1 - g.env.night * 0.35));
      if (civ < tgt) {
        const sp = this.randomSidewalkPoint(pl.x, pl.z, civ < tgt * 0.5 ? 35 : 55, 125);
        // a spot closer to another player is theirs to fill
        if (sp && g.net.mine(sp.x, sp.z)) this.spawn(Math.random() < 0.06 ? 'gang' : 'civ', sp.x, sp.z);
      }
      // despawn
      let corpses = dead;
      const crowd = this.list.length >= 180;
      for (let i = this.list.length - 1; i >= 0; i--) {
        const p = this.list[i];
        if (p.proxy) continue; // removed by the sync when its owner stops sending it
        if (p.post && !p.h.dead) continue; // live clerks: heists.ts spawns and removes them
        if (p.keep) continue; // crews, partner, family: their module removes them
        let d = Math.hypot(p.x - pl.x, p.z - pl.z);
        // keep ours alive while another player is next to them
        if (!crowd && d > 150) d = Math.min(d, g.net.minRemoteDist(p.x, p.z));
        const far = p.role === 'cop' ? 200 : 160;
        if (d > far || (p.h.dead && corpses > 40 && p.h.deadTime > 10)) {
          if (p.h.dead) corpses--;
          this.removeAt(i);
        }
      }
    }
    for (const p of this.list) {
      if (p.h.dead) {
        this.updateCorpse(p, dt);
        continue;
      }
      if (p.proxy) continue;
      if (p.brain) p.brain(p, dt);
      else this.think(p, dt);
    }
    this.carHits();
  }

  removeAt(i: number) {
    const p = this.list[i];
    this.renderer.remove(p.h);
    this.list.splice(i, 1);
  }
  remove(p: Ped) {
    const i = this.list.indexOf(p);
    if (i >= 0) this.removeAt(i);
  }

  private updateCorpse(p: Ped, dt: number) {
    const h = p.h;
    if (!p.pooled && h.grounded && h.deadTime > 0.5 && groundY(h.px, h.pz) > -1) {
      p.pooled = true;
      this.g.fx.bloodPool(h.px, h.pz, rand(0.8, 1.5));
    }
    void dt;
  }

  private carHits() {
    const g = this.g;
    for (const v of g.vehicles.list) {
      const sp = Math.hypot(v.vx, v.vz);
      if (sp < 1.2) continue;
      const reach = v.spec.zF + 1.5;
      for (const p of this.list) {
        const h = p.h;
        // another client's ped: only our own car running it over counts (and goes to its owner)
        if (p.proxy && (v !== g.vehicles.player || h.dead || sp <= 4.5)) continue;
        const x = p.x,
          z = p.z;
        if (Math.abs(x - v.x) > reach || Math.abs(z - v.z) > reach) continue;
        const y = h.dead ? h.py : h.y + 0.9;
        if (!v.contains(x, y, z, 0.28)) continue;
        const byPlayer = v === g.vehicles.player;
        if (h.dead) {
          if (sp > 3 && Math.random() < 0.5) {
            h.kill(v.vx * 0.6, rand(1, 3), v.vz * 0.6);
            g.fx.blood_(x, h.py, z, v.vx / sp, 0.3, v.vz / sp, 0.6);
          }
          continue;
        }
        if (sp > 4.5) {
          g.audio?.impact('flesh', { x, y: h.y + 1, z });
          g.audio?.carCrash({ x, y: h.y + 1, z }, clamp(sp / 30, 0.15, 0.6));
          g.fx.blood_(x, h.y + 1, z, v.vx / sp, 0.4, v.vz / sp, clamp(sp / 8, 1, 2.5));
          if (sp > 12) g.fx.blood_(x, h.y + 0.6, z, v.vx / sp, 0.1, v.vz / sp, 1.5);
          v.damage(8 + sp, byPlayer);
          // the car slows down a little
          v.vx *= 0.94;
          v.vz *= 0.94;
          this.kill(p, v.vx * 1.1 + rand(-1, 1), rand(3, 5) + sp * 0.12, v.vz * 1.1 + rand(-1, 1), byPlayer, 3 + sp * 0.2);
          if (byPlayer) g.fx.shake = Math.max(g.fx.shake, 0.25);
        } else {
          // shove aside
          v.toLocal(x, z, TMP);
          const side = TMP.x >= 0 ? 1 : -1;
          const rx = -Math.cos(v.h) * side,
            rz = Math.sin(v.h) * side;
          h.x += rx * 0.4;
          h.z += rz * 0.4;
          if (p.role === 'civ' && p.state === 'walk') this.flee(p, v.x, v.z, 4);
        }
      }
    }
  }

  /** Steps a ped toward (tx, tz); returns the distance left. Call collide() after (brains too). */
  moveTo(p: Ped, tx: number, tz: number, speed: number, dt: number, face = true) {
    const h = p.h;
    const dx = tx - h.x,
      dz = tz - h.z;
    const d = Math.hypot(dx, dz);
    if (d < 0.05) {
      h.speed = 0;
      return d;
    }
    const s = Math.min(speed, d / dt);
    h.x += (dx / d) * s * dt;
    h.z += (dz / d) * s * dt;
    h.speed = s;
    if (face) h.yaw = dampAngle(h.yaw, Math.atan2(dx, dz), 10, dt);
    return d;
  }

  collide(p: Ped) {
    const h = p.h;
    const r = pushCircle(h, 0.3, h.y, 1.7, true);
    // keep away from cars
    for (const v of this.g.vehicles.list) {
      if (Math.abs(v.x - h.x) > 5 || Math.abs(v.z - h.z) > 5) continue;
      v.toLocal(h.x, h.z, TMP);
      const ex = v.spec.halfW + 0.3 - Math.abs(TMP.x);
      const ezF = v.spec.zF + 0.3 - TMP.z,
        ezB = TMP.z - (v.spec.zB - 0.3);
      if (ex > 0 && ezF > 0 && ezB > 0) {
        const s = Math.sin(v.h),
          c = Math.cos(v.h);
        if (ex < Math.min(ezF, ezB)) {
          const k = TMP.x >= 0 ? ex : -ex;
          h.x += -c * k;
          h.z += s * k;
        } else if (ezF < ezB) {
          h.x += s * ezF;
          h.z += c * ezF;
        } else {
          h.x -= s * ezB;
          h.z -= c * ezB;
        }
      }
    }
    h.y = Math.max(groundY(h.x, h.z), -6);
    return r.hit;
  }

  private think(p: Ped, dt: number) {
    const g = this.g;
    const h = p.h;
    const pl = g.player;
    p.fireCD -= dt;
    p.stateT -= dt;
    // the remote player we were after is gone or dead
    if (p.target && !this.foe(p)) {
      p.target = 0;
      p.hostile = false;
    }
    if (p.post) this.thinkClerk(p, dt);
    else if (p.role === 'cop') this.thinkCop(p, dt);
    else if (p.role === 'gang' && p.hostile && this.foe(p)) this.thinkHostile(p, dt, 16, 38);
    else
      switch (p.state) {
        case 'walk':
        case 'idle':
          this.walk(p, dt);
          break;
        case 'flee': {
          p.fleeT -= dt;
          let ax = h.x - p.fromX,
            az = h.z - p.fromZ;
          const l = Math.hypot(ax, az) || 1;
          ax /= l;
          az /= l;
          // wobble so crowds scatter
          const wob = Math.sin(this.time * 1.7 + h.seed * 20) * 0.5;
          const c = Math.cos(wob),
            s = Math.sin(wob);
          const fx = ax * c - az * s,
            fz = ax * s + az * c;
          this.moveTo(p, h.x + fx * 4, h.z + fz * 4, 5.2 + h.seed * 1.4, dt);
          h.cower = Math.max(0, h.cower - dt * 4);
          if (p.fleeT <= 0) this.assignWalk(p);
          break;
        }
        case 'cower':
          h.speed = 0;
          h.cower = Math.min(1, h.cower + dt * 5);
          if (p.stateT <= 0) {
            h.cower = 0;
            this.flee(p, pl.x, pl.z, rand(6, 12));
          }
          break;
        case 'fight': {
          if (pl.dead || p.stateT <= 0 || pl.inCar) {
            this.assignWalk(p);
            break;
          }
          const d = this.moveTo(p, pl.x, pl.z, 4.8, dt);
          if (d < 1.25) {
            h.speed = 0;
            if (p.fireCD <= 0) {
              p.fireCD = rand(0.7, 1.1);
              h.punch = 1;
              g.audio?.punch({ x: h.x, y: h.y + 1.4, z: h.z });
              pl.damage(rand(5, 9), h.x, h.z, false);
            }
          }
          if (d > 25) this.assignWalk(p);
          break;
        }
        default:
          this.walk(p, dt);
      }
    // stuck detection
    if (p.state !== 'cower' && p.state !== 'idle' && h.speed > 0.5) {
      const moved = Math.hypot(h.x - p.lastX, h.z - p.lastZ);
      if (moved < h.speed * dt * 0.25) p.stuckT += dt;
      else p.stuckT = Math.max(0, p.stuckT - dt);
      if (p.stuckT > 1.5) {
        p.stuckT = 0;
        if (p.state === 'walk') {
          p.corner = (p.corner + 2) % 4;
          if (p.cell) {
            cornerOf(p.cell, p.corner, TMP);
            p.tx = TMP.x;
            p.tz = TMP.z;
          }
        } else if (p.state === 'flee') {
          p.fromX = h.x + rand(-5, 5);
          p.fromZ = h.z + rand(-5, 5);
        }
      }
    }
    if (p.state !== 'cower') h.cower = Math.max(0, h.cower - dt * 3);
    this.collide(p);
    p.lastX = h.x;
    p.lastZ = h.z;
    // drowning
    if (h.y < -1) {
      p.hp -= dt * 20;
      if (p.hp <= 0) this.kill(p, 0, 0, 0, false);
    }
  }

  private walk(p: Ped, dt: number) {
    const h = p.h;
    if (!p.cell) {
      this.assignWalk(p);
      if (!p.cell) {
        h.speed = 0;
        return;
      }
    }
    if (p.state === 'idle') {
      h.speed = 0;
      p.idleT -= dt;
      if (p.idleT <= 0) p.state = 'walk';
      return;
    }
    const d = this.moveTo(p, p.tx, p.tz, p.walkSpeed, dt);
    if (d < 0.6) {
      const c = p.cell!;
      if (p.crossing) {
        p.crossing = false;
      } else if (Math.random() < 0.3) {
        // cross the street to a neighbouring block
        const k = p.corner;
        const sx = k === 1 || k === 2 ? 1 : -1;
        const sz = k >= 2 ? 1 : -1;
        const alongX = Math.random() < 0.5;
        const n = alongX ? gridCell(c.i + sx, c.j) : gridCell(c.i, c.j + sz);
        if (walkable(n)) {
          const tk = alongX ? cornerIdx(-sx, sz) : cornerIdx(sx, -sz);
          p.cell = n;
          p.corner = tk;
          cornerOf(n, tk, TMP);
          p.tx = TMP.x;
          p.tz = TMP.z;
          p.crossing = true;
          return;
        }
      }
      if (Math.random() < 0.08) {
        p.state = 'idle';
        p.idleT = rand(2, 6);
      }
      p.corner = (p.corner + p.dirStep) % 4;
      cornerOf(p.cell!, p.corner, TMP);
      p.tx = TMP.x;
      p.tz = TMP.z;
    }
  }

  /** Who this ped is after: the local player, or a remote one (p.target). */
  private foe(p: Ped) {
    if (!p.target) {
      const pl = this.g.player;
      if (pl.dead) return null;
      FOE.x = pl.x;
      FOE.y = pl.y;
      FOE.z = pl.z;
      return FOE;
    }
    const r = this.g.net.remotes.get(p.target);
    if (!r || r.hp <= 0 || r.h.dead || !r.snaps.length) return null;
    FOE.x = r.h.x;
    FOE.y = r.h.y;
    FOE.z = r.h.z;
    return FOE;
  }

  /** Clerk: keeps its post; cowers with hands up, or (armed and hostile) shoots from where it stands. */
  private thinkClerk(p: Ped, dt: number) {
    const h = p.h;
    const post = p.post!;
    if (p.hostile) {
      const f = this.foe(p);
      if (!f || !p.armed || Math.hypot(f.x - post.x, f.z - post.z) > 25) {
        p.hostile = false;
        p.target = 0;
      }
    }
    // back to the post if something shoved us
    const off = Math.hypot(h.x - post.x, h.z - post.z);
    if (off > 0.08) this.moveTo(p, post.x, post.z, off > 2 ? 2.5 : 1.2, dt, !p.hostile && p.state !== 'cower');
    else h.speed = 0;
    if (p.hostile) {
      p.state = 'idle';
      this.thinkHostile(p, dt, 0, 30, true);
      if (off > 0.08) h.speed = 1;
      return;
    }
    h.aim = Math.max(0, h.aim - dt * 3);
    if (p.state === 'cower') {
      h.speed = 0;
      h.cower = Math.min(1, h.cower + dt * 5);
      if (p.stateT <= 0) p.state = 'idle';
      return;
    }
    p.state = 'idle';
    p.idleT = 1e9;
    if (off <= 0.08) h.yaw = dampAngle(h.yaw, post.yaw, 6, dt);
  }

  // ------------------------------------------------------------------ navigation
  private navOf(p: Ped) {
    let n = this.navs.get(p);
    if (!n) {
      n = {
        path: [],
        pi: 0,
        ok: false,
        planT: 0,
        gx: 1e9,
        gz: 1e9,
        dirT: 0,
        direct: false,
        sx: p.h.x,
        sz: p.h.z,
        sampT: 0.6,
        stuck: 0,
        sideT: 0,
        side: 1,
        forceT: 0,
        lastT: -1,
        placeT: 0,
        mine: null,
        theirs: null,
        losT: 0,
        los: false,
        seenT: 0,
        strafeT: 0,
        strafe: 0,
        burst: 0,
        lkx: 1e9,
        lkz: 1e9,
        searchT: -1,
        srx: 0,
        srz: 0,
      };
      this.navs.set(p, n);
    }
    return n;
  }

  /** At most 3 route searches per frame across all peds. */
  private navBudget() {
    if (this.navStamp !== this.time) {
      this.navStamp = this.time;
      this.navLeft = 3;
    }
    return this.navLeft-- > 0;
  }

  /**
   * Like moveTo, but finds a way: straight when clear, else along the sidewalk corners;
   * in and out of shops through their door; side-steps when stuck. Returns the straight distance to tx,tz.
   */
  private navTo(p: Ped, tx: number, tz: number, speed: number, dt: number, face = true) {
    const h = p.h;
    const n = this.navOf(p);
    const d = Math.hypot(tx - h.x, tz - h.z);
    // first call after doing something else: restart stuck sampling
    if (this.time - n.lastT > 0.25) {
      n.sampT = 0.6;
      n.sx = h.x;
      n.sz = h.z;
      n.stuck = 0;
      n.dirT = 0;
      n.placeT = 0;
    }
    n.lastT = this.time;
    // shops: leave ours through its door, get into the target's through its door
    n.placeT -= dt;
    if (n.placeT <= 0) {
      n.placeT = 0.5;
      n.mine = placeAt(h.x, h.z);
      n.theirs = placeAt(tx, tz);
    }
    let gx = tx,
      gz = tz,
      room = false;
    const mp = n.mine,
      tp = n.theirs;
    if (mp && mp !== tp) {
      room = true;
      const ex = h.x - mp.ox,
        ez = h.z - mp.oz;
      if (Math.abs(ex * mp.ux + ez * mp.uz) > mp.door * 0.6 && ex * mp.fx + ez * mp.fz > 0.5) {
        gx = mp.ox + mp.fx * 1.2; // line up with the door first
        gz = mp.oz + mp.fz * 1.2;
      } else {
        gx = mp.ox - mp.fx * 2.6;
        gz = mp.oz - mp.fz * 2.6;
      }
    } else if (tp && tp !== mp) {
      const ex = h.x - tp.ox,
        ez = h.z - tp.oz;
      const ld = ex * tp.fx + ez * tp.fz;
      if (Math.abs(ex * tp.ux + ez * tp.uz) < tp.door + 0.3 && ld > -3.5) {
        room = true;
        if (ld < 0.8) {
          gx = tp.ox + tp.fx * 2;
          gz = tp.oz + tp.fz * 2;
        }
      } else {
        gx = tp.ox - tp.fx * 2.6;
        gz = tp.oz - tp.fz * 2.6;
      }
    }
    const gd = Math.hypot(gx - h.x, gz - h.z);
    n.forceT -= dt;
    n.dirT -= dt;
    if (n.dirT <= 0) {
      n.dirT = rand(0.25, 0.4);
      n.direct = room || mp !== null || gd < 3 || (n.forceT <= 0 && gd < 60 && lineClear(h.x, h.y + 0.9, h.z, gx, h.y + 0.9, gz));
    }
    let wx = gx,
      wz = gz;
    if (!n.direct) {
      n.planT -= dt;
      if ((n.planT <= 0 || Math.hypot(gx - n.gx, gz - n.gz) > 8) && this.navBudget()) {
        n.planT = rand(1.5, 2.5);
        n.gx = gx;
        n.gz = gz;
        n.ok = cornerRoute(h.x, h.z, gx, gz, n.path);
        n.pi = 0;
      }
      if (n.ok) {
        // skip the corners already reached
        while (n.pi < n.path.length) {
          const k = n.path[n.pi];
          cornerOf(CELLS[k >> 2], k & 3, TMP2);
          if (Math.hypot(TMP2.x - h.x, TMP2.z - h.z) > 1.3) break;
          n.pi++;
        }
        if (n.pi < n.path.length) {
          wx = TMP2.x;
          wz = TMP2.z;
        }
      }
    }
    // stuck: side-step for a moment, then stop trusting the straight line and replan
    n.sampT -= dt;
    if (n.sampT <= 0) {
      n.sampT = 0.6;
      const prog = Math.hypot(h.x - n.sx, h.z - n.sz);
      n.sx = h.x;
      n.sz = h.z;
      if (speed > 1 && gd > 1.5 && prog < speed * 0.18) {
        if (++n.stuck >= 2) {
          n.stuck = 0;
          n.sideT = rand(0.6, 1.1);
          n.side = -n.side;
          n.forceT = 4;
          n.direct = false;
          n.dirT = 4;
          n.planT = 0;
        }
      } else n.stuck = 0;
    }
    if (n.sideT > 0) {
      n.sideT -= dt;
      const ax = wx - h.x,
        az = wz - h.z;
      const l = Math.hypot(ax, az) || 1;
      wx = h.x + ((-az / l) * n.side - (ax / l) * 0.4) * 3;
      wz = h.z + ((ax / l) * n.side - (az / l) * 0.4) * 3;
    }
    this.moveTo(p, wx, wz, speed, dt, face);
    return d;
  }

  /** Lost sight of the player: go to where the police last saw them, then comb around it. */
  private search(p: Ped, dt: number) {
    const pol = this.g.police;
    const h = p.h;
    const n = this.navOf(p);
    h.aim = Math.max(0, h.aim - dt * 3);
    p.state = 'chase';
    if (Math.hypot(n.lkx - pol.lkX, n.lkz - pol.lkZ) > 4) {
      n.lkx = pol.lkX;
      n.lkz = pol.lkZ;
      n.searchT = -1;
    }
    if (n.searchT < 0) {
      if (this.navTo(p, n.lkx, n.lkz, 5.2, dt) < 3) n.searchT = 0;
      return;
    }
    n.searchT -= dt;
    if (n.searchT <= 0 || Math.hypot(n.srx - h.x, n.srz - h.z) < 1.5) {
      const a = Math.random() * Math.PI * 2,
        r = rand(4, 16);
      n.srx = n.lkx + Math.cos(a) * r;
      n.srz = n.lkz + Math.sin(a) * r;
      n.searchT = rand(4, 7);
    }
    this.navTo(p, n.srx, n.srz, 3.2, dt);
  }

  /** A cop about to shoot: another cop or a police car in the line of fire. */
  private lineBlocked(p: Ped, tx: number, tz: number, d: number) {
    const h = p.h;
    const dx = (tx - h.x) / d,
      dz = (tz - h.z) / d;
    for (const o of this.list) {
      if (o === p || o.role !== 'cop' || o.h.dead) continue;
      const ox = o.h.x - h.x,
        oz = o.h.z - h.z;
      const t = ox * dx + oz * dz;
      if (t < 0.5 || t > d - 0.5) continue;
      if (Math.abs(ox * dz - oz * dx) < 0.8) return true;
    }
    if (d < 4) return false;
    const r = this.g.vehicles.raycast(h.x, h.y + 1.3, h.z, dx, 0, dz, d - 3);
    return !!r && r.v.kind === 'police' && r.v !== this.g.player.inCar;
  }

  /** Armed hostile behaviour (gang, cops at 2+ stars, armed clerks). keep: distance it fights from. */
  private thinkHostile(p: Ped, dt: number, keep: number, range: number, still = false) {
    const g = this.g;
    const h = p.h;
    const f = this.foe(p);
    if (!f) {
      h.aim = Math.max(0, h.aim - dt * 3);
      h.speed = 0;
      return;
    }
    const n = this.navOf(p);
    const tx = f.x,
      ty = f.y,
      tz = f.z;
    const dx = tx - h.x,
      dz = tz - h.z;
    const d = Math.hypot(dx, dz) || 0.01;
    const cop = p.role === 'cop',
      swat = cop && p.outfit === OUTFIT.swat,
      stars = g.police.stars;
    if (h.weapon === 0) h.weapon = swat ? 6 : cop && stars >= 4 ? 3 : 1;
    // bat: walk right up to the target; throwables: from closer than a gun
    if (h.weapon === 5) keep = 1.5;
    else if (h.weapon >= 8) range = Math.min(range, 38);
    const eyeY = h.y + 1.5;
    n.losT -= dt;
    if (n.losT <= 0) {
      n.losT = rand(0.15, 0.25);
      n.los = d < range && lineClear(h.x, eyeY, h.z, tx, ty + 1.3, tz);
    }
    if (n.los && d < range) {
      n.seenT += dt;
      const want = Math.atan2(dx, dz);
      if (still) h.speed = 0;
      else if (d > keep) this.navTo(p, tx, tz, 4.4, dt, false);
      else if (d < 4 && h.weapon !== 5) this.moveTo(p, h.x - dx, h.z - dz, 3, dt, false);
      else {
        // in range: sidestep now and then instead of standing still
        n.strafeT -= dt;
        if (n.strafeT <= 0) {
          n.strafeT = rand(1, 2.5);
          n.strafe = Math.random() < 0.35 ? 0 : Math.random() < 0.5 ? -1 : 1;
        }
        if (n.strafe) this.moveTo(p, h.x - (dz / d) * n.strafe * 2, h.z + (dx / d) * n.strafe * 2, 2.2, dt, false);
        else h.speed = 0;
      }
      h.yaw = dampAngle(h.yaw, want, 12, dt);
      h.aim = Math.min(1, h.aim + dt * 5);
      h.aimPitch = Math.atan2(ty + 1.1 - eyeY, d);
      if (p.fireCD <= 0 && n.seenT > 0.25 && Math.abs(wrapAngle(h.yaw - want)) < 0.3) {
        if (cop && this.lineBlocked(p, tx, tz, d)) {
          // a colleague or a police car in the way: move aside first
          p.fireCD = 0.3;
          if (!still) {
            n.strafe = n.strafe || 1;
            n.strafeT = Math.max(n.strafeT, 0.8);
          }
        } else {
          const kind = h.weapon as WeaponKind;
          if (kind === 2 || kind === 6) {
            // automatic: short bursts
            if (n.burst <= 0) n.burst = 3 + Math.floor(Math.random() * 3);
            n.burst--;
            p.fireCD = n.burst > 0 ? (kind === 2 ? 0.085 : 0.11) : rand(0.6, 1.2);
          } else p.fireCD = kind === 3 ? rand(1.1, 1.6) : kind === 7 ? rand(1.6, 2.4) : kind >= 8 ? rand(3, 5) : kind === 5 ? 0.7 : rand(0.45, 0.9);
          // aim: rank and wanted level, worse on the move and right after spotting the target
          const base = p.accuracy;
          let acc = cop ? (swat ? 0.5 : 0.2) + 0.06 * stars : base;
          if (h.speed > 1) acc *= 0.65;
          if (n.seenT < 0.8) acc *= 0.5 + n.seenT * 0.6;
          p.accuracy = acc;
          g.weapons.npcFire(p, kind, tx, ty + 1.1, tz, d);
          p.accuracy = base;
        }
      }
      return;
    }
    n.seenT = 0;
    h.aim = Math.max(0, h.aim - dt * 3);
    if (still) {
      h.speed = 0;
      h.yaw = dampAngle(h.yaw, Math.atan2(dx, dz), 4, dt);
      return;
    }
    if (cop && !p.target) {
      // someone has eyes on the player (radio): close in; else search where they were last seen
      if (g.police.seen) this.navTo(p, tx, tz, 5.6, dt);
      else this.search(p, dt);
      return;
    }
    if (p.role === 'gang' && d > 70) {
      p.hostile = false;
      p.target = 0;
      this.assignWalk(p);
      return;
    }
    this.navTo(p, tx, tz, 5.2, dt);
  }

  private thinkCop(p: Ped, dt: number) {
    const g = this.g;
    const h = p.h;
    const pl = g.player;
    const pol = g.police;
    const stars = pol.stars;
    // crew called back: run to the nearer door of the car
    const car = pol.recall(p);
    if (car) {
      car.doorPos(TMP, 1);
      let x = TMP.x,
        z = TMP.z;
      car.doorPos(TMP, -1);
      if ((TMP.x - h.x) ** 2 + (TMP.z - h.z) ** 2 < (x - h.x) ** 2 + (z - h.z) ** 2) {
        x = TMP.x;
        z = TMP.z;
      }
      h.aim = Math.max(0, h.aim - dt * 3);
      p.state = 'chase';
      this.navTo(p, x, z, 5.4, dt);
      return;
    }
    // shot by another player: fight them (no arrest, that's their own police's job)
    if (p.target && p.hostile) {
      this.thinkHostile(p, dt, 14, 45);
      return;
    }
    if (stars === 0 || pl.dead) {
      h.aim = Math.max(0, h.aim - dt * 3);
      h.weapon = 0;
      p.hostile = false;
      // go back to patrol
      if (p.state !== 'walk' && p.state !== 'idle') this.assignWalk(p);
      this.walk(p, dt);
      return;
    }
    const d = Math.hypot(pl.x - h.x, pl.z - h.z);
    // roadblock: hold the spot until the player comes close
    const post = pol.guard(p);
    if (post && d > 45) {
      p.state = 'chase';
      if (Math.hypot(post.x - h.x, post.z - h.z) > 2) {
        h.aim = Math.max(0, h.aim - dt * 3);
        this.navTo(p, post.x, post.z, 4, dt);
      } else this.thinkHostile(p, dt, 0, 70, true);
      return;
    }
    // no running after a car speeding off: shoot while in range, then back to patrol
    const pc = pl.inCar;
    if (pc && d > 40 && !p.car && (Math.abs(pc.speed) > 4 || d > 80)) {
      if (stars >= 2 && d < 60) {
        p.state = 'chase';
        this.thinkHostile(p, dt, 0, 60, true);
        return;
      }
      h.aim = Math.max(0, h.aim - dt * 3);
      if (p.state !== 'walk' && p.state !== 'idle') this.assignWalk(p);
      this.walk(p, dt);
      return;
    }
    p.state = 'chase';
    if (stars >= 2 || p.hostile) {
      this.thinkHostile(p, dt, p.outfit === OUTFIT.swat ? 12 : stars >= 4 ? 10 : 14, 45);
      if (d < 1.6 && !pc && pl.speed < 2.5) pol.arrestProgress(dt);
      return;
    }
    // 1 star: run and arrest
    if (pol.searching) {
      this.search(p, dt);
      return;
    }
    h.weapon = 1;
    h.aim = Math.min(1, h.aim + dt * 3);
    if (pc) {
      pc.doorPos(TMP);
      const dd = this.navTo(p, TMP.x, TMP.z, 5.6, dt);
      if (dd < 2.2 && Math.abs(pc.speed) < 1.2) pol.arrestProgress(dt);
    } else {
      const dd = this.navTo(p, pl.x, pl.z, 5.8, dt);
      if (dd < 1.4) {
        h.speed = 0;
        if (pl.speed < 3) pol.arrestProgress(dt);
      }
    }
  }
}

/** Ray vs one human (uses VO/VD set by the caller). */
function humanRay(h: Human, maxT: number): { t: number; head: boolean } | null {
  const sc = h.look.height;
  if (!h.dead) {
    // quick reject
    VA.set(h.x - VO.x, h.y + 1 - VO.y, h.z - VO.z);
    const along = VA.dot(VD);
    if (along < -1 || along > maxT + 1) return null;
    if (VA.lengthSq() - along * along > 2.2) return null;
    const crouch = h.cower * 0.45;
    VB.set(h.x, h.y + (1.64 - crouch) * sc, h.z);
    const th = raySphere(VO, VD, VB, 0.15);
    VA.set(h.x, h.y + 0.25, h.z);
    VB.set(h.x, h.y + (1.42 - crouch) * sc, h.z);
    const tb = rayCapsule(VO, VD, VA, VB, 0.25 * h.look.build);
    if (th >= 0 && th < maxT && (tb < 0 || th <= tb + 0.05)) return { t: th, head: true };
    if (tb >= 0 && tb < maxT) return { t: tb, head: false };
    return null;
  }
  VA.set(h.px - VO.x, h.py - VO.y, h.pz - VO.z);
  const along = VA.dot(VD);
  if (along < -1.5 || along > maxT + 1.5) return null;
  if (VA.lengthSq() - along * along > 2.5) return null;
  VU.set(0, 1, 0).applyQuaternion(h.q);
  VA.set(h.px, h.py, h.pz).addScaledVector(VU, -0.7);
  VB.set(h.px, h.py, h.pz).addScaledVector(VU, 0.75);
  const t = rayCapsule(VO, VD, VA, VB, 0.24);
  if (t >= 0 && t < maxT) return { t, head: false };
  return null;
}

/** Ray vs a single human (for the player). */
export function rayHuman(h: Human, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, maxT: number) {
  VO.set(ox, oy, oz);
  VD.set(dx, dy, dz);
  return humanRay(h, maxT);
}
