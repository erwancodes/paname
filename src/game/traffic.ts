// AI traffic: cars follow the road graph (lanes, turns, the Etoile roundabout, traffic lights).
import { EDGES, NODES, RING_NODE, ETOILE, lanePos, lightState, nearestEdge, type Edge, type Axis } from '../world/layout';
import { clamp, rand, pick, lerp } from '../util';
import { pickTrafficKind, type Vehicle, type CarKind } from './vehicles';
import type { Game } from './game';

interface Stop {
  x: number;
  z: number;
  node: number;
  axis: Axis;
}
export type AIMode = 'drive' | 'flee' | 'chase' | 'goto';
export interface CarAI {
  mode: AIMode;
  px: number[];
  pz: number[];
  cap: number[];
  stops: Stop[];
  edge: number; // last edge appended
  lane: number;
  head: number;
  cruise: number;
  stuckT: number;
  reverseT: number;
  fleeT: number;
  hornT: number;
  /** route goal (goal-driven cars: police, emergency vehicles) */
  tx: number;
  tz: number;
  /** time until the next A* replan */
  replanT: number;
  aggro: number;
  /** A* route: edge ids to take after `edge`, next index, goal it was planned for */
  route?: number[];
  routeI?: number;
  rgx?: number;
  rgz?: number;
}

const P = { x: 0, z: 0 };
const Q = { x: 0, z: 0 };
const L = { x: 0, z: 0 };
const RING_R = 44;
const SPEED_ROAD = 13.5;
const SPEED_TURN = 6.5;
const SPEED_RING = 9;

function headingOf(e: Edge) {
  if (e.axis === 'x') return e.dir > 0 ? 0 : Math.PI;
  return e.dir > 0 ? Math.PI / 2 : -Math.PI / 2;
}

export function newAI(): CarAI {
  return {
    mode: 'drive',
    px: [],
    pz: [],
    cap: [],
    stops: [],
    edge: -1,
    lane: 0,
    head: 0,
    cruise: rand(0.85, 1.15),
    stuckT: 0,
    reverseT: 0,
    fleeT: 0,
    hornT: 0,
    tx: 0,
    tz: 0,
    replanT: 0,
    aggro: 0,
    route: [],
    routeI: 0,
    rgx: 1e9,
    rgz: 1e9,
  };
}

function pushPt(ai: CarAI, x: number, z: number, cap: number) {
  const n = ai.px.length;
  if (n > 0 && Math.hypot(ai.px[n - 1] - x, ai.pz[n - 1] - z) < 0.5) {
    ai.cap[n - 1] = Math.min(ai.cap[n - 1], cap);
    return;
  }
  ai.px.push(x);
  ai.pz.push(z);
  ai.cap.push(cap);
}

/** Quadratic bezier from (ax,az) heading ha to (bx,bz) heading hb. */
function bezier(ai: CarAI, ax: number, az: number, ha: number, bx: number, bz: number, hb: number, cap: number, uturn = false) {
  const fax = Math.sin(ha),
    faz = Math.cos(ha);
  const fbx = Math.sin(hb),
    fbz = Math.cos(hb);
  let cx: number, cz: number;
  const den = fax * fbz - faz * fbx;
  if (uturn) {
    cx = (ax + bx) / 2 + fax * 9;
    cz = (az + bz) / 2 + faz * 9;
  } else if (Math.abs(den) < 0.05) {
    cx = (ax + bx) / 2;
    cz = (az + bz) / 2;
  } else {
    // a + t*fa = b - u*fb  -> solve for t
    const dx = bx - ax,
      dz = bz - az;
    const t = (dx * fbz - dz * fbx) / den;
    const tt = clamp(t, 0, Math.hypot(dx, dz) * 1.2);
    cx = ax + fax * tt;
    cz = az + faz * tt;
  }
  const len = Math.hypot(bx - ax, bz - az);
  const n = clamp(Math.round(len / 3), 4, 10);
  for (let i = 1; i <= n; i++) {
    const t = i / n,
      u = 1 - t;
    pushPt(ai, u * u * ax + 2 * u * t * cx + t * t * bx, u * u * az + 2 * u * t * cz + t * t * bz, cap);
  }
}

