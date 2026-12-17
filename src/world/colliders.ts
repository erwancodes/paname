// Static collision world: vertical prisms (convex polygons) and cylinders in a 2D spatial hash.
import type { P2 } from './layout';

export const enum Mat {
  Stone = 0,
  Metal = 1,
  Wood = 2,
  Glass = 3,
}

interface Col {
  poly: boolean;
  // polygon (x,z pairs) or circle
  pts: number[];
  cx: number;
  cz: number;
  r: number;
  y0: number;
  y1: number;
  mat: Mat;
  minx: number;
  maxx: number;
  minz: number;
  maxz: number;
  stamp: number;
  solidForPeds: boolean;
  /** false: ignored by push-out and rays (an open door leaf) */
  on: boolean;
}

const CS = 16;
const GX0 = -1300,
  GZ0 = -1200,
  GW = 163,
  GH = 150;
const grid: (number[] | undefined)[] = new Array(GW * GH);
const cols: Col[] = [];
let stamp = 1;

function cellRange(minx: number, maxx: number, minz: number, maxz: number) {
  const i0 = Math.max(0, Math.floor((minx - GX0) / CS)),
    i1 = Math.min(GW - 1, Math.floor((maxx - GX0) / CS));
  const j0 = Math.max(0, Math.floor((minz - GZ0) / CS)),
    j1 = Math.min(GH - 1, Math.floor((maxz - GZ0) / CS));
  return [i0, i1, j0, j1];
}

function insert(c: Col) {
  const id = cols.length;
  cols.push(c);
  const [i0, i1, j0, j1] = cellRange(c.minx, c.maxx, c.minz, c.maxz);
  for (let j = j0; j <= j1; j++)
    for (let i = i0; i <= i1; i++) {
      const k = j * GW + i;
      (grid[k] ??= []).push(id);
    }
}

/** Convex polygon prism. Returns its id (for setColliderOn). */
export function addPoly(poly: P2[], y0: number, y1: number, mat: Mat = Mat.Stone, solidForPeds = true): number {
  // ensure positive signed area in (x,z) so that edge normals (dz, -dx) point outward
  let area = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i],
      b = poly[(i + 1) % poly.length];
    area += a[0] * b[1] - b[0] * a[1];
  }
  const p = area > 0 ? poly.slice() : poly.slice().reverse();
  const pts: number[] = [];
  let minx = 1e9,
    maxx = -1e9,
    minz = 1e9,
    maxz = -1e9,
    cx = 0,
    cz = 0;
  for (const [x, z] of p) {
    pts.push(x, z);
    minx = Math.min(minx, x);
    maxx = Math.max(maxx, x);
    minz = Math.min(minz, z);
    maxz = Math.max(maxz, z);
    cx += x;
    cz += z;
  }
  const id = cols.length;
  insert({ poly: true, pts, cx: cx / p.length, cz: cz / p.length, r: 0, y0, y1, mat, minx, maxx, minz, maxz, stamp: 0, solidForPeds, on: true });
  return id;
}

/** Oriented box (center, half extents, rotation around Y: local x axis = (cos r, -sin r)). */
export function addBox(cx: number, cz: number, hx: number, hz: number, rot: number, y0: number, y1: number, mat: Mat = Mat.Stone, solidForPeds = true) {
  const c = Math.cos(rot),
    s = Math.sin(rot);
  const P = (lx: number, lz: number): P2 => [cx + lx * c + lz * s, cz - lx * s + lz * c];
  addPoly([P(-hx, -hz), P(hx, -hz), P(hx, hz), P(-hx, hz)], y0, y1, mat, solidForPeds);
}

/** Segment wall with thickness. */
export function addWall(ax: number, az: number, bx: number, bz: number, th: number, y0: number, y1: number, mat: Mat = Mat.Stone) {
  const dx = bx - ax,
    dz = bz - az;
  const L = Math.hypot(dx, dz);
  if (L < 0.01) return;
  const nx = (-dz / L) * th * 0.5,
    nz = (dx / L) * th * 0.5;
  addPoly(
    [
      [ax + nx, az + nz],
      [bx + nx, bz + nz],
      [bx - nx, bz - nz],
      [ax - nx, az - nz],
    ],
    y0,
    y1,
    mat,
  );
}

export function addCircle(x: number, z: number, r: number, y0: number, y1: number, mat: Mat = Mat.Wood, solidForPeds = true) {
  insert({ poly: false, pts: [], cx: x, cz: z, r, y0, y1, mat, minx: x - r, maxx: x + r, minz: z - r, maxz: z + r, stamp: 0, solidForPeds, on: true });
}

export const colliderCount = () => cols.length;

/** Enables / disables a collider (doors): a disabled one blocks neither bodies nor rays. */
export function setColliderOn(id: number, on: boolean) {
  const c = cols[id];
  if (c) c.on = on;
}

// ---------------------------------------------------------------------------------------------
// Circle push-out

