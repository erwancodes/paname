// Street life that costs nothing on the network: passers-by sitting on benches and café chairs,
// pigeon flocks on the sidewalks, joggers. Seats and flocks come from the deterministic props
// layout and every seed is hashed from a position, so each client draws the same people and birds
// without sending them (seated peds use nk = -1: never broadcast).
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Game } from './game';
import type { Ped } from './peds';
import type { Seat } from '../world/props';
import { HIP_H } from './humans';
import { groundY } from '../world/layout';
import { rand } from '../util';

const SIT_IN = 60; // spawn seated peds inside this radius
const SIT_OUT = 78; // remove them past this one
const MAX_SIT = 16;
const SEAT_UP = 0.54; // pelvis joint above the ground when seated

const FLOCK_IN = 70;
const FLOCK_OUT = 85;
const MAX_BIRDS = 150;
const FLY_TIME = 5;

function hash2(x: number, z: number) {
  let h = Math.imul(Math.round(x * 10) | 0, 73856093) ^ Math.imul(Math.round(z * 10) | 0, 19349663);
  h = Math.imul(h ^ (h >>> 13), 0x5bd1e995);
  return (h ^ (h >>> 15)) >>> 0;
}

interface SeatSlot {
  s: Seat;
  hash: number;
  p: Ped | null;
  freeAt: number;
}

interface Bird {
  x: number;
  y: number;
  z: number;
  yaw: number;
  vx: number;
  vy: number;
  vz: number;
  hopT: number;
  peck: number;
  ph: number;
}
interface Flock {
  x: number;
  z: number;
  y: number;
  hash: number;
  n: number;
  /** 0 = away, 1 = on the ground, 2 = flying off, 3 = gone (waits for respawnAt) */
  state: 0 | 1 | 2 | 3;
  t: number;
  respawnAt: number;
  birds: Bird[];
  slot: number;
}

export class Ambient {
  private time = 0;
  private tick = 0;
  private slots: SeatSlot[] = [];
  private seated = 0;
  private flocks: Flock[] = [];
  private noiseN = 0;
  private joggers = new WeakSet<Ped>();
  private body: THREE.InstancedMesh;
  private wings: THREE.InstancedMesh;
  private free: number[] = [];
  private m = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private e = new THREE.Euler();
  private v = new THREE.Vector3();
  private sc = new THREE.Vector3();
  private dirty = false;
  private readonly sit = (p: Ped, dt: number) => this.sitBrain(p, dt);

