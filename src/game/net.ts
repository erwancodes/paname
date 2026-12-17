// Multiplayer client. One WebSocket per room, relayed by a Cloudflare Durable Object (worker/index.ts).
// Every client is the authority for its own player and for the car it last drove. Traffic, peds and
// police are simulated by the client that spawned them and mirrored on the others (sync.ts).
// Hits are detected by the shooter and sent to whoever owns the victim.
import * as THREE from 'three';
import type { Game } from './game';
import { Human, randomLook, type WeaponKind } from './humans';
import { rayHuman } from './peds';
import type { CarKind, Vehicle } from './vehicles';
import { WEAPONS, isThrowable, muzzleSize } from './weapons';
import { Rng, clamp, rand } from '../util';

const SEND_MS = 100; // 10 Hz while something changes
const IDLE_MS = 1000; // 1 Hz when standing still
const DELAY_MS = 120; // interpolation delay behind the newest snapshot
const MAX_EXTRAP_MS = 250;
const MAX_ABANDONED = 8;

type V3 = [number, number, number];
interface CarNet {
  id: number;
  k: CarKind;
  p: number;
  x: number;
  y: number;
  z: number;
  h: number;
  vx: number;
  vz: number;
  st: number;
  th: number;
  hl: number;
  fl: number;
  si: number;
  ho: number;
  f: number;
  e: number;
  in: number;
  /** world-sync key of the car, so its previous owner can hand it over */
  n?: number;
}
interface StateMsg {
  i: number;
  ts: number;
  p: [number, number, number, number, number];
  a: number;
  ap: number;
  w: WeaponKind;
  hp: number;
  d: number;
  kd: [number, number];
  c: CarNet | null;
  /** world sync payload (sync.ts) */
  wo?: any;
}
interface Snap {
  t: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  sp: number;
  c: CarNet | null;
}

export interface Remote {
  id: number;
  name: string;
  color: string;
  h: Human;
  tag: THREE.Sprite;
  snaps: Snap[];
  off: number | null;
  lastRecv: number;
  weapon: WeaponKind;
  car: Vehicle | null;
  carId: number;
  /** car id we took from this player: ignore it until they say they no longer own it */
  stolen: number;
  inCar: boolean;
  runT: number;
  hp: number;
  kills: number;
  deaths: number;
}

const r2 = (v: number) => Math.round(v * 100) / 100;
const r3 = (v: number) => Math.round(v * 1000) / 1000;
const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
function lerpAngle(a: number, b: number, k: number) {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return a + d * k;
}
export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
export function cleanRoom(s: string) {
  return (
    s
      .toLowerCase()
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32) || 'paname'
  );
}

export class Net {
  remotes = new Map<number, Remote>();
  connected = false;
  room = '';
  myId = 0;
  myName = '';
  myColor = '#ffffff';
  max = 16;
  kills = 0;
  deaths = 0;
  /** the car this client is the authority for (last car the player drove) */
  myCar: Vehicle | null = null;
  /** set around an explosion: >0 a remote player's rocket or car, -1 one of ours that every client sees, 0 local only */
  blastBy = 0;
  private ws: WebSocket | null = null;
  private wanted = false;
  private full = false;
  private tries = 0;
  private retry = 0;
  private name = '';
  private lastSend = 0;
  private lastWorld = 0;
  private lastKey = '';
  private forceSend = false;
  private wasDead = false;
  private lastAtk: { id: number; t: number } | null = null;
  private abandoned: Vehicle[] = [];
  private boardT = 0;
  private warned = false;

  constructor(private g: Game) {
    setInterval(() => {
      if (this.connected && performance.now() - this.lastSend > 20000) this.raw('ping');
    }, 10000);
  }

  // ------------------------------------------------------------------ connection
  connect(room: string, name: string) {
    this.room = cleanRoom(room);
    this.name = name.trim().slice(0, 16);
    this.wanted = true;
    this.full = false;
    this.g.hud.noteHtml(`Connexion au salon « ${esc(this.room)} »…`, 3000);
    this.open();
  }

  private open() {
    clearTimeout(this.retry);
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const q = this.name ? `?name=${encodeURIComponent(this.name)}` : '';
    let ws: WebSocket;
    try {
      ws = new WebSocket(`${proto}://${location.host}/ws/${encodeURIComponent(this.room)}${q}`);
    } catch {
      this.scheduleRetry();
      return;
    }
    this.ws = ws;
    ws.onmessage = (e) => {
      if (this.ws === ws && typeof e.data === 'string') this.onMsg(e.data);
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      const was = this.connected;
      this.ws = null;
      this.connected = false;
      this.clearRemotes();
      if (was) this.g.hud.noteHtml('Connexion perdue… reconnexion', 4000);
      this.scheduleRetry();
    };
  }

