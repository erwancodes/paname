// DOM for the Date feature: prompt, dialogue / partner menu, small heart meter, fade, floating hearts.
// Every setter compares with the last value: the DOM is only touched when something changes.
import * as THREE from 'three';

const CSS = `
.dt-prompt{position:absolute;left:50%;bottom:196px;transform:translateX(-50%);background:rgba(0,0,0,.72);color:#fff;font-size:17px;padding:10px 16px;border-left:4px solid #ff8fb3;white-space:nowrap;display:none}
.dt-prompt b{display:inline-block;min-width:24px;padding:1px 7px;margin-right:9px;background:#ff8fb3;color:#111;text-align:center;font:600 14px ui-monospace,Consolas,monospace}
.dt-menu{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:460px;max-width:92vw;background:rgba(12,10,14,.9);border-top:4px solid #ff8fb3;padding:16px 20px 14px;color:#eee;box-shadow:0 10px 40px rgba(0,0,0,.6);display:none}
.dt-menu h3{margin:0 0 4px;font:normal 30px/1 Impact,"Arial Narrow Bold",sans-serif;letter-spacing:2px;color:#ff8fb3}
.dt-menu .st{font-size:13px;color:#aaa;margin-bottom:8px}
.dt-menu .st i{font-style:normal;color:#ff8fb3}
.dt-menu .re{color:#ffb3cc;font-size:14px;margin:4px 0}
.dt-menu .q{font-style:italic;color:#f3e6ea;margin:6px 0 10px;font-size:16px;line-height:1.35}
.dt-menu .r{display:flex;align-items:center;gap:12px;padding:7px 0;border-bottom:1px solid #222;font-size:16px}
.dt-menu .r b{width:26px;flex:none;text-align:center;background:#ff8fb3;color:#111;font:600 14px/22px ui-monospace,Consolas,monospace}
.dt-menu .r span{flex:1}
.dt-menu .r small{color:#999;font-size:12px;margin-left:8px}
.dt-menu .r em{font-style:normal;color:#7fd36b;font-variant-numeric:tabular-nums}
.dt-menu .r.no{opacity:.5}
.dt-menu .r.no em{color:#ff6a5a}
.dt-menu .f{margin-top:10px;font-size:13px;color:#aaa;display:flex;justify-content:space-between}
.dt-meter{position:absolute;right:34px;bottom:124px;width:210px;text-align:right;font-family:Impact,"Arial Narrow Bold",sans-serif;letter-spacing:1px;color:#fff;text-shadow:0 2px 3px #000;opacity:0;transition:opacity .4s;pointer-events:none}
.dt-meter.on{opacity:.92}
.dt-meter .n{font-size:20px;line-height:1.1}
.dt-meter .n i{font-style:normal;color:#ff6f9d;margin-right:6px}
.dt-meter .s{font-size:13px;color:#ffc2d6;letter-spacing:1.5px;text-transform:uppercase}
.dt-meter .b{height:7px;margin-top:5px;background:rgba(0,0,0,.6);border:1px solid rgba(0,0,0,.85);position:relative;overflow:hidden}
.dt-meter .b i{position:absolute;inset:0;background:linear-gradient(#ff9fc0,#e0487a);transform-origin:left;transition:transform .4s}
.dt-meter .k{font-family:system-ui,sans-serif;font-size:12px;color:#ddd;margin-top:4px;letter-spacing:0;min-height:14px}
.dt-fade{position:absolute;inset:0;background:#000;opacity:0;pointer-events:none;transition:opacity .6s}
.dt-heart{position:absolute;left:0;top:0;margin:-12px 0 0 -9px;color:#ff5c8f;font-size:22px;line-height:1;text-shadow:0 1px 3px rgba(0,0,0,.6);pointer-events:none;display:none;will-change:transform,opacity}
`;

const div = (cls: string, html = '') => {
  const e = document.createElement('div');
  e.className = cls;
  if (html) e.innerHTML = html;
  return e;
};

const HEARTS = 12;
const V = new THREE.Vector3();

interface Heart {
  el: HTMLElement;
  x: number;
  y: number;
  z: number;
  t: number;
  life: number;
  dx: number;
  on: boolean;
}

export class DateUI {
  private promptEl = div('dt-prompt');
  private menuEl = div('dt-menu');
  private meterEl = div('dt-meter', '<div class="n"><i>♥</i><span></span></div><div class="s"></div><div class="b"><i></i></div><div class="k"></div>');
  private fadeEl = div('dt-fade');
  private nameEl: HTMLElement;
  private stageEl: HTMLElement;
  private barEl: HTMLElement;
  private extraEl: HTMLElement;
  private hearts: Heart[] = [];
  private live = 0;
  private last = { prompt: '', menu: '', on: false, name: '', stage: '', k: -1, extra: '' };

