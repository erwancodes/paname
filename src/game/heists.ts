// Clerks, shop and bank robberies, apartment (save/heal), gun shop.
// Clerks are local peds (never broadcast): every client spawns the same people (seeded) at the
// same posts. A robbery is simulated by the robber's client; the others only hear about it through
// tiny, rare 'rob' messages: {t:'rob', k: place index, s: 1 started | 2 done | 3 aborted/alarm | 4 clerk killed, c?: clerk index}.
import * as THREE from 'three';
import type { Game } from './game';
import type { Ped } from './peds';
import type { WeaponKind } from './humans';
import { WEAPONS } from './weapons';
import { getPlaces, toWorld, toLocal, insidePlace, inwardYaw, type Place } from '../world/places';
import { clamp, rand, fmtMoney } from '../util';

const SAVE_KEY = 'paname.save';
const SPAWN_R = 60;
const DESPAWN_R = 100;
const SHOP_CD = 180;
const ABORT_CD = 60;
const BANK_CD = 900;
const BANK_FAIL_CD = 120;
const VAULT_TIME = 40;
const BANK_OUT_MAX = 10;
const LOW_AIM_MAX = 3;

const F = new THREE.Vector3(),
  V = new THREE.Vector3();

interface PlaceState {
  p: Place;
  cx: number;
  cz: number;
  clerks: (Ped | null)[];
  /** a clerk died or was removed: no new clerks until the local player has left (> DESPAWN_R) */
  gone: boolean;
  /** no robbery until this reaches 0 (s) */
  cd: number;
  // shop robbery (local player)
  /** -1 idle, else progress 0..1 */
  rob: number;
  lowT: number;
  /** another player is robbing this shop */
  busyT: number;
  alarmT: number;
  bellT: number;
  // bank
  heist: boolean;
  leader: boolean;
  vaultT: number;
  outT: number;
  /** a heist started by another player is running here */
  remoteT: number;
  /** the local player hurt one of its peds since last frame */
  hurt: boolean;
  vault: number;
  vaultTo: number;
}

// keys 1-9 then 0, so at most 10 entries (the bat is found on the street, not sold)
const GUN_ITEMS: { name: string; price: number; w: number }[] = [
  { name: 'Pistolet', price: 500, w: 1 },
  { name: 'Uzi', price: 1500, w: 2 },
  { name: 'Fusil à pompe', price: 2000, w: 3 },
  { name: 'Lance-roquettes', price: 8000, w: 4 },
  { name: 'Fusil d’assaut', price: 4000, w: 6 },
  { name: 'Fusil de précision', price: 6000, w: 7 },
  { name: 'Grenades ×3', price: 1500, w: 8 },
  { name: 'Cocktails Molotov ×3', price: 1000, w: 9 },
  { name: 'Armure', price: 400, w: 0 },
  { name: 'Munitions', price: 200, w: -1 },
];

const CSS = `
.hz-prompt{position:absolute;left:50%;bottom:150px;transform:translateX(-50%);background:rgba(0,0,0,.72);color:#fff;font-size:17px;padding:10px 16px;border-left:4px solid #e7d37a;white-space:nowrap;display:none}
.hz-prompt b{display:inline-block;min-width:24px;padding:1px 7px;margin-right:9px;background:#e7d37a;color:#111;text-align:center;font:600 14px ui-monospace,Consolas,monospace}
.hz-bar{position:absolute;left:50%;top:17%;width:360px;margin-left:-180px;text-align:center;font-family:Impact,"Arial Narrow Bold",sans-serif;letter-spacing:2px;color:#fff;text-shadow:0 2px 4px #000;display:none}
.hz-bar .t{font-size:26px;margin-bottom:7px;text-transform:uppercase}
.hz-bar .s{font-size:17px;letter-spacing:1px;color:#e7d37a;margin-top:6px;min-height:18px}
.hz-bar .s.red{color:#ff5a48}
.hz-bar .b{height:10px;background:rgba(0,0,0,.6);border:1px solid rgba(0,0,0,.85);position:relative;overflow:hidden}
.hz-bar .b i{position:absolute;inset:0;background:linear-gradient(#f2df86,#c9a93a);transform-origin:left;transform:scaleX(0)}
.hz-menu{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);min-width:420px;background:rgba(10,10,12,.9);border-top:4px solid #e7d37a;padding:16px 20px 14px;color:#eee;box-shadow:0 10px 40px rgba(0,0,0,.6);display:none}
.hz-menu h3{margin:0 0 10px;font:normal 32px/1 Impact,"Arial Narrow Bold",sans-serif;letter-spacing:3px;color:#e7d37a}
.hz-menu .r{display:flex;align-items:center;gap:12px;padding:7px 0;border-bottom:1px solid #222;font-size:16px}
.hz-menu .r b{width:26px;text-align:center;background:#e7d37a;color:#111;font:600 14px/22px ui-monospace,Consolas,monospace}
.hz-menu .r span{flex:1}
.hz-menu .r small{color:#999;font-size:12px;margin-left:8px}
.hz-menu .r em{font-style:normal;color:#7fd36b;font-variant-numeric:tabular-nums}
.hz-menu .r.no em{color:#ff6a5a}
.hz-menu .f{margin-top:10px;font-size:13px;color:#aaa;display:flex;justify-content:space-between}
.hz-menu .f i{font-style:normal;color:#7fd36b}
.hz-fade{position:absolute;inset:0;background:#000;opacity:0;pointer-events:none;transition:opacity .6s}
`;

