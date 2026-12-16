// Wanted level, cop cars, foot cops, helicopter.
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { lineClear } from '../world/colliders';
import { groundY, SPAWNS } from '../world/layout';
import { clamp, damp, dampAngle, rand, raySphere } from '../util';
import { planFrom, type CarAI } from './traffic';
import type { Game } from './game';
import type { Vehicle } from './vehicles';
import type { Ped } from './peds';

const STARS = [1, 4, 9, 16, 26];
const CARS_FOR = [0, 1, 2, 4, 5, 6];
const FOOT_FOR = [0, 1, 2, 4, 6, 8];
const VO = new THREE.Vector3(),
  VD = new THREE.Vector3(),
  VC = new THREE.Vector3();

interface Heli {
  root: THREE.Object3D;
  rotor: THREE.Object3D | null;
  tail: THREE.Object3D | null;
  light: THREE.SpotLight;
  target: THREE.Object3D;
  beam: THREE.Mesh;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  yaw: number;
  hp: number;
  ang: number;
  fireCD: number;
  leaving: boolean;
  crashing: boolean;
  spin: number;
  life: number;
  engine: { setRpm(r: number): void; setThrottle(t: number): void; setPosition(p: { x: number; y: number; z: number }): void; setVolume(v: number): void; dispose(): void } | null;
}

let heliProto: THREE.Object3D | null = null;
export async function loadHeli() {
  try {
    const gl = await new GLTFLoader().loadAsync('/models/helicopter.glb');
    heliProto = gl.scene;
    heliProto.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) {
        m.castShadow = true;
        m.receiveShadow = false;
      }
    });
  } catch (e) {
    console.warn('helicopter model failed', e);
  }
}

export class Police {
  heat = 0;
  stars = 0;
  lostT = 0;
  seen = false;
  /** blinking stars while the player is hidden */
  hidden = false;
  heli: Heli | null = null;
  private arrestT = 0;
  private arrestTouched = false;
  private checkT = 0;
  private spawnT = 0;
  private noiseCD = 0;
  constructor(private g: Game) {}

  get copCars() {
    return this.g.vehicles.list.filter((v) => v.driver === 'cop');
  }

  crime(amount: number, x: number, z: number) {
    if (this.g.player.dead) return;
    const before = this.stars;
    this.heat = Math.min(40, this.heat + amount);
    this.lostT = 0;
    this.updateStars();
    if (this.stars > before) {
      this.g.audio.wantedUp();
      this.g.hud.starsFlash();
    }
    void x;
    void z;
  }

  /** Raise the wanted level to at least n stars (robberies). No-op when already there. */
  wanted(n: number) {
    n = Math.max(1, Math.min(5, Math.round(n)));
    if (this.stars >= n || this.g.player.dead) return;
    const before = this.stars;
    this.heat = Math.min(40, Math.max(this.heat, STARS[n - 1]));
    this.lostT = 0;
    this.updateStars();
    if (this.stars > before) {
      this.g.audio.wantedUp();
      this.g.hud.starsFlash();
    }
  }

  /** A gunshot was heard at x,z: cops nearby turn it into a crime. */
  heard(x: number, z: number) {
    if (this.noiseCD > 0) return;
    for (const p of this.g.peds.list) {
      if (p.role !== 'cop' || p.h.dead) continue;
      if ((p.x - x) ** 2 + (p.z - z) ** 2 < 45 * 45) {
        this.noiseCD = 1.5;
        this.crime(1, x, z);
        return;
      }
    }
    for (const v of this.g.vehicles.list) {
      if (v.kind !== 'police' || v.dead || v === this.g.player.inCar) continue;
      if ((v.x - x) ** 2 + (v.z - z) ** 2 < 45 * 45) {
        this.noiseCD = 1.5;
        this.crime(1, x, z);
        return;
      }
    }
  }

  private updateStars() {
    let s = 0;
    for (const t of STARS) if (this.heat >= t) s++;
    this.stars = s;
  }

