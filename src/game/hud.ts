// DOM HUD: money, weapon, wanted stars, health/armour, rotating minimap, street names, speed, messages, title screen.
import { CELLS, ROADS, RIVER, ETOILE, WORLD, CHAMP, TUILERIES, CONCORDE, LOUVRE, TROCA, SPAWNS, streetAt, districtAt } from '../world/layout';
import { WEAPONS, isMelee, isThrowable } from './weapons';
import { clamp, fmtMoney } from '../util';
import { getPlaces, placeCenter } from '../world/places';
import type { Game } from './game';

const CSS = `
#ui *{box-sizing:border-box}
.hud{position:absolute;inset:0;transition:opacity .4s}
.hud.hidden{opacity:0}
.tr{position:absolute;top:22px;right:30px;text-align:right;font-family:Impact,"Arial Narrow Bold","Arial Black",sans-serif;letter-spacing:1px}
.clock{font-size:20px;color:#e9e9e9;text-shadow:0 2px 3px #000}
.money{font-size:38px;color:#7fd36b;text-shadow:0 2px 0 #0b2a07,0 3px 6px #000;line-height:1.05}
.wpn{display:flex;align-items:center;justify-content:flex-end;gap:12px;margin-top:6px}
.wpn .name{font-size:22px;color:#fff;text-shadow:0 2px 3px #000}
.wpn .ammo{font-size:26px;color:#fff;text-shadow:0 2px 3px #000}
.wpn .ammo small{font-size:18px;color:#bbb}
.wpn .reload{font-size:15px;color:#ffcf4a}
.wpn .ico{display:inline-block;width:66px;height:26px;color:#fff;filter:drop-shadow(0 2px 2px #000)}
.wpn .ico svg{display:block;width:100%;height:100%;fill:currentColor}
.scope{position:absolute;inset:0;pointer-events:none;opacity:0;transition:opacity .08s;background:radial-gradient(circle at 50% 50%,transparent 0,transparent 37vmin,rgba(0,0,0,.6) 37.3vmin,#000 39vmin)}
.scope i{position:absolute;background:rgba(0,0,0,.85)}
.scope .h{left:0;right:0;top:50%;height:2px;margin-top:-1px}
.scope .v{top:0;bottom:0;left:50%;width:2px;margin-left:-1px}
.scope .h2{left:calc(50% - 37vmin);width:30vmin;top:50%;height:6px;margin-top:-3px}
.scope .h3{right:calc(50% - 37vmin);width:30vmin;top:50%;height:6px;margin-top:-3px}
.scope .v2{top:calc(50% + 7vmin);height:30vmin;left:50%;width:6px;margin-left:-3px}
.scope b{position:absolute;left:50%;top:50%;width:4px;height:4px;margin:-2px 0 0 -2px;border-radius:2px;background:#ff3a2a}
.stars{margin-top:8px;font-size:34px;letter-spacing:2px;line-height:1;text-shadow:0 2px 3px #000}
.stars span{color:rgba(255,255,255,.18)}
.stars span.on{color:#f4f4f4}
.stars.hidden span.on{animation:blink .5s steps(2) infinite}
.stars.flash span.on{animation:pop .5s ease-out 2}
@keyframes blink{50%{color:rgba(255,255,255,.25)}}
@keyframes pop{0%{color:#ff3b3b}100%{color:#f4f4f4}}
.map{position:absolute;left:34px;bottom:34px;width:206px}
.map canvas{display:block;width:206px;height:206px;border-radius:50%;box-shadow:0 0 0 3px rgba(0,0,0,.65),0 6px 20px rgba(0,0,0,.6)}
.bars{display:flex;gap:6px;margin-top:10px}
.bar{height:9px;background:rgba(0,0,0,.6);border:1px solid rgba(0,0,0,.8);flex:1;position:relative;overflow:hidden}
.bar i{position:absolute;inset:0;transform-origin:left;transition:transform .2s}
.bar.hp i{background:linear-gradient(#69c95a,#3d8d31)}
.bar.hp.low i{background:linear-gradient(#ff4b4b,#a31515);animation:blink .6s infinite}
.bar.ar i{background:linear-gradient(#64a8ff,#2e66c4)}
.place{position:absolute;left:260px;bottom:48px;font-family:Impact,"Arial Narrow Bold",sans-serif;text-shadow:0 2px 4px #000;transition:opacity .6s}
.place .st{font-size:28px;color:#fff;letter-spacing:.5px}
.place .di{font-size:19px;color:#e7d37a;letter-spacing:2px;text-transform:uppercase}
.speed{position:absolute;right:34px;bottom:30px;opacity:0;font-family:Impact,"Arial Narrow Bold",sans-serif;text-align:right;text-shadow:0 2px 4px #000;transition:opacity .3s}
.speed b{font-size:64px;font-weight:normal;color:#fff;line-height:.9}
.speed span{font-size:20px;color:#ccc;margin-left:4px}
.cross{position:absolute;left:50%;top:50%;width:0;height:0;transition:opacity .15s}
.cross i{position:absolute;background:#fff;box-shadow:0 0 2px #000}
.cross .d{width:4px;height:4px;left:-2px;top:-2px;border-radius:2px}
.cross .l,.cross .r{width:9px;height:2px;top:-1px}
.cross .u,.cross .b{width:2px;height:9px;left:-1px}
.cross .hm{position:absolute;left:-12px;top:-12px;width:24px;height:24px;opacity:0;transition:opacity .1s}
.cross .hm:before,.cross .hm:after{content:"";position:absolute;left:11px;top:-2px;width:2px;height:28px;background:#ff3030;transform:rotate(45deg)}
.cross .hm:after{transform:rotate(-45deg)}
.notes{position:absolute;left:34px;top:28px;max-width:420px}
.note{background:rgba(0,0,0,.72);color:#fff;font-size:17px;padding:12px 16px;margin-bottom:8px;border-left:4px solid #e7d37a;animation:nin .25s ease-out;transition:opacity .5s}
@keyframes nin{from{transform:translateX(-20px);opacity:0}}
.big{position:absolute;left:0;right:0;top:40%;text-align:center;font-family:Impact,"Arial Black",sans-serif;font-size:120px;letter-spacing:6px;opacity:0;transform:scale(1.4);transition:opacity .6s,transform 2.5s cubic-bezier(.1,.7,.2,1);-webkit-text-stroke:3px #000;text-shadow:0 6px 18px rgba(0,0,0,.7)}
.big.on{opacity:1;transform:scale(1)}
.streak{position:absolute;left:0;right:0;top:24%;text-align:center;font-family:Impact,"Arial Black",sans-serif;font-size:46px;color:#ff3a2a;-webkit-text-stroke:2px #000;letter-spacing:3px;opacity:0;transition:opacity .3s,transform .3s;transform:scale(.8)}
.streak.on{opacity:1;transform:scale(1)}
.vig{position:absolute;inset:0;pointer-events:none;background:radial-gradient(ellipse at center,rgba(0,0,0,0) 55%,rgba(170,0,0,.75) 100%);opacity:0}
.arrest{position:absolute;left:50%;top:62%;width:240px;margin-left:-120px;height:8px;background:rgba(0,0,0,.6);opacity:0;transition:opacity .2s}
.arrest i{position:absolute;inset:0;background:#3c7bff;transform-origin:left}
.title{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;background:radial-gradient(ellipse at 50% 60%,rgba(0,0,0,.15),rgba(0,0,0,.82));pointer-events:auto;transition:opacity .8s}
.title.gone{opacity:0;pointer-events:none}
.title h1{margin:0;font-family:Impact,"Arial Black",sans-serif;font-weight:normal;font-size:min(22vw,230px);letter-spacing:.06em;line-height:.9;color:#fff;-webkit-text-stroke:4px #000;text-shadow:0 10px 40px rgba(0,0,0,.8)}
.title h1 em{font-style:normal;color:#e7d37a}
.title .tag{font-family:Impact,"Arial Narrow Bold",sans-serif;font-size:26px;letter-spacing:.5em;color:#ddd;margin:6px 0 34px;text-transform:uppercase}
.title .go{font-family:Impact,"Arial Narrow Bold",sans-serif;font-size:30px;letter-spacing:3px;color:#fff;padding:12px 36px;border:3px solid #fff;animation:pulse 1.6s ease-in-out infinite}
.title .go.wait{border-color:#666;color:#999;animation:none}
@keyframes pulse{50%{background:rgba(255,255,255,.14)}}
.title .menu{display:none;flex-direction:column;align-items:center;gap:14px}
.title.ok .menu{display:flex}
.title.ok .go.wait{display:none}
.title .btns{display:flex;gap:16px}
.title button.go{background:none;cursor:pointer;font-family:Impact,"Arial Narrow Bold",sans-serif;min-width:230px}
.title button.go:hover,.title button.go:focus-visible{background:rgba(255,255,255,.2);outline:none}
.title button.multi{border-color:#e7d37a;color:#e7d37a}
.title .fields{display:flex;gap:12px}
.title .fields label{display:flex;flex-direction:column;gap:5px;font-size:12px;letter-spacing:2px;color:#bbb;text-transform:uppercase;text-shadow:0 1px 2px #000}
.title input{width:230px;padding:9px 12px;font-size:17px;color:#fff;background:rgba(0,0,0,.55);border:2px solid rgba(255,255,255,.35);outline:none;font-family:inherit}
.title input:focus{border-color:#e7d37a}
.title .hint{font-size:13px;color:#aaa;text-shadow:0 1px 2px #000;max-width:520px;text-align:center}
.feed{position:absolute;right:30px;top:222px;display:flex;flex-direction:column;align-items:flex-end;gap:5px}
.feed div{background:rgba(0,0,0,.6);color:#fff;font-size:15px;padding:5px 10px;transition:opacity .6s;animation:nin .25s ease-out}
.feed span{color:#bbb;margin:0 4px}
.chat{position:absolute;left:34px;bottom:290px;width:400px;display:flex;flex-direction:column;gap:3px}
.chat .ln{background:rgba(0,0,0,.5);color:#eee;font-size:15px;padding:4px 9px;transition:opacity .8s;word-wrap:break-word}
.chat .ln b{margin-right:6px}
.chat input{display:none;margin-top:4px;padding:7px 10px;font-size:15px;color:#fff;background:rgba(0,0,0,.75);border:1px solid #e7d37a;outline:none;font-family:inherit;pointer-events:auto}
.chat.open input{display:block}
.chat.open .ln{opacity:1!important}
.board{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);min-width:440px;background:rgba(10,10,12,.86);color:#eee;padding:18px 22px;display:none;box-shadow:0 10px 40px rgba(0,0,0,.6)}
.board.on{display:block}
.board .bh{display:flex;justify-content:space-between;align-items:baseline;font-family:Impact,"Arial Narrow Bold",sans-serif;letter-spacing:1px;margin-bottom:10px}
.board .bh b{font-size:26px;font-weight:normal;color:#e7d37a}
.board .bh span{color:#aaa;font-size:16px}
.board table{width:100%;border-collapse:collapse;font-size:16px}
.board th{text-align:left;font-weight:600;color:#999;font-size:12px;letter-spacing:1px;text-transform:uppercase;padding:4px 6px;border-bottom:1px solid #333}
.board td{padding:6px;border-bottom:1px solid #222}
.board th:not(:first-child),.board td:not(:first-child){text-align:right;width:70px;font-variant-numeric:tabular-nums}
.board td i{display:inline-block;width:10px;height:10px;margin-right:9px;border-radius:2px}
.board tr.me td{background:rgba(231,211,122,.1)}
.board .inv{margin-top:12px;font-size:13px;color:#aaa}
.board .inv b{color:#fff;user-select:all}
.title .keys{margin-top:34px;display:grid;grid-template-columns:auto auto auto auto;gap:6px 26px;font-size:14px;color:#ccc;text-shadow:0 1px 2px #000}
.title .keys b{color:#fff;font-weight:600;display:inline-block;min-width:54px;text-align:right;margin-right:8px;font-family:ui-monospace,Consolas,monospace;font-size:13px}
.title .warn{position:absolute;bottom:18px;font-size:12px;color:#888;letter-spacing:.5px}
.pause{position:absolute;inset:0;display:none;align-items:center;justify-content:center;background:radial-gradient(ellipse at center,rgba(0,0,0,.35),rgba(0,0,0,.82));pointer-events:auto}
.pause.on{display:flex}
.pause .pm{width:min(560px,92vw);max-height:92vh;overflow:auto;background:rgba(10,10,12,.93);border-top:4px solid #e7d37a;box-shadow:0 20px 60px rgba(0,0,0,.7);padding:22px 26px 24px;color:#eee;font-size:15px}
.pause h2{margin:0 0 4px;font:normal 58px/1 Impact,"Arial Narrow Bold",sans-serif;letter-spacing:6px;color:#fff;text-shadow:0 3px 0 #000}
.pause h2 em{font-style:normal;color:#e7d37a}
.pause .sub{color:#999;font-size:13px;margin-bottom:16px;min-height:16px}
.pause .sub.warn{color:#ffcf4a}
.pause .pb{display:block;width:100%;margin:0 0 8px;padding:12px 16px;border:0;background:#e7d37a;color:#111;font:normal 24px Impact,"Arial Narrow Bold",sans-serif;letter-spacing:3px;cursor:pointer;text-align:left}
.pause .pb:hover,.pause .pb:focus-visible{background:#fff;outline:none}
.pause .pb.q{background:transparent;color:#bbb;border:1px solid #3a3a3a;font-size:18px;padding:9px 16px}
.pause .pb.q:hover,.pause .pb.q:focus-visible{color:#fff;border-color:#888}
.pause .sec{margin-top:16px;padding-top:12px;border-top:1px solid #262626}
.pause h3{margin:0 0 8px;font:600 12px/1 "Helvetica Neue",Arial,sans-serif;letter-spacing:2px;text-transform:uppercase;color:#888}
.pause .row{display:grid;grid-template-columns:150px 1fr 56px;align-items:center;gap:12px;margin:6px 0}
.pause .row output{text-align:right;font-variant-numeric:tabular-nums;color:#e7d37a}
.pause input[type=range]{width:100%;accent-color:#e7d37a;cursor:pointer}
.pause .board.inl{position:static;transform:none;display:block;min-width:0;background:none;box-shadow:none;padding:0}
.pause .board.inl .bh b{font-size:22px}
.pause .board.inl .inv{display:none}
.pause .invr{display:flex;gap:8px;margin-top:10px}
.pause .invr input{flex:1;min-width:0;background:#000;border:1px solid #333;color:#ddd;padding:7px 9px;font:13px ui-monospace,Consolas,monospace;user-select:all}
.pause .invr button{background:#222;border:1px solid #444;color:#eee;padding:0 14px;cursor:pointer;font-size:13px}
.pause .invr button:hover{background:#333}
.pause .solo{color:#aaa;font-size:14px;line-height:1.45}
.pause .keys{display:grid;grid-template-columns:1fr 1fr;gap:3px 18px;font-size:13px;color:#bbb}
.pause .keys b{color:#fff;font-weight:600;display:inline-block;min-width:92px;font-family:ui-monospace,Consolas,monospace;font-size:12px}
.pause .pvp{color:#ff8a7a}
.stats{position:absolute;right:30px;top:190px;text-align:right;font-family:Impact,"Arial Narrow Bold",sans-serif;font-size:16px;color:#ddd;text-shadow:0 1px 3px #000;letter-spacing:1px;opacity:.85}
`;