const div = (cls: string, html = '') => {
  const e = document.createElement('div');
  e.className = cls;
  if (html) e.innerHTML = html;
  return e;
};

export class Heists {
  /** true while the gun-shop menu is up: the player's 1-5 weapon keys are ignored */
  shopping = false;
  private menuOf: PlaceState | null = null;
  private ps: PlaceState[] = [];
  private noiseN = 0;
  private loaded = false;
  // ui
  private promptEl = div('hz-prompt');
  private barEl = div('hz-bar', '<div class="t"></div><div class="b"><i></i></div><div class="s"></div>');
  private menuEl = div('hz-menu');
  private fadeEl = div('hz-fade');
  private last = { prompt: '', bar: '', sub: '', subRed: false, k: -1, menu: '' };

  constructor(private g: Game) {
    for (const p of getPlaces()) {
      const [cx, cz] = toWorld(p, 0, p.D / 2);
      this.ps[p.i] = {
        p,
        cx,
        cz,
        clerks: p.clerks.map(() => null),
        gone: false,
        cd: 0,
        rob: -1,
        lowT: 0,
        busyT: 0,
        alarmT: 0,
        bellT: 0,
        heist: false,
        leader: false,
        vaultT: 0,
        outT: 0,
        remoteT: 0,
        hurt: false,
        vault: 0,
        vaultTo: 0,
      };
    }
    this.noiseN = g.peds.lastNoise.n;
    g.peds.onClerk = (p, dead, byPlayer) => this.onClerk(p, dead, byPlayer);
    g.net.handlers.rob = (m) => this.onRob(m);
    // Player.start() (called after us) only places the player: the saved money / guns stay
    this.loaded = this.load();
    // ui: under the pause screen and hidden while the mouse is released
    const style = document.createElement('style');
    style.textContent = CSS;
    document.head.appendChild(style);
    const root = document.getElementById('ui') ?? document.body;
    root.prepend(this.fadeEl, this.promptEl, this.barEl, this.menuEl);
    // the solo world freezes behind the pause screen: hide our boxes right away
    document.addEventListener('pointerlockchange', () => {
      if (!document.pointerLockElement) this.render('', '', '', false, 0, null);
    });
  }

  // ------------------------------------------------------------------ save
  /** Reads the apartment save into the player. */
  private load() {
    try {
      const raw = localStorage.getItem(SAVE_KEY);
      if (!raw) return false;
      const s = JSON.parse(raw);
      if (!s || typeof s !== 'object') return false;
      const pl = this.g.player;
      const num = (v: unknown, lo: number, hi: number) => (typeof v === 'number' && Number.isFinite(v) ? clamp(v, lo, hi) : null);
      const money = num(s.money, 0, 1e9);
      if (money !== null) pl.money = Math.round(money);
      const armor = num(s.armor, 0, 100);
      if (armor !== null) pl.armor = armor;
      if (Array.isArray(s.owned) && Array.isArray(s.ammo) && Array.isArray(s.clip)) {
        for (let k = 1; k < WEAPONS.length; k++) {
          const own = !!s.owned[k];
          pl.owned[k] = own;
          pl.ammo[k] = own ? Math.round(num(s.ammo[k], 0, WEAPONS[k].maxAmmo) ?? 0) : 0;
          pl.clip[k] = own ? Math.round(num(s.clip[k], 0, WEAPONS[k].clip) ?? 0) : 0;
        }
        pl.owned[0] = true;
        if (!pl.owned[pl.weapon]) {
          let w = 0;
          for (let k = 1; k < WEAPONS.length; k++) if (pl.owned[k]) w = w || k;
          pl.weapon = w as WeaponKind;
        }
      }
      return true;
    } catch {
      return false;
    }
  }

