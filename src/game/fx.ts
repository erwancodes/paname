// Visual effects: particles (sparks, blood, smoke, fire, debris), tracers, decals, flash lights,
// explosions and camera shake. Everything is pooled: no allocations during gameplay.
import * as THREE from 'three';
import { makeBloodSplat, makeBulletHole, makeScorch, makeSmokeSprite, radialSprite } from '../textures';
import { groundY } from '../world/layout';
import { rand } from '../util';

// ------------------------------------------------------------------------------------------------
// Point particles with per-particle size / colour / alpha
const VERT = /* glsl */ `
attribute float size;
attribute vec4 rgba;
attribute float rot;
varying vec4 vC;
varying float vRot;
uniform float scale;
#include <fog_pars_vertex>
void main(){
  vC = rgba;
  vRot = rot;
  vec4 mvPosition = modelViewMatrix * vec4(position,1.0);
  gl_PointSize = size * scale / -mvPosition.z;
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`;
const FRAG = /* glsl */ `
uniform sampler2D map;
varying vec4 vC;
varying float vRot;
#include <fog_pars_fragment>
void main(){
  vec2 p = gl_PointCoord - 0.5;
  float c = cos(vRot), s = sin(vRot);
  p = vec2(c*p.x - s*p.y, s*p.x + c*p.y) + 0.5;
  vec4 t = texture2D(map, p);
  gl_FragColor = vec4(vC.rgb * t.rgb, vC.a * t.a);
  if (gl_FragColor.a < 0.004) discard;
  #include <fog_fragment>
}`;