function appendEdge(ai: CarAI, e: Edge, k: number, sFrom: number, cruise: number) {
  lanePos(e, k, sFrom, P);
  pushPt(ai, P.x, P.z, SPEED_ROAD * cruise);
  // intermediate points every 25 m so pure pursuit stays on the lane
  const dir = Math.sign(e.s1 - sFrom) || 1;
  const len = Math.abs(e.s1 - sFrom);
  for (let d = 25; d < len - 5; d += 25) {
    lanePos(e, k, sFrom + dir * d, P);
    pushPt(ai, P.x, P.z, SPEED_ROAD * cruise);
  }
  lanePos(e, k, e.s1, P);
  pushPt(ai, P.x, P.z, (e.onBridge ? 15 : SPEED_ROAD) * cruise);
  const n = NODES[e.to];
  if (n.lights) ai.stops.push({ x: P.x, z: P.z, node: n.id, axis: e.axis });
  ai.edge = e.id;
  ai.lane = k;
}

/** Choose the next edge out of the end node of e. Optional goal biases the choice. */
function chooseNext(e: Edge, goalX?: number, goalZ?: number): Edge {
  const n = NODES[e.to];
  const outs = n.out.map((id) => EDGES[id]).filter((o) => o.id !== e.rev);
  if (outs.length === 0) return EDGES[e.rev];
  if (goalX !== undefined && goalZ !== undefined) {
    // greedy: pick the out edge whose end node is closest to the goal (with a little noise)
    let best = outs[0],
      bd = Infinity;
    for (const o of outs) {
      const m = NODES[o.to];
      const d = Math.hypot(m.x - goalX, m.z - goalZ) + rand(0, 6);
      if (d < bd) {
        bd = d;
        best = o;
      }
    }
    // allow U-turn if the goal is behind us
    const back = EDGES[e.rev];
    const mb = NODES[back.to];
    if (Math.hypot(mb.x - goalX, mb.z - goalZ) + 40 < bd) return back;
    return best;
  }
  const h0 = headingOf(e);
  let tot = 0;
  const w = outs.map((o) => {
    if (n.ring) return 1;
    const straight = Math.abs(Math.sin(headingOf(o) - h0)) < 0.1 && Math.cos(headingOf(o) - h0) > 0;
    const ww = straight ? 2.2 : 1;
    tot += ww;
    return ww;
  });
  if (n.ring) return pick(outs);
  let r = Math.random() * tot;
  for (let i = 0; i < outs.length; i++) {
    r -= w[i];
    if (r <= 0) return outs[i];
  }
  return outs[outs.length - 1];
}

// ---- routing: A* over the road graph toward (ai.tx, ai.tz), shared by every goal-driven car
const U_TURN_COST = 45,
  TURN_COST = 6,
  RING_COST = 30,
  REPLAN_MOVE = 20;
let rG: Float64Array, rVia: Int32Array, rSeen: Int32Array, rDone: Int32Array, hN: Int32Array, hF: Float64Array;
let rStamp = 0,
  hLen = 0,
  routeBudget = 1; // searches left this frame (reset by Traffic.update)

function hPush(n: number, f: number) {
  let i = hLen++;
  while (i > 0) {
    const p = (i - 1) >> 1;
    if (hF[p] <= f) break;
    hN[i] = hN[p];
    hF[i] = hF[p];
    i = p;
  }
  hN[i] = n;
  hF[i] = f;
}
function hPop() {
  const top = hN[0];
  const n = hN[--hLen],
    f = hF[hLen];
  let i = 0;
  for (;;) {
    let c = 2 * i + 1;
    if (c >= hLen) break;
    if (c + 1 < hLen && hF[c + 1] < hF[c]) c++;
    if (hF[c] >= f) break;
    hN[i] = hN[c];
    hF[i] = hF[c];
    i = c;
  }
  hN[i] = n;
  hF[i] = f;
  return top;
}