  private save() {
    const pl = this.g.player;
    const data = { v: 1, money: Math.round(pl.money), owned: [...pl.owned], ammo: [...pl.ammo], clip: [...pl.clip], armor: Math.round(pl.armor) };
    try {
      localStorage.setItem(SAVE_KEY, JSON.stringify(data));
      return true;
    } catch {
      return false;
    }
  }

  // ------------------------------------------------------------------ clerks
  private seedOf(s: PlaceState, k: number) {
    return 7919 * (s.p.i + 1) + 104729 * k + 17;
  }

  private spawnClerks(s: PlaceState) {
    const p = s.p;
    const back = inwardYaw(p) + Math.PI; // facing the street door
    p.clerks.forEach((c, k) => {
      if (s.clerks[k]) return;
      const [x, z] = toWorld(p, c.u, c.d);
      let yaw = back;
      if (c.guard) {
        // the guard watches the lobby
        const [lx, lz] = toWorld(p, 0, p.D * 0.4);
        yaw = Math.atan2(lx - x, lz - z);
      }
      s.clerks[k] = this.g.peds.spawnClerk(p.i, x, z, yaw, c.weapon, this.seedOf(s, k), !!c.guard);
    });
  }

  private removeClerks(s: PlaceState) {
    s.clerks.forEach((c, k) => {
      if (c && !c.h.dead) this.g.peds.remove(c);
      s.clerks[k] = null;
    });
  }

  /** Clears the slots whose clerk died or was removed by someone else (respawn clean-up...). */
  private checkClerks(s: PlaceState) {
    const list = this.g.peds.list;
    s.clerks.forEach((c, k) => {
      if (!c) return;
      if (c.h.dead || !list.includes(c)) {
        s.clerks[k] = null;
        s.gone = true;
      }
    });
  }

  private onClerk(c: Ped, dead: boolean, byPlayer: boolean) {
    const s = this.ps[c.place];
    if (!s) return;
    const k = s.clerks.indexOf(c);
    if (dead) {
      s.gone = true;
      if (k >= 0) s.clerks[k] = null;
      if (!byPlayer) return;
      if (s.rob >= 0) {
        s.rob = -1;
        s.cd = Math.max(s.cd, SHOP_CD);
        this.g.hud.note('Le vendeur est mort : pas de butin.');
      } else s.cd = Math.max(s.cd, ABORT_CD);
      if (s.p.kind === 'bank') s.hurt = true;
      this.send(s, 4, k);
      return;
    }
    // hurting a bank ped starts the heist
    if (byPlayer && s.p.kind === 'bank') s.hurt = true;
  }

  // ------------------------------------------------------------------ sync
  private send(s: PlaceState, st: number, c = -1) {
    const m: Record<string, number | string> = { t: 'rob', k: s.p.i, s: st };
    if (st === 4 && c >= 0) m.c = c;
    this.g.net.send(m);
  }

