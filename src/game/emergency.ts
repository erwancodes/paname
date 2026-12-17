/**
 * Emergency services: SAMU ambulances come for the bodies, sapeurs-pompiers put out burning cars.
 * Incidents are picked up by the client that owns them (net.mine); the vehicles and crews are
 * ordinary cars and peds, so the world sync shows them to everyone.
 * The player can also drive an ambulance: E next to a body revives it for a reward.
 */
import * as THREE from 'three';
import type { Game } from './game';
import type { Vehicle } from './vehicles';
import { planFrom, type CarAI } from './traffic';
import type { Ped } from './peds';
import { OUTFIT } from './humans';
import { radialSprite } from '../textures';
import { groundY } from '../world/layout';
import { dampAngle, rand } from '../util';

export type Service = 'fire' | 'medic';

interface Call {
  type: Service;
  x: number;
  z: number;
  /** countdown before a unit is sent (someone has to phone first) */
  t: number;
  age: number;
  body: Ped | null;
  car: Vehicle | null;
}

type CrewPhase = 'go' | 'work' | 'back' | 'gone';
interface Crew {
  p: Ped;
  phase: CrewPhase;
  /** health when last seen: a drop means someone hurt them */
  hp: number;
  t: number;
  /** hose particle accumulator */
  spray: number;
  boarded: boolean;
}

interface Unit {
  type: Service;
  v: Vehicle;
  ai: CarAI;
  state: 'enroute' | 'stop' | 'work';
  tx: number;
  tz: number;
  /** a reported spot with nothing to track (report()) */
  point: boolean;
  body: Ped | null;
  car: Vehicle | null;
  crew: Crew[];
  t: number;
  /** closest approach so far (detects driving past the scene) */
  best: number;
  /** treatment / spraying progress */
  work: number;
  scared: boolean;
  /** seconds spent standing still en route (stuck behind a jam) */
  idle: number;
}

const MAX_UNITS = 2; // per service
const MAX_CALLS = 8;
const BODY_R = 120;
const FIRE_R = 160;
/** a wreck is worth cooling for this long after it blew (Vehicle.deadT) */
const HOT = 60;
const T = { x: 0, z: 0 };
const NOOP = () => {};

// ---------------------------------------------------------------- hose water

const NW = 512;
class Water {
  private pos = new Float32Array(NW * 3);
  private vel = new Float32Array(NW * 3);
  private life = new Float32Array(NW);
  private attr: THREE.BufferAttribute;
  private pts: THREE.Points;
  private next = 0;
  private live = 0;

  constructor(scene: THREE.Scene) {
    for (let i = 0; i < NW; i++) this.pos[i * 3 + 1] = -1e4;
    const geo = new THREE.BufferGeometry();
    this.attr = new THREE.BufferAttribute(this.pos, 3);
    this.attr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', this.attr);
    const mat = new THREE.PointsMaterial({
      map: radialSprite('rgba(240,248,255,0.95)', 'rgba(200,225,255,0)', 64),
      color: 0xdbeaff,
      size: 0.36,
      sizeAttenuation: true,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
    });
    this.pts = new THREE.Points(geo, mat);
    this.pts.frustumCulled = false;
    this.pts.visible = false;
    scene.add(this.pts);
  }

  emit(x: number, y: number, z: number, vx: number, vy: number, vz: number, life: number) {
    const i = this.next;
    this.next = (i + 1) % NW;
    const j = i * 3;
    this.pos[j] = x;
    this.pos[j + 1] = y;
    this.pos[j + 2] = z;
    this.vel[j] = vx;
    this.vel[j + 1] = vy;
    this.vel[j + 2] = vz;
    this.life[i] = life;
    this.live = Math.max(this.live, 1);
    this.pts.visible = true;
  }

  update(dt: number) {
    if (!this.live) return;
    const P = this.pos,
      V = this.vel,
      L = this.life;
    let n = 0;
    for (let i = 0; i < NW; i++) {
      if (L[i] <= 0) continue;
      const j = i * 3;
      L[i] -= dt;
      if (L[i] <= 0) {
        P[j + 1] = -1e4;
        continue;
      }
      V[j + 1] -= 9.81 * dt;
      P[j] += V[j] * dt;
      P[j + 1] += V[j + 1] * dt;
      P[j + 2] += V[j + 2] * dt;
      n++;
    }
    this.live = n;
    this.attr.needsUpdate = true;
    if (!n) this.pts.visible = false;
  }
}

