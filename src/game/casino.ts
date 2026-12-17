// Casino Lumière: slot machines, European roulette and blackjack, played from a key-driven overlay in the heists
// .hz-menu style. E near a game opens it; E, Escape or walking away closes it (a bet in play is settled first).
// Roulette and blackjack need their croupier at the table. Local only: nothing goes over the net.
import type { Game } from './game';
import type { Ped } from './peds';
import { getPlaces, toWorld, type GameKind, type Place } from '../world/places';
import { fmtMoney } from '../util';

const DIG = ['Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5'];
const NUM = ['Numpad1', 'Numpad2', 'Numpad3', 'Numpad4', 'Numpad5'];
const STAKES = [100, 500, 1000, 2000, 5000];
const PROMPT: Record<GameKind, string> = {
  slots: '<b>E</b>jouer à la machine à sous',
  roulette: '<b>E</b>jouer à la roulette',
  blackjack: '<b>E</b>jouer au blackjack',
};
const TITLE: Record<GameKind, string> = { slots: 'MACHINE À SOUS', roulette: 'ROULETTE', blackjack: 'BLACKJACK' };

// ---- slots: 3 independent reels, weights out of 32. Return to player ≈ 95 %.
const SLOT_STAKES = [100, 500, 2000];
const SYM = ['♣', '♥', '♦', '★', 'BAR', '7'];
const SYM_CLS = ['k', 'r', 'r', 'g', 'b', 'r'];
const WEIGHT = [10, 8, 6, 4, 3, 1];
/** × stake, three of a kind (7 7 7 = jackpot) */
const PAY3 = [5, 8, 12, 35, 60, 250];
/** × stake, exactly two of a kind */
const PAY2 = [0.5, 1, 1, 2, 2, 5];
const REEL_STOP = [0.8, 1.2, 1.6];

// ---- roulette (single zero)
const WHEEL = [0, 32, 15, 19, 4, 21, 2, 25, 17, 34, 6, 27, 13, 36, 11, 30, 8, 23, 10, 5, 24, 16, 33, 1, 20, 14, 31, 9, 22, 18, 29, 7, 28, 12, 35, 3, 26];
const WHEEL_AT = new Uint8Array(37);
WHEEL.forEach((n, i) => (WHEEL_AT[n] = i));
const IS_RED = new Uint8Array(37);
for (const n of [1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36]) IS_RED[n] = 1;
const BETS = ['Rouge', 'Noir', 'Pair', 'Impair'];
const SPIN_T = 3;

// ---- blackjack: 6-deck shoe, the bank stands on every 17
const DECKS = 6;
const RANK = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'V', 'D', 'R'];
const SUIT = ['♠', '♥', '♦', '♣'];
const DEAL_T = 0.6;
/** blackjack phases */
const BJ = { Idle: 0, Player: 1, Dealer: 2, Done: 3 } as const;

