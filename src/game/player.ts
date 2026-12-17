// The player: on-foot movement, swimming, weapons, cars (enter / carjack / drive / drive-by), camera, death.
import * as THREE from 'three';
import { pushCircle, raycast } from '../world/colliders';
import { groundY, RIVER, SPAWNS, EIFFEL, inWater } from '../world/layout';
import { Human, type Look, type WeaponKind } from './humans';
import { WEAPONS, isMelee, isThrowable } from './weapons';
import { clamp, damp, dampAngle, lerp, rand, wrapAngle } from '../util';
import type { Game } from './game';
import type { Vehicle } from './vehicles';

const TMP = { x: 0, z: 0 };
const MUZ = new THREE.Vector3();
const CAMF = new THREE.Vector3();

function playerLook(): Look {
  const c = (h: number) => new THREE.Color(h).convertSRGBToLinear();
  return {
    skin: c(0xd9a882),
    shirt: c(0x1a1c20),
    pants: c(0x2c3340),
    shoes: c(0xe8e6e0),
    hair: c(0x16110d),
    hairStyle: 1,
    female: false,
    longSleeve: true,
    height: 1.03,
    build: 1.04,
  };
}

export class Player {
  h = new Human(playerLook());
  vy = 0;
  grounded = true;
  kvx = 0;
  kvz = 0;
  hp = 100;
  armor = 0;
  money = 2500;
  inCar: Vehicle | null = null;
  lastCar: Vehicle | null = null;
  dead = false;
  deadT = 0;
  busted = false;
  weapon: WeaponKind = 1;
  // one entry per weapon slot (WEAPONS / WeaponKind 0-9)
  owned = [true, true, false, false, false, false, false, false, false, false];
  clip = [0, 12, 0, 0, 0, 0, 0, 0, 0, 0];
  ammo = [0, 60, 0, 0, 0, 0, 0, 0, 0, 0];
  reloadT = 0;
  fireCD = 0;
  aimT = 0;
  aiming = false;
  swimming = false;
  hurtT = 0;
  hurtDir = 0;
  speed = 0;
  // camera
  camYaw = 0;
  camPitch = -0.12;
  camDist = 4.2;
  camIdle = 0;
  camPos = new THREE.Vector3();
  fov = 60;
  private stepDist = 0;
  private enterCD = 0;
  sens = 0.0024;
  /** Shot from the camera this frame (for HUD hitmarker). */
  hitMark = 0;

  constructor(private g: Game) {}

  get x() {
    return this.inCar ? this.inCar.x : this.h.dead ? this.h.px : this.h.x;
  }
  get z() {
    return this.inCar ? this.inCar.z : this.h.dead ? this.h.pz : this.h.z;
  }
  get y() {
    return this.inCar ? this.inCar.y : this.h.dead ? this.h.py - 0.9 : this.h.y;
  }
  near(x: number, z: number, r: number) {
    return (this.x - x) ** 2 + (this.z - z) ** 2 < r * r;
  }

  spawnAt(x: number, z: number, yaw: number) {
    const h = this.h;
    h.dead = false;
    h.deadTime = 0;
    h.visible = true;
    h.sprawl = 0;
    h.grounded = false;
    h.x = x;
    h.z = z;
    h.y = groundY(x, z);
    h.yaw = yaw;
    h.cower = 0;
    this.camYaw = yaw;
    this.camPitch = -0.12;
    this.dead = false;
    this.busted = false;
    this.deadT = 0;
    this.hp = 100;
    this.vy = 0;
    this.kvx = this.kvz = 0;
    this.inCar = null;
    this.swimming = false;
    if (!this.owned[this.weapon]) this.weapon = 0;
    this.camPos.set(x - Math.sin(yaw) * 4, h.y + 2, z - Math.cos(yaw) * 4);
  }

  /** Looking through the sniper scope (narrow FOV + overlay). */
  get scoped() {
    return this.aiming && this.weapon === 7 && !this.inCar && !this.dead && !this.busted;
  }

  start() {
    const s = SPAWNS.player;
    const yaw = Math.atan2(EIFFEL.x - s.x, EIFFEL.z - s.z);
    this.spawnAt(s.x, s.z, yaw);
  }