// ---------------------------------------------------------------- services

export class Emergency {
  /** Hook for other fire sources: called each frame firefighters spray water at (x, z), radius r. */
  onWater: ((x: number, z: number, r: number, dt: number) => void) | null = null;
  readonly units: Unit[] = [];
  private calls: Call[] = [];
  /** bodies and cars already reported */
  private seen = new WeakSet<object>();
  private scanT = 0;
  private water: Water;
  /** body the player's ambulance can revive (E) */
  private cand: Ped | null = null;
  private hinted: Ped | null = null;

  constructor(private g: Game) {
    this.water = new Water(g.scene);
  }

  /** A fire or a casualty at (x, z): a unit is sent after a short delay. Call it on one client only. */
  report(kind: Service, x: number, z: number) {
    for (const c of this.calls) if (c.type === kind && Math.hypot(c.x - x, c.z - z) < 20) return;
    for (const u of this.units) if (u.type === kind && Math.hypot(u.tx - x, u.tz - z) < 20) return;
    this.addCall(kind, x, z, null, null, rand(2, 4));
  }

  /** Send every unit back to traffic and forget pending calls. */
  clear() {
    for (const u of this.units) {
      this.release(u);
      this.leave(u);
    }
    this.units.length = 0;
    this.calls.length = 0;
  }

  update(dt: number) {
    this.scanT -= dt;
    if (this.scanT <= 0) {
      this.scanT = 0.33;
      this.scan();
    }
    this.dispatchCalls(dt);
    for (let i = this.units.length - 1; i >= 0; i--) if (!this.updateUnit(this.units[i], dt)) this.units.splice(i, 1);
    this.playerRevive();
    this.water.update(dt);
  }

  // ------------------------------------------------------------ incidents

  private addCall(type: Service, x: number, z: number, body: Ped | null, car: Vehicle | null, t: number) {
    if (this.calls.length >= MAX_CALLS) return;
    this.calls.push({ type, x, z, t, age: 0, body, car });
  }

  private hot(v: Vehicle) {
    return v.onFire || (v.exploded && v.deadT < HOT && v.sinking <= 0);
  }

  private revivable(p: Ped, maxT: number) {
    return p.h.dead && !p.proxy && !p.post && !p.keep && p.role !== 'cop' && p.h.deadTime < maxT;
  }

  private scan() {
    const g = this.g;
    const pl = g.player;
    const px = pl.x,
      pz = pl.z;
    // bodies
    for (const p of g.peds.list) {
      if (!p.h.dead || p.proxy || p.post || p.keep || p.h.deadTime < 2 || this.seen.has(p)) continue;
      const x = p.x,
        z = p.z;
      if (Math.abs(x - px) > BODY_R || Math.abs(z - pz) > BODY_R) continue;
      this.seen.add(p);
      if (g.net.mine(x, z)) this.addCall('medic', x, z, p, null, rand(4, 8));
    }
    // burning cars and fresh wrecks
    for (const v of g.vehicles.list) {
      if (v.proxyOf || v.driver === 'remote' || this.seen.has(v)) continue;
      if (!v.onFire && !(v.exploded && v.deadT < 20 && v.sinking <= 0)) continue;
      if (Math.abs(v.x - px) > FIRE_R || Math.abs(v.z - pz) > FIRE_R) continue;
      this.seen.add(v);
      if (g.net.mine(v.x, v.z)) this.addCall('fire', v.x, v.z, null, v, rand(2, 4));
    }
    // the player as an ambulance driver
    const prev = this.cand;
    this.cand = null;
    const car = pl.inCar;
    if (car && car.kind === 'ambulance' && !pl.dead) {
      let best = 9;
      for (const p of g.peds.list) {
        if (!this.revivable(p, 60)) continue;
        const d = Math.hypot(p.x - car.x, p.z - car.z);
        if (d < best) {
          best = d;
          this.cand = p;
        }
      }
      if (this.cand && this.cand !== prev && this.cand !== this.hinted) {
        this.hinted = this.cand;
        g.hud.note('E : réanimer la victime', 2500);
      }
    }
  }

  private count(type: Service) {
    let n = 0;
    for (const u of this.units) if (u.type === type) n++;
    return n;
  }