  clear() {
    const had = this.stars > 0;
    this.heat = 0;
    this.stars = 0;
    this.lostT = 0;
    this.arrestT = 0;
    for (const v of this.g.vehicles.list) {
      if (v.driver === 'cop') {
        v.siren = false;
        v.driver = 'ai';
        const ai = v.ai as CarAI | null;
        if (ai) {
          ai.mode = 'drive';
          planFrom(v, ai);
        }
      }
    }
    for (const p of this.g.peds.list) if (p.role === 'cop' && !p.proxy && !p.target) p.hostile = false;
    if (this.heli) this.heli.leaving = true;
    return had;
  }

  arrestProgress(dt: number) {
    if (this.g.player.dead || this.g.player.busted) return;
    this.arrestTouched = true;
    this.arrestT += dt;
    if (this.arrestT > 1.6) {
      this.arrestT = 0;
      this.g.player.arrest();
    }
  }
  get arrest01() {
    return clamp(this.arrestT / 1.6, 0, 1);
  }

  update(dt: number) {
    const g = this.g;
    const pl = g.player;
    this.noiseCD -= dt;
    if (!this.arrestTouched) this.arrestT = Math.max(0, this.arrestT - dt * 2);
    this.arrestTouched = false;
    // ---- line of sight / evasion
    this.checkT -= dt;
    if (this.checkT <= 0) {
      this.checkT = 0.25;
      if (this.stars > 0) {
        this.seen = this.anyoneSees();
        if (this.seen) this.lostT = 0;
        else this.lostT += 0.25;
        this.hidden = !this.seen;
        const need = 10 + 4 * this.stars;
        if (this.lostT > need && !pl.dead) {
          this.clear();
          g.audio.wantedLost();
          g.hud.note('Vous avez semé la police.');
        }
      } else this.hidden = false;
    }
    // ---- spawning
    this.spawnT -= dt;
    if (this.spawnT <= 0) {
      this.spawnT = 1.2;
      if (this.stars > 0 && !pl.dead && !pl.busted) this.spawnUnits();
    }
    // ---- drive cop cars
    for (const v of g.vehicles.list) {
      if (v.driver !== 'cop') continue;
      const ai = v.ai as CarAI | null;
      if (!ai) continue;
      if (this.stars === 0) {
        g.traffic.drive(v, ai, dt);
        continue;
      }
      v.siren = true;
      v.lightsOn = true;
      ai.tx = pl.x;
      ai.tz = pl.z;
      const d = Math.hypot(v.x - pl.x, v.z - pl.z);
      g.traffic.drive(v, ai, dt, { goal: true, ignoreLights: true, speedK: 1.55, ram: pl.inCar && d < 45 ? pl.inCar : null });
      // close to a player on foot (or a stopped player car): get out
      const plStopped = !pl.inCar || Math.abs(pl.inCar.speed) < 1.5;
      if (d < (pl.inCar ? 11 : 15) && plStopped && Math.abs(v.speed) < 6) this.deploy(v);
      else if (d < 40 && ai.stuckT > 3) this.deploy(v);
    }
    this.updateHeli(dt);
  }

  private anyoneSees() {
    const g = this.g;
    const pl = g.player;
    const px = pl.x,
      py = pl.y + 1.2,
      pz = pl.z;
    let checks = 0;
    for (const p of g.peds.list) {
      if (p.role !== 'cop' || p.h.dead) continue;
      const d2 = (p.x - px) ** 2 + (p.z - pz) ** 2;
      if (d2 > 70 * 70) continue;
      if (d2 < 12 * 12) return true;
      if (checks++ > 6) break;
      if (lineClear(p.h.x, p.h.y + 1.6, p.h.z, px, py, pz)) return true;
    }
    for (const v of g.vehicles.list) {
      if (v.driver !== 'cop') continue;
      const d2 = (v.x - px) ** 2 + (v.z - pz) ** 2;
      if (d2 > 70 * 70) continue;
      if (d2 < 15 * 15) return true;
      if (checks++ > 12) break;
      if (lineClear(v.x, v.y + 1.4, v.z, px, py, pz)) return true;
    }
    const h = this.heli;
    if (h && !h.leaving && !h.crashing) {
      const d2 = (h.x - px) ** 2 + (h.z - pz) ** 2;
      if (d2 < 120 * 120 && lineClear(h.x, h.y - 1, h.z, px, py, pz)) return true;
    }
    return false;
  }

