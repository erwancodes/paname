// Building lots (footprints) for every city block.
import { Rng } from '../util';
import { SHOP_H, FACADE_FLOOR } from '../textures';
import { CELLS, OUTER, Cell, P2, ETOILE, SIDEWALK_Y, sidewalkFor, XROADS, ZROADS, roadW } from './layout';

/** Edge kinds: 0 street facade, 1 party wall, 2 courtyard wall */
export interface Lot {
  id: number;
  poly: P2[];
  edge: number[];
  floors: number;
  h: number; // eave height (world y)
  style: 0 | 1 | 2; // classic, ornate, palace
  tint: [number, number, number];
  seed: number;
  roofH: number;
}
export const LOTS: Lot[] = [];

const rng = new Rng(9001);
const ST = 0,
  PA = 1,
  CO = 2;

export const lotHeight = (floors: number) => SIDEWALK_Y + SHOP_H + (floors - 1) * FACADE_FLOOR;

function tintFor(r: Rng): [number, number, number] {
  const k = r.next();
  if (k < 0.15) return [r.range(0.96, 1.0), r.range(0.95, 0.99), r.range(0.92, 0.96)]; // freshly cleaned
  if (k < 0.25) return [r.range(0.82, 0.88), r.range(0.8, 0.85), r.range(0.76, 0.8)]; // grimy
  return [r.range(0.94, 1.0), r.range(0.88, 0.95), r.range(0.78, 0.86)];
}

function push(poly: P2[], edge: number[], floors: number, style: 0 | 1 | 2, tint: [number, number, number], roofH = 5) {
  LOTS.push({ id: LOTS.length, poly, edge, floors, h: lotHeight(floors), style, tint, seed: rng.int(0, 1e6), roofH });
}

/** Rectangle lot; kinds = [n, e, s, w]; chamfer: corner indices 0 NW, 1 NE, 2 SE, 3 SW */
function rectPoly(x0: number, z0: number, x1: number, z1: number, kinds: number[], chamfer: number[], c: number) {
  const v: P2[] = [
    [x0, z0],
    [x1, z0],
    [x1, z1],
    [x0, z1],
  ];
  const poly: P2[] = [];
  const edge: number[] = [];
  // edge i goes from v[i] to v[i+1]; kinds order [n, e, s, w] matches i = 0..3
  for (let i = 0; i < 4; i++) {
    const p = v[i];
    const prev = v[(i + 3) % 4],
      next = v[(i + 1) % 4];
    if (chamfer.includes(i)) {
      const dp = Math.hypot(prev[0] - p[0], prev[1] - p[1]),
        dn = Math.hypot(next[0] - p[0], next[1] - p[1]);
      poly.push([p[0] + ((prev[0] - p[0]) / dp) * c, p[1] + ((prev[1] - p[1]) / dp) * c]);
      edge.push(ST); // chamfer edge
      poly.push([p[0] + ((next[0] - p[0]) / dn) * c, p[1] + ((next[1] - p[1]) / dn) * c]);
      edge.push(kinds[i]);
    } else {
      poly.push(p);
      edge.push(kinds[i]);
    }
  }
  return { poly, edge };
}

function splits(L: number, r: Rng, min = 11, max = 22): number[] {
  const cuts = [0];
  let x = 0;
  while (L - x > max) {
    const w = r.range(min, max);
    if (L - (x + w) < 8) break;
    x += w;
    cuts.push(x);
  }
  cuts.push(L);
  return cuts;
}

function nearEtoile(poly: P2[]) {
  for (const [x, z] of poly) if (Math.hypot(x - ETOILE.x, z - ETOILE.z) < ETOILE.bOut + 1.5) return true;
  return false;
}