const el = (tag: string, cls = '', html = '') => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html) e.innerHTML = html;
  return e;
};

// weapon silhouettes for the top-right display (viewBox 64x24, muzzle to the right), one per WEAPONS slot
const svg = (d: string) => `<svg viewBox="0 0 64 24" aria-hidden="true">${d}</svg>`;
const WEAPON_ICONS = [
  svg('<path d="M23 7a3 3 0 0 1 3-3h13a5 5 0 0 1 5 5v7a7 7 0 0 1-7 7H28a5 5 0 0 1-5-5z"/><path d="M19 11a3 3 0 0 1 4-3v8a3 3 0 0 1-4-2z"/>'),
  svg('<path d="M20 6h30v6H31l-1 3h-4l-2 8h-8l3-11h-1z"/>'),
  svg('<path d="M12 6h40v6H41v3h-6v-3h-5l-2 11h-7l2-11h-9z"/>'),
  svg('<path d="M3 11l12-4h45v4H38v3h-9l-1 2h-7l-1-2-4 2H3z"/>'),
  svg('<path d="M3 8h51v6H3zM54 7l7 4-7 4zM22 14h5v7h-5zM33 14h5v5h-5z"/>'),
  svg('<path d="M3 11h4v3H3zM7 11.5l40-4.5a5 5 0 0 1 0 10L7 13.5z"/>'),
  svg('<path d="M2 9l11-3h12V5h29v3h8v2h-8v2H39l-2 2h-3l2 8h-6l-2-8h-3l-2 4h-6l1-4-6-1-10 2z"/>'),
  svg('<path d="M2 10l11-3h13V6h26v2h10v2H26v2H23l-3 5h-6l1-5-13 1zM19 1h16v3H19zM24 4h4v2h-4z"/>'),
  svg('<circle cx="32" cy="15" r="8"/><path d="M28 4h8v4h-8zM36 4l7-2v3l-7 2z"/>'),
  svg('<path d="M28 10h8v12a2 2 0 0 1-2 2h-4a2 2 0 0 1-2-2zM30 4h4v6h-4z"/><path d="M31 4c-2-2 0-4 2-4 0 2 3 2 1 4z" fill="#ff8a30"/>'),
];