export interface PushResult {
  hit: boolean;
  nx: number;
  nz: number;
  depth: number;
  mat: Mat;
}
const res: PushResult = { hit: false, nx: 0, nz: 0, depth: 0, mat: Mat.Stone };

/**
 * Pushes a vertical capsule (circle radius r, from y to y+height) out of static geometry.
 * Mutates p.x/p.z. Returns the deepest contact normal.
 */
export function pushCircle(p: { x: number; z: number }, r: number, y: number, height: number, ped = false): PushResult {
  res.hit = false;
  res.depth = 0;
  res.nx = res.nz = 0;
  const [i0, i1, j0, j1] = cellRange(p.x - r, p.x + r, p.z - r, p.z + r);
  stamp++;
  for (let j = j0; j <= j1; j++)
    for (let i = i0; i <= i1; i++) {
      const list = grid[j * GW + i];
      if (!list) continue;
      for (const id of list) {
        const c = cols[id];
        if (c.stamp === stamp) continue;
        c.stamp = stamp;
        if (!c.on || (ped && !c.solidForPeds)) continue;
        if (y + height < c.y0 || y > c.y1 - 0.05) continue;
        if (p.x + r < c.minx || p.x - r > c.maxx || p.z + r < c.minz || p.z - r > c.maxz) continue;
        if (!c.poly) {
          const dx = p.x - c.cx,
            dz = p.z - c.cz;
          const d = Math.hypot(dx, dz);
          const pen = r + c.r - d;
          if (pen > 0) {
            const nx = d > 1e-5 ? dx / d : 1,
              nz = d > 1e-5 ? dz / d : 0;
            p.x += nx * pen;
            p.z += nz * pen;
            if (pen > res.depth) {
              res.depth = pen;
              res.nx = nx;
              res.nz = nz;
              res.mat = c.mat;
            }
            res.hit = true;
          }
          continue;
        }
        // polygon: find closest feature
        const pts = c.pts,
          n = pts.length >> 1;
        let inside = true;
        let bestD = 1e9,
          bnx = 0,
          bnz = 0,
          minOut = 1e9,
          onx = 0,
          onz = 0;
        for (let k = 0; k < n; k++) {
          const ax = pts[k * 2],
            az = pts[k * 2 + 1];
          const bx = pts[((k + 1) % n) * 2],
            bz = pts[((k + 1) % n) * 2 + 1];
          const ex = bx - ax,
            ez = bz - az;
          const L = Math.hypot(ex, ez);
          const nx = ez / L,
            nz = -ex / L; // outward for CCW-in-math (area<0 here means clockwise in screen), checked below
          const sd = (p.x - ax) * nx + (p.z - az) * nz;
          if (sd > 0) inside = false;
          // distance to segment
          let t = ((p.x - ax) * ex + (p.z - az) * ez) / (L * L);
          t = t < 0 ? 0 : t > 1 ? 1 : t;
          const qx = ax + ex * t,
            qz = az + ez * t;
          const dd = Math.hypot(p.x - qx, p.z - qz);
          if (dd < bestD) {
            bestD = dd;
            if (dd > 1e-5) {
              bnx = (p.x - qx) / dd;
              bnz = (p.z - qz) / dd;
            } else {
              bnx = nx;
              bnz = nz;
            }
          }
          if (-sd < minOut) {
            minOut = -sd;
            onx = nx;
            onz = nz;
          }
        }
        if (inside) {
          const pen = minOut + r;
          p.x += onx * pen;
          p.z += onz * pen;
          if (pen > res.depth) {
            res.depth = pen;
            res.nx = onx;
            res.nz = onz;
            res.mat = c.mat;
          }
          res.hit = true;
        } else if (bestD < r) {
          const pen = r - bestD;
          p.x += bnx * pen;
          p.z += bnz * pen;
          if (pen > res.depth) {
            res.depth = pen;
            res.nx = bnx;
            res.nz = bnz;
            res.mat = c.mat;
          }
          res.hit = true;
        }
      }
    }
  return res;
}

// ---------------------------------------------------------------------------------------------
// Ray casting (3D ray vs vertical prisms / cylinders)

export interface RayHit {
  t: number;
  x: number;
  y: number;
  z: number;
  nx: number;
  ny: number;
  nz: number;
  mat: Mat;
}