  private spawnUnits() {
    const g = this.g;
    const pl = g.player;
    const s = this.stars;
    const cars = this.copCars.length;
    if (cars < CARS_FOR[s]) {
      const sp = g.traffic.findSpawn(pl.x, pl.z, 110, 190, 20);
      if (sp) {
        const v = g.traffic.spawnCar('police', sp.e, sp.s, sp.k, 'cop');
        v.siren = true;
        v.lightsOn = true;
      }
    }
    let foot = 0;
    for (const p of g.peds.list) if (p.role === 'cop' && !p.h.dead && p.hostile && !p.proxy) foot++;
    if (foot < Math.min(FOOT_FOR[s], 3) && Math.random() < 0.35) {
      const pt = g.peds.randomSidewalkPoint(pl.x, pl.z, 55, 95);
      if (pt) {
        const p = g.peds.spawn('cop', pt.x, pt.z);
        if (p) p.hostile = s >= 2;
      }
    }
    if (s >= 4 && !this.heli) this.spawnHeli();
  }

  private deploy(v: Vehicle) {
    const g = this.g;
    let foot = 0;
    for (const p of g.peds.list) if (p.role === 'cop' && !p.h.dead && !p.proxy) foot++;
    v.driver = 'none';
    v.inThrottle = 0;
    v.inSteer = 0;
    v.inBrake = 1;
    v.handbrake = true;
    v.ai = null;
    if (foot >= 10) return;
    const T = { x: 0, z: 0 };
    for (const side of [1, -1]) {
      v.doorPos(T, side);
      const p = g.peds.spawn('cop', T.x, T.z);
      if (!p) continue;
      p.hostile = this.stars >= 2;
      p.car = v;
      p.state = 'chase';
      p.h.yaw = v.h;
      g.audio.doorOpen({ x: T.x, y: 1, z: T.z });
    }
  }

  // ------------------------------------------------------------------ helicopter
  private spawnHeli() {
    const g = this.g;
    const pl = g.player;
    const { root, rotor, tail } = this.makeHeliRoot();
    const light = new THREE.SpotLight(0xf4f8ff, 0, 160, 0.2, 0.5, 1.1);
    light.castShadow = false;
    const target = new THREE.Object3D();
    const sl = root.getObjectByName('Searchlight');
    const lp = sl ? sl.position : new THREE.Vector3(0, 0.5, 3.4);
    light.position.copy(lp);
    root.add(light);
    g.scene.add(target);
    light.target = target;
    // visible light cone
    const beamGeo = new THREE.ConeGeometry(4.5, 40, 16, 1, true);
    beamGeo.translate(0, -20, 0);
    const beam = new THREE.Mesh(
      beamGeo,
      new THREE.MeshBasicMaterial({ color: 0xdfe8ff, transparent: true, opacity: 0.0, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide }),
    );
    beam.position.copy(lp);
    root.add(beam);
    const a = Math.random() * Math.PI * 2;
    const x = pl.x + Math.cos(a) * 260,
      z = pl.z + Math.sin(a) * 260;
    root.position.set(x, 70, z);
    g.scene.add(root);
    let engine: Heli['engine'] = null;
    if (g.audio.ready) {
      engine = g.audio.createEngine('heli');
      engine.setRpm(0.8);
      engine.setThrottle(0.7);
    }
    this.heli = { root, rotor, tail, light, target, beam, x, y: 70, z, vx: 0, vy: 0, vz: 0, yaw: 0, hp: 600, ang: a, fireCD: 3, leaving: false, crashing: false, spin: 0, life: 0, engine };
    g.hud.note('Hélicoptère de police en approche !');
  }

  /** The helicopter model (also drawn for another player's helicopter). */
  makeHeliRoot() {
    const root = heliProto ? heliProto.clone(true) : this.fallbackHeli();
    const rotor = root.getObjectByName('Rotor') ?? null;
    const tail = root.getObjectByName('TailRotor') ?? null;
    return { root, rotor, tail };
  }