const CSS = `
.hz-menu .cz-top{display:flex;justify-content:center;align-items:center;gap:10px;margin:4px 0 10px}
.hz-menu .cz-reel{width:78px;height:78px;background:#111;border:2px solid #e7d37a;display:flex;align-items:center;justify-content:center;font:700 40px/1 Georgia,serif;color:#eee}
.hz-menu .cz-reel.b{font-size:24px;letter-spacing:1px;color:#7fc8ff}
.hz-menu .cz-reel.r{color:#ff4a3d}
.hz-menu .cz-reel.g{color:#e7d37a}
.hz-menu .cz-reel.s{opacity:.55}
.hz-menu .cz-num{width:86px;height:86px;border-radius:50%;border:4px solid #e7d37a;display:flex;align-items:center;justify-content:center;font:700 38px/1 Georgia,serif;color:#fff;background:#1a1a1a}
.hz-menu .cz-num.red{background:#b3121b}
.hz-menu .cz-num.zero{background:#137a3a}
.hz-menu .cz-hist{display:flex;flex-wrap:wrap;gap:4px;max-width:170px}
.hz-menu .cz-hist span{min-width:24px;padding:2px 3px;text-align:center;font:600 13px ui-monospace,Consolas,monospace;background:#1a1a1a;color:#fff}
.hz-menu .cz-hist span.red{background:#b3121b}
.hz-menu .cz-hist span.zero{background:#137a3a}
.hz-menu .cz-hand{display:flex;align-items:center;gap:6px;min-height:46px;padding:4px 0}
.hz-menu .cz-hand small{width:72px;color:#999;font-size:13px}
.hz-menu .cz-hand em{margin-left:auto;font-style:normal;color:#e7d37a;font:600 18px ui-monospace,Consolas,monospace}
.hz-menu .cz-card{min-width:30px;padding:7px 4px;background:#f4f1e8;color:#111;border-radius:4px;text-align:center;font:700 17px/1 Georgia,serif}
.hz-menu .cz-card.red{color:#c0221a}
.hz-menu .cz-card.hid{background:repeating-linear-gradient(45deg,#7a1018 0 5px,#5a0a12 5px 10px);color:transparent}
.hz-menu .cz-msg{min-height:22px;margin:2px 0 6px;font-size:16px;color:#e7d37a;text-align:center}
.hz-menu .cz-msg.w{color:#7fd36b}
.hz-menu .cz-msg.l{color:#ff6a5a}
.hz-menu .cz-pay{margin-top:8px;font-size:12px;color:#999;line-height:1.5}
.hz-menu .r u{text-decoration:none;color:#e7d37a;font-weight:600}
`;

interface Spot {
  p: Place;
  g: GameKind;
  x: number;
  z: number;
  r: number;
  /** croupier post (world), only when c >= 0 */
  c: number;
  cx: number;
  cz: number;
}

const div = (cls: string) => {
  const e = document.createElement('div');
  e.className = cls;
  return e;
};
const numCls = (n: number) => (n === 0 ? 'zero' : IS_RED[n] ? 'red' : '');

export class Casino {
  /** a game overlay is up: the integrator ignores the weapon keys and the wheel */
  open = false;
  private spots: Spot[] = [];
  private at: Spot | null = null;
  private dealer: Ped | null = null;
  private promptEl = div('hz-prompt');
  private menuEl = div('hz-menu');
  private shownPrompt = '';
  private shownMenu = '';
  private shownMoney = -1;
  private dirty = false;
  private msg = '';
  private msgCls = '';
  private stakeI = 0;
  // slots
  private sSpin = false;
  private sT = 0;
  private sBet = 0;
  private sRes = new Uint8Array(3);
  private sShow = new Uint8Array([5, 5, 5]);
  // roulette
  private rSpin = false;
  private rT = 0;
  private rBet = 0;
  /** 1 rouge, 2 noir, 3 pair, 4 impair, 5 plein */
  private rKind = 0;
  private rNum = 17;
  private rRes = 0;
  private rFrom = 0;
  private rSteps = 0;
  private rShow = 0;
  private rHist = new Int8Array(10).fill(-1);
  // blackjack
  private shoe = new Uint8Array(52 * DECKS);
  private shoeAt = 52 * DECKS;
  private ph = new Uint8Array(12);
  private phN = 0;
  private dh = new Uint8Array(12);
  private dhN = 0;
  private bj: number = BJ.Idle;
  private bjBet = 0;
  private bjT = 0;
  private hole = true;

  constructor(private g: Game) {
    for (const p of getPlaces()) {
      if (!p.games) continue;
      for (const s of p.games) {
        const [x, z] = toWorld(p, s.u, s.d);
        const c = p.clerks[s.c];
        const [cx, cz] = c ? toWorld(p, c.u, c.d) : [x, z];
        this.spots.push({ p, g: s.g, x, z, r: s.r, c: c ? s.c : -1, cx, cz });
      }
    }
    for (let i = 0; i < this.shoe.length; i++) this.shoe[i] = i % 52;
    const style = document.createElement('style');
    style.textContent = CSS;
    document.head.appendChild(style);
    const root = document.getElementById('ui') ?? document.body;
    root.prepend(this.promptEl, this.menuEl);
    addEventListener('keydown', (e) => {
      if (e.code === 'Escape' && this.open) this.close();
    });
    document.addEventListener('pointerlockchange', () => {
      if (document.pointerLockElement) return;
      if (this.open) this.close();
      this.setPrompt('');
    });
  }

