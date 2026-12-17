// Procedural humans: every body part is one InstancedMesh shared by all characters (≈12 draw calls
// for the whole crowd). Poses are computed by forward kinematics each frame; corpses use a light
// rigid-body "ragdoll" (tumbling pelvis + sprawled limbs).
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { groundY } from '../world/layout';
import { pushCircle } from '../world/colliders';
import { Rng, clamp, damp, lerp } from '../util';

export const HIP_H = 0.97;
// none, pistol, smg, shotgun, rocket, bat, assault rifle, sniper, grenade, molotov
export type WeaponKind = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;
/** Number of weapon kinds with a hand-held mesh (kinds 1..GUN_KINDS). */
const GUN_KINDS = 9;
/** Two-handed long guns (support hand on the fore-grip when aiming). */
export const twoHanded = (k: number) => k === 2 || k === 3 || k === 4 || k === 6 || k === 7;

export interface Look {
  skin: THREE.Color;
  shirt: THREE.Color;
  pants: THREE.Color;
  shoes: THREE.Color;
  hair: THREE.Color;
  hairStyle: 0 | 1 | 2; // bald, short, long
  female: boolean;
  longSleeve: boolean;
  height: number;
  build: number; // 0.9..1.15 width
}

const SKINS = [0xf1c8a6, 0xe0ac87, 0xc68e66, 0x9c6844, 0x6e4529, 0x4a2c1a, 0xf6d5bc];
const HAIRS = [0x1a1410, 0x2e1f14, 0x4a3020, 0x7a5532, 0xb89060, 0x9a9a98, 0x111111, 0x5c1f10];
const TOPS = [0x1d2633, 0x2b2b2b, 0xe8e4dc, 0x7d1e22, 0x274f7a, 0x3f5a3a, 0x8a6d4a, 0xb8b0a0, 0x50305a, 0xc4a35a, 0x0f0f12, 0x9e9a92, 0x5c6f82, 0xd07a50];
const BOTTOMS = [0x1c2230, 0x2a2a2e, 0x3b4b63, 0x4a4036, 0x6b6458, 0x15171c, 0x2f3a52, 0x8c7d66];
const SHOES = [0x111111, 0x2a1d14, 0xe8e8e8, 0x3a3a3a, 0x5a3a22];

export function randomLook(rng: Rng): Look {
  const female = rng.chance(0.48);
  const c = (arr: number[]) => new THREE.Color(rng.pick(arr)).convertSRGBToLinear();
  return {
    skin: c(SKINS),
    shirt: c(TOPS),
    pants: c(BOTTOMS),
    shoes: c(SHOES),
    hair: c(HAIRS),
    hairStyle: female ? (rng.chance(0.85) ? 2 : 1) : rng.chance(0.1) ? 0 : 1,
    female,
    longSleeve: rng.chance(0.75),
    height: female ? rng.range(0.92, 0.99) : rng.range(0.97, 1.06),
    build: female ? rng.range(0.86, 0.95) : rng.range(0.95, 1.12),
  };
}
export function copLook(rng: Rng): Look {
  const l = randomLook(rng);
  l.shirt = new THREE.Color(0x1a2a4a).convertSRGBToLinear();
  l.pants = new THREE.Color(0x141c2e).convertSRGBToLinear();
  l.shoes = new THREE.Color(0x0a0a0a).convertSRGBToLinear();
  l.longSleeve = true;
  if (l.hairStyle === 2) l.hairStyle = 1;
  return l;
}

/** Uniforms on top of a random look (synced in 3 bits). */
export const OUTFIT = { none: 0, kid: 1, medic: 2, fire: 3, swat: 4 } as const;
export function outfitLook(l: Look, outfit: number): Look {
  const set = (c: THREE.Color, hex: number) => c.setHex(hex).convertSRGBToLinear();
  if (outfit === OUTFIT.kid) {
    l.height = 0.6;
    l.build *= 0.82;
  } else if (outfit === OUTFIT.medic) {
    set(l.shirt, 0xf2f2f0);
    set(l.pants, 0x1c6b3e);
    set(l.shoes, 0x111111);
    l.longSleeve = false;
  } else if (outfit === OUTFIT.fire) {
    set(l.shirt, 0x1b2233);
    set(l.pants, 0x1b2233);
    set(l.shoes, 0x0a0a0a);
    l.longSleeve = true;
  } else if (outfit === OUTFIT.swat) {
    set(l.shirt, 0x101114);
    set(l.pants, 0x15171a);
    set(l.shoes, 0x050505);
    l.longSleeve = true;
    l.build = Math.max(l.build, 1.08);
    if (l.hairStyle === 2) l.hairStyle = 1;
  }
  return l;
}