  private onRob(m: { i?: unknown; k?: unknown; s?: unknown; c?: unknown }) {
    const s = typeof m.k === 'number' ? this.ps[m.k] : undefined;
    const st = m.s;
    if (!s || typeof st !== 'number' || st < 1 || st > 4) return;
    const id = typeof m.i === 'number' ? m.i : -1;
    const g = this.g;
    const pl = g.player;
    const kill = (c: Ped | null | undefined) => {
      if (!c || c.h.dead) return;
      c.cash = 0; // their copy dropped the cash
      g.peds.kill(c, 0, 0.5, 0, false);
    };
    if (s.p.kind === 'bank') {
      if (st === 1) {
        s.remoteT = VAULT_TIME + BANK_OUT_MAX + 20;
        s.alarmT = Math.max(s.alarmT, 60);
        for (const c of s.clerks) if (c && !c.h.dead) g.peds.scareClerk(c, c.armed ? id : -1, 20);
        // we are in the same bank: we join in (own timer, own stars, own loot)
        if (!s.heist && !pl.dead && !pl.inCar && insidePlace(s.p, pl.x, pl.z, -0.3)) this.startBank(s, false);
      } else if (st === 2) {
        s.remoteT = 0;
        s.cd = Math.max(s.cd, BANK_CD);
        s.vaultTo = 1;
        if (s.heist) this.bankDone(s, true);
      } else if (st === 3) {
        s.remoteT = 0;
        if (!s.heist) s.cd = Math.max(s.cd, BANK_FAIL_CD);
      } else kill(s.clerks[typeof m.c === 'number' ? m.c : -1]);
      return;
    }
    const c = s.clerks[0];
    if (st === 4) {
      s.busyT = 0;
      s.cd = Math.max(s.cd, ABORT_CD);
      kill(c);
      return;
    }
    if (st === 1) s.busyT = 20;
    else {
      s.busyT = 0;
      s.cd = Math.max(s.cd, st === 2 ? SHOP_CD : ABORT_CD);
      if (st === 3) s.alarmT = Math.max(s.alarmT, 25);
    }
    if (c && !c.h.dead) g.peds.scareClerk(c, -1, st === 1 ? 12 : 6);
  }

  // ------------------------------------------------------------------ helpers
  /** Is the local player aiming a gun at this ped (within maxDeg of the crosshair, < 12 m)? */
  private aimAt(c: Ped | null, maxDeg: number) {
    const pl = this.g.player;
    if (!c || c.h.dead || !pl.aiming || pl.weapon <= 0 || pl.inCar || pl.dead) return false;
    const h = c.h;
    if (Math.hypot(h.x - pl.x, h.z - pl.z) > 12) return false;
    const cam = this.g.camera;
    cam.getWorldDirection(F);
    V.set(h.x, h.y + 1.2, h.z).sub(cam.position).normalize();
    return F.dot(V) > Math.cos((maxDeg * Math.PI) / 180);
  }

  private lootAt(s: PlaceState, total: number, n: number, spreadU: number, spreadD: number) {
    const p = s.p;
    let left = total;
    for (let i = 0; i < n; i++) {
      const amt = i === n - 1 ? left : Math.min(left, Math.round((total / n) * rand(0.75, 1.25)));
      left -= amt;
      if (amt <= 0) continue;
      const [x, z] = toWorld(p, p.loot.u + rand(-spreadU, spreadU), p.loot.d + rand(-spreadD, spreadD));
      const pk = this.g.pickups.add('cash', x, z, 0, amt, 0);
      pk.life = 180;
    }
  }

  /** Local player on foot within an interact anchor. */
  private near(a: { u: number; d: number; r: number } | null, s: PlaceState) {
    if (!a) return false;
    const pl = this.g.player;
    if (pl.dead || pl.inCar || pl.busted) return false;
    const [x, z] = toWorld(s.p, a.u, a.d);
    return Math.hypot(pl.x - x, pl.z - z) < a.r && Math.abs(pl.y - s.p.y0) < 2;
  }

  // ------------------------------------------------------------------ shop robbery
  private shopStart(s: PlaceState) {
    s.rob = 0;
    s.lowT = 0;
    const c = s.clerks[0];
    if (c) this.g.peds.scareClerk(c, -1, 3);
    this.g.hud.note('Braquage ! Gardez le vendeur en joue.', 3500);
    this.send(s, 1);
  }

  private shopAbort(s: PlaceState, why: string) {
    const g = this.g;
    s.rob = -1;
    s.cd = Math.max(s.cd, ABORT_CD);
    s.alarmT = Math.max(s.alarmT, 25);
    s.bellT = 0;
    g.police.wanted(2);
    g.hud.note(why, 4500);
    this.send(s, 3);
  }