  // ------------------------------------------------------------------ frame
  update(dt: number) {
    const g = this.g;
    if (!g.started) return;
    const pl = g.player;
    const onFoot = !pl.dead && !pl.busted && !pl.inCar;
    const ui = !g.paused && g.input.enabled;
    if (this.open) {
      const s = this.at!;
      this.tick(dt);
      const dx = pl.x - s.x,
        dz = pl.z - s.z,
        far = s.r + 1.5;
      if (!ui || !onFoot || dx * dx + dz * dz > far * far) this.close();
      else if (s.c >= 0 && !this.croupier(s)) {
        this.close();
        g.hud.note('Le croupier a quitté la table.', 3500);
      } else if (g.input.hit('KeyE')) {
        g.audio.uiClick();
        this.close();
      } else this.keys();
      this.setPrompt('');
      this.render();
      return;
    }
    let prompt = '';
    if (ui && onFoot) {
      let best: Spot | null = null,
        bd = Infinity;
      for (const s of this.spots) {
        const dx = pl.x - s.x,
          dz = pl.z - s.z;
        const d2 = dx * dx + dz * dz;
        if (d2 < s.r * s.r && d2 < bd && Math.abs(pl.y - s.p.y0) < 1.6) {
          bd = d2;
          best = s;
        }
      }
      if (best) {
        prompt = PROMPT[best.g];
        if (g.input.hit('KeyE')) {
          if (best.c >= 0 && !this.croupier(best)) g.hud.note('Pas de croupier à cette table.', 3000);
          else {
            g.audio.uiClick();
            this.openAt(best);
            prompt = '';
          }
        }
      }
    }
    this.setPrompt(prompt);
    this.render();
  }

  private openAt(s: Spot) {
    this.open = true;
    this.at = s;
    this.msg = s.g === 'slots' ? 'Choisissez votre mise.' : 'Faites vos jeux.';
    this.msgCls = '';
    if (this.stakeI >= STAKES.length) this.stakeI = 0;
    this.dirty = true;
  }

  /** Closes the overlay; a bet in play is settled first (the result goes to the notes). */
  private close() {
    if (!this.open) return;
    const pending = this.sSpin || this.rSpin || this.bj === BJ.Player || this.bj === BJ.Dealer;
    if (this.sSpin) this.endSlots();
    if (this.rSpin) this.endRoulette();
    if (this.bj === BJ.Player) this.stand();
    while (this.bj === BJ.Dealer) this.dealerStep();
    if (this.bj === BJ.Done) this.bj = BJ.Idle;
    if (pending && this.msg) this.g.hud.note(this.msg, 4000);
    this.open = false;
    this.at = null;
    this.dealer = null;
    this.dirty = true;
    this.render();
  }

  /** The croupier of this table stands at its post, alive and calm. */
  private croupier(s: Spot) {
    const d = this.dealer;
    if (d && this.at === s && this.calm(d, s)) return true;
    this.dealer = null;
    for (const p of this.g.peds.list) {
      if (!p.post || p.place !== s.p.i) continue;
      const dx = p.post.x - s.cx,
        dz = p.post.z - s.cz;
      if (dx * dx + dz * dz < 0.36 && this.calm(p, s)) {
        if (this.at === s) this.dealer = p;
        return true;
      }
    }
    return false;
  }

  private calm(p: Ped, s: Spot) {
    if (p.pooled || p.h.dead || p.hostile || p.place !== s.p.i || p.state === 'cower' || p.state === 'flee') return false;
    const dx = p.h.x - s.cx,
      dz = p.h.z - s.cz;
    return dx * dx + dz * dz < 2.25;
  }

