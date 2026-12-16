// Map of PANAME. Units: meters. X = east, Z = south, Y = up. Roads at y=0, sidewalks/blocks at y=0.15.
import { Rng } from '../util';

export type P2 = [number, number];
export type Axis = 'x' | 'z'; // 'x' = road of constant x (runs north-south)
export interface Rect {
  x0: number;
  x1: number;
  z0: number;
  z1: number;
}
export const inRect = (r: Rect, x: number, z: number, m = 0) =>
  x >= r.x0 - m && x <= r.x1 + m && z >= r.z0 - m && z <= r.z1 + m;

export const WORLD: Rect = { x0: -1000, x1: 1000, z0: -900, z1: 900 };
export const BOUND: Rect = { x0: -1013, x1: 1013, z0: -913, z1: 913 };
export const RIVER = { quayN: 138, z0: 148, z1: 252, quayS: 262, water: -6, bed: -10 };
export const ETOILE = { x: -620, z: -40, island: 28, ring: 60, bIn: 71, bOut: 87 };
export const CENTRAL: Rect = { x0: 71, x1: 752, z0: -120, z1: 118 };
export const CONCORDE: Rect = { x0: 71, x1: 200, z0: -120, z1: 118 };
export const TUILERIES: Rect = { x0: 200, x1: 520, z0: -120, z1: 118 };
export const LOUVRE: Rect = { x0: 520, x1: 752, z0: -120, z1: 118 };
export const PYRAMID = { x: 616, z: -1 };
export const OBELISK = { x: 135, z: -40 };
export const CHAMP: Rect = { x0: -492, x1: -268, z0: 282, z1: 779 };
export const TROCA: Rect = { x0: -492, x1: -268, z0: 48, z1: 118 };
export const CHAILLOT: Rect = { x0: -492, x1: -268, z0: -23, z1: 32 };
export const EIFFEL = { x: -380, z: 380, half: 62 };
export const SIDEWALK_Y = 0.15;

export interface Seg {
  a: number;
  b: number;
  w: number;
}
export interface Road {
  id: number;
  axis: Axis;
  c: number;
  w: number;
  wide: { from: number; to: number; w: number }[];
  names: { to: number; name: string }[];
  bridge: boolean;
  segs: Seg[];
}

export function roadW(r: Road, t: number) {
  for (const o of r.wide) if (t >= o.from && t < o.to) return o.w;
  return r.w;
}
export function roadName(r: Road, t: number) {
  for (const n of r.names) if (t < n.to) return n.name;
  return r.names[r.names.length - 1].name;
}
export function roadHas(r: Road, t: number, m = 0) {
  for (const s of r.segs) if (t >= s.a - m && t <= s.b + m) return true;
  return false;
}

