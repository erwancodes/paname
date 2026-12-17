// Date: wholesome role-play. Chat someone up in the street, go on dates, move in together, get married, have kids.
// The partner and the kids are ordinary non-proxy peds driven by a brain (p.keep = true): friends see them through
// the normal ped sync, and we never touch proxies (other players' families). Saved in localStorage 'paname.date'.
import * as THREE from 'three';
import type { Game } from './game';
import { pedLook, type Ped } from './peds';
import { OUTFIT, HIP_H } from './humans';
import type { Vehicle } from './vehicles';
import { Rng, clamp, dampAngle, fmtMoney, rand } from '../util';
import { getPlaces, type Place } from '../world/places';
import { EIFFEL, ETOILE, TROCA, CONCORDE, TUILERIES, LOUVRE, RIVER, inRect, groundY } from '../world/layout';
import { DateUI } from './dating-ui';

const SAVE_KEY = 'paname.date';
const MEET_R = 2.5; // reach to chat someone up
const TALK_R = 2.2; // reach to open the partner / kid menu
const HOME_IN = 90; // the family appears at home inside this radius around the apartment
const HOME_OUT = 115; // and is removed past this one
const BABY_MS = 180_000; // real time between "Vous attendez un enfant !" and the birth
const HOSPITAL_MS = 120_000;
const MAX_KIDS = 3;
const RING = 5000;
const SIX_H = 6 * 3600_000;

const GIFTS = [
  { name: 'Fleurs', price: 50, aff: 4, say: 'Des fleurs ! C’est adorable, merci.' },
  { name: 'Chocolats', price: 80, aff: 6, say: 'Mes préférés ! Tu me gâtes.' },
  { name: 'Bijou', price: 1500, aff: 15, say: 'Il est magnifique… merci !' },
] as const;

const F_NAMES = ['Camille', 'Léa', 'Manon', 'Chloé', 'Inès', 'Sarah', 'Emma', 'Julie', 'Clara', 'Pauline', 'Lucie', 'Mathilde', 'Juliette', 'Anaïs', 'Margaux', 'Élodie', 'Laura', 'Marion', 'Céline', 'Nadia', 'Yasmine', 'Sofia', 'Amandine', 'Charlotte', 'Océane', 'Héloïse', 'Louise', 'Alice', 'Zoé', 'Aurélie', 'Salomé', 'Maëlle'];
const M_NAMES = ['Lucas', 'Hugo', 'Thomas', 'Nicolas', 'Julien', 'Maxime', 'Antoine', 'Mehdi', 'Karim', 'Théo', 'Louis', 'Arthur', 'Paul', 'Romain', 'Alexandre', 'Baptiste', 'Adrien', 'Quentin', 'Vincent', 'Mathieu', 'Samuel', 'Yanis', 'Bastien', 'Florian', 'Clément', 'Raphaël', 'Gabriel', 'Victor', 'Simon', 'Jules', 'Benoît', 'Olivier'];
const KF_NAMES = ['Lina', 'Rose', 'Jade', 'Ambre', 'Mia', 'Léna', 'Agathe', 'Romane', 'Iris', 'Anna', 'Lou', 'Nina'];
const KM_NAMES = ['Léo', 'Noah', 'Gabin', 'Timéo', 'Nathan', 'Sacha', 'Malo', 'Eliott', 'Adam', 'Robin', 'Tom', 'Marius'];

// Chatting someone up: 3 steps, 2 variants each. ans[style][variant], style 0 = compliment, 1 = humour, 2 = direct.
// {N} name, {e} their gender ending, {p} the player's gender ending.
const DIALOG = [
  {
    ask: ['Oui ? Je peux vous aider ?', 'Euh… bonjour ?'],
    ans: [
      ['Pardon de vous déranger, mais votre sourire m’a arrêté{p} net.', 'Excusez-moi… vous avez beaucoup d’allure, vous savez ?'],
      ['Vous auriez un plan de Paris ? Je me suis perdu{p} dans vos yeux.', 'Il paraît que Paris est la ville de l’amour… on vérifie ?'],
      ['Bonjour ! Je vous ai vu{p} passer et j’avais envie de vous parler.', 'Salut ! Je voulais simplement faire votre connaissance.'],
    ],
  },
  {
    ask: ['Ah… enchanté{e} ! Moi c’est {N}. Vous faites quoi dans la vie ?', 'Bon, d’accord… je m’appelle {N}. Vous êtes du quartier ?'],
    ans: [
      ['Rien d’aussi passionnant que de vous rencontrer.', 'Depuis cinq minutes, ce quartier me plaît beaucoup plus.'],
      ['Officiellement ? Touriste professionnel{p} à plein temps.', 'Je cherche la sortie du périph’ depuis 2019.'],
      ['Un peu de tout. Mais là, j’aimerais surtout mieux vous connaître.', 'Pas vraiment. Mais j’y passerais bien plus de temps avec vous.'],
    ],
  },
  {
    ask: ['Et donc… qu’est-ce que vous me proposez ?', 'Bon… et maintenant ?'],
    ans: [
      ['Une balade au bord de la Seine, avec la plus belle personne du quartier.', 'Laissez-moi vous montrer Paris, vous le méritez.'],
      ['Un tour de Paris, guide à moitié compétent inclus.', 'Je connais une vue presque aussi belle que vous.'],
      ['Venez avec moi, on va boire un verre.', 'On fait un bout de chemin ensemble ?'],
    ],
  },
];
// reaction to an answer: [good | ok | bad][style]
const REACT = [
  ['{Il} rougit un peu.', '{Il} éclate de rire.', '{Il} apprécie votre franchise.'],
  ['{Il} sourit poliment.', '{Il} esquisse un sourire.', '{Il} hoche la tête.'],
  ['{Il} lève les yeux au ciel.', '{Il} ne rit pas du tout.', '{Il} recule d’un pas.'],
];
const YES = ['Avec plaisir !', 'Allez… pourquoi pas !', 'D’accord, je vous suis !'];
const NO = ['Désolé{e}, je suis pressé{e}… bonne journée !', 'Non merci, sans façon.', 'C’est gentil, mais non merci.'];
const TALK = ['{N} vous raconte sa journée.', 'Vous refaites le monde avec {N}.', '{N} rit à votre blague.', 'Vous parlez de vos films préférés avec {N}.', '{N} vous parle de ses rêves de voyage.', 'Vous comparez vos meilleures adresses de Paris avec {N}.'];
const PLAY = ['Partie de chat avec {N} !', '{N} vous montre son dessin.', '{N} éclate de rire.', 'Partie de cache-cache avec {N}.'];
const PERMS = [0, 1, 2, 0, 2, 1, 1, 0, 2, 1, 2, 0, 2, 0, 1, 2, 1, 0];
const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'];
const DIGITS = ['Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7', 'Digit8', 'Digit9', 'Digit0'];
const NUMPAD = ['Numpad1', 'Numpad2', 'Numpad3', 'Numpad4', 'Numpad5', 'Numpad6', 'Numpad7', 'Numpad8', 'Numpad9', 'Numpad0'];

// follow slots behind the player (side, back): partner on the right, kids around
const SLOTS = [1.1, 0.6, -1.1, 0.6, 0.6, 1.6, -0.6, 1.6];
// apartment floor spots (local u, d) the family wanders between
const HOME_WP = [0, 3, 1.0, 5.6, -0.8, 6.0, 2.0, 6.85, -1.2, 3.6, 2.7, 2.2, -1.0, 1.0, -0.5, 4.5, 0.6, 2.0];
// seats: centre u, d · approach u, d · facing du, dd · seat top above the floor (sofa ×2, dining chairs ×2)
const SEATS = [3.42, 3.65, 2.78, 3.65, -1, 0, 0.56, 3.42, 4.55, 2.78, 4.55, -1, 0, 0.56, -2.4, 1.1, -1.55, 1.1, 0, 1, 0.46, -2.4, 2.7, -1.55, 2.7, 0, -1, 0.46];

const SPOTS = ['la tour Eiffel', 'l’Arc de Triomphe', 'le Trocadéro', 'les Tuileries', 'le Louvre', 'la Concorde', 'les quais de Seine', 'la Seine depuis un pont'];
function spotAt(x: number, z: number) {
  if (Math.hypot(x - EIFFEL.x, z - EIFFEL.z) < 75) return 0;
  if (Math.hypot(x - ETOILE.x, z - ETOILE.z) < 90) return 1;
  if (inRect(TROCA, x, z)) return 2;
  if (inRect(TUILERIES, x, z)) return 3;
  if (inRect(LOUVRE, x, z)) return 4;
  if (inRect(CONCORDE, x, z)) return 5;
  if ((z >= RIVER.quayN - 3 && z <= RIVER.z0) || (z >= RIVER.z1 && z <= RIVER.quayS + 3)) return 6;
  if (z > RIVER.z0 && z < RIVER.z1 && groundY(x, z) >= 0) return 7;
  return -1;
}

const CAMDIR = new THREE.Vector3();
const TMP = { x: 0, z: 0 };

const mmss = (ms: number) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
function nameFor(seed: number, female: boolean, kid: boolean) {
  const r = new Rng((seed ^ 0x9e3779b9) >>> 0);
  return r.pick(kid ? (female ? KF_NAMES : KM_NAMES) : female ? F_NAMES : M_NAMES);
}