  give(kind: WeaponKind, ammo: number) {
    const first = !this.owned[kind];
    this.owned[kind] = true;
    this.ammo[kind] = Math.min(WEAPONS[kind].maxAmmo, this.ammo[kind] + ammo);
    if (this.clip[kind] === 0) this.autoReload(kind, true);
    if (first && !this.inCar) this.weapon = kind;
  }

  private autoReload(kind: WeaponKind, instant = false) {
    const def = WEAPONS[kind];
    const need = def.clip - this.clip[kind];
    const take = Math.min(need, this.ammo[kind]);
    if (take <= 0) return false;
    if (instant) {
      this.clip[kind] += take;
      this.ammo[kind] -= take;
      return true;
    }
    // throwables: just take the next one out of the pocket
    if (isThrowable(kind)) {
      this.reloadT = 0.45;
      return true;
    }
    this.reloadT = kind === 3 ? 1.5 : kind === 4 ? 1.8 : kind === 2 ? 1.3 : kind === 6 ? 1.4 : kind === 7 ? 2.0 : 1.0;
    this.g.audio.reload();
    return true;
  }

  damage(amount: number, fromX: number, fromZ: number, bullet: boolean) {
    if (this.dead || this.g.god) return;
    this.g.net.onDamaged();
    if (this.armor > 0) {
      const a = Math.min(this.armor, amount * 0.7);
      this.armor -= a;
      amount -= a;
    }
    this.hp -= amount;
    this.hurtT = 1;
    this.hurtDir = Math.atan2(fromX - this.x, fromZ - this.z);
    if (bullet) this.g.fx.shake = Math.max(this.g.fx.shake, 0.12);
    if (this.hp <= 0) this.die(Math.sin(this.hurtDir) * -3, 2, Math.cos(this.hurtDir) * -3);
  }

  die(vx: number, vy: number, vz: number) {
    if (this.dead) return;
    const g = this.g;
    if (this.inCar) this.leaveCar(true);
    this.hp = 0;
    this.dead = true;
    this.deadT = 0;
    this.h.kill(vx, vy, vz, 2);
    g.audio.scream({ x: this.x, y: this.y + 1.5, z: this.z }, 'death', 0);
    g.hud.big('MORT', '#b40f0f');
  }

  arrest() {
    if (this.dead || this.busted) return;
    this.busted = true;
    this.deadT = 0;
    const v = this.inCar;
    if (v) {
      this.leaveCar(false);
      v.driver = 'none';
    }
    this.h.speed = 0;
    this.h.cower = 1;
    this.h.aim = 0;
    this.g.hud.big('ARRÊTÉ', '#2f6fd6');
  }

  // ------------------------------------------------------------------ cars
  private tryEnter() {
    const g = this.g;
    let best: Vehicle | null = null,
      bd = 4.2;
    for (const v of g.vehicles.list) {
      if (v.exploded || v.sinking > 0 || v.flip > 1.2) continue;
      // another player's car: only if they left it
      if (v.driver === 'remote' && !g.net.canSteal(v)) continue;
      if (Math.abs(v.x - this.h.x) > 8 || Math.abs(v.z - this.h.z) > 8) continue;
      v.doorPos(TMP);
      let d = Math.hypot(TMP.x - this.h.x, TMP.z - this.h.z);
      const dc = Math.hypot(v.x - this.h.x, v.z - this.h.z) - 1.2;
      d = Math.min(d, dc);
      if (d < bd) {
        bd = d;
        best = v;
      }
    }
    if (!best) return false;
    const v = best;
    if (v.proxyOf) g.sync.takeCar(v);
    else if (v.driver === 'remote') g.net.steal(v);
    const prev = v.driver;
    if (prev === 'ai' || prev === 'cop') {
      // carjack: throw the driver out
      v.doorPos(TMP);
      const role = prev === 'cop' ? 'cop' : 'civ';
      const p = g.peds.spawn(role, TMP.x, TMP.z);
      if (p) {
        p.h.yaw = v.h + Math.PI / 2;
        if (role === 'civ') {
          if (Math.random() < 0.2) {
            p.state = 'fight';
            p.stateT = 10;
          } else g.peds.flee(p, this.h.x, this.h.z, 12);
        } else p.hostile = true;
        p.h.x += Math.random() - 0.5;
      }
      g.audio.scream({ x: TMP.x, y: 1.5, z: TMP.z }, 'panic');
      g.crime(prev === 'cop' ? 3 : 1, v.x, v.z);
      v.ai = null;
    }
    v.siren = prev === 'cop' ? v.siren : false;
    v.driver = 'player';
    v.lastHitByPlayer = true;
    v.handbrake = false;
    g.vehicles.player = v;
    this.inCar = v;
    this.lastCar = v;
    this.h.visible = false;
    this.h.aim = 0;
    this.swimming = false;
    this.camYaw = v.h;
    this.enterCD = 0.5;
    g.audio.doorOpen({ x: v.x, y: v.y + 1, z: v.z });
    if (v.spec.siren) g.hud.note(v.kind === 'police' ? 'Voiture de police volée — sirène : touche G' : 'Véhicule d’urgence volé — sirène : touche G');
    return true;
  }

