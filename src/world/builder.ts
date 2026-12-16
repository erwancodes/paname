// Growable geometry buffers for merging thousands of quads into a few draw calls.
import * as THREE from 'three';

export class GeoBuf {
  pos: Float32Array;
  nor: Float32Array;
  uv: Float32Array;
  col: Float32Array;
  idx: Uint32Array;
  nv = 0;
  ni = 0;
  r = 1;
  g = 1;
  b = 1;
  constructor(cap = 1024) {
    this.pos = new Float32Array(cap * 3);
    this.nor = new Float32Array(cap * 3);
    this.uv = new Float32Array(cap * 2);
    this.col = new Float32Array(cap * 3);
    this.idx = new Uint32Array(cap * 2);
  }
  private grow(nv: number, ni: number) {
    if (this.nv + nv > this.pos.length / 3) {
      const cap = Math.max((this.pos.length / 3) * 2, this.nv + nv);
      const p = new Float32Array(cap * 3);
      p.set(this.pos);
      this.pos = p;
      const n = new Float32Array(cap * 3);
      n.set(this.nor);
      this.nor = n;
      const u = new Float32Array(cap * 2);
      u.set(this.uv);
      this.uv = u;
      const c = new Float32Array(cap * 3);
      c.set(this.col);
      this.col = c;
    }
    if (this.ni + ni > this.idx.length) {
      const i = new Uint32Array(Math.max(this.idx.length * 2, this.ni + ni));
      i.set(this.idx);
      this.idx = i;
    }
  }
  color(r: number, g: number, b: number) {
    this.r = r;
    this.g = g;
    this.b = b;
    return this;
  }
  vert(x: number, y: number, z: number, nx: number, ny: number, nz: number, u: number, v: number) {
    const k = this.nv++;
    this.pos[k * 3] = x;
    this.pos[k * 3 + 1] = y;
    this.pos[k * 3 + 2] = z;
    this.nor[k * 3] = nx;
    this.nor[k * 3 + 1] = ny;
    this.nor[k * 3 + 2] = nz;
    this.uv[k * 2] = u;
    this.uv[k * 2 + 1] = v;
    this.col[k * 3] = this.r;
    this.col[k * 3 + 1] = this.g;
    this.col[k * 3 + 2] = this.b;
    return k;
  }
  /**
   * Quad from 4 corners given counter-clockwise when seen from the front (normal side):
   * p0 bottom-left, p1 bottom-right, p2 top-right, p3 top-left.
   */
  quad(
    x0: number, y0: number, z0: number,
    x1: number, y1: number, z1: number,
    x2: number, y2: number, z2: number,
    x3: number, y3: number, z3: number,
    u0: number, v0: number, u1: number, v1: number,
    nx?: number, ny?: number, nz?: number,
  ) {
    this.grow(4, 6);
    if (nx === undefined) {
      const ax = x1 - x0, ay = y1 - y0, az = z1 - z0;
      const bx = x3 - x0, by = y3 - y0, bz = z3 - z0;
      nx = ay * bz - az * by;
      ny = az * bx - ax * bz;
      nz = ax * by - ay * bx;
      const l = Math.hypot(nx, ny, nz) || 1;
      nx /= l;
      ny! /= l;
      nz! /= l;
    }
    const a = this.vert(x0, y0, z0, nx, ny!, nz!, u0, v0);
    this.vert(x1, y1, z1, nx, ny!, nz!, u1, v0);
    this.vert(x2, y2, z2, nx, ny!, nz!, u1, v1);
    this.vert(x3, y3, z3, nx, ny!, nz!, u0, v1);
    const i = this.idx;
    let n = this.ni;
    i[n++] = a;
    i[n++] = a + 1;
    i[n++] = a + 2;
    i[n++] = a;
    i[n++] = a + 2;
    i[n++] = a + 3;
    this.ni = n;
  }
  /** Vertical wall quad from (ax,az) to (bx,bz), between y0 and y1. Front faces the side where (dz,-dx) points... computed so that the given outward normal is respected. */
  wall(ax: number, az: number, bx: number, bz: number, y0: number, y1: number, nx: number, nz: number, u0: number, v0: number, u1: number, v1: number) {
    // ensure a->b runs so that cross(up, b-a) ~ -normal  (CCW seen from outside)
    const dx = bx - ax,
      dz = bz - az;
    // right-hand: front normal of quad (a,b,b+up,a+up) = (b-a) x up = (dz*1 - 0, 0, -(dx*1)) -> ( -dz?, ...)
    // (dx,0,dz) x (0,1,0) = (0*0 - dz*1, dz*0 - dx*0, dx*1 - 0*0) = (-dz, 0, dx)
    if (-dz * nx + dx * nz < 0) {
      // swap direction, mirror u
      this.quad(bx, y0, bz, ax, y0, az, ax, y1, az, bx, y1, bz, u0, v0, u1, v1, nx, 0, nz);
    } else this.quad(ax, y0, az, bx, y0, bz, bx, y1, bz, ax, y1, az, u0, v0, u1, v1, nx, 0, nz);
  }
  /** Horizontal polygon (convex or simple via triangles list) facing up or down. */
  poly(pts: [number, number][], y: number, up: boolean, uvScale: number, tris?: number[][]) {
    const n = pts.length;
    this.grow(n, (n - 2) * 3 + (tris ? tris.length * 3 : 0));
    const base = this.nv;
    for (const [x, z] of pts) this.vert(x, y, z, 0, up ? 1 : -1, 0, x * uvScale, -z * uvScale);
    const faces = tris ?? Array.from({ length: n - 2 }, (_, k) => [0, k + 1, k + 2]);
    for (const [a, b, c] of faces) {
      // orientation check
      const ax = pts[a][0], az = pts[a][1], bx = pts[b][0], bz = pts[b][1], cx = pts[c][0], cz = pts[c][1];
      const cr = (bx - ax) * (cz - az) - (bz - az) * (cx - ax); // y-component of (b-a)x(c-a) is -cr
      const faceUp = -cr > 0;
      this.grow(0, 3);
      if (faceUp === up) {
        this.idx[this.ni++] = base + a;
        this.idx[this.ni++] = base + b;
        this.idx[this.ni++] = base + c;
      } else {
        this.idx[this.ni++] = base + a;
        this.idx[this.ni++] = base + c;
        this.idx[this.ni++] = base + b;
      }
    }
  }
  /** Axis-aligned-ish box given by center, half sizes and yaw. uv in meters * uvScale. */
  box(cx: number, cy: number, cz: number, hx: number, hy: number, hz: number, yaw = 0, uvScale = 0.5, bottom = false) {
    const c = Math.cos(yaw),
      s = Math.sin(yaw);
    const P = (lx: number, lz: number): [number, number] => [cx + lx * c + lz * s, cz - lx * s + lz * c];
    const p = [P(-hx, -hz), P(hx, -hz), P(hx, hz), P(-hx, hz)];
    const y0 = cy - hy,
      y1 = cy + hy;
    for (let i = 0; i < 4; i++) {
      const a = p[i],
        b = p[(i + 1) % 4];
      const mx = (a[0] + b[0]) / 2 - cx,
        mz = (a[1] + b[1]) / 2 - cz;
      const l = Math.hypot(mx, mz) || 1;
      const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
      this.wall(a[0], a[1], b[0], b[1], y0, y1, mx / l, mz / l, 0, y0 * uvScale, L * uvScale, y1 * uvScale);
    }
    this.poly(p, y1, true, uvScale);
    if (bottom) this.poly(p, y0, false, uvScale);
  }
  get empty() {
    return this.ni === 0;
  }
  toGeometry(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos.slice(0, this.nv * 3), 3));
    g.setAttribute('normal', new THREE.BufferAttribute(this.nor.slice(0, this.nv * 3), 3));
    g.setAttribute('uv', new THREE.BufferAttribute(this.uv.slice(0, this.nv * 2), 2));
    g.setAttribute('color', new THREE.BufferAttribute(this.col.slice(0, this.nv * 3), 3));
    g.setIndex(new THREE.BufferAttribute(this.idx.slice(0, this.ni), 1));
    g.computeBoundingBox();
    g.computeBoundingSphere();
    return g;
  }
}

/** Buffers bucketed by material key and 400 m chunk. */
export class ChunkedBufs {
  map = new Map<string, { mat: string; buf: GeoBuf }>();
  constructor(public size = 400) {}
  get(mat: string, x: number, z: number) {
    const k = `${mat}|${Math.floor(x / this.size)}|${Math.floor(z / this.size)}`;
    let e = this.map.get(k);
    if (!e) {
      e = { mat, buf: new GeoBuf(4096) };
      this.map.set(k, e);
    }
    return e.buf;
  }
  build(mats: Record<string, THREE.Material>, parent: THREE.Object3D, opts: { cast?: boolean; receive?: boolean } = {}) {
    for (const { mat, buf } of this.map.values()) {
      if (buf.empty) continue;
      const m = new THREE.Mesh(buf.toGeometry(), mats[mat]);
      m.castShadow = opts.cast ?? true;
      m.receiveShadow = opts.receive ?? true;
      m.matrixAutoUpdate = false;
      m.updateMatrix();
      parent.add(m);
    }
    this.map.clear();
  }
}