type RoadDef = [number, number, [number, string][], boolean?];
const N = (...a: [number, string][]) => a;
const X_DEFS: RoadDef[] = [
  [-1000, 30, N([200, 'Boulevard Gouvion-Saint-Cyr'], [9e9, 'Boulevard Murat']), true],
  [-880, 16, N([138, 'Rue de Longchamp'], [9e9, 'Rue de Lourmel'])],
  [-760, 22, N([138, 'Avenue Kléber'], [262, 'Pont de Bir-Hakeim'], [9e9, 'Boulevard de Grenelle']), true],
  [-620, 22, N([-100, 'Avenue de Wagram'], [138, 'Avenue Marceau'], [9e9, 'Rue du Commerce'])],
  [-500, 16, N([138, 'Avenue Pierre-Ier-de-Serbie'], [9e9, 'Avenue de Suffren'])],
  [-380, 22, N([138, "Avenue d'Iéna"], [262, "Pont d'Iéna"], [9e9, 'Avenue de Lowendal']), true],
  [-260, 16, N([138, 'Avenue George-V'], [9e9, 'Avenue de La Bourdonnais'])],
  [-140, 22, N([138, 'Avenue Montaigne'], [262, "Pont de l'Alma"], [9e9, 'Avenue Bosquet']), true],
  [-40, 16, N([138, 'Rue La Boétie'], [9e9, 'Boulevard des Invalides'])],
  [60, 22, N([138, 'Rue Royale'], [262, 'Pont de la Concorde'], [9e9, 'Rue de Bourgogne']), true],
  [160, 16, N([138, 'Rue Saint-Florentin'], [9e9, 'Boulevard Raspail'])],
  [280, 22, N([138, 'Rue de Castiglione'], [262, 'Pont Royal'], [9e9, 'Rue du Bac']), true],
  [400, 16, N([138, 'Rue des Pyramides'], [9e9, 'Rue de Rennes'])],
  [520, 16, N([138, "Rue de l'Échelle"], [262, 'Pont du Carrousel'], [9e9, 'Rue des Saints-Pères']), true],
  [640, 22, N([138, "Avenue de l'Opéra"], [9e9, 'Rue Bonaparte'])],
  [760, 16, N([138, 'Rue du Louvre'], [262, 'Pont des Arts'], [9e9, 'Rue de Seine']), true],
  [880, 16, N([138, 'Rue du Pont-Neuf'], [9e9, 'Rue Dauphine'])],
  [1000, 30, N([138, 'Boulevard de Sébastopol'], [262, 'Pont au Change'], [9e9, 'Boulevard Saint-Michel']), true],
];
const Z_DEFS: RoadDef[] = [
  [-900, 30, N([9e9, 'Boulevard Berthier'])],
  [-790, 16, N([9e9, 'Rue de Lévis'])],
  [-680, 22, N([9e9, 'Boulevard de Courcelles'])],
  [-560, 16, N([9e9, 'Rue de Lisbonne'])],
  [-440, 26, N([9e9, 'Boulevard Haussmann'])],
  [-330, 16, N([9e9, 'Rue de Penthièvre'])],
  [-230, 16, N([9e9, 'Rue du Faubourg-Saint-Honoré'])],
  [-130, 20, N([60, 'Rue de Ponthieu'], [9e9, 'Rue de Rivoli'])],
  [-40, 16, N([-620, 'Avenue de la Grande-Armée'], [60, 'Avenue des Champs-Élysées'], [9e9, 'Rue Saint-Honoré'])],
  [40, 16, N([-620, 'Avenue Victor-Hugo'], [60, 'Rue François-Ier'], [9e9, "Rue de l'Arbre-Sec"])],
  [128, 20, N([-380, 'Avenue de New-York'], [60, 'Cours la Reine'], [520, 'Quai des Tuileries'], [9e9, 'Quai du Louvre'])],
  [272, 20, N([-260, 'Quai Branly'], [280, "Quai d'Orsay"], [640, 'Quai Voltaire'], [9e9, 'Quai de Conti'])],
  [370, 16, N([9e9, "Rue de l'Université"])],
  [470, 26, N([9e9, 'Boulevard Saint-Germain'])],
  [570, 16, N([9e9, 'Rue de Varenne'])],
  [680, 16, N([9e9, 'Rue de Babylone'])],
  [790, 22, N([9e9, 'Rue de Vaugirard'])],
  [900, 30, N([9e9, 'Boulevard Lefebvre'])],
];

let rid = 0;
function mkRoad(axis: Axis, d: RoadDef): Road {
  return {
    id: rid++,
    axis,
    c: d[0],
    w: d[1],
    wide: [],
    names: d[2].map(([to, name]) => ({ to, name })),
    bridge: !!d[3],
    segs: [],
  };
}
export const XROADS: Road[] = X_DEFS.map((d) => mkRoad('x', d));
export const ZROADS: Road[] = Z_DEFS.map((d) => mkRoad('z', d));
export const ROADS: Road[] = [...XROADS, ...ZROADS];
const CHAMPS = ZROADS.find((r) => r.c === -40)!;
CHAMPS.wide.push({ from: -9e9, to: ETOILE.x, w: 26 }, { from: ETOILE.x, to: 61, w: 34 });