export const MAP_SCALE = 0.5; // px per metre on the base map
export class HUD {
  root: HTMLElement;
  private hud = el('div', 'hud hidden');
  private clock = el('div', 'clock');
  private money = el('div', 'money');
  private wName = el('span', 'name');
  private wAmmo = el('span', 'ammo');
  private wRel = el('span', 'reload');
  private wIcon = el('span', 'ico');
  private scope = el('div', 'scope', '<i class="h"></i><i class="v"></i><i class="h2"></i><i class="h3"></i><i class="v2"></i><b></b>');
  private scopeOn = false;
  private stars = el('div', 'stars');
  private starEls: HTMLElement[] = [];
  private mapC = document.createElement('canvas');
  private mapX: CanvasRenderingContext2D;
  private base = document.createElement('canvas');
  /** streets only, no icons (the big map draws its own, sharp at any zoom) */
  private city = document.createElement('canvas');
  private hpBar = el('div', 'bar hp', '<i></i>');
  private arBar = el('div', 'bar ar', '<i></i>');
  private place = el('div', 'place');
  private stEl = el('div', 'st');
  private diEl = el('div', 'di');
  private speed = el('div', 'speed', '<b>0</b><span>km/h</span>');
  private cross = el('div', 'cross', '<i class="d"></i><i class="l"></i><i class="r"></i><i class="u"></i><i class="b"></i><div class="hm"></div>');
  private notes = el('div', 'notes');
  private bigEl = el('div', 'big');
  private streakEl = el('div', 'streak');
  private vig = el('div', 'vig');
  private arrest = el('div', 'arrest', '<i></i>');
  private statsEl = el('div', 'stats');
  title = el('div', 'title');
  private goBtn: HTMLElement;
  private pauseEl = el('div', 'pause');
  private pauseT = 0;
  private feedEl = el('div', 'feed');
  private chatEl = el('div', 'chat');
  private chatIn = document.createElement('input');
  private boardEl = el('div', 'board');
  private boardHtml = '';
  chatOpen = false;
  private lastStreet = '';
  private placeT = 0;
  private bigT = 0;
  private streak = 0;
  private streakT = 0;
  private flashT = 0;
  private last = { money: -1, w: -1, ammo: '', stars: -1, hidden: false, hp: -1, ar: -1, clock: '', speed: -1, stats: '' };
  private shownMoney = 0;

