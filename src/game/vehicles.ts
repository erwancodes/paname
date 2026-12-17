// Cars: GLB models from Blender, arcade physics with rigid-body style impulses, damage, fire,
// explosions, lights and sirens.
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { makeLightPool, makePlate } from '../textures';
import { pushCircle, type PushResult } from '../world/colliders';
import { groundY, inWater, RIVER } from '../world/layout';
import { clamp, damp, lerp, rand, Rng } from '../util';
import type { FX } from './fx';
import type { AudioSystem, LoopSound } from '../audio';
import { buildCarModel, PROCEDURAL_KINDS } from './carmodels';

export type CarKind = 'hatch' | 'sedan' | 'taxi' | 'police' | 'sport' | 'van' | 'ambulance' | 'firetruck' | 'bus' | 'moto' | 'supercar' | 'pickup';
/** Index = network id: only ever append. */
export const CAR_KINDS: CarKind[] = ['hatch', 'sedan', 'taxi', 'police', 'sport', 'van', 'ambulance', 'firetruck', 'bus', 'moto', 'supercar', 'pickup'];

export interface CarSpec {
  zF: number; // front bumper (local z)
  zB: number; // rear bumper
  halfW: number;
  height: number;
  wb: number;
  wheelR: number;
  mass: number;
  accel: number;
  maxSpeed: number;
  brake: number;
  grip: number;
  steerMax: number;
  engine: 'car' | 'van' | 'sport';
  price: number;
  /** emergency light bar (Siren_L / Siren_R nodes), toggled by Vehicle.siren */
  siren?: boolean;
}
export const SPECS: Record<CarKind, CarSpec> = {
  hatch: { zF: 2.1, zB: -1.99, halfW: 1.08, height: 1.48, wb: 2.58, wheelR: 0.31, mass: 1100, accel: 7, maxSpeed: 46, brake: 12, grip: 7.5, steerMax: 0.62, engine: 'car', price: 900 },
  sedan: { zF: 2.32, zB: -2.42, halfW: 1.12, height: 1.49, wb: 2.78, wheelR: 0.32, mass: 1450, accel: 7.5, maxSpeed: 52, brake: 12, grip: 7, steerMax: 0.58, engine: 'car', price: 1500 },
  taxi: { zF: 2.32, zB: -2.42, halfW: 1.12, height: 1.64, wb: 2.78, wheelR: 0.32, mass: 1450, accel: 7.5, maxSpeed: 52, brake: 12, grip: 7, steerMax: 0.58, engine: 'car', price: 1300 },
  police: { zF: 2.32, zB: -2.42, halfW: 1.12, height: 1.63, wb: 2.78, wheelR: 0.32, mass: 1550, accel: 9.5, maxSpeed: 60, brake: 13, grip: 7.8, steerMax: 0.6, engine: 'car', price: 2500, siren: true },
  sport: { zF: 2.26, zB: -2.23, halfW: 1.1, height: 1.2, wb: 2.6, wheelR: 0.34, mass: 1350, accel: 12.5, maxSpeed: 74, brake: 15, grip: 8.5, steerMax: 0.55, engine: 'sport', price: 6000 },
  van: { zF: 2.66, zB: -2.68, halfW: 1.3, height: 2.45, wb: 3.4, wheelR: 0.34, mass: 2300, accel: 5, maxSpeed: 38, brake: 10, grip: 6, steerMax: 0.55, engine: 'van', price: 1100 },
  // procedural models (carmodels.ts)
  ambulance: { zF: 2.7, zB: -2.75, halfW: 1.15, height: 2.6, wb: 3.5, wheelR: 0.36, mass: 2600, accel: 6.5, maxSpeed: 44, brake: 11, grip: 6.2, steerMax: 0.55, engine: 'van', price: 2000, siren: true },
  firetruck: { zF: 3.6, zB: -3.6, halfW: 1.3, height: 3.0, wb: 4.6, wheelR: 0.5, mass: 9000, accel: 4.5, maxSpeed: 36, brake: 9, grip: 5.5, steerMax: 0.5, engine: 'van', price: 3000, siren: true },
  // shorter physics wheelbase than the model (5 m) so it still turns at Paris junctions
  bus: { zF: 5.25, zB: -5.25, halfW: 1.28, height: 3.1, wb: 4.8, wheelR: 0.48, mass: 11000, accel: 3.6, maxSpeed: 30, brake: 8, grip: 5.2, steerMax: 0.6, engine: 'van', price: 1500 },
  moto: { zF: 1.05, zB: -1.05, halfW: 0.42, height: 1.3, wb: 1.45, wheelR: 0.32, mass: 260, accel: 13, maxSpeed: 62, brake: 14, grip: 9, steerMax: 0.7, engine: 'sport', price: 2500 },
  supercar: { zF: 2.3, zB: -2.3, halfW: 1.12, height: 1.1, wb: 2.7, wheelR: 0.35, mass: 1400, accel: 15, maxSpeed: 88, brake: 17, grip: 9, steerMax: 0.52, engine: 'sport', price: 15000 },
  pickup: { zF: 2.75, zB: -2.75, halfW: 1.15, height: 1.85, wb: 3.3, wheelR: 0.38, mass: 2100, accel: 7, maxSpeed: 46, brake: 11, grip: 6.5, steerMax: 0.56, engine: 'car', price: 1800 },
};

// Traffic mix (weights): no emergency kinds, buses rare.
const TRAFFIC_MOVING: [CarKind, number][] = [
  ['hatch', 26],
  ['sedan', 24],
  ['taxi', 14],
  ['van', 10],
  ['pickup', 8],
  ['moto', 8],
  ['sport', 5],
  ['bus', 2.5],
  ['supercar', 1.5],
];
const TRAFFIC_PARKED: [CarKind, number][] = [
  ['hatch', 33],
  ['sedan', 28],
  ['van', 10],
  ['pickup', 9],
  ['taxi', 8],
  ['moto', 7],
  ['sport', 4],
  ['supercar', 1],
];
const sumW = (t: [CarKind, number][]) => t.reduce((a, e) => a + e[1], 0);
const TRAFFIC_SUM = [sumW(TRAFFIC_MOVING), sumW(TRAFFIC_PARKED)];

/** Random civilian kind for traffic (moving) or kerbside parking. */
export function pickTrafficKind(parked: boolean): CarKind {
  const t = parked ? TRAFFIC_PARKED : TRAFFIC_MOVING;
  let r = Math.random() * TRAFFIC_SUM[parked ? 1 : 0];
  for (const [k, w] of t) {
    r -= w;
    if (r < 0) return k;
  }
  return 'hatch';
}