  private scheduleRetry() {
    if (!this.wanted || this.full) return;
    this.tries++;
    if (this.tries === 3 && !this.warned) {
      this.warned = true;
      this.g.hud.noteHtml('Serveur multijoueur injoignable. Vous jouez en solo, nouvel essai en cours…', 6000);
    }
    this.retry = window.setTimeout(() => this.open(), Math.min(15000, 800 * 2 ** Math.min(this.tries, 5)));
  }

  private raw(s: string) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(s);
  }
  send(m: object) {
    if (!this.connected) return;
    this.raw(JSON.stringify(m));
  }

  get inviteUrl() {
    return `${location.origin}/?room=${encodeURIComponent(this.room)}`;
  }

  // ------------------------------------------------------------------ incoming
  /** extra message handlers by type (e.g. 'rob' from heists.ts); m.i = sender id */
  handlers: Record<string, (m: any) => void> = {};

  private onMsg(data: string) {
    if (data === 'pong') return;
    let m: any;
    try {
      m = JSON.parse(data);
    } catch {
      return;
    }
    if (!m || typeof m.t !== 'string') return;
    const g = this.g;
    switch (m.t) {
      case 'welcome': {
        this.myId = m.id;
        this.myName = m.name;
        this.myColor = m.color;
        this.max = m.max;
        this.connected = true;
        this.tries = 0;
        this.warned = false;
        for (const p of m.players ?? []) this.addRemote(p.id, p.name, p.color);
        history.replaceState(null, '', `?room=${encodeURIComponent(this.room)}`);
        const n = this.remotes.size + 1;
        g.hud.noteHtml(
          `Salon <b>${esc(this.room)}</b> · ${n} joueur${n > 1 ? 's' : ''} en ligne.<br>Invitez vos potes : <b>${esc(this.inviteUrl)}</b><br><b>Tab</b> scores · <b>T</b> chat`,
          10000,
        );
        this.forceSend = true;
        break;
      }
      case 'join':
        this.addRemote(m.id, m.name, m.color);
        g.hud.noteHtml(`<b style="color:${m.color}">${esc(m.name)}</b> a rejoint la partie`, 4000);
        this.forceSend = true;
        break;
      case 'leave': {
        const r = this.remotes.get(m.id);
        if (r) {
          g.hud.noteHtml(`<b style="color:${r.color}">${esc(r.name)}</b> a quitté la partie`, 4000);
          this.removeRemote(r);
        }
        g.sync.removeOwner(m.id);
        break;
      }
      case 'full':
        this.full = true;
        this.wanted = false;
        g.hud.noteHtml(`Salon plein (${m.max} joueurs max). Essayez un autre salon.`, 7000);
        break;
      case 's':
        this.onState(m as StateMsg);
        break;
      case 'f':
        this.onFire(m);
        break;
      case 'r':
        this.onRocket(m);
        break;
      case 'g':
        this.onThrow(m);
        break;
      case 'wd':
        if (m.to === this.myId) g.sync.onWd(m);
        break;
      case 'hit':
        if (m.to === this.myId) this.onHit(m);
        break;
      case 'vd':
        if (m.to === this.myId && this.myCar && !this.myCar.exploded) {
          if (g.player.inCar === this.myCar) this.blame(m.i);
          this.myCar.damage(clamp(Number(m.dmg) || 0, 0, 600), false);
        }
        break;
      case 'k':
        this.onKill(m);
        break;
      case 'chat': {
        const r = this.remotes.get(m.i);
        if (r && typeof m.m === 'string') g.hud.chatLine(`<b style="color:${r.color}">${esc(r.name)}</b> ${esc(m.m)}`);
        break;
      }
      default:
        this.handlers[m.t]?.(m);
    }
  }

  private addRemote(id: number, name: string, color: string) {
    if (id === this.myId || this.remotes.has(id)) return;
    const look = randomLook(new Rng(id * 7919 + 17));
    look.shirt = new THREE.Color(color).convertSRGBToLinear();
    const h = new Human(look);
    h.visible = false;
    this.g.peds.renderer.add(h);
    const tag = makeTag(name, color);
    tag.visible = false;
    this.g.scene.add(tag);
    this.remotes.set(id, { id, name, color, h, tag, snaps: [], off: null, lastRecv: 0, weapon: 0, car: null, carId: 0, stolen: 0, inCar: false, runT: 0, hp: 100, kills: 0, deaths: 0 });
  }

  private removeRemote(r: Remote) {
    if (r.car) this.dropCar(r, false);
    this.g.peds.renderer.remove(r.h);
    this.g.scene.remove(r.tag);
    r.tag.material.map?.dispose();
    r.tag.material.dispose();
    this.remotes.delete(r.id);
  }

  private clearRemotes() {
    for (const r of [...this.remotes.values()]) this.removeRemote(r);
    this.g.sync.clear();
  }

  private onState(m: StateMsg) {
    const r = this.remotes.get(m.i);
    if (!r || !Array.isArray(m.p)) return;
    const now = performance.now();
    const o = now - m.ts;
    // clock offset: the smallest delay seen, allowed to creep up slowly if the route gets slower
    r.off = r.off === null ? o : Math.min(o, r.off + (now - r.lastRecv) * 0.002);
    r.lastRecv = now;
    const [x, y, z, yaw, sp] = m.p;
    r.snaps.push({ t: m.ts, x, y, z, yaw, sp, c: m.c ?? null });
    if (r.snaps.length > 30) r.snaps.splice(0, r.snaps.length - 30);
    r.hp = m.hp;
    r.kills = m.kd?.[0] ?? r.kills;
    r.deaths = m.kd?.[1] ?? r.deaths;
    r.weapon = (m.w | 0) as WeaponKind;
    r.h.aim = m.a ? 1 : 0;
    r.h.aimPitch = m.ap || 0;
    const h = r.h;
    if (m.d && !h.dead) {
      h.x = x;
      h.y = y;
      h.z = z;
      h.kill(0, 1, 0);
    } else if (!m.d && h.dead) {
      // respawned
      h.dead = false;
      h.deadTime = 0;
      h.sprawl = 0;
      h.grounded = false;
      h.x = x;
      h.y = y;
      h.z = z;
      h.yaw = yaw;
      r.snaps = [r.snaps[r.snaps.length - 1]];
    }
    this.syncCar(r, m.c ?? null);
    if (m.wo) this.g.sync.onWorld(r, m.wo, m.ts);
  }

  /** Mirror the remote player's car: spawn, adopt, release or explode the local replica. */
  private syncCar(r: Remote, c: CarNet | null) {
    const g = this.g;
    if (c && c.id === r.stolen) {
      r.inCar = false;
      return;
    }
    if (!c) r.stolen = 0;
    if (r.car && !g.vehicles.list.includes(r.car)) {
      r.car = null;
      r.carId = 0;
    }
    if (!c) {
      if (r.car) this.dropCar(r, true);
      r.inCar = false;
      return;
    }
    if (r.car && r.carId !== c.id) this.dropCar(r, false);
    if (!r.car) {
      r.car = this.adopt(c) ?? g.vehicles.spawn(c.k, c.x, c.z, c.h, c.p);
      r.car.driver = 'remote';
      r.car.owner = r.id;
      r.car.inThrottle = r.car.inBrake = r.car.inSteer = 0;
      r.car.handbrake = false;
      r.carId = c.id;
    }
    const v = r.car;
    r.inCar = !!c.in;
    v.siren = !!c.si;
    v.horn = !!c.ho;
    v.inThrottle = c.th || 0;
    v.health = c.hl ?? v.health;
    v.flip = c.fl || 0;
    if (c.f && !v.onFire && !v.exploded) {
      v.onFire = true;
      v.fireT = 1e9; // the owner says when it blows
    }
    if (c.e && !v.exploded) {
      v.x = c.x;
      v.z = c.z;
      g.vehicles.explode(v);
    }
  }

  /** A car already standing where the remote car appears (same model): take it over instead of duplicating it. */
  private adopt(c: CarNet): Vehicle | null {
    const g = this.g;
    let best: Vehicle | null = null,
      bd = 4 * 4;
    // a car we simulate (traffic, parked, cop car) that this player just took
    if (c.n) {
      for (const v of g.vehicles.list) {
        if (v.nk !== c.n || v.exploded || v === g.player.inCar) continue;
        best = v;
        break;
      }
    }
    if (best) {
      best.ai = null;
      best.proxyOf = 0;
      best.nk = 0;
    }
    if (!best)
    for (const v of g.vehicles.list) {
      if (v.kind !== c.k || v.exploded || v === g.player.inCar) continue;
      if (v.driver !== 'none' && v.driver !== 'parked') continue;
      const d = (v.x - c.x) ** 2 + (v.z - c.z) ** 2;
      if (d < bd) {
        bd = d;
        best = v;
      }
    }
    if (best) {
      const i = this.abandoned.indexOf(best);
      if (i >= 0) this.abandoned.splice(i, 1);
      // our own parked car was taken by someone else: they own it now
      if (best === this.myCar) {
        this.myCar = null;
        this.forceSend = true;
      }
    }
    return best;
  }

  /** The remote player left this car: remove it, or leave it in the street as an ordinary car. */
  private dropCar(r: Remote, remove: boolean) {
    const g = this.g;
    const v = r.car!;
    r.car = null;
    r.carId = 0;
    r.inCar = false;
    if (!g.vehicles.list.includes(v)) return;
    if (remove && v !== g.player.inCar) {
      g.vehicles.remove(v);
      return;
    }
    v.driver = 'none';
    v.owner = 0;
    v.vx = v.vz = v.w = 0;
    v.inThrottle = 0;
    v.horn = false;
    v.siren = false;
    if (v.onFire) v.fireT = rand(3, 6);
    this.abandoned.push(v);
    while (this.abandoned.length > MAX_ABANDONED) {
      const o = this.abandoned.shift()!;
      if (o !== g.player.inCar && o !== this.myCar && o.driver === 'none' && g.vehicles.list.includes(o)) g.vehicles.remove(o);
    }
  }

  private onFire(m: any) {
    const g = this.g;
    const def = WEAPONS[m.w | 0];
    if (!def || !Array.isArray(m.o) || !Array.isArray(m.e)) return;
    const [ox, oy, oz] = m.o as V3;
    const [ex, ey, ez] = m.e as V3;
    const pos = { x: ox, y: oy, z: oz };
    if (def.sound) g.audio.gunshot(def.sound, pos, false);
    g.fx.muzzle(ox, oy, oz, muzzleSize(m.w | 0));
    g.fx.tracer(ox, oy, oz, ex, ey, ez, 1);
    if (m.w === 3)
      for (let i = 0; i < 2; i++) g.fx.tracer(ox, oy, oz, ex + rand(-1, 1), ey + rand(-0.6, 0.6), ez + rand(-1, 1), 1);
    const L = Math.hypot(ex - ox, ey - oy, ez - oz) || 1;
    const dx = (ex - ox) / L,
      dy = (ey - oy) / L,
      dz = (ez - oz) / L;
    if (m.k === 1) g.fx.dust(ex, ey, ez, -dx, -dy, -dz, 4);
    else if (m.k === 2) g.fx.blood_(ex, ey, ez, dx, dy, dz, 0.6);
    else if (m.k === 3) g.fx.sparks(ex, ey, ez, -dx, -dy, -dz, 5);
    else if (m.k === 4) g.fx.water(ex, ey, ez, 5);
    g.noise(ox, oz, m.w === 7 ? 60 : 45, false);
    const r = this.remotes.get(m.i);
    if (r) r.h.recoil = 1;
  }

  private onRocket(m: any) {
    const g = this.g;
    if (!Array.isArray(m.o) || !Array.isArray(m.d)) return;
    const [x, y, z] = m.o as V3;
    const [dx, dy, dz] = m.d as V3;
    const r = this.remotes.get(m.i);
    g.weapons.fireRocket(x, y, z, dx, dy, dz, false, r && r.inCar ? r.car : null, m.i);
    g.audio.gunshot('rocket', { x, y, z }, false);
    g.fx.muzzle(x, y, z, 1.2);
    g.noise(x, z, 60, false);
  }

  /** Another player's melee swing (k 0/5) or a grenade / Molotov (k 8/9) thrown by them or one of their NPCs (n). */
  private onThrow(m: any) {
    const g = this.g;
    const k = m.k | 0;
    const r = this.remotes.get(m.i);
    if (k === 0 || k === 5) {
      if (!r || r.inCar) return;
      r.h.punch = 1;
      if (k === 5) g.audio.batSwing({ x: r.h.x, y: r.h.y + 1.3, z: r.h.z });
      return;
    }
    if (!isThrowable(k) || !Array.isArray(m.o) || !Array.isArray(m.v)) return;
    const [x, y, z] = (m.o as V3).map((n) => Number(n) || 0);
    const [vx, vy, vz] = (m.v as V3).map((n) => clamp(Number(n) || 0, -40, 40));
    // their NPCs' throws (n) are not blamed on anyone (like npc hits)
    g.weapons.throwProjectile(k, x, y, z, vx, vy, vz, false, m.n ? -1 : m.i);
    if (r && !m.n) r.h.punch = 1;
    g.audio.throwWhoosh({ x, y, z });
  }

  private onHit(m: any) {
    const g = this.g;
    const pl = g.player;
    if (pl.dead) return;
    if (!m.n) this.blame(m.i);
    const fx = Number(m.fx) || pl.x,
      fz = Number(m.fz) || pl.z;
    const L = Math.hypot(pl.x - fx, pl.z - fz) || 1;
    if (!pl.inCar) g.fx.blood_(pl.x, pl.y + (m.head ? 1.65 : 1.15), pl.z, (pl.x - fx) / L, 0.1, (pl.z - fz) / L, 0.8);
    g.audio.impact('flesh', { x: pl.x, y: pl.y + 1.2, z: pl.z });
    pl.damage(clamp(Number(m.dmg) || 0, 0, 250), fx, fz, true);
  }

  private onKill(m: any) {
    const g = this.g;
    const victim = this.remotes.get(m.i);
    if (victim && !victim.h.dead) {
      const v = Array.isArray(m.v) ? (m.v as V3) : ([0, 1, 0] as V3);
      victim.h.kill(v[0], v[1], v[2], 2);
    }
    if (m.by === this.myId && m.i !== this.myId) {
      this.kills++;
      g.player.money += 1000;
      g.player.hitMark = 1;
      g.hud.noteHtml(`Vous avez buté <b style="color:${victim?.color ?? '#fff'}">${esc(victim?.name ?? '?')}</b> · +€1000`, 4000);
      this.forceSend = true;
    }
    this.feedKill(m.by | 0, m.i);
  }

  private who(id: number) {
    if (id === this.myId) return { name: this.myName, color: this.myColor };
    const r = this.remotes.get(id);
    return r ? { name: r.name, color: r.color } : null;
  }
  private feedKill(by: number, victim: number) {
    const v = this.who(victim);
    if (!v) return;
    const vb = `<b style="color:${v.color}">${esc(v.name)}</b>`;
    const k = by && by !== victim ? this.who(by) : null;
    this.g.hud.feed(k ? `<b style="color:${k.color}">${esc(k.name)}</b> <span>a buté</span> ${vb}` : `${vb} <span>est mort</span>`);
  }

  // ------------------------------------------------------------------ outgoing (called by the game)
  /** A remote player's car can be taken once they are out of it. */
  canSteal(v: Vehicle) {
    const r = this.remotes.get(v.owner);
    return !r || !r.inCar || r.car !== v;
  }

  /** We take a remote player's parked car: it becomes ours, they drop it when they see us in it. */
  steal(v: Vehicle) {
    const r = this.remotes.get(v.owner);
    if (r && r.car === v) {
      r.stolen = r.carId;
      r.car = null;
      r.carId = 0;
    }
    v.driver = 'none';
    v.owner = 0;
    if (v.onFire && v.fireT > 100) v.fireT = rand(3, 6);
  }

  /** Called by Player.damage: credit an explosion to whoever caused it. */
  onDamaged() {
    if (this.blastBy > 0) this.blame(this.blastBy);
  }

  /** Our local-only explosion (a car only we see) also hurts nearby players: we tell them. */
  blastRemotes(x: number, y: number, z: number, R: number, size: number) {
    if (!this.connected || this.blastBy !== 0) return;
    for (const r of this.remotes.values()) {
      const h = r.h;
      if (h.dead || r.snaps.length === 0) continue;
      const v = r.inCar ? r.car : null;
      const px = v ? v.x : h.x,
        py = v ? v.y : h.y,
        pz = v ? v.z : h.z;
      const d = Math.hypot(px - x, (py + 1 - y) * 0.6, pz - z);
      if (d >= R * 1.3) continue;
      const k = clamp(1 - d / (R * 1.3), 0, 1);
      this.hitPlayer(r, (v ? 25 : 120) * k * size, false, x, z);
    }
  }

  /** Who hurt us last (kill credit). */
  /** True when no other player is closer to (x,z) than we are: the spot is ours to populate. */
  mine(x: number, z: number) {
    const g = this.g;
    if (!this.connected || !this.remotes.size) return true;
    const me = (g.player.x - x) ** 2 + (g.player.z - z) ** 2;
    for (const r of this.remotes.values()) {
      if (!r.snaps.length) continue;
      if ((r.h.x - x) ** 2 + (r.h.z - z) ** 2 < me) return false;
    }
    return true;
  }

  /** Distance from (x,z) to the nearest other player (Infinity when alone). */
  minRemoteDist(x: number, z: number) {
    let best = Infinity;
    if (!this.connected) return best;
    for (const r of this.remotes.values()) {
      if (!r.snaps.length) continue;
      const d = Math.hypot(r.h.x - x, r.h.z - z);
      if (d < best) best = d;
    }
    return best;
  }

  /** Ground speed of a remote player (on foot or driving). */
  speedOf(id: number) {
    const r = this.remotes.get(id);
    if (!r) return 0;
    return r.inCar && r.car ? Math.hypot(r.car.vx, r.car.vz) : r.h.speed;
  }

  blame(id: number) {
    if (id && id !== this.myId) this.lastAtk = { id, t: performance.now() };
  }

  /** Bullets vs remote players. */
  ray(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, maxT: number, skip = 0) {
    let best: { r: Remote; t: number; head: boolean } | null = null;
    let bt = maxT;
    for (const r of this.remotes.values()) {
      const h = r.h;
      if (r.id === skip || h.dead || !h.visible || h.index < 0) continue;
      const hit = rayHuman(h, ox, oy, oz, dx, dy, dz, bt);
      if (hit && hit.t < bt) {
        bt = hit.t;
        best = { r, t: hit.t, head: hit.head };
      }
    }
    return best;
  }

  /** npc: the shot came from a ped we simulate, so the victim does not blame us for it */
  hitPlayer(r: Remote, dmg: number, head: boolean, fromX: number, fromZ: number, npc = false) {
    this.send({ t: 'hit', to: r.id, dmg: Math.round(dmg), head: head ? 1 : 0, fx: r2(fromX), fz: r2(fromZ), n: npc ? 1 : 0 });
  }

  /** Our bullet hit another player's car. */
  carShot(v: Vehicle, dmg: number, high: boolean, fromX: number, fromZ: number) {
    const r = this.remotes.get(v.owner);
    if (!r) return;
    this.send({ t: 'vd', to: r.id, dmg: Math.round(dmg) });
    if (r.inCar && r.car === v && Math.random() < (high ? 0.5 : 0.18)) this.hitPlayer(r, dmg * 0.5, false, fromX, fromZ);
  }

  /** Fists (or the bat: bigger dmg / reach) vs remote players in front of the attacker. */
  punch(att: Human, dmg = WEAPONS[0].dmg + rand(0, 8), reach = 1.9) {
    const fx = Math.sin(att.yaw),
      fz = Math.cos(att.yaw);
    for (const r of this.remotes.values()) {
      const h = r.h;
      if (h.dead || !h.visible || h.index < 0) continue;
      const dx = h.x - att.x,
        dz = h.z - att.z;
      const d = Math.hypot(dx, dz);
      if (d > reach || d < 0.01 || Math.abs(h.y - att.y) > 1.2) continue;
      if ((dx * fx + dz * fz) / d < (reach > 2 ? 0.35 : 0.45)) continue;
      const P = { x: h.x, y: h.y + 1.45, z: h.z };
      if (reach > 2) this.g.audio.batHit(P);
      else this.g.audio.punch(P);
      this.hitPlayer(r, dmg, false, att.x, att.z);
      return true;
    }
    return false;
  }

  /** k: 0 nothing, 1 wall/ground, 2 flesh, 3 metal, 4 water */
  fire(w: WeaponKind, m: THREE.Vector3, e: { x: number; y: number; z: number }, k: number) {
    this.send({ t: 'f', w, o: [r2(m.x), r2(m.y), r2(m.z)], e: [r2(e.x), r2(e.y), r2(e.z)], k });
  }

  rocket(m: THREE.Vector3, d: THREE.Vector3) {
    this.send({ t: 'r', o: [r2(m.x), r2(m.y), r2(m.z)], d: [r3(d.x), r3(d.y), r3(d.z)] });
  }

  /** A grenade / Molotov leaves our hand (npc: thrown by a ped we simulate, so nobody blames us). */
  throwable(k: 8 | 9, o: THREE.Vector3, v: THREE.Vector3, npc = false) {
    this.send({ t: 'g', k, o: [r2(o.x), r2(o.y), r2(o.z)], v: [r2(v.x), r2(v.y), r2(v.z)], n: npc ? 1 : 0 });
  }

  /** Our melee swing (fists / bat), for the animation and whoosh on the other screens. */
  swing(k: 0 | 5) {
    this.send({ t: 'g', k });
  }

  /** Fire damage to a car another player drives. */
  carBurn(v: Vehicle, dmg: number) {
    const r = this.remotes.get(v.owner);
    if (!r) return;
    this.send({ t: 'vd', to: r.id, dmg: Math.round(dmg) });
  }

  chat(text: string) {
    const t = text.trim().slice(0, 140);
    if (!t) return;
    if (t.toLowerCase() === '/btw') {
      this.g.admin.show();
      return;
    }
    if (!this.connected) {
      this.g.hud.chatLine(`<i style="opacity:.75">Le chat ne marche qu'en multijoueur</i>`);
      return;
    }
    this.send({ t: 'chat', m: t });
    this.g.hud.chatLine(`<b style="color:${this.myColor}">${esc(this.myName)}</b> ${esc(t)}`);
  }

  private onDeath() {
    const pl = this.g.player;
    const by = this.lastAtk && performance.now() - this.lastAtk.t < 6000 ? this.lastAtk.id : 0;
    this.deaths++;
    this.lastAtk = null;
    const h = pl.h;
    this.send({ t: 'k', by, v: [r2(h.vx), r2(h.vy), r2(h.vz)] });
    if (this.connected) this.feedKill(by, this.myId);
    this.forceSend = true;
  }

  private state() {
    const g = this.g;
    const pl = g.player;
    const h = pl.h;
    let c = this.myCar;
    if (c && !g.vehicles.list.includes(c)) c = this.myCar = null;
    return {
      t: 's',
      p: [r2(pl.x), r2(pl.y), r2(pl.z), r3(h.yaw), r2(h.speed)],
      a: h.aim > 0.5 ? 1 : 0,
      ap: r2(h.aimPitch),
      w: pl.inCar ? 0 : h.weapon,
      hp: Math.max(0, Math.round(pl.hp)),
      d: pl.dead ? 1 : 0,
      kd: [this.kills, this.deaths],
      c: c
        ? {
            id: c.id,
            k: c.kind,
            p: c.paintIdx,
            x: r2(c.x),
            y: r2(c.y),
            z: r2(c.z),
            h: r3(c.h),
            vx: r2(c.vx),
            vz: r2(c.vz),
            st: r2(c.steer),
            th: r2(c.inThrottle),
            hl: Math.round(c.health),
            fl: r2(c.flip),
            si: c.siren ? 1 : 0,
            ho: c.horn ? 1 : 0,
            f: c.onFire ? 1 : 0,
            e: c.exploded ? 1 : 0,
            in: pl.inCar === c ? 1 : 0,
            n: c.nk || undefined,
          }
        : null,
    };
  }

  // ------------------------------------------------------------------ per frame
  update(dt: number) {
    const g = this.g;
    const pl = g.player;
    const now = performance.now();
    // local events
    if (pl.inCar && pl.inCar !== this.myCar) {
      this.myCar = pl.inCar;
      this.forceSend = true;
    }
    if (pl.dead && !this.wasDead) this.onDeath();
    this.wasDead = pl.dead;
    // chat (T): also opens in solo (local commands)
    if (g.input.hit('KeyT') && g.started) g.hud.openChat((t) => this.chat(t));
    if (!this.connected) return;

    // send our state
    if (g.started && (this.forceSend || now - this.lastSend >= SEND_MS)) {
      const s = this.state();
      const key = JSON.stringify(s);
      // world sync rides on the state message (the relay bills per message)
      const wo = now - this.lastWorld >= 200 ? g.sync.payload() : null;
      if (wo) this.lastWorld = now;
      if (wo || this.forceSend || key !== this.lastKey || now - this.lastSend >= IDLE_MS) {
        (s as any).ts = Math.round(now);
        if (wo) (s as any).wo = wo;
        this.raw(JSON.stringify(s));
        this.lastKey = key;
        this.lastSend = now;
        this.forceSend = false;
      }
    }

    // remote players
    const cam = g.camera.position;
    const myV = pl.inCar && !pl.inCar.exploded ? pl.inCar : null;
    for (const r of this.remotes.values()) {
      this.applyRemote(r, now);
      if (myV) this.runOver(r, myV, dt);
      // name tag
      const h = r.h;
      const v = r.inCar ? r.car : null;
      const tx = v ? v.x : h.dead ? h.px : h.x,
        tz = v ? v.z : h.dead ? h.pz : h.z;
      const ty = v ? v.y + v.spec.height + 0.7 : h.dead ? h.py + 0.6 : h.y + 2.25;
      const d = Math.hypot(tx - cam.x, ty - cam.y, tz - cam.z);
      r.tag.visible = r.snaps.length > 0 && d < 400 && !(h.dead && d > 60);
      r.tag.position.set(tx, ty, tz);
      const s = Math.max(0.32, d * 0.021);
      r.tag.scale.set(s * 4, s, 1);
    }

    // scoreboard (Tab)
    const board = g.input.down('Tab');
    this.boardT -= dt;
    if (board && this.boardT <= 0) {
      this.boardT = 0.5;
      g.hud.showBoard(true, this.boardHtml());
    } else if (!board) g.hud.showBoard(false);
  }

  /** Our car hits a remote player on foot: we detect it, they take the damage. */
  private runOver(r: Remote, v: Vehicle, dt: number) {
    r.runT -= dt;
    const h = r.h;
    if (r.runT > 0 || h.dead || !h.visible) return;
    if (Math.abs(h.x - v.x) > 6 || Math.abs(h.z - v.z) > 6 || h.y > v.y + v.spec.height) return;
    const lx = h.x - v.x,
      lz = h.z - v.z;
    const s = Math.sin(v.h),
      c = Math.cos(v.h);
    const along = lx * s + lz * c,
      side = -lx * c + lz * s;
    if (Math.abs(side) > v.spec.halfW + 0.35 || along > v.spec.zF + 0.35 || along < v.spec.zB - 0.35) return;
    const pvx = v.vx + v.w * lz,
      pvz = v.vz - v.w * lx;
    const rel = Math.hypot(pvx, pvz);
    if (rel < 5) return;
    r.runT = 0.8;
    const g = this.g;
    g.audio.impact('flesh', { x: h.x, y: h.y + 1, z: h.z });
    g.audio.carCrash({ x: h.x, y: h.y + 1, z: h.z }, clamp(rel / 30, 0.2, 0.7));
    g.fx.blood_(h.x, h.y + 1, h.z, pvx / rel, 0.4, pvz / rel, 1.2);
    g.player.hitMark = 1;
    this.hitPlayer(r, (rel - 3) * 4.5, false, v.x, v.z);
  }

  private applyRemote(r: Remote, now: number) {
    const s = r.snaps;
    if (!s.length) return;
    const h = r.h;
    const rt = now - (r.off ?? 0) - DELAY_MS;
    let a = s[0],
      b = s[0];
    for (let i = s.length - 1; i >= 0; i--) {
      if (s[i].t <= rt) {
        a = s[i];
        b = s[i + 1] ?? s[i];
        break;
      }
    }
    const k = a === b ? 0 : clamp((rt - a.t) / (b.t - a.t), 0, 1);
    const ext = a === b ? clamp(rt - a.t, 0, MAX_EXTRAP_MS) / 1000 : 0;
    const cIn = !!(b.c && b.c.in);
    // car
    const v = r.car;
    if (v && b.c && b.c.id === r.carId && !v.exploded) {
      const cb = b.c;
      const ca = a.c && a.c.id === cb.id ? a.c : cb;
      v.x = lerp(ca.x, cb.x, k) + cb.vx * ext;
      v.z = lerp(ca.z, cb.z, k) + cb.vz * ext;
      v.y = lerp(ca.y, cb.y, k);
      v.h = lerpAngle(ca.h, cb.h, k);
      v.vx = lerp(ca.vx, cb.vx, k);
      v.vz = lerp(ca.vz, cb.vz, k);
      v.w = 0;
      v.steer = lerp(ca.st, cb.st, k);
    } else if (v && b.c && b.c.id === r.carId && v.exploded) {
      v.x = b.c.x;
      v.z = b.c.z;
      v.y = b.c.y;
      v.h = b.c.h;
      v.vx = v.vz = 0;
    }
    // body
    if (h.dead) return;
    if (cIn && v) {
      h.visible = false;
      h.x = v.x;
      h.z = v.z;
      h.y = v.y;
      h.speed = 0;
      h.weapon = 0;
      return;
    }
    h.visible = h.index >= 0;
    h.x = lerp(a.x, b.x, k);
    h.y = lerp(a.y, b.y, k);
    h.z = lerp(a.z, b.z, k);
    h.yaw = lerpAngle(a.yaw, b.yaw, k);
    h.speed = lerp(a.sp, b.sp, k);
    h.weapon = r.weapon;
  }

  boardHtml() {
    const rows = [{ id: this.myId, name: this.myName, color: this.myColor, kills: this.kills, deaths: this.deaths, me: true }];
    for (const r of this.remotes.values()) rows.push({ id: r.id, name: r.name, color: r.color, kills: r.kills, deaths: r.deaths, me: false });
    rows.sort((a, b) => b.kills - a.kills || a.deaths - b.deaths || a.id - b.id);
    const tr = rows
      .map(
        (p) =>
          `<tr${p.me ? ' class="me"' : ''}><td><i style="background:${p.color}"></i>${esc(p.name)}</td><td>${p.kills}</td><td>${p.deaths}</td></tr>`,
      )
      .join('');
    return `<div class="bh"><b>${esc(this.room)}</b><span>${rows.length} / ${this.max} joueurs</span></div>
      <table><thead><tr><th>Joueur</th><th>Frags</th><th>Morts</th></tr></thead><tbody>${tr}</tbody></table>
      <div class="inv">Inviter : <b>${esc(this.inviteUrl)}</b></div>`;
  }
}

function makeTag(name: string, color: string) {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 64;
  const x = c.getContext('2d')!;
  x.font = '600 30px system-ui, "Segoe UI", sans-serif';
  const w = Math.min(244, x.measureText(name).width + 34);
  const x0 = (256 - w) / 2;
  x.fillStyle = 'rgba(0,0,0,0.55)';
  x.beginPath();
  x.roundRect(x0, 10, w, 44, 10);
  x.fill();
  x.fillStyle = color;
  x.fillRect(x0 + 8, 20, 6, 24);
  x.fillStyle = '#f2f2f2';
  x.textBaseline = 'middle';
  x.fillText(name, x0 + 22, 33, w - 28);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.SpriteMaterial({ map: tex, depthTest: false, depthWrite: false, transparent: true });
  const s = new THREE.Sprite(mat);
  s.renderOrder = 999;
  return s;
}