  private shopDone(s: PlaceState) {
    const g = this.g;
    const bijou = s.p.kind === 'bijou';
    const total = Math.round(bijou ? rand(3000, 6000) : rand(600, 2000));
    s.rob = -1;
    s.cd = Math.max(s.cd, SHOP_CD);
    this.lootAt(s, total, bijou ? 6 : 4, 0.5, 0.25);
    g.police.wanted(bijou ? 3 : 2);
    g.hud.big('BRAQUAGE RÉUSSI', '#7fd36b', 4);
    g.hud.note(`Butin : €${fmtMoney(total)} sur le comptoir. Filez !`, 5000);
    const c = s.clerks[0];
    if (c) g.peds.scareClerk(c, -1, 6);
    this.send(s, 2);
  }

  private updateShop(s: PlaceState, dt: number, inside: boolean, onFoot: boolean) {
    const c = s.clerks[0];
    const pl = this.g.player;
    if (s.rob < 0) {
      if (s.cd > 0 || s.busyT > 0 || !c || c.h.dead || c.hostile || !inside || !onFoot) return;
      if (this.aimAt(c, 15)) this.shopStart(s);
      return;
    }
    if (!c || c.h.dead) {
      s.rob = -1;
      s.cd = Math.max(s.cd, SHOP_CD);
      return;
    }
    if (pl.dead || pl.busted) {
      this.shopAbort(s, 'Braquage raté.');
      return;
    }
    if (pl.inCar || !insidePlace(s.p, pl.x, pl.z, -0.4)) {
      this.shopAbort(s, 'Vous êtes sorti : l’alarme sonne !');
      return;
    }
    this.g.peds.scareClerk(c, -1, 2);
    if (this.aimAt(c, 25)) {
      s.lowT = 0;
      s.rob += dt / (s.p.kind === 'bijou' ? 10 : 8);
    } else {
      s.lowT += dt;
      if (s.lowT > LOW_AIM_MAX) {
        this.shopAbort(s, 'Vous avez baissé votre arme : l’alarme sonne !');
        return;
      }
    }
    if (s.rob >= 1) this.shopDone(s);
  }

  // ------------------------------------------------------------------ bank
  private startBank(s: PlaceState, leader: boolean) {
    const g = this.g;
    s.heist = true;
    s.leader = leader;
    s.vaultT = VAULT_TIME;
    s.outT = 0;
    s.hurt = false;
    s.alarmT = Math.max(s.alarmT, 60);
    s.bellT = 0;
    g.police.wanted(3);
    for (const c of s.clerks) if (c && !c.h.dead) g.peds.scareClerk(c, c.armed ? 0 : -1, 5);
    g.hud.big('BRAQUAGE !', '#ff4b3b', 3);
    g.hud.note('Tenez la banque le temps d’ouvrir le coffre.', 5000);
    if (leader) this.send(s, 1);
  }

  private bankFail(s: PlaceState, why: string) {
    s.heist = false;
    s.cd = Math.max(s.cd, BANK_FAIL_CD);
    this.g.hud.note(why, 5000);
    if (s.leader) this.send(s, 3);
  }

  /** fromNet: the leader told us the vault is open (no echo) */
  private bankDone(s: PlaceState, fromNet = false) {
    const g = this.g;
    if (!s.heist) return;
    s.heist = false;
    s.vaultTo = 1;
    s.cd = Math.max(s.cd, BANK_CD);
    s.alarmT = Math.max(s.alarmT, 40);
    const total = Math.round(rand(15000, 30000) / 10) * 10;
    this.lootAt(s, total, 7, 0.9, 0.45);
    g.police.wanted(4);
    g.hud.big('COFFRE OUVERT', '#e7d37a', 4);
    g.hud.note(`€${fmtMoney(total)} dans le coffre. Ramassez tout et filez !`, 6000);
    if (!fromNet) this.send(s, 2);
  }