  private fallbackHeli() {
    const g = new THREE.Group();
    const m = new THREE.Mesh(new THREE.BoxGeometry(2.2, 2, 6), new THREE.MeshStandardMaterial({ color: 0x1f2a44 }));
    m.position.y = 1.5;
    g.add(m);
    const r = new THREE.Mesh(new THREE.BoxGeometry(11, 0.08, 0.3), new THREE.MeshStandardMaterial({ color: 0x111111 }));
    r.name = 'Rotor';
    r.position.y = 3.6;
    g.add(r);
    return g;
  }

  /** Nearest helicopter on a ray: ours, or one another player's game flies (then sync.rayOwner is set). */
  heliRay(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, maxT: number) {
    const h = this.heli;
    let best = -1;
    if (h && !(h.hp <= 0 && !h.crashing)) {
      VO.set(ox, oy, oz);
      VD.set(dx, dy, dz);
      VC.set(h.x, h.y + 1.5, h.z);
      const t = raySphere(VO, VD, VC, 3.4);
      if (t >= 0 && t < maxT) best = t;
    }
    const st = this.g.sync.heliRay(ox, oy, oz, dx, dy, dz, best >= 0 ? best : maxT);
    return st >= 0 ? st : best;
  }

  /** A bullet hit the helicopter the last heliRay found. */
  heliHit(dmg: number, byPlayer: boolean) {
    const o = this.g.sync.rayOwner;
    if (o) {
      if (byPlayer) this.g.sync.hitHeli(o, dmg);
    } else this.heliDamage(dmg, byPlayer);
  }

  heliDamage(dmg: number, byPlayer: boolean) {
    const h = this.heli;
    if (!h || h.crashing) return;
    h.hp -= dmg;
    if (h.hp <= 0) {
      h.crashing = true;
      h.spin = 0;
      this.g.fx.explosion(h.x, h.y + 1, h.z, 0.8);
      this.g.audio.explosion({ x: h.x, y: h.y, z: h.z }, 0.8);
      if (byPlayer) {
        this.crime(5, h.x, h.z);
        this.g.hud.note('Hélicoptère abattu !');
        this.g.stats.helis++;
      }
    }
  }

