// Game: owns every system, runs the frame, handles explosions, noise, crime and respawn.
import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { buildCity, type City } from '../world/city';
import { buildProps, type Props } from '../world/props';
import { buildLandmarks, type Landmarks } from '../world/landmarks';
import { Environment } from '../sky';
import { AudioSystem, type EngineSound, type SirenSound } from '../audio';
import { FX } from './fx';
import { Input } from './input';
import { Vehicles, carWarmupMaterials, type Vehicle, type CarKind } from './vehicles';
import { Traffic } from './traffic';
import { Peds } from './peds';
import { Weapons, WEAPONS } from './weapons';
import { Player } from './player';
import { Police } from './police';
import { HUD } from './hud';
import { Pickups } from './pickups';
import { Net } from './net';
import { Sync } from './sync';
import { Heists } from './heists';
import { Dating } from './dating';
import { Casino } from './casino';
import { Doors } from './doors';
import { Emergency } from './emergency';
import { Admin } from './admin';
import { BigMap } from './bigmap';
import { Ambient } from './ambient';
import { SPAWNS, groundY, nearestEdge } from '../world/layout';
import { clamp, rand } from '../util';

const FWD = new THREE.Vector3();
const UP = new THREE.Vector3();

interface EngSlot {
  v: Vehicle | null;
  s: EngineSound | null;
  kind: CarKind | null;
}
interface SirenSlot {
  v: Vehicle | null;
  s: SirenSound | null;
}

/** Pointer lock can be refused (no user gesture, focus lost): never an unhandled error. */
const lock = (c: HTMLCanvasElement) => void Promise.resolve(c.requestPointerLock()).catch(() => {});

export class Game {
  renderer: THREE.WebGLRenderer;
  scene = new THREE.Scene();
  camera: THREE.PerspectiveCamera;
  composer: EffectComposer;
  bloom: UnrealBloomPass;
  env: Environment;
  city: City;
  props: Props;
  marks: Landmarks;
  fx = new FX();
  audio = new AudioSystem();
  input: Input;
  vehicles: Vehicles;
  traffic: Traffic;
  peds: Peds;
  weapons: Weapons;
  player: Player;
  police: Police;
  hud: HUD;
  net: Net;
  sync: Sync;
  pickups: Pickups;
  heists: Heists;
  dating: Dating;
  casino: Casino;
  doors: Doors;
  emergency: Emergency;
  admin: Admin;
  bigmap: BigMap;
  ambient: Ambient;
  stats = { kills: 0, cops: 0, cars: 0, helis: 0 };
  started = false;
  paused = false;
  god = false;
  time = 0;
  private engines: EngSlot[] = [];
  private sirens: SirenSlot[] = [];
  private sirTop: Vehicle[] = [];
  private last = performance.now();
  private ambT = 0;

