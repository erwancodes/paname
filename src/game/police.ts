// Wanted level, cop cars and their crews, foot cops, roadblocks, SWAT, helicopter.
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { lineClear } from '../world/colliders';
import { groundY, SPAWNS, NODES, nearestEdge, edgeHeading } from '../world/layout';
import { clamp, damp, dampAngle, rand, raySphere } from '../util';
import { newAI, planFrom, type CarAI } from './traffic';
import { OUTFIT } from './humans';
import type { Game } from './game';
import type { Vehicle } from './vehicles';
import type { Ped } from './peds';

const STARS = [1, 4, 9, 16, 26];
/** patrol cars (driving, or parked with their crew out) per wanted level */
const CARS_FOR = [0, 1, 2, 4, 5, 6];
const FOOT_FOR = [0, 1, 2, 4, 6, 8];
/** live cops we simulate, every kind (foot, crews, roadblocks, SWAT) */
const MAX_COPS = 16;
/** a crew runs back to its car when the player drives this far away */
const RECALL_D = 35;
/** crewless police cars vanish beyond this distance */
const ABANDON_D = 150;
/** SWAT weapon: assault rifle */
const SWAT_GUN = 6;
const VO = new THREE.Vector3(),
  VD = new THREE.Vector3(),
  VC = new THREE.Vector3();
// helicopter beam temps
const BW = new THREE.Vector3(),
  BD = new THREE.Vector3(),
  BQ = new THREE.Quaternion(),
  BQ2 = new THREE.Quaternion(),
  DOWN = new THREE.Vector3(0, -1, 0);
const T = { x: 0, z: 0 };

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

/** A police car / SWAT van we drive, with its crew while they are out on foot. */
interface Unit {
  v: Vehicle;
  /** crew out on foot (the car stays parked meanwhile) */
  cops: Ped[];
  /** crew told to get back in */
  recall: boolean;
  recallT: number;
  /** crew members already back in */
  aboard: number;
  swat: boolean;
  /** own stuck sampling (traffic.drive resets its timer when it starts reversing) */
  sampT: number;
  sx: number;
  sz: number;
  stuckN: number;
  /** player on foot: time spent close by, closest approach and seconds without getting closer */
  nearT: number;
  bestD: number;
  bpx: number;
  bpz: number;
  progT: number;
  /** stop this far from a player on foot */
  arrive: number;
  /** search goal while the player is out of sight */
  sgx: number;
  sgz: number;
  sgT: number;
  /** no room for more cops: keep chasing a while before trying again */
  waitT: number;
}

/** Two cars across the road ahead of the player, cops behind them. */
interface Block {
  cars: Vehicle[];
  cops: Ped[];
  x: number;
  z: number;
  /** player travel direction when it was set up */
  dx: number;
  dz: number;
  done: boolean;
}
interface Post {
  x: number;
  z: number;
  b: Block;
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
  /** where the police last saw the player (or the last crime): searching cops and cars go there */
  lkX = 0;
  lkZ = 0;
  private arrestT = 0;
  private arrestTouched = false;
  private checkT = 0;
  private spawnT = 0;
  private noiseCD = 0;
  private maintT = 0;
  private swatCD = 0;
  private blockCD = 0;
  private units: Unit[] = [];
  private byCar = new WeakMap<Vehicle, Unit>();
  private blocks: Block[] = [];
  private posts = new WeakMap<Ped, Post>();
  constructor(private g: Game) {}

  get copCars() {
    return this.g.vehicles.list.filter((v) => v.driver === 'cop');
  }

  /** Out of sight for a while: cars and cops comb the area around (lkX, lkZ). */
  get searching() {
    return this.stars > 0 && !this.seen && this.lostT > 2;
  }

  crime(amount: number, x: number, z: number) {
    if (this.g.player.dead) return;
    const before = this.stars;
    this.heat = Math.min(40, this.heat + amount);
    this.lostT = 0;
    this.lkX = x;
    this.lkZ = z;
    this.updateStars();
    if (this.stars > before) {
      this.g.audio.wantedUp();
      this.g.hud.starsFlash();
    }
  }