// ------------------------------------------------------------------------------------------------
// Shared materials
const PAINTS = [0xf2f2f0, 0x0c0d10, 0x9a9ea3, 0x5a5e63, 0x1d2f55, 0x7a1515, 0xb8b2a2, 0x2c3a2e, 0x3d5d8a, 0xd4cfc4, 0x8f2a1a, 0x23262b, 0x6c1f3a, 0xc9a35a];
const SPORT_PAINTS = [0xc8102e, 0xf2c200, 0x0a0a0a, 0x1050c0, 0xf2f2f0, 0xe05a00];
let mats: {
  paints: THREE.MeshPhysicalMaterial[];
  sport: THREE.MeshPhysicalMaterial[];
  taxi: THREE.MeshPhysicalMaterial;
  policeBody: THREE.MeshPhysicalMaterial;
  glass: THREE.MeshPhysicalMaterial;
  glassBroken: THREE.MeshStandardMaterial;
  chrome: THREE.MeshStandardMaterial;
  plastic: THREE.MeshStandardMaterial;
  interior: THREE.MeshStandardMaterial;
  rubber: THREE.MeshStandardMaterial;
  head: THREE.MeshStandardMaterial;
  tail: THREE.MeshStandardMaterial;
  tailBrake: THREE.MeshStandardMaterial;
  sirenOff: THREE.MeshStandardMaterial;
  sirenA: THREE.MeshStandardMaterial;
  sirenB: THREE.MeshStandardMaterial;
  taxiSign: THREE.MeshStandardMaterial;
  burnt: THREE.MeshStandardMaterial;
  plates: THREE.MeshStandardMaterial[];
  ambulanceBody: THREE.MeshPhysicalMaterial;
  fireBody: THREE.MeshPhysicalMaterial;
  busBody: THREE.MeshPhysicalMaterial;
};

function makeMats() {
  const paint = (c: number, metal = 0.55) =>
    new THREE.MeshPhysicalMaterial({ color: c, metalness: metal, roughness: 0.32, clearcoat: 1, clearcoatRoughness: 0.06 });
  const plateRng = new Rng(77);
  const L = 'ABCDEFGHJKLMNPQRSTVWXYZ';
  const plates: THREE.MeshStandardMaterial[] = [];
  for (let i = 0; i < 10; i++) {
    const t = `${plateRng.pick([...L])}${plateRng.pick([...L])}-${plateRng.int(100, 999)}-${plateRng.pick([...L])}${plateRng.pick([...L])}`;
    const tx = makePlate(t);
    tx.colorSpace = THREE.SRGBColorSpace;
    plates.push(new THREE.MeshStandardMaterial({ map: tx, roughness: 0.4, metalness: 0.1 }));
  }
  mats = {
    paints: PAINTS.map((c, i) => paint(c, i === 0 || i === 1 || i === 9 ? 0.15 : 0.6)),
    sport: SPORT_PAINTS.map((c) => paint(c, 0.35)),
    taxi: paint(0x16181c, 0.5),
    policeBody: paint(0xeef0f2, 0.15),
    glass: new THREE.MeshPhysicalMaterial({ color: 0x0b0f14, metalness: 0.2, roughness: 0.04, clearcoat: 1, clearcoatRoughness: 0.02, envMapIntensity: 1.6 }),
    glassBroken: new THREE.MeshStandardMaterial({ color: 0x1c2026, metalness: 0.1, roughness: 0.9 }),
    chrome: new THREE.MeshStandardMaterial({ color: 0xd8d8d8, metalness: 1, roughness: 0.14 }),
    plastic: new THREE.MeshStandardMaterial({ color: 0x141518, metalness: 0, roughness: 0.65 }),
    interior: new THREE.MeshStandardMaterial({ color: 0x1b1a19, metalness: 0, roughness: 0.9 }),
    rubber: new THREE.MeshStandardMaterial({ color: 0x0e0e0e, metalness: 0, roughness: 0.92 }),
    head: new THREE.MeshStandardMaterial({ color: 0xe8ecf0, metalness: 0.3, roughness: 0.08, emissive: 0xfff2dc, emissiveIntensity: 0.1 }),
    tail: new THREE.MeshStandardMaterial({ color: 0x7a0606, metalness: 0.2, roughness: 0.15, emissive: 0xff1208, emissiveIntensity: 0.15 }),
    tailBrake: new THREE.MeshStandardMaterial({ color: 0x7a0606, metalness: 0.2, roughness: 0.15, emissive: 0xff1208, emissiveIntensity: 5 }),
    sirenOff: new THREE.MeshStandardMaterial({ color: 0x0a1a6a, metalness: 0.2, roughness: 0.2, transparent: true, opacity: 0.9 }),
    sirenA: new THREE.MeshStandardMaterial({ color: 0x0a1a6a, emissive: 0x1840ff, emissiveIntensity: 0 }),
    sirenB: new THREE.MeshStandardMaterial({ color: 0x0a1a6a, emissive: 0x1840ff, emissiveIntensity: 0 }),
    taxiSign: new THREE.MeshStandardMaterial({ color: 0xf0f0f0, emissive: 0x30ff60, emissiveIntensity: 0.4, roughness: 0.3 }),
    burnt: new THREE.MeshStandardMaterial({ color: 0x0d0c0b, metalness: 0.3, roughness: 0.95 }),
    plates,
    ambulanceBody: paint(0xf4f4f2, 0.1),
    fireBody: paint(0xb01010, 0.3),
    busBody: paint(0xe9ece8, 0.12),
  };
}

// ------------------------------------------------------------------------------------------------
// Templates
const templates = new Map<CarKind, THREE.Object3D>();
/** Layer drawn only by the sun's shadow camera. */
const SHADOW_LAYER = 1;
/** Whole car merged into one mesh (vertex colors = part colors): far LOD and shadow proxy. */
const lodGeos = new Map<CarKind, THREE.BufferGeometry>();
const lodMats = new Map<THREE.Material, THREE.MeshStandardMaterial>();

export async function loadCars() {
  if (!mats) makeMats();
  const loader = new GLTFLoader();
  await Promise.all(
    CAR_KINDS.map(async (k) => {
      const scene = PROCEDURAL_KINDS.includes(k) ? buildCarModel(k, SPECS[k]) : (await loader.loadAsync(`/models/car_${k}.glb`)).scene;
      templates.set(k, scene);
      lodGeos.set(k, buildLod(k, scene));
    }),
  );
}

function buildLod(kind: CarKind, tpl: THREE.Object3D) {
  tpl.updateMatrixWorld(true);
  const inv = tpl.matrixWorld.clone().invert();
  const rel = new THREE.Matrix4();
  const col = new THREE.Color();
  const parts: THREE.BufferGeometry[] = [];
  tpl.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || m.userData.noLod) return;
    const src = m.material as THREE.MeshStandardMaterial;
    if (src.name === 'Interior' || src.name === 'Chrome') return;
    const g0 = m.geometry;
    const pos = g0.getAttribute('position');
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos.count * 3), 3).copy(pos as THREE.BufferAttribute));
    const nrm = g0.getAttribute('normal');
    g.setAttribute('normal', nrm ? new THREE.BufferAttribute(new Float32Array(nrm.count * 3), 3).copy(nrm as THREE.BufferAttribute) : new THREE.BufferAttribute(new Float32Array(pos.count * 3), 3));
    if (g0.index) g.setIndex(Array.from(g0.index.array as ArrayLike<number>));
    else g.setIndex(Array.from({ length: pos.count }, (_, i) => i));
    g.applyMatrix4(rel.multiplyMatrices(inv, m.matrixWorld));
    // paint stays white: the per-car LOD material tints it
    const target = src.name === 'Paint' ? null : ((matFor(src.name, kind, src) ?? src) as THREE.MeshStandardMaterial);
    if (target?.color) col.copy(target.color);
    else col.setRGB(1, 1, 1);
    const c = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) c.set([col.r, col.g, col.b], i * 3);
    g.setAttribute('color', new THREE.BufferAttribute(c, 3));
    parts.push(g);
  });
  const merged = mergeGeometries(parts);
  if (!merged) throw new Error('car LOD merge failed: ' + kind);
  for (const p of parts) p.dispose();
  return merged;
}