  leaveCar(force: boolean) {
    const g = this.g;
    const v = this.inCar;
    if (!v) return;
    const sp = Math.abs(v.speed);
    v.doorPos(TMP);
    // if the door side is blocked, use the other side
    let side = 1;
    const r = pushCircle({ x: TMP.x, z: TMP.z }, 0.35, v.y, 1.7, true);
    if (r.hit && r.depth > 0.3) {
      side = -1;
      v.doorPos(TMP, -1);
    }
    const h = this.h;
    h.x = TMP.x;
    h.z = TMP.z;
    h.y = Math.max(groundY(h.x, h.z), v.y);
    h.yaw = v.h + (side > 0 ? Math.PI / 2 : -Math.PI / 2);
    h.visible = true;
    v.driver = 'none';
    v.inThrottle = 0;
    v.inSteer = 0;
    v.horn = false;
    v.inBrake = sp < 6 ? 1 : 0;
    v.handbrake = sp < 6;
    g.vehicles.player = null;
    this.inCar = null;
    this.vy = 0;
    this.enterCD = 0.4;
    g.audio.doorOpen({ x: h.x, y: h.y + 1, z: h.z });
    if (!force && sp >= 6) {
      // dive out of a moving car
      const rx = -Math.cos(v.h) * side,
        rz = Math.sin(v.h) * side;
      this.kvx = v.vx * 0.6 - rx * 4;
      this.kvz = v.vz * 0.6 - rz * 4;
      this.vy = 2.5;
      this.grounded = false;
      this.damage(clamp(sp * 0.8, 4, 25), h.x, h.z, false);
    }
    // a car with water under it: we're swimming
    if (inWater(h.x, h.z)) this.swimming = true;
  }

  // ------------------------------------------------------------------ update
  update(dt: number) {
    const g = this.g;
    const inp = g.input;
    const h = this.h;
    this.hurtT = Math.max(0, this.hurtT - dt * 1.2);
    this.hitMark = Math.max(0, this.hitMark - dt * 4);
    this.enterCD -= dt;
    this.fireCD -= dt;
    // camera look
    if (g.started) {
      const sk = this.scoped ? 0.22 : this.aiming ? 0.6 : 1;
      this.camYaw -= inp.mouseDX * this.sens * sk;
      this.camPitch = clamp(this.camPitch - inp.mouseDY * this.sens * sk, -1.25, 0.9);
      if (inp.mouseDX !== 0 || inp.mouseDY !== 0) this.camIdle = 0;
    }
    this.camIdle += dt;

    if (this.dead || this.busted) {
      this.deadT += dt;
      this.speed = 0;
      if (this.busted) {
        h.speed = 0;
        h.cower = Math.min(1, h.cower + dt * 3);
      }
      if (this.deadT > 5) g.respawn(this.busted);
      return;
    }
    if (!g.started) return;

    // weapon switching
    // (the gun-shop menu uses the number keys while it is open)
    if (!this.owned[this.weapon] && this.fireCD <= 0) this.switchTo(this.owned[1] && this.clip[1] + this.ammo[1] > 0 ? 1 : 0);
    // 1-9 = slots 0-8, 0 = slot 9
    const N = WEAPONS.length;
    if (!g.heists.shopping && !g.dating.busy && !g.casino.open)
      for (let k = 0; k < N; k++) if (inp.hit('Digit' + (k === 9 ? 0 : k + 1)) && this.owned[k]) this.switchTo(k as WeaponKind);
    if (inp.wheel !== 0 && !g.casino.open) {
      const dir = inp.wheel > 0 ? 1 : -1;
      let k = this.weapon as number;
      for (let i = 0; i < N; i++) {
        k = (k + dir + N) % N;
        if (this.owned[k] && (!this.inCar || k <= 2)) break;
      }
      this.switchTo(k as WeaponKind);
    }
    if (inp.hit('KeyR') && this.reloadT <= 0 && !isMelee(this.weapon)) this.autoReload(this.weapon);
    if (this.reloadT > 0) {
      this.reloadT -= dt;
      if (this.reloadT <= 0) this.autoReload(this.weapon, true);
    }

    if (inp.hit('KeyF') && this.enterCD <= 0) {
      if (this.inCar) this.leaveCar(false);
      else this.tryEnter();
    }

    if (this.inCar) this.updateCar(dt);
    else this.updateFoot(dt);
    this.updateFire(dt);
  }