  private updateBank(s: PlaceState, dt: number, inside: boolean, onFoot: boolean, shot: boolean) {
    const g = this.g;
    const pl = g.player;
    const hurt = s.hurt;
    s.hurt = false;
    if (!s.heist) {
      if (s.cd <= 0 && inside && onFoot) {
        let go = hurt || shot;
        if (!go && pl.aiming && pl.weapon > 0) for (const c of s.clerks) if (this.aimAt(c, 25)) go = true;
        // another player's heist is already running here: we join it (no message)
        if (go) this.startBank(s, s.remoteT <= 0);
      }
    } else if (pl.dead || pl.busted) this.bankFail(s, 'Braquage de la banque raté.');
    else {
      const inB = !pl.inCar && insidePlace(s.p, pl.x, pl.z, -0.4);
      if (inB) {
        s.outT = 0;
        s.vaultT -= dt;
      } else {
        s.outT += dt;
        if (s.outT > BANK_OUT_MAX) this.bankFail(s, 'Vous avez quitté la banque : braquage raté.');
      }
      if (s.heist) {
        s.alarmT = Math.max(s.alarmT, 40);
        for (const c of s.clerks) {
          if (!c || c.h.dead) continue;
          if (!c.armed) g.peds.scareClerk(c, -1, 3);
          else if (!c.hostile && inB) g.peds.scareClerk(c, 0);
        }
        if (s.vaultT <= 0) this.bankDone(s);
      }
    }
    // vault door: opens after a heist, closes again once the cooldown is over and nobody is inside
    const v = s.p.vault;
    if (!v) return;
    if (s.vaultTo > 0 && s.cd <= 0 && !s.heist) {
      const [u, d] = toLocal(s.p, pl.x, pl.z);
      if (!(Math.abs(u) < s.p.W / 2 && d > v.d0 - 0.6 && d < s.p.D + 0.5)) s.vaultTo = 0;
    }
    if (s.vault !== s.vaultTo) {
      const was = s.vault;
      s.vault = s.vaultTo > s.vault ? Math.min(s.vaultTo, s.vault + dt / 2.5) : Math.max(s.vaultTo, s.vault - dt / 2.5);
      const k = s.vault * s.vault * (3 - 2 * s.vault);
      g.city.interiors.setVault(s.p.i, k);
      if (was === 0 || s.vault === 0) g.audio.doorOpen({ x: s.cx, y: s.p.y0 + 1.2, z: s.cz });
    }
    // closed vault: the door gap has no collider, keep the local player out of it
    if (s.vault < 0.7 && !pl.inCar && !pl.dead) {
      const h = pl.h;
      const [u, d] = toLocal(s.p, h.x, h.z);
      const r = 0.35;
      const half = Math.max(-v.u0, v.u1);
      if (Math.abs(u) < half + r && d > v.d0 - r && d < v.d1 + r) {
        const nd = d < (v.d0 + v.d1) / 2 ? v.d0 - r : v.d1 + r;
        const [x, z] = toWorld(s.p, u, nd);
        h.x = x;
        h.z = z;
      }
    }
  }

  // ------------------------------------------------------------------ gun shop
  private buy(k: number) {
    const g = this.g;
    const pl = g.player;
    const it = GUN_ITEMS[k];
    if (!it) return;
    if (pl.money < it.price) {
      g.hud.note('Pas assez d’argent.', 2500);
      return;
    }
    if (it.w === 0) {
      if (pl.armor >= 100) {
        g.hud.note('Armure déjà au maximum.', 2500);
        return;
      }
      pl.armor = 100;
      g.hud.note('Gilet pare-balles', 2500);
    } else {
      const w = (it.w < 0 ? pl.weapon : it.w) as WeaponKind;
      // generic ammo is for guns only: grenades / Molotovs are bought by three, the bat needs none
      if (w <= 0 || (it.w < 0 && (w === 5 || w >= 8))) {
        g.hud.note('Prenez une arme à feu en main d’abord (molette).', 2500);
        return;
      }
      const def = WEAPONS[w];
      if (pl.owned[w] && pl.ammo[w] >= def.maxAmmo) {
        g.hud.note(w >= 8 ? 'Vous en portez déjà le maximum.' : 'Munitions au maximum.', 2500);
        return;
      }
      const amt = w >= 8 ? 3 : w === 4 ? (it.w < 0 ? 3 : 4) : def.clip * (it.w < 0 ? 3 : 4);
      const first = !pl.owned[w];
      pl.give(w, amt);
      g.hud.note(first ? `${def.name} acheté` : `Munitions : ${def.name}`, 2500);
    }
    pl.money -= it.price;
    g.audio.pickup();
  }