function subtract(range: [number, number], cuts: [number, number][]) {
  let parts: [number, number][] = [range];
  for (const [c0, c1] of cuts) {
    const next: [number, number][] = [];
    for (const [a, b] of parts) {
      if (c1 <= a || c0 >= b) next.push([a, b]);
      else {
        if (c0 > a) next.push([a, c0]);
        if (c1 < b) next.push([c1, b]);
      }
    }
    parts = next;
  }
  return parts.filter(([a, b]) => b - a > 1);
}

for (const r of ROADS) {
  const cuts: [number, number][] = [];
  let range: [number, number];
  if (r.axis === 'x') {
    range = [WORLD.z0, WORLD.z1];
    if (r.c > CENTRAL.x0 && r.c < CENTRAL.x1) cuts.push([CENTRAL.z0, CENTRAL.z1]);
    if (r.c > CHAMP.x0 && r.c < CHAMP.x1) cuts.push([CHAMP.z0, CHAMP.z1]);
    if (!r.bridge) cuts.push([RIVER.quayN, RIVER.quayS]);
    if (r.c === ETOILE.x) cuts.push([ETOILE.z - ETOILE.ring, ETOILE.z + ETOILE.ring]);
  } else {
    range = [WORLD.x0, WORLD.x1];
    if (r.c > CENTRAL.z0 && r.c < CENTRAL.z1) cuts.push([CENTRAL.x0, CENTRAL.x1]);
    if (r.c > CHAMP.z0 && r.c < CHAMP.z1) cuts.push([CHAMP.x0, CHAMP.x1]);
    if (r.c === ETOILE.z) cuts.push([ETOILE.x - ETOILE.ring, ETOILE.x + ETOILE.ring]);
  }
  r.segs = subtract(range, cuts).map(([a, b]) => ({ a, b, w: roadW(r, (a + b) / 2) }));
}

export const XS = XROADS.map((r) => r.c);
export const ZS = ZROADS.map((r) => r.c);

// ---------------------------------------------------------------------------------------------
// Lanes
export interface LaneCfg {
  lanes: number;
  laneW: number;
  median: number;
  parking: boolean;
}
export function laneCfg(w: number, bridge = false): LaneCfg {
  if (w <= 16) return { lanes: 1, laneW: 3.4, median: 0, parking: !bridge };
  if (w <= 22) return { lanes: 2, laneW: 3.3, median: 0, parking: !bridge };
  if (w <= 26) return { lanes: 3, laneW: 3.2, median: 0, parking: !bridge };
  if (w <= 30) return { lanes: 3, laneW: 3.4, median: 1.6, parking: !bridge };
  return { lanes: 4, laneW: 3.3, median: 2, parking: false };
}

// ---------------------------------------------------------------------------------------------
// Road graph
export interface GNode {
  id: number;
  x: number;
  z: number;
  hx: number; // half extent of the junction box along x
  hz: number;
  xr: Road | null;
  zr: Road | null;
  ring: boolean;
  out: number[];
  inc: number[];
  lights: boolean;
  phase: number;
}
export interface Edge {
  id: number;
  from: number;
  to: number;
  road: Road;
  axis: Axis;
  dir: 1 | -1;
  c: number;
  s0: number;
  s1: number;
  w: number;
  lanes: number;
  laneW: number;
  median: number;
  parking: boolean;
  rev: number;
  len: number;
  onBridge: boolean;
}
export const NODES: GNode[] = [];
export const EDGES: Edge[] = [];
const nodeKey = new Map<string, GNode>();
const rngG = new Rng(4242);