  constructor(private g: Game) {
    // seats: about a third of the benches and café chairs have someone on them
    for (const s of g.props.seats) {
      const hash = hash2(s.x, s.z);
      if (hash % 100 < (s.bench ? 35 : 45)) this.slots.push({ s, hash, p: null, freeAt: 0 });
    }
    // pigeons: on the sidewalk in front of some benches
    const seats = g.props.seats;
    for (let i = 0; i + 1 < seats.length; i++) {
      const a = seats[i];
      const b = seats[i + 1];
      if (!a.bench || !b.bench || Math.hypot(a.x - b.x, a.z - b.z) > 1.2) continue;
      i++;
      // beside the bench, a little away from the curb (benches sit 1.6 m from it, facing the street)
      const side = hash2(a.x, a.z) & 1 ? 2.6 : -2.6;
      const x = (a.x + b.x) / 2 + Math.cos(a.yaw) * side - Math.sin(a.yaw) * 0.5;
      const z = (a.z + b.z) / 2 - Math.sin(a.yaw) * side - Math.cos(a.yaw) * 0.5;
      const hash = hash2(x, z);
      if (hash % 100 < 40) this.addFlock(x, z, hash);
    }
    this.noiseN = g.peds.lastNoise.n;

    // pigeon meshes (facing +z): body + head + tail, and the two wings (flapped by scaling x)
    const col = (geo: THREE.BufferGeometry, hex: number) => {
      const c = new THREE.Color(hex).convertSRGBToLinear();
      const n = geo.attributes.position.count;
      const a = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) c.toArray(a, i * 3);
      geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
      return geo;
    };
    const bodyGeo = mergeGeometries([
      col(new THREE.BoxGeometry(0.12, 0.1, 0.22).translate(0, 0.12, 0), 0x9aa2ae),
      col(new THREE.BoxGeometry(0.075, 0.08, 0.08).translate(0, 0.2, 0.11), 0x5d6878),
      col(new THREE.BoxGeometry(0.025, 0.02, 0.04).translate(0, 0.19, 0.17), 0x2b2b2b),
      col(new THREE.BoxGeometry(0.1, 0.02, 0.1).translate(0, 0.13, -0.15), 0x5a6270),
      col(new THREE.BoxGeometry(0.02, 0.08, 0.02).translate(-0.03, 0.04, 0.01), 0xb0605a),
      col(new THREE.BoxGeometry(0.02, 0.08, 0.02).translate(0.03, 0.04, 0.01), 0xb0605a),
    ])!;
    const wingGeo = col(new THREE.BoxGeometry(0.4, 0.015, 0.13).translate(0, 0.155, -0.01), 0x858d99);
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9 });
    this.body = new THREE.InstancedMesh(bodyGeo, mat, MAX_BIRDS);
    this.wings = new THREE.InstancedMesh(wingGeo, mat, MAX_BIRDS);
    for (const im of [this.body, this.wings]) {
      im.name = 'pigeons';
      im.frustumCulled = false;
      im.castShadow = im.receiveShadow = false;
      im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      im.count = MAX_BIRDS;
      g.scene.add(im);
    }
    this.m.makeScale(0, 0, 0);
    for (let i = 0; i < MAX_BIRDS; i++) {
      this.body.setMatrixAt(i, this.m);
      this.wings.setMatrixAt(i, this.m);
      this.free.push(i);
    }
  }

  private addFlock(x: number, z: number, hash: number) {
    const n = 4 + (hash % 6);
    const birds: Bird[] = [];
    for (let k = 0; k < n; k++) birds.push({ x: 0, y: 0, z: 0, yaw: 0, vx: 0, vy: 0, vz: 0, hopT: 0, peck: 0, ph: 0 });
    this.flocks.push({ x, z, y: groundY(x, z), hash, n, state: 0, t: 0, respawnAt: 0, birds, slot: -1 });
  }

  update(dt: number) {
    const g = this.g;
    this.time += dt;
    this.tick -= dt;
    const pl = g.player;
    // a gunshot or a blast since last frame
    const nz = g.peds.lastNoise;
    const noise = nz.n !== this.noiseN;
    this.noiseN = nz.n;
    if (noise) {
      for (const sl of this.slots) if (sl.p && Math.hypot(sl.p.h.x - nz.x, sl.p.h.z - nz.z) < 35) this.release(sl, nz.x, nz.z);
      for (const f of this.flocks) if (f.state === 1 && Math.hypot(f.x - nz.x, f.z - nz.z) < 45) this.scatter(f, nz.x, nz.z);
    }
    if (this.tick <= 0) {
      this.tick = 0.25;
      this.slow(pl.x, pl.z);
    }
    this.updateBirds(dt);
  }

  // ------------------------------------------------------------------ seated passers-by
  private slow(px: number, pz: number) {
    const g = this.g;
    for (const sl of this.slots) {
      const d = Math.hypot(sl.s.x - px, sl.s.z - pz);
      const p = sl.p;
      if (p) {
        if (p.h.dead) {
          // a normal corpse now: peds.ts cleans it up
          p.keep = false;
          p.brain = null;
          p.h.sit = p.h.rest = false;
          sl.p = null;
          sl.freeAt = this.time + 300;
          this.seated--;
        } else if (p.brain !== this.sit) {
          sl.p = null;
          this.seated--;
        } else if (d > SIT_OUT) {
          g.peds.remove(p);
          sl.p = null;
          this.seated--;
        }
      } else if (d < SIT_IN && this.seated < MAX_SIT && this.time >= sl.freeAt && !g.player.near(sl.s.x, sl.s.z, 6)) this.seat(sl);
    }
    // joggers: a few of the fresh walkers run instead
    for (const p of g.peds.list) {
      if (p.proxy || p.brain || p.post || p.role !== 'civ' || p.outfit || p.h.dead || this.joggers.has(p)) continue;
      this.joggers.add(p);
      if (p.state === 'walk' && Math.random() < 0.07) p.walkSpeed = rand(2.8, 3.4);
    }
    // pigeons come and go with the local player
    for (const f of this.flocks) {
      const d = Math.hypot(f.x - px, f.z - pz);
      if (f.state === 0) {
        if (d < FLOCK_IN && this.time >= f.respawnAt) this.land(f);
      } else if (d > FLOCK_OUT) this.dropFlock(f, 0);
      else if (f.state === 3) {
        if (this.time >= f.respawnAt && d > 30) {
          this.dropFlock(f, 0);
          this.land(f);
        }
      } else if (f.state === 1) this.threats(f);
    }
  }

  private seat(sl: SeatSlot) {
    const g = this.g;
    const s = sl.s;
    const p = g.peds.spawn('civ', s.x, s.z, 1 + (sl.hash % 2147483000));
    if (!p) return;
    p.nk = -1;
    p.keep = true;
    p.state = 'idle';
    p.brain = this.sit;
    const h = p.h;
    h.sit = true;
    h.rest = true;
    h.yaw = s.yaw;
    h.speed = 0;
    h.y = s.y + SEAT_UP - HIP_H * h.look.height;
    sl.p = p;
    this.seated++;
  }

  private sitBrain(p: Ped, dt: number) {
    void dt;
    const h = p.h;
    // hurt, or scared by peds.ts (panic / flee): get up and run
    if (p.hp < 100 || p.state === 'flee' || p.state === 'cower') {
      const sl = this.slots.find((s) => s.p === p);
      if (sl) this.release(sl, p.fromX, p.fromZ);
      return;
    }
    h.speed = 0;
  }

  private release(sl: SeatSlot, fx: number, fz: number) {
    const p = sl.p;
    sl.p = null;
    sl.freeAt = this.time + 150;
    this.seated--;
    if (!p) return;
    const h = p.h;
    p.brain = null;
    p.keep = false;
    h.sit = false;
    h.rest = false;
    // stand up in front of the seat
    h.x += Math.sin(h.yaw) * 0.45;
    h.z += Math.cos(h.yaw) * 0.45;
    h.y = groundY(h.x, h.z);
    if (!h.dead) this.g.peds.flee(p, fx, fz, rand(6, 10));
  }

  // ------------------------------------------------------------------ pigeons
  private land(f: Flock) {
    if (this.free.length < f.n) return;
    f.slot = this.free.length - f.n;
    this.free.length = f.slot;
    f.state = 1;
    f.y = groundY(f.x, f.z);
    let h = f.hash;
    for (const b of f.birds) {
      h = Math.imul(h ^ (h >>> 11), 0x2c1b3c6d) >>> 0;
      const a = ((h & 1023) / 1024) * Math.PI * 2;
      const r = 0.25 + ((h >>> 10) & 1023) / 1100;
      b.x = f.x + Math.cos(a) * r;
      b.z = f.z + Math.sin(a) * r;
      b.y = f.y;
      b.yaw = ((h >>> 20) & 1023) / 163;
      b.vx = b.vy = b.vz = 0;
      b.hopT = rand(0.5, 4);
      b.peck = 0;
      b.ph = rand(0, 6);
    }
    this.dirty = true;
  }

  /** Frees the flock's instance slots (state 0 = away, 3 = flew off). */
  private dropFlock(f: Flock, state: 0 | 3) {
    if (f.slot >= 0) {
      this.m.makeScale(0, 0, 0);
      for (let k = 0; k < f.n; k++) {
        this.body.setMatrixAt(f.slot + k, this.m);
        this.wings.setMatrixAt(f.slot + k, this.m);
        this.free.push(f.slot + k);
      }
      f.slot = -1;
      this.dirty = true;
    }
    f.state = state;
  }

  private threats(f: Flock) {
    const g = this.g;
    const pl = g.player;
    const ps = pl.inCar ? Math.abs(pl.inCar.speed) : pl.h.speed;
    const r = pl.inCar ? 7 : ps > 3.5 ? 6 : 3.5;
    if (Math.hypot(pl.x - f.x, pl.z - f.z) < r) return this.scatter(f, pl.x, pl.z);
    for (const v of g.vehicles.list) {
      if (Math.abs(v.x - f.x) > 6 || Math.abs(v.z - f.z) > 6) continue;
      if (Math.abs(v.speed) > 2) return this.scatter(f, v.x, v.z);
    }
    for (const r of g.net.remotes.values()) if (!r.h.dead && Math.hypot(r.h.x - f.x, r.h.z - f.z) < 3.5) return this.scatter(f, r.h.x, r.h.z);
  }

  private scatter(f: Flock, fx: number, fz: number) {
    f.state = 2;
    f.t = 0;
    for (const b of f.birds) {
      let dx = b.x - fx,
        dz = b.z - fz;
      const d = Math.hypot(dx, dz) || 1;
      dx /= d;
      dz /= d;
      const sp = rand(3, 5);
      const a = rand(-0.7, 0.7);
      const c = Math.cos(a),
        s = Math.sin(a);
      b.vx = (dx * c - dz * s) * sp;
      b.vz = (dx * s + dz * c) * sp;
      b.vy = rand(3, 4.5);
      b.yaw = Math.atan2(b.vx, b.vz);
    }
  }

  private updateBirds(dt: number) {
    let moved = this.dirty;
    this.dirty = false;
    for (const f of this.flocks) {
      if (f.slot < 0 || (f.state !== 1 && f.state !== 2)) continue;
      moved = true;
      if (f.state === 2) {
        f.t += dt;
        if (f.t > FLY_TIME) {
          this.dropFlock(f, 3);
          f.respawnAt = this.time + rand(45, 90);
          continue;
        }
      }
      for (let k = 0; k < f.n; k++) {
        const b = f.birds[k];
        let pitch = 0;
        let flap = 0.42;
        let lift = 0;
        if (f.state === 1) {
          // peck around, hop now and then
          b.hopT -= dt;
          if (b.hopT <= 0) {
            b.hopT = rand(1, 5);
            const a = b.yaw + rand(-1.2, 1.2);
            b.yaw = a;
            const st = rand(0.1, 0.35);
            const nx = b.x + Math.sin(a) * st,
              nz = b.z + Math.cos(a) * st;
            if (Math.hypot(nx - f.x, nz - f.z) < 1.3) {
              b.x = nx;
              b.z = nz;
            }
            b.peck = 0.25;
          }
          b.ph += dt * 7;
          pitch = Math.max(0, Math.sin(b.ph)) * 0.5;
          if (b.peck > 0) {
            b.peck -= dt;
            lift = Math.sin((b.peck / 0.25) * Math.PI) * 0.05;
          }
        } else {
          // fly off: climb, speed up, flap
          b.vy = Math.max(0.6, b.vy - dt * 0.8);
          b.vx *= 1 + dt * 0.4;
          b.vz *= 1 + dt * 0.4;
          b.x += b.vx * dt;
          b.y += b.vy * dt;
          b.z += b.vz * dt;
          b.ph += dt * 32;
          flap = 0.65 + 0.35 * Math.sin(b.ph);
          pitch = -0.25;
        }
        this.e.set(pitch, b.yaw, 0, 'YXZ');
        this.q.setFromEuler(this.e);
        this.m.compose(this.v.set(b.x, b.y + lift, b.z), this.q, this.sc.set(1, 1, 1));
        this.body.setMatrixAt(f.slot + k, this.m);
        this.m.compose(this.v, this.q, this.sc.set(flap, 1, 1));
        this.wings.setMatrixAt(f.slot + k, this.m);
      }
    }
    if (moved) {
      this.body.instanceMatrix.needsUpdate = true;
      this.wings.instanceMatrix.needsUpdate = true;
    }
  }
}