export class Human {
  index = -1;
  x = 0;
  y = 0;
  z = 0;
  yaw = 0;
  /** ground speed used to drive the walk cycle */
  speed = 0;
  phase = Math.random() * 6;
  aim = 0;
  aimPitch = 0;
  weapon: WeaponKind = 0;
  punch = 0;
  cower = 0;
  sit = false;
  /** seated off-road (bench, café chair): hands on the lap rather than on a wheel */
  rest = false;
  visible = true;
  dead = false;
  deadTime = 0;
  // ragdoll
  q = new THREE.Quaternion();
  px = 0;
  py = 0;
  pz = 0;
  vx = 0;
  vy = 0;
  vz = 0;
  w = new THREE.Vector3();
  grounded = false;
  sprawl = 0;
  seed = Math.random();
  recoil = 0;
  constructor(public look: Look) {}

  /** Switch to ragdoll with an initial velocity. */
  kill(vx = 0, vy = 0, vz = 0, spin = 2) {
    if (this.dead) {
      // corpse hit again: add impulse
      this.vx += vx * 0.6;
      this.vy += Math.max(0, vy * 0.6);
      this.vz += vz * 0.6;
      if (vy > 1) this.grounded = false;
      return;
    }
    this.dead = true;
    this.deadTime = 0;
    this.q.setFromAxisAngle(UP, this.yaw);
    this.px = this.x;
    this.py = this.y + HIP_H * this.look.height;
    this.pz = this.z;
    this.vx = vx;
    this.vy = vy;
    this.vz = vz;
    // fall away from the impulse
    const h = Math.hypot(vx, vz) + 0.001;
    const ax = vz / h,
      az = -vx / h;
    this.w.set(ax * (spin + h * 0.6), (Math.random() - 0.5) * spin, az * (spin + h * 0.6));
    if (h < 0.5) this.w.set(Math.cos(this.yaw) * 2.5 * (Math.random() < 0.5 ? 1 : -1), 0, -Math.sin(this.yaw) * 2.5);
    this.grounded = false;
    this.aim = 0;
    this.weapon = 0;
  }
}

const UP = new THREE.Vector3(0, 1, 0);

// ------------------------------------------------------------------------------------------------
// geometry
function cyl(rt: number, rb: number, h: number, seg: number, y: number, sz = 1, sx = 1) {
  const g = new THREE.CylinderGeometry(rt, rb, h, seg, 1);
  g.scale(sx, 1, sz);
  g.translate(0, y, 0);
  return g;
}
function sph(r: number, ws: number, hs: number, x: number, y: number, z: number, sx = 1, sy = 1, sz = 1) {
  const g = new THREE.SphereGeometry(r, ws, hs);
  g.scale(sx, sy, sz);
  g.translate(x, y, z);
  return g;
}
function box(w: number, h: number, d: number, x: number, y: number, z: number) {
  const g = new THREE.BoxGeometry(w, h, d);
  g.translate(x, y, z);
  return g;
}
function paint(g: THREE.BufferGeometry, c: number) {
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  const col = new THREE.Color(c);
  for (let i = 0; i < n; i++) col.toArray(a, i * 3);
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function mg(list: THREE.BufferGeometry[], c = 0xffffff) {
  const ng = list.map((g) => {
    const x = g.index ? g.toNonIndexed() : g;
    for (const k of Object.keys(x.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'uv' && k !== 'color') x.deleteAttribute(k);
    if (!x.attributes.uv) x.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(x.attributes.position.count * 2), 2));
    if (!x.attributes.color) paint(x, c);
    return x;
  });
  return mergeGeometries(ng, false)!;
}

function headGeo() {
  const skin = 0xffffff;
  const parts = [
    paint(cyl(0.05, 0.055, 0.12, 8, 0.05), skin),
    paint(sph(0.098, 14, 11, 0, 0.17, 0.005, 0.92, 1.13, 1.0), skin),
    paint(box(0.026, 0.05, 0.03, 0, 0.165, 0.098), 0xf0e8e8), // nose
    paint(sph(0.013, 6, 5, -0.035, 0.19, 0.086), 0x080808), // eyes
    paint(sph(0.013, 6, 5, 0.035, 0.19, 0.086), 0x080808),
    paint(box(0.05, 0.01, 0.01, -0.035, 0.212, 0.093), 0x302520), // brows
    paint(box(0.05, 0.01, 0.01, 0.035, 0.212, 0.093), 0x302520),
    paint(box(0.04, 0.008, 0.012, 0, 0.122, 0.092), 0x9a5555), // mouth
    paint(sph(0.02, 6, 5, -0.092, 0.17, 0, 0.6, 1, 1), 0xf0e0e0), // ears
    paint(sph(0.02, 6, 5, 0.092, 0.17, 0, 0.6, 1, 1), 0xf0e0e0),
  ];
  return mg(parts);
}
function hairShortGeo() {
  const g = new THREE.SphereGeometry(0.104, 14, 8, 0, Math.PI * 2, 0, Math.PI * 0.52);
  g.scale(0.95, 1.08, 1.04);
  g.rotateX(-0.25);
  g.translate(0, 0.185, -0.012);
  return mg([g]);
}
function hairLongGeo() {
  const cap = new THREE.SphereGeometry(0.108, 14, 8, 0, Math.PI * 2, 0, Math.PI * 0.55);
  cap.scale(0.96, 1.1, 1.05);
  cap.rotateX(-0.2);
  cap.translate(0, 0.18, -0.01);
  const back = box(0.19, 0.26, 0.06, 0, 0.08, -0.07);
  return mg([cap, back]);
}