type Mode = 'follow' | 'wait' | 'home' | 'leave' | 'away';
type MenuKind = 'meet' | 'main' | 'gift' | 'break' | 'kid' | 'phone';

interface Row {
  id: string;
  label: string;
  sub: string;
  price: string;
  ok: boolean;
  why: string;
}

interface Meet {
  p: Ped;
  step: number;
  score: number;
  fav: number;
  sec: number;
  open: number;
  vars: number[];
  order: number[];
  react: string;
  name: string;
  female: boolean;
}

/** The partner or one of the kids: who they are (saved) and how their ped behaves (not saved). */
class Member {
  p: Ped | null = null;
  mode: Mode = 'away';
  riding: Vehicle | null = null;
  /** real time (ms) they come back from hospital; 0 = fine */
  hospital = 0;
  deadT = -1;
  hp = 100;
  hitT = 0;
  /** stand still: the player has their menu open */
  hold = 0;
  moving = false;
  chkT = 0;
  cx = 0;
  cz = 0;
  sideT = 0;
  side = 1;
  stuck = 0;
  tpT = 0;
  scareT = 0;
  hopT = 0;
  hasL = false;
  lx = 0;
  lz = 0;
  leaveT = 0;
  /** remove the ped at the next update (set by the brain, which runs inside the ped loop) */
  drop = false;
  /** home: wander point index, -1 idle, -2 walking to `seat` */
  wp = -1;
  lastWp = -1;
  idleT = 0;
  seat = -1;
  run = false;
  inPl: Place | null = null;
  playT = 0;
  slot = 0;
  brain: (p: Ped, dt: number) => void = () => {};
  constructor(
    public kid: boolean,
    public seed: number,
    public name: string,
    public female: boolean,
    public born: number,
  ) {}
}

export class Dating {
  partner: Member | null = null;
  kids: Member[] = [];
  /** affection 0..100 */
  aff = 0;
  /** 1 Rencontre, 2 Rendez-vous, 3 En couple (never goes down) */
  stage = 0;
  live = false;
  engaged = false;
  married = false;
  engagedAt = 0;
  /** real time (ms) the baby arrives; 0 = none on the way */
  babyAt = 0;

  private ui = new DateUI();
  private all: Member[] = [];
  private places: Place[];
  private apt: Place | null;
  private aptX = 0;
  private aptZ = 0;
  private doorX = 0;
  private doorZ = 0;
  private hw = new Float32Array(HOME_WP.length);
  /** per seat: centre x, z · approach x, z · yaw · seat top y */
  private seatW = new Float32Array((SEATS.length / 7) * 6);
  private seatBy: (Member | null)[] = [null, null, null, null];
  /** E spots of other modules (bed, counters, casino games): x, z, r */
  private anchors: number[] = [];

  private t = 0;
  private now = 0;
  private begun = false;
  private offline = 0;
  private cool = new Map<number, number>();
  private meet: Meet | null = null;
  private menuKind: MenuKind | null = null;
  private menuM: Member | null = null;
  private rows: Row[] = [];
  private menuHtml = '';
  private menuT = 0;
  private menuDirty = false;
  private promptHtml = '';
  private promptTgt: object | null = null;
  private cand: Ped | null = null;
  private near: Member | null = null;
  private plPl: Place | null = null;
  private noiseN = 0;
  private kills = 0;
  private killsNew = false;
  private shotByMe = false;
  private slowT = 0;
  private saveT = 0;
  private seenT = 0;
  private dirty = false;
  // cooldowns (game seconds, this.t)
  private talkT = 0;
  private giftT = 0;
  private hugT = 0;
  private drinkT = 0;
  private casinoT = 0;
  private famT = 0;
  private shotPenT = 0;
  private starAcc = 0;
  private starNoteT = 0;
  private togetherT = 0;
  private driveT = 0;
  private absentT = 0;
  private spotI = -1;
  private spotT = 0;
  private spotCd = new Float64Array(SPOTS.length);
  // heart meter
  private meterOn = false;
  private mName = '';
  private mStage = '';
  private mExtra = '';

  constructor(private g: Game) {
    this.places = getPlaces();
    this.apt = this.places.find((p) => p.kind === 'apt') ?? null;
    const a = this.apt;
    if (a) {
      this.aptX = a.ox + (a.D / 2) * a.fx;
      this.aptZ = a.oz + (a.D / 2) * a.fz;
      this.doorX = a.ox;
      this.doorZ = a.oz;
      for (let i = 0; i < HOME_WP.length; i += 2) {
        this.hw[i] = a.ox + HOME_WP[i] * a.ux + HOME_WP[i + 1] * a.fx;
        this.hw[i + 1] = a.oz + HOME_WP[i] * a.uz + HOME_WP[i + 1] * a.fz;
      }
      for (let i = 0, o = 0; i < SEATS.length; i += 7, o += 6) {
        const [u, d, au, ad, du, dd, top] = SEATS.slice(i, i + 7);
        this.seatW[o] = a.ox + u * a.ux + d * a.fx;
        this.seatW[o + 1] = a.oz + u * a.uz + d * a.fz;
        this.seatW[o + 2] = a.ox + au * a.ux + ad * a.fx;
        this.seatW[o + 3] = a.oz + au * a.uz + ad * a.fz;
        this.seatW[o + 4] = Math.atan2(du * a.ux + dd * a.fx, du * a.uz + dd * a.fz);
        this.seatW[o + 5] = a.y0 + top;
      }
    }
    for (const p of this.places) {
      if (p.interact) this.anchors.push(p.ox + p.interact.u * p.ux + p.interact.d * p.fx, p.oz + p.interact.u * p.uz + p.interact.d * p.fz, p.interact.r + 0.3);
      if (p.games) for (const s of p.games) this.anchors.push(p.ox + s.u * p.ux + s.d * p.fx, p.oz + s.u * p.uz + s.d * p.fz, s.r + 0.3);
    }
    this.load();
    this.rebuild();
  }

  /** A menu (dialogue, partner, phone) is open: the integrator blocks the weapon keys. */
  get busy() {
    return this.menuKind !== null;
  }

  // ------------------------------------------------------------------ frame
  update(dt: number) {
    const g = this.g;
    if (!g.started) return;
    this.t += dt;
    this.now = Date.now();
    if (!this.begun) this.begin();
    const pl = g.player;
    const nz = g.peds.lastNoise;
    this.shotByMe = nz.n !== this.noiseN && pl.near(nz.x, nz.z, 2.5);
    this.noiseN = nz.n;
    this.killsNew = g.stats.kills !== this.kills;
    this.kills = g.stats.kills;
    g.camera.getWorldDirection(CAMDIR);
    this.plPl = pl.inCar ? null : this.placeOf(pl.x, pl.z);
    for (const m of this.all) this.tick(m, dt);
    this.slowT -= dt;
    if (this.slowT <= 0) {
      this.slowT = 0.25;
      this.slow();
    }
    if (this.babyAt && this.now >= this.babyAt) this.birth();
    this.passive(dt);
    this.controls(dt);
    this.render(dt);
    if (this.partner || this.kids.length) {
      this.seenT -= dt;
      if (this.seenT <= 0) {
        this.seenT = 30;
        this.dirty = true;
      }
    }
    this.saveT -= dt;
    if (this.dirty && this.saveT <= 0) this.save();
  }

  private begin() {
    this.begun = true;
    this.kills = this.g.stats.kills;
    this.noiseN = this.g.peds.lastNoise.n;
    const P = this.partner;
    if (P && this.offline > 0) this.g.hud.note(`${P.name} s’est senti${this.e(P)} un peu délaissé${this.e(P)} pendant votre absence.`, 6000);
    if (this.babyAt) this.g.hud.note(`Bébé en route : naissance dans ${mmss(this.babyAt - this.now)}.`, 5000);
  }

  /** Per member, every frame: death, hospital, car blasts, removals asked by the brain. */
  private tick(m: Member, dt: number) {
    const g = this.g;
    const p = m.p;
    if (!p) {
      if (m.hospital && this.now >= m.hospital) {
        m.hospital = 0;
        m.mode = m.kid || this.live ? 'home' : 'away';
        g.hud.note(`${m.name} est sorti${this.e(m)} de l’hôpital${m.kid || this.live ? ' et rentre à la maison' : ''}.`, 5000);
        this.dirty = true;
      }
      return;
    }
    if (m.riding && m.riding.exploded) {
      this.injured(m, this.killsNew);
      this.despawn(m);
      return;
    }
    if (p.h.dead) {
      if (m.deadT < 0) {
        m.deadT = 0;
        m.riding = null;
        this.releaseSeat(m);
        this.injured(m, this.killsNew && g.player.near(p.x, p.z, 80));
      }
      m.deadT += dt;
      if (m.deadT > 8) {
        g.peds.remove(p);
        m.p = null;
        m.deadT = -1;
      }
      return;
    }
    if (m.drop) {
      m.drop = false;
      this.despawn(m);
      if (m.mode === 'leave') m.mode = 'away';
      return;
    }
    if (p.brain !== m.brain) {
      // taken over by another module: forget it
      m.p = null;
      m.riding = null;
      this.releaseSeat(m);
      return;
    }
    if (this.menuM === m && this.menuKind) m.hold = 0.3;
  }

