// Procedural car models for the kinds that have no Blender GLB (emergency services, bus, moto,
// supercar, pickup). Same node layout and material names as the GLB templates (Body, Wheel_*,
// Plate_*, Siren_*), so vehicles.ts swaps materials, builds the far LOD and the shadow proxy
// exactly as for the imported cars. Geometry is merged per material and each model is built once.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { CarKind, CarSpec } from './vehicles';

export const PROCEDURAL_KINDS: readonly CarKind[] = ['ambulance', 'firetruck', 'bus', 'moto', 'supercar', 'pickup'];

type V3 = [number, number, number];

// ------------------------------------------------------------------------------------------------
// Template materials: the shared slots are swapped by name in vehicles.ts (matFor); the liveries
// are kept as they are, like the GLB liveries.
let SLOTS: Record<string, THREE.MeshStandardMaterial> | null = null;
function slots() {
  if (SLOTS) return SLOTS;
  const m = (name: string, color: number, o: THREE.MeshStandardMaterialParameters = {}) => {
    const x = new THREE.MeshStandardMaterial({ color, roughness: 0.5, metalness: 0.1, ...o });
    x.name = name;
    return x;
  };
  SLOTS = {
    Paint: m('Paint', 0xffffff),
    Glass: m('Glass', 0x0b0f14),
    Chrome: m('Chrome', 0xd8d8d8),
    Plastic: m('Plastic', 0x141518),
    Rubber: m('Rubber', 0x0e0e0e),
    Headlight: m('Headlight', 0xe8ecf0),
    Taillight: m('Taillight', 0x7a0606),
    SirenBlue: m('SirenBlue', 0x0a1a6a),
    LiveryRed: m('LiveryRed', 0xc4161c, { roughness: 0.35 }),
    LiveryWhite: m('LiveryWhite', 0xf4f4f2, { roughness: 0.35 }),
    LiveryBlue: m('LiveryBlue', 0x1446a0, { roughness: 0.35 }),
    LiveryYellow: m('LiveryYellow', 0xf2d21a, { roughness: 0.3, emissive: 0x3a3000, emissiveIntensity: 0.5 }),
    LiveryGreen: m('LiveryGreen', 0x1f7a55, { roughness: 0.35 }),
    Alu: m('Alu', 0xb9bec4, { metalness: 0.7, roughness: 0.35 }),
    LiveryLed: m('LiveryLed', 0x331800, { emissive: 0xff9a20, emissiveIntensity: 1.4 }),
    RiderSuit: m('RiderSuit', 0x1a1c22, { roughness: 0.8 }),
    RiderHelmet: m('RiderHelmet', 0xb8141c, { metalness: 0.3, roughness: 0.25 }),
    RiderVisor: m('RiderVisor', 0x101418, { metalness: 0.5, roughness: 0.1 }),
  };
  return SLOTS;
}

// ------------------------------------------------------------------------------------------------
// Geometry kit: primitives collected per material, merged into one mesh per material.
const M4 = new THREE.Matrix4();
const Q = new THREE.Quaternion();
const E = new THREE.Euler();
const P = new THREE.Vector3();
const S1 = new THREE.Vector3(1, 1, 1);
const SC = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);
const DIR = new THREE.Vector3();

class Kit {
  private byMat = new Map<string, THREE.BufferGeometry[]>();