function getNode(xr: Road | null, zr: Road | null, x: number, z: number, ring = false): GNode {
  const key = ring ? 'ring' : `${xr!.id},${zr!.id}`;
  let n = nodeKey.get(key);
  if (!n) {
    n = {
      id: NODES.length,
      x,
      z,
      hx: ring ? ETOILE.ring : roadW(xr!, z) / 2,
      hz: ring ? ETOILE.ring : roadW(zr!, x) / 2,
      xr,
      zr,
      ring,
      out: [],
      inc: [],
      lights: false,
      phase: rngG.range(0, 40),
    };
    nodeKey.set(key, n);
    NODES.push(n);
  }
  return n;
}
export const RING_NODE = getNode(null, null, ETOILE.x, ETOILE.z, true);

function addEdgePair(r: Road, a: GNode, b: GNode, pa: number, pb: number) {
  const extA = r.axis === 'x' ? a.hz : a.hx;
  const extB = r.axis === 'x' ? b.hz : b.hx;
  const w = roadW(r, (pa + pb) / 2);
  const onBridge = r.axis === 'x' && r.bridge && pa < RIVER.quayS && pb > RIVER.quayN;
  const cfg = laneCfg(w, onBridge);
  const mk = (from: GNode, to: GNode, dir: 1 | -1, s0: number, s1: number): Edge => ({
    id: EDGES.length,
    from: from.id,
    to: to.id,
    road: r,
    axis: r.axis,
    dir,
    c: r.c,
    s0,
    s1,
    w,
    ...cfg,
    rev: -1,
    len: Math.abs(s1 - s0),
    onBridge,
  });
  const e1 = mk(a, b, 1, pa + extA, pb - extB);
  EDGES.push(e1);
  const e2 = mk(b, a, -1, pb - extB, pa + extA);
  EDGES.push(e2);
  e1.rev = e2.id;
  e2.rev = e1.id;
  a.out.push(e1.id);
  b.inc.push(e1.id);
  b.out.push(e2.id);
  a.inc.push(e2.id);
}

for (const r of ROADS) {
  const cross = r.axis === 'x' ? ZROADS : XROADS;
  for (const s of r.segs) {
    const pts: { t: number; n: GNode }[] = [];
    for (const o of cross) {
      if (o.c < s.a - 0.5 || o.c > s.b + 0.5) continue;
      if (!roadHas(o, r.c, 0.5)) continue;
      const n = r.axis === 'x' ? getNode(r, o, r.c, o.c) : getNode(o, r, o.c, r.c);
      pts.push({ t: o.c, n });
    }
    // seg ending on the Etoile ring
    const ringC = r.axis === 'x' ? ETOILE.z : ETOILE.x;
    const onAxis = r.axis === 'x' ? r.c === ETOILE.x : r.c === ETOILE.z;
    if (onAxis) {
      if (Math.abs(s.b - (ringC - ETOILE.ring)) < 1) pts.push({ t: ringC, n: RING_NODE });
      if (Math.abs(s.a - (ringC + ETOILE.ring)) < 1) pts.push({ t: ringC, n: RING_NODE });
    }
    pts.sort((p, q) => p.t - q.t);
    for (let i = 0; i + 1 < pts.length; i++) addEdgePair(r, pts[i].n, pts[i + 1].n, pts[i].t, pts[i + 1].t);
  }
}
for (const n of NODES) n.lights = !n.ring && n.out.length >= 3;

/** Lane center point. k = 0 is the lane next to the center line. */
export function lanePos(e: Edge, k: number, s: number, out: { x: number; z: number }) {
  const off = e.median / 2 + (k + 0.5) * e.laneW;
  if (e.axis === 'x') {
    out.x = e.c - e.dir * off;
    out.z = s;
  } else {
    out.x = s;
    out.z = e.c + e.dir * off;
  }
  return out;
}
export function edgeHeading(e: Edge) {
  // heading: angle such that forward = (sin h, cos h)
  if (e.axis === 'x') return e.dir > 0 ? 0 : Math.PI;
  return e.dir > 0 ? Math.PI / 2 : -Math.PI / 2;
}
/** Traffic light state for an edge arriving at node. 0 green, 1 amber, 2 red */
export function lightState(n: GNode, axis: Axis, time: number) {
  if (!n.lights) return 0;
  const t = (time + n.phase) % 40;
  if (axis === 'x') return t < 17 ? 0 : t < 20 ? 1 : 2;
  return t >= 20 && t < 37 ? 0 : t >= 37 ? 1 : 2;
}