  private injured(m: Member, byMe: boolean) {
    const g = this.g;
    m.hospital = this.now + HOSPITAL_MS;
    if (this.menuM === m) this.closeMenu();
    g.hud.note(`${m.name} a été blessé${this.e(m)}… les secours l’emmènent à l’hôpital.`, 6000);
    if (byMe && this.partner) {
      g.hud.note(m.kid ? `${this.partner.name} ne vous pardonnera pas facilement…` : `${m.name} ne vous pardonnera pas facilement…`, 6000);
      this.addAff(-25, false);
    }
    this.dirty = true;
  }

  // ------------------------------------------------------------------ 4 Hz
  private slow() {
    const g = this.g;
    const pl = g.player;
    const onFoot = !pl.dead && !pl.busted && !pl.inCar;
    // someone to chat up
    this.cand = null;
    if (!this.partner && !this.meet && !this.menuKind && onFoot) {
      const fx = Math.sin(pl.h.yaw),
        fz = Math.cos(pl.h.yaw);
      let best = MEET_R * MEET_R;
      for (const p of g.peds.list) {
        if (p.role !== 'civ' || p.proxy || p.post || p.brain || p.keep || p.outfit || p.h.dead || !p.h.visible) continue;
        if (p.state !== 'walk' && p.state !== 'idle') continue;
        const dx = p.h.x - pl.x,
          dz = p.h.z - pl.z;
        const d2 = dx * dx + dz * dz;
        if (d2 > best || Math.abs(p.h.y - pl.y) > 1.5) continue;
        if (d2 > 1.96 && dx * fx + dz * fz < 0.3 * Math.sqrt(d2)) continue;
        const cd = this.cool.get(p.seed);
        if (cd !== undefined && cd > this.t) continue;
        best = d2;
        this.cand = p;
      }
    }
    this.homes();
    for (const m of this.all) {
      const p = m.p;
      if (!p || p.h.dead) continue;
      if (g.peds.list.indexOf(p) < 0) {
        m.p = null;
        m.riding = null;
        this.releaseSeat(m);
        continue;
      }
      if (m.mode === 'wait' && !pl.near(p.h.x, p.h.z, 220)) {
        const home = m.kid || this.live;
        this.setMode(m, home ? 'home' : 'leave');
        g.hud.note(`${m.name} en a eu assez d’attendre et rentre ${home ? 'à la maison' : `chez ${m.female ? 'elle' : 'lui'}`}.`, 5000);
      }
    }
    this.scenic();
    this.meterInfo();
  }

  /** The family lives in the apartment: spawned when the player comes near, removed when they leave. */
  private homes() {
    const a = this.apt;
    if (!a) return;
    const pl = this.g.player;
    const dA = Math.hypot(pl.x - this.aptX, pl.z - this.aptZ);
    for (const m of this.all) {
      if (m.mode !== 'home' || m.hospital) continue;
      if (!m.p) {
        if (dA < HOME_IN) this.spawnHome(m);
      } else if (!m.p.h.dead && dA > HOME_OUT && m.inPl === a && !m.riding) this.despawn(m);
    }
  }

  private spawnHome(m: Member) {
    const a = this.apt!;
    let x: number, z: number;
    if (this.plPl === a) {
      // the player is home: they come in through the door
      x = a.ox + 0.9 * a.fx;
      z = a.oz + 0.9 * a.fz;
    } else {
      const i = Math.floor(Math.random() * (HOME_WP.length / 2)) * 2;
      x = this.hw[i];
      z = this.hw[i + 1];
    }
    const p = this.spawnMember(m, x, z);
    if (!p) return;
    p.h.yaw = Math.atan2(a.fx, a.fz);
    m.idleT = rand(0.5, 4);
  }

  private scenic() {
    const P = this.partner;
    const pl = this.g.player;
    const p = P?.p;
    if (!P || !p || p.h.dead || P.riding || P.mode !== 'follow' || pl.inCar || pl.dead || !pl.near(p.h.x, p.h.z, 8)) {
      this.spotT = 0;
      return;
    }
    const i = spotAt(pl.x, pl.z);
    if (i < 0 || i !== this.spotI) {
      this.spotI = i;
      this.spotT = 0;
      return;
    }
    this.spotT += 0.25;
    if (this.spotT >= 6 && this.t >= this.spotCd[i]) {
      this.spotCd[i] = this.t + 600;
      this.g.hud.note(`Moment romantique avec ${P.name} : ${SPOTS[i]}. ♥`, 5000);
      this.addAff(4);
    }
  }

  private meterInfo() {
    const P = this.partner;
    if (!P) {
      this.meterOn = false;
      return;
    }
    this.meterOn = true;
    this.mName = P.name;
    this.mStage = P.hospital ? 'À l’hôpital' : this.stageLabel();
    const n = this.kids.length;
    let s = n ? `${n} enfant${n > 1 ? 's' : ''}` : '';
    if (this.babyAt) s += `${s ? ' · ' : ''}bébé dans ${mmss(this.babyAt - this.now)}`;
    this.mExtra = s;
  }

  // ------------------------------------------------------------------ affection
  private passive(dt: number) {
    const g = this.g;
    const pl = g.player;
    this.shotPenT -= dt;
    const P = this.partner;
    if (!P) return;
    const p = P.p;
    const d = p && !p.h.dead ? (P.riding ? 0 : Math.hypot(p.h.x - pl.x, p.h.z - pl.z)) : 1e9;
    if (d < 60) {
      this.absentT = 0;
      if (P.mode === 'follow' && d < 15 && P.scareT <= 0) {
        this.togetherT += dt;
        if (this.togetherT >= 60) {
          this.togetherT = 0;
          this.addAff(1);
        }
      }
      if (P.riding && Math.abs(P.riding.speed) > 6) {
        this.driveT += dt;
        if (this.driveT >= 45) {
          this.driveT = 0;
          if (Math.random() < 0.4) g.hud.note(`${P.name} adore cette balade en voiture.`);
          this.addAff(1, false);
        }
      }
      if (this.shotByMe && d < 25 && this.shotPenT <= 0) {
        this.shotPenT = 6;
        g.hud.note(`${P.name} a horreur des armes à feu…`);
        this.addAff(-3, false);
      }
      if (g.police.stars > 0 && d < 30) {
        this.starAcc += dt * g.police.stars;
        if (this.starAcc >= 10) {
          this.starAcc = 0;
          if (this.t >= this.starNoteT) {
            this.starNoteT = this.t + 60;
            g.hud.note(`${P.name} n’aime pas trop les ennuis avec la police…`);
          }
          this.addAff(-1, false);
        }
      }
    } else {
      this.absentT += dt;
      if (this.absentT >= 480) {
        this.absentT = 0;
        if (this.aff > 1) this.addAff(-1, false);
      }
    }
  }

  private addAff(k: number, hearts = true) {
    const P = this.partner;
    if (!P) return;
    const g = this.g;
    const before = this.aff;
    this.aff = clamp(this.aff + k, 0, 100);
    this.dirty = true;
    const st = this.aff >= 50 ? 3 : this.aff >= 25 ? 2 : 1;
    if (st > this.stage) {
      this.stage = st;
      g.hud.note(st === 3 ? `Vous êtes en couple avec ${P.name} ! ♥` : `Ça se passe bien avec ${P.name} : c’est officiellement un rendez-vous.`, 6000);
    }
    if (!this.live && before < 75 && this.aff >= 75) g.hud.note(`${P.name} serait prêt${this.e(P)} à emménager avec vous (menu E).`, 6000);
    if (!this.engaged && !this.married && before < 90 && this.aff >= 90) g.hud.note(`Et si vous faisiez votre demande ? Bague : €${fmtMoney(RING)} (menu E).`, 6000);
    if (k > 0 && hearts) this.hearts(P, Math.min(6, 1 + Math.round(k / 2)));
    if (this.aff <= 0) {
      if (!this.married && !this.kids.length) this.breakup(`${P.name} vous a quitté${this.pe()}…`);
      else this.aff = 1;
    }
  }

  private hearts(m: Member, n: number) {
    const p = m.p;
    if (!p || p.h.dead) return;
    let x = p.h.x,
      y = p.h.y + 1.95 * p.h.look.height,
      z = p.h.z;
    if (m.riding) {
      x = m.riding.x;
      y = m.riding.y + 1.8;
      z = m.riding.z;
    }
    for (let i = 0; i < n; i++) this.ui.heart(x, y, z, i * 0.14);
  }

  private breakup(msg: string) {
    const P = this.partner;
    if (!P) return;
    const g = this.g;
    if (this.menuKind && this.menuKind !== 'phone') this.closeMenu();
    const p = P.p;
    if (p) {
      this.standUp(P, p);
      if (p.h.dead) {
        // an ordinary corpse now: peds.ts cleans it up
        p.keep = false;
        p.brain = null;
      } else if (P.riding || P.inPl) g.peds.remove(p);
      else {
        // back to an ordinary passer-by
        p.keep = false;
        p.brain = null;
        p.h.cower = 0;
        p.state = 'walk';
      }
      P.p = null;
      P.riding = null;
    }
    this.cool.set(P.seed, this.t + 1e7);
    this.partner = null;
    this.aff = 0;
    this.stage = 0;
    this.live = this.engaged = this.married = false;
    this.engagedAt = 0;
    this.rebuild();
    this.dirty = true;
    this.meterOn = false;
    g.hud.note(msg, 6000);
  }