  private switchTo(k: WeaponKind) {
    if (this.inCar && k > 2) return;
    if (k === this.weapon) return;
    this.weapon = k;
    this.reloadT = 0;
    this.fireCD = Math.max(this.fireCD, 0.25);
    if (!isMelee(k) && this.clip[k] === 0) this.autoReload(k);
    this.g.audio.uiClick();
  }

  private updateCar(dt: number) {
    const g = this.g;
    const inp = g.input;
    const v = this.inCar!;
    if (v.dead || v.sinking > 0) {
      if (v.sinking > 0) {
        this.leaveCar(true);
        this.swimming = true;
        this.h.y = RIVER.water - 1.25;
        return;
      }
    }
    if (v.onFire && inp.hit('KeyF')) this.leaveCar(true);
    v.inThrottle = inp.axis('KeyS', 'KeyW');
    v.inSteer = inp.axis('KeyA', 'KeyD');
    v.handbrake = inp.down('Space');
    v.horn = inp.down('KeyH');
    v.inBrake = 0;
    if (inp.hit('KeyG') && v.spec.siren) v.siren = !v.siren;
    this.speed = Math.hypot(v.vx, v.vz);
    // keep the body with the car (for explosions etc.)
    const h = this.h;
    h.x = v.x;
    h.z = v.z;
    h.y = v.y + 0.3;
    // camera recentre behind the car
    const sp = Math.abs(v.speed);
    if (this.camIdle > 1.4 && sp > 2) {
      const target = v.speed < -3 ? v.h + Math.PI : v.h;
      this.camYaw = dampAngle(this.camYaw, target, 2.2, dt);
      this.camPitch = damp(this.camPitch, -0.14, 2, dt);
    }
    // burning car hurts
    if (v.onFire && v.fireT < 3) this.damage(dt * 8, v.x, v.z, false);
  }