function rayCol(c: Col, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, maxT: number, out: RayHit): boolean {
  let tin = 0,
    tout = maxT,
    inx = 0,
    inz = 0;
  if (c.poly) {
    const pts = c.pts,
      n = pts.length >> 1;
    for (let k = 0; k < n; k++) {
      const ax = pts[k * 2],
        az = pts[k * 2 + 1];
      const bx = pts[((k + 1) % n) * 2],
        bz = pts[((k + 1) % n) * 2 + 1];
      const ex = bx - ax,
        ez = bz - az;
      const L = Math.hypot(ex, ez);
      const nx = ez / L,
        nz = -ex / L;
      const num = (ax - ox) * nx + (az - oz) * nz; // distance from origin to plane along normal (neg if outside)
      const den = dx * nx + dz * nz;
      if (Math.abs(den) < 1e-9) {
        if (num < 0) return false; // parallel and outside
        continue;
      }
      const t = num / den;
      if (den < 0) {
        // entering
        if (t > tin) {
          tin = t;
          inx = nx;
          inz = nz;
        }
      } else if (t < tout) tout = t;
      if (tin > tout) return false;
    }
  } else {
    const fx = ox - c.cx,
      fz = oz - c.cz;
    const a = dx * dx + dz * dz;
    if (a < 1e-9) {
      if (fx * fx + fz * fz > c.r * c.r) return false;
    } else {
      const b = fx * dx + fz * dz;
      const cc = fx * fx + fz * fz - c.r * c.r;
      const disc = b * b - a * cc;
      if (disc < 0) return false;
      const s = Math.sqrt(disc);
      const t0 = (-b - s) / a,
        t1 = (-b + s) / a;
      if (t0 > tin) {
        tin = t0;
        const hx = fx + dx * t0,
          hz = fz + dz * t0;
        inx = hx / c.r;
        inz = hz / c.r;
      }
      tout = Math.min(tout, t1);
      if (tin > tout) return false;
    }
  }
  // vertical slab
  const yin = oy + dy * tin;
  if (yin >= c.y0 && yin <= c.y1) {
    if (tin === 0 && inx === 0 && inz === 0) return false; // origin inside
    out.t = tin;
    out.nx = inx;
    out.ny = 0;
    out.nz = inz;
    out.mat = c.mat;
    return true;
  }
  if (yin > c.y1 && dy < 0) {
    const tt = (c.y1 - oy) / dy;
    if (tt >= tin && tt <= tout) {
      out.t = tt;
      out.nx = 0;
      out.ny = 1;
      out.nz = 0;
      out.mat = c.mat;
      return true;
    }
  }
  if (yin < c.y0 && dy > 0) {
    const tt = (c.y0 - oy) / dy;
    if (tt >= tin && tt <= tout) {
      out.t = tt;
      out.nx = 0;
      out.ny = -1;
      out.nz = 0;
      out.mat = c.mat;
      return true;
    }
  }
  return false;
}

const tmpHit: RayHit = { t: 0, x: 0, y: 0, z: 0, nx: 0, ny: 0, nz: 0, mat: Mat.Stone };

/** Ray against static geometry. d must be normalized. Ground is NOT included. */
export function raycast(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, maxT: number, out?: RayHit): RayHit | null {
  const best = out ?? { t: 0, x: 0, y: 0, z: 0, nx: 0, ny: 0, nz: 0, mat: Mat.Stone };
  let bestT = maxT;
  let found = false;
  stamp++;
  // 2D DDA over grid cells
  let gx = Math.floor((ox - GX0) / CS),
    gz = Math.floor((oz - GZ0) / CS);
  const sx = dx > 0 ? 1 : -1,
    sz = dz > 0 ? 1 : -1;
  const tdx = Math.abs(dx) > 1e-9 ? CS / Math.abs(dx) : 1e9,
    tdz = Math.abs(dz) > 1e-9 ? CS / Math.abs(dz) : 1e9;
  let tmx = Math.abs(dx) > 1e-9 ? ((dx > 0 ? gx + 1 : gx) * CS + GX0 - ox) / dx : 1e9;
  let tmz = Math.abs(dz) > 1e-9 ? ((dz > 0 ? gz + 1 : gz) * CS + GZ0 - oz) / dz : 1e9;
  let tcell = 0;
  for (let step = 0; step < 400; step++) {
    if (gx >= 0 && gx < GW && gz >= 0 && gz < GH) {
      const list = grid[gz * GW + gx];
      if (list)
        for (const id of list) {
          const c = cols[id];
          if (c.stamp === stamp) continue;
          c.stamp = stamp;
          if (c.on && rayCol(c, ox, oy, oz, dx, dy, dz, bestT, tmpHit) && tmpHit.t < bestT) {
            bestT = tmpHit.t;
            best.t = tmpHit.t;
            best.nx = tmpHit.nx;
            best.ny = tmpHit.ny;
            best.nz = tmpHit.nz;
            best.mat = tmpHit.mat;
            found = true;
          }
        }
    }
    if (found && bestT <= tcell) break;
    if (tmx < tmz) {
      tcell = tmx;
      tmx += tdx;
      gx += sx;
    } else {
      tcell = tmz;
      tmz += tdz;
      gz += sz;
    }
    if (tcell > bestT || tcell > maxT) break;
  }
  if (!found) return null;
  best.x = ox + dx * best.t;
  best.y = oy + dy * best.t;
  best.z = oz + dz * best.t;
  return best;
}

/** True if the segment between two points is free of static geometry. */
export function lineClear(ax: number, ay: number, az: number, bx: number, by: number, bz: number) {
  const dx = bx - ax,
    dy = by - ay,
    dz = bz - az;
  const L = Math.hypot(dx, dy, dz);
  if (L < 1e-4) return true;
  return !raycast(ax, ay, az, dx / L, dy / L, dz / L, L);
}