  private dispatchCalls(dt: number) {
    const g = this.g;
    for (let i = this.calls.length - 1; i >= 0; i--) {
      const c = this.calls[i];
      c.t -= dt;
      c.age += dt;
      if (c.t > 0) continue;
      c.t = 1.5; // retried a bit later if nothing can go now
      const gone =
        c.age > 120 ||
        !g.player.near(c.x, c.z, 320) ||
        (c.body !== null && !g.peds.list.includes(c.body)) ||
        (c.car !== null && (!g.vehicles.list.includes(c.car) || !this.hot(c.car)));
      if (gone) {
        this.calls.splice(i, 1);
        continue;
      }
      if (g.police.stars >= 3) continue; // nobody drives into a shoot-out
      if (this.count(c.type) >= MAX_UNITS) continue;
      if (this.dispatch(c)) this.calls.splice(i, 1);
    }
  }

  private dispatch(c: Call) {
    const g = this.g;
    const pl = g.player;
    // out of the player's sight if possible
    let sp = null;
    for (let i = 0; i < 3 && !sp; i++) {
      sp = g.traffic.findSpawn(c.x, c.z, 110, 210, 12);
      if (sp && i < 2 && pl.near(sp.x, sp.z, 70)) sp = null;
    }
    if (!sp) return false;
    const v = g.traffic.spawnCar(c.type === 'fire' ? 'firetruck' : 'ambulance', sp.e, sp.s, sp.k);
    const ai = v.ai as CarAI;
    v.ai = null; // driven from here: Traffic only drives cars that carry their AI
    ai.tx = c.x;
    ai.tz = c.z;
    ai.replanT = 0;
    v.siren = true;
    v.lightsOn = true;
    this.units.push({
      type: c.type,
      v,
      ai,
      state: 'enroute',
      tx: c.x,
      tz: c.z,
      point: !c.body && !c.car,
      body: c.body,
      car: c.car,
      crew: [],
      t: 0,
      best: 1e9,
      work: 0,
      scared: false,
      idle: 0,
    });
    return true;
  }

  /** Next pending call of that type close to the unit (a second body, a car burning next door). */
  private takeCall(u: Unit, type: Service): Call | null {
    const g = this.g;
    let bi = -1,
      bd = 35;
    for (let i = 0; i < this.calls.length; i++) {
      const c = this.calls[i];
      if (c.type !== type) continue;
      const d = Math.hypot(c.x - u.v.x, c.z - u.v.z);
      if (d < bd) {
        bd = d;
        bi = i;
      }
    }
    if (bi < 0) return null;
    const c = this.calls[bi];
    this.calls.splice(bi, 1);
    if (c.body && !g.peds.list.includes(c.body)) return null;
    if (c.car && (!g.vehicles.list.includes(c.car) || !this.hot(c.car))) return null;
    return c;
  }

  private nearBody(x: number, z: number, r: number) {
    let best: Ped | null = null,
      bd = r;
    for (const p of this.g.peds.list) {
      if (!p.h.dead || p.proxy || p.post || p.keep) continue;
      const d = Math.hypot(p.x - x, p.z - z);
      if (d < bd && !this.units.some((u) => u.body === p)) {
        bd = d;
        best = p;
      }
    }
    return best;
  }

  private nearFire(x: number, z: number, r: number) {
    let best: Vehicle | null = null,
      bd = r;
    for (const v of this.g.vehicles.list) {
      if (v.proxyOf || v.driver === 'remote' || !this.hot(v)) continue;
      const d = Math.hypot(v.x - x, v.z - z);
      if (d < bd && !this.units.some((u) => u.car === v)) {
        bd = d;
        best = v;
      }
    }
    return best;
  }

  // ------------------------------------------------------------ units