// ---------------------------------------------------------------------------------------------
// Cells (city blocks)
export type CellKind = 'block' | 'square' | 'garden' | 'chaillot' | 'outer';
export interface Cell {
  id: number;
  i: number;
  j: number;
  x0: number;
  x1: number;
  z0: number;
  z1: number;
  kind: CellKind;
  sw: { n: number; s: number; w: number; e: number };
  etoile: boolean; // clipped by the Etoile ring
  /** side facing a street: n,s,w,e */
  front: { n: boolean; s: boolean; w: boolean; e: boolean };
}
export const CELLS: Cell[] = [];
const GRID: (Cell | null)[][] = [];
const rngC = new Rng(1871);

export function sidewalkFor(w: number) {
  if (w >= 34) return 12;
  if (w >= 26) return 6;
  if (w >= 20) return 5.5;
  return 4.2;
}

for (let i = 0; i + 1 < XS.length; i++) {
  GRID[i] = [];
  for (let j = 0; j + 1 < ZS.length; j++) {
    GRID[i][j] = null;
    const cx = (XS[i] + XS[i + 1]) / 2,
      cz = (ZS[j] + ZS[j + 1]) / 2;
    if (inRect(CENTRAL, cx, cz) || inRect(CHAMP, cx, cz)) continue;
    if (cz > ZS[10] && cz < ZS[11]) continue; // river band (quai N .. quai S)
    const wN = roadW(ZROADS[j], cx),
      wS = roadW(ZROADS[j + 1], cx);
    const wW = XROADS[i].w,
      wE = XROADS[i + 1].w;
    const c: Cell = {
      id: CELLS.length,
      i,
      j,
      x0: XS[i] + wW / 2,
      x1: XS[i + 1] - wE / 2,
      z0: ZS[j] + wN / 2,
      z1: ZS[j + 1] - wS / 2,
      kind: 'block',
      sw: { n: sidewalkFor(wN), s: sidewalkFor(wS), w: sidewalkFor(wW), e: sidewalkFor(wE) },
      etoile: false,
      front: { n: true, s: true, w: true, e: true },
    };
    if (inRect(TROCA, cx, cz)) c.kind = 'garden';
    else if (inRect(CHAILLOT, cx, cz)) c.kind = 'chaillot';
    else if (rngC.chance(0.055) && Math.hypot(cx - ETOILE.x, cz - ETOILE.z) > 200) c.kind = 'square';
    // Etoile clipping
    const nx = Math.max(c.x0, Math.min(ETOILE.x, c.x1)),
      nz = Math.max(c.z0, Math.min(ETOILE.z, c.z1));
    if (Math.hypot(nx - ETOILE.x, nz - ETOILE.z) < ETOILE.bOut + 2) c.etoile = true;
    CELLS.push(c);
    GRID[i][j] = c;
  }
}
// a few hand-placed squares for variety near landmarks
for (const [i, j] of [
  [12, 3],
  [3, 14],
  [15, 15],
] as const) {
  const c = GRID[i]?.[j];
  if (c && c.kind === 'block') c.kind = 'square';
}