function lodMat(paint: THREE.Material) {
  let m = lodMats.get(paint);
  if (!m) {
    const p = paint as THREE.MeshStandardMaterial;
    m = new THREE.MeshStandardMaterial({ color: p.color, vertexColors: true, metalness: 0.35, roughness: 0.45 });
    lodMats.set(paint, m);
  }
  return m;
}

/** Every material a car can show (paints, parts, far LOD, wreck, GLB liveries). Game.warmup draws
 *  them once behind the title: the first car of a new kind otherwise stalled the frame while its
 *  shaders compiled (seconds on ANGLE/D3D11). */
export function carWarmupMaterials(): THREE.Material[] {
  const set = new Set<THREE.Material>();
  for (const v of Object.values(mats)) for (const m of Array.isArray(v) ? v : [v]) set.add(m);
  set.add(lodMat(mats.paints[0]));
  for (const [kind, tpl] of templates)
    tpl.traverse((o) => {
      const m = (o as THREE.Mesh).material;
      if (m) for (const x of Array.isArray(m) ? m : [m]) if (!matFor(x.name, kind, x)) set.add(x);
    });
  return [...set];
}

function matFor(name: string, kind: CarKind, paint: THREE.Material): THREE.Material | null {
  switch (name) {
    case 'Paint':
      return paint;
    case 'Glass':
      return mats.glass;
    case 'Chrome':
      return mats.chrome;
    case 'Plastic':
      return mats.plastic;
    case 'Interior':
      return mats.interior;
    case 'Rubber':
      return mats.rubber;
    case 'Headlight':
      return mats.head;
    case 'Taillight':
      return mats.tail;
    case 'SirenBlue':
      return kind === 'taxi' ? mats.taxiSign : mats.sirenOff;
    case 'TaxiSign':
      return mats.taxiSign;
    default:
      return null; // keep the GLB material (liveries)
  }
}

// ------------------------------------------------------------------------------------------------
export type Driver = 'none' | 'ai' | 'player' | 'cop' | 'parked' | 'remote';

let NEXT_ID = 1;

export class Vehicle {
  id = NEXT_ID++;
  spec: CarSpec;
  root = new THREE.Group();
  body = new THREE.Group();
  wheels: THREE.Object3D[] = [];
  private wheelBase: THREE.Vector3[] = [];
  private meshes: THREE.Mesh[] = [];
  private detail: THREE.Object3D[] = [];
  private tailMeshes: THREE.Mesh[] = [];
  private glassMeshes: THREE.Mesh[] = [];
  private sirenL: THREE.Mesh[] = [];
  private sirenR: THREE.Mesh[] = [];
  /** moto: rider model (visible while someone rides it) */
  private rider: THREE.Object3D | null = null;
  /** two-wheeler: leans into turns instead of rolling out */
  readonly moto: boolean;
  /** collision circle centres along the car (local z), radius spec.halfW */
  readonly circ: number[] = [];
  paint: THREE.Material;
  /** paint slot (for multiplayer replicas), -1 = fixed livery */
  paintIdx = -1;
  /** multiplayer: id of the remote player driving this replica */
  owner = 0;
  /** world sync: id of the client that simulates this car (0 = this client) */
  proxyOf = 0;
  /** world sync: network key (0 = never shared) */
  nk = 0;
  /** world sync: what drives it on the owner (0 ai, 1 parked, 2 cop, 3 none) */
  ptype = 0;
  // physics state
  x = 0;
  y = 0;
  z = 0;
  h = 0;
  vx = 0;
  vz = 0;
  vy = 0;
  w = 0;
  steer = 0;
  /** player keyboard steering, ramped instead of snapping to full lock */
  steerIn = 0;
  airborne = false;
  // inputs
  inSteer = 0;
  inThrottle = 0;
  inBrake = 0;
  handbrake = false;
  horn = false;
  private hornWas = false;
  // state
  health = 1000;
  onFire = false;
  fireT = 0;
  exploded = false;
  deadT = 0;
  sinking = 0;
  siren = false;
  lightsOn = false;
  braking = false;
  driver: Driver = 'none';
  /** who damaged it last: used for wanted level */
  lastHitByPlayer = false;
  glassBroken = false;
  // visuals
  pitch = 0;
  roll = 0;
  flip = 0;
  flipV = 0;
  wheelSpin = 0;
  private prevVF = 0;
  private bounce = 0;
  private bounceV = 0;
  private shadowOn = false;
  private detailOn = true;
  /** top-level parts of the full model (hidden when the far LOD shows) */
  private parts: THREE.Object3D[] = [];
  private lod: THREE.Mesh | null = null;
  private lodOn = false;
  /** whole car in one mesh, seen only by the shadow camera */
  private shadowProxy: THREE.Mesh;
  smokeT = 0;
  fireSound: LoopSound | null = null;
  /** AI / owner scratch data */
  ai: any = null;
  mass: number;
  inertia: number;