  private birth() {
    const g = this.g;
    this.babyAt = 0;
    const seed = 1 + Math.floor(Math.random() * 2147483000);
    const female = pedLook('civ', seed, OUTFIT.kid).female;
    let name = nameFor(seed, female, true);
    const list = female ? KF_NAMES : KM_NAMES;
    for (let i = 0; i < list.length && this.kids.some((k) => k.name === name); i++) name = list[(list.indexOf(name) + 1) % list.length];
    const k = this.member(true, seed, name, female, Date.now());
    k.mode = 'home';
    this.kids.push(k);
    this.rebuild();
    this.dirty = true;
    const home = this.plPl !== null && this.plPl === this.apt;
    if (home) this.ui.fade();
    g.hud.big(`BIENVENUE ${name.toUpperCase()} !`, '#ff9ec4', 3.5);
    g.hud.note(home ? `${name} est né${female ? 'e' : ''} ! Toute la famille est aux anges.` : `${name} est né${female ? 'e' : ''} ! Rentrez vite à la maison.`, 7000);
    this.addAff(5);
  }

  // ------------------------------------------------------------------ controls
  private controls(dt: number) {
    const g = this.g;
    const inp = g.input;
    const pl = g.player;
    const onFoot = !pl.dead && !pl.busted && !pl.inCar;
    const eHit = inp.hit('KeyE');
    const pHit = inp.hit('KeyP');
    // nearest family member within reach
    this.near = null;
    if (onFoot && !this.menuKind) {
      let best = TALK_R * TALK_R;
      for (const m of this.all) {
        const p = m.p;
        if (!p || p.h.dead || m.riding || m.scareT > 0) continue;
        const dx = p.h.x - pl.x,
          dz = p.h.z - pl.z;
        const d2 = dx * dx + dz * dz;
        if (d2 < best && Math.abs(p.h.y - pl.y) < 1.6) {
          best = d2;
          this.near = m;
        }
      }
    }
    if (this.meet) this.meetCheck();
    if (this.menuKind) {
      this.menuT -= dt;
      if (this.shouldClose()) this.closeMenu();
      else if (eHit || (pHit && this.menuKind === 'phone')) {
        g.audio.uiClick();
        this.closeMenu();
      } else {
        const k = this.digit();
        if (k) this.choose(k);
      }
      if (this.menuKind && (this.menuDirty || this.menuT <= 0)) this.buildMenu();
      this.setPrompt(null);
      return;
    }
    const reserved = this.reserved();
    if (pHit && !pl.dead) {
      g.audio.uiClick();
      this.openMenu('phone', null);
      this.setPrompt(null);
      return;
    }
    const free = onFoot && !reserved && !g.heists.shopping;
    if (eHit && free) {
      if (this.near) {
        g.audio.uiClick();
        this.openMenu(this.near.kid ? 'kid' : 'main', this.near);
        this.setPrompt(null);
        return;
      }
      const c = this.cand;
      if (c && !c.h.dead && !c.brain && !c.keep && pl.near(c.h.x, c.h.z, MEET_R + 0.5)) {
        this.startMeet(c);
        this.setPrompt(null);
        return;
      }
    }
    this.setPrompt(free ? (this.near ?? this.cand) : null);
  }

  private setPrompt(tgt: object | null) {
    if (tgt === this.promptTgt) return;
    this.promptTgt = tgt;
    if (!tgt) this.promptHtml = '';
    else if (tgt instanceof Member) this.promptHtml = `<b>E</b>${tgt.name}`;
    else this.promptHtml = '<b>E</b>Aborder';
  }

  private digit() {
    const inp = this.g.input;
    for (let i = 0; i < 10; i++) if (inp.hit(DIGITS[i]) || inp.hit(NUMPAD[i])) return i + 1;
    return 0;
  }

  /** Is the player standing on another module's E spot (bed, counter, casino table)? */
  private reserved() {
    const pl = this.g.player;
    const a = this.anchors;
    for (let i = 0; i < a.length; i += 3) {
      const dx = pl.x - a[i],
        dz = pl.z - a[i + 1];
      if (dx * dx + dz * dz < a[i + 2] * a[i + 2]) return true;
    }
    return false;
  }

  private openMenu(kind: MenuKind, m: Member | null) {
    this.menuKind = kind;
    this.menuM = m;
    this.buildMenu();
  }

  private closeMenu() {
    if (this.menuKind === 'meet') this.endMeet();
    this.menuKind = null;
    this.menuM = null;
    this.menuHtml = '';
    this.rows.length = 0;
  }

  private shouldClose() {
    const g = this.g;
    const pl = g.player;
    const k = this.menuKind;
    if (k === 'phone') return pl.dead;
    if (k === 'meet') return false; // meetCheck
    const m = this.menuM;
    if (!m || !m.p || m.p.h.dead || m.riding || m.scareT > 0) return true;
    if (k !== 'kid' && m !== this.partner) return true;
    return pl.dead || pl.inCar !== null || pl.busted || g.heists.shopping || !pl.near(m.p.h.x, m.p.h.z, 3.8);
  }

  private choose(k: number) {
    if (this.menuKind === 'meet') {
      this.answer(k);
      return;
    }
    const r = this.rows[k - 1];
    if (!r) return;
    this.g.audio.uiClick();
    if (!r.ok) {
      if (r.why) this.g.hud.note(r.why, 3000);
      return;
    }
    this.act(r.id);
    this.menuDirty = true;
  }

  // ------------------------------------------------------------------ chatting someone up
  private meetBrain = (p: Ped, dt: number) => {
    const h = p.h;
    const pl = this.g.player;
    h.speed = 0;
    h.yaw = dampAngle(h.yaw, Math.atan2(pl.x - h.x, pl.z - h.z), 6, dt);
    if (h.cower > 0) h.cower = Math.max(0, h.cower - dt * 3);
  };

  private startMeet(p: Ped) {
    const g = this.g;
    if (g.police.stars > 0) {
      g.hud.note('Pas vraiment le moment, avec la police à vos trousses.', 3000);
      return;
    }
    const r = new Rng((p.seed ^ 0x2f6b1d3) >>> 0);
    const fav = r.int(0, 2);
    const sec = (fav + r.int(1, 2)) % 3;
    const open = r.next();
    const vars = [r.int(0, 1), r.int(0, 1), r.int(0, 1)];
    const order: number[] = [];
    for (let s = 0; s < 3; s++) {
      const k = r.int(0, 5) * 3;
      order.push(PERMS[k], PERMS[k + 1], PERMS[k + 2]);
    }
    const female = p.h.look.female;
    this.meet = { p, step: 0, score: 0, fav, sec, open, vars, order, react: '', name: nameFor(p.seed, female, false), female };
    p.brain = this.meetBrain;
    p.state = 'idle';
    p.h.speed = 0;
    g.audio.uiClick();
    this.openMenu('meet', null);
  }

  /** Stop the chat if they got scared, the player walked off, drew a weapon, drove away... */
  private meetCheck() {
    const M = this.meet!;
    const p = M.p;
    const g = this.g;
    const pl = g.player;
    if (p.brain !== this.meetBrain || p.h.dead || p.state !== 'idle' || pl.dead || pl.busted || pl.inCar || pl.aiming || g.police.stars > 0 || !pl.near(p.h.x, p.h.z, 4)) {
      const quiet = p.h.dead || pl.dead;
      this.closeMenu();
      if (!quiet) g.hud.note('La conversation tourne court.', 2500);
    }
  }

  private endMeet() {
    const M = this.meet;
    if (!M) return;
    this.meet = null;
    const p = M.p;
    if (p.brain === this.meetBrain) {
      p.brain = null;
      if (!p.h.dead && p.state === 'idle') p.state = 'walk';
    }
    this.cool.set(p.seed, this.t + 300);
    if (this.menuKind === 'meet') {
      this.menuKind = null;
      this.menuHtml = '';
    }
  }

  private answer(k: number) {
    const M = this.meet;
    if (!M || k > 3) return;
    const g = this.g;
    g.audio.uiClick();
    const style = M.order[M.step * 3 + k - 1];
    const grade = style === M.fav ? 0 : style === M.sec ? 1 : 2;
    M.score += grade === 0 ? 2 : grade === 1 ? 1 : -1;
    M.react = this.fmt(REACT[grade][style], M.female, M.name);
    M.step++;
    if ((M.step === 2 && M.score <= -2) || (M.step >= 3 && M.score + (M.open - 0.5) * 2 < 2.5)) {
      // polite refusal
      g.hud.note(`${M.name} : « ${this.fmt(NO[Math.floor(Math.random() * NO.length)], M.female, M.name)} »`, 4500);
      this.closeMenu();
      return;
    }
    if (M.step >= 3) {
      this.recruit();
      return;
    }
    this.menuDirty = true;
  }