// Outer ring of blocks beyond the edge boulevards (facing inwards only)
export const OUTER: Cell[] = [];
{
  const add = (x0: number, x1: number, z0: number, z1: number, front: Partial<Cell['front']>) => {
    const c: Cell = {
      id: CELLS.length + OUTER.length + 1000,
      i: -1,
      j: -1,
      x0,
      x1,
      z0,
      z1,
      kind: 'outer',
      sw: { n: 6, s: 6, w: 6, e: 6 },
      etoile: false,
      front: { n: !!front.n, s: !!front.s, w: !!front.w, e: !!front.e },
    };
    OUTER.push(c);
  };
  const ox = 15,
    oz = 15,
    depth = 70;
  for (let j = 0; j + 1 < ZS.length; j++) {
    const z0 = ZS[j] + roadW(ZROADS[j], 1000) / 2,
      z1 = ZS[j + 1] - roadW(ZROADS[j + 1], 1000) / 2;
    if ((z0 + z1) / 2 > RIVER.quayN && (z0 + z1) / 2 < RIVER.quayS) continue;
    add(WORLD.x0 - ox - depth, WORLD.x0 - ox, z0 - 6, z1 + 6, { e: true });
    add(WORLD.x1 + ox, WORLD.x1 + ox + depth, z0 - 6, z1 + 6, { w: true });
  }
  for (let i = 0; i + 1 < XS.length; i++) {
    const x0 = XS[i] + XROADS[i].w / 2,
      x1 = XS[i + 1] - XROADS[i + 1].w / 2;
    add(x0 - 6, x1 + 6, WORLD.z0 - oz - depth, WORLD.z0 - oz, { s: true });
    add(x0 - 6, x1 + 6, WORLD.z1 + oz, WORLD.z1 + oz + depth, { n: true });
  }
}

function findIndex(arr: number[], v: number) {
  if (v < arr[0] || v >= arr[arr.length - 1]) return -1;
  let lo = 0,
    hi = arr.length - 1;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (arr[m] <= v) lo = m;
    else hi = m;
  }
  return lo;
}

export function cellAt(x: number, z: number): Cell | null {
  const i = findIndex(XS, x),
    j = findIndex(ZS, z);
  if (i < 0 || j < 0) return null;
  const c = GRID[i][j];
  if (!c) return null;
  if (x < c.x0 || x > c.x1 || z < c.z0 || z > c.z1) return null;
  if (c.etoile && Math.hypot(x - ETOILE.x, z - ETOILE.z) < ETOILE.ring) return null;
  return c;
}
export function gridCell(i: number, j: number) {
  return GRID[i]?.[j] ?? null;
}

export function bridgeAt(x: number): Road | null {
  for (const r of XROADS) if (r.bridge && Math.abs(x - r.c) < r.w / 2 + 3.2) return r;
  return null;
}

export function inWater(x: number, z: number) {
  if (z <= RIVER.z0 || z >= RIVER.z1) return false;
  return !bridgeAt(x);
}

/** Height of the walkable surface. */
export function groundY(x: number, z: number): number {
  if (z > RIVER.z0 && z < RIVER.z1) return bridgeAt(x) ? 0 : RIVER.water;
  if (z > RIVER.quayN && z < RIVER.quayS) {
    const b = bridgeAt(x);
    return b && Math.abs(x - b.c) < b.w / 2 ? 0 : SIDEWALK_Y;
  }
  if (Math.abs(x) > WORLD.x1 + 14 || Math.abs(z) > WORLD.z1 + 14) return SIDEWALK_Y;
  if (inRect(CENTRAL, x, z) || inRect(CHAMP, x, z)) return SIDEWALK_Y;
  const de = Math.hypot(x - ETOILE.x, z - ETOILE.z);
  if (de < ETOILE.island) return SIDEWALK_Y;
  if (de < ETOILE.ring) return 0;
  return cellAt(x, z) ? SIDEWALK_Y : 0;
}