  private updateUnit(u: Unit, dt: number): boolean {
    const g = this.g;
    const v = u.v;
    const want = u.state === 'work' ? 'none' : 'ai';
    // towed away, blown up, shot at the wheel or stolen
    if (!g.vehicles.list.includes(v) || v.dead || v.onFire || v.driver !== want) {
      this.release(u);
      if (g.player.inCar !== v) v.siren = false;
      return false;
    }
    u.t += dt;
    this.locate(u);
    if (u.state === 'work') return this.work(u, dt);
    if (!u.point && !u.body && !u.car) {
      // nothing left to do there
      this.leave(u);
      return false;
    }
    if (u.state === 'stop') {
      v.inThrottle = 0;
      v.inSteer = 0;
      v.inBrake = 1;
      if (Math.abs(v.speed) < 1 || u.t > 4) this.deploy(u);
      return true;
    }
    const ai = u.ai;
    ai.tx = u.tx;
    ai.tz = u.tz;
    g.traffic.drive(v, ai, dt, { goal: true, ignoreLights: true, speedK: 1.35, arrive: u.type === 'fire' ? 11 : 8 });
    const d = Math.hypot(v.x - u.tx, v.z - u.tz);
    if (d < u.best) u.best = d;
    const there = (d < 24 && Math.abs(v.speed) < 1.5) || d < 7;
    // the road passes the scene and goes away again / stuck in a jam next to it
    const passing = u.best < 40 && d > u.best + 5;
    // standing still behind a jam: close enough walks the rest, otherwise back out and find another way
    u.idle = Math.abs(v.speed) < 0.6 ? u.idle + dt : 0;
    if (u.idle > 8 && d >= 70) {
      u.idle = 0;
      ai.reverseT = 1.6;
      ai.replanT = 0;
    }
    if (there || passing || (d < 50 && ai.stuckT > 3) || (d < 70 && u.idle > 6)) {
      u.state = 'stop';
      u.t = 0;
    } else if (u.t > 100) {
      this.leave(u);
      return false;
    }
    return true;
  }

  /** Follow the target (bodies settle, wrecks get pushed); forget it once it is gone. */
  private locate(u: Unit) {
    const g = this.g;
    if (u.body) {
      if (!g.peds.list.includes(u.body)) {
        u.body = null;
        if (u.state === 'work') u.work = 99; // revived or carried off by someone else
      } else {
        u.tx = u.body.x;
        u.tz = u.body.z;
      }
    }
    if (u.car) {
      if (!g.vehicles.list.includes(u.car)) u.car = null;
      else {
        u.tx = u.car.x;
        u.tz = u.car.z;
      }
    }
  }

  /** Where crew member i gets out (and back in). */
  private door(v: Vehicle, i: number, out: { x: number; z: number }) {
    if (i < 2) return v.doorPos(out, i ? -1 : 1);
    const back = -v.spec.zB + 0.9;
    out.x = v.x - Math.sin(v.h) * back;
    out.z = v.z - Math.cos(v.h) * back;
    return out;
  }

  private deploy(u: Unit) {
    const g = this.g;
    const v = u.v;
    v.driver = 'none';
    v.inThrottle = 0;
    v.inSteer = 0;
    v.inBrake = 1;
    v.handbrake = true;
    u.state = 'work';
    u.t = 0;
    u.work = 0;
    const fire = u.type === 'fire';
    if (!fire && !u.body) u.body = this.nearBody(u.tx, u.tz, 15);
    if (fire && u.point && !u.car) u.car = this.nearFire(u.tx, u.tz, 15);
    this.locate(u);
    // they made it in time: the car will not blow while they work on it
    if (u.car?.onFire) u.car.fireT = Math.max(u.car.fireT, 6);
    const n = fire ? 3 : 2;
    for (let i = 0; i < n; i++) {
      this.door(v, i, T);
      const p = g.peds.spawn('civ', T.x, T.z, undefined, fire ? OUTFIT.fire : OUTFIT.medic);
      if (!p) continue;
      p.keep = true;
      p.brain = NOOP; // moved from work()
      p.state = 'idle';
      p.cash = 0;
      p.h.yaw = v.h;
      g.audio.doorOpen({ x: T.x, y: 1, z: T.z });
      u.crew.push({ p, phase: 'go', hp: p.hp, t: 0, spray: 0, boarded: false });
    }
  }

  private phase(c: Crew, ph: CrewPhase) {
    c.phase = ph;
    c.t = 0;
  }