  private recruit() {
    const M = this.meet!;
    const g = this.g;
    const p = M.p;
    this.meet = null;
    this.menuKind = null;
    this.menuHtml = '';
    const m = this.member(false, p.seed, M.name, M.female, 0);
    this.partner = m;
    this.aff = clamp(8 + Math.max(0, M.score) * 2, 1, 30);
    this.stage = 1;
    this.live = this.engaged = this.married = false;
    this.engagedAt = 0;
    this.attach(m, p);
    m.mode = 'follow';
    this.rebuild();
    this.dirty = true;
    g.hud.note(`${M.name} : « ${YES[Math.floor(Math.random() * YES.length)]} »`, 4000);
    g.hud.note(`${M.name} accepte un rendez-vous ! E près ${M.female ? 'd’elle' : 'de lui'} pour interagir, P : téléphone.`, 7000);
    this.hearts(m, 5);
  }

  // ------------------------------------------------------------------ menus
  private row(id: string, label: string, sub = '', price = '', ok = true, why = '') {
    this.rows.push({ id, label, sub, price, ok, why });
  }

  private cd(until: number) {
    return this.t < until ? `dans ${mmss((until - this.t) * 1000)}` : '';
  }

  private buildMenu() {
    this.menuDirty = false;
    this.menuT = 0.5;
    this.rows.length = 0;
    const g = this.g;
    const pl = g.player;
    const P = this.partner;
    let title = '',
      st = '',
      body = '';
    switch (this.menuKind) {
      case 'meet': {
        const M = this.meet;
        if (!M) return;
        const pf = this.pe();
        title = M.step >= 1 ? M.name : M.female ? 'Inconnue' : 'Inconnu';
        st = `Rencontre · ${M.step + 1}/3`;
        if (M.react) body += `<div class="re">${M.react}</div>`;
        const D = DIALOG[M.step];
        body += `<div class="q">« ${this.fmt(D.ask[M.vars[M.step]], M.female, M.name)} »</div>`;
        for (let i = 0; i < 3; i++) {
          const style = M.order[M.step * 3 + i];
          this.row('a' + i, D.ans[style][M.vars[M.step]].replace(/\{p\}/g, pf));
        }
        break;
      }
      case 'main': {
        if (!P) return;
        const N = P.name;
        const pp = this.plPl;
        const money = pl.money;
        title = `♥ ${N}`;
        st = `${this.stageLabel()} · affection <i>${Math.round(this.aff)}</i>/100`;
        this.row('talk', 'Parler', this.cd(this.talkT), '', this.t >= this.talkT, `${N} : « On vient de discuter, tu sais ! »`);
        this.row('gifts', 'Offrir un cadeau…');
        this.row('hug', this.stage >= 3 ? 'Câlin / bisou' : 'Câlin', this.cd(this.hugT), '', this.t >= this.hugT, `${N} : « Encore ? Plus tard ! »`);
        if (P.mode === 'follow') this.row('wait', 'Attends-moi ici');
        else this.row('follow', 'Suis-moi');
        if (!this.live || pp !== this.apt) this.row('home', this.live ? 'Rentre à la maison' : 'Rentre chez toi');
        const same = P.inPl === pp;
        if (pp && same && (pp.kind === 'shop' || pp.kind === 'tabac'))
          this.row('drink', 'Offrir un verre', this.cd(this.drinkT), '€30', this.t >= this.drinkT && money >= 30, this.t < this.drinkT ? 'Un verre suffit pour le moment.' : 'Pas assez d’argent.');
        if (pp && same && String(pp.kind) === 'casino')
          this.row('casino', 'Tenter sa chance ensemble', this.cd(this.casinoT), '€100', this.t >= this.casinoT && money >= 100, this.t < this.casinoT ? 'Une partie suffit pour le moment.' : 'Pas assez d’argent.');
        if (pp && pp === this.apt) this.row('family', 'Passer du temps en famille', this.cd(this.famT), '', this.t >= this.famT, 'Vous venez déjà de passer un moment ensemble.');
        if (!this.live && this.stage >= 3) this.row('movein', 'Emménager ensemble', this.aff < 75 ? 'affection 75' : '', '', this.aff >= 75, `${N} n’est pas encore prêt${this.e(P)} (affection 75).`);
        if (!this.engaged && !this.married && this.stage >= 3)
          this.row('propose', 'Faire sa demande', this.aff < 90 ? 'affection 90' : 'bague', `€${fmtMoney(RING)}`, this.aff >= 90 && money >= RING, this.aff < 90 ? `Trop tôt : affection 90 requise.` : 'Pas assez d’argent pour la bague.');
        if (this.engaged) {
          const ready = this.now - this.engagedAt >= 60_000;
          this.row('wed', 'Célébrer le mariage', ready ? '' : `dans ${mmss(60_000 - (this.now - this.engagedAt))}`, '', ready, 'Les préparatifs ne sont pas finis.');
        }
        if (this.live && (this.married || this.aff >= 90)) {
          if (this.babyAt) this.row('baby', 'Bébé en route…', mmss(this.babyAt - this.now), '', false, 'Patience, le bébé arrive bientôt !');
          else if (this.kids.length < MAX_KIDS) {
            const home = pp !== null && pp === this.apt && same;
            this.row('baby', this.kids.length ? 'Agrandir la famille' : 'Fonder une famille', home ? '' : 'à la maison', '', home, 'Parlez-en à la maison, dans votre appartement.');
          }
        }
        this.row('breakup', 'Rompre…');
        break;
      }
      case 'gift': {
        if (!P) return;
        title = 'Cadeau';
        st = `pour ${P.name}`;
        for (let i = 0; i < GIFTS.length; i++) {
          const G = GIFTS[i];
          const ok = this.t >= this.giftT && pl.money >= G.price;
          this.row('gift' + i, G.name, i === 0 ? this.cd(this.giftT) : '', `€${fmtMoney(G.price)}`, ok, this.t < this.giftT ? `${P.name} vient déjà de recevoir un cadeau.` : 'Pas assez d’argent.');
        }
        this.row('back', 'Retour');
        break;
      }
      case 'break': {
        if (!P) return;
        title = 'Rompre ?';
        body = `<div class="q">Vous allez rompre avec ${P.name}.${this.kids.length ? ' Les enfants restent avec vous.' : ''}</div>`;
        this.row('yes', 'Oui, rompre');
        this.row('back', 'Non');
        break;
      }
      case 'kid': {
        const m = this.menuM;
        if (!m) return;
        title = m.name;
        st = `Votre ${m.female ? 'fille' : 'fils'}`;
        this.row('play', 'Jouer', this.cd(m.playT), '', this.t >= m.playT, `${m.name} reprend son souffle.`);
        if (m.mode === 'follow') this.row('wait', 'Attends-moi ici');
        else this.row('follow', 'Suis-moi');
        if (!this.plPl || this.plPl !== this.apt) this.row('home', 'Rentre à la maison');
        else this.row('family', 'Passer du temps en famille', this.cd(this.famT), '', this.t >= this.famT, 'Vous venez déjà de passer un moment ensemble.');
        break;
      }
      case 'phone': {
        title = 'Téléphone';
        if (P) {
          st = `${P.name} · ${this.stageLabel()} · affection <i>${Math.round(this.aff)}</i>/100`;
          if (P.hospital) body += `<div class="re">${P.name} est à l’hôpital (encore ${mmss(P.hospital - this.now)}).</div>`;
        } else body += '<div class="q">Personne dans votre vie pour l’instant… Abordez quelqu’un dans la rue (E).</div>';
        if (this.kids.length) body += `<div class="re">Enfants : ${this.kids.map((k) => k.name).join(', ')}</div>`;
        if (this.babyAt) body += `<div class="re">Bébé en route : ${mmss(this.babyAt - this.now)}</div>`;
        if (P) {
          const with_ = !!P.p && !P.p.h.dead && P.mode === 'follow';
          this.row('call', `Appeler ${P.name}`, with_ ? 'déjà avec vous' : '', '', !P.hospital && !with_, P.hospital ? `${P.name} est encore à l’hôpital.` : `${P.name} est déjà avec vous.`);
        }
        this.row('close', 'Fermer');
        break;
      }
      default:
        return;
    }
    let s = `<h3>${title}</h3>`;
    if (st) s += `<div class="st">${st}</div>`;
    s += body;
    const n = Math.min(this.rows.length, 10);
    this.rows.length = n;
    for (let i = 0; i < n; i++) {
      const r = this.rows[i];
      s += `<div class="r${r.ok ? '' : ' no'}"><b>${KEYS[i]}</b><span>${r.label}${r.sub ? `<small>${r.sub}</small>` : ''}</span>${r.price ? `<em>${r.price}</em>` : ''}</div>`;
    }
    s += `<div class="f"><span>${this.menuKind === 'meet' ? '1-3 Répondre' : 'Chiffres : choisir'}</span><span>${this.menuKind === 'phone' ? 'P / E' : 'E'} Fermer</span></div>`;
    this.menuHtml = s;
  }