  /** Raise the wanted level to at least n stars (robberies). No-op when already there. */
  wanted(n: number) {
    n = Math.max(1, Math.min(5, Math.round(n)));
    if (this.stars >= n || this.g.player.dead) return;
    const before = this.stars;
    this.heat = Math.min(40, Math.max(this.heat, STARS[n - 1]));
    this.lostT = 0;
    this.lkX = this.g.player.x;
    this.lkZ = this.g.player.z;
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
    this.seen = false;
    // crews out on foot walk back to their cars, the cars rejoin the traffic
    for (const u of this.units) if (u.cops.length) u.recall = true;
    for (const v of this.g.vehicles.list) {
      if (v.driver !== 'cop' || v.proxyOf) continue;
      v.siren = false;
      v.driver = 'ai';
      let ai = v.ai as CarAI | null;
      if (!ai) v.ai = ai = newAI();
      ai.mode = 'drive';
      planFrom(v, ai);
    }
    for (const b of this.blocks) b.done = true;
    for (const p of this.g.peds.list) if (p.role === 'cop' && !p.proxy && !p.target && !p.brain) p.hostile = false;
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

  /** Car this cop must get back into (its crew was called back), or null. */
  recall(p: Ped): Vehicle | null {
    const v = p.car;
    if (!v) return null;
    const u = this.byCar.get(v);
    return u && u.recall && u.v.driver === 'none' ? v : null;
  }

  /** Roadblock cop: the spot it holds while the player is still away (null = free to move). */
  guard(p: Ped): { x: number; z: number } | null {
    const o = this.posts.get(p);
    return o && !o.b.done ? o : null;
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
        if (this.seen) {
          this.lostT = 0;
          this.lkX = pl.x;
          this.lkZ = pl.z;
        } else this.lostT += 0.25;
        this.hidden = !this.seen;
        const need = 10 + 4 * this.stars;
        if (this.lostT > need && !pl.dead) {
          this.clear();
          g.audio.wantedLost();
          g.hud.note('Vous avez semé la police.');
        }
      } else {
        this.hidden = false;
        this.seen = false;
      }
    }
    // ---- spawning
    this.spawnT -= dt;
    this.swatCD -= dt;
    this.blockCD -= dt;
    if (this.spawnT <= 0) {
      this.spawnT = 1.2;
      if (this.stars > 0 && !pl.dead && !pl.busted) this.spawnUnits();
    }
    this.maintT -= dt;
    if (this.maintT <= 0) {
      this.maintT = 0.5;
      this.maintain();
    }
    // ---- cop cars (any spawned elsewhere join in)
    for (const v of g.vehicles.list) if (v.driver === 'cop' && !v.proxyOf && v.ai && !this.byCar.has(v)) this.addUnit(v, false);
    for (let i = this.units.length - 1; i >= 0; i--) if (!this.updateUnit(this.units[i], dt)) this.dropUnit(i);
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

  /** Live cops we simulate (foot, crews, roadblocks, SWAT). */
  private liveCops() {
    let n = 0;
    for (const p of this.g.peds.list) if (p.role === 'cop' && !p.h.dead && !p.proxy && !p.brain) n++;
    return n;
  }

  private spawnUnits() {
    const g = this.g;
    const pl = g.player;
    const s = this.stars;
    // patrol cars: driving ones plus parked ones whose crew is out
    let cars = 0,
      swat = false;
    for (const u of this.units) {
      if (u.swat) swat = true;
      else if (u.v.driver === 'cop' || u.cops.length || u.aboard) cars++;
    }
    let live = this.liveCops();
    if (cars < CARS_FOR[s]) {
      const sp = g.traffic.findSpawn(pl.x, pl.z, 110, 190, 20);
      if (sp) {
        const v = g.traffic.spawnCar('police', sp.e, sp.s, sp.k, 'cop');
        v.siren = true;
        v.lightsOn = true;
        this.addUnit(v, false);
      }
    }
    // foot patrols (no car, no roadblock)
    let foot = 0;
    for (const p of g.peds.list) if (p.role === 'cop' && !p.h.dead && !p.proxy && !p.brain && !p.car && !p.target && !this.posts.has(p)) foot++;
    if (foot < Math.min(FOOT_FOR[s], 3) && live < MAX_COPS && Math.random() < 0.35) {
      const pt = g.peds.randomSidewalkPoint(pl.x, pl.z, 55, 95);
      if (pt) {
        const p = g.peds.spawn('cop', pt.x, pt.z);
        if (p) {
          p.hostile = s >= 2;
          live++;
        }
      }
    }
    if (s >= 3 && this.blockCD <= 0) this.tryRoadblock();
    if (s >= 4 && !swat && this.swatCD <= 0) this.spawnSwat();
    if (s >= 4 && !this.heli) this.spawnHeli();
  }