  constructor(private g: Game) {
    const style = document.createElement('style');
    style.textContent = CSS;
    document.head.appendChild(style);
    this.root = document.getElementById('ui')!;
    // top right
    const tr = el('div', 'tr');
    const wpn = el('div', 'wpn');
    wpn.append(this.wRel, this.wIcon, this.wName, this.wAmmo);
    for (let i = 0; i < 5; i++) {
      const s = el('span', '', '★');
      this.starEls.push(s);
      this.stars.appendChild(s);
    }
    tr.append(this.clock, this.money, wpn, this.stars);
    // minimap
    const map = el('div', 'map');
    this.mapC.width = this.mapC.height = 206 * Math.min(2, devicePixelRatio || 1);
    this.mapX = this.mapC.getContext('2d')!;
    const bars = el('div', 'bars');
    bars.append(this.hpBar, this.arBar);
    map.append(this.mapC, bars);
    this.place.append(this.stEl, this.diEl);
    this.chatIn.maxLength = 140;
    this.chatIn.placeholder = 'Message… (Entrée pour envoyer)';
    this.chatEl.append(this.chatIn);
    this.hud.append(this.scope, tr, map, this.place, this.speed, this.cross, this.notes, this.arrest, this.statsEl, this.feedEl, this.chatEl, this.boardEl);
    this.root.append(this.vig, this.hud, this.bigEl, this.streakEl, this.pauseEl, this.title);
    // title screen
    this.title.innerHTML = `
      <h1>PAN<em>A</em>ME</h1>
      <div class="tag">Paris · sans foi ni loi</div>
      <div class="go wait">CHARGEMENT…</div>
      <div class="menu">
        <div class="fields">
          <label>Pseudo<input class="nm" maxlength="16" placeholder="Ton blaze" autocomplete="off" spellcheck="false"></label>
          <label>Salon<input class="rm" maxlength="32" placeholder="paname" autocomplete="off" spellcheck="false"></label>
        </div>
        <div class="btns"><button class="go solo">SOLO</button><button class="go multi">MULTIJOUEUR</button></div>
        <div class="hint">Multijoueur : vos potes ouvrent le même lien et choisissent le même salon (16 joueurs max).</div>
      </div>
      <div class="keys">
        <span><b>ZQSD/WASD</b>se déplacer</span><span><b>Souris</b>caméra</span><span><b>Clic G</b>tirer</span><span><b>Clic D</b>viser</span>
        <span><b>Maj</b>sprint</span><span><b>Espace</b>sauter / frein à main</span><span><b>F</b>voiture (voler)</span><span><b>R</b>recharger</span>
        <span><b>1-0 / Molette</b>armes</span><span><b>H</b>klaxon</span><span><b>G</b>sirène (police)</span><span><b>Échap</b>pause</span>
        <span><b>Tab</b>scores (multi)</span><span><b>T</b>chat</span><span><b>M</b>carte</span>
      </div>
      <div class="warn">Jeu fictif, violence réaliste. Déconseillé aux moins de 18 ans.</div>`;
    this.goBtn = this.title.querySelector('.go')!;
    this.buildBase();
    this.buildPause();
  }