  private menuHtml() {
    const pl = this.g.player;
    let h = '<h3>ARMURERIE</h3>';
    GUN_ITEMS.forEach((it, k) => {
      let note = '';
      if (it.w >= 8) note = pl.owned[it.w] ? `en poche : ${pl.clip[it.w] + pl.ammo[it.w]}` : '';
      else if (it.w > 0 && pl.owned[it.w]) note = 'possédé : + munitions';
      else if (it.w < 0) note = pl.weapon > 0 && pl.weapon !== 5 && pl.weapon < 8 ? WEAPONS[pl.weapon].name : 'aucune arme à feu en main';
      else if (it.w === 0) note = `${Math.round(pl.armor)} / 100`;
      h += `<div class="r${pl.money < it.price ? ' no' : ''}"><b>${k === 9 ? 0 : k + 1}</b><span>${it.name}<small>${note}</small></span><em>€${fmtMoney(it.price)}</em></div>`;
    });
    h += `<div class="f"><span>E : fermer</span><span>Argent : <i>€${fmtMoney(pl.money)}</i></span></div>`;
    return h;
  }

  private closeMenu() {
    this.shopping = false;
    this.menuOf = null;
  }

  // ------------------------------------------------------------------ apartment
  private sleep() {
    const g = this.g;
    const pl = g.player;
    if (g.police.stars > 0) {
      g.hud.note('Semez la police d’abord.', 3000);
      return;
    }
    pl.hp = 100;
    const ok = this.save();
    this.fadeEl.style.opacity = '1';
    setTimeout(() => (this.fadeEl.style.opacity = '0'), 900);
    g.hud.note(ok ? 'Bien dormi. Santé au maximum, partie sauvegardée.' : 'Santé au maximum (sauvegarde impossible).', 4000);
  }

  // ------------------------------------------------------------------ update
  update(dt: number) {
    const g = this.g;
    const pl = g.player;
    const inp = g.input;
    if (this.loaded && g.started) {
      this.loaded = false;
      g.hud.note('Partie chargée.', 3000);
    }
    const onFoot = !pl.dead && !pl.busted && !pl.inCar;
    // a loud noise since last frame, fired by us?
    const nz = g.peds.lastNoise;
    const newNoise = nz.n !== this.noiseN;
    this.noiseN = nz.n;
    const shotBy = newNoise && pl.near(nz.x, nz.z, 2.5);
    let prompt = '';
    let bar = '';
    let sub = '';
    let subRed = false;
    let prog = 0;
    let menuAt: PlaceState | null = null;
    const ePressed = inp.hit('KeyE');
    let eUsed = false;

    for (const s of this.ps) {
      if (!s) continue;
      s.cd = Math.max(0, s.cd - dt);
      s.busyT = Math.max(0, s.busyT - dt);
      s.remoteT = Math.max(0, s.remoteT - dt);
      const dist = Math.hypot(pl.x - s.cx, pl.z - s.cz);
      // clerks come and go with the local player
      if (dist > DESPAWN_R) {
        this.removeClerks(s);
        s.gone = false;
      } else {
        this.checkClerks(s);
        if (dist < SPAWN_R && !s.gone) this.spawnClerks(s);
      }
      // alarm bell
      if (s.alarmT > 0) {
        s.alarmT -= dt;
        s.bellT -= dt;
        if (s.bellT <= 0) {
          s.bellT = 1.2;
          if (dist < 120) g.audio.alarm({ x: s.cx, y: s.p.y0 + 3, z: s.cz });
        }
      }
      const kind = s.p.kind;
      const inside = !pl.dead && insidePlace(s.p, pl.x, pl.z, 0.1);
      if (kind === 'shop' || kind === 'tabac' || kind === 'bijou') {
        this.updateShop(s, dt, inside, onFoot);
        if (s.rob >= 0) {
          bar = 'Braquage…';
          prog = s.rob;
          if (s.lowT > 0) {
            sub = `Gardez-le en joue ! ${Math.ceil(LOW_AIM_MAX - s.lowT)}`;
            subRed = true;
          } else sub = 'Gardez le vendeur en joue';
        }
        const c = s.clerks[0];
        const calm = !!c && !c.h.dead && !c.hostile && c.state !== 'cower' && s.rob < 0;
        if (kind !== 'bijou' && calm && this.near(s.p.interact, s)) {
          prompt = '<b>E</b>acheter un en-cas (€10)';
          if (ePressed && !eUsed) {
            eUsed = true;
            if (pl.hp >= 100) g.hud.note('Vous n’avez pas faim.', 2000);
            else if (pl.money < 10) g.hud.note('Pas assez d’argent.', 2000);
            else {
              pl.money -= 10;
              pl.hp = Math.min(100, pl.hp + 30);
              g.audio.pickup();
              g.hud.note('En-cas : +30 santé', 2000);
            }
          }
        } else if (inside && onFoot && calm && s.cd <= 0 && s.busyT <= 0 && pl.weapon > 0 && !prompt)
          prompt = '<b>Clic droit</b>visez le vendeur pour le braquer';
      } else if (kind === 'bank') {
        this.updateBank(s, dt, inside, onFoot, shotBy && insidePlace(s.p, nz.x, nz.z, -0.5));
        if (s.heist) {
          if (s.outT > 0) {
            bar = 'Retournez dans la banque !';
            sub = `${Math.ceil(BANK_OUT_MAX - s.outT)} s`;
            subRed = true;
          } else {
            bar = 'Ouverture du coffre';
            sub = `0:${String(Math.max(0, Math.ceil(s.vaultT))).padStart(2, '0')}`;
          }
          prog = 1 - Math.max(0, s.vaultT) / VAULT_TIME;
        } else if (inside && onFoot && s.cd <= 0 && pl.weapon > 0 && !prompt) prompt = '<b>Clic droit</b>braquez la banque';
      } else if (kind === 'apt') {
        if (this.near(s.p.interact, s)) {
          prompt = '<b>E</b>dormir (soigner et sauvegarder)';
          if (ePressed && !eUsed) {
            eUsed = true;
            this.sleep();
          }
        }
      } else if (kind === 'gun') {
        const c = s.clerks[0];
        const open = !!c && !c.h.dead && !c.hostile && c.state !== 'cower';
        const a = s.p.interact;
        if (this.shopping && this.menuOf === s) {
          const [x, z] = a ? toWorld(s.p, a.u, a.d) : [s.cx, s.cz];
          const far = !a || Math.hypot(pl.x - x, pl.z - z) > a.r + 1.5;
          if (!open || far || !onFoot || g.paused || (ePressed && !eUsed)) {
            if (ePressed) eUsed = true;
            this.closeMenu();
          } else {
            menuAt = s;
            for (let k = 0; k < GUN_ITEMS.length; k++) {
              const key = k === 9 ? '0' : String(k + 1);
              if (inp.hit('Digit' + key) || inp.hit('Numpad' + key)) this.buy(k);
            }
          }
        } else if (open && this.near(a, s)) {
          prompt = '<b>E</b>armurerie';
          if (ePressed && !eUsed) {
            eUsed = true;
            this.shopping = true;
            this.menuOf = s;
            menuAt = s;
            g.audio.uiClick();
          }
        }
      }
    }
    if (!menuAt && this.shopping) this.closeMenu();
    this.render(prompt, bar, sub, subRed, prog, menuAt);
  }