  private act(id: string) {
    const g = this.g;
    const pl = g.player;
    const P = this.partner;
    const m = this.menuM;
    switch (id) {
      case 'talk':
        if (!P) return;
        this.talkT = this.t + 45;
        g.hud.note(this.fmt(TALK[Math.floor(Math.random() * TALK.length)], P.female, P.name));
        this.addAff(2);
        return;
      case 'gifts':
        this.menuKind = 'gift';
        return;
      case 'gift0':
      case 'gift1':
      case 'gift2': {
        if (!P) return;
        const G = GIFTS[Number(id[4])];
        pl.money -= G.price;
        this.giftT = this.t + 60;
        g.audio.pickup();
        g.hud.note(`Vous offrez des ${G.name.toLowerCase()} à ${P.name} : « ${G.say} »`, 5000);
        this.addAff(G.aff);
        this.menuKind = 'main';
        return;
      }
      case 'back':
        this.menuKind = 'main';
        return;
      case 'hug':
        if (!P) return;
        this.hugT = this.t + 30;
        if (P.p) P.p.h.yaw = Math.atan2(pl.x - P.p.h.x, pl.z - P.p.h.z);
        g.hud.note(this.stage >= 3 && Math.random() < 0.5 ? `${P.name} vous fait une bise sur la joue.` : `Câlin avec ${P.name}.`);
        this.hearts(P, 5);
        this.addAff(1, false);
        return;
      case 'wait':
        if (!m) return;
        this.setMode(m, 'wait');
        g.hud.note(`${m.name} vous attend ici.`);
        return;
      case 'follow':
        if (!m) return;
        this.setMode(m, 'follow');
        g.hud.note(`${m.name} vous suit.`);
        return;
      case 'home': {
        if (!m) return;
        const home = m.kid || this.live;
        this.setMode(m, home ? 'home' : 'leave');
        g.hud.note(home ? `${m.name} rentre à la maison.` : `${m.name} rentre chez ${m.female ? 'elle' : 'lui'}. Appelez-l${m.female ? 'a' : 'e'} avec P.`, 5000);
        this.closeMenu();
        return;
      }
      case 'drink':
        if (!P) return;
        pl.money -= 30;
        this.drinkT = this.t + 180;
        g.audio.pickup();
        g.hud.note(`Vous offrez un verre à ${P.name}. Santé !`);
        this.addAff(5);
        return;
      case 'casino': {
        if (!P) return;
        pl.money -= 100;
        this.casinoT = this.t + 180;
        const win = Math.random() < 0.35;
        if (win) {
          pl.money += 300;
          g.audio.pickup();
        }
        g.hud.note(win ? `Jackpot ! ${P.name} saute de joie : +€300.` : `Perdu… mais ${P.name} a adoré la soirée.`, 5000);
        this.addAff(5);
        return;
      }
      case 'family':
        this.familyTime();
        return;
      case 'movein':
        if (!P) return;
        this.live = true;
        this.dirty = true;
        g.hud.note(`${P.name} emménage avec vous ! L’appartement est maintenant le vôtre à deux.`, 6000);
        this.addAff(3);
        return;
      case 'propose':
        if (!P) return;
        pl.money -= RING;
        this.engaged = true;
        this.engagedAt = this.now;
        g.audio.pickup();
        g.hud.big(`${P.female ? 'ELLE' : 'IL'} A DIT OUI !`, '#ff9ec4', 3.5);
        g.hud.note(`Vous êtes fiancé${this.cpl()} avec ${P.name} ! Le mariage est possible dans une minute (menu E).`, 7000);
        this.addAff(5);
        return;
      case 'wed':
        if (!P) return;
        this.ui.fade(1200);
        this.married = true;
        this.engaged = false;
        g.hud.big(`JUSTE MARIÉ${this.cpl().toUpperCase()}`, '#ff9ec4', 4);
        g.hud.note(`Félicitations ! ${P.name} et vous êtes marié${this.cpl()}.`, 7000);
        this.addAff(10);
        this.hearts(P, 8);
        return;
      case 'baby':
        this.ui.fade(1200);
        this.babyAt = this.now + BABY_MS;
        this.dirty = true;
        g.hud.big('BÉBÉ EN ROUTE !', '#ff9ec4', 3.5);
        g.hud.note('Vous attendez un enfant ! Naissance dans 3 minutes.', 7000);
        this.addAff(3);
        return;
      case 'breakup':
        this.menuKind = 'break';
        return;
      case 'yes':
        if (P) this.breakup(`Vous avez rompu avec ${P.name}.`);
        return;
      case 'play':
        if (!m) return;
        m.playT = this.t + 30;
        m.hopT = 0.45;
        g.hud.note(this.fmt(PLAY[Math.floor(Math.random() * PLAY.length)], m.female, m.name));
        this.hearts(m, 4);
        this.addAff(1, false);
        return;
      case 'call':
        this.call();
        this.closeMenu();
        return;
      case 'close':
        this.closeMenu();
        return;
    }
  }

  private familyTime() {
    const g = this.g;
    this.famT = this.t + 180;
    this.ui.fade();
    let n = 0;
    for (const k of this.kids)
      if (k.p && !k.p.h.dead && k.inPl === this.apt) {
        n++;
        this.hearts(k, 3);
      }
    const P = this.partner;
    g.hud.note(n ? 'Vous passez un bon moment en famille.' : P ? `Soirée tranquille à la maison avec ${P.name}.` : 'Un moment tranquille à la maison.', 5000);
    if (P) this.addAff(4 + n);
  }

  /** Phone: the partner comes to you (spawned out of sight if they are not around). */
  private call() {
    const g = this.g;
    const P = this.partner;
    const pl = g.player;
    if (!P || P.hospital) return;
    if (P.p && !P.p.h.dead) {
      this.setMode(P, 'follow');
      g.hud.note(`${P.name} : « J’arrive ! »`);
      return;
    }
    let x = 0,
      z = 0,
      ok = false;
    const pp = this.plPl;
    if (pp) {
      x = pp.ox - 1.6 * pp.fx;
      z = pp.oz - 1.6 * pp.fz;
      ok = true;
    } else
      for (let i = 0; i < 6 && !ok; i++) {
        const sp = g.peds.randomSidewalkPoint(pl.x, pl.z, 20, 45);
        if (!sp) break;
        x = sp.x;
        z = sp.z;
        ok = !this.inView(x, z) || i === 5;
      }
    const p = ok ? this.spawnMember(P, x, z) : null;
    if (!p) {
      g.hud.note(`${P.name} ne répond pas… réessayez plus tard.`);
      return;
    }
    P.mode = 'follow';
    g.hud.note(`${P.name} : « J’arrive ! »`);
  }

  // ------------------------------------------------------------------ peds
  private member(kid: boolean, seed: number, name: string, female: boolean, born: number) {
    const m = new Member(kid, seed, name, female, born);
    m.brain = (p, dt) => this.think(m, p, dt);
    return m;
  }

  private rebuild() {
    this.all = this.partner ? [this.partner, ...this.kids] : this.kids.slice();
    for (let i = 0; i < this.kids.length; i++) this.kids[i].slot = Math.min(i + 1, 3);
  }

  private spawnMember(m: Member, x: number, z: number) {
    const p = this.g.peds.spawn('civ', x, z, m.seed, m.kid ? OUTFIT.kid : OUTFIT.none);
    if (!p) return null;
    this.attach(m, p);
    return p;
  }

  private attach(m: Member, p: Ped) {
    m.p = p;
    p.keep = true;
    p.brain = m.brain;
    p.cash = 0;
    p.state = 'idle';
    p.hp = 100;
    p.h.speed = 0;
    p.h.cower = 0;
    p.h.sit = p.h.rest = false;
    m.hp = 100;
    m.deadT = -1;
    m.riding = null;
    m.moving = false;
    m.seat = -1;
    m.wp = -1;
    m.scareT = 0;
    m.hasL = false;
    m.drop = false;
    m.stuck = 0;
    m.inPl = this.placeOf(p.h.x, p.h.z);
  }

  private despawn(m: Member) {
    const p = m.p;
    if (!p) return;
    this.releaseSeat(m);
    m.riding = null;
    m.hasL = false;
    m.moving = false;
    this.g.peds.remove(p);
    m.p = null;
  }

  private setMode(m: Member, mode: Mode) {
    if (m.p) this.standUp(m, m.p);
    m.mode = mode;
    m.hasL = false;
    m.moving = false;
    m.wp = -1;
    m.idleT = 0;
  }

  private placeOf(x: number, z: number): Place | null {
    for (const p of this.places) {
      const dx = x - p.ox,
        dz = z - p.oz;
      const u = dx * p.ux + dz * p.uz;
      if (Math.abs(u) >= p.W / 2) continue;
      const d = dx * p.fx + dz * p.fz;
      if (d > 0 && d < p.D) return p;
    }
    return null;
  }

  /** Rough "can the player see this spot": within a cone in front of the camera (walls ignored). */
  private inView(x: number, z: number) {
    const c = this.g.camera.position;
    const dx = x - c.x,
      dz = z - c.z;
    const d = Math.hypot(dx, dz);
    if (d < 4) return true;
    if (d > 160) return false;
    const l = Math.hypot(CAMDIR.x, CAMDIR.z) || 1;
    return (dx * CAMDIR.x + dz * CAMDIR.z) / (d * l) > 0.55;
  }

