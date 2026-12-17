// Hidden admin menu: typed "/btw" in the chat. Mouse released, world frozen in solo (keeps running in multi).
import type { Game } from './game';
import type { CarKind, Vehicle } from './vehicles';
import type { WeaponKind } from './humans';
import { WEAPONS } from './weapons';
import { getPlaces, doorStep, placeCenter } from '../world/places';
import { SPAWNS, EIFFEL, ETOILE, districtAt, groundY, nearestEdge, lanePos, edgeHeading } from '../world/layout';
import { clamp, fmtMoney } from '../util';

const CSS = `
.pause.admin{z-index:5}
.pause.admin .pm{width:min(660px,94vw)}
.pause.admin .sub{margin-bottom:6px}
.pause.admin .st{color:#8fd99a;font-size:13px;min-height:18px;margin-bottom:4px}
.pause.admin .grid{display:grid;grid-template-columns:repeat(3,1fr);gap:7px}
.pause.admin .grid .pb{margin:0;padding:9px 10px;font-size:17px;letter-spacing:1.5px;text-align:center}
.pause.admin .grid .pb.on{background:#7fd88b}
.pause.admin .grid .pb.on:hover{background:#fff}
.pause.admin .grid.tp{grid-template-columns:repeat(2,1fr)}
.pause.admin .grid.tp .pb{display:flex;align-items:center;gap:9px;text-align:left;font:600 14px/1.2 "Helvetica Neue",Arial,sans-serif;letter-spacing:0;background:#1b1b1f;color:#eee;border:1px solid #2c2c31}
.pause.admin .grid.tp .pb:hover,.pause.admin .grid.tp .pb:focus-visible{background:#2a2a30;border-color:#e7d37a}
.pause.admin .grid.tp .pb i{flex:none;width:22px;height:22px;border-radius:50%;display:grid;place-items:center;font:bold 13px Arial,sans-serif;font-style:normal;color:#fff}
.pause.admin .grid.tp .pb small{color:#888;font-weight:400;margin-left:auto;font-size:12px;text-align:right}
.pause.admin .grid .pb.wide{grid-column:span 3}
.pause.admin .close{margin:16px 0 0}
`;

const CARS: [CarKind, string][] = [
  ['sport', 'Sportive'],
  ['police', 'Police'],
  ['taxi', 'Taxi'],
  ['van', 'Fourgon'],
  ['sedan', 'Berline'],
  ['hatch', 'Citadine'],
  ['ambulance', 'Ambulance'],
  ['firetruck', 'Pompiers'],
  ['bus', 'Bus'],
  ['moto', 'Moto'],
  ['supercar', 'Supercar'],
  ['pickup', 'Pick-up'],
];

interface Spot {
  name: string;
  icon: string;
  color: string;
  where: string;
  get: () => { x: number; z: number; yaw: number };
}

const P = { x: 0, z: 0 };

export class Admin {
  open = false;
  private el = document.createElement('div');
  private st: HTMLElement;
  private godBtn: HTMLElement;
  private spots: Spot[] = [];