  // ------------------------------------------------------------------ cars and crews
  private addUnit(v: Vehicle, swat: boolean) {
    const u: Unit = {
      v,
      cops: [],
      recall: false,
      recallT: 0,
      aboard: 0,
      swat,
      sampT: 1,
      sx: v.x,
      sz: v.z,
      stuckN: 0,
      nearT: 0,
      bestD: 1e9,
      bpx: 0,
      bpz: 0,
      progT: 0,
      arrive: rand(6, 11),
      sgx: v.x,
      sgz: v.z,
      sgT: 0,
      waitT: 0,
    };
    this.units.push(u);
    this.byCar.set(v, u);
    return u;
  }

  private dropUnit(i: number) {
    const u = this.units[i];
    for (const p of u.cops) if (p.car === u.v) p.car = null;
    this.byCar.delete(u.v);
    this.units.splice(i, 1);
  }

  /** Returns false when the vehicle is no longer ours to run (stolen, wrecked, back in traffic). */
  private updateUnit(u: Unit, dt: number) {
    const g = this.g;
    const pl = g.player;
    const v = u.v;
    if (v.dead || v.proxyOf || (v.driver !== 'cop' && v.driver !== 'none')) return false;
    for (let i = u.cops.length - 1; i >= 0; i--) {
      const p = u.cops[i];
      if (p.h.dead || p.car !== v) u.cops.splice(i, 1);
    }
    if (v.driver === 'none') return this.updateCrew(u, dt);
    let ai = v.ai as CarAI | null;
    if (!ai) {
      v.ai = ai = newAI();
      planFrom(v, ai);
    }
    if (this.stars === 0) {
      v.siren = false;
      g.traffic.drive(v, ai, dt);
      return true;
    }
    v.siren = true;
    v.lightsOn = true;
    const pc = pl.inCar;
    const d = Math.hypot(v.x - pl.x, v.z - pl.z);
    // own stuck / progress sampling, once a second
    u.sampT -= dt;
    if (u.sampT <= 0) {
      u.sampT = 1;
      u.stuckN = Math.hypot(v.x - u.sx, v.z - u.sz) < 2.5 ? u.stuckN + 1 : 0;
      u.sx = v.x;
      u.sz = v.z;
      if (d < u.bestD - 3 || Math.hypot(pl.x - u.bpx, pl.z - u.bpz) > 15) {
        u.bestD = d;
        u.bpx = pl.x;
        u.bpz = pl.z;
        u.progT = 0;
      } else u.progT++;
    }
    u.nearT = !pc && d < 30 ? u.nearT + dt : Math.max(0, u.nearT - dt);
    u.waitT -= dt;
    let brake = false;
    if (this.searching) {
      // comb the streets around the last known position
      u.sgT -= dt;
      if (u.sgT <= 0 || Math.hypot(v.x - u.sgx, v.z - u.sgz) < 25) {
        const a = Math.random() * Math.PI * 2,
          r = rand(20, 70);
        u.sgx = this.lkX + Math.cos(a) * r;
        u.sgz = this.lkZ + Math.sin(a) * r;
        u.sgT = rand(10, 16);
      }
      ai.tx = u.sgx;
      ai.tz = u.sgz;
      g.traffic.drive(v, ai, dt, { goal: true, ignoreLights: true, speedK: 0.9 });
    } else if (pc) {
      // player driving: chase, ram, keep the pressure on
      ai.tx = pl.x;
      ai.tz = pl.z;
      g.traffic.drive(v, ai, dt, { goal: true, ignoreLights: true, speedK: d > 110 ? 2.3 : 1.9, ram: d < 45 && this.seen ? pc : null });
      const ps = Math.abs(pc.speed);
      if ((d < 13 && ps < 1.5) || (d < 25 && ps < 4 && u.stuckN >= 3)) brake = true;
    } else {
      // player on foot: pull up a few metres away, then get out
      ai.tx = pl.x;
      ai.tz = pl.z;
      g.traffic.drive(v, ai, dt, { goal: true, ignoreLights: true, speedK: d < 70 ? 1.1 : d < 160 ? 1.6 : 2.1, arrive: u.arrive });
      if (d < u.arrive + 4 || (d < 30 && u.nearT > 4) || (d < 90 && u.progT > 8) || (d < 50 && u.stuckN >= 3)) brake = true;
    }
    // hopelessly stuck far away: leave it there (despawned once nobody is near)
    if (u.stuckN >= 12 && d > 100) {
      v.driver = 'none';
      v.ai = null;
      v.siren = false;
      v.inThrottle = 0;
      v.inBrake = 1;
      v.handbrake = true;
      return true;
    }
    if (brake && u.waitT <= 0) {
      v.inThrottle = 0;
      v.inSteer = 0;
      v.inBrake = 1;
      if (Math.abs(v.speed) < 2 && !this.deploy(u)) u.waitT = 3;
    }
    return true;
  }