  private updateFoot(dt: number) {
    const g = this.g;
    const inp = g.input;
    const h = this.h;
    const f = inp.axis('KeyS', 'KeyW');
    const s = inp.axis('KeyA', 'KeyD');
    const sprint = inp.down('ShiftLeft') || inp.down('ShiftRight');
    this.aiming = inp.rmb && this.weapon > 0;
    const fx = Math.sin(this.camYaw),
      fz = Math.cos(this.camYaw);
    const rx = -Math.cos(this.camYaw),
      rz = Math.sin(this.camYaw);
    let mx = fx * f + rx * s,
      mz = fz * f + rz * s;
    const ml = Math.hypot(mx, mz);
    if (ml > 1) {
      mx /= ml;
      mz /= ml;
    }
    const gy = groundY(h.x, h.z);
    this.swimming = gy < -1 && h.y < RIVER.water + 0.3;
    let spd = this.swimming ? (sprint ? 3.2 : 2.0) : this.aiming ? 2.6 : sprint ? 6.8 : 4.1;
    if (this.reloadT > 0 && !this.swimming) spd = Math.min(spd, 4.1);
    const want = ml > 0.05;
    // knockback velocity decays
    this.kvx = damp(this.kvx, 0, this.grounded ? 6 : 0.5, dt);
    this.kvz = damp(this.kvz, 0, this.grounded ? 6 : 0.5, dt);
    const ox = h.x,
      oz = h.z;
    h.x += (mx * spd + this.kvx) * dt;
    h.z += (mz * spd + this.kvz) * dt;
    // facing
    const facingAim = this.aiming || this.aimT > 0;
    if (facingAim) h.yaw = dampAngle(h.yaw, this.camYaw, 22, dt);
    else if (want) h.yaw = dampAngle(h.yaw, Math.atan2(mx, mz), 12, dt);
    // vertical
    if (this.swimming) {
      h.y = damp(h.y, RIVER.water - 1.25, 4, dt);
      this.vy = 0;
      this.grounded = true;
      // climb out at the quay
      const atN = h.z < RIVER.z0 + 1.2,
        atS = h.z > RIVER.z1 - 1.2;
      if ((atN && mz < -0.3) || (atS && mz > 0.3)) {
        h.z = atN ? RIVER.z0 - 0.9 : RIVER.z1 + 0.9;
        h.y = groundY(h.x, h.z);
        this.swimming = false;
        g.audio.splash({ x: h.x, y: RIVER.water, z: h.z });
      }
      h.z = clamp(h.z, RIVER.z0 + 0.3, RIVER.z1 - 0.3);
    } else {
      if (this.grounded && inp.hit('Space')) {
        this.vy = 4.6;
        this.grounded = false;
      }
      this.vy -= 15 * dt;
      h.y += this.vy * dt;
      const ng = groundY(h.x, h.z);
      if (h.y <= ng) {
        if (!this.grounded && this.vy < -11) this.damage((-this.vy - 11) * 6, h.x, h.z, false);
        h.y = ng;
        this.vy = 0;
        if (ng < -1 && !this.grounded) {
          g.fx.water(h.x, RIVER.water, h.z, 25);
          g.audio.splash({ x: h.x, y: RIVER.water, z: h.z });
        }
        this.grounded = true;
      } else if (h.y > ng + 0.25) this.grounded = false;
      else if (this.vy <= 0) {
        h.y = damp(h.y, ng, 20, dt);
        this.grounded = true;
      }
    }
    // collisions
    pushCircle(h, 0.33, h.y, 1.8, true);
    this.pushCars(dt);
    const moved = Math.hypot(h.x - ox, h.z - oz);
    this.speed = moved / Math.max(dt, 1e-4);
    h.speed = this.speed;
    // footsteps
    if (this.grounded && !this.swimming) {
      this.stepDist += moved;
      const stride = sprint ? 1.05 : 0.75;
      if (this.stepDist > stride) {
        this.stepDist = 0;
        g.audio.footstep({ x: h.x, y: h.y, z: h.z }, sprint);
      }
    }
    // drowning? no — the player swims forever.
  }

  private pushCars(dt: number) {
    const g = this.g;
    const h = this.h;
    for (const v of g.vehicles.list) {
      if (Math.abs(v.x - h.x) > 6 || Math.abs(v.z - h.z) > 6) continue;
      if (h.y > v.y + v.spec.height) continue;
      v.toLocal(h.x, h.z, TMP);
      const ex = v.spec.halfW + 0.33 - Math.abs(TMP.x);
      const ezF = v.spec.zF + 0.33 - TMP.z,
        ezB = TMP.z - (v.spec.zB - 0.33);
      if (ex <= 0 || ezF <= 0 || ezB <= 0) continue;
      // hit by a moving car?
      const s = Math.sin(v.h),
        c = Math.cos(v.h);
      // point velocity of the car at the player
      const lx = h.x - v.x,
        lz = h.z - v.z;
      const pvx = v.vx + v.w * lz,
        pvz = v.vz - v.w * lx;
      const rel = Math.hypot(pvx, pvz);
      if (rel > 5 && !this.dead) {
        const dmg = (rel - 3) * 4.5;
        g.audio.impact('flesh', { x: h.x, y: h.y + 1, z: h.z });
        g.audio.carCrash({ x: h.x, y: h.y + 1, z: h.z }, clamp(rel / 30, 0.2, 0.7));
        g.fx.blood_(h.x, h.y + 1, h.z, pvx / rel, 0.4, pvz / rel, 1.2);
        this.kvx = pvx * 1.1;
        this.kvz = pvz * 1.1;
        this.vy = 2 + rel * 0.15;
        this.grounded = false;
        h.y += 0.1;
        g.fx.shake = Math.max(g.fx.shake, 0.4);
        if (v.driver === 'remote') g.net.blame(v.owner);
        this.damage(dmg, v.x, v.z, false);
        if (this.dead) {
          this.h.kill(pvx * 1.1, 3 + rel * 0.12, pvz * 1.1, 3);
          return;
        }
      }
      if (ex < Math.min(ezF, ezB)) {
        const k = TMP.x >= 0 ? ex : -ex;
        h.x += -c * k;
        h.z += s * k;
      } else if (ezF < ezB) {
        h.x += s * ezF;
        h.z += c * ezF;
      } else {
        h.x -= s * ezB;
        h.z -= c * ezB;
      }
    }
    void dt;
  }

