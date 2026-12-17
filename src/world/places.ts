// Enterable places (apartment, shops, bank, gun shop, casino): which building each one sits in, and its room frame.
// Shared by the world build (interiors.ts: meshes + colliders) and the game (heists.ts: clerks, robberies).
//
// Local frame of a place: origin o = midpoint of the lot's street edge, U = edge direction, F = into the building.
//   world = o + u·U + d·F.  The room spans u ∈ [-W/2, W/2], d ∈ [0, D], floor at y0, ceiling at y0 + H.
//   The street door is centred on u = 0, d = 0, `door` metres each side, DOOR_H tall.
import { LOTS, type Lot, edgeNormal } from './lots';
import { SIDEWALK_Y } from './layout';

export type PlaceKind = 'apt' | 'shop' | 'tabac' | 'bijou' | 'bank' | 'gun' | 'casino';

export interface Anchor {
  u: number;
  d: number;
}
export interface ClerkSpot extends Anchor {
  /** 0 = unarmed; otherwise a WEAPONS index (1 pistol, 3 shotgun) */
  weapon: number;
  /** bank guard: stands in the lobby, turns hostile when the heist starts */
  guard?: boolean;
}
export type GameKind = 'slots' | 'roulette' | 'blackjack';
/** casino: a spot where the player presses E to play (r = reach) */
export interface GameSpot extends Anchor {
  g: GameKind;
  r: number;
  /** index in `clerks` of the croupier running this game (-1 = none: slot machine) */
  c: number;
}

export interface Place {
  i: number;
  kind: PlaceKind;
  /** shown on maps and prompts */
  name: string;
  /** text painted on the storefront sign */
  sign: string;
  /** css colour of the map icon and tint of the storefront */
  color: string;
  /** map icon letter */
  icon: string;
  lot: number;
  edge: number;
  ox: number;
  oz: number;
  ux: number;
  uz: number;
  fx: number;
  fz: number;
  W: number;
  D: number;
  H: number;
  y0: number;
  /** half width of the street door */
  door: number;
  clerks: ClerkSpot[];
  /** where the player presses E (bed, gun counter, snack counter); null = none */
  interact: (Anchor & { r: number }) | null;
  /** where robbed cash lands */
  loot: Anchor;
  /** bank only: vault wall band and door gap (local coords) */
  vault: { d0: number; d1: number; u0: number; u1: number } | null;
  /** casino only: game tables and slot machines */
  games?: GameSpot[];
}

export const ROOM_H = 4.0;
export const DOOR_H = 2.5;

interface Def {
  kind: PlaceKind;
  name: string;
  sign: string;
  color: string;
  icon: string;
  /** target point: midpoint of the street edge to use (found by a search in the browser) */
  x: number;
  z: number;
  W: number;
  D: number;
}

// Each target is the midpoint of a street edge of a non-palace lot whose W×D room fits inside the lot.
const DEFS: Def[] = [
  { kind: 'apt', name: 'Appartement', sign: 'DOMICILE', color: '#2f9e5b', icon: 'A', x: -248, z: 334, W: 8, D: 8 },
  { kind: 'shop', name: 'Supérette', sign: 'SUPÉRETTE', color: '#e08a1e', icon: 'S', x: -194, z: 451, W: 8, D: 8 },
  { kind: 'shop', name: 'Supérette', sign: 'SUPÉRETTE', color: '#e08a1e', icon: 'S', x: -488, z: -396, W: 8, D: 8 },
  { kind: 'tabac', name: 'Tabac', sign: 'TABAC · PRESSE', color: '#c0392b', icon: 'T', x: 489, z: 451, W: 8, D: 8 },
  { kind: 'bijou', name: 'Bijouterie', sign: 'BIJOUTERIE', color: '#9b59d0', icon: 'B', x: 1, z: -342, W: 8, D: 8 },
  { kind: 'bank', name: 'Banque', sign: 'BANQUE DE PARIS', color: '#d4a72c', icon: '€', x: 553, z: -318, W: 12, D: 13 },
  { kind: 'gun', name: 'Armurerie', sign: 'ARMURERIE', color: '#5d6d7e', icon: 'G', x: -648, z: 558, W: 8, D: 8 },
  // keep new places last: the indices above are used by saves and the network
  { kind: 'casino', name: 'Casino Lumière', sign: 'CASINO LUMIÈRE', color: '#d4a72c', icon: '♠', x: -298.1, z: -69.0, W: 16, D: 14 },
];