// gun meshes modelled along +Z, grip at origin (also used for thrown grenades / bottles in flight)
export function gunGeo(kind: WeaponKind) {
  const dark = 0x1a1a1c;
  if (kind === 1) return mg([box(0.035, 0.1, 0.04, 0, -0.04, 0), box(0.03, 0.035, 0.18, 0, 0.02, 0.05)], dark);
  if (kind === 2)
    return mg(
      [box(0.04, 0.12, 0.05, 0, -0.04, 0), box(0.045, 0.06, 0.3, 0, 0.02, 0.07), box(0.03, 0.14, 0.035, 0, -0.06, 0.09), cyl(0.012, 0.012, 0.12, 6, 0)],
      dark,
    );
  if (kind === 3) {
    const b = cyl(0.018, 0.018, 0.55, 8, 0);
    b.rotateX(Math.PI / 2);
    b.translate(0, 0.03, 0.3);
    return mg([box(0.04, 0.1, 0.05, 0, -0.03, 0), box(0.05, 0.06, 0.32, 0, 0.0, 0.06), paint(box(0.045, 0.08, 0.3, 0, -0.02, -0.2), 0x4a2e1a), b], dark);
  }
  if (kind === 4) {
    const t = cyl(0.06, 0.06, 1.1, 10, 0);
    t.rotateX(Math.PI / 2);
    t.translate(0, 0.07, 0.15);
    const w = cyl(0.09, 0.03, 0.22, 10, 0);
    w.rotateX(Math.PI / 2);
    w.translate(0, 0.07, 0.8);
    return mg([paint(t, 0x3a4a2a), paint(w, 0x4a5a38), box(0.04, 0.12, 0.05, 0, -0.03, 0)], dark);
  }
  if (kind === 5) {
    // baseball bat: handle in the fist, barrel along +Z
    const handle = cyl(0.018, 0.016, 0.32, 8, 0);
    handle.rotateX(Math.PI / 2);
    handle.translate(0, 0, 0.08);
    const barrel = cyl(0.036, 0.02, 0.5, 10, 0);
    barrel.rotateX(Math.PI / 2);
    barrel.translate(0, 0, 0.48);
    const knob = cyl(0.026, 0.026, 0.02, 8, 0);
    knob.rotateX(Math.PI / 2);
    knob.translate(0, 0, -0.08);
    return mg([paint(handle, 0x6a4424), paint(barrel, 0xb08250), paint(knob, 0x3a2414), paint(box(0.04, 0.04, 0.1, 0, 0, 0.0), 0x1a1a1a)]);
  }
  if (kind === 6) {
    // assault rifle: receiver, curved-ish magazine, stock, barrel with hand guard
    const b = cyl(0.012, 0.012, 0.3, 6, 0);
    b.rotateX(Math.PI / 2);
    b.translate(0, 0.035, 0.55);
    const mag = box(0.03, 0.15, 0.05, 0, -0.07, 0.16);
    mag.rotateX(-0.25);
    return mg(
      [
        box(0.04, 0.11, 0.05, 0, -0.04, 0),
        box(0.05, 0.07, 0.42, 0, 0.03, 0.12),
        paint(box(0.055, 0.06, 0.22, 0, 0.025, 0.36), 0x3a3428),
        mag,
        paint(box(0.045, 0.09, 0.24, 0, 0.0, -0.2), 0x2c2a26),
        box(0.012, 0.04, 0.02, 0, 0.08, 0.3),
        b,
      ],
      dark,
    );
  }
  if (kind === 7) {
    // bolt-action sniper: long barrel, scope, wooden stock
    const b = cyl(0.014, 0.017, 0.7, 8, 0);
    b.rotateX(Math.PI / 2);
    b.translate(0, 0.035, 0.62);
    const sc = cyl(0.024, 0.024, 0.3, 10, 0);
    sc.rotateX(Math.PI / 2);
    sc.translate(0, 0.105, 0.12);
    const lens = cyl(0.032, 0.026, 0.06, 10, 0);
    lens.rotateX(Math.PI / 2);
    lens.translate(0, 0.105, 0.29);
    return mg(
      [
        box(0.04, 0.1, 0.05, 0, -0.035, 0),
        box(0.05, 0.065, 0.34, 0, 0.03, 0.1),
        paint(box(0.055, 0.07, 0.4, 0, 0.0, 0.32), 0x5a3a20),
        paint(box(0.05, 0.11, 0.3, 0, -0.01, -0.22), 0x5a3a20),
        box(0.02, 0.05, 0.03, 0, 0.075, 0.05),
        box(0.02, 0.05, 0.03, 0, 0.075, 0.2),
        b,
        sc,
        lens,
      ],
      dark,
    );
  }
  if (kind === 8) {
    // grenade: green body, spoon lever and pin ring
    return mg([paint(sph(0.045, 10, 8, 0, 0, 0.02, 1, 1, 1.2), 0x3c4a28), paint(box(0.014, 0.06, 0.03, 0, 0.04, 0.0), 0x8a8a80), paint(cyl(0.02, 0.02, 0.03, 8, 0.05), 0x5a5a52)]);
  }
  if (kind === 9) {
    // glass bottle with a rag in the neck
    const body = cyl(0.04, 0.04, 0.17, 10, 0);
    body.rotateX(Math.PI / 2);
    body.translate(0, 0, 0.03);
    const neck = cyl(0.016, 0.034, 0.09, 8, 0);
    neck.rotateX(Math.PI / 2);
    neck.translate(0, 0, 0.16);
    const rag = cyl(0.02, 0.012, 0.07, 6, 0);
    rag.rotateX(Math.PI / 2 + 0.4);
    rag.translate(0, 0.012, 0.22);
    return mg([paint(body, 0x2f6b3a), paint(neck, 0x2f6b3a), paint(rag, 0xd8cdb0)]);
  }
  return new THREE.BufferGeometry();
}