  // ------------------------------------------------------------------ brain
  private think(m: Member, p: Ped, dt: number) {
    const h = p.h;
    const pl = this.g.player;
    p.cash = 0;
    if (m.riding) {
      this.ride(m, p);
      return;
    }
    m.hitT -= dt;
    if (p.hp < m.hp - 0.5) this.hurt(m, p);
    if (p.hp < 100) p.hp = Math.min(100, p.hp + dt * 2);
    m.hp = p.hp;
    m.inPl = this.placeOf(h.x, h.z);
    // peds.ts scared them (gunshots, a blast, a hit): crouch for a moment, then carry on
    if (p.state === 'flee' || p.state === 'cower' || p.state === 'fight') {
      p.state = 'idle';
      m.scareT = rand(2.5, 4);
      this.standUp(m, p);
    }
    if (m.scareT > 0) {
      m.scareT -= dt;
      h.speed = 0;
      h.cower = Math.min(1, h.cower + dt * 5);
      return;
    }
    if (h.cower > 0) h.cower = Math.max(0, h.cower - dt * 3);
    if (m.hold > 0) {
      m.hold -= dt;
      h.speed = 0;
      if (!h.sit) h.yaw = dampAngle(h.yaw, Math.atan2(pl.x - h.x, pl.z - h.z), 6, dt);
      return;
    }
    switch (m.mode) {
      case 'follow':
        this.follow(m, p, dt);
        break;
      case 'wait':
        this.idle(m, p, dt);
        break;
      case 'home':
        if (this.apt && m.inPl === this.apt) this.homeLife(m, p, dt);
        else if (this.apt && Math.hypot(h.x - this.doorX, h.z - this.doorZ) < 50) this.walkTo(m, p, dt, this.hw[0], this.hw[1], this.apt, 1.5);
        else this.goAway(m, p, dt);
        break;
      default:
        this.goAway(m, p, dt);
    }
  }

  /** Lost hp: was it the player? (peds.ts makes a civ hit by the player fight back or flee from them) */
  private hurt(m: Member, p: Ped) {
    const pl = this.g.player;
    const byMe = p.state === 'fight' || (p.state === 'flee' && Math.hypot(p.fromX - pl.x, p.fromZ - pl.z) < 3);
    if (!byMe || m.hitT > 0) return;
    m.hitT = 3;
    this.g.hud.note(m.kid ? `${m.name} pleure… Qu’est-ce qui vous prend ?` : `${m.name} : « Aïe ! Mais qu’est-ce qui te prend ?! »`, 4000);
    this.addAff(-12, false);
  }

  private board(m: Member, p: Ped, v: Vehicle) {
    this.standUp(m, p);
    m.riding = v;
    m.scareT = 0;
    m.moving = false;
    p.h.visible = false;
    p.h.cower = 0;
    p.h.speed = 0;
    p.nk = -1; // friends drop it while it rides with us
  }

  private ride(m: Member, p: Ped) {
    const v = m.riding!;
    const h = p.h;
    if (v.exploded) return; // tick() sends them to hospital
    if (this.g.player.inCar !== v || m.mode !== 'follow') {
      this.unboard(m, p);
      return;
    }
    // hidden under the car: no car hits, no blasts, no raycasts
    h.x = v.x;
    h.z = v.z;
    h.y = v.y - 10;
    h.speed = 0;
  }

  private unboard(m: Member, p: Ped) {
    const v = m.riding!;
    const h = p.h;
    const pl = this.g.player;
    m.riding = null;
    v.doorPos(TMP, -1);
    let x = TMP.x,
      z = TMP.z;
    if (m.kid) {
      x -= Math.sin(v.h) * 0.9 * m.slot;
      z -= Math.cos(v.h) * 0.9 * m.slot;
    }
    if (v.dead || groundY(x, z) < -1) {
      x = pl.h.x - Math.cos(pl.h.yaw) * 1.2;
      z = pl.h.z + Math.sin(pl.h.yaw) * 1.2;
    }
    h.x = x;
    h.z = z;
    h.y = groundY(x, z);
    h.yaw = v.h - Math.PI / 2;
    h.visible = true;
    p.nk = 0; // back on the network under a fresh key
    m.moving = false;
    m.hp = p.hp;
    this.g.peds.collide(p);
  }

  private follow(m: Member, p: Ped, dt: number) {
    const pl = this.g.player;
    const h = p.h;
    const v = pl.inCar;
    const dP = Math.hypot(h.x - pl.x, h.z - pl.z);
    if (v && !v.dead && (dP < 9 || (dP > 40 && !this.inView(h.x, h.z)))) {
      this.board(m, p, v);
      return;
    }
    if (dP > 40 && !v && this.t >= m.tpT) {
      m.tpT = this.t + 1;
      if (!this.inView(h.x, h.z) && this.teleport(m, p)) return;
    }
    // our spot next to the player
    const yaw = pl.h.yaw;
    const fx = Math.sin(yaw),
      fz = Math.cos(yaw);
    const rx = -fz,
      rz = fx;
    const so = SLOTS[m.slot * 2],
      sb = SLOTS[m.slot * 2 + 1];
    let tx = pl.x + rx * so - fx * sb,
      tz = pl.z + rz * so - fz * sb;
    const pp = this.plPl;
    if (pp) {
      // keep the spot inside the room the player is in
      const dx = tx - pp.ox,
        dz = tz - pp.oz;
      const lim = pp.W / 2 - 0.45;
      const u = clamp(dx * pp.ux + dz * pp.uz, -lim, lim),
        d = clamp(dx * pp.fx + dz * pp.fz, 0.5, pp.D - 0.45);
      tx = pp.ox + u * pp.ux + d * pp.fx;
      tz = pp.oz + u * pp.uz + d * pp.fz;
    }
    const dT = Math.hypot(tx - h.x, tz - h.z);
    if (!m.moving && (dT > 1.3 || dP > 2.8)) m.moving = true;
    else if (m.moving && dT < 0.35) m.moving = false;
    if (m.moving) this.walkTo(m, p, dt, tx, tz, pp, dP > 12 ? 6.2 : dP > 5 ? 4.2 : 1.7);
    else this.idle(m, p, dt);
  }

  private idle(m: Member, p: Ped, dt: number) {
    const h = p.h;
    const pl = this.g.player;
    h.speed = 0;
    if (pl.near(h.x, h.z, 7)) h.yaw = dampAngle(h.yaw, Math.atan2(pl.x - h.x, pl.z - h.z), 4, dt);
    if (m.kid) this.hop(m, p, dt);
  }

  /** Kids bounce on the spot now and then. */
  private hop(m: Member, p: Ped, dt: number) {
    if (m.hopT <= 0) {
      if (Math.random() < dt * 0.15) m.hopT = 0.45;
      else return;
    }
    m.hopT = Math.max(0, m.hopT - dt);
    const h = p.h;
    h.y = groundY(h.x, h.z) + Math.sin((1 - m.hopT / 0.45) * Math.PI) * 0.22;
  }

  /** Out of sight and far behind: reappear near the player. */
  private teleport(m: Member, p: Ped) {
    const pl = this.g.player;
    const h = p.h;
    let x: number, z: number;
    const pp = this.plPl;
    if (pp) {
      x = pp.ox + 1.0 * pp.fx;
      z = pp.oz + 1.0 * pp.fz;
    } else {
      const sp = this.g.peds.randomSidewalkPoint(pl.x, pl.z, 12, 30);
      if (!sp || this.inView(sp.x, sp.z)) return false;
      x = sp.x;
      z = sp.z;
    }
    this.standUp(m, p);
    h.x = x;
    h.z = z;
    h.y = groundY(x, z);
    m.moving = false;
    m.stuck = 0;
    m.inPl = this.placeOf(x, z);
    return true;
  }

  /**
   * Straight walk to (tx, tz) through the doors of the rooms on the way (tPl = room the target is in),
   * with a side-step when stuck. Returns the distance left (large while still routing through a door).
   */
  private walkTo(m: Member, p: Ped, dt: number, tx: number, tz: number, tPl: Place | null, speed: number) {
    const peds = this.g.peds;
    const h = p.h;
    let wx = tx,
      wz = tz;
    const mp = m.inPl;
    if (mp !== tPl) {
      // leave the room we are in first, else enter the target one: line up with the door, then go through
      const P = mp ?? tPl!;
      const dx = h.x - P.ox,
        dz = h.z - P.oz;
      const u = dx * P.ux + dz * P.uz,
        d = dx * P.fx + dz * P.fz;
      const lined = Math.abs(u) < P.door - 0.25;
      const ld = mp ? (d > 1.3 || !lined ? 1.0 : -1.4) : d < -1.3 || !lined ? -1.2 : 1.4;
      wx = P.ox + ld * P.fx;
      wz = P.oz + ld * P.fz;
    }
    m.chkT -= dt;
    if (m.chkT <= 0) {
      m.chkT = 0.5;
      const moved = Math.hypot(h.x - m.cx, h.z - m.cz);
      m.cx = h.x;
      m.cz = h.z;
      if (moved < speed * 0.12 && Math.hypot(wx - h.x, wz - h.z) > 0.5) {
        if (m.sideT <= 0) {
          m.sideT = 0.9;
          m.side = -m.side;
        }
        m.stuck++;
      } else m.stuck = 0;
    }
    let d: number;
    if (m.sideT > 0) {
      m.sideT -= dt;
      const dx = wx - h.x,
        dz = wz - h.z;
      const l = Math.hypot(dx, dz) || 1;
      const sx = (-dz / l) * m.side + (dx / l) * 0.3,
        sz = (dx / l) * m.side + (dz / l) * 0.3;
      peds.moveTo(p, h.x + sx, h.z + sz, Math.min(speed, 2.5), dt);
      d = l;
    } else d = peds.moveTo(p, wx, wz, speed, dt);
    peds.collide(p);
    return mp !== tPl ? 99 : d;
  }