  // ------------------------------------------------------------------ input
  private keys() {
    const inp = this.g.input;
    let k = 0;
    for (let i = 0; i < 5; i++)
      if (inp.hit(DIG[i]) || inp.hit(NUM[i])) {
        k = i + 1;
        break;
      }
    const step = (inp.hit('ArrowUp') || inp.wheel < 0 ? 1 : 0) - (inp.hit('ArrowDown') || inp.wheel > 0 ? 1 : 0);
    const side = (inp.hit('ArrowRight') ? 1 : 0) - (inp.hit('ArrowLeft') ? 1 : 0);
    switch (this.at!.g) {
      case 'slots':
        if (k >= 1 && k <= 3 && !this.sSpin) this.spinSlots(SLOT_STAKES[k - 1]);
        break;
      case 'roulette':
        if (this.rSpin) break;
        if (step) this.setStake(step);
        if (side) {
          this.rNum = (this.rNum + side + 37) % 37;
          this.click();
        }
        if (k) this.spinRoulette(k);
        break;
      case 'blackjack':
        if (this.bj === BJ.Idle || this.bj === BJ.Done) {
          if (step) this.setStake(step);
          if (k === 1) this.deal();
        } else if (this.bj === BJ.Player) {
          if (k === 1) this.hit();
          else if (k === 2) this.stand();
          else if (k === 3) this.double();
        }
        break;
    }
  }

  private setStake(step: number) {
    const i = Math.max(0, Math.min(STAKES.length - 1, this.stakeI + step));
    if (i === this.stakeI) return;
    this.stakeI = i;
    this.click();
  }

  private click() {
    this.g.audio.uiClick();
    this.dirty = true;
  }

  private take(n: number) {
    const pl = this.g.player;
    if (pl.money < n) {
      this.say('Pas assez d’argent.', 'l');
      return false;
    }
    pl.money -= n;
    return true;
  }

  private win(n: number) {
    this.g.player.money += n;
    this.g.audio.pickup();
  }

  private say(text: string, cls = '') {
    this.msg = text;
    this.msgCls = cls;
    this.dirty = true;
  }

  // ------------------------------------------------------------------ animation
  private tick(dt: number) {
    if (this.sSpin) {
      this.sT += dt;
      for (let i = 0; i < 3; i++) {
        const v = this.sT >= REEL_STOP[i] ? this.sRes[i] : (Math.floor(this.sT * 14) + i * 2) % SYM.length;
        if (v !== this.sShow[i]) {
          this.sShow[i] = v;
          this.dirty = true;
        }
      }
      if (this.sT >= REEL_STOP[2]) this.endSlots();
    }
    if (this.rSpin) {
      this.rT += dt;
      const f = Math.min(1, this.rT / SPIN_T),
        e = 1 - (1 - f) * (1 - f) * (1 - f);
      const n = WHEEL[(this.rFrom + Math.floor(e * this.rSteps + 1e-6)) % 37];
      if (n !== this.rShow) {
        this.rShow = n;
        this.dirty = true;
      }
      if (f >= 1) this.endRoulette();
    }
    if (this.bj === BJ.Dealer) {
      this.bjT -= dt;
      if (this.bjT <= 0) this.dealerStep();
    }
  }

  // ------------------------------------------------------------------ slots
  private spinSlots(bet: number) {
    if (!this.take(bet)) return;
    this.g.audio.uiClick();
    this.sSpin = true;
    this.sT = 0;
    this.sBet = bet;
    for (let i = 0; i < 3; i++) {
      let r = Math.random() * 32,
        s = 0;
      while (r >= WEIGHT[s]) r -= WEIGHT[s++];
      this.sRes[i] = s;
    }
    this.say(`Mise €${fmtMoney(bet)}…`);
  }