/** Plans ai.route from the end of the committed path (EDGES[ai.edge].to) to (ai.tx, ai.tz). */
function planRoute(ai: CarAI) {
  if (!rG) {
    const nn = NODES.length,
      ne = EDGES.length + 8;
    rG = new Float64Array(nn);
    rVia = new Int32Array(nn);
    rSeen = new Int32Array(nn);
    rDone = new Int32Array(nn);
    hN = new Int32Array(ne);
    hF = new Float64Array(ne);
  }
  const route = ai.route ?? (ai.route = []);
  route.length = 0;
  ai.routeI = 0;
  ai.rgx = ai.tx;
  ai.rgz = ai.tz;
  ai.replanT = rand(0.9, 1.2);
  if (ai.edge < 0) return false;
  const gx = ai.tx,
    gz = ai.tz;
  const ge = nearestEdge(gx, gz).edge;
  const e0 = EDGES[ai.edge];
  const start = e0.to;
  const stamp = ++rStamp;
  hLen = 0;
  rSeen[start] = stamp;
  rG[start] = 0;
  rVia[start] = e0.id;
  hPush(start, Math.hypot(NODES[start].x - gx, NODES[start].z - gz));
  let best = Infinity,
    bestN = -1;
  while (hLen > 0 && hF[0] < best) {
    const n = hPop();
    if (rDone[n] === stamp) continue;
    rDone[n] = stamp;
    const N = NODES[n];
    const g0 = rG[n];
    // the goal lies on edge ge: finish from either end
    if (n === ge.from || n === ge.to) {
      const t = g0 + Math.hypot(N.x - gx, N.z - gz);
      if (t < best) {
        best = t;
        bestN = n;
      }
    }
    const via = EDGES[rVia[n]];
    const hv = headingOf(via);
    for (const id of N.out) {
      const o = EDGES[id];
      const m = o.to;
      if (rDone[m] === stamp) continue;
      let c = o.len;
      if (id === via.rev) c += U_TURN_COST;
      else if (N.ring) c += RING_COST;
      else if (Math.abs(Math.sin(headingOf(o) - hv)) > 0.1) c += TURN_COST;
      const g1 = g0 + c;
      if (rSeen[m] === stamp && g1 >= rG[m]) continue;
      rSeen[m] = stamp;
      rG[m] = g1;
      rVia[m] = id;
      hPush(m, g1 + Math.hypot(NODES[m].x - gx, NODES[m].z - gz));
    }
  }
  if (bestN < 0) return false;
  for (let n = bestN, guard = 0; n !== start && guard < 4000; guard++) {
    const id = rVia[n];
    route.push(id);
    n = EDGES[id].from;
  }
  route.reverse();
  // then drive onto the goal edge itself
  route.push(ge.from === bestN ? ge.id : ge.rev);
  return true;
}

/** Next edge out of e for a goal-driven car: follow the A* route, (re)plan if needed, greedy fallback. */
function routeNext(ai: CarAI, e: Edge): Edge {
  const r = ai.route;
  if (r) {
    for (let i = ai.routeI ?? 0; i < r.length; i++) {
      if (EDGES[r[i]].from === e.to) {
        ai.routeI = i + 1;
        return EDGES[r[i]];
      }
    }
  }
  if (routeBudget > 0) {
    routeBudget--;
    if (planRoute(ai) && ai.route!.length) {
      ai.routeI = 1;
      return EDGES[ai.route![0]];
    }
  }
  return chooseNext(e, ai.tx, ai.tz);
}