  constructor(private g: Game) {
    const style = document.createElement('style');
    style.textContent = CSS;
    document.head.appendChild(style);
    this.el.className = 'pause admin';
    this.buildSpots();
    const btn = (a: string, label: string) => `<button class="pb" data-a="${a}">${label}</button>`;
    this.el.innerHTML = `
      <div class="pm">
        <h2>AD<em>M</em>IN</h2>
        <div class="sub">Échap ou Fermer pour reprendre</div>
        <div class="st"></div>
        <div class="sec">
          <h3>Joueur</h3>
          <div class="grid">
            ${btn('heal', 'SOIGNER')}${btn('god', 'INVINCIBLE')}${btn('money', '+10 000 €')}
            ${btn('guns', 'TOUTES LES ARMES')}${btn('clear', 'EFFACER RECHERCHE')}${btn('star', '+1 ÉTOILE')}
          </div>
        </div>
        <div class="sec">
          <h3>Véhicules</h3>
          <div class="grid">
            ${CARS.map(([k, n]) => btn('car:' + k, n.toUpperCase())).join('')}
            <button class="pb wide" data-a="repair">RÉPARER LE VÉHICULE ACTUEL</button>
          </div>
        </div>
        <div class="sec">
          <h3>Téléportation</h3>
          <div class="grid tp">
            ${this.spots
              .map((s, i) => `<button class="pb" data-a="tp:${i}"><i style="background:${s.color}">${s.icon}</i>${s.name}<small>${s.where}</small></button>`)
              .join('')}
          </div>
        </div>
        <button class="pb q close" data-a="close">FERMER</button>
      </div>`;
    this.st = this.el.querySelector('.st')!;
    this.godBtn = this.el.querySelector('[data-a="god"]')!;
    this.el.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest<HTMLElement>('[data-a]');
      if (b) this.act(b.dataset.a!);
    });
    // while open: the game sees no key; Échap closes
    addEventListener(
      'keydown',
      (e) => {
        if (!this.open) return;
        e.stopPropagation();
        if (e.code === 'Escape') {
          e.preventDefault();
          this.hide();
        }
      },
      true,
    );
    g.hud.root.appendChild(this.el);
  }

  private buildSpots() {
    const face = (x: number, z: number, tx: number, tz: number) => Math.atan2(tx - x, tz - z);
    const g = this.g;
    for (const p of getPlaces()) {
      const c = placeCenter(p);
      this.spots.push({ name: p.name, icon: p.icon, color: p.color, where: districtAt(c.x, c.z), get: () => doorStep(p) });
    }
    this.spots.push({
      name: 'Tour Eiffel',
      icon: '★',
      color: '#8a7a4a',
      where: 'Quai Branly',
      get: () => {
        const s = SPAWNS.player;
        return { x: s.x, z: s.z, yaw: face(s.x, s.z, EIFFEL.x, EIFFEL.z) };
      },
    });
    this.spots.push({
      name: 'Arc de Triomphe',
      icon: '★',
      color: '#8a7a4a',
      where: 'Champs-Élysées',
      get: () => {
        // sidewalk of the Champs-Élysées, between two cross streets, looking up at the Arc
        let s = g.onSidewalk(ETOILE.x + 105, ETOILE.z + 6, 0);
        for (const dx of [95, 135, 145]) {
          if (groundY(s.x, s.z) > 0.1) break;
          s = g.onSidewalk(ETOILE.x + dx, ETOILE.z + 6, 0);
        }
        return { x: s.x, z: s.z, yaw: face(s.x, s.z, ETOILE.x, ETOILE.z) };
      },
    });
    const sw = (sp: { x: number; z: number; heading: number }) => () => {
      const s = g.onSidewalk(sp.x, sp.z, sp.heading);
      return { x: s.x, z: s.z, yaw: s.h };
    };
    this.spots.push({ name: 'Hôpital', icon: 'H', color: '#d33', where: districtAt(SPAWNS.hospital.x, SPAWNS.hospital.z), get: sw(SPAWNS.hospital) });
    this.spots.push({ name: 'Commissariat', icon: 'P', color: '#2a5bd7', where: districtAt(SPAWNS.police.x, SPAWNS.police.z), get: sw(SPAWNS.police) });
  }

  show() {
    const g = this.g;
    if (!g.started || this.open) return;
    if (g.bigmap.open) g.bigmap.hide(false);
    this.open = true;
    g.hud.setPaused(false);
    this.st.textContent = '';
    this.refresh();
    this.el.classList.add('on');
    if (document.pointerLockElement) document.exitPointerLock();
  }

  /** relock = false when another overlay takes over */
  hide(relock = true) {
    if (!this.open) return;
    this.open = false;
    this.el.classList.remove('on');
    if (relock) this.g.resumePlay();
  }

  private refresh() {
    this.godBtn.textContent = `INVINCIBLE : ${this.g.god ? 'ON' : 'OFF'}`;
    this.godBtn.classList.toggle('on', this.g.god);
  }

  private say(msg: string) {
    this.st.textContent = msg;
    this.g.hud.note(msg, 2500);
    if (this.g.audio.ready) this.g.audio.uiClick();
  }

  private act(a: string) {
    const g = this.g;
    const pl = g.player;
    if (a === 'close') return this.hide();
    if (a.startsWith('car:')) return this.spawnCar(a.slice(4) as CarKind);
    if (a.startsWith('tp:')) return this.teleport(this.spots[+a.slice(3)]);
    switch (a) {
      case 'heal':
        if (pl.dead) return this.say('Trop tard : vous êtes mort');
        pl.hp = 100;
        pl.armor = 100;
        return this.say('Santé et armure au max');
      case 'god':
        g.god = !g.god;
        this.refresh();
        return this.say(g.god ? 'Invincible : ON' : 'Invincible : OFF');
      case 'money':
        pl.money += 10000;
        return this.say(`+10 000 € (total €${fmtMoney(pl.money)})`);
      case 'guns':
        for (let k = 1; k < WEAPONS.length; k++) {
          pl.give(k as WeaponKind, WEAPONS[k].maxAmmo);
          pl.ammo[k] = WEAPONS[k].maxAmmo;
          pl.clip[k] = WEAPONS[k].clip;
        }
        return this.say('Toutes les armes, munitions pleines');
      case 'clear':
        g.police.clear();
        return this.say('Recherche effacée');
      case 'star':
        if (pl.dead) return this.say('Impossible : vous êtes mort');
        if (g.police.stars >= 5) return this.say('Déjà 5 étoiles');
        g.police.wanted(g.police.stars + 1);
        return this.say(`Recherché : ${g.police.stars} étoile${g.police.stars > 1 ? 's' : ''}`);
      case 'repair':
        return this.repair();
    }
  }

  private busy() {
    const pl = this.g.player;
    if (pl.dead || pl.busted) {
      this.say('Impossible maintenant');
      return true;
    }
    return false;
  }

  private teleport(s: Spot | undefined) {
    if (!s || this.busy()) return;
    const pl = this.g.player;
    if (pl.inCar) pl.leaveCar(true);
    const t = s.get();
    const hp = pl.hp,
      armor = pl.armor;
    pl.spawnAt(t.x, t.z, t.yaw);
    pl.hp = hp;
    pl.armor = armor;
    this.say(`Téléporté : ${s.name}`);
    this.hide();
  }

  /** A free spot for a new car: the kerb lane of the nearest street, else in front of the player. */
  private carSpot() {
    const g = this.g;
    const pl = g.player;
    const x = pl.x,
      z = pl.z;
    const cands: { x: number; z: number; h: number }[] = [];
    const ne = nearestEdge(x, z);
    if (ne.d < 40) {
      const e = ne.edge;
      const lo = Math.min(e.s0, e.s1) + 6,
        hi = Math.max(e.s0, e.s1) - 6;
      for (const o of [0, 8, -8, 16, -16, 24, -24]) {
        const s = lo < hi ? clamp(ne.s + o, lo, hi) : (lo + hi) / 2;
        lanePos(e, e.lanes - 1, s, P);
        cands.push({ x: P.x, z: P.z, h: edgeHeading(e) });
      }
    }
    const yaw = pl.h.yaw;
    cands.push({ x: x + Math.sin(yaw) * 4.5, z: z + Math.cos(yaw) * 4.5, h: yaw + Math.PI / 2 });
    const free = (c: { x: number; z: number }) => g.vehicles.list.every((v) => v.exploded || (v.x - c.x) ** 2 + (v.z - c.z) ** 2 > 5.5 * 5.5);
    return cands.find(free) ?? cands[0];
  }

  private spawnCar(kind: CarKind) {
    if (this.busy()) return;
    const g = this.g;
    const pl = g.player;
    if (pl.inCar) pl.leaveCar(true);
    const s = this.carSpot();
    const v = g.vehicles.spawn(kind, s.x, s.z, s.h);
    this.enter(v);
    this.say(`${CARS.find((c) => c[0] === kind)?.[1] ?? kind} livrée`);
    this.hide();
  }

  /** Same as getting in with F (Player.tryEnter), without the search. */
  private enter(v: Vehicle) {
    const g = this.g;
    const pl = g.player;
    v.siren = false;
    v.driver = 'player';
    v.lastHitByPlayer = true;
    v.handbrake = false;
    g.vehicles.player = v;
    pl.inCar = v;
    pl.lastCar = v;
    pl.h.visible = false;
    pl.h.aim = 0;
    pl.swimming = false;
    pl.camYaw = v.h;
    if (g.audio.ready) g.audio.doorOpen({ x: v.x, y: v.y + 1, z: v.z });
    if (v.spec.siren) g.hud.note('Sirène : touche G');
  }

  private repair() {
    const g = this.g;
    const pl = g.player;
    let v = pl.inCar;
    const last = pl.lastCar;
    if (!v && last && Math.hypot(last.x - pl.x, last.z - pl.z) < 10) v = last;
    if (!v) return this.say('Pas de véhicule à réparer');
    if (v.exploded || v.sinking > 0) return this.say('Celui-là est irrécupérable');
    v.health = 1000;
    v.onFire = false;
    v.fireT = 0;
    v.smokeT = 0;
    v.fireSound?.dispose();
    v.fireSound = null;
    if (Math.abs(v.flip) > 0.3) {
      v.flip = 0;
      v.flipV = 0;
    }
    this.say('Véhicule réparé');
  }
}