  // ------------------------------------------------------------------ pause menu
  private buildPause() {
    const g = this.g;
    this.pauseEl.innerHTML = `
      <div class="pm">
        <h2>PA<em>U</em>SE</h2>
        <div class="sub"></div>
        <button class="pb go-on">REPRENDRE</button>
        <button class="pb q quit">QUITTER LA PARTIE</button>
        <div class="sec">
          <h3>Réglages</h3>
          <label class="row"><span>Sensibilité souris</span><input class="sens" type="range" min="0.3" max="2.5" step="0.05"><output class="sensv"></output></label>
          <label class="row"><span>Volume</span><input class="vol" type="range" min="0" max="1" step="0.05"><output class="volv"></output></label>
        </div>
        <div class="sec mp">
          <h3>Multijoueur</h3>
          <div class="plist"></div>
          <div class="invr"><input class="invu" readonly><button class="copy">Copier le lien</button></div>
          <div class="solo">Partie solo. Pour jouer avec vos potes : <b>Quitter la partie</b>, puis <b>Multijoueur</b> avec le même salon.</div>
        </div>
        <div class="sec">
          <h3>Commandes</h3>
          <div class="keys">
            <span><b>ZQSD / WASD</b>se déplacer</span><span><b>Clic G / D</b>tirer / viser</span>
            <span><b>Maj</b>sprint</span><span><b>Espace</b>sauter, frein à main</span>
            <span><b>F</b>voiture</span><span><b>R</b>recharger</span>
            <span><b>1-0 / Molette</b>armes</span><span><b>H / G</b>klaxon / sirène</span>
            <span><b>Tab</b>scores</span><span><b>T</b>chat</span>
            <span><b>M</b>carte</span><span><b>Échap</b>pause</span>
          </div>
        </div>
      </div>`;
    const q = <T extends HTMLElement>(s: string) => this.pauseEl.querySelector<T>(s)!;
    // settings, kept between visits
    const BASE_SENS = 0.0024;
    const sens = q<HTMLInputElement>('.sens'),
      sensV = q<HTMLOutputElement>('.sensv');
    const vol = q<HTMLInputElement>('.vol'),
      volV = q<HTMLOutputElement>('.volv');
    const num = (k: string, d: number, lo: number, hi: number) => {
      const v = parseFloat(localStorage.getItem(k) ?? '');
      return Number.isFinite(v) ? clamp(v, lo, hi) : d;
    };
    const applySens = (k: number, save: boolean) => {
      g.player.sens = BASE_SENS * k;
      sensV.textContent = `${k.toFixed(2)}×`;
      if (save) localStorage.setItem('paname.sens', String(k));
    };
    const applyVol = (v: number, save: boolean) => {
      g.audio.setMasterVolume(v);
      volV.textContent = `${Math.round(v * 100)} %`;
      if (save) localStorage.setItem('paname.vol', String(v));
    };
    const s0 = num('paname.sens', 1, 0.3, 2.5),
      v0 = num('paname.vol', 1, 0, 1);
    sens.value = String(s0);
    vol.value = String(v0);
    applySens(s0, false);
    applyVol(v0, false);
    sens.addEventListener('input', () => applySens(parseFloat(sens.value), true));
    vol.addEventListener('input', () => applyVol(parseFloat(vol.value), true));
    // invite link
    const copy = q<HTMLButtonElement>('.copy');
    copy.addEventListener('click', () => {
      const u = q<HTMLInputElement>('.invu');
      const done = () => {
        copy.textContent = 'Copié !';
        setTimeout(() => (copy.textContent = 'Copier le lien'), 1500);
      };
      if (navigator.clipboard) navigator.clipboard.writeText(u.value).then(done, () => u.select());
      else u.select();
    });
    q('.quit').addEventListener('click', () => location.reload());
    // clicks on the dark backdrop resume too (not a slider drag released outside the panel)
    let downOnBack = false;
    this.pauseEl.addEventListener('mousedown', (e) => (downOnBack = e.target === this.pauseEl));
    this.pauseEl.addEventListener('click', (e) => {
      if (e.target === this.pauseEl && downOnBack) this.resume?.();
    });
    q('.go-on').addEventListener('click', () => this.resume?.());
  }
  private resume: (() => void) | null = null;

  private refreshPause() {
    const net = this.g.net;
    const on = net.connected;
    const q = <T extends HTMLElement>(s: string) => this.pauseEl.querySelector<T>(s)!;
    q('.plist').style.display = q('.invr').style.display = on ? '' : 'none';
    q('.solo').style.display = on ? 'none' : '';
    if (on) {
      const html = `<div class="board inl">${net.boardHtml()}</div>`;
      const pl = q('.plist');
      if (pl.dataset.h !== html) {
        pl.innerHTML = html;
        pl.dataset.h = html;
      }
      const u = q<HTMLInputElement>('.invu');
      if (u.value !== net.inviteUrl) u.value = net.inviteUrl;
    }
    const sub = q('.sub');
    if (!sub.classList.contains('warn')) sub.innerHTML = on ? '<span class="pvp">Le monde continue : les autres joueurs peuvent toujours vous tirer dessus.</span>' : 'Le jeu est en pause.';
  }