  private updateFire(dt: number) {
    const g = this.g;
    const inp = g.input;
    const h = this.h;
    const k = this.weapon;
    const def = WEAPONS[k];
    h.weapon = this.inCar ? 0 : k;
    this.aimT = Math.max(0, this.aimT - dt);
    const wantAim = this.aiming || this.aimT > 0;
    h.aim = damp(h.aim, wantAim && k > 0 ? 1 : 0, 14, dt);
    h.aimPitch = this.camPitch + 0.08;
    const cam = g.camera;
    // throw arc while aiming a grenade / Molotov that is in hand
    if (isThrowable(k) && this.aiming && !this.inCar && !this.swimming && this.clip[k] > 0 && this.reloadT <= 0) {
      cam.getWorldDirection(CAMF);
      g.weapons.aimThrow(cam.position.x, cam.position.y, cam.position.z, CAMF.x, CAMF.y, CAMF.z);
    }
    const trigger = def.auto ? inp.lmb : inp.lmbHit;
    if (!trigger || this.fireCD > 0 || g.casino.open) return;
    if (this.swimming) return;
    // no bat / throwing / long guns from a car seat (3-4 kept as before when held while getting in)
    if (this.inCar && (isMelee(k) || k > 4)) return;
    if (isMelee(k)) {
      this.fireCD = def.rate;
      this.aimT = 0.4;
      h.yaw = this.camYaw;
      if (!g.weapons.punch(h, true, k)) {
        if (k === 5) g.net.punch(h, WEAPONS[5].dmg + rand(0, 10), WEAPONS[5].range);
        else g.net.punch(h);
      }
      g.net.swing(k);
      return;
    }
    if (this.reloadT > 0) return;
    if (this.clip[k] <= 0) {
      if (!this.autoReload(k)) {
        if (inp.lmbHit) g.audio.dryFire();
        this.fireCD = 0.25;
      }
      return;
    }
    this.fireCD = def.rate;
    this.clip[k]--;
    this.aimT = 1.2;
    cam.getWorldDirection(CAMF);
    if (isThrowable(k)) {
      h.yaw = this.camYaw;
      g.weapons.playerThrow(k, cam.position.x, cam.position.y, cam.position.z, CAMF.x, CAMF.y, CAMF.z);
      this.aimT = 0.5;
      // last one gone: the slot empties (update() switches away once the throw animation is over)
      if (this.clip[k] === 0 && !this.autoReload(k)) this.owned[k] = false;
      return;
    }
    if (this.inCar) {
      const v = this.inCar;
      // drive-by: shoot from the driver window
      const lx = -Math.cos(v.h),
        lz = Math.sin(v.h);
      const side = CAMF.x * lx + CAMF.z * lz > 0 ? 1 : -1; // right side?
      MUZ.set(v.x + lx * (v.spec.halfW + 0.35) * side + CAMF.x * 0.6, v.y + 1.25, v.z + lz * (v.spec.halfW + 0.35) * side + CAMF.z * 0.6);
      if (!v.glassBroken && side < 0) v.breakGlass();
    } else {
      h.yaw = this.camYaw;
      g.peds.renderer.muzzle(h, MUZ);
      h.recoil = 1;
    }
    // the sniper is only accurate through the scope
    const spreadK = k === 7 ? (this.scoped ? 0.3 : 30) : this.aiming ? 0.6 : this.inCar ? 1.8 : 1.3 + clamp(this.speed / 6, 0, 1);
    g.weapons.playerFire(k, MUZ, cam.position.x, cam.position.y, cam.position.z, CAMF.x, CAMF.y, CAMF.z, spreadK);
    g.fx.shake = Math.max(g.fx.shake, k === 3 ? 0.22 : k === 4 ? 0.3 : k === 7 ? 0.2 : k === 2 ? 0.05 : k === 6 ? 0.07 : 0.08);
    // recoil kick
    this.camPitch += k === 3 ? 0.03 : k === 2 ? 0.004 : k === 4 ? 0.04 : k === 7 ? 0.05 : k === 6 ? 0.007 : 0.012;
    this.camYaw += rand(-1, 1) * (k === 2 || k === 6 ? 0.004 : 0.002);
    if (this.clip[k] === 0) this.autoReload(k);
  }