  private work(u: Unit, dt: number): boolean {
    const g = this.g;
    const v = u.v;
    v.inBrake = 1;
    const fire = u.type === 'fire';
    // threatened: hurt, gunfire / blasts while the player is around, or a manhunt next door
    if (!u.scared) {
      const near = g.player.near(v.x, v.z, 45);
      for (const c of u.crew) {
        if (c.phase === 'gone') continue;
        const p = c.p;
        if (p.hp < c.hp || ((p.state === 'flee' || p.state === 'cower') && near)) u.scared = true;
        p.state = 'idle';
      }
      if (near && g.police.stars >= 3) u.scared = true;
      if (u.scared) for (const c of u.crew) if (c.phase !== 'gone') this.phase(c, 'back');
    }
    const tx = u.tx,
      tz = u.tz;
    // the crew works on the side facing their vehicle
    let ux = v.x - tx,
      uz = v.z - tz;
    const ul = Math.hypot(ux, uz) || 1;
    ux /= ul;
    uz /= ul;
    let working = 0,
      alive = 0,
      boarded = 0;
    for (let i = 0; i < u.crew.length; i++) {
      const c = u.crew[i];
      if (c.boarded) boarded++;
      if (c.phase === 'gone') continue;
      const p = c.p;
      const h = p.h;
      if (h.dead || !g.peds.list.includes(p)) {
        // down (or gone): an ordinary body now
        p.keep = false;
        p.brain = null;
        this.phase(c, 'gone');
        continue;
      }
      alive++;
      c.t += dt;
      if (c.phase === 'go') {
        let sx: number, sz: number;
        if (fire) {
          const a = (i - 1) * 0.55,
            ca = Math.cos(a),
            sa = Math.sin(a);
          sx = tx + (ux * ca - uz * sa) * 5.5;
          sz = tz + (ux * sa + uz * ca) * 5.5;
        } else {
          const s = i ? -0.8 : 0.8;
          sx = tx - uz * s + ux * 0.25;
          sz = tz + ux * s + uz * 0.25;
        }
        const d = g.peds.moveTo(p, sx, sz, fire ? 3.8 : 3.4, dt);
        g.peds.collide(p);
        if (d < 0.4 || c.t > 14) this.phase(c, 'work');
      } else if (c.phase === 'work') {
        h.speed = 0;
        h.yaw = dampAngle(h.yaw, Math.atan2(tx - h.x, tz - h.z), 8, dt);
        if (fire) {
          h.cower = Math.max(0, h.cower - dt * 4);
          this.spray(c, tx, u.car ? u.car.y + 0.8 : h.y + 0.3, tz, dt);
        } else h.cower = Math.min(1, h.cower + dt * 2.5);
        working++;
      } else {
        // back to the vehicle (stand up first)
        h.cower = Math.max(0, h.cower - dt * 4);
        if (h.cower > 0.3) {
          h.speed = 0;
          continue;
        }
        this.door(v, i, T);
        const d = g.peds.moveTo(p, T.x, T.z, u.scared ? 5.5 : 2.6, dt);
        g.peds.collide(p);
        if (d < 0.8 || c.t > 25) {
          g.audio.doorOpen({ x: T.x, y: 1, z: T.z });
          g.peds.remove(p);
          c.boarded = true;
          boarded++;
          this.phase(c, 'gone');
          alive--;
        }
      }
    }
    if (working && !u.scared) {
      if (fire) this.fight(u, working, dt);
      else this.treat(u, dt);
    }
    if (alive > 0) return true;
    // everyone is aboard: back to traffic; nobody came back: the vehicle stays where it is
    if (boarded || !u.crew.length) this.leave(u);
    else v.siren = false;
    return false;
  }

  private backToVehicle(u: Unit) {
    for (const c of u.crew) if (c.phase === 'go' || c.phase === 'work') this.phase(c, 'back');
  }

  private retarget(u: Unit) {
    for (const c of u.crew) if (c.phase === 'work') this.phase(c, 'go');
    u.work = 0;
  }

  private treat(u: Unit, dt: number) {
    u.work += dt;
    if (u.work < 6) return;
    const b = u.body;
    u.body = null;
    if (b) {
      this.seen.add(b);
      if (this.revivable(b, 50) && Math.random() < 0.7) this.revive(b);
      else this.g.peds.remove(b); // taken away
    }
    const next = this.takeCall(u, 'medic');
    if (next) {
      u.body = next.body;
      u.point = !next.body;
      u.tx = next.x;
      u.tz = next.z;
      this.retarget(u);
      return;
    }
    this.backToVehicle(u);
  }

