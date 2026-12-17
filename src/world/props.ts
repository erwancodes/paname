// Street furniture: plane trees, lamps (+ night light pools), traffic lights, benches,
// Morris columns, newspaper kiosks, metro entrances and café terraces. Everything is instanced
// and bucketed in 400 m chunks so frustum culling works.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { Rng } from '../util';
import * as T from '../textures';
import {
  CELLS, OUTER, Cell, NODES, EDGES, ETOILE, RIVER, CHAMP, TUILERIES, CONCORDE, TROCA, EIFFEL, SIDEWALK_Y,
  WORLD, lightState, edgeHeading, bridgeAt, XROADS,
} from './layout';
import { addCircle, addBox, Mat } from './colliders';
import { getPlaces, toWorld } from './places';

// big chunks keep the draw-call count low; each prop type has its own view distance
const CH = 400;
const rng = new Rng(9090);
const M4 = new THREE.Matrix4();
const Q = new THREE.Quaternion();
const E = new THREE.Euler();
const P = new THREE.Vector3();
const S = new THREE.Vector3();
const C = new THREE.Color();

// ------------------------------------------------------------------------------------------------
// occupancy (so props don't overlap each other, and so other systems can test free spots)
const OCC = new Map<string, { x: number; z: number; r: number }[]>();
const okey = (i: number, j: number) => `${i},${j}`;
export function occupied(x: number, z: number, r: number) {
  const i0 = Math.floor((x - r - 4) / 8),
    i1 = Math.floor((x + r + 4) / 8);
  const j0 = Math.floor((z - r - 4) / 8),
    j1 = Math.floor((z + r + 4) / 8);
  for (let i = i0; i <= i1; i++)
    for (let j = j0; j <= j1; j++) {
      const l = OCC.get(okey(i, j));
      if (!l) continue;
      for (const o of l) if ((o.x - x) ** 2 + (o.z - z) ** 2 < (o.r + r) ** 2) return true;
    }
  return false;
}
function occupy(x: number, z: number, r: number) {
  const k = okey(Math.floor(x / 8), Math.floor(z / 8));
  let l = OCC.get(k);
  if (!l) OCC.set(k, (l = []));
  l.push({ x, z, r });
}
function nearEtoile(x: number, z: number, m = 6) {
  return Math.hypot(x - ETOILE.x, z - ETOILE.z) < ETOILE.bOut + m;
}

// ------------------------------------------------------------------------------------------------
/** Collects instance transforms per chunk, then builds one InstancedMesh per chunk. */
class Inst {
  chunks = new Map<string, { m: number[]; c: number[]; cx: number; cz: number }>();
  meshes: THREE.InstancedMesh[] = [];
  static all: { m: THREE.InstancedMesh; cx: number; cz: number; cull: number }[] = [];
  constructor(
    public geo: THREE.BufferGeometry,
    public mat: THREE.Material,
    public cast = true,
    public receive = true,
    public colored = false,
    /** view distance, measured to the chunk's nearest edge */
    public cull = 600,
  ) {}
  add(x: number, y: number, z: number, yaw = 0, s = 1, sy = s, col?: THREE.Color) {
    const k = `${Math.floor(x / CH)},${Math.floor(z / CH)}`;
    let ch = this.chunks.get(k);
    if (!ch) this.chunks.set(k, (ch = { m: [], c: [], cx: (Math.floor(x / CH) + 0.5) * CH, cz: (Math.floor(z / CH) + 0.5) * CH }));
    E.set(0, yaw, 0);
    Q.setFromEuler(E);
    M4.compose(P.set(x, y, z), Q, S.set(s, sy, s));
    for (let i = 0; i < 16; i++) ch.m.push(M4.elements[i]);
    const cc = col ?? C.setRGB(1, 1, 1);
    ch.c.push(cc.r, cc.g, cc.b);
    return this;
  }
  build(parent: THREE.Object3D) {
    for (const { m, c, cx, cz } of this.chunks.values()) {
      const n = m.length / 16;
      const im = new THREE.InstancedMesh(this.geo, this.mat, n);
      im.instanceMatrix.array.set(m);
      if (this.colored) im.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(c), 3);
      im.castShadow = this.cast;
      im.receiveShadow = this.receive;
      im.matrixAutoUpdate = false;
      im.computeBoundingSphere();
      parent.add(im);
      this.meshes.push(im);
      Inst.all.push({ m: im, cx, cz, cull: this.cull });
    }
    this.chunks.clear();
    return this;
  }
}

// ------------------------------------------------------------------------------------------------
// geometry helpers
function cyl(r0: number, r1: number, h: number, seg: number, y: number, open = false) {
  const g = new THREE.CylinderGeometry(r1, r0, h, seg, 1, open);
  g.translate(0, y + h / 2, 0);
  return g;
}
function boxG(w: number, h: number, d: number, x: number, y: number, z: number) {
  const g = new THREE.BoxGeometry(w, h, d);
  g.translate(x, y + h / 2, z);
  return g;
}
function clean(g: THREE.BufferGeometry) {
  for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'uv') g.deleteAttribute(k);
  return g;
}
function merge(list: THREE.BufferGeometry[]) {
  const allIndexed = list.every((g) => g.index);
  return mergeGeometries(list.map((g) => clean(allIndexed ? g : g.index ? g.toNonIndexed() : g)), false)!;
}