function blockLots(c: Cell, outer = false) {
  const R = { x0: c.x0 + c.sw.w, x1: c.x1 - c.sw.e, z0: c.z0 + c.sw.n, z1: c.z1 - c.sw.s };
  const W = R.x1 - R.x0,
    H = R.z1 - R.z0;
  if (W < 10 || H < 10) return;
  const big = Math.max(c.sw.n, c.sw.s, c.sw.w, c.sw.e) >= 5.5;
  const base = big ? rng.int(6, 7) : rng.int(5, 7);
  const ornateP = big ? 0.55 : 0.3;
  const blockTint = tintFor(rng);
  const D = rng.range(12, 16);
  const cham = rng.range(3, 5);
  const lot = (x0: number, z0: number, x1: number, z1: number, kinds: number[], corners: number[]) => {
    const ch = corners.filter(() => rng.chance(0.7));
    const { poly, edge } = rectPoly(x0, z0, x1, z1, kinds, Math.min(x1 - x0, z1 - z0) > cham + 6 ? ch : [], cham);
    if (c.etoile && nearEtoile(poly)) return;
    const floors = Math.max(5, Math.min(8, base + rng.int(-1, 1)));
    const t = rng.chance(0.6) ? blockTint : tintFor(rng);
    push(poly, edge, floors, rng.chance(ornateP) ? 1 : 0, t);
  };

  if (outer) {
    // single row along the front side(s)
    const f = c.front;
    if (f.e || f.w) {
      const x0 = f.e ? R.x1 - D : R.x0,
        x1 = f.e ? R.x1 : R.x0 + D;
      const cuts = splits(H, rng);
      for (let k = 0; k + 1 < cuts.length; k++)
        lot(x0, R.z0 + cuts[k], x1, R.z0 + cuts[k + 1], [k === 0 ? ST : PA, f.e ? ST : CO, k === cuts.length - 2 ? ST : PA, f.w ? ST : CO], []);
    } else {
      const z0 = f.s ? R.z1 - D : R.z0,
        z1 = f.s ? R.z1 : R.z0 + D;
      const cuts = splits(W, rng);
      for (let k = 0; k + 1 < cuts.length; k++)
        lot(R.x0 + cuts[k], z0, R.x0 + cuts[k + 1], z1, [f.n ? ST : CO, k === cuts.length - 2 ? ST : PA, f.s ? ST : CO, k === 0 ? ST : PA], []);
    }
    return;
  }

  if (Math.min(W, H) < 2 * D + 10) {
    // solid block sliced across its long axis
    if (W >= H) {
      const cuts = splits(W, rng);
      const n = cuts.length - 1;
      for (let k = 0; k < n; k++) {
        const first = k === 0,
          last = k === n - 1;
        const corners: number[] = [];
        if (first) corners.push(0, 3);
        if (last) corners.push(1, 2);
        lot(R.x0 + cuts[k], R.z0, R.x0 + cuts[k + 1], R.z1, [ST, last ? ST : PA, ST, first ? ST : PA], corners);
      }
    } else {
      const cuts = splits(H, rng);
      const n = cuts.length - 1;
      for (let k = 0; k < n; k++) {
        const first = k === 0,
          last = k === n - 1;
        const corners: number[] = [];
        if (first) corners.push(0, 1);
        if (last) corners.push(2, 3);
        lot(R.x0, R.z0 + cuts[k], R.x1, R.z0 + cuts[k + 1], [first ? ST : PA, ST, last ? ST : PA, ST], corners);
      }
    }
    return;
  }

  // perimeter ring around a courtyard
  {
    const cuts = splits(W, rng);
    const n = cuts.length - 1;
    for (let k = 0; k < n; k++) {
      const first = k === 0,
        last = k === n - 1;
      const xa = R.x0 + cuts[k],
        xb = R.x0 + cuts[k + 1];
      // north row
      lot(xa, R.z0, xb, R.z0 + D, [ST, last ? ST : PA, CO, first ? ST : PA], first ? [0] : last ? [1] : []);
      // south row
      lot(xa, R.z1 - D, xb, R.z1, [CO, last ? ST : PA, ST, first ? ST : PA], first ? [3] : last ? [2] : []);
    }
  }
  {
    const L = H - 2 * D;
    if (L > 6) {
      const cuts = splits(L, rng);
      for (let k = 0; k + 1 < cuts.length; k++) {
        const za = R.z0 + D + cuts[k],
          zb = R.z0 + D + cuts[k + 1];
        lot(R.x0, za, R.x0 + D, zb, [PA, CO, PA, ST], []);
        lot(R.x1 - D, za, R.x1, zb, [PA, ST, PA, CO], []);
      }
    }
  }
}

// --- regular blocks + outer ring
for (const c of CELLS) if (c.kind === 'block') blockLots(c);
for (const c of OUTER) blockLots(c, true);