  private fight(u: Unit, working: number, dt: number) {
    const g = this.g;
    u.work += (dt * Math.min(working, 3)) / 2; // two hoses: nominal speed
    if (Math.random() < dt * 7) g.fx.smokePuff(u.tx + rand(-1, 1), (u.car ? u.car.y : groundY(u.tx, u.tz)) + 1, u.tz + rand(-1, 1), 0, 1.1, 2.2);
    const car = u.car;
    let done: boolean;
    if (car) {
      if (car.onFire) {
        car.fireT = Math.max(car.fireT, 2);
        if (u.work > 3) {
          car.onFire = false;
          car.fireT = 0;
          car.health = Math.max(car.health, 60);
          car.fireSound?.dispose();
          car.fireSound = null;
          this.seen.delete(car); // may catch fire again later
        }
      } else if (car.exploded) {
        car.deadT = Math.max(car.deadT, 8); // flames out at once
        if (u.work > 4) {
          car.deadT = Math.max(car.deadT, HOT);
          car.fireSound?.dispose();
          car.fireSound = null;
        }
      }
      done = !this.hot(car);
    } else {
      this.onWater?.(u.tx, u.tz, 7, dt);
      done = u.work > 10;
    }
    if (!done) return;
    const next = this.takeCall(u, 'fire');
    const nc = next?.car ?? this.nearFire(u.v.x, u.v.z, 35);
    if (nc || next) {
      u.car = nc;
      u.point = !nc;
      u.tx = nc ? nc.x : next!.x;
      u.tz = nc ? nc.z : next!.z;
      if (nc) this.seen.add(nc);
      if (nc?.onFire) nc.fireT = Math.max(nc.fireT, 6);
      this.retarget(u);
      return;
    }
    u.car = null;
    this.backToVehicle(u);
  }

  private spray(c: Crew, tx: number, ty: number, tz: number, dt: number) {
    const h = c.p.h;
    const fx = Math.sin(h.yaw),
      fz = Math.cos(h.yaw);
    const nx = h.x + fx * 0.55,
      ny = h.y + 1.2,
      nz = h.z + fz * 0.55;
    c.spray += dt * 80;
    while (c.spray >= 1) {
      c.spray -= 1;
      const dx = tx + rand(-0.8, 0.8) - nx,
        dy = ty + rand(0, 0.9) - ny,
        dz = tz + rand(-0.8, 0.8) - nz;
      const tf = Math.max(0.2, Math.hypot(dx, dz) / 13);
      this.water.emit(nx, ny, nz, dx / tf, dy / tf + 4.905 * tf, dz / tf, tf * rand(1, 1.15));
    }
    if (Math.random() < dt * 6) this.g.fx.water(tx + rand(-0.8, 0.8), ty + 0.5, tz + rand(-0.8, 0.8), 3);
  }

  /** Back to ordinary traffic (siren off). */
  private leave(u: Unit) {
    const v = u.v;
    v.siren = false;
    if (v.dead || (v.driver !== 'none' && v.driver !== 'ai')) return;
    const ai = u.ai;
    ai.mode = 'drive';
    ai.stuckT = 0;
    ai.reverseT = 0;
    v.driver = 'ai';
    v.handbrake = false;
    v.inBrake = 0;
    planFrom(v, ai);
    v.ai = ai;
  }

  /** The vehicle is lost: the crew are ordinary (scared) people now. */
  private release(u: Unit) {
    const g = this.g;
    for (const c of u.crew) {
      if (c.phase === 'gone') continue;
      const p = c.p;
      p.keep = false;
      p.brain = null;
      p.h.cower = 0;
      p.state = 'walk';
      g.peds.flee(p, g.player.x, g.player.z, rand(8, 14));
      this.phase(c, 'gone');
    }
  }

  private revive(b: Ped) {
    const g = this.g;
    const x = b.x,
      z = b.z;
    g.peds.remove(b);
    const p = g.peds.spawn(b.role, x, z, b.seed, b.outfit);
    if (p) p.cash = 0;
    return p;
  }

  private playerRevive() {
    const g = this.g;
    const b = this.cand;
    if (!b || !g.input.hit('KeyE')) return;
    const car = g.player.inCar;
    if (!car || car.kind !== 'ambulance' || Math.abs(car.speed) > 2) return;
    if (!g.peds.list.includes(b) || !this.revivable(b, 60) || Math.hypot(b.x - car.x, b.z - car.z) > 10) return;
    this.cand = null;
    this.seen.add(b);
    this.revive(b);
    g.player.money += 100;
    g.audio.pickup();
    g.hud.note('Victime réanimée : +€100', 3000);
  }
}