/** Plane tree crown made of leaf cards with spherical normals: cheap and fluffy. */
function crownGeometry(seed: number, cards = 26) {
  const r = new Rng(seed);
  const pos: number[] = [],
    nor: number[] = [],
    uv: number[] = [];
  const cy = 8.6;
  const up = new THREE.Vector3(),
    a = new THREE.Vector3(),
    b = new THREE.Vector3(),
    n = new THREE.Vector3(),
    c = new THREE.Vector3();
  for (let i = 0; i < cards; i++) {
    // point in an ellipsoid, biased to the shell
    const th = r.next() * Math.PI * 2,
      ph = Math.acos(r.range(-0.75, 1));
    const rad = Math.pow(r.next(), 0.35);
    c.set(Math.sin(ph) * Math.cos(th) * 3.9 * rad, Math.cos(ph) * 2.9 * rad, Math.sin(ph) * Math.sin(th) * 3.9 * rad);
    n.copy(c).normalize();
    if (n.lengthSq() < 0.1) n.set(0, 1, 0);
    // random card orientation
    a.set(r.range(-1, 1), r.range(-1, 1), r.range(-1, 1)).normalize();
    up.set(r.range(-1, 1), r.range(-1, 1), r.range(-1, 1)).normalize();
    b.crossVectors(a, up).normalize();
    const s = r.range(2.5, 3.4);
    const corners = [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, -1],
      [1, 1],
      [-1, 1],
    ];
    const nn = n.clone().multiplyScalar(0.75).add(new THREE.Vector3(0, 0.35, 0)).normalize();
    for (const [u, v] of corners) {
      pos.push(c.x + (a.x * u + b.x * v) * s, cy + c.y + (a.y * u + b.y * v) * s, c.z + (a.z * u + b.z * v) * s);
      nor.push(nn.x, nn.y, nn.z);
      uv.push((u + 1) / 2, (v + 1) / 2);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.computeBoundingSphere();
  return g;
}

function trunkGeometry() {
  const parts: THREE.BufferGeometry[] = [cyl(0.34, 0.22, 5.2, 8, 0)];
  for (let i = 0; i < 4; i++) {
    const g = new THREE.CylinderGeometry(0.09, 0.16, 3.6, 6, 1, true);
    g.translate(0, 1.8, 0);
    g.rotateZ(0.5 + (i % 2) * 0.15);
    g.rotateY((i / 4) * Math.PI * 2 + 0.4);
    g.translate(0, 4.9, 0);
    parts.push(g);
  }
  const g = merge(parts);
  // bark UV: stretch vertically
  const uv = g.attributes.uv as THREE.BufferAttribute;
  for (let i = 0; i < uv.count; i++) uv.setY(i, uv.getY(i) * 3);
  return g;
}

function lampGeometry() {
  const iron = merge([
    cyl(0.24, 0.2, 0.25, 8, 0),
    cyl(0.17, 0.12, 0.9, 8, 0.25),
    cyl(0.09, 0.07, 3.3, 6, 1.15, true),
    cyl(0.1, 0.14, 0.18, 6, 4.45),
    cyl(0.32, 0.06, 0.22, 4, 5.21), // roof
    cyl(0.04, 0.0, 0.25, 4, 5.43),
  ]);
  iron.rotateY(Math.PI / 4);
  const glass = cyl(0.17, 0.29, 0.6, 4, 4.62, false);
  glass.rotateY(Math.PI / 4);
  return { iron, glass: clean(glass) };
}

function trafficLightGeometry() {
  const pole = merge([cyl(0.09, 0.08, 3.3, 8, 0), boxG(0.32, 1.0, 0.26, 0, 2.55, 0), boxG(0.4, 0.06, 0.12, 0, 3.55, 0.08)]);
  // visors
  const visors: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 3; i++) visors.push(boxG(0.26, 0.03, 0.14, 0, 3.32 - i * 0.29, 0.19));
  return { pole, visors: merge(visors) };
}

function benchGeometry() {
  const wood = merge([boxG(1.8, 0.06, 0.45, 0, 0.42, 0), boxG(1.8, 0.4, 0.05, 0, 0.5, -0.24)]);
  const iron = merge([boxG(0.06, 0.45, 0.5, -0.75, 0, 0), boxG(0.06, 0.45, 0.5, 0.75, 0, 0), boxG(0.06, 0.5, 0.06, -0.75, 0.45, -0.26), boxG(0.06, 0.5, 0.06, 0.75, 0.45, -0.26)]);
  return { wood, iron };
}

function morrisGeometry() {
  const body = cyl(0.62, 0.62, 2.6, 18, 0.35, true);
  const iron = merge([cyl(0.72, 0.68, 0.35, 18, 0), cyl(0.7, 0.66, 0.2, 18, 2.95), new THREE.SphereGeometry(0.66, 18, 8, 0, Math.PI * 2, 0, Math.PI / 2).translate(0, 3.15, 0), cyl(0.06, 0.02, 0.6, 8, 3.75)]);
  return { body: clean(body), iron };
}