  ready() {
    this.title.classList.add('ok');
    void this.goBtn;
  }
  /** Title menu: solo or multiplayer with a pseudo and a room. */
  onStart(fn: (mode: 'solo' | 'multi', name: string, room: string) => void) {
    const nm = this.title.querySelector<HTMLInputElement>('.nm')!;
    const rm = this.title.querySelector<HTMLInputElement>('.rm')!;
    const q = new URLSearchParams(location.search);
    nm.value = localStorage.getItem('paname.name') ?? '';
    rm.value = q.get('room') ?? localStorage.getItem('paname.room') ?? 'paname';
    const go = (mode: 'solo' | 'multi') => {
      if (!this.title.classList.contains('ok') || this.title.classList.contains('gone')) return;
      const name = nm.value.trim().slice(0, 16);
      const room = rm.value.trim() || 'paname';
      localStorage.setItem('paname.name', name);
      if (mode === 'multi') localStorage.setItem('paname.room', room);
      fn(mode, name, room);
    };
    this.title.querySelector('.solo')!.addEventListener('click', () => go('solo'));
    this.title.querySelector('.multi')!.addEventListener('click', () => go('multi'));
    for (const i of [nm, rm])
      i.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') go('multi');
      });
  }
  start() {
    this.title.classList.add('gone');
    this.hud.classList.remove('hidden');
  }
  setPaused(on: boolean) {
    this.pauseEl.classList.toggle('on', on);
    clearInterval(this.pauseT);
    const sub = this.pauseEl.querySelector('.sub')!;
    sub.classList.remove('warn');
    if (!on) return;
    this.refreshPause();
    this.pauseT = window.setInterval(() => this.refreshPause(), 1000);
  }
  /** "Resume" in the pause menu. The browser refuses the mouse for about a second after Échap: say so. */
  onPauseClick(fn: () => void) {
    this.resume = () => {
      fn();
      setTimeout(() => {
        if (!this.pauseEl.classList.contains('on')) return;
        const sub = this.pauseEl.querySelector('.sub')!;
        sub.classList.add('warn');
        sub.textContent = 'Le navigateur bloque la souris juste après Échap : recliquez sur Reprendre.';
      }, 400);
    };
  }

  // ------------------------------------------------------------------ multiplayer
  /** Kill feed line (trusted HTML: names are escaped by the caller). */
  feed(html: string) {
    const d = el('div', '', html);
    this.feedEl.appendChild(d);
    while (this.feedEl.children.length > 5) this.feedEl.firstChild!.remove();
    setTimeout(() => (d.style.opacity = '0'), 6000);
    setTimeout(() => d.remove(), 6700);
  }
  chatLine(html: string) {
    const d = el('div', 'ln', html);
    this.chatEl.insertBefore(d, this.chatIn);
    while (this.chatEl.children.length > 9) this.chatEl.firstChild!.remove();
    setTimeout(() => (d.style.opacity = '0'), 12000);
  }
  openChat(send: (text: string) => void) {
    if (this.chatOpen) return;
    this.chatOpen = true;
    this.chatEl.classList.add('open');
    const inp = this.chatIn;
    inp.value = '';
    const close = () => {
      this.chatOpen = false;
      this.chatEl.classList.remove('open');
      inp.onkeydown = inp.onblur = null;
      inp.blur();
    };
    inp.onkeydown = (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') {
        send(inp.value);
        close();
      } else if (e.key === 'Escape') close();
    };
    inp.onblur = close;
    setTimeout(() => inp.focus(), 0);
  }
  showBoard(on: boolean, html = '') {
    this.boardEl.classList.toggle('on', on);
    if (on && html !== this.boardHtml) this.boardEl.innerHTML = this.boardHtml = html;
  }

  // ------------------------------------------------------------------ messages
  /** Note with trusted HTML (multiplayer: every name is escaped). */
  noteHtml(html: string, ms = 4500) {
    this.note('', ms);
    (this.notes.lastChild as HTMLElement).innerHTML = html;
  }
  note(text: string, ms = 4500) {
    const n = el('div', 'note');
    n.textContent = text;
    this.notes.appendChild(n);
    while (this.notes.children.length > 4) this.notes.firstChild!.remove();
    setTimeout(() => (n.style.opacity = '0'), ms);
    setTimeout(() => n.remove(), ms + 600);
  }
  big(text: string, color = '#fff', secs = 4.5) {
    this.bigEl.textContent = text;
    this.bigEl.style.color = color;
    this.bigEl.classList.remove('on');
    void this.bigEl.offsetWidth;
    this.bigEl.classList.add('on');
    this.bigT = secs;
  }
  kill(role: string) {
    this.streak++;
    this.streakT = 3.2;
    const k = this.streak;
    let t = '';
    if (role === 'cop' && k === 1) t = 'FLIC ABATTU';
    if (k === 2) t = 'DOUBLÉ';
    else if (k === 3) t = 'TRIPLÉ';
    else if (k === 4) t = 'CARNAGE';
    else if (k === 5) t = 'MASSACRE';
    else if (k >= 6) t = `BOUCHERIE ×${k}`;
    if (t) {
      this.streakEl.textContent = t;
      this.streakEl.classList.remove('on');
      void this.streakEl.offsetWidth;
      this.streakEl.classList.add('on');
    }
  }
  starsFlash() {
    this.flashT = 1;
    this.stars.classList.remove('flash');
    void this.stars.offsetWidth;
    this.stars.classList.add('flash');
  }

  // ------------------------------------------------------------------ minimap base
  private buildBase() {
    const W = WORLD.x1 - WORLD.x0,
      H = WORLD.z1 - WORLD.z0;
    const c = this.city;
    c.width = Math.ceil(W * MAP_SCALE);
    c.height = Math.ceil(H * MAP_SCALE);
    let x = c.getContext('2d')!;
    x.scale(MAP_SCALE, MAP_SCALE);
    x.translate(-WORLD.x0, -WORLD.z0);
    x.fillStyle = '#2b2f33';
    x.fillRect(WORLD.x0, WORLD.z0, W, H);
    // blocks
    for (const cl of CELLS) {
      x.fillStyle = cl.kind === 'garden' ? '#3b5a35' : cl.kind === 'square' ? '#4a4c4f' : cl.kind === 'chaillot' ? '#46593f' : '#3a3e43';
      x.fillRect(cl.x0, cl.z0, cl.x1 - cl.x0, cl.z1 - cl.z0);
    }
    for (const r of [CHAMP, TUILERIES, TROCA]) {
      x.fillStyle = '#3d6236';
      x.fillRect(r.x0, r.z0, r.x1 - r.x0, r.z1 - r.z0);
    }
    for (const r of [CONCORDE, LOUVRE]) {
      x.fillStyle = '#55575b';
      x.fillRect(r.x0, r.z0, r.x1 - r.x0, r.z1 - r.z0);
    }
    // river
    x.fillStyle = '#4b5258';
    x.fillRect(WORLD.x0, RIVER.quayN, W, RIVER.quayS - RIVER.quayN);
    x.fillStyle = '#2f5f86';
    x.fillRect(WORLD.x0, RIVER.z0, W, RIVER.z1 - RIVER.z0);
    // roads
    x.fillStyle = '#8b9096';
    for (const r of ROADS) {
      for (const s of r.segs) {
        if (r.axis === 'x') x.fillRect(r.c - s.w / 2, s.a, s.w, s.b - s.a);
        else x.fillRect(s.a, r.c - s.w / 2, s.b - s.a, s.w);
      }
    }
    x.beginPath();
    x.arc(ETOILE.x, ETOILE.z, ETOILE.bIn, 0, Math.PI * 2);
    x.fill();
    x.fillStyle = '#3a3e43';
    x.beginPath();
    x.arc(ETOILE.x, ETOILE.z, ETOILE.island + 4, 0, Math.PI * 2);
    x.fill();
    // minimap base = city + icons
    this.base.width = c.width;
    this.base.height = c.height;
    x = this.base.getContext('2d')!;
    x.drawImage(c, 0, 0);
    x.scale(MAP_SCALE, MAP_SCALE);
    x.translate(-WORLD.x0, -WORLD.z0);
    // special places
    const icon = (px: number, pz: number, bg: string, t: string) => {
      x.fillStyle = bg;
      x.beginPath();
      x.arc(px, pz, 13, 0, Math.PI * 2);
      x.fill();
      x.fillStyle = '#fff';
      x.font = 'bold 18px Arial';
      x.textAlign = 'center';
      x.textBaseline = 'middle';
      x.fillText(t, px, pz + 1);
    };
    icon(SPAWNS.hospital.x, SPAWNS.hospital.z, '#d33', 'H');
    icon(SPAWNS.police.x, SPAWNS.police.z, '#2a5bd7', 'P');
    for (const p of getPlaces()) {
      const c = placeCenter(p);
      icon(c.x, c.z, p.color, p.icon);
    }
  }

  /** The city drawn at MAP_SCALE px per metre (origin WORLD.x0, WORLD.z0), without icons. */
  get cityMap() {
    return this.city;
  }

  private drawMap() {
    const g = this.g;
    const pl = g.player;
    const x = this.mapX;
    const S = this.mapC.width;
    const R = S / 2;
    const speed = pl.inCar ? Math.abs(pl.inCar.speed) : 0;
    const range = 120 + clamp(speed / 30, 0, 1) * 110; // metres to the edge
    const k = R / range; // px per metre
    x.save();
    x.clearRect(0, 0, S, S);
    x.beginPath();
    x.arc(R, R, R, 0, Math.PI * 2);
    x.clip();
    x.fillStyle = '#1d2024';
    x.fillRect(0, 0, S, S);
    x.translate(R, R);
    x.rotate(pl.camYaw - Math.PI);
    x.scale(k, k);
    x.translate(-pl.x, -pl.z);
    x.imageSmoothingEnabled = true;
    x.drawImage(this.base, WORLD.x0, WORLD.z0, this.base.width / MAP_SCALE, this.base.height / MAP_SCALE);
    // blips
    const dot = (bx: number, bz: number, r: number, col: string, ring = false) => {
      x.fillStyle = col;
      x.beginPath();
      x.arc(bx, bz, r / k, 0, Math.PI * 2);
      x.fill();
      if (ring) {
        x.strokeStyle = '#000';
        x.lineWidth = 1.5 / k;
        x.stroke();
      }
    };
    const t = g.time;
    const blink = Math.floor(t * 4) % 2 === 0;
    for (const p of g.pickups.list) {
      if (!p.active) continue;
      dot(p.x, p.z, 4.5, p.color, true);
    }
    const wanted = g.police.stars > 0;
    for (const v of g.vehicles.list) {
      if (v === pl.inCar) continue;
      if (v.driver === 'cop' || (v.kind === 'police' && v.siren)) dot(v.x, v.z, 5.5, blink ? '#ff3434' : '#3a72ff', true);
    }
    if (wanted)
      for (const p of g.peds.list) {
        if (p.role === 'cop' && !p.h.dead) dot(p.x, p.z, 3.5, '#5a8cff', true);
      }
    for (const p of g.peds.list) {
      if (p.role === 'gang' && p.hostile && !p.h.dead) dot(p.x, p.z, 3.5, '#ff4040', true);
    }
    const heli = g.police.heli;
    if (heli) dot(heli.x, heli.z, 8, blink ? '#ff3434' : '#3a72ff', true);
    // other players, pinned to the rim when far away
    for (const r of g.net.remotes.values()) {
      if (!r.snaps.length) continue;
      const v = r.inCar ? r.car : null;
      const rx = v ? v.x : r.h.dead ? r.h.px : r.h.x,
        rz = v ? v.z : r.h.dead ? r.h.pz : r.h.z;
      const dx = rx - pl.x,
        dz = rz - pl.z;
      const d = Math.hypot(dx, dz);
      const m = Math.min(1, (range * 0.9) / (d || 1));
      dot(pl.x + dx * m, pl.z + dz * m, r.h.dead ? 4.5 : 6.5, r.h.dead ? '#777' : r.color, true);
    }
    x.restore();
    this.drawWaypoint(x, R, k, range);
    // player arrow (always centre)
    x.save();
    x.translate(R, R);
    const yaw = pl.inCar ? pl.inCar.h : pl.h.yaw;
    x.rotate(pl.camYaw - yaw);
    const a = S * 0.045;
    x.fillStyle = '#fff';
    x.strokeStyle = '#000';
    x.lineWidth = 2;
    x.beginPath();
    x.moveTo(0, -a * 1.3);
    x.lineTo(a, a);
    x.lineTo(0, a * 0.45);
    x.lineTo(-a, a);
    x.closePath();
    x.fill();
    x.stroke();
    x.restore();
    // north marker
    const nAng = pl.camYaw - Math.PI; // rotation applied to world
    // world north = -z → canvas (0,-1); rotated by nAng
    const nx = Math.sin(-nAng) * 0,
      ny = -1;
    const cs = Math.cos(nAng),
      sn = Math.sin(nAng);
    const px = R + (nx * cs - ny * sn) * (R - 14),
      py = R + (nx * sn + ny * cs) * (R - 14);
    x.fillStyle = 'rgba(0,0,0,.7)';
    x.beginPath();
    x.arc(px, py, 11, 0, Math.PI * 2);
    x.fill();
    x.fillStyle = '#fff';
    x.font = 'bold 14px Arial';
    x.textAlign = 'center';
    x.textBaseline = 'middle';
    x.fillText('N', px, py + 1);
    // edge vignette
    const gr = x.createRadialGradient(R, R, R * 0.7, R, R, R);
    gr.addColorStop(0, 'rgba(0,0,0,0)');
    gr.addColorStop(1, 'rgba(0,0,0,.45)');
    x.fillStyle = gr;
    x.beginPath();
    x.arc(R, R, R, 0, Math.PI * 2);
    x.fill();
  }

  /** Big-map waypoint on the minimap: pinned to the rim when out of range, with its distance. Cleared on arrival. */
  private drawWaypoint(x: CanvasRenderingContext2D, R: number, k: number, range: number) {
    const g = this.g;
    const wp = g.bigmap.waypoint;
    if (!wp) return;
    const pl = g.player;
    const dx = wp.x - pl.x,
      dz = wp.z - pl.z;
    const d = Math.hypot(dx, dz);
    if (d < 15 && !pl.dead) {
      g.bigmap.waypoint = null;
      this.note('Destination atteinte');
      return;
    }
    const m = Math.min(1, (range * 0.86) / (d || 1));
    // world → minimap pixels (same rotation as the map)
    const a = pl.camYaw - Math.PI;
    const cs = Math.cos(a),
      sn = Math.sin(a);
    const wx = dx * m * k,
      wz = dz * m * k;
    const px = R + wx * cs - wz * sn,
      py = R + wx * sn + wz * cs;
    const u = R / 103; // 1 at devicePixelRatio 1
    x.save();
    x.fillStyle = '#c45cff';
    x.strokeStyle = '#fff';
    x.lineWidth = 2 * u;
    x.beginPath();
    x.arc(px, py, 7 * u, 0, Math.PI * 2);
    x.fill();
    x.stroke();
    x.fillStyle = '#fff';
    x.beginPath();
    x.arc(px, py, 2.2 * u, 0, Math.PI * 2);
    x.fill();
    // distance label, on the centre side of the marker so it stays inside the disc
    const ox = R - px,
      oy = R - py;
    const ol = Math.hypot(ox, oy) || 1;
    const lx = m < 1 ? px + (ox / ol) * 20 * u : px,
      ly = m < 1 ? py + (oy / ol) * 20 * u : py + 17 * u;
    const txt = `${fmtMoney(d)} m`;
    x.font = `bold ${Math.round(11 * u)}px Arial`;
    x.textAlign = 'center';
    x.textBaseline = 'middle';
    x.lineWidth = 3 * u;
    x.strokeStyle = 'rgba(0,0,0,.85)';
    x.strokeText(txt, lx, ly);
    x.fillStyle = '#f1d9ff';
    x.fillText(txt, lx, ly);
    x.restore();
  }

  // ------------------------------------------------------------------ per frame
  update(dt: number) {
    const g = this.g;
    const pl = g.player;
    const L = this.last;
    // clock
    const hr = g.env.hour;
    const hh = Math.floor(hr) % 24,
      mm = Math.floor((hr % 1) * 60);
    const clk = `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
    if (clk !== L.clock) this.clock.textContent = L.clock = clk;
    // money counts up/down smoothly
    const diff = pl.money - this.shownMoney;
    this.shownMoney += Math.abs(diff) < 2 ? diff : diff * Math.min(1, dt * 6);
    const m = Math.round(this.shownMoney);
    if (m !== L.money) {
      this.money.textContent = '€' + fmtMoney(m);
      L.money = m;
    }
    // weapon
    const k = pl.weapon;
    if (k !== L.w) {
      this.wName.textContent = WEAPONS[k].name;
      this.wIcon.innerHTML = WEAPON_ICONS[k] ?? '';
      L.w = k;
    }
    // melee: nothing to count; throwables: how many are left in total
    const ammo = isMelee(k) ? '' : isThrowable(k) ? `×${pl.clip[k] + pl.ammo[k]}` : `${pl.clip[k]}<small> / ${pl.ammo[k]}</small>`;
    if (ammo !== L.ammo) this.wAmmo.innerHTML = L.ammo = ammo;
    this.wRel.textContent = pl.reloadT > 0 ? 'RECHARGE' : '';
    // stars
    const s = g.police.stars;
    if (s !== L.stars) {
      this.starEls.forEach((e, i) => e.classList.toggle('on', i < s));
      L.stars = s;
    }
    const hid = g.police.hidden && s > 0;
    if (hid !== L.hidden) {
      this.stars.classList.toggle('hidden', hid);
      L.hidden = hid;
    }
    // bars
    const hp = Math.max(0, Math.round(pl.hp));
    if (hp !== L.hp) {
      (this.hpBar.firstChild as HTMLElement).style.transform = `scaleX(${hp / 100})`;
      this.hpBar.classList.toggle('low', hp < 25);
      L.hp = hp;
    }
    const ar = Math.round(pl.armor);
    if (ar !== L.ar) {
      (this.arBar.firstChild as HTMLElement).style.transform = `scaleX(${ar / 100})`;
      this.arBar.style.display = ar > 0 ? '' : 'none';
      L.ar = ar;
    }
    // street names
    const st = streetAt(pl.x, pl.z);
    if (st !== this.lastStreet) {
      this.lastStreet = st;
      this.stEl.textContent = st;
      this.diEl.textContent = districtAt(pl.x, pl.z);
      this.placeT = 5;
    }
    this.placeT -= dt;
    this.place.style.opacity = this.placeT > 0 ? '1' : '0';
    // speed
    const v = pl.inCar;
    const kmh = v ? Math.round(Math.abs(v.speed) * 3.6) : -1;
    if (kmh !== L.speed) {
      this.speed.style.opacity = v ? '1' : '0';
      if (v) (this.speed.firstChild as HTMLElement).textContent = String(kmh);
      L.speed = kmh;
    }
    // crosshair
    // sniper scope: overlay once the zoom has mostly settled, its own reticle replaces the crosshair
    const sc = pl.scoped && pl.fov < 24;
    if (sc !== this.scopeOn) {
      this.scope.style.opacity = sc ? '1' : '0';
      this.scopeOn = sc;
    }
    const showX = !sc && !pl.dead && !pl.busted && !isMelee(pl.weapon) && (pl.aiming || pl.inCar !== null || pl.aimT > 0);
    this.cross.style.opacity = showX ? '1' : sc || pl.dead || pl.busted ? '0' : '0.35';
    const spread = pl.aiming ? 5 : pl.inCar ? 14 : 10 + clamp(pl.speed, 0, 7) * 1.5;
    const cs = this.cross.children as HTMLCollectionOf<HTMLElement>;
    cs[1].style.left = `${-spread - 9}px`;
    cs[2].style.left = `${spread}px`;
    cs[3].style.top = `${-spread - 9}px`;
    cs[4].style.top = `${spread}px`;
    (cs[5] as HTMLElement).style.opacity = String(pl.hitMark);
    // damage vignette
    this.vig.style.opacity = String(Math.max(pl.hurtT * 0.8, pl.hp < 30 && !pl.dead ? 0.35 + Math.sin(g.time * 6) * 0.15 : 0));
    // big message
    if (this.bigT > 0) {
      this.bigT -= dt;
      if (this.bigT <= 0) this.bigEl.classList.remove('on');
    }
    this.streakT -= dt;
    if (this.streakT <= 0 && this.streak > 0) {
      this.streak = 0;
      this.streakEl.classList.remove('on');
    }
    // arrest bar
    const a = g.police.arrest01;
    this.arrest.style.opacity = a > 0.02 ? '1' : '0';
    (this.arrest.firstChild as HTMLElement).style.transform = `scaleX(${a})`;
    // stats
    const stx = `${g.stats.kills} victimes · ${g.stats.cops} flics · ${g.stats.cars} épaves`;
    if (stx !== L.stats) this.statsEl.textContent = L.stats = stx;
    // desaturate on death / arrest
    const cv = g.renderer.domElement;
    const f = pl.dead ? `grayscale(${clamp(pl.deadT * 0.8, 0, 1)}) contrast(1.15)` : pl.busted ? 'saturate(.4)' : '';
    if (cv.style.filter !== f) cv.style.filter = f;
    this.drawMap();
  }
}