  private endSlots() {
    this.sSpin = false;
    const [a, b, c] = this.sRes;
    this.sShow.set(this.sRes);
    let mult = 0;
    if (a === b && b === c) mult = PAY3[a];
    else if (a === b || a === c) mult = PAY2[a];
    else if (b === c) mult = PAY2[b];
    const gain = Math.round(this.sBet * mult);
    if (a === 5 && b === 5 && c === 5) {
      this.win(gain);
      this.say(`JACKPOT ! +€${fmtMoney(gain)}`, 'w');
      this.g.hud.big('JACKPOT !', '#e7d37a', 3.5);
      this.g.hud.note(`Jackpot au Casino Lumière : €${fmtMoney(gain)} !`, 6000);
    } else if (gain > 0) {
      this.win(gain);
      this.say(gain >= this.sBet ? `Gagné : +€${fmtMoney(gain)}` : `Lot de consolation : €${fmtMoney(gain)}`, 'w');
    } else this.say('Perdu.', 'l');
  }

  // ------------------------------------------------------------------ roulette
  private spinRoulette(kind: number) {
    const bet = STAKES[this.stakeI];
    if (!this.take(bet)) return;
    this.g.audio.uiClick();
    this.rSpin = true;
    this.rT = 0;
    this.rBet = bet;
    this.rKind = kind;
    this.rRes = Math.floor(Math.random() * 37);
    this.rFrom = WHEEL_AT[this.rShow];
    // 3 to 4 turns of the wheel, landing on the drawn pocket
    this.rSteps = 37 * (3 + Math.floor(Math.random() * 2)) + ((WHEEL_AT[this.rRes] - this.rFrom + 37) % 37);
    this.say(`Les jeux sont faits : €${fmtMoney(bet)} sur ${kind === 5 ? `le ${this.rNum}` : BETS[kind - 1].toLowerCase()}. Rien ne va plus !`);
  }

  private endRoulette() {
    this.rSpin = false;
    const n = this.rRes,
      k = this.rKind;
    this.rShow = n;
    this.rHist.copyWithin(1, 0);
    this.rHist[0] = n;
    const won = k === 5 ? n === this.rNum : n !== 0 && (k === 1 ? IS_RED[n] === 1 : k === 2 ? IS_RED[n] === 0 : k === 3 ? n % 2 === 0 : n % 2 === 1);
    const name = n === 0 ? '0 vert' : `${n} ${IS_RED[n] ? 'rouge' : 'noir'}`;
    if (won) {
      const gain = this.rBet * (k === 5 ? 36 : 2);
      this.win(gain);
      this.say(`${name} : gagné, +€${fmtMoney(gain)} !`, 'w');
      if (k === 5) this.g.hud.note(`Plein sur le ${n} : €${fmtMoney(gain)} !`, 5000);
    } else this.say(`${name} : perdu.`, 'l');
  }

  // ------------------------------------------------------------------ blackjack
  private draw() {
    if (this.shoeAt >= this.shoe.length) this.shuffle();
    return this.shoe[this.shoeAt++];
  }

  private shuffle() {
    const s = this.shoe;
    for (let i = s.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const t = s[i];
      s[i] = s[j];
      s[j] = t;
    }
    this.shoeAt = 0;
  }

  /** best total of a hand (aces count 11 when that does not bust) */
  private total(h: Uint8Array, n: number) {
    let t = 0,
      ace = false;
    for (let i = 0; i < n; i++) {
      const r = (h[i] >> 2) + 1;
      t += r > 10 ? 10 : r;
      if (r === 1) ace = true;
    }
    return ace && t <= 11 ? t + 10 : t;
  }