/** Casino slot machines: one row along each side wall (local d of each machine centre). */
export const SLOT_D = [3.2, 4.3, 5.4, 6.5, 7.6, 8.7];
/** Slot cabinets are 0.8 m deep against the side walls; players stand SLOT_STAND from the wall. */
export const SLOT_STAND = 1.45;

/** Room layout anchors per kind (local u,d). Interiors and heists must agree on these. */
function anchors(kind: PlaceKind): Pick<Place, 'clerks' | 'interact' | 'loot' | 'vault' | 'door' | 'games'> {
  switch (kind) {
    case 'apt':
      // bed in the back-left corner; press E standing beside it
      return { clerks: [], interact: { u: -2.6, d: 5.0, r: 1.6 }, loot: { u: 0, d: 3 }, vault: null, door: 0.6 };
    case 'shop':
    case 'tabac':
      // counter u -4..-0.8, d 5..5.8; clerk behind it
      return { clerks: [{ u: -2.4, d: 6.8, weapon: 0 }], interact: { u: -2.0, d: 4.3, r: 1.6 }, loot: { u: -2.0, d: 4.2 }, vault: null, door: 0.75 };
    case 'bijou':
      // counter u -2.5..2.5, d 5..5.8; glass cases along both side walls
      return { clerks: [{ u: 0, d: 6.8, weapon: 0 }], interact: null, loot: { u: 0, d: 4.2 }, vault: null, door: 0.75 };
    case 'gun':
      // counter u -4..2.5, d 5..5.8; armed clerk; buy standing in front of the counter
      return { clerks: [{ u: -1, d: 6.8, weapon: 3 }], interact: { u: -1, d: 4.3, r: 2.5 }, loot: { u: -1, d: 4.2 }, vault: null, door: 0.75 };
    case 'bank':
      // teller counter u -6..3.5, d 6.5..7.3 (glass above); staff gap u 3.5..6; vault wall d 10.6..11 with door u -1..1
      return {
        clerks: [
          { u: -3.5, d: 8.3, weapon: 0 },
          { u: 0, d: 8.3, weapon: 0 },
          { u: 4.5, d: 3, weapon: 1, guard: true },
        ],
        interact: null,
        loot: { u: 0, d: 12 },
        vault: { d0: 10.6, d1: 11.0, u0: -1, u1: 1 },
        door: 1.0,
      };
    case 'casino': {
      // 16 x 14 hall: roulette table u -5.2..-0.8 and blackjack table u 0.8..5.2 (d 5..6.9), croupiers behind;
      // slot machines along both side walls (SLOT_D); bar u -7.7..-2.6 and cashier cage u 2.6..7.7 at the back
      const W = 16;
      const games: GameSpot[] = [
        { g: 'roulette', u: -3, d: 4.1, r: 1.5, c: 0 },
        { g: 'blackjack', u: 3, d: 4.1, r: 1.5, c: 1 },
      ];
      for (const d of SLOT_D) {
        games.push({ g: 'slots', u: -W / 2 + SLOT_STAND, d, r: 0.75, c: -1 });
        if (d < 8) games.push({ g: 'slots', u: W / 2 - SLOT_STAND, d, r: 0.75, c: -1 });
      }
      return {
        clerks: [
          { u: -3, d: 7.7, weapon: 0 },
          { u: 3, d: 7.7, weapon: 0 },
          { u: 5.2, d: 12.9, weapon: 0 },
          { u: -5.2, d: 12.9, weapon: 0 },
          { u: -2.2, d: 2.2, weapon: 1, guard: true },
        ],
        interact: null,
        loot: { u: 5.2, d: 11 },
        vault: null,
        door: 1.2,
        games,
      };
    }
  }
}

function convex(l: Lot) {
  const n = l.poly.length;
  let sign = 0;
  for (let i = 0; i < n; i++) {
    const a = l.poly[i],
      b = l.poly[(i + 1) % n],
      c = l.poly[(i + 2) % n];
    const cr = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
    if (Math.abs(cr) < 1e-6) continue;
    const s = Math.sign(cr);
    if (sign && s !== sign) return false;
    sign = s;
  }
  return true;
}