// ------------------------------------------------------------------------------------------------
type ColorKey = 'skin' | 'shirt' | 'pants' | 'shoes' | 'hair' | 'arm' | 'leg';
interface PartDef {
  geo: THREE.BufferGeometry;
  per: number;
  color: ColorKey;
  mat: THREE.Material;
}

const ZERO = new THREE.Matrix4().makeScale(0, 0, 0);

export class HumanRenderer {
  group = new THREE.Group();
  private meshes: THREE.InstancedMesh[] = [];
  private guns: THREE.InstancedMesh[] = [];
  private slots: (Human | null)[];
  private free: number[] = [];
  private hi = 0;
  // temporaries
  private M = Array.from({ length: 20 }, () => new THREE.Matrix4());
  private t = new THREE.Matrix4();
  private e = new THREE.Euler();
  private qq = new THREE.Quaternion();
  private v = new THREE.Vector3();
  private s = new THREE.Vector3();

  constructor(public max: number) {
    this.slots = new Array(max).fill(null);
    for (let i = max - 1; i >= 0; i--) this.free.push(i);
    const cloth = new THREE.MeshStandardMaterial({ roughness: 0.85, metalness: 0, vertexColors: true });
    const skinM = new THREE.MeshStandardMaterial({ roughness: 0.6, metalness: 0, vertexColors: true });
    const hairM = new THREE.MeshStandardMaterial({ roughness: 0.75, metalness: 0, vertexColors: true });
    const defs: PartDef[] = [
      { geo: mg([cyl(0.165, 0.155, 0.24, 10, -0.02, 0.64)]), per: 1, color: 'pants', mat: cloth },
      { geo: mg([cyl(0.205, 0.158, 0.56, 12, 0.28, 0.6), sph(0.07, 8, 6, -0.17, 0.5, 0, 1, 0.8, 1), sph(0.07, 8, 6, 0.17, 0.5, 0, 1, 0.8, 1)]), per: 1, color: 'shirt', mat: cloth },
      { geo: headGeo(), per: 1, color: 'skin', mat: skinM },
      { geo: hairShortGeo(), per: 1, color: 'hair', mat: hairM },
      { geo: hairLongGeo(), per: 1, color: 'hair', mat: hairM },
      { geo: mg([cyl(0.056, 0.047, 0.3, 8, -0.15), sph(0.058, 8, 6, 0, 0, 0)]), per: 2, color: 'shirt', mat: cloth },
      { geo: mg([cyl(0.046, 0.037, 0.26, 8, -0.13)]), per: 2, color: 'arm', mat: cloth },
      { geo: mg([box(0.075, 0.17, 0.04, 0, -0.085, 0.005)]), per: 2, color: 'skin', mat: skinM },
      { geo: mg([cyl(0.092, 0.066, 0.46, 9, -0.23), sph(0.09, 8, 6, 0, 0, 0)]), per: 2, color: 'pants', mat: cloth },
      { geo: mg([cyl(0.064, 0.046, 0.44, 8, -0.22)]), per: 2, color: 'leg', mat: cloth },
      { geo: mg([box(0.1, 0.08, 0.27, 0, -0.035, 0.055)]), per: 2, color: 'shoes', mat: cloth },
    ];
    this.defs = defs;
    for (const d of defs) {
      const m = new THREE.InstancedMesh(d.geo, d.mat, max * d.per);
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      m.frustumCulled = false;
      m.castShadow = true;
      m.receiveShadow = true;
      for (let i = 0; i < max * d.per; i++) m.setMatrixAt(i, ZERO);
      m.setColorAt(0, new THREE.Color());
      m.count = 0;
      this.meshes.push(m);
      this.group.add(m);
    }
    const gunMat = new THREE.MeshStandardMaterial({ roughness: 0.4, metalness: 0.6, vertexColors: true });
    const propMat = new THREE.MeshStandardMaterial({ roughness: 0.55, metalness: 0.05, vertexColors: true }); // bat, grenade, bottle
    for (let k = 1; k <= GUN_KINDS; k++) {
      const m = new THREE.InstancedMesh(gunGeo(k as WeaponKind), k === 5 || k === 8 || k === 9 ? propMat : gunMat, max);
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      m.frustumCulled = false;
      m.castShadow = true;
      m.count = 0;
      this.guns.push(m);
      this.group.add(m);
    }
  }
  private defs: PartDef[];