/** Road under / nearest to a point, for the HUD. */
export function streetAt(x: number, z: number): string {
  if (Math.hypot(x - ETOILE.x, z - ETOILE.z) < ETOILE.bIn) return 'Place Charles-de-Gaulle';
  if (inRect(CONCORDE, x, z)) return 'Place de la Concorde';
  if (inRect(TUILERIES, x, z)) return 'Jardin des Tuileries';
  if (inRect(LOUVRE, x, z)) return 'Cour Napoléon';
  if (inRect(CHAMP, x, z)) return Math.hypot(x - EIFFEL.x, z - EIFFEL.z) < 90 ? 'Tour Eiffel' : 'Champ-de-Mars';
  if (inRect(TROCA, x, z)) return 'Jardins du Trocadéro';
  if (z > RIVER.z0 && z < RIVER.z1) {
    const b = bridgeAt(x);
    return b ? roadName(b, z) : 'La Seine';
  }
  let best: Road | null = null,
    bd = 1e9;
  for (const r of ROADS) {
    const t = r.axis === 'x' ? z : x;
    if (!roadHas(r, t, 2)) continue;
    const d = Math.abs((r.axis === 'x' ? x : z) - r.c) - roadW(r, t) / 2;
    if (d < bd) {
      bd = d;
      best = r;
    }
  }
  if (!best || bd > 60) return 'Paris';
  return roadName(best, best.axis === 'x' ? z : x);
}

export function districtAt(x: number, z: number): string {
  if (Math.hypot(x - ETOILE.x, z - ETOILE.z) < 150) return 'Étoile';
  if (inRect(CONCORDE, x, z, 10)) return 'Concorde';
  if (inRect(TUILERIES, x, z)) return 'Tuileries';
  if (inRect(LOUVRE, x, z, 10)) return 'Louvre';
  if (z > RIVER.quayN && z < RIVER.quayS) return 'Bords de Seine';
  if (inRect(CHAMP, x, z, 20)) return 'Champ-de-Mars';
  if (inRect({ x0: -500, x1: -260, z0: -40, z1: 138 }, x, z)) return 'Trocadéro';
  if (z < -130) {
    if (x < -300) return 'Monceau';
    if (x < 400) return 'Faubourg Saint-Honoré';
    return 'Opéra';
  }
  if (z < RIVER.quayN) {
    if (x < -500) return 'Chaillot';
    if (x < 71) return 'Champs-Élysées';
    return 'Châtelet';
  }
  if (x < -492) return 'Grenelle';
  if (z > 680 && x > -268) return 'Montparnasse';
  if (x < 280) return 'Invalides';
  return 'Saint-Germain-des-Prés';
}

/** Nearest graph node (non-ring) to a point. */
export function nearestNode(x: number, z: number, filter?: (n: GNode) => boolean) {
  let best = NODES[0],
    bd = Infinity;
  for (const n of NODES) {
    if (filter && !filter(n)) continue;
    const d = (n.x - x) ** 2 + (n.z - z) ** 2;
    if (d < bd) {
      bd = d;
      best = n;
    }
  }
  return best;
}

/** Nearest edge lane point to a world point (for spawning cars). */
export function nearestEdge(x: number, z: number) {
  let best: Edge | null = null,
    bd = Infinity,
    bs = 0;
  for (const e of EDGES) {
    const lo = Math.min(e.s0, e.s1),
      hi = Math.max(e.s0, e.s1);
    const t = e.axis === 'x' ? z : x;
    const s = Math.max(lo, Math.min(hi, t));
    const px = e.axis === 'x' ? e.c : s,
      pz = e.axis === 'x' ? s : e.c;
    const d = (px - x) ** 2 + (pz - z) ** 2;
    if (d < bd) {
      bd = d;
      best = e;
      bs = s;
    }
  }
  return { edge: best!, s: bs, d: Math.sqrt(bd) };
}

export const SPAWNS = {
  player: { x: -330, z: 300, heading: Math.PI }, // quai Branly, facing the Eiffel tower
  hospital: { x: 860, z: 40, heading: Math.PI },
  police: { x: -40, z: -250, heading: 0 },
};