  // ------------------------------------------------------------------ camera
  updateCamera(dt: number) {
    const g = this.g;
    const cam = g.camera;
    let px: number, py: number, pz: number, dist: number, off: number;
    let fovT = 60;
    const v = this.inCar;
    if (v) {
      px = v.x;
      py = v.y + 1.55 + v.spec.height * 0.35;
      pz = v.z;
      dist = 5.8 + v.spec.zF * 1.05;
      off = 0;
      fovT = 60 + clamp(Math.abs(v.speed) / 50, 0, 1) * 14;
    } else if (this.dead || this.busted) {
      const h = this.h;
      px = this.x;
      py = (h.dead ? h.py : h.y + 1) + 0.6;
      pz = this.z;
      dist = 5 + this.deadT * 0.8;
      off = 0;
      this.camYaw += dt * 0.25;
      this.camPitch = damp(this.camPitch, -0.55, 1.5, dt);
    } else {
      const h = this.h;
      px = h.x;
      py = h.y + (this.swimming ? 1.3 : 1.62);
      pz = h.z;
      const aim = this.aiming;
      dist = aim ? 2.3 : 4.0;
      off = aim ? 0.72 : 0.55;
      const w = this.weapon;
      fovT = this.scoped ? 14 : aim && !isMelee(w) ? (w === 1 ? 48 : isThrowable(w) ? 56 : 52) : 62 + clamp((this.speed - 4) / 3, 0, 1) * 6;
    }
    this.camDist = damp(this.camDist, dist, 9, dt);
    this.fov = damp(this.fov, fovT, 8, dt);
    const cp = Math.cos(this.camPitch),
      sp = Math.sin(this.camPitch);
    const fx = Math.sin(this.camYaw) * cp,
      fz = Math.cos(this.camYaw) * cp;
    const rx = -Math.cos(this.camYaw),
      rz = Math.sin(this.camYaw);
    // pivot shifted to the shoulder
    const sx = px + rx * off,
      sz = pz + rz * off;
    let dx = -fx,
      dy = -sp,
      dz = -fz;
    const l = Math.hypot(dx, dy, dz);
    dx /= l;
    dy /= l;
    dz /= l;
    let d = this.camDist;
    const hit = raycast(sx, py, sz, dx, dy, dz, d + 0.3);
    if (hit) d = Math.max(0.6, hit.t - 0.3);
    let cx = sx + dx * d,
      cy = py + dy * d,
      cz = sz + dz * d;
    const gmin = Math.max(groundY(cx, cz), RIVER.water) + 0.35;
    if (cy < gmin) cy = gmin;
    // shake
    const sh = g.fx.shake;
    if (sh > 0) {
      cx += rand(-1, 1) * sh * 0.25;
      cy += rand(-1, 1) * sh * 0.25;
      cz += rand(-1, 1) * sh * 0.25;
    }
    this.camPos.set(cx, cy, cz);
    cam.position.copy(this.camPos);
    cam.lookAt(cx + fx * 10, cy + sp * 10, cz + fz * 10);
    if (Math.abs(cam.fov - this.fov) > 0.05) {
      cam.fov = this.fov;
      cam.updateProjectionMatrix();
    }
  }

  /** Spend money (hospital / bribe). */
  fine(k: number) {
    const lost = Math.round(this.money * k);
    this.money -= lost;
    return lost;
  }
}

export function lerpAngle(a: number, b: number, t: number) {
  return a + wrapAngle(b - a) * t;
}
void lerp;