  /** Crew gets out (2 cops, 4 SWAT from a van). False if there is no room for more cops. */
  private deploy(u: Unit) {
    const g = this.g;
    const v = u.v;
    const room = MAX_COPS - this.liveCops();
    if (room <= 0) return false;
    const n = Math.min(u.swat ? 4 : 2, room);
    const s = Math.sin(v.h),
      c = Math.cos(v.h);
    for (let i = 0; i < n; i++) {
      const side = i & 1 ? -1 : 1;
      const back = i >= 2 ? 1.7 : 0;
      v.doorPos(T, side);
      const p = g.peds.spawn('cop', T.x - s * back, T.z - c * back, undefined, u.swat ? OUTFIT.swat : 0);
      if (!p) continue;
      p.hostile = this.stars >= 2;
      p.car = v;
      p.state = 'chase';
      p.h.yaw = v.h;
      if (u.swat) p.h.weapon = SWAT_GUN;
      u.cops.push(p);
    }
    if (!u.cops.length) return false;
    v.driver = 'none';
    v.ai = null;
    v.inThrottle = 0;
    v.inSteer = 0;
    v.inBrake = 1;
    v.handbrake = true;
    u.aboard = 0;
    u.recall = false;
    u.recallT = 0;
    g.audio.doorOpen({ x: v.x, y: v.y + 1, z: v.z });
    return true;
  }