  add(mat: string, g: THREE.BufferGeometry) {
    const ng = g.index ? g.toNonIndexed() : g;
    if (ng !== g) g.dispose();
    ng.deleteAttribute('uv');
    ng.clearGroups();
    let a = this.byMat.get(mat);
    if (!a) this.byMat.set(mat, (a = []));
    a.push(ng);
  }
  /** Box centred at (x, y, z), rotated by the XYZ euler (rx, ry, rz). */
  box(mat: string, w: number, h: number, d: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
    const g = new THREE.BoxGeometry(w, h, d);
    g.applyMatrix4(M4.compose(P.set(x, y, z), Q.setFromEuler(E.set(rx, ry, rz)), S1));
    this.add(mat, g);
  }
  /** Box and its mirror on the other side (x -> -x). */
  box2(mat: string, w: number, h: number, d: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
    this.box(mat, w, h, d, x, y, z, rx, ry, rz);
    this.box(mat, w, h, d, -x, y, z, rx, -ry, -rz);
  }
  private orient(a: V3, b: V3) {
    DIR.set(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    const len = DIR.length();
    Q.setFromUnitVectors(UP, DIR.multiplyScalar(1 / len));
    P.set((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2);
    return len;
  }
  /** Cylinder from a to b. */
  tube(mat: string, a: V3, b: V3, r: number, seg = 8) {
    const len = this.orient(a, b);
    const g = new THREE.CylinderGeometry(r, r, len, seg);
    g.applyMatrix4(M4.compose(P, Q, S1));
    this.add(mat, g);
  }
  /** Box from a to b (tx x tz section). */
  limb(mat: string, a: V3, b: V3, tx: number, tz = tx) {
    const len = this.orient(a, b);
    const g = new THREE.BoxGeometry(tx, len, tz);
    g.applyMatrix4(M4.compose(P, Q, S1));
    this.add(mat, g);
  }
  sphere(mat: string, r: number, x: number, y: number, z: number, sx = 1, sy = 1, sz = 1) {
    const g = new THREE.SphereGeometry(r, 12, 8);
    g.applyMatrix4(M4.compose(P.set(x, y, z), Q.identity(), SC.set(sx, sy, sz)));
    this.add(mat, g);
  }
  /**
   * Side profile extruded across the car, from x0 to x1. pts = (z, y) pairs going from the
   * front-bottom corner over the top to the rear-bottom corner; both bottom corners at the sill.
   * Wheel arches (axle z, increasing) are cut into the bottom edge: semicircles of radius R
   * centred at (axle, archY), archY >= sill.
   */
  prof(mat: string, pts: number[], x0: number, x1: number, bevel = 0, arches: number[] = [], archY = 0, R = 0) {
    const s = new THREE.Shape();
    s.moveTo(pts[0], pts[1]);
    for (let i = 2; i < pts.length; i += 2) s.lineTo(pts[i], pts[i + 1]);
    const sill = pts[pts.length - 1];
    for (const a of arches) {
      if (archY > sill + 1e-4) s.lineTo(a - R, sill);
      s.absarc(a, archY, R, Math.PI, 0, true);
      if (archY > sill + 1e-4) s.lineTo(a + R, sill);
    }
    const depth = x1 - x0 - 2 * bevel;
    const g = new THREE.ExtrudeGeometry(s, {
      depth,
      bevelEnabled: bevel > 0,
      bevelThickness: bevel,
      bevelSize: bevel,
      bevelOffset: -bevel,
      bevelSegments: 2,
      curveSegments: 8,
    });
    // shape (u, v, w) -> car (x = -w, y = v, z = u), then shift so x spans [x0, x1]
    g.rotateY(-Math.PI / 2);
    g.translate(x1 - bevel, 0, 0);
    this.add(mat, g);
  }
  /** Same profile on both sides, as a thin panel (side windows, decals). */
  side2(mat: string, pts: number[], x: number, t: number) {
    this.prof(mat, pts, x, x + t);
    this.prof(mat, pts, -x - t, -x);
  }
  /** Thin panel lying on the profile line (za, ya) -> (zb, yb), pushed `out` along its outer normal
   *  (points ordered front to rear over the top). */
  slab(mat: string, za: number, ya: number, zb: number, yb: number, w: number, t: number, out: number, x = 0) {
    const dz = zb - za,
      dy = yb - ya;
    const L = Math.hypot(dz, dy);
    const nz = dy / L,
      ny = -dz / L;
    this.box(mat, w, t, L, x, (ya + yb) / 2 + ny * out, (za + zb) / 2 + nz * out, Math.atan2(-dy, dz));
  }
  slab2(mat: string, za: number, ya: number, zb: number, yb: number, w: number, t: number, out: number, x: number) {
    this.slab(mat, za, ya, zb, yb, w, t, out, x);
    this.slab(mat, za, ya, zb, yb, w, t, out, -x);
  }
  /** One merged mesh per material under `parent`. */
  build(parent: THREE.Object3D, noLod = false) {
    const S = slots();
    for (const [name, list] of this.byMat) {
      const g = mergeGeometries(list, false);
      if (!g) throw new Error('car model merge failed: ' + name);
      for (const p of list) p.dispose();
      g.computeBoundingSphere();
      const m = new THREE.Mesh(g, S[name]);
      m.name = name;
      if (noLod) m.userData.noLod = true;
      parent.add(m);
    }
    this.byMat.clear();
  }
}

// ------------------------------------------------------------------------------------------------
// Shared node helpers
function wheels(root: THREE.Object3D, r: number, tw: number, wx: number, zf: number, zr: number) {
  const S = slots();
  const tire = new THREE.CylinderGeometry(r, r, tw, 18).rotateZ(Math.PI / 2);
  const hub = new THREE.CylinderGeometry(r * 0.6, r * 0.6, tw + 0.02, 12).rotateZ(Math.PI / 2);
  const put = (name: string, x: number, z: number) => {
    const g = new THREE.Group();
    g.name = name;
    g.position.set(x, r, z);
    const t = new THREE.Mesh(tire, S.Rubber);
    const h = new THREE.Mesh(hub, S.Chrome);
    g.add(t, h);
    root.add(g);
  };
  put('Wheel_FL', wx, zf);
  put('Wheel_FR', -wx, zf);
  put('Wheel_RL', wx, zr);
  put('Wheel_RR', -wx, zr);
}

function node(root: THREE.Object3D, name: string, x: number, y: number, z: number) {
  const o = new THREE.Object3D();
  o.name = name;
  o.position.set(x, y, z);
  root.add(o);
}

/** Siren_L (+x, left) / Siren_R: flashers merged per side; `fill` adds the left-side pieces. */
function sirens(root: THREE.Object3D, fill: (k: Kit, sx: number) => void) {
  for (const [name, sx] of [
    ['Siren_L', 1],
    ['Siren_R', -1],
  ] as const) {
    const g = new THREE.Group();
    g.name = name;
    const k = new Kit();
    fill(k, sx);
    k.build(g);
    root.add(g);
  }
}

/** Dark blocks between the wheels so the arches cut through the body are not see-through. */
function wells(k: Kit, wx: number, tw: number, sill: number, top: number, R: number, axles: number[]) {
  const w = 2 * wx - tw - 0.04;
  for (const a of axles) k.box('Plastic', w, top - sill, 2 * R, 0, (sill + top) / 2, a);
}

// ------------------------------------------------------------------------------------------------
// Models
function supercar(root: THREE.Object3D) {
  const k = new Kit();
  const r = 0.35,
    zf = 1.38,
    zr = -1.32,
    sill = 0.24,
    aY = 0.35,
    R = 0.37;
  k.prof('Paint', [2.2, sill, 2.3, 0.4, 2.28, 0.56, 1.85, 0.76, 1.0, 0.86, 0.7, 0.86, -1.55, 0.88, -2.2, 0.92, -2.3, 0.82, -2.26, sill], -1.0, 1.0, 0.07, [zr, zf], aY, R);
  // cabin (fastback)
  k.prof('Paint', [0.8, 0.8, 0.76, 0.86, -0.05, 1.08, -0.75, 1.1, -1.62, 0.86, -1.62, 0.8], -0.84, 0.84, 0.06);
  k.slab('Glass', 0.74, 0.87, -0.04, 1.075, 1.5, 0.02, 0.012);
  k.slab('Glass', -0.8, 1.09, -1.5, 0.89, 1.4, 0.02, 0.012);
  k.side2('Glass', [0.62, 0.9, -0.05, 1.05, -0.7, 1.06, -1.3, 0.9], 0.84, 0.012);
  // aero
  k.box('Plastic', 1.8, 0.04, 0.3, 0, 1.05, -2.1);
  k.box2('Plastic', 0.05, 0.13, 0.12, 0.6, 0.97, -2.1);
  k.box2('Plastic', 0.02, 0.2, 0.6, 1.0, 0.55, -0.6);
  k.box('Plastic', 1.7, 0.14, 0.2, 0, 0.3, -2.2);
  k.box('Plastic', 1.9, 0.04, 0.25, 0, 0.24, 2.15);
  k.box('Plastic', 1.2, 0.12, 0.03, 0, 0.36, 2.3);
  k.box2('Paint', 0.15, 0.07, 0.1, 0.95, 0.92, 0.55);
  // lights
  k.slab2('Headlight', 2.24, 0.6, 2.0, 0.71, 0.34, 0.03, 0.01, 0.6);
  k.box('Taillight', 1.8, 0.06, 0.04, 0, 0.78, -2.3);
  k.tube('Chrome', [0.2, 0.32, -2.2], [0.2, 0.32, -2.33], 0.045);
  k.tube('Chrome', [-0.2, 0.32, -2.2], [-0.2, 0.32, -2.33], 0.045);
  wells(k, 0.86, 0.27, sill, aY + R - 0.02, R, [zr, zf]);
  const body = new THREE.Group();
  body.name = 'Body';
  k.build(body);
  root.add(body);
  wheels(root, r, 0.27, 0.86, zf, zr);
  node(root, 'Plate_F', 0, 0.42, 2.305);
  node(root, 'Plate_R', 0, 0.55, -2.29);
}

function pickup(root: THREE.Object3D) {
  const k = new Kit();
  const r = 0.38,
    zf = 1.7,
    zr = -1.6,
    sill = 0.42,
    R = 0.46;
  k.prof('Paint', [2.7, sill, 2.8, 0.56, 2.8, 0.98, 2.62, 1.12, 1.3, 1.18, -0.8, 1.2, -0.8, 0.98, -2.72, 0.98, -2.76, 0.9, -2.72, sill], -1.03, 1.03, 0.06, [zr, zf], sill, R);
  // cab
  k.prof('Paint', [1.35, 1.1, 1.3, 1.18, 0.55, 1.82, -0.55, 1.85, -0.8, 1.82, -0.8, 1.1], -0.96, 0.96, 0.05);
  k.slab('Glass', 1.25, 1.22, 0.6, 1.79, 1.78, 0.02, 0.012);
  k.box('Glass', 1.5, 0.4, 0.02, 0, 1.55, -0.81);
  k.side2('Glass', [1.15, 1.25, 0.58, 1.76, -0.6, 1.78, -0.7, 1.25], 0.96, 0.012);
  k.box2('Paint', 0.02, 0.5, 0.08, 0.975, 1.5, 0);
  // bed
  k.box2('Paint', 0.07, 0.26, 1.94, 0.995, 1.11, -1.77);
  k.box('Paint', 2.06, 0.3, 0.07, 0, 1.11, -2.715);
  k.box('Plastic', 1.92, 0.02, 1.9, 0, 0.99, -1.77);
  // front / rear
  k.box('Plastic', 1.6, 0.35, 0.03, 0, 0.78, 2.8);
  k.box('Chrome', 1.65, 0.05, 0.04, 0, 0.97, 2.81);
  k.box2('Headlight', 0.35, 0.16, 0.04, 0.68, 0.86, 2.8);
  k.box('Plastic', 2.08, 0.16, 0.2, 0, 0.48, 2.78);
  k.box('Chrome', 2.06, 0.14, 0.16, 0, 0.5, -2.76);
  k.box2('Taillight', 0.06, 0.26, 0.04, 0.99, 1.08, -2.75);
  k.box2('Plastic', 0.18, 0.12, 0.08, 1.07, 1.3, 1.1);
  wells(k, 0.86, 0.3, sill, sill + R - 0.02, R, [zr, zf]);
  const body = new THREE.Group();
  body.name = 'Body';
  k.build(body);
  root.add(body);
  wheels(root, r, 0.3, 0.86, zf, zr);
  node(root, 'Plate_F', 0, 0.48, 2.885);
  node(root, 'Plate_R', 0, 0.72, -2.755);
}

function ambulance(root: THREE.Object3D) {
  const k = new Kit();
  const r = 0.36,
    zf = 1.85,
    zr = -1.65,
    sill = 0.36,
    R = 0.43;
  // cab, then the box cell (overhangs the cab roof)
  k.prof('Paint', [2.65, sill, 2.72, 0.5, 2.72, 1.0, 2.45, 1.18, 1.95, 1.28, 1.3, 2.05, 0.9, 2.1, 0.9, sill], -1.0, 1.0, 0.06, [zf], sill, R);
  k.prof('Paint', [1.15, sill, 1.15, 2.5, 1.05, 2.6, -2.65, 2.6, -2.75, 2.5, -2.75, sill], -1.08, 1.08, 0.06, [zr], sill, R);
  k.slab('Glass', 1.93, 1.31, 1.32, 2.02, 1.86, 0.02, 0.012);
  k.side2('Glass', [1.85, 1.35, 1.32, 1.98, 1.15, 1.98, 1.15, 1.35], 1.0, 0.012);
  k.box2('Glass', 0.01, 0.35, 0.7, 1.085, 2.05, 0.3);
  // livery: red band + blue line all round, star of life on the sides
  k.box2('LiveryRed', 0.01, 0.22, 3.86, 1.085, 1.25, -0.8);
  k.box2('LiveryRed', 0.01, 0.22, 1.6, 1.005, 0.95, 1.75);
  k.box2('LiveryBlue', 0.01, 0.06, 3.86, 1.085, 1.42, -0.8);
  for (let i = 0; i < 3; i++) k.box2('LiveryBlue', 0.012, 0.5, 0.14, 1.088, 1.9, -0.95, (i * Math.PI) / 3);
  k.box('LiveryRed', 2.0, 0.2, 0.01, 0, 1.4, -2.755);
  // rear doors
  k.box('Plastic', 0.02, 1.9, 0.012, 0, 1.4, -2.756);
  k.box2('Glass', 0.6, 0.4, 0.02, 0.45, 2.1, -2.755);
  k.box2('Taillight', 0.14, 0.4, 0.04, 0.92, 0.95, -2.765);
  // front / rear
  k.box('Plastic', 1.3, 0.3, 0.03, 0, 0.82, 2.72);
  k.box2('Headlight', 0.32, 0.16, 0.04, 0.66, 0.88, 2.72);
  k.box('Plastic', 2.02, 0.2, 0.18, 0, 0.5, 2.7);
  k.box('Plastic', 2.16, 0.16, 0.2, 0, 0.45, -2.78);
  k.box2('Plastic', 0.06, 0.3, 0.12, 1.12, 1.55, 1.65);
  k.box2('Plastic', 0.14, 0.03, 0.03, 1.05, 1.6, 1.65);
  k.box('Plastic', 1.6, 0.04, 0.3, 0, 2.62, 0.95);
  wells(k, 0.86, 0.28, sill, sill + R - 0.02, R, [zr, zf]);
  const body = new THREE.Group();
  body.name = 'Body';
  k.build(body);
  root.add(body);
  sirens(root, (s, sx) => {
    s.box('SirenBlue', 0.7, 0.12, 0.25, 0.4 * sx, 2.7, 0.95);
    s.box('SirenBlue', 0.1, 0.1, 0.1, 0.95 * sx, 2.66, -2.6);
    s.box('SirenBlue', 0.14, 0.06, 0.03, 0.3 * sx, 1.02, 2.73);
  });
  wheels(root, r, 0.28, 0.86, zf, zr);
  node(root, 'Plate_F', 0, 0.5, 2.795);
  node(root, 'Plate_R', 0, 0.45, -2.885);
}

function firetruck(root: THREE.Object3D) {
  const k = new Kit();
  const r = 0.5,
    zf = 2.3,
    zr = -2.3,
    sill = 0.5,
    R = 0.58;
  k.prof('Paint', [3.55, sill, 3.62, 0.62, 3.62, 1.5, 3.52, 2.55, 3.35, 2.75, 1.45, 2.75, 1.45, sill], -1.2, 1.2, 0.07, [zf], sill, R);
  k.prof('Paint', [1.5, sill, 1.5, 2.6, -3.6, 2.6, -3.6, sill], -1.24, 1.24, 0.05, [zr], sill, R);
  k.slab('Glass', 3.61, 1.62, 3.535, 2.45, 2.1, 0.02, 0.012);
  k.side2('Glass', [3.45, 1.65, 3.4, 2.5, 1.6, 2.5, 1.6, 1.65], 1.2, 0.012);
  k.box2('Paint', 0.02, 0.9, 0.1, 1.212, 2.07, 2.5);
  // equipment lockers (roller shutters), stripes
  k.box2('Alu', 0.012, 1.35, 1.5, 1.245, 1.78, 0.65);
  k.box2('Alu', 0.012, 1.35, 1.6, 1.245, 1.78, -0.96);
  k.box2('Alu', 0.012, 1.35, 1.68, 1.245, 1.78, -2.66);
  k.box('Alu', 1.9, 1.5, 0.012, 0, 1.7, -3.606);
  k.box2('LiveryWhite', 0.01, 0.14, 3.2, 1.245, 0.85, -0.11);
  k.box2('LiveryWhite', 0.01, 0.14, 0.7, 1.245, 0.85, -3.24);
  k.box2('LiveryYellow', 0.01, 0.12, 2.0, 1.205, 1.3, 2.55);
  // ladder on the roof
  k.box2('Alu', 0.06, 0.1, 6.4, 0.42, 2.95, -0.4);
  k.box2('Alu', 0.06, 0.15, 0.06, 0.42, 2.825, 2.4);
  k.box2('Alu', 0.06, 0.3, 0.06, 0.42, 2.75, -3.2);
  for (let i = 0; i < 16; i++) k.tube('Alu', [0.42, 2.95, -3.4 + i * 0.4], [-0.42, 2.95, -3.4 + i * 0.4], 0.025, 6);
  // front / rear
  k.box('Plastic', 1.4, 0.5, 0.03, 0, 1.1, 3.625);
  k.box2('Headlight', 0.3, 0.2, 0.04, 0.85, 0.95, 3.625);
  k.box('Plastic', 2.44, 0.28, 0.25, 0, 0.62, 3.62);
  k.box2('Taillight', 0.15, 0.3, 0.04, 1.05, 0.85, -3.61);
  k.box('Plastic', 2.4, 0.2, 0.2, 0, 0.55, -3.62);
  k.box('Plastic', 1.2, 0.2, 6.8, 0, 0.45, 0);
  k.box2('Plastic', 0.06, 0.4, 0.14, 1.38, 2.0, 3.25);
  k.box2('Plastic', 0.18, 0.03, 0.03, 1.29, 2.2, 3.25);
  k.box('Plastic', 1.8, 0.04, 0.32, 0, 2.77, 3.15);
  wells(k, 1.0, 0.36, sill, sill + R - 0.02, R, [zr, zf]);
  const body = new THREE.Group();
  body.name = 'Body';
  k.build(body);
  root.add(body);
  sirens(root, (s, sx) => {
    s.box('SirenBlue', 0.8, 0.14, 0.28, 0.45 * sx, 2.86, 3.15);
    s.box('SirenBlue', 0.12, 0.12, 0.12, 1.1 * sx, 2.67, -3.5);
    s.box('SirenBlue', 0.16, 0.07, 0.03, 0.45 * sx, 1.42, 3.63);
  });
  wheels(root, r, 0.36, 1.0, zf, zr);
  node(root, 'Plate_F', 0, 0.62, 3.75);
  node(root, 'Plate_R', 0, 0.55, -3.725);
}

function bus(root: THREE.Object3D) {
  const k = new Kit();
  const r = 0.48,
    zf = 2.6,
    zr = -2.4,
    sill = 0.3,
    aY = 0.48,
    R = 0.55;
  k.prof('Paint', [5.2, sill, 5.25, 0.45, 5.25, 2.75, 5.1, 2.95, -5.1, 2.95, -5.25, 2.8, -5.25, sill], -1.26, 1.26, 0.08, [zr, zf], aY, R);
  // windows: left side runs to the driver, right side stops at the front door
  k.box('Glass', 0.01, 1.0, 9.7, 1.264, 2.15, 0.05);
  k.box('Glass', 0.01, 1.0, 8.75, -1.264, 2.15, -0.425);
  // doors (right side)
  for (const [z, w] of [
    [4.55, 1.0],
    [0.4, 1.2],
  ]) {
    k.box('Glass', 0.012, 2.2, w, -1.264, 1.5, z);
    k.box('Plastic', 0.014, 2.2, 0.04, -1.266, 1.5, z);
    k.box('Plastic', 0.014, 2.2, 0.05, -1.266, 1.5, z + w / 2);
    k.box('Plastic', 0.014, 2.2, 0.05, -1.266, 1.5, z - w / 2);
  }
  k.box2('LiveryGreen', 0.01, 0.3, 10.2, 1.272, 1.3, 0);
  // front / rear
  k.box('Glass', 2.3, 1.4, 0.02, 0, 1.78, 5.255);
  k.box('LiveryLed', 1.5, 0.18, 0.02, 0, 2.62, 5.255);
  k.box('Plastic', 2.5, 0.25, 0.1, 0, 0.42, 5.27);
  k.box2('Headlight', 0.35, 0.15, 0.03, 0.85, 0.72, 5.26);
  k.box('Glass', 2.0, 0.7, 0.02, 0, 2.3, -5.256);
  k.box('LiveryLed', 0.5, 0.16, 0.02, 0, 2.76, -5.256);
  k.box2('Taillight', 0.12, 0.5, 0.03, 1.1, 0.9, -5.26);
  k.box('Plastic', 2.5, 0.25, 0.1, 0, 0.42, -5.27);
  k.box('Paint', 1.6, 0.25, 2.2, 0, 3.05, 0.5);
  k.box2('Plastic', 0.06, 0.35, 0.1, 1.4, 2.2, 5.3);
  k.box2('Plastic', 0.15, 0.03, 0.03, 1.33, 2.45, 5.28);
  wells(k, 1.02, 0.34, sill, aY + R - 0.02, R, [zr, zf]);
  const body = new THREE.Group();
  body.name = 'Body';
  k.build(body);
  root.add(body);
  wheels(root, r, 0.34, 1.02, zf, zr);
  node(root, 'Plate_F', 0, 0.42, 5.325);
  node(root, 'Plate_R', 0, 0.42, -5.325);
}

function moto(root: THREE.Object3D) {
  const S = slots();
  const k = new Kit();
  const r = 0.32,
    zf = 0.72,
    zr = -0.72;
  // fairing + tank
  k.prof('Paint', [0.42, 0.55, 0.62, 0.85, 0.62, 1.0, 0.45, 1.12, 0.25, 1.02, -0.05, 1.0, -0.25, 0.88, -0.15, 0.5], -0.17, 0.17, 0.05);
  k.slab('Glass', 0.6, 1.05, 0.38, 1.24, 0.3, 0.015, 0);
  k.box('Headlight', 0.16, 0.1, 0.03, 0, 0.92, 0.625);
  // seat, tail, engine, frame
  k.box('Plastic', 0.26, 0.08, 0.55, 0, 0.93, -0.45);
  k.box('Paint', 0.2, 0.14, 0.5, 0, 0.95, -0.85, 0.25);
  k.box('Taillight', 0.12, 0.05, 0.03, 0, 0.98, -1.095);
  k.box('Plastic', 0.3, 0.32, 0.45, 0, 0.5, 0.05);
  k.limb('Plastic', [0.09, 0.5, -0.15], [0.09, r, zr], 0.05);
  k.limb('Plastic', [-0.09, 0.5, -0.15], [-0.09, r, zr], 0.05);
  k.tube('Chrome', [0.08, r, zf], [0.08, 1.0, 0.52], 0.025);
  k.tube('Chrome', [-0.08, r, zf], [-0.08, 1.0, 0.52], 0.025);
  k.tube('Plastic', [0.3, 1.04, 0.47], [-0.3, 1.04, 0.47], 0.018);
  k.tube('Rubber', [0.3, 1.04, 0.47], [0.22, 1.04, 0.47], 0.024);
  k.tube('Rubber', [-0.3, 1.04, 0.47], [-0.22, 1.04, 0.47], 0.024);
  k.tube('Chrome', [-0.14, 0.42, -0.25], [-0.14, 0.62, -0.85], 0.05, 10);
  k.box('Paint', 0.14, 0.03, 0.4, 0, 0.68, zf);
  const body = new THREE.Group();
  body.name = 'Body';
  k.build(body);
  root.add(body);
  // rider (shown only while ridden; kept out of the far LOD / shadow proxy)
  const rk = new Kit();
  rk.box('RiderSuit', 0.32, 0.16, 0.26, 0, 1.06, -0.38);
  rk.limb('RiderSuit', [0, 1.1, -0.36], [0, 1.5, -0.05], 0.36, 0.22);
  rk.sphere('RiderHelmet', 0.14, 0, 1.66, 0.04);
  rk.box('RiderVisor', 0.2, 0.07, 0.05, 0, 1.67, 0.17);
  for (const sx of [1, -1]) {
    rk.limb('RiderSuit', [0.2 * sx, 1.45, -0.08], [0.27 * sx, 1.25, 0.17], 0.1);
    rk.limb('RiderSuit', [0.27 * sx, 1.25, 0.17], [0.3 * sx, 1.08, 0.44], 0.09);
    rk.limb('RiderSuit', [0.13 * sx, 1.05, -0.35], [0.2 * sx, 0.95, 0.1], 0.14);
    rk.limb('RiderSuit', [0.2 * sx, 0.95, 0.1], [0.18 * sx, 0.55, -0.15], 0.12);
    rk.box('Plastic', 0.1, 0.1, 0.24, 0.18 * sx, 0.5, -0.1);
  }
  const rider = new THREE.Group();
  rider.name = 'Rider';
  rk.build(rider, true);
  root.add(rider);
  // two real wheels on the centre line; FR/RR are empty so the 4-wheel code keeps working
  const tire = new THREE.TorusGeometry(r - 0.065, 0.065, 8, 22).rotateY(Math.PI / 2);
  const hub = new THREE.CylinderGeometry(0.2, 0.2, 0.05, 14).rotateZ(Math.PI / 2);
  for (const [name, z, real] of [
    ['Wheel_FL', zf, true],
    ['Wheel_FR', zf, false],
    ['Wheel_RL', zr, true],
    ['Wheel_RR', zr, false],
  ] as const) {
    const g = new THREE.Group();
    g.name = name;
    g.position.set(0, r, z);
    if (real) g.add(new THREE.Mesh(tire, S.Rubber), new THREE.Mesh(hub, S.Chrome));
    root.add(g);
  }
}

const BUILDERS: Partial<Record<CarKind, (root: THREE.Object3D) => void>> = {
  supercar,
  pickup,
  ambulance,
  firetruck,
  bus,
  moto,
};
const cache = new Map<CarKind, THREE.Group>();

/** Template for a procedural kind (built once, cloned per car like a GLB scene). */
export function buildCarModel(kind: CarKind, _spec: CarSpec): THREE.Group {
  let g = cache.get(kind);
  if (g) return g;
  const fn = BUILDERS[kind];
  if (!fn) throw new Error('no procedural model for ' + kind);
  g = new THREE.Group();
  g.name = 'car_' + kind;
  fn(g);
  cache.set(kind, g);
  return g;
}