// --- Place de l'Étoile: a ring of uniform facades with gaps for the avenues
{
  const r0 = ETOILE.bIn,
    r1 = ETOILE.bOut;
  const xr = XROADS.find((r) => r.c === ETOILE.x)!;
  const zr = ZROADS.find((r) => r.c === ETOILE.z)!;
  const gap = (w: number) => Math.asin(Math.min(0.95, (w / 2 + sidewalkFor(w) + 2) / r0));
  // angle θ = atan2(z, x): east 0, south +π/2, west π, north -π/2
  const openings = [
    { a: 0, h: gap(roadW(zr, ETOILE.x + 100)) },
    { a: Math.PI / 2, h: gap(xr.w) },
    { a: Math.PI, h: gap(roadW(zr, ETOILE.x - 100)) },
    { a: (3 * Math.PI) / 2, h: gap(xr.w) },
  ];
  const tint: [number, number, number] = [0.97, 0.93, 0.85];
  for (let i = 0; i < 4; i++) {
    const a0 = openings[i].a + openings[i].h;
    const a1 = (i === 3 ? Math.PI * 2 : openings[i + 1].a) - openings[(i + 1) % 4].h;
    const arc = (a1 - a0) * (r0 + r1) * 0.5;
    const n = Math.max(1, Math.round(arc / 17));
    for (let k = 0; k < n; k++) {
      const t0 = a0 + ((a1 - a0) * k) / n,
        t1 = a0 + ((a1 - a0) * (k + 1)) / n;
      const P = (r: number, t: number): P2 => [ETOILE.x + Math.cos(t) * r, ETOILE.z + Math.sin(t) * r];
      // order: inner t0 -> inner t1 -> outer t1 -> outer t0
      const poly = [P(r0, t0), P(r0, t1), P(r1, t1), P(r1, t0)];
      const edge = [ST, k === n - 1 ? ST : PA, CO, k === 0 ? ST : PA];
      push(poly, edge, 6, 1, tint);
    }
  }
}

// --- Palais de Chaillot: two long palace wings
for (const c of CELLS) {
  if (c.kind !== 'chaillot') continue;
  const x0 = c.x0 + 8,
    x1 = c.x1 - 8,
    z0 = c.z0 + 6,
    z1 = c.z1 - 6;
  const { poly, edge } = rectPoly(x0, z0, x1, z1, [ST, ST, ST, ST], [], 0);
  push(poly, edge, 4, 2, [1, 0.97, 0.9], 2.5);
}

// --- Louvre: U of palace wings opening west onto the Cour Napoléon
{
  const t: [number, number, number] = [1, 0.95, 0.86];
  const a = rectPoly(560, -116, 748, -92, [ST, ST, ST, ST], [], 0);
  push(a.poly, a.edge, 4, 2, t, 6);
  const b = rectPoly(560, 90, 748, 114, [ST, ST, ST, ST], [], 0);
  push(b.poly, b.edge, 4, 2, t, 6);
  const e = rectPoly(704, -92, 748, 90, [PA, ST, PA, ST], [], 0);
  push(e.poly, e.edge, 4, 2, t, 6);
}

// ---------------------------------------------------------------------------------------------
// Geometry helpers on lots
export function lotCentroid(l: Lot): P2 {
  let x = 0,
    z = 0;
  for (const p of l.poly) {
    x += p[0];
    z += p[1];
  }
  return [x / l.poly.length, z / l.poly.length];
}

/** Outward unit normal of edge i. */
export function edgeNormal(l: Lot, i: number): P2 {
  const a = l.poly[i],
    b = l.poly[(i + 1) % l.poly.length];
  const dx = b[0] - a[0],
    dz = b[1] - a[1];
  const L = Math.hypot(dx, dz) || 1;
  let nx = dz / L,
    nz = -dx / L;
  const [cx, cz] = lotCentroid(l);
  if (nx * ((a[0] + b[0]) / 2 - cx) + nz * ((a[1] + b[1]) / 2 - cz) < 0) {
    nx = -nx;
    nz = -nz;
  }
  return [nx, nz];
}

/** Polygon inset with per-edge distances (convex polygons). */
export function insetPoly(l: Lot, d: number[]): P2[] {
  const n = l.poly.length;
  const lines: { px: number; pz: number; dx: number; dz: number }[] = [];
  for (let i = 0; i < n; i++) {
    const a = l.poly[i],
      b = l.poly[(i + 1) % n];
    const [nx, nz] = edgeNormal(l, i);
    lines.push({ px: a[0] - nx * d[i], pz: a[1] - nz * d[i], dx: b[0] - a[0], dz: b[1] - a[1] });
  }
  const out: P2[] = [];
  for (let i = 0; i < n; i++) {
    const L1 = lines[(i + n - 1) % n],
      L2 = lines[i];
    const den = L1.dx * L2.dz - L1.dz * L2.dx;
    if (Math.abs(den) < 1e-6) {
      out.push([L2.px, L2.pz]);
      continue;
    }
    const t = ((L2.px - L1.px) * L2.dz - (L2.pz - L1.pz) * L2.dx) / den;
    out.push([L1.px + L1.dx * t, L1.pz + L1.dz * t]);
  }
  return out;
}