function kioskGeometry() {
  const iron = merge([
    boxG(2.6, 0.5, 1.7, 0, 0, 0),
    boxG(0.1, 2.0, 0.1, -1.25, 0.5, -0.8),
    boxG(0.1, 2.0, 0.1, 1.25, 0.5, -0.8),
    boxG(0.1, 2.0, 0.1, -1.25, 0.5, 0.8),
    boxG(0.1, 2.0, 0.1, 1.25, 0.5, 0.8),
    boxG(2.9, 0.35, 2.0, 0, 2.5, 0),
    new THREE.SphereGeometry(1.2, 14, 6, 0, Math.PI * 2, 0, Math.PI / 2).scale(1.25, 0.6, 0.85).translate(0, 2.85, 0),
    cyl(0.07, 0.02, 0.5, 6, 3.5),
  ]);
  const panel = merge([boxG(2.4, 1.9, 1.5, 0, 0.55, 0)]);
  return { iron, panel };
}

function metroGeometry() {
  // Guimard-style entrance: green railings on three sides, two stems with lamps and a sign
  const L = 4.2,
    W = 1.9;
  const iron: THREE.BufferGeometry[] = [];
  const railH = 0.95;
  const rails = (ax: number, az: number, bx: number, bz: number) => {
    const len = Math.hypot(bx - ax, bz - az);
    const g = boxG(len, 0.06, 0.06, 0, railH, 0);
    g.rotateY(-Math.atan2(bz - az, bx - ax));
    g.translate((ax + bx) / 2, 0, (az + bz) / 2);
    iron.push(g);
    const g2 = boxG(len, 0.05, 0.05, 0, 0.12, 0);
    g2.rotateY(-Math.atan2(bz - az, bx - ax));
    g2.translate((ax + bx) / 2, 0, (az + bz) / 2);
    iron.push(g2);
    const n = Math.round(len / 0.32);
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      iron.push(boxG(0.035, railH, 0.035, ax + (bx - ax) * t, 0.1, az + (bz - az) * t));
    }
  };
  rails(-L / 2, -W / 2, L / 2, -W / 2);
  rails(-L / 2, W / 2, L / 2, W / 2);
  rails(L / 2, -W / 2, L / 2, W / 2);
  // stems curving over the stairs entrance (at -x end)
  for (const s of [-1, 1]) {
    for (let i = 0; i < 8; i++) {
      const t0 = i / 8,
        t1 = (i + 1) / 8;
      const y0 = t0 * 3.2,
        y1 = t1 * 3.2;
      const z0 = s * (W / 2) * (1 - 0.35 * Math.sin(t0 * Math.PI)),
        z1 = s * (W / 2) * (1 - 0.35 * Math.sin(t1 * Math.PI));
      const len = Math.hypot(y1 - y0, z1 - z0);
      const g = new THREE.CylinderGeometry(0.06, 0.07, len, 6);
      g.rotateX(Math.atan2(z1 - z0, y1 - y0));
      g.translate(-L / 2, (y0 + y1) / 2, (z0 + z1) / 2);
      iron.push(g);
    }
  }
  iron.push(boxG(0.1, 0.42, W * 0.8, -L / 2, 2.55, 0));
  const glow = merge([new THREE.SphereGeometry(0.16, 10, 8).scale(0.8, 1.4, 0.8).translate(-L / 2, 3.32, -W * 0.33), new THREE.SphereGeometry(0.16, 10, 8).scale(0.8, 1.4, 0.8).translate(-L / 2, 3.32, W * 0.33)]);
  const sign = boxG(0.12, 0.34, W * 0.74, -L / 2 - 0.01, 2.59, 0);
  const pit = new THREE.PlaneGeometry(L - 0.2, W - 0.2).rotateX(-Math.PI / 2).translate(0, 0.01, 0);
  return { iron: merge(iron), glow: clean(glow), sign: clean(sign), pit: clean(pit), L, W };
}

function terraceGeometry() {
  // one round table + two bistro chairs, centered
  const table = merge([cyl(0.3, 0.3, 0.03, 14, 0.72), cyl(0.03, 0.03, 0.7, 6, 0.02), cyl(0.22, 0.22, 0.03, 10, 0)]);
  const chair: THREE.BufferGeometry[] = [];
  for (const s of [-1, 1]) {
    chair.push(boxG(0.42, 0.05, 0.42, s * 0.62, 0.45, 0));
    chair.push(boxG(0.05, 0.45, 0.42, s * 0.62 + s * 0.2, 0.5, 0));
    for (const dx of [-0.17, 0.17]) for (const dz of [-0.17, 0.17]) chair.push(boxG(0.03, 0.45, 0.03, s * 0.62 + dx, 0, dz));
  }
  return { table, chair: merge(chair) };
}