/** True if the route already knows the edge after the committed path. */
function routeReady(ai: CarAI) {
  const r = ai.route;
  if (!r || ai.edge < 0) return false;
  const to = EDGES[ai.edge].to;
  for (let i = ai.routeI ?? 0; i < r.length; i++) if (EDGES[r[i]].from === to) return true;
  return false;
}

function extend(ai: CarAI, goal: boolean) {
  const e = EDGES[ai.edge];
  const next = goal ? routeNext(ai, e) : chooseNext(e);
  const n = NODES[e.to];
  lanePos(e, ai.lane, e.s1, P);
  const h0 = headingOf(e),
    h1 = headingOf(next);
  const cruise = ai.cruise;
  if (n.ring) {
    lanePos(next, 0, next.s0, Q);
    const phiIn = Math.atan2(P.z - ETOILE.z, P.x - ETOILE.x);
    const phiOut = Math.atan2(Q.z - ETOILE.z, Q.x - ETOILE.x);
    const ta = phiIn - 0.35;
    let tb = phiOut + 0.35;
    let delta = ta - tb;
    while (delta <= 0.2) delta += Math.PI * 2;
    while (delta > Math.PI * 2 + 0.2) delta -= Math.PI * 2;
    tb = ta - delta;
    const ax = ETOILE.x + RING_R * Math.cos(ta),
      az = ETOILE.z + RING_R * Math.sin(ta);
    bezier(ai, P.x, P.z, h0, ax, az, Math.PI - ta, SPEED_RING * cruise);
    const steps = Math.max(2, Math.round((delta * RING_R) / 5));
    for (let i = 1; i <= steps; i++) {
      const th = ta - (delta * i) / steps;
      pushPt(ai, ETOILE.x + RING_R * Math.cos(th), ETOILE.z + RING_R * Math.sin(th), SPEED_RING * cruise);
    }
    bezier(ai, ETOILE.x + RING_R * Math.cos(tb), ETOILE.z + RING_R * Math.sin(tb), Math.PI - tb, Q.x, Q.z, h1, SPEED_RING * cruise);
    appendEdge(ai, next, 0, next.s0, cruise);
    return;
  }
  const cross = Math.sin(h1 - h0); // >0: turning left (heading increases = yaw left)
  const uturn = next.id === e.rev;
  let k2: number;
  if (uturn) k2 = 0;
  else if (Math.abs(cross) < 0.1) k2 = Math.min(ai.lane, next.lanes - 1);
  else if (cross < 0) k2 = next.lanes - 1; // right turn: outer lane
  else k2 = 0; // left turn: inner lane
  lanePos(next, k2, next.s0, Q);
  const cap = uturn ? 4 : Math.abs(cross) < 0.1 ? SPEED_ROAD * cruise : SPEED_TURN;
  bezier(ai, P.x, P.z, h0, Q.x, Q.z, h1, cap, uturn);
  appendEdge(ai, next, k2, next.s0, cruise);
}

function remaining(ai: CarAI) {
  let d = 0;
  for (let i = ai.head + 1; i < ai.px.length; i++) d += Math.hypot(ai.px[i] - ai.px[i - 1], ai.pz[i] - ai.pz[i - 1]);
  return d;
}

/** (Re)build the path from the nearest lane to a vehicle. */
export function planFrom(v: Vehicle, ai: CarAI) {
  ai.px.length = ai.pz.length = ai.cap.length = 0;
  ai.stops.length = 0;
  ai.head = 0;
  // find a nearby edge whose direction agrees with the car heading
  const ne = nearestEdge(v.x, v.z);
  let e = ne.edge;
  const fx = Math.sin(v.h),
    fz = Math.cos(v.h);
  const ex = e.axis === 'z' ? e.dir : 0,
    ez = e.axis === 'x' ? e.dir : 0;
  if (ex * fx + ez * fz < 0) e = EDGES[e.rev];
  const t = e.axis === 'x' ? v.z : v.x;
  const lo = Math.min(e.s0, e.s1),
    hi = Math.max(e.s0, e.s1);
  // start a few metres ahead of the car along the edge
  let s = clamp(t + Math.sign(e.s1 - e.s0) * 6, lo, hi);
  const k = e.lanes > 1 ? Math.floor(Math.random() * e.lanes) : 0;
  if (Math.abs(e.s1 - s) < 3) s = e.s1;
  appendEdge(ai, e, k, s, ai.cruise);
}