  /** Parked car with its crew out: call them back when the player drives off, then chase again. */
  private updateCrew(u: Unit, dt: number) {
    const g = this.g;
    const pl = g.player;
    const v = u.v;
    if (!u.cops.length && !u.aboard) return true; // abandoned: maintain() removes it once out of sight
    const pc = pl.inCar;
    const d = Math.hypot(v.x - pl.x, v.z - pl.z);
    const over = this.stars === 0 || pl.dead || pl.busted;
    if (!u.recall) {
      if (over || (pc && d > RECALL_D) || d > 90) {
        u.recall = true;
        u.recallT = 0;
      }
    } else if (u.cops.length && !over && d < 20 && (!pc || Math.abs(pc.speed) < 1.5)) u.recall = false;
    if (!u.cops.length) u.recall = true; // the rest of the crew is back in (or dead): drive on
    if (!u.recall) return true;
    u.recallT += dt;
    const reach = v.spec.halfW + 2.2;
    const warp = d > 110; // nobody to see them get in
    for (let i = u.cops.length - 1; i >= 0; i--) {
      const p = u.cops[i];
      if (warp || Math.hypot(p.h.x - v.x, p.h.z - v.z) < reach) {
        u.cops.splice(i, 1);
        g.peds.remove(p); // safe: peds.update runs after us
        u.aboard++;
      }
    }
    // stragglers that cannot make it: leave without them
    if (u.recallT > 25 && u.cops.length) {
      for (const p of u.cops) p.car = null;
      u.cops.length = 0;
    }
    if (u.cops.length || !u.aboard) return true;
    // everyone in: drive again
    u.aboard = 0;
    u.recall = false;
    const ai = newAI();
    v.ai = ai;
    planFrom(v, ai);
    v.handbrake = false;
    v.inBrake = 0;
    v.siren = !over;
    v.lightsOn = true;
    g.audio.doorOpen({ x: v.x, y: v.y + 1, z: v.z });
    if (over) {
      v.driver = 'ai';
      return false;
    }
    v.driver = 'cop';
    u.stuckN = u.progT = u.nearT = 0;
    u.bestD = 1e9;
    u.sampT = 1;
    u.sx = v.x;
    u.sz = v.z;
    u.arrive = rand(6, 11);
    return true;
  }

  /** Every 0.5 s: forget removed cars / cops, despawn abandoned cars and old roadblocks. */
  private maintain() {
    const g = this.g;
    const pl = g.player;
    const cars = g.vehicles.list,
      peds = g.peds.list;
    for (let i = this.units.length - 1; i >= 0; i--) {
      const u = this.units[i];
      const v = u.v;
      if (!cars.includes(v)) {
        this.dropUnit(i);
        continue;
      }
      for (let k = u.cops.length - 1; k >= 0; k--) if (!peds.includes(u.cops[k])) u.cops.splice(k, 1);
      if (v.driver !== 'none' || u.cops.length || u.aboard || v === pl.lastCar || v === pl.inCar) continue;
      if (this.farFromPlayers(v.x, v.z, ABANDON_D)) {
        this.dropUnit(i);
        g.onVehicleRemoved(v);
        g.vehicles.remove(v);
      }
    }
    for (let i = this.blocks.length - 1; i >= 0; i--) {
      const b = this.blocks[i];
      if (!b.done) {
        const d = Math.hypot(b.x - pl.x, b.z - pl.z);
        const passed = (b.x - pl.x) * b.dx + (b.z - pl.z) * b.dz < -40;
        if (this.stars < 3 || d > 260 || (passed && d > 70)) b.done = true;
      }
      if (!b.done || !this.farFromPlayers(b.x, b.z, 120)) continue;
      for (const v of b.cars) {
        if (v.driver !== 'parked' || v === pl.lastCar || !cars.includes(v)) continue;
        g.onVehicleRemoved(v);
        g.vehicles.remove(v);
      }
      // cops still around the player stay on as ordinary cops
      for (const p of b.cops) if (!p.h.dead && peds.includes(p) && this.farFromPlayers(p.h.x, p.h.z, 120)) g.peds.remove(p);
      this.blocks.splice(i, 1);
    }
  }

  private farFromPlayers(x: number, z: number, r: number) {
    const pl = this.g.player;
    if (Math.hypot(x - pl.x, z - pl.z) < r) return false;
    return !this.g.net.remotes.size || this.g.net.minRemoteDist(x, z) >= r;
  }