function guimardSignTexture() {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 96;
  const g = c.getContext('2d')!;
  g.fillStyle = '#d7c27a';
  g.fillRect(0, 0, 512, 96);
  g.fillStyle = '#20402b';
  g.font = 'bold 46px Georgia';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText('MÉTROPOLITAIN', 256, 50);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function kioskTexture() {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 256;
  const g = c.getContext('2d')!;
  g.fillStyle = '#1f4a33';
  g.fillRect(0, 0, 512, 256);
  const r = new Rng(5);
  const titles = ['LE MONDE', 'LIBÉRATION', 'LE FIGARO', "L'ÉQUIPE", 'PARIS MATCH', 'LE PARISIEN'];
  for (let i = 0; i < 12; i++) {
    const x = (i % 6) * 84 + 6,
      y = Math.floor(i / 6) * 120 + 10;
    g.fillStyle = `hsl(${r.int(0, 360)},50%,${r.int(35, 75)}%)`;
    g.fillRect(x, y, 76, 108);
    g.fillStyle = '#fff';
    g.fillRect(x + 4, y + 4, 68, 18);
    g.fillStyle = '#111';
    g.font = 'bold 11px Arial';
    g.textAlign = 'center';
    g.fillText(r.pick(titles), x + 38, y + 17);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// ------------------------------------------------------------------------------------------------
export interface Props {
  group: THREE.Group;
  update(time: number, night: number, camX: number, camZ: number): void;
  lamps: { x: number; z: number }[];
  trees: { x: number; z: number }[];
  /** where a passer-by can sit: bench seats and café chairs (yaw = the way the sitter faces) */
  seats: Seat[];
}
export interface Seat {
  x: number;
  y: number;
  z: number;
  yaw: number;
  bench: boolean;
}

interface SideLine {
  ax: number;
  az: number;
  bx: number;
  bz: number;
  nx: number; // inward normal (from curb towards buildings)
  nz: number;
  sw: number; // sidewalk width
}

function cellSides(c: Cell): SideLine[] {
  const out: SideLine[] = [];
  if (c.front.n) out.push({ ax: c.x0, az: c.z0, bx: c.x1, bz: c.z0, nx: 0, nz: 1, sw: c.sw.n });
  if (c.front.s) out.push({ ax: c.x0, az: c.z1, bx: c.x1, bz: c.z1, nx: 0, nz: -1, sw: c.sw.s });
  if (c.front.w) out.push({ ax: c.x0, az: c.z0, bx: c.x0, bz: c.z1, nx: 1, nz: 0, sw: c.sw.w });
  if (c.front.e) out.push({ ax: c.x1, az: c.z0, bx: c.x1, bz: c.z1, nx: -1, nz: 0, sw: c.sw.e });
  return out;
}

export function buildProps(): Props {
  const group = new THREE.Group();
  group.name = 'props';
  // keep the doorways of the enterable places free (trees, lamps, benches, terraces, kiosks, metro)
  for (const p of getPlaces()) {
    const [x, z] = toWorld(p, 0, -1.5);
    occupy(x, z, 2.2);
  }

  // ---------------------------------------------------------------- materials
  const leaves = T.makeLeaves();
  const crownMat = new THREE.MeshStandardMaterial({ map: leaves, alphaTest: 0.45, side: THREE.DoubleSide, roughness: 0.85 });
  const barkMat = new THREE.MeshStandardMaterial({ map: T.makeBark(), roughness: 0.9 });
  const ironMat = new THREE.MeshStandardMaterial({ color: 0x1b2420, roughness: 0.45, metalness: 0.6 });
  const greenMat = new THREE.MeshStandardMaterial({ color: 0x1f4630, roughness: 0.5, metalness: 0.4 });
  const glassMat = new THREE.MeshStandardMaterial({ color: 0xfff1d0, roughness: 0.2, emissive: 0xffc27a, emissiveIntensity: 0 });
  const woodMat = new THREE.MeshStandardMaterial({ color: 0x6b4a2e, roughness: 0.8 });
  const grateMat = new THREE.MeshStandardMaterial({ color: 0x2b2b29, roughness: 0.6, metalness: 0.5, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  const morrisMat = new THREE.MeshStandardMaterial({ map: T.makeMorris(), roughness: 0.7 });
  const kioskMat = new THREE.MeshStandardMaterial({ map: kioskTexture(), roughness: 0.7 });
  const signMat = new THREE.MeshStandardMaterial({ map: guimardSignTexture(), roughness: 0.6, emissive: 0xffd28a, emissiveIntensity: 0 });
  const metroGlow = new THREE.MeshStandardMaterial({ color: 0xff9a3c, emissive: 0xff7a20, emissiveIntensity: 0.4, roughness: 0.3 });
  const pitMat = new THREE.MeshBasicMaterial({ color: 0x050505 });
  const rattanMat = new THREE.MeshStandardMaterial({ color: 0x9b7a4c, roughness: 0.85 });
  const tableMat = new THREE.MeshStandardMaterial({ color: 0xcfcfc8, roughness: 0.4, metalness: 0.4 });
  const poolMat = new THREE.MeshBasicMaterial({
    map: T.makeLightPool(),
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    fog: false,
    polygonOffset: true,
    polygonOffsetFactor: -6,
    polygonOffsetUnits: -6,
    color: 0x000000,
  });
  const bulbMat = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false });

  // ---------------------------------------------------------------- geometries
  const crowns = [crownGeometry(1), crownGeometry(2), crownGeometry(3)];
  const trunk = trunkGeometry();
  const lamp = lampGeometry();
  const tl = trafficLightGeometry();
  const bench = benchGeometry();
  const morris = morrisGeometry();
  const kiosk = kioskGeometry();
  const metro = metroGeometry();
  const terrace = terraceGeometry();
  const grate = new THREE.PlaneGeometry(1.5, 1.5).rotateX(-Math.PI / 2);
  const pool = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);

  // small street furniture: no shadow and a short view distance (it is a few pixels further away)
  const iCrown = crowns.map((g) => new Inst(g, crownMat, true, true, true, 620));
  const iTrunk = new Inst(trunk, barkMat, true, true, false, 620);
  const iGrate = new Inst(grate, grateMat, false, true, false, 160);
  const iLampIron = new Inst(lamp.iron, ironMat, true, true, false, 520);
  const iLampGlass = new Inst(lamp.glass, glassMat, false, false, false, 520);
  const iPool = new Inst(pool, poolMat, false, false, false, 300);
  const iTlPole = new Inst(tl.pole, ironMat, true, true, false, 420);
  const iTlVisor = new Inst(tl.visors, ironMat, false, false, false, 260);
  const iBenchW = new Inst(bench.wood, woodMat, false, true, false, 200);
  const iBenchI = new Inst(bench.iron, ironMat, false, true, false, 200);
  const iMorrisB = new Inst(morris.body, morrisMat, true, true, false, 320);
  const iMorrisI = new Inst(morris.iron, greenMat, false, true, false, 320);
  const iKioskI = new Inst(kiosk.iron, greenMat, true, true, false, 320);
  const iKioskP = new Inst(kiosk.panel, kioskMat, false, true, false, 320);
  const iMetroI = new Inst(metro.iron, greenMat, false, true, false, 260);
  const iMetroG = new Inst(metro.glow, metroGlow, false, false, false, 260);
  const iMetroS = new Inst(metro.sign, signMat, false, false, false, 260);
  const iMetroP = new Inst(metro.pit, pitMat, false, false, false, 260);
  const iTable = new Inst(terrace.table, tableMat, false, true, false, 180);
  const iChair = new Inst(terrace.chair, rattanMat, false, true, false, 180);

  const trees: { x: number; z: number }[] = [];
  const lamps: { x: number; z: number }[] = [];
  const seats: Seat[] = [];
  /** seat at local (lx, lz) of a prop placed at (x, z) turned by rot, sitter facing `face` */
  const seat = (x: number, z: number, rot: number, lx: number, lz: number, face: number, bench: boolean) => {
    const c = Math.cos(rot),
      s = Math.sin(rot);
    seats.push({ x: x + lx * c + lz * s, y: SIDEWALK_Y, z: z - lx * s + lz * c, yaw: face, bench });
  };

  const addTree = (x: number, z: number, y = SIDEWALK_Y, grateOn = true) => {
    if (nearEtoile(x, z) || occupied(x, z, 1.2)) return;
    occupy(x, z, 1.2);
    const s = rng.range(0.85, 1.2);
    const yaw = rng.range(0, Math.PI * 2);
    iTrunk.add(x, y, z, yaw, s * 0.95 + 0.05, s);
    const tint = rng.range(0.75, 1.1);
    C.setRGB(tint * rng.range(0.92, 1.05), tint, tint * rng.range(0.85, 1));
    iCrown[rng.int(0, 2)].add(x, y, z, yaw, s * rng.range(0.9, 1.15), s, C);
    if (grateOn) iGrate.add(x, y + 0.012, z, 0);
    addCircle(x, z, 0.32 * s, y - 1, y + 5, Mat.Wood);
    trees.push({ x, z });
  };
  const addLamp = (x: number, z: number, y = SIDEWALK_Y, poolOff = { x: 0, z: 0 }) => {
    if (nearEtoile(x, z, 2) || occupied(x, z, 0.6)) return;
    occupy(x, z, 0.6);
    iLampIron.add(x, y, z, 0);
    iLampGlass.add(x, y, z, 0);
    iPool.add(x + poolOff.x, SIDEWALK_Y + 0.03, z + poolOff.z, rng.range(0, 6), 15, 1);
    addCircle(x, z, 0.17, y - 1, y + 5, Mat.Metal);
    lamps.push({ x, z });
  };

  // ---------------------------------------------------------------- street sides
  const sides: SideLine[] = [];
  for (const c of CELLS) sides.push(...cellSides(c));
  for (const c of OUTER) sides.push(...cellSides(c));

  for (const sd of sides) {
    const len = Math.hypot(sd.bx - sd.ax, sd.bz - sd.az);
    const dx = (sd.bx - sd.ax) / len,
      dz = (sd.bz - sd.az) / len;
    const margin = 9;
    if (len < margin * 2 + 4) continue;
    const at = (t: number, off: number) => ({ x: sd.ax + dx * t + sd.nx * off, z: sd.az + dz * t + sd.nz * off });
    const wide = sd.sw >= 5.5;
    if (wide) {
      // plane trees every 10 m, lamps between every second pair
      const n = Math.floor((len - margin * 2) / 10);
      const t0 = (len - n * 10) / 2;
      for (let k = 0; k <= n; k++) {
        const p = at(t0 + k * 10, 1.5);
        addTree(p.x, p.z);
        if (k < n && k % 3 === 1) {
          const q = at(t0 + k * 10 + 5, 0.55);
          addLamp(q.x, q.z, SIDEWALK_Y, { x: -sd.nx * 2, z: -sd.nz * 2 });
        } else if (k < n && rng.chance(0.22)) {
          // bench between trees, facing the street
          const q = at(t0 + k * 10 + 5, 1.6);
          if (!occupied(q.x, q.z, 1.1)) {
            occupy(q.x, q.z, 1.1);
            const yaw = Math.atan2(-sd.nx, -sd.nz);
            iBenchW.add(q.x, SIDEWALK_Y, q.z, yaw);
            seat(q.x, q.z, yaw, -0.45, -0.04, yaw, true);
            seat(q.x, q.z, yaw, 0.45, -0.04, yaw, true);
            iBenchI.add(q.x, SIDEWALK_Y, q.z, yaw);
            addBox(q.x, q.z, 0.9, 0.3, yaw, SIDEWALK_Y, 0.9, Mat.Wood);
          }
        }
      }
      // Morris column near one corner, sometimes
      if (rng.chance(0.18)) {
        const p = at(rng.chance(0.5) ? 7 : len - 7, 2.6);
        if (!occupied(p.x, p.z, 1)) {
          occupy(p.x, p.z, 1);
          iMorrisB.add(p.x, SIDEWALK_Y, p.z, rng.range(0, 6));
          iMorrisI.add(p.x, SIDEWALK_Y, p.z, 0);
          addCircle(p.x, p.z, 0.7, 0, 4, Mat.Stone);
        }
      }
      // café terrace against the facade
      if (sd.sw >= 5.5 && rng.chance(0.3)) {
        const tc = rng.range(18, len - 30);
        const nT = rng.int(3, 6);
        for (let k = 0; k < nT; k++) {
          const p = at(tc + k * 2.2, sd.sw - 1.0);
          if (occupied(p.x, p.z, 0.8)) continue;
          occupy(p.x, p.z, 0.9);
          const yaw = Math.atan2(dx, dz) + Math.PI / 2;
          iTable.add(p.x, SIDEWALK_Y, p.z, yaw);
          const cy = yaw + rng.range(-0.2, 0.2);
          iChair.add(p.x, SIDEWALK_Y, p.z, cy);
          // each chair faces the table: local -x for the one at +x and the other way round
          for (const side of [-1, 1]) seat(p.x, p.z, cy, side * 0.7, 0, Math.atan2(-side * Math.cos(cy), side * Math.sin(cy)), false);
          addCircle(p.x, p.z, 0.75, 0, 1, Mat.Wood);
        }
      }
    } else {
      if (sd.nx < 0 || sd.nz < 0) continue; // one side of narrow streets only
      const n = Math.floor((len - margin * 2) / 30);
      const t0 = (len - n * 30) / 2;
      for (let k = 0; k <= n; k++) {
        const q = at(t0 + k * 30, 0.5);
        addLamp(q.x, q.z, SIDEWALK_Y, { x: -sd.nx * 1.5, z: -sd.nz * 1.5 });
      }
    }
  }

  // ---------------------------------------------------------------- squares & gardens
  for (const c of CELLS) {
    if (c.kind !== 'square' && c.kind !== 'garden') continue;
    const inset = Math.max(c.sw.n, c.sw.w) + 3;
    for (let x = c.x0 + inset; x <= c.x1 - inset; x += 9) {
      addTree(x, c.z0 + inset, SIDEWALK_Y, false);
      addTree(x, c.z1 - inset, SIDEWALK_Y, false);
    }
    for (let z = c.z0 + inset + 9; z <= c.z1 - inset - 9; z += 9) {
      addTree(c.x0 + inset, z, SIDEWALK_Y, false);
      addTree(c.x1 - inset, z, SIDEWALK_Y, false);
    }
    const cx = (c.x0 + c.x1) / 2,
      cz = (c.z0 + c.z1) / 2;
    for (const [ox, oz] of [
      [-12, -12],
      [12, -12],
      [-12, 12],
      [12, 12],
    ]) addLamp(cx + ox, cz + oz);
  }

  // Champ de Mars: long alleys of trees on both sides
  for (let z = CHAMP.z0 + 12; z < CHAMP.z1 - 8; z += 9) {
    for (const x of [CHAMP.x0 + 7, CHAMP.x0 + 14, CHAMP.x1 - 7, CHAMP.x1 - 14]) {
      if (Math.hypot(x - EIFFEL.x, z - EIFFEL.z) < EIFFEL.half + 22) continue;
      addTree(x, z, SIDEWALK_Y, false);
    }
  }
  for (let z = CHAMP.z0 + 30; z < CHAMP.z1; z += 26) {
    if (Math.abs(z - EIFFEL.z) < EIFFEL.half + 15) continue;
    addLamp(CHAMP.x0 + 20, z);
    addLamp(CHAMP.x1 - 20, z);
  }
  // Tuileries: quincunx groves north and south of the central alley + terrace rows
  for (let x = TUILERIES.x0 + 14; x < TUILERIES.x1 - 14; x += 8) {
    addTree(x, TUILERIES.z0 + 7, SIDEWALK_Y, false);
    addTree(x, TUILERIES.z1 - 7, SIDEWALK_Y, false);
    const inGrove = x > TUILERIES.x0 + 110 && x < TUILERIES.x1 - 40;
    if (inGrove)
      for (const z0 of [-92, 50]) for (let z = z0; z < z0 + 42; z += 8) addTree(x + ((z / 8) % 2) * 4, z, SIDEWALK_Y, false);
  }
  for (let x = TUILERIES.x0 + 20; x < TUILERIES.x1; x += 30) {
    addLamp(x, -8);
    addLamp(x, 8);
  }
  // Concorde: lamps around the square
  for (let a = 0; a < 16; a++) {
    const t = (a / 16) * Math.PI * 2;
    addLamp(CONCORDE.x0 + 65 + Math.cos(t) * 52, -1 + Math.sin(t) * 90);
  }
  // Trocadéro gardens: a few trees on the slopes
  for (let x = TROCA.x0 + 10; x < TROCA.x1 - 10; x += 12) {
    if (Math.abs(x - EIFFEL.x) < 30) continue;
    addTree(x, TROCA.z0 + 8, SIDEWALK_Y, false);
    addTree(x, TROCA.z1 - 6, SIDEWALK_Y, false);
  }

  // ---------------------------------------------------------------- quays (along the Seine)
  for (const [zTree, zLamp, zPoolOff] of [
    [RIVER.quayN + 3.2, RIVER.z0 - 1.0, 0],
    [RIVER.quayS - 3.2, RIVER.z1 + 1.0, 0],
  ] as const) {
    for (let x = WORLD.x0 + 8; x < WORLD.x1 - 8; x += 11) {
      if (bridgeAt(x) || bridgeAt(x - 6) || bridgeAt(x + 6)) continue;
      addTree(x, zTree, SIDEWALK_Y, true);
    }
    for (let x = WORLD.x0 + 14; x < WORLD.x1 - 8; x += 26) {
      if (bridgeAt(x)) continue;
      addLamp(x, zLamp, SIDEWALK_Y, { x: 0, z: zPoolOff });
    }
  }
  // lamps on bridges (parapets)
  for (const r of XROADS) {
    if (!r.bridge) continue;
    for (let z = RIVER.z0 + 14; z < RIVER.z1 - 6; z += 24)
      for (const s of [-1, 1]) {
        const x = r.c + s * (r.w / 2 + 2.6);
        if (occupied(x, z, 0.6)) continue;
        occupy(x, z, 0.6);
        iLampIron.add(x, 0.15, z, 0);
        iLampGlass.add(x, 0.15, z, 0);
        iPool.add(x - s * 2.5, 0.2, z, 0, 14, 1);
        addCircle(x, z, 0.17, -1, 5, Mat.Metal);
        lamps.push({ x, z });
      }
  }

  // ---------------------------------------------------------------- traffic lights
  interface TL {
    node: number;
    axis: 'x' | 'z';
    i: number; // first bulb index
  }
  const tls: TL[] = [];
  const bulbPos: number[] = [];
  for (const e of EDGES) {
    const n = NODES[e.to];
    if (!n.lights) continue;
    const h = edgeHeading(e);
    const fx = Math.sin(h),
      fz = Math.cos(h);
    const rx = -Math.cos(h),
      rz = Math.sin(h);
    const s = e.s1 - e.dir * 5.2;
    const cx = e.axis === 'x' ? e.c : s;
    const cz = e.axis === 'x' ? s : e.c;
    const off = e.w / 2 + 0.55;
    const px = cx + rx * off,
      pz = cz + rz * off;
    // housing faces the approaching traffic (i.e. -forward); local +z of the geometry is the face
    const yaw = Math.atan2(-fx, -fz);
    iTlPole.add(px, SIDEWALK_Y, pz, yaw);
    iTlVisor.add(px, SIDEWALK_Y, pz, yaw);
    occupy(px, pz, 0.5);
    addCircle(px, pz, 0.12, 0, 4, Mat.Metal);
    tls.push({ node: n.id, axis: e.axis, i: bulbPos.length / 3 });
    for (let k = 0; k < 3; k++) bulbPos.push(px - fx * 0.15, SIDEWALK_Y + 3.22 - k * 0.29, pz - fz * 0.15);
  }
  // 20 triangles is plenty for a 20 cm lens (there are thousands of them)
  const bulbGeo = new THREE.IcosahedronGeometry(0.1, 0);
  bulbGeo.scale(1, 1, 0.45);
  const bulbs = new THREE.InstancedMesh(bulbGeo, bulbMat, bulbPos.length / 3);
  for (let i = 0; i < bulbPos.length / 3; i++) {
    M4.makeTranslation(bulbPos[i * 3], bulbPos[i * 3 + 1], bulbPos[i * 3 + 2]);
    bulbs.setMatrixAt(i, M4);
    bulbs.setColorAt(i, C.setRGB(0.1, 0.1, 0.1));
  }
  bulbs.computeBoundingSphere();
  group.add(bulbs);

  // ---------------------------------------------------------------- kiosks & metro entrances (hand-tuned spots on wide sidewalks)
  const wideSides = sides.filter((s) => s.sw >= 5.5 && Math.hypot(s.bx - s.ax, s.bz - s.az) > 60);
  const sideRng = new Rng(31337);
  const pickSpot = (need: number, off: number) => {
    for (let tries = 0; tries < 40; tries++) {
      const sd = sideRng.pick(wideSides);
      const len = Math.hypot(sd.bx - sd.ax, sd.bz - sd.az);
      const t = sideRng.range(16, len - 16);
      const dx = (sd.bx - sd.ax) / len,
        dz = (sd.bz - sd.az) / len;
      const x = sd.ax + dx * t + sd.nx * off,
        z = sd.az + dz * t + sd.nz * off;
      if (nearEtoile(x, z, 10) || occupied(x, z, need)) continue;
      return { x, z, yaw: Math.atan2(dz, dx), sd };
    }
    return null;
  };
  for (let k = 0; k < 16; k++) {
    const p = pickSpot(2.2, 2.9);
    if (!p) continue;
    occupy(p.x, p.z, 2.2);
    const yaw = -p.yaw;
    iKioskI.add(p.x, SIDEWALK_Y, p.z, yaw);
    iKioskP.add(p.x, SIDEWALK_Y, p.z, yaw);
    addBox(p.x, p.z, 1.35, 0.9, yaw, 0, 3.2, Mat.Metal);
  }
  for (let k = 0; k < 18; k++) {
    const p = pickSpot(2.8, 2.6);
    if (!p) continue;
    occupy(p.x, p.z, 2.8);
    const yaw = -p.yaw;
    iMetroI.add(p.x, SIDEWALK_Y, p.z, yaw);
    iMetroG.add(p.x, SIDEWALK_Y, p.z, yaw);
    iMetroS.add(p.x, SIDEWALK_Y, p.z, yaw);
    iMetroP.add(p.x, SIDEWALK_Y, p.z, yaw);
    addBox(p.x, p.z, metro.L / 2, metro.W / 2, yaw, 0, 1.1, Mat.Metal, true);
  }

  for (const i of [...iCrown, iTrunk, iGrate, iLampIron, iLampGlass, iPool, iTlPole, iTlVisor, iBenchW, iBenchI, iMorrisB, iMorrisI, iKioskI, iKioskP, iMetroI, iMetroG, iMetroS, iMetroP, iTable, iChair]) i.build(group);
  for (const m of iPool.meshes) m.renderOrder = 2;

  // ---------------------------------------------------------------- update
  const RED = new THREE.Color(3.2, 0.15, 0.08),
    AMB = new THREE.Color(3.0, 1.3, 0.05),
    GRN = new THREE.Color(0.1, 2.6, 0.9),
    OFF = new THREE.Color(0.06, 0.06, 0.06);
  let acc = 1;
  let lastNight = -1;
  let lastCX = 1e9,
    lastCZ = 1e9;
  return {
    group,
    lamps,
    trees,
    seats,
    update(time, night, camX, camZ) {
      if ((camX - lastCX) ** 2 + (camZ - lastCZ) ** 2 > 400) {
        lastCX = camX;
        lastCZ = camZ;
        for (const c of Inst.all) {
          const dx = Math.max(0, Math.abs(c.cx - camX) - CH / 2),
            dz = Math.max(0, Math.abs(c.cz - camZ) - CH / 2);
          c.m.visible = dx * dx + dz * dz < c.cull * c.cull;
        }
      }
      acc += 1;
      if (acc >= 6) {
        acc = 0;
        for (const t of tls) {
          const n = NODES[t.node];
          if ((n.x - camX) ** 2 + (n.z - camZ) ** 2 > 400 * 400) continue;
          const st = lightState(n, t.axis, time);
          bulbs.setColorAt(t.i, st === 2 ? RED : OFF);
          bulbs.setColorAt(t.i + 1, st === 1 ? AMB : OFF);
          bulbs.setColorAt(t.i + 2, st === 0 ? GRN : OFF);
        }
        bulbs.instanceColor!.needsUpdate = true;
      }
      if (Math.abs(night - lastNight) > 0.01) {
        lastNight = night;
        const k = THREE.MathUtils.smoothstep(night, 0.15, 0.6);
        glassMat.emissiveIntensity = k * 3.2;
        signMat.emissiveIntensity = k * 0.9;
        metroGlow.emissiveIntensity = 0.4 + k * 3;
        poolMat.color.setRGB(k * 0.85, k * 0.85, k * 0.85);
        poolMat.visible = k > 0.01;
      }
    },
  };
}