export class Traffic {
  target = 40;
  parkedTarget = 14;
  private spawnT = 0;
  private time = 0;
  enabled = true;

  constructor(private g: Game) {}

  get cars() {
    return this.g.vehicles.list;
  }

  spawnCar(kind: CarKind, e: Edge, s: number, k: number, driver: 'ai' | 'cop' = 'ai') {
    lanePos(e, k, s, P);
    const v = this.g.vehicles.spawn(kind, P.x, P.z, headingOf(e));
    v.driver = driver;
    const ai = newAI();
    v.ai = ai;
    appendEdge(ai, e, k, s, ai.cruise);
    const sp = SPEED_ROAD * ai.cruise * 0.8;
    v.vx = Math.sin(v.h) * sp;
    v.vz = Math.cos(v.h) * sp;
    v.lightsOn = true;
    return v;
  }

  private freeSpot(x: number, z: number, r: number) {
    for (const o of this.cars) if (Math.abs(o.x - x) < r && Math.abs(o.z - z) < r && Math.hypot(o.x - x, o.z - z) < r) return false;
    return true;
  }

  /** Random lane point on the network at a distance band from (x,z). */
  findSpawn(x: number, z: number, dMin: number, dMax: number, tries = 14) {
    for (let i = 0; i < tries; i++) {
      const e = EDGES[Math.floor(Math.random() * EDGES.length)];
      if (e.len < 12) continue;
      const s = lerp(e.s0, e.s1, rand(0.1, 0.8));
      const k = Math.floor(Math.random() * e.lanes);
      lanePos(e, k, s, P);
      const d = Math.hypot(P.x - x, P.z - z);
      if (d < dMin || d > dMax) continue;
      if (!this.freeSpot(P.x, P.z, 12)) continue;
      return { e, s, k, x: P.x, z: P.z };
    }
    return null;
  }

  update(dt: number) {
    this.time += dt;
    routeBudget = 1;
    const g = this.g;
    const pl = g.player;
    const ox = pl.x,
      oz = pl.z;
    // ---- population
    this.spawnT -= dt;
    if (this.spawnT <= 0 && this.enabled) {
      this.spawnT = 0.25;
      let n = 0,
        np = 0;
      for (const v of this.cars) {
        const d = v.proxyOf ? (v.ptype === 0 ? 'ai' : v.ptype === 1 ? 'parked' : '') : v.driver;
        if (d === 'ai') n++;
        else if (d === 'parked') np++;
      }
      const tgt = g.police.stars >= 3 ? Math.round(this.target * 0.8) : this.target;
      if (n < tgt) {
        const sp = this.findSpawn(ox, oz, n < tgt * 0.5 ? 90 : 120, 250);
        if (sp && g.net.mine(sp.x, sp.z)) {
          const kind: CarKind = pickTrafficKind(false);
          this.spawnCar(kind, sp.e, sp.s, sp.k);
        }
      }
      if (np < this.parkedTarget) this.spawnParked(ox, oz);
      // despawn
      for (let i = this.cars.length - 1; i >= 0; i--) {
        const v = this.cars[i];
        if (v === g.vehicles.player || v === g.player.lastCar || v.driver === 'remote' || v.proxyOf || v === g.net.myCar) continue;
        let d = Math.hypot(v.x - ox, v.z - oz);
        const far = v.driver === 'parked' ? 270 : v.driver === 'cop' ? 380 : 330;
        // still near another player: keep simulating it for them
        if (d > far * 0.9 && g.net.remotes.size) d = Math.min(d, g.net.minRemoteDist(v.x, v.z));
        if (d > far || (v.dead && d > 220) || (v.sinking > 12 && d > 40)) {
          g.onVehicleRemoved(v);
          g.vehicles.remove(v);
        }
      }
    }
    // ---- drive
    for (const v of this.cars) {
      if (!v.ai) continue;
      if (v.driver === 'ai') this.drive(v, v.ai as CarAI, dt);
    }
  }