  // ------------------------------------------------------------------ ui
  private render(prompt: string, bar: string, sub: string, subRed: boolean, prog: number, menuAt: PlaceState | null) {
    const g = this.g;
    // input.enabled is off behind the pause screen, overlays (admin, big map) and the chat
    if (!g.started || g.paused || !g.input.enabled || g.player.dead) {
      prompt = bar = '';
      menuAt = null;
    }
    const L = this.last;
    if (menuAt) prompt = '';
    if (prompt !== L.prompt) {
      L.prompt = prompt;
      this.promptEl.innerHTML = prompt;
      this.promptEl.style.display = prompt ? 'block' : 'none';
    }
    if (bar !== L.bar) {
      L.bar = bar;
      (this.barEl.firstChild as HTMLElement).textContent = bar;
      this.barEl.style.display = bar ? 'block' : 'none';
    }
    if (bar) {
      const k = Math.round(clamp(prog, 0, 1) * 200) / 200;
      if (k !== L.k) {
        L.k = k;
        (this.barEl.querySelector('.b i') as HTMLElement).style.transform = `scaleX(${k})`;
      }
      if (sub !== L.sub || subRed !== L.subRed) {
        L.sub = sub;
        L.subRed = subRed;
        const el = this.barEl.lastChild as HTMLElement;
        el.textContent = sub;
        el.classList.toggle('red', subRed);
      }
    }
    const menu = menuAt ? this.menuHtml() : '';
    if (menu !== L.menu) {
      L.menu = menu;
      this.menuEl.innerHTML = menu;
      this.menuEl.style.display = menu ? 'block' : 'none';
    }
  }
}