  /** Walk away and vanish once out of sight (date over, going home from far away). */
  private goAway(m: Member, p: Ped, dt: number) {
    const h = p.h;
    const pl = this.g.player;
    if (!m.hasL) {
      m.hasL = true;
      m.leaveT = 0;
      const sp = this.g.peds.randomSidewalkPoint(h.x, h.z, 30, 60);
      if (sp) {
        m.lx = sp.x;
        m.lz = sp.z;
      } else {
        const dx = h.x - pl.x,
          dz = h.z - pl.z;
        const l = Math.hypot(dx, dz) || 1;
        m.lx = h.x + (dx / l) * 40;
        m.lz = h.z + (dz / l) * 40;
      }
    }
    m.leaveT += dt;
    const d = this.walkTo(m, p, dt, m.lx, m.lz, null, m.kid ? 1.6 : 1.45);
    const dP = Math.hypot(h.x - pl.x, h.z - pl.z);
    if (dP > 60 || (!this.inView(h.x, h.z) && (dP > 25 || m.leaveT > 40 || d < 0.6))) m.drop = true;
  }

  /** At home: wander between spots, sometimes sit on the sofa or at the table. */
  private homeLife(m: Member, p: Ped, dt: number) {
    const h = p.h;
    const W = this.seatW;
    if (h.sit) {
      h.speed = 0;
      m.idleT -= dt;
      if (m.idleT <= 0) this.standUp(m, p);
      return;
    }
    if (m.wp === -1) {
      this.idle(m, p, dt);
      m.idleT -= dt;
      if (m.idleT <= 0) this.pickHome(m);
      return;
    }
    let tx: number, tz: number;
    if (m.wp === -2) {
      tx = W[m.seat * 6 + 2];
      tz = W[m.seat * 6 + 3];
    } else {
      tx = this.hw[m.wp * 2];
      tz = this.hw[m.wp * 2 + 1];
    }
    const d = this.walkTo(m, p, dt, tx, tz, this.apt, m.kid && m.run ? 2.6 : 1.15);
    if (d < 0.2) {
      if (m.wp === -2) {
        // sit down
        const s = m.seat * 6;
        h.x = W[s];
        h.z = W[s + 1];
        h.yaw = W[s + 4];
        h.y = W[s + 5] + 0.09 - HIP_H * h.look.height;
        h.sit = true;
        h.rest = true;
        h.speed = 0;
        m.idleT = rand(8, 20);
      } else m.idleT = rand(3, 8);
      m.wp = -1;
    } else if (m.stuck > 4) {
      m.stuck = 0;
      this.releaseSeat(m);
      m.wp = -1;
      m.idleT = 0.5;
    }
  }

  private pickHome(m: Member) {
    if (Math.random() < 0.3) {
      const k = Math.floor(Math.random() * 4);
      for (let i = 0; i < 4; i++) {
        const s = (k + i) % 4;
        if (this.seatBy[s]) continue;
        this.seatBy[s] = m;
        m.seat = s;
        m.wp = -2;
        return;
      }
    }
    const n = HOME_WP.length / 2;
    let i = Math.floor(Math.random() * n);
    if (i === m.lastWp) i = (i + 1) % n;
    m.wp = m.lastWp = i;
    m.run = m.kid && Math.random() < 0.4;
  }

  private standUp(m: Member, p: Ped) {
    const h = p.h;
    if (h.sit) {
      if (m.seat >= 0) {
        h.x = this.seatW[m.seat * 6 + 2];
        h.z = this.seatW[m.seat * 6 + 3];
      }
      h.sit = h.rest = false;
      h.y = groundY(h.x, h.z);
      m.idleT = rand(1, 3);
    }
    if (m.wp === -2) m.wp = -1;
    this.releaseSeat(m);
  }

  private releaseSeat(m: Member) {
    if (m.seat < 0) return;
    if (this.seatBy[m.seat] === m) this.seatBy[m.seat] = null;
    m.seat = -1;
  }

  // ------------------------------------------------------------------ render
  private render(dt: number) {
    const g = this.g;
    const vis = g.started && !g.paused && g.input.enabled && !g.player.dead;
    this.ui.update(dt, g.camera, vis);
    if (!vis) {
      this.ui.prompt('');
      this.ui.menu('');
      this.ui.meter(false, '', '', 0, '');
      return;
    }
    this.ui.prompt(this.menuKind ? '' : this.promptHtml);
    this.ui.menu(this.menuKind ? this.menuHtml : '');
    this.ui.meter(this.meterOn, this.mName, this.mStage, this.aff, this.mExtra);
  }

  // ------------------------------------------------------------------ text
  private e(m: Member) {
    return m.female ? 'e' : '';
  }
  /** the player's gender ending */
  private pe() {
    return this.g.player.h.look.female ? 'e' : '';
  }
  /** plural ending for the couple: "Fiancées" only when both are women */
  private cpl() {
    return this.partner?.female && this.g.player.h.look.female ? 'es' : 's';
  }
  private fmt(s: string, female: boolean, name: string) {
    return s
      .replace(/\{N\}/g, name)
      .replace(/\{e\}/g, female ? 'e' : '')
      .replace(/\{Il\}/g, female ? 'Elle' : 'Il')
      .replace(/\{p\}/g, this.pe());
  }
  private stageLabel() {
    if (this.married) return `Marié${this.cpl()}`;
    if (this.engaged) return `Fiancé${this.cpl()}`;
    if (this.live) return 'Vie commune';
    return this.stage >= 3 ? 'En couple' : this.stage === 2 ? 'Rendez-vous' : 'Rencontre';
  }

  // ------------------------------------------------------------------ save
  private save() {
    this.dirty = false;
    this.saveT = 2;
    const P = this.partner;
    const d = {
      v: 1,
      partner: P ? { seed: P.seed, name: P.name, female: P.female } : null,
      aff: Math.round(this.aff * 10) / 10,
      stage: this.stage,
      live: this.live,
      engaged: this.engaged,
      married: this.married,
      engagedAt: this.engagedAt,
      kids: this.kids.map((k) => ({ seed: k.seed, name: k.name, female: k.female, born: k.born })),
      babyAt: this.babyAt,
      hospital: P ? P.hospital : 0,
      lastSeen: Date.now(),
    };
    try {
      localStorage.setItem(SAVE_KEY, JSON.stringify(d));
    } catch {
      /* private mode / quota: not saved */
    }
  }

  private load() {
    let raw: unknown = null;
    try {
      raw = JSON.parse(localStorage.getItem(SAVE_KEY) ?? 'null');
    } catch {
      raw = null;
    }
    if (!raw || typeof raw !== 'object') return;
    const d = raw as Record<string, unknown>;
    const num = (v: unknown, lo: number, hi: number) => (typeof v === 'number' && Number.isFinite(v) ? clamp(v, lo, hi) : lo);
    const str = (v: unknown) => (typeof v === 'string' ? v.slice(0, 24) : '');
    const now = Date.now();
    const pt = d.partner as Record<string, unknown> | null | undefined;
    if (pt && typeof pt === 'object') {
      const seed = Math.round(num(pt.seed, 0, 2147483647));
      if (seed > 0) {
        const female = pt.female === true;
        const P = this.member(false, seed, str(pt.name) || nameFor(seed, female, false), female, 0);
        this.partner = P;
        this.aff = num(d.aff, 1, 100);
        this.stage = Math.round(num(d.stage, 1, 3));
        this.live = d.live === true;
        this.engaged = d.engaged === true;
        this.married = d.married === true;
        if (this.married) this.engaged = false;
        this.engagedAt = num(d.engagedAt, 0, now);
        P.hospital = num(d.hospital, 0, now + HOSPITAL_MS);
        if (P.hospital <= now) P.hospital = 0;
        P.mode = this.live ? 'home' : 'away';
        // long absences: affection fades a little (−1 per 6 h past the first 6 h, at most −15)
        const seen = num(d.lastSeen, 0, now);
        if (seen > 0) {
          const loss = Math.min(15, Math.floor((now - seen - SIX_H) / SIX_H));
          if (loss > 0) {
            this.offline = loss;
            this.aff = Math.max(1, this.aff - loss);
          }
        }
      }
    }
    if (Array.isArray(d.kids))
      for (const k of d.kids.slice(0, MAX_KIDS)) {
        if (!k || typeof k !== 'object') continue;
        const o = k as Record<string, unknown>;
        const seed = Math.round(num(o.seed, 0, 2147483647));
        if (!seed) continue;
        const female = o.female === true;
        const m = this.member(true, seed, str(o.name) || nameFor(seed, female, true), female, num(o.born, 0, now));
        m.mode = 'home';
        this.kids.push(m);
      }
    this.babyAt = this.kids.length < MAX_KIDS ? num(d.babyAt, 0, now + BABY_MS) : 0;
  }
}