  private spawnParked(ox: number, oz: number) {
    for (let i = 0; i < 10; i++) {
      const e = EDGES[Math.floor(Math.random() * EDGES.length)];
      if (!e.parking || e.len < 30) continue;
      const carriage = e.median / 2 + e.lanes * e.laneW;
      if (carriage > e.w / 2 - 1) continue;
      const s = lerp(e.s0, e.s1, rand(0.15, 0.85));
      const off = carriage + 1.1;
      const x = e.axis === 'x' ? e.c - e.dir * off : s;
      const z = e.axis === 'x' ? s : e.c + e.dir * off;
      const d = Math.hypot(x - ox, z - oz);
      if (d < 60 || d > 200) continue;
      if (!this.g.net.mine(x, z)) continue;
      if (!this.freeSpot(x, z, 7)) continue;
      const kind: CarKind = pickTrafficKind(true);
      const v = this.g.vehicles.spawn(kind, x, z, headingOf(e) + rand(-0.03, 0.03));
      v.driver = 'parked';
      return;
    }
  }

  /** Make an AI car flee (after gunfire / carjack nearby). */
  scare(v: Vehicle, t = 12) {
    if (v.driver !== 'ai' || !v.ai) return;
    const ai = v.ai as CarAI;
    ai.mode = 'flee';
    ai.fleeT = Math.max(ai.fleeT, t);
  }