  // ------------------------------------------------------------------ roadblocks, SWAT
  /** 3+ stars, player driving: two cars across the road 120-200 m ahead, cops behind them. */
  private tryRoadblock() {
    const g = this.g;
    const pl = g.player;
    const pc = pl.inCar;
    this.blockCD = 3;
    let n = 0;
    for (const b of this.blocks) if (!b.done) n++;
    if (n >= (this.stars >= 4 ? 2 : 1) || !pc || !this.seen) return;
    const sp = Math.hypot(pc.vx, pc.vz);
    if (sp < 8) return;
    const dx = pc.vx / sp,
      dz = pc.vz / sp;
    const ahead = clamp(110 + sp * 3, 120, 185); // cops despawn past 200 m
    const ne = nearestEdge(pl.x + dx * ahead, pl.z + dz * ahead);
    const e = ne.edge;
    if (ne.d > 12 || e.len < 40 || e.onBridge || NODES[e.from].ring || NODES[e.to].ring) return;
    // across the road the player is following, clear of the junctions
    const along = e.axis === 'x' ? dz : dx;
    if (Math.abs(along) < 0.8) return;
    const lo = Math.min(e.s0, e.s1) + 12,
      hi = Math.max(e.s0, e.s1) - 12;
    if (lo > hi) return;
    const s = clamp(ne.s, lo, hi);
    const half = e.median / 2 + e.lanes * e.laneW; // one carriageway
    const cx = e.axis === 'x' ? e.c : s,
      cz = e.axis === 'x' ? s : e.c;
    if (g.net.remotes.size && g.net.minRemoteDist(cx, cz) < 80) return;
    const ax = e.axis === 'x' ? half + 5 : 8,
      az = e.axis === 'x' ? 8 : half + 5;
    for (const o of g.vehicles.list) if (Math.abs(o.x - cx) < ax && Math.abs(o.z - cz) < az) return;
    const b: Block = { cars: [], cops: [], x: cx, z: cz, dx, dz, done: false };
    for (let side = -1; side <= 1; side += 2) {
      const off = side * half * 0.5;
      const base = e.axis === 'x' ? (side > 0 ? -Math.PI / 2 : Math.PI / 2) : side > 0 ? Math.PI : 0;
      const v = g.vehicles.spawn('police', e.axis === 'x' ? cx + off : cx, e.axis === 'x' ? cz : cz + off, base + side * rand(0.15, 0.45));
      v.driver = 'parked';
      v.siren = true;
      v.lightsOn = true;
      v.handbrake = true;
      b.cars.push(v);
    }
    // cops a few metres behind the cars, spread across the road, facing the player
    const k = Math.min(this.stars >= 4 ? 3 : 2, MAX_COPS - this.liveCops());
    const sg = Math.sign(along);
    for (let i = 0; i < k; i++) {
      const off = (i - (k - 1) / 2) * Math.min(3.5, half * 0.6);
      const px = e.axis === 'x' ? cx + off : cx + sg * 4.5,
        pz = e.axis === 'x' ? cz + sg * 4.5 : cz + off;
      const p = g.peds.spawn('cop', px, pz);
      if (!p) continue;
      p.hostile = true;
      p.state = 'chase';
      p.h.yaw = Math.atan2(-dx, -dz);
      b.cops.push(p);
      this.posts.set(p, { x: px, z: pz, b });
    }
    this.blocks.push(b);
    this.blockCD = rand(10, 16);
  }

  /** 4+ stars: a black van with four SWAT officers (assault rifles, more health, better aim). */
  private spawnSwat() {
    const g = this.g;
    const pl = g.player;
    this.swatCD = 6;
    if (MAX_COPS - this.liveCops() < 4) return;
    const sp = g.traffic.findSpawn(pl.x, pl.z, 120, 200, 20);
    if (!sp) return;
    const v = g.vehicles.spawn('van', sp.x, sp.z, edgeHeading(sp.e), 1);
    v.driver = 'cop';
    v.siren = true;
    v.lightsOn = true;
    const ai = newAI();
    v.ai = ai;
    planFrom(v, ai);
    v.vx = Math.sin(v.h) * 10;
    v.vz = Math.cos(v.h) * 10;
    this.addUnit(v, true);
    this.swatCD = 40;
    g.hud.note("Unité d'intervention en approche !");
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
      bm.getWorldPosition(BW);
      BD.set(pl.x - BW.x, pl.y - BW.y, pl.z - BW.z);
      const len = BD.length();
      bm.scale.set(1, len / 40, 1);
      BQ.setFromUnitVectors(DOWN, BD.normalize());
      h.root.getWorldQuaternion(BQ2);
      bm.quaternion.copy(BQ2.invert().multiply(BQ));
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