  add(h: Human) {
    const i = this.free.pop();
    if (i === undefined) return false;
    h.index = i;
    this.slots[i] = h;
    this.hi = Math.max(this.hi, i + 1);
    const L = h.look;
    const arm = L.longSleeve ? L.shirt : L.skin;
    const cols: Record<ColorKey, THREE.Color> = { skin: L.skin, shirt: L.shirt, pants: L.pants, shoes: L.shoes, hair: L.hair, arm, leg: L.pants };
    this.defs.forEach((d, k) => {
      for (let j = 0; j < d.per; j++) this.meshes[k].setColorAt(i * d.per + j, cols[d.color]);
      this.meshes[k].instanceColor!.needsUpdate = true;
    });
    return true;
  }
  remove(h: Human) {
    if (h.index < 0) return;
    const i = h.index;
    this.slots[i] = null;
    this.free.push(i);
    this.defs.forEach((d, k) => {
      for (let j = 0; j < d.per; j++) this.meshes[k].setMatrixAt(i * d.per + j, ZERO);
    });
    for (const g of this.guns) g.setMatrixAt(i, ZERO);
    h.index = -1;
  }

  /** Ragdoll physics + animation phase. */
  simulate(dt: number) {
    for (const h of this.slots) {
      if (!h) continue;
      if (h.dead) this.ragdoll(h, dt);
      else {
        const run = h.speed > 3;
        const step = run ? 1.05 : 0.72;
        h.phase += (dt * h.speed * Math.PI) / step;
        h.punch = Math.max(0, h.punch - dt * (h.weapon === 5 ? 2.4 : h.weapon >= 8 ? 2.8 : 3.2));
        h.recoil = Math.max(0, h.recoil - dt * 9);
      }
    }
  }

  private ragdoll(h: Human, dt: number) {
    h.deadTime += dt;
    const g = groundY(h.px, h.pz);
    const rest = g + 0.13;
    if (!h.grounded) {
      h.vy -= 9.81 * dt;
      h.px += h.vx * dt;
      h.py += h.vy * dt;
      h.pz += h.vz * dt;
      const p = { x: h.px, z: h.pz };
      const r = pushCircle(p, 0.3, h.py - 0.5, 1, true);
      if (r.hit) {
        const vn = h.vx * r.nx + h.vz * r.nz;
        if (vn < 0) {
          h.vx -= 1.5 * vn * r.nx;
          h.vz -= 1.5 * vn * r.nz;
        }
        h.px = p.x;
        h.pz = p.z;
      }
      // integrate spin
      const wl = h.w.length();
      if (wl > 1e-4) {
        this.qq.setFromAxisAngle(this.v.copy(h.w).divideScalar(wl), wl * dt);
        h.q.premultiply(this.qq);
      }
      if (h.py <= rest && h.vy <= 0) {
        if (h.vy < -6 || Math.hypot(h.vx, h.vz) > 6) {
          // bounce and keep tumbling
          h.vy = -h.vy * 0.25;
          h.vx *= 0.6;
          h.vz *= 0.6;
          h.w.multiplyScalar(0.6);
          h.py = rest;
        } else {
          h.grounded = true;
          h.py = rest;
        }
      }
    } else {
      // slide to a stop and settle flat
      const f = Math.exp(-6 * dt);
      h.vx *= f;
      h.vz *= f;
      h.px += h.vx * dt;
      h.pz += h.vz * dt;
      h.py = damp(h.py, rest, 12, dt);
      // target: body axis horizontal, keep heading of the body axis
      const up = this.v.set(0, 1, 0).applyQuaternion(h.q);
      let ux = up.x,
        uz = up.z;
      const l = Math.hypot(ux, uz);
      if (l < 1e-3) {
        ux = Math.sin(h.yaw);
        uz = Math.cos(h.yaw);
      } else {
        ux /= l;
        uz /= l;
      }
      const fw = this.s.set(0, 0, 1).applyQuaternion(h.q);
      const faceUp = fw.y >= 0 ? 1 : -1;
      const Y = new THREE.Vector3(ux, 0, uz);
      const Z = new THREE.Vector3(0, faceUp, 0);
      const X = new THREE.Vector3().crossVectors(Y, Z);
      this.t.makeBasis(X, Y, Z);
      this.qq.setFromRotationMatrix(this.t);
      h.q.slerp(this.qq, 1 - Math.exp(-7 * dt));
      h.w.set(0, 0, 0);
    }
    if (g < -1 && h.py < g + 0.5) {
      // in the river: sink slowly
      h.grounded = true;
      h.py = Math.max(g - 1.5, h.py - dt * 0.3);
    }
    h.sprawl = Math.min(1, h.sprawl + dt * 2.5);
  }