  private deal() {
    const bet = STAKES[this.stakeI];
    if (!this.take(bet)) return;
    this.g.audio.uiClick();
    if (this.shoe.length - this.shoeAt < 52) this.shuffle();
    this.bjBet = bet;
    this.phN = this.dhN = 0;
    this.ph[this.phN++] = this.draw();
    this.dh[this.dhN++] = this.draw();
    this.ph[this.phN++] = this.draw();
    this.dh[this.dhN++] = this.draw();
    this.hole = true;
    this.bj = BJ.Player;
    const p = this.total(this.ph, 2),
      d = this.total(this.dh, 2);
    if (p === 21 || d === 21) {
      // naturals settle at once
      this.hole = false;
      this.bj = BJ.Done;
      if (p === 21 && d === 21) {
        this.win(bet);
        this.say('Deux blackjacks : égalité, mise rendue.');
      } else if (p === 21) {
        const gain = Math.round(bet * 2.5);
        this.win(gain);
        this.say(`Blackjack ! +€${fmtMoney(gain)}`, 'w');
      } else this.say('Blackjack de la banque : perdu.', 'l');
      return;
    }
    this.say('Tirer, rester ou doubler ?');
  }

  private hit() {
    this.g.audio.uiClick();
    this.ph[this.phN++] = this.draw();
    const t = this.total(this.ph, this.phN);
    if (t > 21) {
      this.hole = false;
      this.bj = BJ.Done;
      this.say(`${t} : vous sautez, perdu.`, 'l');
    } else if (t === 21 || this.phN >= this.ph.length) this.stand();
    else this.dirty = true;
  }

  private stand() {
    this.bj = BJ.Dealer;
    this.bjT = DEAL_T;
    this.say('La banque joue…');
  }

  private double() {
    if (this.phN !== 2) return;
    if (!this.take(this.bjBet)) return;
    this.bjBet *= 2;
    this.hit();
    if (this.bj === BJ.Player) this.stand();
  }

  /** one dealer action: show the hole card, draw below 17, then settle */
  private dealerStep() {
    this.bjT = DEAL_T;
    this.dirty = true;
    if (this.hole) {
      this.hole = false;
      return;
    }
    const d = this.total(this.dh, this.dhN);
    if (d < 17 && this.dhN < this.dh.length) {
      this.dh[this.dhN++] = this.draw();
      this.g.audio.uiClick();
      return;
    }
    const p = this.total(this.ph, this.phN);
    this.bj = BJ.Done;
    if (d > 21 || p > d) {
      const gain = this.bjBet * 2;
      this.win(gain);
      this.say(d > 21 ? `La banque saute (${d}) : +€${fmtMoney(gain)}` : `${p} contre ${d} : +€${fmtMoney(gain)}`, 'w');
    } else if (p === d) {
      this.win(this.bjBet);
      this.say(`${p} partout : égalité, mise rendue.`);
    } else this.say(`${p} contre ${d} : perdu.`, 'l');
  }

  // ------------------------------------------------------------------ ui
  private setPrompt(html: string) {
    if (html === this.shownPrompt) return;
    this.shownPrompt = html;
    this.promptEl.innerHTML = html;
    this.promptEl.style.display = html ? 'block' : 'none';
  }

  /** Rebuilds the overlay only when something on it changed. */
  private render() {
    if (this.open) {
      const m = Math.round(this.g.player.money);
      if (m !== this.shownMoney) {
        this.shownMoney = m;
        this.dirty = true;
      }
    }
    if (!this.dirty) return;
    this.dirty = false;
    const html = this.open ? this.menuHtml() : '';
    if (html === this.shownMenu) return;
    this.shownMenu = html;
    this.menuEl.innerHTML = html;
    this.menuEl.style.display = html ? 'block' : 'none';
  }

