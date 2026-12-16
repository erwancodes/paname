// Full-screen map on M: zoom (wheel, around the cursor), pan (drag), waypoint (click; click it again to remove).
import type { Game } from './game';
import { MAP_SCALE } from './hud';
import { WORLD, SPAWNS, ETOILE, EIFFEL, districtAt } from '../world/layout';
import { getPlaces, placeCenter } from '../world/places';
import { clamp } from '../util';

const CSS = `
.bigmap{position:absolute;inset:0;display:none;background:#1d2024;pointer-events:auto;z-index:5;cursor:grab;user-select:none}
.bigmap.on{display:block}
.bigmap.drag{cursor:grabbing}
.bigmap canvas{position:absolute;inset:0;width:100%;height:100%;display:block}
.bigmap .hd{position:absolute;left:28px;top:22px;pointer-events:none}
.bigmap h2{margin:0;font:normal 54px/1 Impact,"Arial Narrow Bold",sans-serif;letter-spacing:6px;color:#fff;text-shadow:0 3px 0 #000}
.bigmap h2 em{font-style:normal;color:#e7d37a}
.bigmap .hd .dst{margin-top:8px;color:#e9cfff;font-size:14px;text-shadow:0 1px 2px #000;min-height:18px}
.bigmap .lg{position:absolute;right:24px;top:22px;width:212px;background:rgba(10,10,12,.88);border-top:4px solid #e7d37a;box-shadow:0 12px 40px rgba(0,0,0,.6);padding:14px 16px 12px;color:#ddd;font-size:13px;cursor:default}
.bigmap .lg h3{margin:0 0 8px;font:600 11px/1 "Helvetica Neue",Arial,sans-serif;letter-spacing:2px;text-transform:uppercase;color:#888}
.bigmap .lg div{display:flex;align-items:center;gap:9px;margin:5px 0}
.bigmap .lg i{flex:none;width:20px;height:20px;border-radius:50%;display:grid;place-items:center;font:bold 12px Arial,sans-serif;font-style:normal;color:#fff}
.bigmap .lg i.ar{border-radius:0;background:none}
.bigmap .lg i.ar:before{content:"";width:0;height:0;border-left:7px solid transparent;border-right:7px solid transparent;border-bottom:16px solid #fff;filter:drop-shadow(0 0 1px #000)}
.bigmap .lg i.dt{width:12px;height:12px;margin:4px;box-shadow:0 0 0 1.5px #000}
.bigmap .lg i.wp{width:14px;height:14px;margin:3px;background:#c45cff;box-shadow:0 0 0 2px #fff}
.bigmap .lg .sep{height:1px;background:#262626;margin:9px 0}
.bigmap .ft{position:absolute;left:28px;bottom:22px;color:#aaa;font-size:13px;text-shadow:0 1px 2px #000;pointer-events:none}
.bigmap .ft b{color:#fff;font-weight:600;font-family:ui-monospace,Consolas,monospace;font-size:12px;margin-right:5px}
`;

interface Label {
  name: string;
  x: number;
  z: number;
  size: number; // sqrt(area), metres
}

const WP = '#c45cff';

export class BigMap {
  open = false;
  /** waypoint set on the big map (also drawn on the minimap) */
  waypoint: { x: number; z: number } | null = null;
  private el = document.createElement('div');
  private cv = document.createElement('canvas');
  private x: CanvasRenderingContext2D;
  private dst: HTMLElement;
  private W = 1;
  private H = 1;
  private dpr = 1;
  private cx = 0;
  private cz = 0;
  private zoom = 1.3; // screen px per metre
  private raf = 0;
  private labels: Label[] | null = null;
  private drag: { id: number; sx: number; sy: number; cx: number; cz: number; moved: boolean } | null = null;
  private lastDst = '';