  private updateHeli(dt: number) {
    const g = this.g;
    const h = this.heli;
    if (!h) return;
    const pl = g.player;
    h.life += dt;
    if (h.rotor) h.rotor.rotation.y += dt * (h.crashing ? 18 : 32);
    if (h.tail) h.tail.rotation.x += dt * 50;
    if (this.stars < 4 && !h.crashing) h.leaving = true;
    let tx: number, ty: number, tz: number;
    if (h.crashing) {
      h.spin += dt * 4;
      h.yaw += h.spin * dt * 2;
      h.vy -= 12 * dt;
      h.x += h.vx * dt;
      h.z += h.vz * dt;
      h.y += h.vy * dt;
      if (Math.random() < dt * 30) g.fx.smokePuff(h.x, h.y + 1.5, h.z, 1, 1.6, 1);
      if (Math.random() < dt * 20) g.fx.firePuff(h.x, h.y + 1.5, h.z, 1.2);
      const gy = groundY(h.x, h.z);
      if (h.y < gy + 1) {
        g.explode(h.x, gy + 1, h.z, 2.2, true);
        this.removeHeli();
        return;
      }
    } else {
      if (h.leaving) {
        const dx = h.x - pl.x,
          dz = h.z - pl.z;
        const l = Math.hypot(dx, dz) || 1;
        tx = h.x + (dx / l) * 40;
        tz = h.z + (dz / l) * 40;
        ty = h.y + 4;
        if (l > 380) {
          this.removeHeli();
          return;
        }
      } else {
        h.ang += dt * 0.18;
        const r = 26;
        tx = pl.x + Math.cos(h.ang) * r;
        tz = pl.z + Math.sin(h.ang) * r;
        ty = Math.max(groundY(pl.x, pl.z), 0) + 38;
      }
      // acceleration-limited approach
      const ax = clamp((tx - h.x) * 0.6 - h.vx, -10, 10),
        az = clamp((tz - h.z) * 0.6 - h.vz, -10, 10);
      h.vx += ax * dt * 1.2;
      h.vz += az * dt * 1.2;
      const sp = Math.hypot(h.vx, h.vz);
      if (sp > 34) {
        h.vx *= 34 / sp;
        h.vz *= 34 / sp;
      }
      h.y = damp(h.y, ty, 0.8, dt);
      h.x += h.vx * dt;
      h.z += h.vz * dt;
      // face the player (to shine and shoot)
      const fyaw = Math.atan2(pl.x - h.x, pl.z - h.z);
      h.yaw = dampAngle(h.yaw, h.leaving ? Math.atan2(h.vx, h.vz) : fyaw, 1.2, dt);
      // sniper
      h.fireCD -= dt;
      if (!h.leaving && !pl.dead && h.fireCD <= 0) {
        h.fireCD = rand(1.1, 2.0);
        const mx = h.x + Math.sin(h.yaw) * 2.5,
          my = h.y + 0.3,
          mz = h.z + Math.cos(h.yaw) * 2.5;
        if (lineClear(mx, my, mz, pl.x, pl.y + 1.2, pl.z)) {
          const d = Math.hypot(pl.x - mx, pl.y + 1 - my, pl.z - mz);
          const err = 0.012 + clamp(pl.speed / 10, 0, 1) * 0.03 + (Math.random() < 0.55 ? 0.05 : 0);
          let dx = (pl.x - mx) / d + rand(-err, err),
            dy = (pl.y + 1.1 - my) / d + rand(-err, err),
            dz = (pl.z - mz) / d + rand(-err, err);
          const l = Math.hypot(dx, dy, dz);
          dx /= l;
          dy /= l;
          dz /= l;
          VC.set(mx, my, mz);
          g.weapons.shoot(mx, my, mz, dx, dy, dz, 150, 16, false, null, VC);
          g.audio.gunshot('pistol', VC, false);
          g.fx.muzzle(mx, my, mz, 1.2);
        }
      }
    }
    // visuals
    const fwdA = h.vx * Math.sin(h.yaw) + h.vz * Math.cos(h.yaw);
    const sideA = h.vx * -Math.cos(h.yaw) + h.vz * Math.sin(h.yaw);
    h.root.position.set(h.x, h.y, h.z);
    h.root.rotation.set(0, 0, 0);
    h.root.rotateY(h.yaw);
    h.root.rotateX(clamp(fwdA * 0.012, -0.3, 0.3));
    h.root.rotateZ(clamp(-sideA * 0.012, -0.3, 0.3));
    h.target.position.set(pl.x, pl.y + 0.5, pl.z);
    const night = g.env.night;
    h.light.intensity = h.crashing ? 0 : 1500 * (0.2 + night * 0.8);
    // beam cone aims at the player
    const bm = h.beam;
    bm.visible = !h.crashing && night > 0.2;
    if (bm.visible) {
      const wp = new THREE.Vector3();
      bm.getWorldPosition(wp);
      const dir = new THREE.Vector3(pl.x - wp.x, pl.y - wp.y, pl.z - wp.z);
      const len = dir.length();
      bm.scale.set(1, len / 40, 1);
      const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, -1, 0), dir.normalize());
      const pq = new THREE.Quaternion();
      h.root.getWorldQuaternion(pq);
      bm.quaternion.copy(pq.invert().multiply(q));
      (bm.material as THREE.MeshBasicMaterial).opacity = 0.05 * night;
    }
    if (h.engine) {
      h.engine.setPosition({ x: h.x, y: h.y, z: h.z });
      h.engine.setVolume(1);
    }
  }

  private removeHeli() {
    const h = this.heli;
    if (!h) return;
    this.g.scene.remove(h.root);
    this.g.scene.remove(h.target);
    h.engine?.dispose();
    this.heli = null;
  }

  /** Explosion reaching the helicopter. */
  blast(x: number, y: number, z: number, r: number, byPlayer: boolean) {
    const h = this.heli;
    if (!h || h.crashing) return;
    const d = Math.hypot(h.x - x, h.y + 1.5 - y, h.z - z);
    if (d < r + 3) this.heliDamage(700 * (1 - d / (r + 3)) + 200, byPlayer);
  }

  /** Where the player respawns after an arrest. */
  station() {
    return SPAWNS.police;
  }

  footCops(): Ped[] {
    return this.g.peds.list.filter((p) => p.role === 'cop' && !p.h.dead && !p.proxy);
  }
}