class Particles {
  points: THREE.Points;
  private pos: Float32Array;
  private col: Float32Array;
  private size: Float32Array;
  private rot: Float32Array;
  // sim state
  private vel: Float32Array;
  private life: Float32Array;
  private maxLife: Float32Array;
  private grow: Float32Array;
  private drag: Float32Array;
  private grav: Float32Array;
  private c0: Float32Array; // start rgba
  private c1: Float32Array; // end rgb
  private spin: Float32Array;
  private bounce: Uint8Array;
  private next = 0;
  private geo: THREE.BufferGeometry;
  constructor(public max: number, tex: THREE.Texture, additive: boolean) {
    this.pos = new Float32Array(max * 3);
    this.col = new Float32Array(max * 4);
    this.size = new Float32Array(max);
    this.rot = new Float32Array(max);
    this.vel = new Float32Array(max * 3);
    this.life = new Float32Array(max);
    this.maxLife = new Float32Array(max).fill(1);
    this.grow = new Float32Array(max);
    this.drag = new Float32Array(max);
    this.grav = new Float32Array(max);
    this.c0 = new Float32Array(max * 4);
    this.c1 = new Float32Array(max * 3);
    this.spin = new Float32Array(max);
    this.bounce = new Uint8Array(max);
    const g = (this.geo = new THREE.BufferGeometry());
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('rgba', new THREE.BufferAttribute(this.col, 4).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('size', new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('rot', new THREE.BufferAttribute(this.rot, 1).setUsage(THREE.DynamicDrawUsage));
    const mat = new THREE.ShaderMaterial({
      uniforms: { map: { value: tex }, scale: { value: 600 }, ...THREE.UniformsLib.fog },
      vertexShader: VERT,
      fragmentShader: FRAG,
      transparent: true,
      depthWrite: false,
      fog: true,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    });
    this.points = new THREE.Points(g, mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = additive ? 3 : 2;
  }
  setScale(h: number) {
    (this.points.material as THREE.ShaderMaterial).uniforms.scale.value = h;
  }
  emit(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    life: number,
    size: number,
    grow: number,
    r: number,
    g: number,
    b: number,
    a: number,
    r1 = r,
    g1 = g,
    b1 = b,
    grav = 0,
    drag = 0,
    bounce = false,
  ) {
    const i = this.next;
    this.next = (this.next + 1) % this.max;
    this.pos[i * 3] = x;
    this.pos[i * 3 + 1] = y;
    this.pos[i * 3 + 2] = z;
    this.vel[i * 3] = vx;
    this.vel[i * 3 + 1] = vy;
    this.vel[i * 3 + 2] = vz;
    this.life[i] = life;
    this.maxLife[i] = life;
    this.size[i] = size;
    this.grow[i] = grow;
    this.c0.set([r, g, b, a], i * 4);
    this.c1.set([r1, g1, b1], i * 3);
    this.grav[i] = grav;
    this.drag[i] = drag;
    this.rot[i] = Math.random() * 6.28;
    this.spin[i] = (Math.random() - 0.5) * 2;
    this.bounce[i] = bounce ? 1 : 0;
  }
  update(dt: number) {
    const { pos, vel, life, col, c0, c1 } = this;
    for (let i = 0; i < this.max; i++) {
      if (life[i] <= 0) {
        col[i * 4 + 3] = 0;
        continue;
      }
      life[i] -= dt;
      const k = Math.max(0, life[i] / this.maxLife[i]); // 1 -> 0
      const f = Math.exp(-this.drag[i] * dt);
      vel[i * 3] *= f;
      vel[i * 3 + 1] = vel[i * 3 + 1] * f - this.grav[i] * dt;
      vel[i * 3 + 2] *= f;
      pos[i * 3] += vel[i * 3] * dt;
      pos[i * 3 + 1] += vel[i * 3 + 1] * dt;
      pos[i * 3 + 2] += vel[i * 3 + 2] * dt;
      if (this.bounce[i] && vel[i * 3 + 1] < 0) {
        const gy = groundY(pos[i * 3], pos[i * 3 + 2]) + 0.02;
        if (pos[i * 3 + 1] < gy) {
          pos[i * 3 + 1] = gy;
          vel[i * 3 + 1] *= -0.3;
          vel[i * 3] *= 0.5;
          vel[i * 3 + 2] *= 0.5;
        }
      }
      this.size[i] += this.grow[i] * dt;
      this.rot[i] += this.spin[i] * dt;
      const t = 1 - k;
      col[i * 4] = c0[i * 4] + (c1[i * 3] - c0[i * 4]) * t;
      col[i * 4 + 1] = c0[i * 4 + 1] + (c1[i * 3 + 1] - c0[i * 4 + 1]) * t;
      col[i * 4 + 2] = c0[i * 4 + 2] + (c1[i * 3 + 2] - c0[i * 4 + 2]) * t;
      // fade in quickly, out smoothly
      const fin = Math.min(1, (1 - k) * 12);
      col[i * 4 + 3] = c0[i * 4 + 3] * Math.min(fin, k * 1.6);
    }
    const g = this.geo;
    g.attributes.position.needsUpdate = true;
    g.attributes.rgba.needsUpdate = true;
    g.attributes.size.needsUpdate = true;
    g.attributes.rot.needsUpdate = true;
  }
}

// ------------------------------------------------------------------------------------------------
// Decals: instanced quads, ring buffer
class Decals {
  mesh: THREE.InstancedMesh;
  private next = 0;
  private m = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private s = new THREE.Vector3();
  private p = new THREE.Vector3();
  private n = new THREE.Vector3();
  private z = new THREE.Vector3(0, 0, 1);
  // growing decals (blood pools)
  private growing: { i: number; x: number; y: number; z: number; r: number; t: number; dur: number; rot: number }[] = [];
  constructor(tex: THREE.Texture, private max: number, opts: { transparent?: boolean; roughness?: number; blendMul?: boolean; color?: number } = {}) {
    const mat = new THREE.MeshStandardMaterial({
      map: tex,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
      roughness: opts.roughness ?? 0.9,
      metalness: 0,
      color: opts.color ?? 0xffffff,
    });
    this.mesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), mat, max);
    this.mesh.frustumCulled = false;
    this.mesh.receiveShadow = true;
    this.mesh.renderOrder = 1;
    for (let i = 0; i < max; i++) this.mesh.setMatrixAt(i, new THREE.Matrix4().makeScale(0, 0, 0));
  }
  add(x: number, y: number, z: number, nx: number, ny: number, nz: number, size: number, rot = Math.random() * 6.28) {
    const i = this.next;
    this.next = (this.next + 1) % this.max;
    this.n.set(nx, ny, nz);
    this.q.setFromUnitVectors(this.z, this.n);
    const qr = new THREE.Quaternion().setFromAxisAngle(this.z, rot);
    this.q.multiply(qr);
    this.p.set(x + nx * 0.01, y + ny * 0.01, z + nz * 0.01);
    this.m.compose(this.p, this.q, this.s.set(size, size, 1));
    this.mesh.setMatrixAt(i, this.m);
    this.mesh.instanceMatrix.needsUpdate = true;
    this.growing = this.growing.filter((g) => g.i !== i);
    return i;
  }
  /** Ground decal that grows from 0 to r over dur seconds. */
  addGrowing(x: number, y: number, z: number, r: number, dur: number) {
    const i = this.add(x, y, z, 0, 1, 0, 0.01);
    this.growing.push({ i, x, y, z, r, t: 0, dur, rot: Math.random() * 6.28 });
  }
  update(dt: number) {
    if (!this.growing.length) return;
    for (const g of this.growing) {
      g.t += dt;
      const k = Math.min(1, g.t / g.dur);
      const s = g.r * Math.sqrt(k) * 2;
      this.q.setFromUnitVectors(this.z, this.n.set(0, 1, 0));
      this.q.multiply(new THREE.Quaternion().setFromAxisAngle(this.z, g.rot));
      this.m.compose(this.p.set(g.x, g.y + 0.012, g.z), this.q, this.s.set(s, s, 1));
      this.mesh.setMatrixAt(g.i, this.m);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    this.growing = this.growing.filter((g) => g.t < g.dur);
  }
}

// ------------------------------------------------------------------------------------------------
interface Flash {
  light: THREE.PointLight;
  t: number;
  dur: number;
  i0: number;
}
interface Tracer {
  t: number;
}

export class FX {
  group = new THREE.Group();
  private add: Particles; // additive: sparks, fire, flashes
  private smoke: Particles; // smoke, dust
  private blood: Particles; // blood droplets / debris (normal blend)
  private bloodPools: Decals;
  private bloodSplats: Decals;
  private scorch: Decals;
  private holes: Decals;
  private flashes: Flash[] = [];
  private tracerGeo: THREE.BufferGeometry;
  private tracerPos: Float32Array;
  private tracerCol: Float32Array;
  private tracers: Tracer[] = [];
  private tracerNext = 0;
  private TR = 48;
  shake = 0;
  private muzzleSprite: THREE.Sprite[] = [];
  private muzzleT: number[] = [];

  constructor() {
    const spark = radialSprite('rgba(255,255,255,1)', 'rgba(255,255,255,0)', 64);
    const smokeTex = makeSmokeSprite();
    const drop = radialSprite('rgba(255,255,255,1)', 'rgba(255,255,255,0.0)', 32);
    this.add = new Particles(1400, spark, true);
    this.smoke = new Particles(900, smokeTex, false);
    this.blood = new Particles(900, drop, false);
    this.group.add(this.smoke.points, this.blood.points, this.add.points);

    this.bloodPools = new Decals(makeBloodSplat(7, true), 70, { roughness: 0.15 });
    this.bloodSplats = new Decals(makeBloodSplat(12, false), 120, { roughness: 0.3 });
    this.scorch = new Decals(makeScorch(), 30);
    this.holes = new Decals(makeBulletHole(), 160);
    this.group.add(this.bloodPools.mesh, this.bloodSplats.mesh, this.scorch.mesh, this.holes.mesh);

    for (let i = 0; i < 4; i++) {
      const l = new THREE.PointLight(0xffb060, 0, 18, 2);
      l.castShadow = false;
      this.group.add(l);
      this.flashes.push({ light: l, t: 1, dur: 1, i0: 0 });
    }
    // tracers
    this.tracerPos = new Float32Array(this.TR * 6);
    this.tracerCol = new Float32Array(this.TR * 6);
    this.tracerGeo = new THREE.BufferGeometry();
    this.tracerGeo.setAttribute('position', new THREE.BufferAttribute(this.tracerPos, 3).setUsage(THREE.DynamicDrawUsage));
    this.tracerGeo.setAttribute('color', new THREE.BufferAttribute(this.tracerCol, 3).setUsage(THREE.DynamicDrawUsage));
    const tl = new THREE.LineSegments(
      this.tracerGeo,
      new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }),
    );
    tl.frustumCulled = false;
    this.group.add(tl);
    for (let i = 0; i < this.TR; i++) this.tracers.push({ t: 0 });
    // muzzle flash sprites
    const mf = radialSprite('rgba(255,240,200,1)', 'rgba(255,120,20,0)', 64);
    for (let i = 0; i < 6; i++) {
      const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: mf, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, color: 0xffffff }));
      s.visible = false;
      s.renderOrder = 4;
      this.group.add(s);
      this.muzzleSprite.push(s);
      this.muzzleT.push(0);
    }
  }

  setViewport(h: number) {
    const s = h * 0.9;
    this.add.setScale(s);
    this.smoke.setScale(s);
    this.blood.setScale(s);
  }

  flash(x: number, y: number, z: number, intensity: number, dur: number, color = 0xffb060, dist = 18) {
    // pick the weakest light
    let best = this.flashes[0];
    for (const f of this.flashes) if (f.t / f.dur >= best.t / best.dur) best = f;
    best.light.position.set(x, y, z);
    best.light.color.setHex(color);
    best.light.distance = dist;
    best.t = 0;
    best.dur = dur;
    best.i0 = intensity;
    best.light.intensity = intensity;
  }

  muzzle(x: number, y: number, z: number, size: number) {
    let k = 0;
    for (let i = 0; i < this.muzzleT.length; i++) if (this.muzzleT[i] <= this.muzzleT[k]) k = i;
    const s = this.muzzleSprite[k];
    s.position.set(x, y, z);
    s.scale.setScalar(size * (0.8 + Math.random() * 0.5));
    s.material.rotation = Math.random() * 6.28;
    s.visible = true;
    this.muzzleT[k] = 0.05;
    this.flash(x, y, z, 18 * size, 0.06, 0xffc070, 12);
  }

  tracer(ax: number, ay: number, az: number, bx: number, by: number, bz: number, bright = 1) {
    const i = this.tracerNext;
    this.tracerNext = (i + 1) % this.TR;
    // short streak near the far end for realism
    const dx = bx - ax,
      dy = by - ay,
      dz = bz - az;
    const L = Math.hypot(dx, dy, dz) || 1;
    const s0 = Math.min(L, 1.5) / L;
    this.tracerPos.set([ax + dx * s0, ay + dy * s0, az + dz * s0, bx, by, bz], i * 6);
    this.tracers[i].t = 0.07 * bright;
    this.tracerGeo.attributes.position.needsUpdate = true;
  }

  sparks(x: number, y: number, z: number, nx: number, ny: number, nz: number, n = 8) {
    for (let i = 0; i < n; i++) {
      const s = rand(2, 9);
      this.add.emit(
        x,
        y,
        z,
        (nx + rand(-0.7, 0.7)) * s,
        (ny + rand(-0.2, 0.9)) * s,
        (nz + rand(-0.7, 0.7)) * s,
        rand(0.15, 0.45),
        rand(0.04, 0.08),
        -0.05,
        3,
        2.2,
        1.1,
        1,
        1.4,
        0.3,
        0.05,
        14,
        1.5,
        true,
      );
    }
    this.flash(x + nx * 0.3, y + ny * 0.3, z + nz * 0.3, 6, 0.05, 0xffd090, 6);
  }

  dust(x: number, y: number, z: number, nx: number, ny: number, nz: number, n = 6, dark = false) {
    const c = dark ? 0.25 : 0.62;
    for (let i = 0; i < n; i++) {
      const s = rand(0.4, 2.5);
      this.smoke.emit(x, y, z, (nx + rand(-0.6, 0.6)) * s, (ny + rand(-0.3, 0.8)) * s, (nz + rand(-0.6, 0.6)) * s, rand(0.6, 1.4), rand(0.15, 0.3), 1.2, c, c * 0.95, c * 0.88, 0.55, c, c, c, -0.2, 2.5);
    }
    // chips
    for (let i = 0; i < 4; i++) {
      const s = rand(2, 6);
      this.blood.emit(x, y, z, (nx + rand(-0.8, 0.8)) * s, (ny + rand(0, 1)) * s, (nz + rand(-0.8, 0.8)) * s, rand(0.4, 0.9), 0.05, 0, 0.5, 0.48, 0.44, 1, 0.5, 0.48, 0.44, 12, 0.5, true);
    }
  }

  water(x: number, y: number, z: number, n = 10) {
    for (let i = 0; i < n; i++) {
      const s = rand(1, 4);
      this.blood.emit(x, y, z, rand(-0.4, 0.4) * s, rand(1, 2) * s, rand(-0.4, 0.4) * s, rand(0.4, 0.9), rand(0.06, 0.12), 0.1, 0.75, 0.82, 0.88, 0.8, 0.75, 0.82, 0.88, 12, 0.5);
    }
  }

  /** Blood spray in direction (dx,dy,dz). */
  blood_(x: number, y: number, z: number, dx: number, dy: number, dz: number, amount = 1) {
    const n = Math.round(14 * amount);
    for (let i = 0; i < n; i++) {
      const s = rand(1.5, 6) * (0.6 + amount * 0.4);
      this.blood.emit(
        x,
        y,
        z,
        (dx + rand(-0.5, 0.5)) * s,
        (dy + rand(-0.2, 0.7)) * s,
        (dz + rand(-0.5, 0.5)) * s,
        rand(0.5, 1.1),
        rand(0.05, 0.13),
        0,
        0.35,
        0.01,
        0.01,
        1,
        0.22,
        0.0,
        0.0,
        11,
        0.4,
        true,
      );
    }
    // mist
    for (let i = 0; i < Math.round(4 * amount); i++)
      this.smoke.emit(x, y, z, dx * rand(0.5, 2), dy * rand(0.5, 2) + 0.2, dz * rand(0.5, 2), rand(0.25, 0.5), rand(0.15, 0.3), 1.4, 0.45, 0.02, 0.02, 0.7, 0.3, 0.0, 0.0, 0, 3);
    // splatter decal on the ground behind
    const gx = x + dx * rand(0.6, 1.8),
      gz = z + dz * rand(0.6, 1.8);
    if (Math.random() < 0.7 * amount) this.bloodSplats.add(gx, groundY(gx, gz) + 0.005, gz, 0, 1, 0, rand(0.5, 1.2) * Math.min(1.6, amount));
  }
  bloodPool(x: number, z: number, r = 0.9) {
    const y = groundY(x, z);
    if (y < -1) return;
    this.bloodPools.addGrowing(x, y + 0.006, z, r, 12);
  }
  bloodSplat(x: number, y: number, z: number, nx: number, ny: number, nz: number, size = 0.8) {
    this.bloodSplats.add(x, y, z, nx, ny, nz, size);
  }

  bulletHole(x: number, y: number, z: number, nx: number, ny: number, nz: number) {
    this.holes.add(x, y, z, nx, ny, nz, rand(0.08, 0.13));
  }

  smokePuff(x: number, y: number, z: number, dark: number, size = 0.6, vy = 1.5) {
    const c = 0.6 - dark * 0.5;
    this.smoke.emit(x + rand(-0.2, 0.2), y, z + rand(-0.2, 0.2), rand(-0.3, 0.3), vy * rand(0.7, 1.3), rand(-0.3, 0.3), rand(1.5, 3), size, 1.4, c, c, c, 0.55, c * 0.8, c * 0.8, c * 0.8, -0.3, 0.6);
  }
  firePuff(x: number, y: number, z: number, size = 0.8) {
    this.add.emit(x + rand(-0.3, 0.3), y, z + rand(-0.3, 0.3), rand(-0.3, 0.3), rand(1.5, 3.5), rand(-0.3, 0.3), rand(0.35, 0.8), size * rand(0.7, 1.3), -0.6 * size, 2.6, 1.3, 0.4, 0.85, 1.5, 0.25, 0.02, -1, 1);
  }

  /** Burn mark on a flat surface at height y (Molotov fire). */
  scorchMark(x: number, y: number, z: number, size: number) {
    if (y > -1) this.scorch.add(x, y + 0.004, z, 0, 1, 0, size);
  }
  /** Burst of flames + glass when a bottle shatters. */
  molotovBurst(x: number, y: number, z: number) {
    this.flash(x, y + 0.8, z, 60, 0.5, 0xff8a30, 16);
    for (let i = 0; i < 26; i++) {
      const a = rand(0, 6.28),
        s = rand(1, 4.5);
      this.add.emit(x, y + 0.2, z, Math.cos(a) * s, rand(1.5, 5), Math.sin(a) * s, rand(0.35, 0.8), rand(0.5, 1.1), -0.4, 2.8, 1.4, 0.4, 0.9, 1.5, 0.25, 0.02, -1, 1.2);
    }
    // glass shards
    for (let i = 0; i < 10; i++) {
      const a = rand(0, 6.28),
        s = rand(2, 5);
      this.blood.emit(x, y + 0.1, z, Math.cos(a) * s, rand(1, 4), Math.sin(a) * s, rand(0.4, 0.8), rand(0.03, 0.06), 0, 0.3, 0.55, 0.35, 1, 0.3, 0.55, 0.35, 12, 0.5, true);
    }
  }

  explosion(x: number, y: number, z: number, size = 1) {
    this.flash(x, y + 1.5, z, 260 * size, 0.6, 0xff9a40, 60 * size);
    // fireball
    for (let i = 0; i < 70 * size; i++) {
      const a = rand(0, 6.28),
        e = rand(-0.2, 1.2),
        s = rand(2, 11) * size;
      this.add.emit(x, y + 0.6, z, Math.cos(a) * Math.cos(e) * s, Math.abs(Math.sin(e)) * s + 2, Math.sin(a) * Math.cos(e) * s, rand(0.4, 1.0), rand(1.2, 2.6) * size, 1.5, 3.2, 1.8, 0.6, 1, 1.4, 0.2, 0.02, -1, 2.6);
    }
    // smoke column
    for (let i = 0; i < 40 * size; i++) {
      const a = rand(0, 6.28),
        s = rand(1, 6) * size;
      const c = rand(0.07, 0.18);
      this.smoke.emit(x, y + rand(0.5, 2.5), z, Math.cos(a) * s, rand(2, 7) * size, Math.sin(a) * s, rand(2.5, 5.5), rand(1.5, 3) * size, 2.2, c, c, c, 0.85, c, c, c, -0.6, 0.9);
    }
    // sparks / debris
    for (let i = 0; i < 50 * size; i++) {
      const a = rand(0, 6.28),
        s = rand(6, 22);
      this.add.emit(x, y + 0.8, z, Math.cos(a) * s * 0.7, rand(3, 16), Math.sin(a) * s * 0.7, rand(0.6, 1.6), rand(0.06, 0.12), 0, 3, 2, 0.8, 1, 1.5, 0.3, 0.05, 12, 0.2, true);
      if (i % 2 === 0)
        this.blood.emit(x, y + 0.8, z, Math.cos(a) * s * 0.5, rand(4, 14), Math.sin(a) * s * 0.5, rand(1.2, 2.5), rand(0.08, 0.2), 0, 0.05, 0.05, 0.05, 1, 0.05, 0.05, 0.05, 14, 0.1, true);
    }
    const gy = groundY(x, z);
    if (gy > -1) this.scorch.add(x, gy + 0.004, z, 0, 1, 0, 7 * size);
    this.shake = Math.max(this.shake, size);
  }

  update(dt: number) {
    this.add.update(dt);
    this.smoke.update(dt);
    this.blood.update(dt);
    this.bloodPools.update(dt);
    for (const f of this.flashes) {
      if (f.t >= f.dur) {
        f.light.intensity = 0;
        continue;
      }
      f.t += dt;
      const k = Math.max(0, 1 - f.t / f.dur);
      f.light.intensity = f.i0 * k * k;
    }
    let dirty = false;
    for (let i = 0; i < this.TR; i++) {
      const t = this.tracers[i];
      const v = t.t > 0 ? Math.min(1, t.t / 0.05) : 0;
      if (t.t > 0) t.t -= dt;
      this.tracerCol.set([v * 1.6, v * 1.3, v * 0.7, v * 2.2, v * 1.9, v * 1.2], i * 6);
      dirty = true;
    }
    if (dirty) this.tracerGeo.attributes.color.needsUpdate = true;
    for (let i = 0; i < this.muzzleT.length; i++) {
      if (this.muzzleT[i] > 0) {
        this.muzzleT[i] -= dt;
        if (this.muzzleT[i] <= 0) this.muzzleSprite[i].visible = false;
      }
    }
    this.shake = Math.max(0, this.shake - dt * 1.8);
  }
}