  constructor(canvas: HTMLCanvasElement) {
    const r = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
    r.setPixelRatio(Math.min(devicePixelRatio, 1.5));
    r.setSize(innerWidth, innerHeight);
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFSoftShadowMap;
    r.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer = r;
    this.camera = new THREE.PerspectiveCamera(60, innerWidth / innerHeight, 0.15, 12000);
    this.city = buildCity();
    this.scene.add(this.city.group);
    this.props = buildProps();
    this.scene.add(this.props.group);
    this.marks = buildLandmarks(this.city.mats.stone, this.city.mats.water);
    this.scene.add(this.marks.group);
    this.env = new Environment(this.scene, r);
    const q = new URLSearchParams(location.search);
    // always daytime: the clock is frozen unless ?speed= is given (debug)
    this.env.hour = Number(q.get('h') ?? 15.5);
    this.env.speed = q.has('speed') ? Number(q.get('speed')) : 0;
    this.god = q.has('god');
    this.env.reflective.push({ mat: this.city.mats.water, k: 0.35 });
    for (const m of this.marks.reflective) this.env.reflective.push({ mat: m, k: 1 });
    this.composer = new EffectComposer(r);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.25, 0.5, 3);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());
    this.scene.add(this.fx.group);
    this.fx.setViewport(innerHeight * r.getPixelRatio());
    this.input = new Input(canvas);
    this.vehicles = new Vehicles(this.fx, this.audio);
    this.scene.add(this.vehicles.group);
    this.vehicles.onExplode = (v) => this.onCarExplode(v);
    this.vehicles.onCrash = (e) => {
      const pv = this.player.inCar;
      if (!pv) return;
      const other = e.a === pv ? e.b : e.b === pv ? e.a : null;
      if (!other || e.impact < 3) return;
      if (other.driver === 'ai') this.traffic.scare(other, 8);
      if (other.kind === 'police' && other.driver === 'cop' && this.police.stars === 0) this.crime(2, other.x, other.z);
      if (other.driver === 'ai' && e.impact > 8) this.peds.panic(e.x, e.z, 25, false);
    };
    this.traffic = new Traffic(this);
    this.peds = new Peds(this);
    this.scene.add(this.peds.renderer.group);
    this.weapons = new Weapons(this);
    this.player = new Player(this);
    this.peds.renderer.add(this.player.h);
    this.police = new Police(this);
    this.emergency = new Emergency(this);
    this.hud = new HUD(this);
    this.net = new Net(this);
    this.sync = new Sync(this);
    this.pickups = new Pickups(this);
    this.heists = new Heists(this);
    this.dating = new Dating(this);
    this.casino = new Casino(this);
    this.doors = new Doors(this);
    // a Molotov fire on the ground: the fire brigade comes (only the thrower's client reports it)
    this.weapons.onGroundFire = (x, z) => this.emergency.report('fire', x, z);
    this.emergency.onWater = (x, z, r, dt) => this.weapons.douse(x, z, r, dt);
    this.admin = new Admin(this);
    this.bigmap = new BigMap(this);
    this.ambient = new Ambient(this);
    this.player.start();
    this.parkStartCar();
    addEventListener('resize', () => this.resize());
    document.addEventListener('pointerlockchange', () => {
      const locked = document.pointerLockElement === canvas;
      if (!this.started) return;
      if (!locked && (this.admin.open || this.bigmap.open)) {
        // an overlay (admin menu, big map) released the mouse: no pause menu behind it
        this.paused = true;
        this.hud.setPaused(false);
        return;
      }
      this.paused = !locked;
      this.hud.setPaused(this.paused);
      this.audio.setRadio(false);
    });
    this.hud.onPauseClick(() => lock(canvas));
    this.hud.onStart((mode, name, room) => {
      this.begin(canvas);
      if (mode === 'multi') this.net.connect(room, name);
    });
    (window as any).game = this;
  }

  private begin(canvas: HTMLCanvasElement) {
    if (this.started || !this.ready) return;
    this.audio.init();
    this.started = true;
    this.hud.start();
    lock(canvas);
    this.hud.note('Bienvenue à Paris. Appuyez sur F près d’une voiture pour la prendre.', 7000);
    setTimeout(() => this.hud.note('Armes en vente libre sur le Champ-de-Mars… servez-vous.', 6000), 2500);
  }

  /** Uploads every mesh and texture to the GPU behind the title screen. Three.js uploads a
   *  geometry the first time it is drawn, so without this, driving into a new district stalled
   *  for up to 240 ms while its share of the city (1.3 M vertices in all) went up. */
  warmup() {
    const r = this.renderer;
    // build the sky's environment map first: every lit material compiles a different shader once
    // scene.environment is set, so a warmup without it compiled variants the game never used
    this.env.update(0, this.camera.position);
    // car materials are not in the scene yet (traffic spawns later): one small box each
    const box = new THREE.BoxGeometry(1, 1, 1);
    const cars = new THREE.Group();
    for (const m of carWarmupMaterials()) {
      const me = new THREE.Mesh(box, m);
      me.castShadow = true;
      cars.add(me);
    }
    this.scene.add(cars);
    const saved: [THREE.Object3D, boolean, boolean][] = [];
    this.scene.traverse((o) => {
      saved.push([o, o.visible, o.frustumCulled]);
      o.visible = true;
      o.frustumCulled = false;
    });
    const rt = new THREE.WebGLRenderTarget(16, 16);
    r.setRenderTarget(rt);
    r.render(this.scene, this.camera);
    r.setRenderTarget(null);
    rt.dispose();
    for (const [o, v, f] of saved) {
      o.visible = v;
      o.frustumCulled = f;
    }
    this.scene.remove(cars);
    box.dispose();
  }

  ready = false;
  setReady() {
    this.ready = true;
    this.hud.ready();
  }

  /** A sports car parked at the kerb near the spawn. */
  private parkStartCar() {
    const sp = SPAWNS.player;
    const ne = nearestEdge(sp.x, sp.z);
    if (!ne) return;
    const e = ne.edge;
    const carriage = e.median / 2 + e.lanes * e.laneW;
    const off = e.parking && carriage < e.w / 2 - 1 ? carriage + 1.1 : carriage - e.laneW / 2;
    const s = clamp(ne.s + 7, Math.min(e.s0, e.s1) + 8, Math.max(e.s0, e.s1) - 8);
    const x = e.axis === 'x' ? e.c - e.dir * off : s;
    const z = e.axis === 'x' ? s : e.c + e.dir * off;
    const h = e.axis === 'x' ? (e.dir > 0 ? 0 : Math.PI) : e.dir > 0 ? Math.PI / 2 : -Math.PI / 2;
    const v = this.vehicles.spawn('sport', x, z, h);
    v.driver = 'parked';
  }

  resize() {
    this.renderer.setSize(innerWidth, innerHeight);
    this.composer.setSize(innerWidth, innerHeight);
    this.camera.aspect = innerWidth / innerHeight;
    this.camera.updateProjectionMatrix();
    this.fx.setViewport(innerHeight * this.renderer.getPixelRatio());
  }

  // ------------------------------------------------------------------ world events
  crime(amount: number, x: number, z: number) {
    this.police.crime(amount, x, z);
  }

  /** Gunshot / explosion heard at x,z. */
  noise(x: number, z: number, radius: number, byPlayer: boolean) {
    this.peds.panic(x, z, radius, true);
    if (byPlayer) this.police.heard(x, z);
  }

  explode(x: number, y: number, z: number, size: number, byPlayer: boolean) {
    this.fx.explosion(x, y, z, size);
    this.audio.explosion({ x, y, z }, size);
    this.blastDamage(x, y, z, size, byPlayer, null);
  }

  private onCarExplode(v: Vehicle) {
    const by = v.lastHitByPlayer;
    if (by) {
      this.stats.cars++;
      this.crime(v.kind === 'police' ? 4 : 2, v.x, v.z);
    }
    if (v === this.player.inCar) {
      this.player.leaveCar(true);
      this.player.die(rand(-4, 4), 9, rand(-4, 4));
    }
    // a car every client sees (ours or another player's): each client only hurts its own player
    const net = this.net;
    const prevBlast = net.blastBy;
    if (v.driver === 'remote') net.blastBy = v.owner || -1;
    else if (v === net.myCar) net.blastBy = -1;
    this.blastDamage(v.x, v.y + 0.8, v.z, 1.1, by, v);
    net.blastBy = prevBlast;
    if (v.driver === 'ai' || v.driver === 'cop') {
      // the driver burns with the car (body thrown out)
      const p = this.peds.spawn(v.driver === 'cop' ? 'cop' : 'civ', v.x, v.z);
      if (p) {
        p.h.y = v.y + 1;
        this.peds.kill(p, rand(-5, 5), rand(6, 9), rand(-5, 5), false, 4);
      }
      v.driver = 'none';
    }
  }

  private blastDamage(x: number, y: number, z: number, size: number, byPlayer: boolean, src: Vehicle | null) {
    const R = 7 * size;
    this.vehicles.blast(x, y, z, R * 0.7, size, byPlayer);
    void src;
    this.police.blast(x, y, z, R, byPlayer);
    // what other players' games simulate: our blast hurts it through them
    if (byPlayer) this.sync.blast(x, y, z, R);
    // peds
    for (const p of this.peds.list) {
      if (p.proxy && !byPlayer) continue; // its owner's game runs the same blast
      const dx = p.x - x,
        dz = p.z - z,
        dy = p.h.y + 1 - y;
      const d = Math.hypot(dx, dy * 0.6, dz);
      if (d > R * 1.6) continue;
      const k = clamp(1 - d / (R * 1.6), 0, 1);
      const nx = dx / (d || 1),
        nz = dz / (d || 1);
      if (p.h.dead) {
        p.h.vx += nx * 12 * k;
        p.h.vz += nz * 12 * k;
        p.h.vy += 6 * k;
        p.h.grounded = false;
        continue;
      }
      if (d < R) {
        this.fx.blood_(p.x, p.h.y + 1, p.z, nx, 0.6, nz, 2);
        this.peds.kill(p, nx * (8 + 14 * k), 5 + 9 * k, nz * (8 + 14 * k), byPlayer, 6);
      } else this.peds.flee(p, x, z, 10);
    }
    // player
    const pl = this.player;
    if (!pl.dead) {
      const d = Math.hypot(pl.x - x, (pl.y + 1 - y) * 0.6, pl.z - z);
      if (d < R * 1.3) {
        const k = clamp(1 - d / (R * 1.3), 0, 1);
        const dmg = (pl.inCar ? 25 : 120) * k * size;
        const nx = (pl.x - x) / (d || 1),
          nz = (pl.z - z) / (d || 1);
        if (!pl.inCar) {
          pl.kvx += nx * 10 * k;
          pl.kvz += nz * 10 * k;
          pl.vy = Math.max(pl.vy, 5 * k);
          pl.grounded = false;
        }
        pl.damage(dmg, x, z, false);
        if (pl.dead && !pl.inCar) pl.h.kill(nx * 12 * k, 6 + 6 * k, nz * 12 * k, 5);
      }
      const sd = Math.hypot(pl.x - x, pl.z - z);
      this.fx.shake = Math.max(this.fx.shake, clamp(1.2 - sd / 60, 0, 1) * size);
    }
    if (byPlayer) this.net.blastRemotes(x, y, z, R, size);
    this.peds.panic(x, z, 60 * size, true);
  }

  onVehicleRemoved(v: Vehicle) {
    for (const e of this.engines) if (e.v === v) e.v = null;
    for (const s of this.sirens) if (s.v === v) s.v = null;
    if (this.player.lastCar === v) this.player.lastCar = null;
    for (const p of this.peds.list) if (p.car === v) p.car = null;
  }

  /** Re-lock the mouse after an overlay closes; if the browser refuses, show the pause menu so a click resumes. */
  resumePlay() {
    if (!this.started) return;
    const c = this.renderer.domElement;
    const check = () => {
      if (document.pointerLockElement === c || this.admin.open || this.bigmap.open) return;
      this.paused = true;
      this.hud.setPaused(true);
    };
    try {
      void Promise.resolve(c.requestPointerLock()).catch(check);
    } catch {
      check();
      return;
    }
    setTimeout(check, 800);
  }

  /** Move a road point onto the nearest sidewalk, facing the street. */
  onSidewalk(x: number, z: number, h: number) {
    const e = nearestEdge(x, z).edge;
    const nx = e.axis === 'x' ? 1 : 0,
      nz = e.axis === 'x' ? 0 : 1;
    const side = e.axis === 'x' ? Math.sign(x - e.c) || 1 : Math.sign(z - e.c) || 1;
    const bx = e.axis === 'x' ? e.c : x,
      bz = e.axis === 'x' ? z : e.c;
    for (let o = e.w / 2; o < e.w / 2 + 12; o += 0.5) {
      const px = bx + nx * side * o,
        pz = bz + nz * side * o;
      if (groundY(px, pz) > 0.1) return { x: px + nx * side * 1.6, z: pz + nz * side * 1.6, h: Math.atan2(-nx * side, -nz * side) };
    }
    return { x, z, h };
  }

  respawn(busted: boolean) {
    const pl = this.player;
    if (busted) {
      const lost = pl.fine(0.15);
      for (let k = 1; k < WEAPONS.length; k++) {
        pl.owned[k] = k === 1;
        pl.clip[k] = k === 1 ? 12 : 0;
        pl.ammo[k] = k === 1 ? 24 : 0;
      }
      pl.weapon = 1;
      const s = this.onSidewalk(SPAWNS.police.x, SPAWNS.police.z, SPAWNS.police.heading);
      pl.spawnAt(s.x, s.z, s.h);
      this.hud.note(`Libéré sous caution : −€${lost}. Armes confisquées.`, 6000);
    } else {
      const lost = pl.fine(0.1);
      const s = this.onSidewalk(SPAWNS.hospital.x, SPAWNS.hospital.z, SPAWNS.hospital.heading);
      pl.spawnAt(s.x, s.z, s.h);
      pl.armor = 0;
      this.hud.note(`Frais d’hôpital : −€${lost}`, 6000);
    }
    this.police.clear();
    this.renderer.domElement.style.filter = '';
    // clear the old crime scene
    for (let i = this.peds.list.length - 1; i >= 0; i--) {
      const p = this.peds.list[i];
      if ((p.role === 'cop' || p.hostile) && !p.proxy && !p.target) this.peds.removeAt(i);
    }
  }

  // ------------------------------------------------------------------ frame
  frame = () => {
    requestAnimationFrame(this.frame);
    const now = performance.now();
    let dt = (now - this.last) / 1000;
    this.last = now;
    if (dt > 0.25) dt = 0.016; // tab was hidden
    dt = Math.min(dt, 1 / 20);
    // in multiplayer the world keeps running behind the pause screen
    // admin menu / big map: frozen world in solo, input-less world in multi
    const overlay = this.admin.open || this.bigmap.open;
    if ((this.paused || overlay) && !this.net.connected) {
      this.input.endFrame();
      if (!this.bigmap.open) this.composer.render(); // the big map is opaque
      return;
    }
    this.input.enabled = !this.paused && !overlay && !this.hud.chatOpen;
    if (this.started && this.input.hit('KeyM')) {
      this.bigmap.show();
      this.input.enabled = false;
    }
    this.time += dt;
    const pl = this.player;
    pl.update(dt);
    this.net.update(dt);
    this.sync.update(dt);
    this.traffic.update(dt);
    this.police.update(dt);
    this.vehicles.update(dt, this.camera.position.x, this.camera.position.z, this.env.night);
    this.peds.update(dt);
    this.emergency.update(dt);
    this.ambient.update(dt);
    this.weapons.update(dt);
    this.peds.renderer.simulate(dt);
    this.pickups.update(dt);
    this.heists.update(dt);
    this.dating.update(dt);
    this.casino.update(dt);
    this.doors.update(dt);
    pl.updateCamera(dt);
    this.peds.renderer.render();
    this.fx.update(dt);
    const night = this.env.update(dt, this.camera.position);
    this.city.setNight(night);
    this.bloom.threshold = this.env.bloomThreshold;
    this.bloom.strength = this.env.bloomStrength;
    this.city.update(dt, this.time, this.camera.position.x, this.camera.position.z);
    this.props.update(this.time, night, this.camera.position.x, this.camera.position.z);
    this.marks.update(dt, this.time, night, this.env.hour);
    if (this.audio.ready) this.updateAudio(dt, night);
    this.hud.update(dt);
    this.composer.render();
    this.input.endFrame();
  };

  private updateAudio(dt: number, night: number) {
    const a = this.audio;
    const cam = this.camera;
    cam.getWorldDirection(FWD);
    UP.set(0, 1, 0).applyQuaternion(cam.quaternion);
    a.setListener(cam.position, FWD, UP);
    this.ambT -= dt;
    if (this.ambT <= 0) {
      this.ambT = 0.5;
      const busy = clamp(this.traffic.cars.length / 40, 0.2, 1);
      a.setAmbience(1 - night, busy * (1 - night * 0.4) + (this.police.stars > 0 ? 0.2 : 0));
    }
    // engines: the player's car + the 3 nearest moving cars
    const pl = this.player;
    const want: Vehicle[] = [];
    if (pl.inCar && !pl.inCar.exploded) want.push(pl.inCar);
    const cx = cam.position.x,
      cz = cam.position.z;
    const near = this.vehicles.list
      .filter((v) => v !== pl.inCar && !v.exploded && (v.driver === 'ai' || v.driver === 'cop' || Math.abs(v.speed) > 1) && Math.abs(v.x - cx) < 70 && Math.abs(v.z - cz) < 70)
      .map((v) => ({ v, d: (v.x - cx) ** 2 + (v.z - cz) ** 2 }))
      .sort((p, q) => p.d - q.d)
      .slice(0, 3)
      .map((o) => o.v);
    want.push(...near);
    while (this.engines.length < 4) this.engines.push({ v: null, s: null, kind: null });
    // release slots whose car is no longer wanted
    for (const e of this.engines) {
      if (e.v && !want.includes(e.v)) e.v = null;
    }
    for (const v of want) {
      if (this.engines.some((e) => e.v === v)) continue;
      const free = this.engines.find((e) => !e.v);
      if (!free) break;
      free.v = v;
      const kind = v.kind;
      if (!free.s || free.kind !== kind) {
        free.s?.dispose();
        free.s = a.createEngine(v.spec.engine);
        free.kind = kind;
      }
    }
    for (const e of this.engines) {
      if (!e.s) continue;
      if (!e.v) {
        e.s.setVolume(0);
        continue;
      }
      const v = e.v;
      const sp = Math.abs(v.speed);
      const top = v.spec.maxSpeed;
      // fake gearbox: rpm climbs per gear
      const gears = 5;
      const r = sp / top;
      const gear = Math.min(gears - 1, Math.floor(r * gears));
      const inGear = r * gears - gear;
      const rpm = clamp(0.18 + inGear * 0.62 + gear * 0.04, 0, 1);
      e.s.setRpm(v === pl.inCar && sp < 1 ? 0.12 + Math.abs(v.inThrottle) * 0.5 : rpm);
      e.s.setThrottle(Math.abs(v.inThrottle));
      e.s.setPosition({ x: v.x, y: v.y + 0.6, z: v.z });
      e.s.setVolume(v === pl.inCar ? 1 : 0.7);
    }
    // sirens: 2 nearest active
    // (one pass, no allocation: roadblocks and emergency runs keep many sirens on)
    const sir = this.sirTop;
    sir.length = 0;
    let d0 = Infinity,
      d1 = Infinity;
    for (const v of this.vehicles.list) {
      if (!v.siren || v.exploded) continue;
      const d = (v.x - cx) ** 2 + (v.z - cz) ** 2;
      if (d < d0) {
        if (sir.length) sir[1] = sir[0];
        sir[0] = v;
        d1 = d0;
        d0 = d;
      } else if (d < d1) {
        sir[1] = v;
        d1 = d;
      }
    }
    while (this.sirens.length < 2) this.sirens.push({ v: null, s: null });
    for (const s of this.sirens) if (s.v && !sir.includes(s.v)) s.v = null;
    for (const v of sir) {
      if (this.sirens.some((s) => s.v === v)) continue;
      const free = this.sirens.find((s) => !s.v);
      if (!free) break;
      free.v = v;
      if (!free.s) free.s = a.createSiren();
    }
    for (const s of this.sirens) {
      if (!s.s) continue;
      s.s.setActive(!!s.v);
      if (s.v) {
        s.s.setPosition({ x: s.v.x, y: s.v.y + 1.5, z: s.v.z });
        s.s.setVelocity?.({ x: s.v.vx, y: 0, z: s.v.vz });
      }
    }
    a.update(dt);
  }
}