  private menuHtml() {
    const kind = this.at!.g;
    const money = this.g.player.money;
    const busy = this.sSpin || this.rSpin || this.bj === BJ.Player || this.bj === BJ.Dealer;
    const stake = STAKES[this.stakeI];
    let h = `<h3>${TITLE[kind]}</h3>`;
    const row = (key: string, label: string, small: string, em: string, ok: boolean) =>
      `<div class="r${ok ? '' : ' no'}"><b>${key}</b><span>${label}${small ? `<small>${small}</small>` : ''}</span>${em ? `<em>${em}</em>` : ''}</div>`;
    const msg = () => `<div class="cz-msg${this.msgCls ? ' ' + this.msgCls : ''}">${this.msg}</div>`;
    if (kind === 'slots') {
      h += '<div class="cz-top">';
      for (let i = 0; i < 3; i++) {
        const s = this.sShow[i],
          spinning = this.sSpin && this.sT < REEL_STOP[i];
        h += `<div class="cz-reel ${SYM_CLS[s]}${spinning ? ' s' : ''}">${SYM[s]}</div>`;
      }
      h += '</div>' + msg();
      SLOT_STAKES.forEach((b, i) => (h += row(String(i + 1), `Jouer €${fmtMoney(b)}`, '', '', !busy && money >= b)));
      h +=
        '<div class="cz-pay">Trois identiques : 7 7 7 ×250 (jackpot) · BAR ×60 · ★ ×35 · ♦ ×12 · ♥ ×8 · ♣ ×5<br>' +
        'Deux identiques : 7 ×5 · BAR ×2 · ★ ×2 · ♦ ×1 · ♥ ×1 · ♣ ×0,5</div>';
    } else if (kind === 'roulette') {
      const n = this.rShow;
      h += `<div class="cz-top"><div class="cz-num ${numCls(n)}">${n}</div><div class="cz-hist">`;
      for (const v of this.rHist) if (v >= 0) h += `<span class="${numCls(v)}">${v}</span>`;
      h += '</div></div>' + msg();
      const ok = !busy && money >= stake;
      BETS.forEach((b, i) => (h += row(String(i + 1), b, 'paie 1 pour 1, perd sur le 0', '', ok)));
      h += row('5', `Plein sur le <u>${this.rNum}</u>`, '← → changer de numéro · paie 35 pour 1', '', ok);
      h += row('↑↓', 'Mise', `€${fmtMoney(STAKES[0])} à €${fmtMoney(STAKES[STAKES.length - 1])}`, `€${fmtMoney(stake)}`, !busy);
    } else {
      const card = (c: number, hid: boolean) =>
        hid ? '<div class="cz-card hid">?</div>' : `<div class="cz-card${(c & 3) === 1 || (c & 3) === 2 ? ' red' : ''}">${RANK[c >> 2]}${SUIT[c & 3]}</div>`;
      const live = this.bj !== BJ.Idle;
      h += '<div class="cz-hand"><small>Banque</small>';
      if (live) {
        for (let i = 0; i < this.dhN; i++) h += card(this.dh[i], i === 1 && this.hole);
        h += `<em>${this.hole ? this.total(this.dh, 1) : this.total(this.dh, this.dhN)}</em>`;
      }
      h += '</div><div class="cz-hand"><small>Vous</small>';
      if (live) {
        for (let i = 0; i < this.phN; i++) h += card(this.ph[i], false);
        h += `<em>${this.total(this.ph, this.phN)}</em>`;
      }
      h += '</div>' + msg();
      if (this.bj === BJ.Player) {
        h += row('1', 'Tirer', '', '', true);
        h += row('2', 'Rester', '', '', true);
        h += row('3', 'Doubler', 'une seule carte de plus', `€${fmtMoney(this.bjBet)}`, this.phN === 2 && money >= this.bjBet);
      } else if (this.bj === BJ.Dealer) {
        h += row('…', 'La banque tire', '', `€${fmtMoney(this.bjBet)} en jeu`, false);
      } else {
        h += row('1', this.bj === BJ.Done ? 'Nouvelle donne' : 'Distribuer', '', `€${fmtMoney(stake)}`, money >= stake);
        h += row('↑↓', 'Mise', `€${fmtMoney(STAKES[0])} à €${fmtMoney(STAKES[STAKES.length - 1])}`, `€${fmtMoney(stake)}`, true);
      }
      h += '<div class="cz-pay">La banque tire à 16 et reste à 17 · Blackjack paie 3 pour 2 · Égalité : mise rendue</div>';
    }
    h += `<div class="f"><span>E quitter</span><span>Argent : <i>€${fmtMoney(money)}</i></span></div>`;
    return h;
  }
}