/** Does a W×D room (plus a 0.3 m wall margin) starting at edge i fit inside lot l? */
function fits(l: Lot, i: number, W: number, D: number) {
  const n = l.poly.length;
  const a = l.poly[i],
    b = l.poly[(i + 1) % n];
  const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (L < W + 1) return null;
  const ux = (b[0] - a[0]) / L,
    uz = (b[1] - a[1]) / L;
  const [nx, nz] = edgeNormal(l, i);
  const fx = -nx,
    fz = -nz;
  const ox = (a[0] + b[0]) / 2,
    oz = (a[1] + b[1]) / 2;
  const hw = W / 2 + 0.3;
  for (const [u, d] of [
    [-hw, 0.05],
    [hw, 0.05],
    [-hw, D + 0.3],
    [hw, D + 0.3],
  ]) {
    const px = ox + u * ux + d * fx,
      pz = oz + u * uz + d * fz;
    for (let j = 0; j < n; j++) {
      const q = l.poly[j];
      const [mx, mz] = edgeNormal(l, j);
      if ((px - q[0]) * mx + (pz - q[1]) * mz > -0.01) return null;
    }
  }
  return { ox, oz, ux, uz, fx, fz };
}

let PLACES: Place[] | null = null;
/** lot id → place, for the city build */
export const PLACE_BY_LOT = new Map<number, Place>();

/** Picks a lot for every place (lazy, deterministic). */
export function getPlaces(): Place[] {
  if (PLACES) return PLACES;
  const out: Place[] = [];
  const used = new Set<number>();
  for (const def of DEFS) {
    let best: { l: Lot; i: number; f: NonNullable<ReturnType<typeof fits>>; d: number } | null = null;
    for (const l of LOTS) {
      if (l.style === 2 || used.has(l.id)) continue;
      const n = l.poly.length;
      // cheap reject: lot far from the target
      const p0 = l.poly[0];
      if (Math.abs(p0[0] - def.x) > 260 || Math.abs(p0[1] - def.z) > 260) continue;
      if (!convex(l)) continue;
      for (let i = 0; i < n; i++) {
        if (l.edge[i] !== 0) continue;
        const a = l.poly[i],
          b = l.poly[(i + 1) % n];
        const d = Math.hypot((a[0] + b[0]) / 2 - def.x, (a[1] + b[1]) / 2 - def.z);
        if (best && d >= best.d) continue;
        if (d > 200) continue;
        const f = fits(l, i, def.W, def.D);
        if (f) best = { l, i, f, d };
      }
    }
    if (!best) {
      console.warn('[places] no lot for', def.name, def.x, def.z);
      continue;
    }
    used.add(best.l.id);
    const p: Place = {
      i: out.length,
      kind: def.kind,
      name: def.name,
      sign: def.sign,
      color: def.color,
      icon: def.icon,
      lot: best.l.id,
      edge: best.i,
      ...best.f,
      W: def.W,
      D: def.D,
      H: ROOM_H,
      y0: SIDEWALK_Y,
      ...anchors(def.kind),
    };
    out.push(p);
    PLACE_BY_LOT.set(p.lot, p);
  }
  PLACES = out;
  return out;
}

export function toWorld(p: Place, u: number, d: number): [number, number] {
  return [p.ox + u * p.ux + d * p.fx, p.oz + u * p.uz + d * p.fz];
}
export function toLocal(p: Place, x: number, z: number): [number, number] {
  const dx = x - p.ox,
    dz = z - p.oz;
  return [dx * p.ux + dz * p.uz, dx * p.fx + dz * p.fz];
}
/** Is (x,z) inside the room (shrunk by m metres)? */
export function insidePlace(p: Place, x: number, z: number, m = 0) {
  const [u, d] = toLocal(p, x, z);
  return Math.abs(u) < p.W / 2 - m && d > m && d < p.D - m;
}
/** The place whose room contains (x,z), if any. */
export function placeAt(x: number, z: number, m = 0): Place | null {
  for (const p of getPlaces()) if (insidePlace(p, x, z, m)) return p;
  return null;
}
/** Yaw (Human / camera convention: forward = (sin yaw, cos yaw)) looking along local +d (into the room). */
export function inwardYaw(p: Place) {
  return Math.atan2(p.fx, p.fz);
}
/** A spot on the sidewalk `dist` metres in front of the door, facing the door (for teleports). */
export function doorStep(p: Place, dist = 2.2) {
  const [x, z] = toWorld(p, 0, -dist);
  return { x, z, yaw: inwardYaw(p) };
}
/** Centre of the room on the map. */
export function placeCenter(p: Place) {
  const [x, z] = toWorld(p, 0, p.D / 2);
  return { x, z };
}