  /** Write instance matrices. */
  render() {
    const [Mroot, Mpel, Mtor, Mhead, MuL, MuR, MfL, MfR, MhL, MhR, MtL, MtR, MsL, MsR, MfoL, MfoR, Mgun] = this.M;
    for (const m of this.meshes) m.count = this.hi * (this.defs[this.meshes.indexOf(m)].per);
    let used = 0; // bitmask of weapon meshes in use this frame (unused kinds cost no draw call)
    for (let i = 0; i < this.hi; i++) {
      const h = this.slots[i];
      if (!h) continue;
      if (!h.visible) {
        this.defs.forEach((d, k) => {
          for (let j = 0; j < d.per; j++) this.meshes[k].setMatrixAt(i * d.per + j, ZERO);
        });
        for (const g of this.guns) g.setMatrixAt(i, ZERO);
        continue;
      }
      const L = h.look;
      const sc = L.height;
      // ---- joint angles
      let lean = 0,
        hipL = 0,
        hipR = 0,
        kneeL = 0.05,
        kneeR = 0.05,
        shL = 0.05,
        shR = 0.05,
        rollL = 0.12,
        rollR = -0.12,
        yawL = 0,
        yawR = 0,
        elL = -0.15,
        elR = -0.15,
        bob = 0,
        headP = 0,
        twist = 0,
        footL = 0,
        footR = 0,
        tilt = Math.PI / 2, // angle of the held item relative to the hand (PI/2 = along the forearm)
        hideItem = false;
      if (h.dead) {
        const k = h.sprawl;
        const s = h.seed;
        shL = (-1.2 - s) * k;
        shR = (0.6 + s * 1.4) * k - 0.3 * k;
        rollL = 0.12 + (0.8 + s) * k;
        rollR = -0.12 - (1.3 - s) * k;
        elL = -0.15 - 0.6 * k * s;
        elR = -0.15 - 0.9 * k * (1 - s);
        hipL = (-0.25 - s * 0.4) * k;
        hipR = (0.15 + s * 0.3) * k;
        kneeL = 0.05 + 0.5 * k * s;
        kneeR = 0.05 + 0.9 * k * (1 - s);
        headP = (s - 0.5) * 0.8 * k;
        twist = (s - 0.5) * 0.6 * k;
      } else if (h.sit) {
        hipL = hipR = -1.45;
        kneeL = kneeR = 1.35;
        shL = shR = h.rest ? -0.3 : -0.75;
        elL = elR = h.rest ? -1.05 : -0.55;
        rollL = h.rest ? 0.18 : 0.1;
        rollR = h.rest ? -0.18 : -0.1;
        footL = footR = 0.2;
      } else {
        const sp = h.speed;
        const run = clamp((sp - 2.2) / 2.5, 0, 1);
        const amp = clamp(sp / 1.4, 0, 1) * (0.42 + run * 0.38);
        const ph = h.phase;
        const s1 = Math.sin(ph),
          c1 = Math.cos(ph);
        hipL = -amp * s1;
        hipR = amp * s1;
        kneeL = 0.08 + amp * (1.1 + run * 0.8) * Math.max(0, -c1) + run * 0.25;
        kneeR = 0.08 + amp * (1.1 + run * 0.8) * Math.max(0, c1) + run * 0.25;
        footL = -0.2 * amp * s1;
        footR = 0.2 * amp * s1;
        shL = 0.85 * amp * s1;
        shR = -0.85 * amp * s1;
        elL = elR = -0.2 - run * 1.1;
        bob = (0.025 + run * 0.035) * Math.cos(2 * ph) * clamp(sp, 0, 1);
        lean = run * 0.22;
        twist = 0.12 * amp * s1;
        // idle breathing
        if (sp < 0.1) {
          const b = Math.sin(performance.now() * 0.0016 + h.seed * 10);
          shL = shR = 0.03 * b;
          bob = 0.004 * b;
        }
        if (h.cower > 0) {
          const c = h.cower;
          shL = shL * (1 - c) - 2.6 * c;
          shR = shR * (1 - c) - 2.6 * c;
          rollL = 0.12 + 0.5 * c;
          rollR = -0.12 - 0.5 * c;
          elL = elR = -0.2 - 1.6 * c;
          kneeL = kneeL * (1 - c) + 1.9 * c;
          kneeR = kneeR * (1 - c) + 1.9 * c;
          hipL = hipL * (1 - c) - 1.2 * c;
          hipR = hipR * (1 - c) - 1.2 * c;
          bob -= 0.42 * c;
          lean = lean * (1 - c) + 0.6 * c;
        }
        const wk = h.weapon;
        if (wk === 5) tilt = 0.8; // bat carried forward-down
        if (h.aim > 0 && wk === 5) {
          // bat ready on the shoulder
          const a = h.aim;
          shR = lerp(shR, -0.9, a);
          elR = lerp(elR, -1.5, a);
          rollR = lerp(rollR, -0.25, a);
          twist = lerp(twist, -0.2, a);
          tilt = lerp(tilt, 0.3, a);
        } else if (h.aim > 0 && wk >= 8) {
          // throwable cocked behind the head, free arm pointing at the target
          const a = h.aim;
          const p = h.aimPitch;
          shR = lerp(shR, -2.4 - p * 0.5, a);
          elR = lerp(elR, -1.8, a);
          rollR = lerp(rollR, -0.3, a);
          twist = lerp(twist, -0.35, a);
          shL = lerp(shL, -1.3 - p, a);
          elL = lerp(elL, -0.2, a);
          headP = -p * 0.6 * a;
        } else if (h.aim > 0) {
          const a = h.aim;
          const two = twoHanded(wk);
          const p = h.aimPitch + h.recoil * 0.25;
          const aimSh = -Math.PI / 2 - p + lean;
          shR = shR * (1 - a) + aimSh * a;
          rollR = rollR * (1 - a);
          yawR = 0.12 * a;
          elR = elR * (1 - a) + (two ? -0.15 : 0) * a;
          twist = twist * (1 - a) + (two ? 0.35 : 0.05) * a;
          headP = -p * 0.6 * a;
          if (two) {
            shL = shL * (1 - a) + (aimSh + 0.25) * a;
            rollL = rollL * (1 - a);
            yawL = -0.75 * a;
            elL = elL * (1 - a) - 0.55 * a;
          }
          if (h.weapon === 4) {
            // launcher on the shoulder
            shR = shR * (1 - a) + (-Math.PI / 2 - p + 0.9) * a;
            elR = elR * (1 - a) - 1.6 * a;
            yawR = 0.35 * a;
          }
        }
        if (h.punch > 0 && wk === 5) {
          // big diagonal bat swing: wind-up over the shoulder -> strike -> follow-through
          const u = 1 - h.punch;
          const w = clamp(h.punch * 6, 0, 1);
          let s: number, e: number, tw: number, yw: number, tl: number;
          if (u < 0.3) {
            const f = u / 0.3;
            s = lerp(-0.6, -2.7, f);
            e = lerp(-0.6, -1.0, f);
            tw = lerp(0, -0.55, f);
            yw = lerp(0, -0.2, f);
            tl = lerp(0.8, 0.2, f);
          } else if (u < 0.55) {
            const f = (u - 0.3) / 0.25;
            s = lerp(-2.7, -1.35, f);
            e = lerp(-1.0, -0.15, f);
            tw = lerp(-0.55, 0.5, f);
            yw = lerp(-0.2, 0.35, f);
            tl = lerp(0.2, 1.35, f);
          } else {
            const f = (u - 0.55) / 0.45;
            s = lerp(-1.35, -0.5, f);
            e = lerp(-0.15, -0.3, f);
            tw = lerp(0.5, 0.6, f);
            yw = lerp(0.35, 0.5, f);
            tl = lerp(1.35, 1.45, f);
          }
          shR = lerp(shR, s, w);
          elR = lerp(elR, e, w);
          rollR = lerp(rollR, -0.1, w);
          twist = lerp(twist, tw, w);
          yawR = lerp(yawR, yw, w);
          tilt = lerp(tilt, tl, w);
        } else if (h.punch > 0 && wk >= 8) {
          // overhand throw: cocked -> release -> follow-through
          const u = 1 - h.punch;
          const w = clamp(h.punch * 5, 0, 1);
          let s: number, e: number, tw: number;
          if (u < 0.35) {
            const f = u / 0.35;
            s = lerp(-2.4, -1.7, f);
            e = lerp(-1.8, -0.25, f);
            tw = lerp(-0.35, 0.35, f);
          } else {
            const f = (u - 0.35) / 0.65;
            s = lerp(-1.7, -0.7, f);
            e = lerp(-0.25, -0.3, f);
            tw = lerp(0.35, 0.45, f);
          }
          shR = lerp(shR, s, w);
          elR = lerp(elR, e, w);
          twist = lerp(twist, tw, w);
          hideItem = u > 0.3 && u < 0.85; // the item is in the air
        } else if (h.punch > 0) {
          const k = Math.sin(h.punch * Math.PI);
          shR = shR * (1 - k) - 1.55 * k;
          elR = elR * (1 - k) - 0.1 * k;
          twist -= 0.35 * k;
        }
      }
      // ---- root
      if (h.dead) {
        Mroot.compose(this.v.set(h.px, h.py, h.pz), h.q, this.s.set(sc * L.build, sc, sc));
        Mpel.copy(Mroot);
      } else {
        this.qq.setFromAxisAngle(UP, h.yaw);
        Mroot.compose(this.v.set(h.x, h.y + (HIP_H + bob) * sc, h.z), this.qq, this.s.set(sc, sc, sc));
        Mpel.copy(Mroot);
      }
      const T = this.t,
        E = this.e;
      const child = (out: THREE.Matrix4, par: THREE.Matrix4, x: number, y: number, z: number, rx: number, ry: number, rz: number) => {
        out.copy(par).multiply(T.makeTranslation(x, y, z));
        if (rx || ry || rz) out.multiply(T.makeRotationFromEuler(E.set(rx, ry, rz, 'YXZ')));
        return out;
      };
      const bw = L.build * (L.female ? 0.9 : 1);
      child(Mtor, Mpel, 0, 0.03, 0, lean, twist, 0);
      child(Mhead, Mtor, 0, 0.555, 0.01, headP - lean * 0.5, -twist * 0.6, 0);
      child(MuL, Mtor, 0.19 * bw, 0.48, 0, shL, yawL, rollL);
      child(MuR, Mtor, -0.19 * bw, 0.48, 0, shR, yawR, rollR);
      child(MfL, MuL, 0, -0.3, 0, elL, 0, 0);
      child(MfR, MuR, 0, -0.3, 0, elR, 0, 0);
      child(MhL, MfL, 0, -0.26, 0, 0, 0, 0);
      child(MhR, MfR, 0, -0.26, 0, 0, 0, 0);
      child(MtL, Mpel, 0.095, -0.05, 0, hipL, 0, 0.03);
      child(MtR, Mpel, -0.095, -0.05, 0, hipR, 0, -0.03);
      child(MsL, MtL, 0, -0.46, 0, kneeL, 0, 0);
      child(MsR, MtR, 0, -0.46, 0, kneeR, 0, 0);
      child(MfoL, MsL, 0, -0.44, 0, footL, 0, 0);
      child(MfoR, MsR, 0, -0.44, 0, footR, 0, 0);
      // torso / pelvis width
      const wide = (m: THREE.Matrix4, sx: number) => m.multiply(T.makeScale(sx, 1, 1));
      const ms = this.meshes;
      ms[0].setMatrixAt(i, wide(this.M[17].copy(Mpel), L.build * (L.female ? 1.04 : 1)));
      ms[1].setMatrixAt(i, wide(this.M[18].copy(Mtor), bw));
      ms[2].setMatrixAt(i, Mhead);
      ms[3].setMatrixAt(i, L.hairStyle === 1 ? Mhead : ZERO);
      ms[4].setMatrixAt(i, L.hairStyle === 2 ? Mhead : ZERO);
      ms[5].setMatrixAt(i * 2, MuL);
      ms[5].setMatrixAt(i * 2 + 1, MuR);
      ms[6].setMatrixAt(i * 2, MfL);
      ms[6].setMatrixAt(i * 2 + 1, MfR);
      ms[7].setMatrixAt(i * 2, MhL);
      ms[7].setMatrixAt(i * 2 + 1, MhR);
      ms[8].setMatrixAt(i * 2, MtL);
      ms[8].setMatrixAt(i * 2 + 1, MtR);
      ms[9].setMatrixAt(i * 2, MsL);
      ms[9].setMatrixAt(i * 2 + 1, MsR);
      ms[10].setMatrixAt(i * 2, MfoL);
      ms[10].setMatrixAt(i * 2 + 1, MfoR);
      const held = h.dead || hideItem ? 0 : h.weapon;
      for (let k = 0; k < GUN_KINDS; k++) {
        if (held === k + 1) {
          child(Mgun, MhR, 0, -0.1, 0.02, tilt, 0, 0);
          this.guns[k].setMatrixAt(i, Mgun);
          used |= 1 << k;
        } else this.guns[k].setMatrixAt(i, ZERO);
      }
    }
    for (let k = 0; k < GUN_KINDS; k++) this.guns[k].count = used & (1 << k) ? this.hi : 0;
    for (const m of this.meshes) m.instanceMatrix.needsUpdate = true;
    for (const g of this.guns) g.instanceMatrix.needsUpdate = true;
  }

  /** World position of the right hand / muzzle area (approximate) for a live human. */
  muzzle(h: Human, out: THREE.Vector3) {
    const fx = Math.sin(h.yaw),
      fz = Math.cos(h.yaw);
    const rx = -Math.cos(h.yaw),
      rz = Math.sin(h.yaw);
    const sc = h.look.height;
    const w = h.weapon;
    const reach = w === 4 ? 0.9 : w === 6 || w === 7 ? 0.82 : twoHanded(w) ? 0.75 : 0.6;
    out.set(h.x + rx * 0.17 + fx * reach * Math.cos(h.aimPitch), h.y + 1.42 * sc + Math.sin(h.aimPitch) * reach, h.z + rz * 0.17 + fz * reach * Math.cos(h.aimPitch));
    return out;
  }
}