  constructor() {
    const style = document.createElement('style');
    style.textContent = CSS;
    document.head.appendChild(style);
    const root = document.getElementById('ui') ?? document.body;
    this.nameEl = this.meterEl.querySelector('.n span') as HTMLElement;
    this.stageEl = this.meterEl.querySelector('.s') as HTMLElement;
    this.barEl = this.meterEl.querySelector('.b i') as HTMLElement;
    this.extraEl = this.meterEl.querySelector('.k') as HTMLElement;
    for (let i = 0; i < HEARTS; i++) {
      const el = div('dt-heart');
      el.textContent = '♥';
      this.hearts.push({ el, x: 0, y: 0, z: 0, t: 0, life: 1, dx: 0, on: false });
      root.prepend(el);
    }
    root.prepend(this.fadeEl, this.meterEl, this.promptEl, this.menuEl);
    // the solo world freezes behind the pause screen: hide our boxes right away
    document.addEventListener('pointerlockchange', () => {
      if (!document.pointerLockElement) this.hide();
    });
  }

  prompt(html: string) {
    if (html === this.last.prompt) return;
    this.last.prompt = html;
    this.promptEl.innerHTML = html;
    this.promptEl.style.display = html ? 'block' : 'none';
  }

  menu(html: string) {
    if (html === this.last.menu) return;
    this.last.menu = html;
    this.menuEl.innerHTML = html;
    this.menuEl.style.display = html ? 'block' : 'none';
  }

  /** Heart meter: name, stage, affection 0..100, a small extra line (kids, baby on the way). */
  meter(on: boolean, name: string, stage: string, aff: number, extra: string) {
    const L = this.last;
    if (on !== L.on) {
      L.on = on;
      this.meterEl.classList.toggle('on', on);
    }
    if (!on) return;
    if (name !== L.name) {
      L.name = name;
      this.nameEl.textContent = name;
    }
    if (stage !== L.stage) {
      L.stage = stage;
      this.stageEl.textContent = stage;
    }
    const k = Math.round(Math.max(0, Math.min(100, aff)));
    if (k !== L.k) {
      L.k = k;
      this.barEl.style.transform = `scaleX(${k / 100})`;
    }
    if (extra !== L.extra) {
      L.extra = extra;
      this.extraEl.textContent = extra;
    }
  }

  /** Short fade to black and back (family time, wedding). */
  fade(ms = 900) {
    this.fadeEl.style.opacity = '1';
    setTimeout(() => (this.fadeEl.style.opacity = '0'), ms);
  }

  /** A heart rising from a world point. */
  heart(x: number, y: number, z: number, delay = 0) {
    for (const h of this.hearts) {
      if (h.on) continue;
      h.on = true;
      h.x = x + (Math.random() - 0.5) * 0.3;
      h.y = y;
      h.z = z + (Math.random() - 0.5) * 0.3;
      h.t = -delay;
      h.life = 1.3 + Math.random() * 0.4;
      h.dx = (Math.random() - 0.5) * 0.5;
      this.live++;
      return;
    }
  }

  /** Moves the live hearts on screen (only while some are alive). */
  update(dt: number, cam: THREE.Camera, visible: boolean) {
    if (!this.live) return;
    const w = innerWidth,
      hh = innerHeight;
    for (const h of this.hearts) {
      if (!h.on) continue;
      h.t += dt;
      if (h.t >= h.life) {
        h.on = false;
        this.live--;
        h.el.style.display = 'none';
        continue;
      }
      if (h.t < 0) continue;
      const k = h.t / h.life;
      V.set(h.x + h.dx * k, h.y + k * 0.9, h.z).project(cam);
      if (!visible || V.z > 1 || V.z < -1) {
        h.el.style.display = 'none';
        continue;
      }
      const sx = (V.x * 0.5 + 0.5) * w,
        sy = (-V.y * 0.5 + 0.5) * hh;
      const s = 0.8 + Math.sin(k * Math.PI) * 0.5;
      h.el.style.display = 'block';
      h.el.style.opacity = String(k < 0.15 ? k / 0.15 : 1 - Math.max(0, k - 0.6) / 0.4);
      h.el.style.transform = `translate(${sx.toFixed(1)}px,${sy.toFixed(1)}px) scale(${s.toFixed(2)})`;
    }
  }

  hide() {
    this.prompt('');
    this.menu('');
    this.meter(false, '', '', 0, '');
    for (const h of this.hearts) {
      if (h.on) this.live--;
      h.on = false;
      h.el.style.display = 'none';
    }
  }
}