  /**
   * Shared driving routine (also used by police cars and emergency vehicles).
   * goal: route to (ai.tx, ai.tz) with A* on the road graph (replanned ~1 s or when the goal moves > 20 m).
   * arrive: with goal, brake to stop about `arrive` metres from the goal where the path passes it.
   */
  drive(
    v: Vehicle,
    ai: CarAI,
    dt: number,
    opts?: { goal?: boolean; ignoreLights?: boolean; speedK?: number; ram?: Vehicle | null; arrive?: number },
  ) {
    if (v.dead || v.onFire) {
      v.inThrottle = 0;
      v.inBrake = 1;
      return;
    }
    const g = this.g;
    if (ai.mode === 'flee') {
      ai.fleeT -= dt;
      if (ai.fleeT <= 0) ai.mode = 'drive';
    }
    const fleeing = ai.mode === 'flee';
    const goal = !!opts?.goal;
    const ignoreLights = fleeing || !!opts?.ignoreLights;
    const speedK = (opts?.speedK ?? 1) * (fleeing ? 1.7 : 1);
    if (ai.px.length === 0 || ai.edge < 0) planFrom(v, ai);
    if (goal) {
      ai.replanT -= dt;
      const moved = Math.hypot(ai.tx - (ai.rgx ?? 1e9), ai.tz - (ai.rgz ?? 1e9)) > REPLAN_MOVE;
      if ((ai.replanT <= 0 || moved) && routeBudget > 0) {
        routeBudget--;
        planRoute(ai);
      }
    }
    const fx = Math.sin(v.h),
      fz = Math.cos(v.h);
    const vF = v.speed;
    // advance head
    const look = clamp(4 + Math.abs(vF) * 0.6, 5.5, 16);
    while (ai.head < ai.px.length - 1) {
      const dx = ai.px[ai.head] - v.x,
        dz = ai.pz[ai.head] - v.z;
      const d = Math.hypot(dx, dz);
      if (d < Math.max(3, look * 0.5) || (dx * fx + dz * fz < 0 && d < 14)) ai.head++;
      else break;
    }
    // off path?
    {
      const dx = ai.px[ai.head] - v.x,
        dz = ai.pz[ai.head] - v.z;
      if (Math.hypot(dx, dz) > 22) {
        planFrom(v, ai);
      }
    }
    // extend path (a goal car waits a few frames for a route search if it can)
    if (ai.px.length - ai.head < 30) {
      const rem = remaining(ai);
      if (rem < 60 && (!goal || rem < 25 || routeBudget > 0 || routeReady(ai))) extend(ai, goal);
    }
    // trim
    if (ai.head > 40) {
      ai.px.splice(0, ai.head - 4);
      ai.pz.splice(0, ai.head - 4);
      ai.cap.splice(0, ai.head - 4);
      ai.head = 4;
    }
    // target point at lookahead distance
    let tx = ai.px[ai.px.length - 1],
      tz = ai.pz[ai.pz.length - 1];
    for (let i = ai.head; i < ai.px.length; i++) {
      if (Math.hypot(ai.px[i] - v.x, ai.pz[i] - v.z) >= look) {
        tx = ai.px[i];
        tz = ai.pz[i];
        break;
      }
    }
    if (opts?.ram && Math.hypot(opts.ram.x - v.x, opts.ram.z - v.z) < 45) {
      // aim straight at the target (with a velocity lead)
      const r = opts.ram;
      const lead = clamp(Math.hypot(r.x - v.x, r.z - v.z) / 25, 0, 1.2);
      tx = r.x + r.vx * lead;
      tz = r.z + r.vz * lead;
    }
    v.toLocal(tx, tz, L);
    const Ld = Math.max(2, Math.hypot(L.x, L.z));
    const alpha = Math.atan2(L.x, L.z);
    const steer = Math.atan((2 * v.spec.wb * Math.sin(alpha)) / Ld);
    const sMax = v.spec.steerMax * lerp(1, 0.22, clamp(Math.abs(vF) / 38, 0, 1));
    let inSteer = clamp(steer / Math.max(0.05, sMax), -1, 1);
    // ---- target speed
    const A = 4.5;
    let vt = 99;
    let acc = Math.hypot(ai.px[ai.head] - v.x, ai.pz[ai.head] - v.z);
    for (let i = ai.head; i < ai.px.length && acc < 90; i++) {
      if (i > ai.head) acc += Math.hypot(ai.px[i] - ai.px[i - 1], ai.pz[i] - ai.pz[i - 1]);
      const c = ai.cap[i] * (ai.cap[i] > SPEED_TURN + 0.5 ? speedK : Math.min(speedK, 1.6));
      vt = Math.min(vt, Math.sqrt(c * c + 2 * A * acc));
    }
    // arrival: stop `arrive` metres short of the goal, where the path passes closest to it
    if (goal && opts?.arrive !== undefined) {
      const ar = opts.arrive;
      let s = Math.hypot(ai.px[ai.head] - v.x, ai.pz[ai.head] - v.z),
        bs = 0,
        bd = Math.hypot(v.x - ai.tx, v.z - ai.tz);
      for (let i = ai.head; i < ai.px.length && s < 120; i++) {
        if (i > ai.head) s += Math.hypot(ai.px[i] - ai.px[i - 1], ai.pz[i] - ai.pz[i - 1]);
        const d = Math.hypot(ai.px[i] - ai.tx, ai.pz[i] - ai.tz);
        if (d < bd) {
          bd = d;
          bs = s;
        }
      }
      if (bd < ar + 4) {
        const stop = bd < ar ? bs - Math.sqrt(ar * ar - bd * bd) : bs;
        vt = Math.min(vt, Math.sqrt(Math.max(0, 2 * A * stop)));
      }
    }
    // lights
    while (ai.stops.length) {
      const st = ai.stops[0];
      const d = (st.x - v.x) * fx + (st.z - v.z) * fz;
      if (d < -1.5 || Math.hypot(st.x - v.x, st.z - v.z) > 400) {
        ai.stops.shift();
        continue;
      }
      if (!ignoreLights && !goal) {
        const ls = lightState(NODES[st.node], st.axis, this.time);
        const need = ls === 2 ? d > 1.2 : ls === 1 ? d > (vF * vF) / 10 + 3 : false;
        if (need) vt = Math.min(vt, Math.sqrt(Math.max(0, 2 * A * (d - 2.5))));
      }
      break;
    }
    // cars ahead
    let blocked = false;
    const halfL = v.spec.zF;
    for (const o of this.cars) {
      if (o === v || o === opts?.ram) continue;
      const dx = o.x - v.x,
        dz = o.z - v.z;
      if (dx * dx + dz * dz > 40 * 40) continue;
      o.toLocal(v.x, v.z, Q); // unused, keep o's frame warm
      v.toLocal(o.x, o.z, L);
      if (L.z <= 0 || L.z > 34) continue;
      const lat = Math.abs(L.x) - (o.spec.halfW + v.spec.halfW) * 0.6;
      if (lat > 1.0) continue;
      const gap = L.z - halfL - Math.max(-o.spec.zB, o.spec.zF) * 0.9;
      const ov = o.vx * fx + o.vz * fz;
      const lim = Math.sqrt(Math.max(0, 2 * A * (gap - 2.5))) + Math.max(0, ov) * 0.9;
      if (lim < vt) {
        vt = lim;
        if (gap < 6) blocked = true;
      }
    }
    // pedestrians & player on foot ahead
    let pedAhead = false;
    const checkPed = (px: number, pz: number) => {
      const dx = px - v.x,
        dz = pz - v.z;
      if (dx * dx + dz * dz > 20 * 20) return;
      v.toLocal(px, pz, L);
      if (L.z <= 0 || L.z > 14 || Math.abs(L.x) > v.spec.halfW + 0.7) return;
      const gap = L.z - halfL;
      vt = Math.min(vt, Math.sqrt(Math.max(0, 2 * 7 * (gap - 1.5))));
      pedAhead = true;
    };
    if (!fleeing && !opts?.ram) {
      for (const p of g.peds.list) if (!p.h.dead && p.state !== 'dead') checkPed(p.h.x, p.h.z);
      if (!g.player.inCar && !g.player.dead) checkPed(g.player.x, g.player.z);
    }
    // ---- stuck / reverse
    if (ai.reverseT > 0) {
      ai.reverseT -= dt;
      v.inThrottle = -0.8;
      v.inBrake = 0;
      v.inSteer = -inSteer;
      v.handbrake = false;
      return;
    }
    if (vt > 2 && Math.abs(vF) < 0.6) ai.stuckT += dt;
    else ai.stuckT = Math.max(0, ai.stuckT - dt * 2);
    if (ai.stuckT > (blocked ? 6 : 2.2) && !pedAhead) {
      ai.stuckT = 0;
      ai.reverseT = rand(1, 1.8);
      planFrom(v, ai);
    }
    // honk
    ai.hornT -= dt;
    v.horn = false;
    if ((pedAhead && vF > 2) || (fleeing && Math.random() < dt * 0.6) || (blocked && ai.stuckT > 2.5 && ai.hornT <= 0)) {
      if (ai.hornT <= 0) {
        v.horn = true;
        ai.hornT = rand(1.5, 4);
      }
    }
    // ---- throttle
    const err = vt - vF;
    if (err > 0) {
      v.inThrottle = clamp(err * 0.45, 0, 1);
      v.inBrake = 0;
    } else {
      v.inThrottle = 0;
      v.inBrake = clamp(-err * 0.3, 0, 1);
    }
    if (vt < 0.4 && Math.abs(vF) < 0.8) {
      v.inThrottle = 0;
      v.inBrake = 1;
    }
    if (vF < -0.5) inSteer = -inSteer;
    v.inSteer = inSteer;
    v.handbrake = false;
  }
}

export { RING_NODE };