  constructor(private g: Game) {
    const style = document.createElement('style');
    style.textContent = CSS;
    document.head.appendChild(style);
    this.el.className = 'bigmap';
    this.x = this.cv.getContext('2d')!;
    const seen = new Set<string>();
    const places = getPlaces()
      .filter((p) => !seen.has(p.name) && !!seen.add(p.name))
      .map((p) => `<div><i style="background:${p.color}">${p.icon}</i>${p.name}</div>`)
      .join('');
    this.el.innerHTML = `
      <div class="hd"><h2>PAN<em>A</em>ME</h2><div class="dst"></div></div>
      <div class="lg">
        <h3>Légende</h3>
        <div><i class="ar"></i>Vous</div>
        <div><i class="wp"></i>Destination</div>
        <div><i class="dt" style="background:#3ac0ff"></i>Autres joueurs</div>
        <div><i class="dt" style="background:#ff3434"></i>Police (si recherché)</div>
        <div class="sep"></div>
        <div><i style="background:#d33">H</i>Hôpital</div>
        <div><i style="background:#2a5bd7">P</i>Commissariat</div>
        ${places}
      </div>
      <div class="ft"><b>Molette</b>zoom &nbsp; <b>Glisser</b>déplacer &nbsp; <b>Clic</b>destination (reclic : retirer) &nbsp; <b>M / Échap</b>fermer</div>`;
    this.el.prepend(this.cv);
    this.dst = this.el.querySelector('.dst')!;
    g.hud.root.appendChild(this.el);

    // zoom around the cursor; the game never sees this wheel (weapon switch)
    this.el.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        e.stopPropagation();
        const dy = clamp(e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY, -240, 240);
        this.zoomAt(e.clientX, e.clientY, Math.exp(-dy * 0.0018));
      },
      { passive: false },
    );
    this.cv.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      this.cv.setPointerCapture(e.pointerId);
      this.drag = { id: e.pointerId, sx: e.clientX, sy: e.clientY, cx: this.cx, cz: this.cz, moved: false };
    });
    this.cv.addEventListener('pointermove', (e) => {
      const d = this.drag;
      if (!d || d.id !== e.pointerId) return;
      const dx = e.clientX - d.sx,
        dy = e.clientY - d.sy;
      if (!d.moved && Math.hypot(dx, dy) > 5) {
        d.moved = true;
        this.el.classList.add('drag');
      }
      if (d.moved) {
        this.cx = d.cx - dx / this.zoom;
        this.cz = d.cz - dy / this.zoom;
        this.clampView();
      }
    });
    const up = (e: PointerEvent) => {
      const d = this.drag;
      if (!d || d.id !== e.pointerId) return;
      this.drag = null;
      this.el.classList.remove('drag');
      if (!d.moved && e.type === 'pointerup') this.click(e.clientX, e.clientY);
    };
    this.cv.addEventListener('pointerup', up);
    this.cv.addEventListener('pointercancel', up);
    // while open: the game sees no key; M / Échap close
    addEventListener(
      'keydown',
      (e) => {
        if (!this.open) return;
        e.stopPropagation();
        if (e.repeat) return;
        if (e.code === 'KeyM' || e.code === 'Escape') {
          e.preventDefault();
          this.hide();
        }
      },
      true,
    );
    addEventListener('resize', () => this.open && this.resize());
  }

  show() {
    const g = this.g;
    if (!g.started || this.open || g.admin.open || g.hud.chatOpen) return;
    this.open = true;
    g.hud.setPaused(false);
    this.resize();
    // centred on the player, comfortable zoom
    this.zoom = clamp(1.3, this.minZoom(), 5);
    this.cx = g.player.x;
    this.cz = g.player.z;
    this.clampView();
    this.el.classList.add('on');
    if (document.pointerLockElement) document.exitPointerLock();
    cancelAnimationFrame(this.raf);
    this.loop();
  }

  /** relock = false when another overlay takes over */
  hide(relock = true) {
    if (!this.open) return;
    this.open = false;
    this.drag = null;
    cancelAnimationFrame(this.raf);
    this.el.classList.remove('on', 'drag');
    if (relock) this.g.resumePlay();
  }

  private loop = () => {
    if (!this.open) return;
    this.raf = requestAnimationFrame(this.loop);
    this.draw();
  };

  private resize() {
    this.dpr = Math.min(2, devicePixelRatio || 1);
    this.W = Math.max(1, innerWidth);
    this.H = Math.max(1, innerHeight);
    this.cv.width = Math.round(this.W * this.dpr);
    this.cv.height = Math.round(this.H * this.dpr);
    this.zoom = Math.max(this.zoom, this.minZoom());
    this.clampView();
  }

  private minZoom() {
    return Math.min(this.W / (WORLD.x1 - WORLD.x0), this.H / (WORLD.z1 - WORLD.z0)) * 0.92;
  }

  /** keep the city on screen: centre it when it fits, otherwise stop panning a bit past its edges */
  private clampView() {
    const axis = (c: number, a: number, b: number, half: number) => {
      const pad = 60 / this.zoom;
      const lo = a + half - pad,
        hi = b - half + pad;
      return lo > hi ? (a + b) / 2 : clamp(c, lo, hi);
    };
    this.cx = axis(this.cx, WORLD.x0, WORLD.x1, this.W / 2 / this.zoom);
    this.cz = axis(this.cz, WORLD.z0, WORLD.z1, this.H / 2 / this.zoom);
  }

  private zoomAt(sx: number, sy: number, f: number) {
    const wx = this.wx(sx),
      wz = this.wz(sy);
    this.zoom = clamp(this.zoom * f, this.minZoom(), 5);
    this.cx = wx - (sx - this.W / 2) / this.zoom;
    this.cz = wz - (sy - this.H / 2) / this.zoom;
    this.clampView();
  }

  // screen (css px) <-> world
  private sx(wx: number) {
    return this.W / 2 + (wx - this.cx) * this.zoom;
  }
  private sy(wz: number) {
    return this.H / 2 + (wz - this.cz) * this.zoom;
  }
  private wx(sx: number) {
    return (sx - this.W / 2) / this.zoom + this.cx;
  }
  private wz(sy: number) {
    return (sy - this.H / 2) / this.zoom + this.cz;
  }

  private click(sx: number, sy: number) {
    const wp = this.waypoint;
    if (wp && Math.hypot(this.sx(wp.x) - sx, this.sy(wp.z) - sy) < 16) {
      this.waypoint = null;
      this.g.hud.note('Destination retirée', 2000);
      return;
    }
    const x = clamp(this.wx(sx), WORLD.x0, WORLD.x1),
      z = clamp(this.wz(sy), WORLD.z0, WORLD.z1);
    this.waypoint = { x, z };
    this.g.hud.note('Destination placée', 2000);
  }

  /** District names at the centre of their area (sampled once). */
  private districtLabels() {
    if (this.labels) return this.labels;
    const step = 20;
    const acc = new Map<string, { sx: number; sz: number; n: number; pts: number[] }>();
    for (let z = WORLD.z0 + step / 2; z < WORLD.z1; z += step)
      for (let x = WORLD.x0 + step / 2; x < WORLD.x1; x += step) {
        const name = districtAt(x, z);
        let a = acc.get(name);
        if (!a) acc.set(name, (a = { sx: 0, sz: 0, n: 0, pts: [] }));
        a.sx += x;
        a.sz += z;
        a.n++;
        a.pts.push(x, z);
      }
    const out: Label[] = [];
    for (const [name, a] of acc) {
      let x = a.sx / a.n,
        z = a.sz / a.n;
      if (districtAt(x, z) !== name) {
        // concave area: nearest sample of the district
        let bd = Infinity;
        for (let i = 0; i < a.pts.length; i += 2) {
          const d = (a.pts[i] - x) ** 2 + (a.pts[i + 1] - z) ** 2;
          if (d < bd) {
            bd = d;
            x = a.pts[i];
            z = a.pts[i + 1];
          }
        }
      }
      if (name === 'Étoile') z = ETOILE.z - 112; // above the Arc, not on it
      out.push({ name, x, z, size: Math.sqrt(a.n) * step });
    }
    out.sort((p, q) => q.size - p.size);
    return (this.labels = out);
  }

  private draw() {
    const g = this.g;
    const pl = g.player;
    const x = this.x;
    const { W, H, dpr, zoom } = this;
    const city = g.hud.cityMap;
    x.setTransform(1, 0, 0, 1, 0, 0);
    x.fillStyle = '#1d2024';
    x.fillRect(0, 0, this.cv.width, this.cv.height);
    // the city (HUD's prerendered canvas)
    x.setTransform(dpr * zoom, 0, 0, dpr * zoom, dpr * (W / 2 - this.cx * zoom), dpr * (H / 2 - this.cz * zoom));
    x.imageSmoothingEnabled = true;
    x.imageSmoothingQuality = 'high';
    x.drawImage(city, WORLD.x0, WORLD.z0, city.width / MAP_SCALE, city.height / MAP_SCALE);
    x.setTransform(dpr, 0, 0, dpr, 0, 0);
    x.textAlign = 'center';
    x.textBaseline = 'middle';
    x.lineJoin = 'round';

    const text = (t: string, px: number, py: number, font: string, fill: string, stroke = 'rgba(0,0,0,.75)', lw = 3) => {
      x.font = font;
      x.lineWidth = lw;
      x.strokeStyle = stroke;
      x.strokeText(t, px, py);
      x.fillStyle = fill;
      x.fillText(t, px, py);
    };

    // district names: big areas first, skipped when too small at this zoom or overlapping
    const taken: number[] = [];
    const fs = Math.round(clamp(10 + zoom * 2.6, 12, 20));
    for (const l of this.districtLabels()) {
      if (l.size * zoom < 120) continue;
      const px = this.sx(l.x),
        py = this.sy(l.z);
      const t = l.name.toUpperCase();
      x.font = `700 ${fs}px "Helvetica Neue",Arial,sans-serif`;
      const w = x.measureText(t).width / 2 + 6,
        h = fs * 0.7;
      if (px + w < 0 || px - w > W || py + h < 0 || py - h > H) continue;
      let hit = false;
      for (let i = 0; i < taken.length; i += 4)
        if (px - w < taken[i + 2] && px + w > taken[i] && py - h < taken[i + 3] && py + h > taken[i + 1]) {
          hit = true;
          break;
        }
      if (hit) continue;
      taken.push(px - w, py - h, px + w, py + h);
      text(t, px, py, x.font, 'rgba(255,255,255,.6)', 'rgba(0,0,0,.55)', 3.5);
    }

    // landmarks
    if (zoom > 0.6) {
      const lm = (t: string, wx: number, wz: number, dy: number) => {
        const px = this.sx(wx),
          py = this.sy(wz);
        text('★', px, py, 'bold 16px Arial', '#e7d37a');
        text(t, px, py + dy, 'italic 600 12px "Helvetica Neue",Arial,sans-serif', '#f3e6a8');
      };
      lm('Tour Eiffel', EIFFEL.x, EIFFEL.z, 16);
      lm('Arc de Triomphe', ETOILE.x, ETOILE.z, 16);
    }

    // place icons (+ names when zoomed in)
    const r = clamp(6 + zoom * 3, 9, 15);
    const icon = (wx: number, wz: number, bg: string, t: string, name: string) => {
      const px = this.sx(wx),
        py = this.sy(wz);
      if (px < -40 || px > W + 40 || py < -40 || py > H + 40) return;
      x.fillStyle = bg;
      x.strokeStyle = 'rgba(0,0,0,.8)';
      x.lineWidth = 2;
      x.beginPath();
      x.arc(px, py, r, 0, Math.PI * 2);
      x.fill();
      x.stroke();
      x.fillStyle = '#fff';
      x.font = `bold ${Math.round(r * 1.15)}px Arial`;
      x.fillText(t, px, py + 1);
      if (zoom >= 1.1) {
        x.textAlign = 'left';
        text(name, px + r + 5, py, '600 12px "Helvetica Neue",Arial,sans-serif', '#fff');
        x.textAlign = 'center';
      }
    };
    icon(SPAWNS.hospital.x, SPAWNS.hospital.z, '#d33', 'H', 'Hôpital');
    icon(SPAWNS.police.x, SPAWNS.police.z, '#2a5bd7', 'P', 'Commissariat');
    for (const p of getPlaces()) {
      const c = placeCenter(p);
      icon(c.x, c.z, p.color, p.icon, p.name);
    }

    const dot = (wx: number, wz: number, rad: number, col: string) => {
      x.fillStyle = col;
      x.strokeStyle = '#000';
      x.lineWidth = 1.5;
      x.beginPath();
      x.arc(this.sx(wx), this.sy(wz), rad, 0, Math.PI * 2);
      x.fill();
      x.stroke();
    };
    // police, only when wanted
    if (g.police.stars > 0) {
      const blink = Math.floor(performance.now() / 250) % 2 === 0;
      const col = blink ? '#ff3434' : '#3a72ff';
      for (const v of g.vehicles.list) {
        if (v === pl.inCar || v.exploded) continue;
        if (v.driver === 'cop' || (v.kind === 'police' && v.siren)) dot(v.x, v.z, 6, col);
      }
      for (const p of g.peds.list) if (p.role === 'cop' && !p.h.dead) dot(p.x, p.z, 4, '#5a8cff');
      const heli = g.police.heli;
      if (heli) dot(heli.x, heli.z, 8, col);
    }

    // other players, with their name
    for (const rm of g.net.remotes.values()) {
      if (!rm.snaps.length) continue;
      const v = rm.inCar ? rm.car : null;
      const rx = v ? v.x : rm.h.dead ? rm.h.px : rm.h.x,
        rz = v ? v.z : rm.h.dead ? rm.h.pz : rm.h.z;
      const col = rm.h.dead ? '#777' : rm.color;
      dot(rx, rz, 7, col);
      text(rm.name, this.sx(rx), this.sy(rz) - 15, '600 12px "Helvetica Neue",Arial,sans-serif', col);
    }

    // waypoint + dashed line from the player
    const wp = this.waypoint;
    const px = this.sx(pl.x),
      py = this.sy(pl.z);
    let dstTxt = '';
    if (wp) {
      const qx = this.sx(wp.x),
        qy = this.sy(wp.z);
      x.save();
      x.setLineDash([7, 7]);
      x.strokeStyle = 'rgba(196,92,255,.75)';
      x.lineWidth = 2.5;
      x.beginPath();
      x.moveTo(px, py);
      x.lineTo(qx, qy);
      x.stroke();
      x.restore();
      x.fillStyle = 'rgba(196,92,255,.25)';
      x.beginPath();
      x.arc(qx, qy, 17, 0, Math.PI * 2);
      x.fill();
      x.fillStyle = WP;
      x.strokeStyle = '#fff';
      x.lineWidth = 2.5;
      x.beginPath();
      x.arc(qx, qy, 9, 0, Math.PI * 2);
      x.fill();
      x.stroke();
      x.fillStyle = '#fff';
      x.beginPath();
      x.arc(qx, qy, 3, 0, Math.PI * 2);
      x.fill();
      const d = Math.round(Math.hypot(wp.x - pl.x, wp.z - pl.z));
      dstTxt = `Destination : ${d} m (${districtAt(wp.x, wp.z)})`;
    }
    if (dstTxt !== this.lastDst) this.dst.textContent = this.lastDst = dstTxt;

    // the player: heading arrow
    const yaw = pl.inCar ? pl.inCar.h : pl.h.yaw;
    const pulse = (performance.now() / 1000) % 1.4;
    x.strokeStyle = `rgba(255,255,255,${0.6 * (1 - pulse / 1.4)})`;
    x.lineWidth = 2;
    x.beginPath();
    x.arc(px, py, 10 + pulse * 16, 0, Math.PI * 2);
    x.stroke();
    x.save();
    x.translate(px, py);
    x.rotate(Math.PI - yaw);
    x.fillStyle = '#fff';
    x.strokeStyle = '#000';
    x.lineWidth = 2;
    x.beginPath();
    x.moveTo(0, -14);
    x.lineTo(10, 10);
    x.lineTo(0, 5);
    x.lineTo(-10, 10);
    x.closePath();
    x.fill();
    x.stroke();
    x.restore();
  }
}