  constructor(public kind: CarKind, paintIdx = -1) {
    this.spec = SPECS[kind];
    const tpl = templates.get(kind);
    if (!tpl) throw new Error('car model not loaded: ' + kind);
    this.mass = this.spec.mass;
    const L = this.spec.zF - this.spec.zB;
    this.inertia = (this.mass * (L * L + 4 * this.spec.halfW * this.spec.halfW)) / 12;
    this.moto = kind === 'moto';
    {
      // circles every ~1.6 halfW so long vehicles (bus) have no gaps; 3 for ordinary cars
      const mid = (this.spec.zF + this.spec.zB) / 2;
      const off = L / 2 - this.spec.halfW;
      const n = Math.max(3, Math.ceil((2 * off) / (1.6 * this.spec.halfW)) + 1);
      for (let i = 0; i < n; i++) this.circ.push(mid - off + (2 * off * i) / (n - 1));
    }
    const pick = (n: number) => (paintIdx >= 0 ? paintIdx % n : Math.floor(Math.random() * n));
    const fixed =
      kind === 'police'
        ? mats.policeBody
        : kind === 'taxi'
          ? mats.taxi
          : kind === 'ambulance'
            ? mats.ambulanceBody
            : kind === 'firetruck'
              ? mats.fireBody
              : kind === 'bus'
                ? mats.busBody
                : null;
    const sporty = kind === 'sport' || kind === 'supercar' || kind === 'moto';
    if (!fixed) this.paintIdx = pick(sporty ? mats.sport.length : mats.paints.length);
    this.paint = fixed ?? (sporty ? mats.sport[this.paintIdx] : mats.paints[this.paintIdx]);
    const plateMat = mats.plates[Math.floor(Math.random() * mats.plates.length)];
    const clone = tpl.clone(true);
    this.root.add(this.body);
    for (const child of [...clone.children]) {
      const isWheel = child.name.startsWith('Wheel_');
      if (isWheel) {
        // moto: lean applied last (outermost), around the forward axis
        child.rotation.order = this.moto ? 'ZYX' : 'YXZ';
        this.wheels.push(child);
        this.wheelBase.push(child.position.clone());
        this.root.add(child);
      } else this.body.add(child);
      if (child.name.startsWith('Plate_')) {
        const pm = new THREE.Mesh(PLATE_GEO, plateMat);
        if (child.name === 'Plate_R') pm.rotation.y = Math.PI;
        pm.position.z = child.name === 'Plate_R' ? -0.012 : 0.012;
        child.add(pm);
        this.detail.push(pm);
      }
      const siren = child.name.startsWith('Siren_') ? (child.name === 'Siren_L' ? this.sirenL : this.sirenR) : null;
      child.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh) return;
        const old = m.material as THREE.Material;
        const nm = matFor(old.name, kind, this.paint);
        if (nm) m.material = nm;
        if (old.name === 'Taillight') this.tailMeshes.push(m);
        if (old.name === 'Glass') this.glassMeshes.push(m);
        if (old.name === 'Interior' || old.name === 'Chrome') this.detail.push(m);
        if (siren && this.spec.siren) siren.push(m);
        m.castShadow = false;
        m.receiveShadow = false;
        this.meshes.push(m);
      });
    }
    // one draw call instead of ~15 for the shadow, and for far cars (police keep sirens: no LOD)
    this.parts = [...this.body.children, ...this.wheels];
    const lg = lodGeos.get(kind)!;
    this.shadowProxy = new THREE.Mesh(lg, mats.plastic);
    this.shadowProxy.castShadow = true;
    this.shadowProxy.layers.set(SHADOW_LAYER);
    this.shadowProxy.visible = false;
    this.body.add(this.shadowProxy);
    this.rider = this.body.getObjectByName('Rider') ?? null;
    if (this.moto) this.roll = -0.12; // on its side stand
    if (!this.spec.siren) {
      this.lod = new THREE.Mesh(lg, lodMat(this.paint));
      this.lod.visible = false;
      this.body.add(this.lod);
    }
    // wheel order: FL FR RL RR by name
    const order = ['Wheel_FL', 'Wheel_FR', 'Wheel_RL', 'Wheel_RR'];
    const idx = order.map((n) => this.wheels.findIndex((w) => w.name === n));
    if (idx.every((i) => i >= 0)) {
      this.wheels = idx.map((i) => this.wheels[i]);
      this.wheelBase = idx.map((i) => this.wheelBase[i]);
    }
    this.root.userData.vehicle = this;
  }

  get fx() {
    return Math.sin(this.h);
  }
  get fz() {
    return Math.cos(this.h);
  }
  /** forward speed (m/s, signed) */
  get speed() {
    return this.vx * Math.sin(this.h) + this.vz * Math.cos(this.h);
  }
  get dead() {
    return this.exploded || this.sinking > 0;
  }
  place(x: number, z: number, h: number) {
    this.x = x;
    this.z = z;
    this.h = h;
    this.y = groundY(x, z) > 0.1 ? 0.15 : 0;
    this.vx = this.vz = this.vy = this.w = 0;
    this.sync(0);
  }
  /** Seat world position for entering (driver side = left). */
  doorPos(out: { x: number; z: number }, side = 1) {
    const rx = -Math.cos(this.h),
      rz = Math.sin(this.h);
    const off = -(this.spec.halfW + 0.55) * side; // left of the car (−right)
    const fz = 0.25;
    out.x = this.x + rx * off + Math.sin(this.h) * fz;
    out.z = this.z + rz * off + Math.cos(this.h) * fz;
    return out;
  }
  /** Local coordinates of a world point: lx = to the right, lz = forward. */
  toLocal(px: number, pz: number, out: { x: number; z: number }) {
    const dx = px - this.x,
      dz = pz - this.z;
    const s = Math.sin(this.h),
      c = Math.cos(this.h);
    out.x = dx * -c + dz * s;
    out.z = dx * s + dz * c;
    return out;
  }
  contains(px: number, py: number, pz: number, margin = 0) {
    if (py > this.y + this.spec.height + 0.3 || py < this.y - 1) return false;
    const l = this.toLocal(px, pz, TMP2);
    return Math.abs(l.x) < this.spec.halfW + margin && l.z < this.spec.zF + margin && l.z > this.spec.zB - margin;
  }
  /** Ray vs oriented box. Returns distance or -1. */
  raycast(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, maxT: number) {
    const s = Math.sin(this.h),
      c = Math.cos(this.h);
    const rox = ox - this.x,
      roz = oz - this.z;
    const lox = rox * -c + roz * s,
      loz = rox * s + roz * c,
      loy = oy - this.y;
    const ldx = dx * -c + dz * s,
      ldz = dx * s + dz * c;
    let t0 = 0,
      t1 = maxT;
    const slab = (o: number, d: number, lo: number, hi: number) => {
      if (Math.abs(d) < 1e-8) return o >= lo && o <= hi;
      let a = (lo - o) / d,
        b = (hi - o) / d;
      if (a > b) [a, b] = [b, a];
      if (a > t0) t0 = a;
      if (b < t1) t1 = b;
      return t0 <= t1;
    };
    const top = this.flip > 1.5 ? this.spec.height : this.spec.height * 0.96;
    if (!slab(lox, ldx, -this.spec.halfW, this.spec.halfW)) return -1;
    if (!slab(loy, dy, 0.18, top)) return -1;
    if (!slab(loz, ldz, this.spec.zB, this.spec.zF)) return -1;
    return t0;
  }

  damage(amount: number, byPlayer: boolean) {
    // another player's car: its owner applies damage (sent over the network)
    if (this.exploded || this.driver === 'remote') return;
    if (byPlayer) this.lastHitByPlayer = true;
    this.health -= amount;
    if (this.health <= 0 && !this.onFire) {
      this.onFire = true;
      this.fireT = rand(4, 7);
    }
  }
  breakGlass() {
    if (this.glassBroken) return;
    this.glassBroken = true;
    for (const m of this.glassMeshes) m.material = mats.glassBroken;
  }

  /** Switch to burnt wreck. Called by Vehicles.explode */
  burn() {
    this.exploded = true;
    this.onFire = false;
    this.health = 0;
    this.siren = false;
    this.inThrottle = 0;
    this.inSteer = 0;
    this.handbrake = true;
    for (const m of this.meshes) {
      const mn = (m.material as THREE.Material).name;
      void mn;
      if (this.glassMeshes.includes(m)) m.visible = false;
      else if (m.material !== mats.rubber) m.material = mats.burnt;
    }
    for (const d of this.detail) d.visible = false;
    if (this.lod) this.lod.material = mats.burnt;
  }

  /** Physics integration. */
  step(dt: number) {
    const sp = this.spec;
    const s = Math.sin(this.h),
      c = Math.cos(this.h);
    const fx = s,
      fz = c,
      rx = -c,
      rz = s;
    let vF = this.vx * fx + this.vz * fz;
    let vR = this.vx * rx + this.vz * rz;
    const dmgK = this.health < 300 ? 0.75 : 1;
    const dead = this.exploded || this.sinking > 0;
    this.braking = false;
    if (!this.airborne) {
      // steering: less lock at speed
      const spd = Math.abs(vF);
      let sMax = sp.steerMax * lerp(1, 0.22, clamp(spd / 38, 0, 1));
      let sIn = this.inSteer;
      if (this.driver === 'player') {
        // keyboard: ramp the wheel in, snap back faster, counter-steer fastest
        const t = this.inSteer;
        const rate = t === 0 ? 3.8 : t * this.steerIn < 0 ? 5 : lerp(2.4, 1.3, clamp(spd / 30, 0, 1));
        const d = t - this.steerIn;
        this.steerIn += clamp(d, -rate * dt, rate * dt);
        sIn = this.steerIn;
        // cap lateral grip (~1.5 g) so the yaw rate stays sane at speed; handbrake keeps full lock to drift
        if (!this.handbrake) sMax = Math.min(sp.steerMax * 0.85, Math.atan((10.5 * sp.wb) / Math.max(spd * spd, 1)));
      }
      this.steer = damp(this.steer, dead ? 0 : sIn * sMax, 9, dt);
      const thr = dead ? 0 : this.inThrottle;
      if (thr > 0) {
        if (vF < -0.6) {
          vF = Math.min(0, vF + sp.brake * thr * dt);
          this.braking = true;
        } else {
          const k = clamp(vF / (sp.maxSpeed * dmgK), 0, 1);
          vF += sp.accel * thr * dmgK * (1 - k * k) * dt;
        }
      } else if (thr < 0) {
        if (vF > 0.6) {
          vF = Math.max(0, vF + sp.brake * thr * dt);
          this.braking = true;
        } else {
          const k = clamp(-vF / 13, 0, 1);
          vF += sp.accel * 0.7 * thr * (1 - k * k) * dt;
        }
      } else {
        // engine braking + rolling resistance
        const d = (0.9 + Math.abs(vF) * 0.015) * dt;
        vF = Math.abs(vF) < d ? 0 : vF - Math.sign(vF) * d;
      }
      if (this.inBrake > 0 || dead) {
        const d = sp.brake * (dead ? 0.5 : this.inBrake) * dt;
        vF = Math.abs(vF) < d ? 0 : vF - Math.sign(vF) * d;
        if (this.inBrake > 0.1 && Math.abs(vF) > 0.3) this.braking = true;
      }
      // aero drag
      vF -= vF * Math.abs(vF) * 0.0009 * dt;
      if (this.handbrake) {
        const d = 7 * dt;
        vF = Math.abs(vF) < d ? 0 : vF - Math.sign(vF) * d;
      }
      // lateral grip: tires stop sideways sliding (drift when handbrake or very fast)
      const slide = Math.abs(vR);
      let grip = this.handbrake ? 1.3 : sp.grip * (slide > 7 ? 0.55 : 1);
      if (dead) grip = 4;
      vR *= Math.exp(-grip * dt);
      // yaw
      const wT = (-vF / sp.wb) * Math.tan(this.steer) * (this.handbrake ? 1.55 : 1);
      const lam = this.handbrake ? 3 : slide > 4 ? 2.5 : this.driver === 'player' ? 6 : 9;
      this.w = damp(this.w, wT, lam, dt);
      this.vx = fx * vF + rx * vR;
      this.vz = fz * vF + rz * vR;
    } else {
      // in the air: keep momentum, slow spin
      this.w *= Math.exp(-0.3 * dt);
    }
    const accF = (vF - this.prevVF) / Math.max(dt, 1e-4);
    this.prevVF = vF;
    this.h += this.w * dt;
    this.x += this.vx * dt;
    this.z += this.vz * dt;

    // vertical
    const g = this.groundUnder();
    if (this.sinking > 0) {
      this.sinking += dt;
      this.vy = damp(this.vy, -0.6, 2, dt);
      this.y = Math.max(RIVER.bed + 0.2, this.y + this.vy * dt);
      this.vx *= Math.exp(-1.5 * dt);
      this.vz *= Math.exp(-1.5 * dt);
      this.w *= Math.exp(-1.5 * dt);
    } else if (this.airborne || this.y > g + 0.35) {
      this.airborne = true;
      this.vy -= 9.81 * dt;
      this.y += this.vy * dt;
      this.flip += this.flipV * dt;
      if (this.y <= g) {
        this.y = g;
        const impact = -this.vy;
        this.airborne = false;
        if (inWater(this.x, this.z) && g < -1) {
          this.sinking = 0.01;
          this.vy = -1;
          if (this.onSplash) this.onSplash(this);
        } else {
          this.bounceV -= impact * 0.06;
          if (impact > 7) this.damage((impact - 7) * 40, false);
          if (impact > 3 && this.onLand) this.onLand(this, impact);
          // settle flip to upright or upside down
          const f = ((this.flip % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
          this.flip = f > Math.PI / 2 && f < (Math.PI * 3) / 2 ? Math.PI : 0;
          this.flipV = 0;
          if (impact > 4) this.vy = impact * 0.25;
          if (this.vy > 1) this.airborne = true;
          else this.vy = 0;
        }
      }
    } else {
      // follow the ground (curbs)
      this.vy = 0;
      this.y = damp(this.y, g, g > this.y ? 18 : 10, dt);
    }

    // visual body motion
    const latAcc = vF * this.w;
    this.pitch = damp(this.pitch, clamp(-accF * 0.006, -0.06, 0.06), 6, dt);
    if (this.moto) {
      // lean into the turn; lies down when wrecked, side stand when parked
      const idle = this.driver === 'none' || this.driver === 'parked';
      const tgt = this.dead ? 1.35 : idle && Math.abs(vF) < 0.5 ? -0.12 : clamp(-Math.atan(latAcc / 9.81) * 0.9, -0.75, 0.75);
      this.roll = damp(this.roll, tgt, 7, dt);
    } else this.roll = damp(this.roll, clamp(latAcc * 0.0055, -0.07, 0.07), 6, dt);
    this.bounceV += (-this.bounce * 140 - this.bounceV * 9) * dt;
    this.bounce += this.bounceV * dt;
    this.wheelSpin += (vF / sp.wheelR) * dt;
    // horn edge
    this.hornPressed = this.horn && !this.hornWas;
    this.hornWas = this.horn;
  }
  hornPressed = false;
  /** Replica of another player's car: the pose comes from the network, only visuals run here. */
  remoteStep(dt: number) {
    this.wheelSpin += (this.speed / this.spec.wheelR) * dt;
    if (this.moto) {
      const sp = this.speed;
      const tgt = this.dead ? 1.35 : this.ptype === 1 || this.ptype === 3 ? -0.12 : clamp(Math.atan((sp * sp * Math.tan(this.steer)) / this.spec.wb / 9.81) * 0.9, -0.75, 0.75);
      this.roll = damp(this.roll, tgt, 7, dt);
    }
    this.hornPressed = this.horn && !this.hornWas;
    this.hornWas = this.horn;
  }
  onSplash: ((v: Vehicle) => void) | null = null;
  onLand: ((v: Vehicle, impact: number) => void) | null = null;

  private groundUnder() {
    // average of 4 corners, capped so curbs don't lift the car much
    const s = Math.sin(this.h),
      c = Math.cos(this.h);
    let sum = 0,
      mn = 1e9;
    for (const [lx, lz] of CORNERS) {
      const wx = this.x + -c * lx * this.spec.halfW * 0.8 + s * (lz > 0 ? this.spec.zF * 0.7 : this.spec.zB * 0.7);
      const wz = this.z + s * lx * this.spec.halfW * 0.8 + c * (lz > 0 ? this.spec.zF * 0.7 : this.spec.zB * 0.7);
      const gy = groundY(wx, wz);
      sum += gy;
      mn = Math.min(mn, gy);
    }
    const avg = sum / 4;
    // over water edge: if centre is above water use the centre
    const gc = groundY(this.x, this.z);
    if (gc < -1) return gc;
    return Math.max(mn, Math.min(avg, 0.15));
  }

  /** Write transforms to the scene graph. */
  sync(camDist: number) {
    const r = this.root;
    const flipOff = (1 - Math.cos(this.flip)) * 0.5 * this.spec.height;
    r.position.set(this.x, this.y + flipOff, this.z);
    r.rotation.set(0, this.h, 0);
    this.body.rotation.set(this.pitch, 0, this.roll + this.flip, 'YXZ');
    this.body.position.y = this.bounce;
    for (let i = 0; i < this.wheels.length; i++) {
      const wh = this.wheels[i];
      const b = this.wheelBase[i];
      wh.rotation.x = this.wheelSpin;
      wh.rotation.y = i < 2 ? -this.steer : 0;
      const tilt = this.moto ? this.flip + this.roll : this.flip;
      if (Math.abs(tilt) > 0.01) {
        // wheels follow the body when flipped (and when a moto leans)
        const cf = Math.cos(tilt),
          sf = Math.sin(tilt);
        wh.position.set(b.x * cf - (b.y - 0.0) * sf, b.x * sf + b.y * cf, b.z);
        wh.rotation.z = tilt;
      } else {
        wh.position.copy(b);
        wh.rotation.z = 0;
      }
    }
    // LOD
    const wantShadow = camDist < 75;
    if (wantShadow !== this.shadowOn) {
      this.shadowOn = wantShadow;
      this.shadowProxy.visible = wantShadow;
    }
    const wantDetail = camDist < 70 && !this.exploded;
    if (wantDetail !== this.detailOn) {
      this.detailOn = wantDetail;
      for (const d of this.detail) d.visible = wantDetail;
    }
    const wantLod = this.lod !== null && camDist > 90;
    if (wantLod !== this.lodOn) {
      this.lodOn = wantLod;
      this.lod!.visible = wantLod;
      for (const p of this.parts) p.visible = !wantLod;
      if (!wantLod) {
        for (const d of this.detail) d.visible = this.detailOn;
        if (this.exploded) for (const m of this.glassMeshes) m.visible = false;
      }
    }
    r.visible = camDist < 420;
    // brake lights
    const tm = this.braking && !this.exploded ? mats.tailBrake : mats.tail;
    if (this.tailMeshes.length && this.tailMeshes[0].material !== tm) for (const m of this.tailMeshes) m.material = tm;
    if (this.rider) {
      const ridden = this.driver === 'remote' ? this.ptype !== 1 && this.ptype !== 3 : this.driver !== 'none' && this.driver !== 'parked';
      this.rider.visible = ridden && !this.exploded && !this.lodOn;
    }
    if (this.spec.siren && !this.exploded) {
      const a = this.siren ? mats.sirenA : mats.sirenOff,
        b = this.siren ? mats.sirenB : mats.sirenOff;
      for (const m of this.sirenL) m.material = a;
      for (const m of this.sirenR) m.material = b;
    }
  }
  /** Circle offsets along the car for collisions. */
  circles(): [number, number] {
    const L = this.spec.zF - this.spec.zB;
    const mid = (this.spec.zF + this.spec.zB) / 2;
    const off = L / 2 - this.spec.halfW;
    return [mid, off];
  }
}
const TMP2 = { x: 0, z: 0 };
const CORNERS: [number, number][] = [
  [-1, 1],
  [1, 1],
  [-1, -1],
  [1, -1],
];
const PLATE_GEO = new THREE.PlaneGeometry(0.52, 0.112);

// ------------------------------------------------------------------------------------------------
export interface CrashEvent {
  a: Vehicle;
  b: Vehicle | null;
  impact: number;
  x: number;
  y: number;
  z: number;
  nx: number;
  nz: number;
  mat: number;
}

export class Vehicles {
  group = new THREE.Group();
  list: Vehicle[] = [];
  private pools: THREE.InstancedMesh;
  private poolM = new THREE.Matrix4();
  private headSpot: THREE.SpotLight;
  private headTarget = new THREE.Object3D();
  player: Vehicle | null = null;
  onCrash: ((e: CrashEvent) => void) | null = null;
  onExplode: ((v: Vehicle) => void) | null = null;
  private crash: CrashEvent = { a: null as any, b: null, impact: 0, x: 0, y: 0, z: 0, nx: 0, nz: 0, mat: 0 };
  private p = { x: 0, z: 0 };
  private time = 0;
  night = 0;

  constructor(
    private fx: FX,
    private audio: AudioSystem | null,
  ) {
    const poolMat = new THREE.MeshBasicMaterial({ map: makeLightPool(), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, opacity: 1 });
    const pg = new THREE.PlaneGeometry(1, 1);
    pg.rotateX(-Math.PI / 2);
    this.pools = new THREE.InstancedMesh(pg, poolMat, 64);
    this.pools.frustumCulled = false;
    this.pools.count = 0;
    this.pools.renderOrder = 1;
    this.group.add(this.pools);
    this.headSpot = new THREE.SpotLight(0xfff0d8, 0, 70, 0.55, 0.45, 1.4);
    this.headSpot.castShadow = false;
    this.headSpot.target = this.headTarget;
    this.group.add(this.headSpot, this.headTarget);
  }

  spawn(kind: CarKind, x: number, z: number, h: number, paint = -1) {
    const v = new Vehicle(kind, paint);
    v.place(x, z, h);
    v.onSplash = (vv) => {
      this.fx.water(vv.x, RIVER.water, vv.z, 30);
      this.audio?.splash({ x: vv.x, y: RIVER.water, z: vv.z });
    };
    v.onLand = (vv, imp) => {
      this.audio?.carCrash({ x: vv.x, y: vv.y, z: vv.z }, clamp(imp / 15, 0.2, 1));
      this.fx.sparks(vv.x, vv.y + 0.2, vv.z, 0, 1, 0, 10);
    };
    this.list.push(v);
    this.group.add(v.root);
    return v;
  }
  remove(v: Vehicle) {
    const i = this.list.indexOf(v);
    if (i >= 0) this.list.splice(i, 1);
    this.group.remove(v.root);
    v.fireSound?.dispose();
    v.fireSound = null;
  }

  explode(v: Vehicle) {
    if (v.exploded) return;
    v.burn();
    v.vy = rand(7, 10);
    v.airborne = true;
    v.y += 0.1;
    v.w += rand(-2.5, 2.5);
    v.flipV = Math.random() < 0.45 ? rand(-5, 5) : rand(-1, 1);
    this.fx.explosion(v.x, v.y + 0.6, v.z, 1.1);
    this.audio?.explosion({ x: v.x, y: v.y + 1, z: v.z }, 1);
    v.fireSound?.dispose();
    v.fireSound = this.audio ? this.audio.fire({ x: v.x, y: v.y + 1, z: v.z }) : null;
    v.deadT = 0;
    this.onExplode?.(v);
  }

  /** Physics + collisions. */
  update(dt: number, camX: number, camZ: number, night: number) {
    this.time += dt;
    this.night = night;
    const steps = dt > 1 / 50 ? 2 : 1;
    const h = dt / steps;
    for (let k = 0; k < steps; k++) {
      for (const v of this.list) {
        if (v.driver === 'remote') {
          if (k === 0) v.remoteStep(dt);
          continue;
        }
        if (v.driver === 'parked' && !v.lastHitByPlayer && Math.abs(v.vx) + Math.abs(v.vz) + Math.abs(v.w) < 0.01 && !v.onFire) continue;
        v.step(h);
        this.collideStatic(v);
      }
      this.collideCars();
    }
    // per-car effects
    for (const v of this.list) {
      if (v.hornPressed) this.audio?.horn({ x: v.x, y: v.y + 1, z: v.z }, v.driver === 'ai');
      if (v.onFire) {
        v.fireT -= dt;
        if (Math.random() < dt * 40) this.fx.firePuff(v.x + Math.sin(v.h) * v.spec.zF * 0.7, v.y + 1.0, v.z + Math.cos(v.h) * v.spec.zF * 0.7, 0.9);
        if (Math.random() < dt * 14) this.fx.smokePuff(v.x + Math.sin(v.h) * v.spec.zF * 0.6, v.y + 1.4, v.z + Math.cos(v.h) * v.spec.zF * 0.6, 1, 1, 2.5);
        if (!v.fireSound && this.audio) v.fireSound = this.audio.fire({ x: v.x, y: v.y + 1, z: v.z });
        v.fireSound?.setPosition({ x: v.x, y: v.y + 1, z: v.z });
        if (v.fireT <= 0) this.explode(v);
      } else if (v.exploded) {
        v.deadT += dt;
        if (v.deadT < 25 && Math.random() < dt * (v.deadT < 8 ? 30 : 8)) {
          if (v.deadT < 8) this.fx.firePuff(v.x + rand(-1, 1), v.y + 0.9, v.z + rand(-1, 1), 1);
          this.fx.smokePuff(v.x, v.y + 1.2, v.z, 1, 1.4, 3);
        }
        if (v.deadT > 8 && v.fireSound) {
          v.fireSound.dispose();
          v.fireSound = null;
        }
        v.fireSound?.setPosition({ x: v.x, y: v.y + 1, z: v.z });
      } else if (v.health < 380) {
        v.smokeT -= dt;
        if (v.smokeT <= 0) {
          v.smokeT = v.health < 200 ? 0.06 : 0.15;
          this.fx.smokePuff(v.x + Math.sin(v.h) * v.spec.zF * 0.75, v.y + 1.0, v.z + Math.cos(v.h) * v.spec.zF * 0.75, v.health < 200 ? 0.85 : 0.3, 0.5, 1.6);
        }
      }
      const d = Math.hypot(v.x - camX, v.z - camZ);
      v.sync(d);
    }
    // shared light materials
    mats.head.emissiveIntensity = lerp(0.08, 4.5, night);
    mats.tail.emissiveIntensity = lerp(0.12, 1.6, night);
    mats.taxiSign.emissiveIntensity = lerp(0.3, 2.5, night);
    const ph = (this.time * 2.6) % 1;
    const flash = (a: number) => (a < 0.12 || (a > 0.22 && a < 0.34) ? 9 : 0);
    mats.sirenA.emissiveIntensity = flash(ph);
    mats.sirenB.emissiveIntensity = flash((ph + 0.5) % 1);
    // headlight pools on the road at night
    let n = 0;
    if (night > 0.15) {
      (this.pools.material as THREE.MeshBasicMaterial).opacity = night;
      for (const v of this.list) {
        if (n >= 64) break;
        if (v.exploded || v.driver === 'parked' || v.driver === 'none' || v.sinking) continue;
        const d = Math.hypot(v.x - camX, v.z - camZ);
        if (d > 160) continue;
        const L = 11;
        const cx = v.x + Math.sin(v.h) * (v.spec.zF + L * 0.45),
          cz = v.z + Math.cos(v.h) * (v.spec.zF + L * 0.45);
        this.poolM.makeRotationY(v.h);
        this.poolM.scale(TMPV.set(5.2, 1, L));
        this.poolM.setPosition(cx, groundY(cx, cz) + 0.04, cz);
        this.pools.setMatrixAt(n++, this.poolM);
      }
    }
    this.pools.count = n;
    this.pools.instanceMatrix.needsUpdate = true;
    // player headlights
    const pv = this.player;
    if (pv && !pv.exploded && night > 0.2) {
      const s = Math.sin(pv.h),
        c = Math.cos(pv.h);
      this.headSpot.intensity = 260 * night;
      this.headSpot.position.set(pv.x + s * (pv.spec.zF - 0.3), pv.y + 0.75, pv.z + c * (pv.spec.zF - 0.3));
      this.headTarget.position.set(pv.x + s * 25, pv.y - 1.5, pv.z + c * 25);
    } else this.headSpot.intensity = 0;
  }

  private collideStatic(v: Vehicle) {
    const r = v.spec.halfW;
    const s = Math.sin(v.h),
      c = Math.cos(v.h);
    for (const o of v.circ) {
      const ox = s * o,
        oz = c * o;
      this.p.x = v.x + ox;
      this.p.z = v.z + oz;
      const res: PushResult = pushCircle(this.p, r, v.y + 0.25, 1.1);
      if (!res.hit) continue;
      v.x += this.p.x - (v.x + ox);
      v.z += this.p.z - (v.z + oz);
      const nx = res.nx,
        nz = res.nz;
      // contact point velocity
      const vpx = v.vx + v.w * oz,
        vpz = v.vz - v.w * ox;
      const vn = vpx * nx + vpz * nz;
      if (vn >= 0) continue;
      const rn = oz * nx - ox * nz;
      const e = 0.18;
      const j = (-(1 + e) * vn) / (1 / v.mass + (rn * rn) / v.inertia);
      v.vx += (j * nx) / v.mass;
      v.vz += (j * nz) / v.mass;
      v.w += (j * rn) / v.inertia;
      // tangential scrape friction
      v.vx *= 0.985;
      v.vz *= 0.985;
      const impact = -vn;
      if (impact > 2.5) {
        v.damage(Math.max(0, impact - 4) ** 2 * 2.1, v.driver === 'player');
        if (impact > 9) v.breakGlass();
        const ev = this.crash;
        ev.a = v;
        ev.b = null;
        ev.impact = impact;
        ev.x = this.p.x - nx * r;
        ev.y = v.y + 0.6;
        ev.z = this.p.z - nz * r;
        ev.nx = nx;
        ev.nz = nz;
        ev.mat = res.mat;
        this.onCrash?.(ev);
      }
    }
  }

  private collideCars() {
    const L = this.list;
    for (let i = 0; i < L.length; i++) {
      const a = L[i];
      const ra = Math.max(a.spec.zF, -a.spec.zB) + 0.2;
      for (let j = i + 1; j < L.length; j++) {
        const b = L[j];
        const rb = Math.max(b.spec.zF, -b.spec.zB) + 0.2;
        const dx = b.x - a.x,
          dz = b.z - a.z;
        if (dx * dx + dz * dz > (ra + rb) * (ra + rb)) continue;
        if (Math.abs(a.y - b.y) > 2) continue;
        this.collidePair(a, b);
      }
    }
  }

  private collidePair(a: Vehicle, b: Vehicle) {
    const sa = Math.sin(a.h),
      ca = Math.cos(a.h),
      sb = Math.sin(b.h),
      cb = Math.cos(b.h);
    let best = 0,
      bax = 0,
      baz = 0,
      bbx = 0,
      bbz = 0,
      bnx = 0,
      bnz = 0;
    for (const ka of a.circ)
      for (const kb of b.circ) {
        const ax = a.x + sa * ka,
          az = a.z + ca * ka;
        const bx = b.x + sb * kb,
          bz = b.z + cb * kb;
        const dx = bx - ax,
          dz = bz - az;
        const d = Math.hypot(dx, dz);
        const pen = a.spec.halfW + b.spec.halfW - d;
        if (pen > best) {
          best = pen;
          bax = sa * ka;
          baz = ca * ka;
          bbx = sb * kb;
          bbz = cb * kb;
          bnx = d > 1e-4 ? dx / d : 1;
          bnz = d > 1e-4 ? dz / d : 0;
        }
      }
    if (best <= 0) return;
    const parkedA = a.driver === 'parked' || a.exploded,
      parkedB = b.driver === 'parked' || b.exploded;
    const mA = a.mass * (parkedA ? 1.6 : 1),
      mB = b.mass * (parkedB ? 1.6 : 1);
    const tot = mA + mB;
    a.x -= bnx * best * (mB / tot);
    a.z -= bnz * best * (mB / tot);
    b.x += bnx * best * (mA / tot);
    b.z += bnz * best * (mA / tot);
    // relative velocity at contact
    const vax = a.vx + a.w * baz,
      vaz = a.vz - a.w * bax;
    const vbx = b.vx + b.w * bbz,
      vbz = b.vz - b.w * bbx;
    const vrel = (vbx - vax) * bnx + (vbz - vaz) * bnz;
    if (vrel >= 0) return;
    const rna = baz * bnx - bax * bnz;
    const rnb = bbz * bnx - bbx * bnz;
    const e = 0.22;
    const jj = (-(1 + e) * vrel) / (1 / mA + 1 / mB + (rna * rna) / a.inertia + (rnb * rnb) / b.inertia);
    a.vx -= (jj * bnx) / mA;
    a.vz -= (jj * bnz) / mA;
    a.w -= (jj * rna) / a.inertia;
    b.vx += (jj * bnx) / mB;
    b.vz += (jj * bnz) / mB;
    b.w += (jj * rnb) / b.inertia;
    if (parkedA && !a.exploded) a.driver = a.driver; // stays parked but now moving (handbrake slows it)
    const impact = -vrel;
    if (impact > 2) {
      const byP = a.driver === 'player' || b.driver === 'player';
      const dmg = Math.max(0, impact - 3.5) ** 2 * 1.8;
      a.damage(dmg * (mB / tot) * 2, byP);
      b.damage(dmg * (mA / tot) * 2, byP);
      if (impact > 10) {
        a.breakGlass();
        b.breakGlass();
      }
      if (parkedA) a.lastHitByPlayer = a.lastHitByPlayer || byP;
      if (parkedB) b.lastHitByPlayer = b.lastHitByPlayer || byP;
      const ev = this.crash;
      ev.a = a;
      ev.b = b;
      ev.impact = impact;
      ev.x = a.x + bax + bnx * a.spec.halfW;
      ev.y = (a.y + b.y) / 2 + 0.6;
      ev.z = a.z + baz + bnz * a.spec.halfW;
      ev.nx = -bnx;
      ev.nz = -bnz;
      ev.mat = 1;
      this.onCrash?.(ev);
    }
  }

  /** Closest vehicle hit by a ray. */
  raycast(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, maxT: number, skip?: Vehicle | null) {
    let best: Vehicle | null = null,
      bt = maxT;
    for (const v of this.list) {
      if (v === skip) continue;
      const ex = v.x - ox,
        ez = v.z - oz;
      const along = ex * dx + ez * dz;
      if (along < -4 || along > bt + 4) continue;
      const perp2 = ex * ex + ez * ez - along * along;
      if (perp2 > 9 + (v.spec.zF - v.spec.zB) ** 2 / 4) continue;
      const t = v.raycast(ox, oy, oz, dx, dy, dz, bt);
      if (t >= 0 && t < bt) {
        bt = t;
        best = v;
      }
    }
    return best ? { v: best, t: bt } : null;
  }

  /** Damage + push everything around a blast point. Returns nothing; humans handled elsewhere. */
  blast(x: number, y: number, z: number, radius: number, power: number, byPlayer: boolean) {
    for (const v of this.list) {
      // another client simulates it: the explosion happens there too
      if (v.driver === 'remote') continue;
      const dx = v.x - x,
        dz = v.z - z;
      const d = Math.hypot(dx, dz, (v.y + 0.8 - y) * 0.5);
      if (d > radius * 2.2) continue;
      const k = clamp(1 - d / (radius * 2.2), 0, 1);
      const nx = dx / (d || 1),
        nz = dz / (d || 1);
      v.vx += nx * k * 14 * power;
      v.vz += nz * k * 14 * power;
      v.w += rand(-2, 2) * k;
      if (byPlayer) v.lastHitByPlayer = true;
      if (d < radius) {
        if (!v.exploded) {
          v.health = 0;
          // chain reactions with a small delay
          v.onFire = true;
          v.fireT = d < radius * 0.6 ? 0.01 : rand(0.25, 0.7);
        } else {
          v.vy = Math.max(v.vy, 5 * k * power);
          v.airborne = true;
          v.flipV += rand(-3, 3) * k;
        }
      } else v.damage(k * 400 * power, byPlayer);
    }
  }
}
const TMPV = new THREE.Vector3();
