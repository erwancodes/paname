// Meshes and colliders of the enterable places (apartment, shops, bank, gun shop, casino). See places.ts for the room frames.
//
// Everything is drawn from one 2048² canvas atlas (8×8 cells of 256 px with 8 px wrapped gutters). Cells of the two bottom
// rows "glow": the room material adds an emissive term for their bright texels (ceiling lights, screens, fridges, neon).
// The room material ignores the sun (rooms sit inside buildings whose shadows do not reach inside) and adds a warm
// fill instead, so rooms read as lit indoor spaces day and night.
//
// Draw calls: 4 global meshes (storefronts, room shells, signs, glass) + per room within ~95 m: furniture (+ bank vault door,
// apartment street door).
import * as THREE from 'three';
import type { CityMats } from './city';
import { GeoBuf } from './builder';
import { addPoly, setColliderOn, Mat } from './colliders';
import { LOTS, type Lot } from './lots';
import { getPlaces, toWorld, toLocal, placeCenter, DOOR_H, SLOT_D, type Place, type PlaceKind } from './places';
import type { P2 } from './layout';
import { SHOP_H } from '../textures';
import { Rng } from '../util';

export interface Interiors {
  group: THREE.Group;
  /** per frame: show the rooms near the camera */
  update(camX: number, camZ: number): void;
  /** bank vault door: 0 = closed, 1 = fully open (place index from getPlaces()) */
  setVault(place: number, open01: number): void;
  /** apartment street door: 0 = closed (blocks bodies, bullets and sight), 1 = open against the room */
  setDoor(place: number, open01: number): void;
}

// =============================================================================================
// Atlas layout
const AT = 2048,
  CELL = 256,
  GUT = 8,
  S = CELL - GUT * 2;

interface Cell {
  u0: number;
  v0: number;
  u1: number;
  v1: number;
}
function cellUV(col: number, row: number): Cell {
  const x0 = col * CELL + GUT,
    y0 = row * CELL + GUT;
  return { u0: x0 / AT, u1: (x0 + S) / AT, v0: 1 - (y0 + S) / AT, v1: 1 - y0 / AT };
}
const K = {
  checker: [0, 0], cement: [1, 0], marble: [2, 0], parquet: [3, 0], concrete: [4, 0], carpet: [5, 0], ceilTile: [6, 0], plasterC: [7, 0],
  paint: [0, 1], wainscot: [1, 1], ashlar: [2, 1], stripes: [3, 1], tiles: [4, 1], wood: [5, 1], darkWood: [6, 1], steel: [7, 1],
  goods: [0, 2], drinks: [1, 2], cigs: [2, 2], press: [3, 2], guns: [4, 2], ammo: [5, 2], jewels: [6, 2], cash: [7, 2],
  gold: [0, 3], fabric: [1, 3], sheets: [2, 3], rug: [3, 3], painting: [4, 3], vault: [5, 3], panel: [6, 3], rustic: [7, 3],
  awnO: [0, 4], fanlight: [1, 4], doorPanel: [2, 4], black: [3, 4], white: [4, 4], brass: [5, 4], pegboard: [6, 4], awnR: [7, 4],
  awnP: [0, 5], felt: [1, 5], wheel: [2, 5], layout: [3, 5], bjTable: [4, 5], casCarpet: [5, 5],
  // glow rows (v < 0.25)
  reels: [0, 6], casNeon: [1, 6], bulbs: [2, 6], crystal: [3, 6], bottles: [4, 6],
  light: [0, 7], tv: [1, 7], fridge: [2, 7], monitor: [3, 7], atm: [4, 7], shade: [5, 7], niche: [6, 7], neon: [7, 7],
} as const;
type CellName = keyof typeof K;
const C = Object.fromEntries(Object.entries(K).map(([k, v]) => [k, cellUV(v[0], v[1])])) as Record<CellName, Cell>;
const cu = (c: Cell, f: number) => c.u0 + (c.u1 - c.u0) * f;
const cv = (c: Cell, f: number) => c.v0 + (c.v1 - c.v0) * f;

// sign atlas (1024×2048): one 1024×128 row per place, misc cells on the last row
const SG_H = 2048,
  SIGN_ROWS = SG_H / 128 - 1,
  MISC_Y = SG_H - 128;
function signCell(p: Place): Cell {
  const r = Math.min(p.i, SIGN_ROWS - 1);
  return { u0: 4 / 1024, u1: 1020 / 1024, v0: 1 - (r * 128 + 125) / SG_H, v1: 1 - (r * 128 + 3) / SG_H };
}
const CAROTTE: Cell = { u0: 2 / 1024, u1: 126 / 1024, v0: 1 - (MISC_Y + 126) / SG_H, v1: 1 - (MISC_Y + 2) / SG_H };
const NUMBER: Cell = { u0: 514 / 1024, u1: 638 / 1024, v0: 1 - (MISC_Y + 126) / SG_H, v1: 1 - (MISC_Y + 2) / SG_H };

// =============================================================================================
// Canvas drawing
type Ctx = CanvasRenderingContext2D;
type Draw = (t: Ctx, r: Rng) => void;

const hexRGB = (h: string): [number, number, number] => {
  const n = parseInt(h.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};
const jit = (h: string, r: Rng, k = 0.1, a = 1) => {
  const [R, G, B] = hexRGB(h);
  const m = 1 + (r.next() - 0.5) * 2 * k;
  const f = (x: number) => Math.max(0, Math.min(255, x * m)) | 0;
  return `rgba(${f(R)},${f(G)},${f(B)},${a})`;
};
function grain(t: Ctx, r: Rng, n: number, a: number, sz = 2) {
  for (let i = 0; i < n; i++) {
    t.fillStyle = r.next() < 0.5 ? `rgba(0,0,0,${a})` : `rgba(255,255,255,${a})`;
    const s = 1 + r.next() * (sz - 1);
    t.fillRect(r.next() * S, r.next() * S, s, s);
  }
}
function wrap9(t: Ctx, f: () => void) {
  for (const ox of [-S, 0, S])
    for (const oy of [-S, 0, S]) {
      t.save();
      t.translate(ox, oy);
      f();
      t.restore();
    }
}
function blotch(t: Ctx, r: Rng, n: number, col: string, r0: number, r1: number) {
  for (let i = 0; i < n; i++) {
    const x = r.next() * S,
      y = r.next() * S,
      rad = r.range(r0, r1);
    wrap9(t, () => {
      const g = t.createRadialGradient(x, y, 0, x, y, rad);
      g.addColorStop(0, col);
      g.addColorStop(1, 'rgba(0,0,0,0)');
      t.fillStyle = g;
      t.fillRect(x - rad, y - rad, rad * 2, rad * 2);
    });
  }
}
function grid(t: Ctx, step: number, col: string, w: number) {
  t.fillStyle = col;
  for (let x = 0; x <= S + 0.01; x += step) t.fillRect(x - w / 2, 0, w, S);
  for (let y = 0; y <= S + 0.01; y += step) t.fillRect(0, y - w / 2, S, w);
}
function fill(t: Ctx, col: string | CanvasGradient) {
  t.fillStyle = col;
  t.fillRect(0, 0, S, S);
}
/** wavy grain lines along x (or y when vertical), periodic across the tile */
function woodGrain(t: Ctx, r: Rng, vertical: boolean, dark: string, n = 70) {
  for (let k = 0; k < n; k++) {
    const pos = r.next() * S,
      amp = r.range(0.5, 3),
      ph = r.next() * 6.28,
      m = r.int(1, 3);
    t.strokeStyle = dark.replace('A', r.range(0.05, 0.25).toFixed(2));
    t.lineWidth = r.range(0.6, 2);
    t.beginPath();
    for (let s = 0; s <= S; s += 8) {
      const o = pos + amp * Math.sin((s / S) * Math.PI * 2 * m + ph);
      if (vertical) s === 0 ? t.moveTo(o, s) : t.lineTo(o, s);
      else s === 0 ? t.moveTo(s, o) : t.lineTo(s, o);
    }
    t.stroke();
  }
}
function bevel(t: Ctx, x: number, y: number, w: number, h: number, out: boolean, k = 1) {
  const hi = `rgba(255,255,255,${0.45 * k})`,
    lo = `rgba(0,0,0,${0.35 * k})`;
  t.fillStyle = out ? hi : lo;
  t.fillRect(x, y, w, 3);
  t.fillRect(x, y, 3, h);
  t.fillStyle = out ? lo : hi;
  t.fillRect(x, y + h - 3, w, 3);
  t.fillRect(x + w - 3, y, 3, h);
}
function shelves(t: Ctx, levels: number, back: string, board: string, item: (x: number, base: number, room: number) => number) {
  const h = S / levels;
  for (let L = 0; L < levels; L++) {
    const y0 = L * h,
      base = y0 + h - 10;
    t.fillStyle = back;
    t.fillRect(0, y0, S, h);
    const gr = t.createLinearGradient(0, y0, 0, base);
    gr.addColorStop(0, 'rgba(0,0,0,0.35)');
    gr.addColorStop(0.3, 'rgba(0,0,0,0)');
    t.fillStyle = gr;
    t.fillRect(0, y0, S, base - y0);
    let x = 3;
    while (x < S - 12) x += item(x, base, h - 16);
    t.fillStyle = board;
    t.fillRect(0, base, S, 10);
    t.fillStyle = 'rgba(255,255,255,0.35)';
    t.fillRect(0, base, S, 2);
    t.fillStyle = 'rgba(0,0,0,0.35)';
    t.fillRect(0, base + 9, S, 1);
  }
}
const PAL = ['#d32f2f', '#1976d2', '#388e3c', '#fbc02d', '#f57c00', '#7b1fa2', '#f5f5f5', '#5d4037', '#0097a7', '#c2185b', '#212121'];

function rifle(t: Ctx, x: number, y: number, L: number) {
  t.save();
  t.translate(x, y);
  t.fillStyle = '#1c1e20';
  t.beginPath();
  t.moveTo(0, 6);
  t.lineTo(42, 0);
  t.lineTo(42, 13);
  t.lineTo(6, 24);
  t.closePath();
  t.fill();
  t.fillRect(40, -2, 72, 14);
  t.fillRect(110, 1, L - 110, 5);
  t.fillRect(76, 11, 13, 24);
  t.fillRect(56, 11, 8, 16);
  t.fillRect(62, -8, 34, 5);
  t.fillStyle = 'rgba(255,255,255,0.14)';
  t.fillRect(40, -2, 72, 2);
  t.fillRect(110, 1, L - 110, 1);
  t.restore();
}
function pistol(t: Ctx, x: number, y: number) {
  t.save();
  t.translate(x, y);
  t.fillStyle = '#1c1e20';
  t.fillRect(0, 0, 40, 10);
  t.fillRect(5, 10, 12, 22);
  t.fillRect(17, 10, 8, 7);
  t.fillStyle = 'rgba(255,255,255,0.15)';
  t.fillRect(0, 0, 40, 2);
  t.restore();
}

function awning(t: Ctx, r: Rng, a: string, b: string, edge?: string) {
  const n = 4,
    s = S / n;
  for (let i = 0; i < n; i++) {
    t.fillStyle = i % 2 ? b : a;
    t.fillRect(i * s, 0, s, S);
  }
  if (edge) {
    t.fillStyle = edge;
    t.fillRect(0, S - 22, S, 8);
  }
  t.fillStyle = 'rgba(0,0,0,0.07)';
  for (let y = 0; y < S; y += 6) t.fillRect(0, y, S, 1);
  grain(t, r, 3000, 0.05);
}

const DRAW: Partial<Record<CellName, [Draw, boolean?]>> = {
  checker: [
    (t, r) => {
      const n = 8,
        s = S / n;
      for (let i = 0; i < n; i++)
        for (let j = 0; j < n; j++) {
          t.fillStyle = jit((i + j) % 2 ? '#34373b' : '#dddbd4', r, 0.04);
          t.fillRect(i * s, j * s, s, s);
        }
      grid(t, s, 'rgba(0,0,0,0.25)', 1.5);
      blotch(t, r, 8, 'rgba(0,0,0,0.06)', 20, 60);
      grain(t, r, 2500, 0.05);
    },
  ],
  cement: [
    (t, r) => {
      const n = 4,
        s = S / n;
      for (let i = 0; i < n; i++)
        for (let j = 0; j < n; j++) {
          const x = i * s,
            y = j * s;
          t.save();
          t.beginPath();
          t.rect(x, y, s, s);
          t.clip();
          t.fillStyle = jit('#e6dcc6', r, 0.03);
          t.fillRect(x, y, s, s);
          t.fillStyle = '#2f4a5c';
          for (const [px, py] of [
            [x, y],
            [x + s, y],
            [x, y + s],
            [x + s, y + s],
          ]) {
            t.beginPath();
            t.arc(px, py, s * 0.3, 0, Math.PI * 2);
            t.fill();
          }
          t.fillStyle = '#a3433a';
          t.beginPath();
          t.arc(x + s / 2, y + s / 2, s * 0.27, 0, Math.PI * 2);
          t.fill();
          t.fillStyle = '#e6dcc6';
          t.beginPath();
          t.arc(x + s / 2, y + s / 2, s * 0.15, 0, Math.PI * 2);
          t.fill();
          t.fillStyle = '#c9a24a';
          t.beginPath();
          t.moveTo(x + s / 2, y + s / 2 - 6);
          t.lineTo(x + s / 2 + 6, y + s / 2);
          t.lineTo(x + s / 2, y + s / 2 + 6);
          t.lineTo(x + s / 2 - 6, y + s / 2);
          t.fill();
          t.restore();
        }
      grid(t, s, 'rgba(60,50,40,0.35)', 1.5);
      grain(t, r, 2000, 0.05);
    },
  ],
  marble: [
    (t, r) => {
      fill(t, '#e9e5dd');
      blotch(t, r, 14, 'rgba(150,140,130,0.10)', 20, 70);
      for (let k = 0; k < 8; k++) {
        const x0 = r.next() * S,
          y0 = r.next() * S;
        const q = [x0 + r.range(-120, 120), y0 + r.range(-120, 120), x0 + r.range(-160, 160), y0 + r.range(-160, 160), x0 + r.range(-200, 200), y0 + r.range(-200, 200)];
        const lw = r.range(0.6, 2.2),
          a = r.range(0.15, 0.4);
        wrap9(t, () => {
          t.strokeStyle = `rgba(120,112,104,${a})`;
          t.lineWidth = lw;
          t.beginPath();
          t.moveTo(x0, y0);
          t.bezierCurveTo(q[0], q[1], q[2], q[3], q[4], q[5]);
          t.stroke();
        });
      }
      grid(t, S / 2, 'rgba(90,80,70,0.28)', 1.2);
      grain(t, r, 1200, 0.03);
    },
  ],
  parquet: [
    (t, r) => {
      fill(t, '#3a2414');
      const rows = 12,
        h = S / rows;
      for (let j = 0; j < rows; j++) {
        const lens: number[] = [];
        let sum = 0;
        while (sum < S) {
          const l = Math.round(r.range(50, 110));
          lens.push(l);
          sum += l;
        }
        lens[lens.length - 1] -= sum - S;
        if (lens[lens.length - 1] < 25 && lens.length > 1) lens[lens.length - 2] += lens.pop()!;
        let x = r.range(0, S);
        for (const l of lens) {
          const col = jit('#a8743f', r, 0.2);
          const gy = [r.range(3, h - 3), r.range(3, h - 3), r.range(3, h - 3)];
          for (const ox of [0, -S]) {
            t.fillStyle = col;
            t.fillRect(x + ox + 0.5, j * h + 0.5, l - 1, h - 1);
            t.fillStyle = 'rgba(60,30,10,0.18)';
            for (const yy of gy) t.fillRect(x + ox + 3, j * h + yy, l - 6, 1);
          }
          x += l;
          if (x >= S) x -= S;
        }
      }
      grain(t, r, 1500, 0.05);
    },
  ],
  concrete: [
    (t, r) => {
      fill(t, '#8c8b86');
      blotch(t, r, 18, 'rgba(60,60,58,0.12)', 15, 60);
      blotch(t, r, 12, 'rgba(200,200,195,0.10)', 15, 50);
      grain(t, r, 5000, 0.08, 2.5);
      t.fillStyle = 'rgba(40,40,40,0.5)';
      t.fillRect(0, 0, S, 1.5);
      t.fillRect(0, 0, 1.5, S);
    },
  ],
  carpet: [
    (t, r) => {
      fill(t, '#5b2140');
      grain(t, r, 9000, 0.07, 2);
      t.strokeStyle = 'rgba(230,190,120,0.12)';
      t.lineWidth = 2;
      const s = S / 4;
      for (let i = -4; i <= 8; i++) {
        t.beginPath();
        t.moveTo(i * s, 0);
        t.lineTo(i * s + S, S);
        t.stroke();
        t.beginPath();
        t.moveTo(i * s, S);
        t.lineTo(i * s + S, 0);
        t.stroke();
      }
    },
  ],
  ceilTile: [
    (t, r) => {
      fill(t, '#e8e6e0');
      for (let i = 0; i < 900; i++) {
        t.fillStyle = 'rgba(0,0,0,0.12)';
        t.fillRect(r.next() * S, r.next() * S, 1.4, 1.4);
      }
      grid(t, S / 2, '#c6c4bd', 4);
    },
  ],
  plasterC: [
    (t, r) => {
      fill(t, '#eeebe5');
      blotch(t, r, 10, 'rgba(0,0,0,0.03)', 30, 80);
      grain(t, r, 1500, 0.025);
    },
  ],
  paint: [
    (t, r) => {
      fill(t, '#f2f0ea');
      blotch(t, r, 6, 'rgba(0,0,0,0.025)', 30, 90);
      grain(t, r, 1200, 0.02);
    },
  ],
  wainscot: [
    (t, r) => {
      fill(t, '#6a4127');
      woodGrain(t, r, true, 'rgba(30,15,5,A)');
      const m = 26;
      t.fillStyle = 'rgba(255,220,180,0.10)';
      t.fillRect(m, m, S - 2 * m, S - 2 * m);
      bevel(t, m - 6, m - 6, S - 2 * m + 12, S - 2 * m + 12, true);
      bevel(t, m, m, S - 2 * m, S - 2 * m, false);
      t.fillStyle = 'rgba(0,0,0,0.4)';
      t.fillRect(0, 0, S, 4);
    },
  ],
  ashlar: [
    (t, r) => {
      fill(t, '#dcd2bf');
      const rows = 3,
        h = S / rows;
      for (let j = 0; j < rows; j++) {
        const off = (j % 2) * (S / 4);
        for (let i = -1; i < 2; i++) {
          t.fillStyle = jit('#dcd2bf', r, 0.05);
          t.fillRect(off + (i * S) / 2 + 1, j * h + 1, S / 2 - 2, h - 2);
        }
      }
      blotch(t, r, 10, 'rgba(120,100,80,0.08)', 15, 50);
      grain(t, r, 3000, 0.05);
      t.fillStyle = 'rgba(110,95,75,0.5)';
      for (let j = 0; j <= rows; j++) t.fillRect(0, j * h - 1, S, 2);
      for (let j = 0; j < rows; j++) {
        const off = (j % 2) * (S / 4);
        for (let i = 0; i < 3; i++) t.fillRect(off + (i * S) / 2 - 1, j * h, 2, h);
      }
    },
  ],
  stripes: [
    (t, r) => {
      const n = 8,
        s = S / n;
      for (let i = 0; i < n; i++) {
        t.fillStyle = i % 2 ? '#e6d8bf' : '#f3ecdf';
        t.fillRect(i * s, 0, s, S);
      }
      t.fillStyle = 'rgba(190,160,100,0.35)';
      for (let i = 0; i <= n; i++) t.fillRect(i * s - 0.75, 0, 1.5, S);
      grain(t, r, 1500, 0.03);
    },
  ],
  tiles: [
    (t, r) => {
      const n = 6,
        s = S / n;
      for (let i = 0; i < n; i++)
        for (let j = 0; j < n; j++) {
          t.fillStyle = jit('#f3f3ef', r, 0.03);
          t.fillRect(i * s, j * s, s, s);
          t.fillStyle = 'rgba(255,255,255,0.5)';
          t.fillRect(i * s + 5, j * s + 5, s * 0.4, 3);
        }
      grid(t, s, '#c4c4bc', 2.5);
    },
  ],
  wood: [
    (t, r) => {
      fill(t, '#a06d3f');
      woodGrain(t, r, false, 'rgba(60,30,10,A)', 90);
      grain(t, r, 1500, 0.04);
    },
  ],
  darkWood: [
    (t, r) => {
      fill(t, '#4d2e1b');
      woodGrain(t, r, false, 'rgba(15,6,2,A)', 90);
      woodGrain(t, r, false, 'rgba(150,95,60,A)', 25);
    },
  ],
  steel: [
    (t, r) => {
      fill(t, '#a5aaaf');
      for (let k = 0; k < 220; k++) {
        t.fillStyle = r.next() < 0.5 ? `rgba(255,255,255,${r.range(0.03, 0.1)})` : `rgba(0,0,0,${r.range(0.03, 0.1)})`;
        t.fillRect(0, r.next() * S, S, 1);
      }
    },
  ],
  goods: [
    (t, r) =>
      shelves(t, 2, '#2b2e33', '#cfd3d8', (x, base, room) => {
        const w = Math.min(r.range(14, 30), S - 2 - x),
          h = r.range(room * 0.45, room * 0.95);
        const c = r.pick(PAL);
        t.fillStyle = jit(c, r, 0.08);
        t.fillRect(x, base - h, w - 2, h);
        t.fillStyle = 'rgba(255,255,255,0.55)';
        t.fillRect(x + 2, base - h * 0.62, w - 6, h * 0.22);
        t.fillStyle = 'rgba(0,0,0,0.25)';
        t.fillRect(x + w - 5, base - h, 3, h);
        if (r.chance(0.3)) {
          t.fillStyle = '#ffd54f';
          t.fillRect(x + 2, base + 2, 12, 6);
        }
        return w;
      }),
  ],
  drinks: [
    (t, r) =>
      shelves(t, 2, '#3a3226', '#8b6a45', (x, base, room) => {
        const w = r.range(13, 19),
          h = r.range(room * 0.6, room * 0.95);
        const c = r.pick(['#2e7d32', '#6d4c41', '#c8d6d0', '#1b5e20', '#8d6e63', '#b71c1c', '#f9a825', '#283593']);
        t.fillStyle = jit(c, r, 0.1);
        t.fillRect(x, base - h * 0.68, w - 3, h * 0.68);
        t.fillRect(x + (w - 3) / 2 - 3, base - h, 6, h * 0.34);
        t.fillStyle = jit('#efe6cf', r, 0.05);
        t.fillRect(x + 1, base - h * 0.45, w - 5, h * 0.2);
        t.fillStyle = 'rgba(255,255,255,0.3)';
        t.fillRect(x + 2, base - h * 0.66, 2, h * 0.6);
        return w;
      }),
  ],
  cigs: [
    (t, r) => {
      fill(t, '#1c1b1a');
      const cols = 6,
        rows = 7,
        cw = S / cols,
        ch = S / rows;
      const P = ['#c62828', '#1565c0', '#d4af37', '#212121', '#eeeeee', '#2e7d32', '#6a1b9a'];
      for (let i = 0; i < cols; i++)
        for (let j = 0; j < rows; j++) {
          const x = i * cw + 3,
            y = j * ch + 3,
            w = cw - 6,
            h = ch - 9;
          t.fillStyle = '#f4f4f4';
          t.fillRect(x, y, w, h);
          t.fillStyle = P[(i * 3 + j * 5 + r.int(0, 1)) % P.length];
          t.fillRect(x, y, w, h * 0.45);
          t.fillStyle = '#111';
          t.fillRect(x, y + h - 6, w, 6);
        }
      t.fillStyle = 'rgba(0,0,0,0.6)';
      for (let j = 0; j < rows; j++) t.fillRect(0, j * ch + ch - 4, S, 4);
    },
  ],
  press: [
    (t, r) =>
      shelves(t, 2, '#40352b', '#6b5a48', (x, base, room) => {
        const w = Math.min(r.range(46, 58), S - 4 - x),
          h = r.range(room * 0.75, room * 0.95);
        if (w < 20) return 40;
        const y = base - h,
          c = r.pick(PAL);
        t.fillStyle = jit(c, r, 0.1);
        t.fillRect(x, y, w, h);
        t.fillStyle = '#ffffff';
        t.fillRect(x + 3, y + 4, w - 6, 12);
        t.fillStyle = r.pick(['#d32f2f', '#1565c0', '#111111']);
        t.fillRect(x + 3, y + 4, (w - 6) * 0.65, 12);
        t.fillStyle = jit('#8a8a8a', r, 0.4);
        t.fillRect(x + 6, y + 22, w - 12, h * 0.45);
        t.fillStyle = 'rgba(255,255,255,0.8)';
        for (let k = 0; k < 3; k++) t.fillRect(x + 5, y + h * 0.75 + k * 6, (w - 10) * r.range(0.5, 1), 3);
        return w + 4;
      }),
  ],
  guns: [
    (t, r) => {
      fill(t, '#9c8768');
      t.fillStyle = 'rgba(50,40,30,0.55)';
      for (let x = 6; x < S; x += 12) for (let y = 6; y < S; y += 12) t.fillRect(x, y, 2.5, 2.5);
      grain(t, r, 800, 0.04);
      for (let k = 0; k < 3; k++) rifle(t, 16, 26 + k * 56, 205);
      for (let k = 0; k < 4; k++) pistol(t, 14 + k * 58, 196);
    },
  ],
  ammo: [
    (t, r) =>
      shelves(t, 2, '#2c2a27', '#55504a', (x, base) => {
        const w = 26,
          h = 24;
        if (x + w > S - 3) return 40;
        for (let row = 0; row < 3; row++) {
          const c = r.pick(['#3c5a2e', '#8a2a22', '#c9a227', '#2b4f7a', '#5a5a5a']);
          const y = base - (row + 1) * (h + 2);
          t.fillStyle = jit(c, r, 0.1);
          t.fillRect(x, y, w, h);
          t.fillStyle = 'rgba(255,255,255,0.7)';
          t.fillRect(x + 3, y + 8, w - 6, 5);
          t.fillStyle = 'rgba(0,0,0,0.3)';
          t.fillRect(x, y + h - 3, w, 3);
        }
        return w + 4;
      }),
  ],
  jewels: [
    (t, r) => {
      const g = t.createLinearGradient(0, 0, 0, S);
      g.addColorStop(0, '#2a1838');
      g.addColorStop(1, '#170d21');
      fill(t, g);
      grain(t, r, 2000, 0.05);
      for (let i = 0; i < 4; i++)
        for (let j = 0; j < 4; j++) {
          const x = i * 60 + 30,
            y = j * 60 + 30,
            k = (i + j * 2) % 4;
          if (k === 0) {
            t.strokeStyle = '#e2bd5a';
            t.lineWidth = 3.5;
            t.beginPath();
            t.arc(x, y + 4, 10, 0, Math.PI * 2);
            t.stroke();
            t.fillStyle = r.pick(['#ffffff', '#e53935', '#1e88e5', '#43a047']);
            t.beginPath();
            t.arc(x, y - 7, 4.5, 0, Math.PI * 2);
            t.fill();
            t.fillStyle = '#ffffff';
            t.fillRect(x - 1, y - 9, 2, 2);
          } else if (k === 1) {
            for (let a = 0.15; a <= 0.85; a += 0.05) {
              t.fillStyle = '#f2eee6';
              t.beginPath();
              t.arc(x + Math.cos(a * Math.PI) * 20, y - 14 + Math.sin(a * Math.PI) * 20, 2.2, 0, Math.PI * 2);
              t.fill();
            }
            t.fillStyle = '#c62828';
            t.beginPath();
            t.arc(x, y + 10, 4, 0, Math.PI * 2);
            t.fill();
          } else if (k === 2) {
            t.fillStyle = '#b8bcc0';
            t.fillRect(x - 4, y - 18, 8, 36);
            t.fillStyle = '#e2bd5a';
            t.beginPath();
            t.arc(x, y, 9, 0, Math.PI * 2);
            t.fill();
            t.fillStyle = '#f8f8f0';
            t.beginPath();
            t.arc(x, y, 6.5, 0, Math.PI * 2);
            t.fill();
            t.fillStyle = '#222';
            t.fillRect(x - 0.5, y - 5, 1, 5);
          } else {
            for (const dx of [-7, 7]) {
              t.strokeStyle = '#e2bd5a';
              t.lineWidth = 1.5;
              t.beginPath();
              t.arc(x + dx, y - 6, 3, Math.PI, 0);
              t.stroke();
              t.fillStyle = r.pick(['#4fc3f7', '#ffffff', '#ab47bc']);
              t.beginPath();
              t.arc(x + dx, y + 2, 4, 0, Math.PI * 2);
              t.fill();
            }
          }
        }
    },
  ],
  cash: [
    (t, r) => {
      fill(t, '#2a2b2c');
      const rows = 6,
        h = S / rows;
      for (let j = 0; j < rows; j++) {
        let x = (j % 2) * -35;
        while (x < S) {
          t.fillStyle = jit(r.pick(['#d98b3a', '#4a74b5', '#3f8f5a', '#8a5aa8']), r, 0.08);
          t.fillRect(x + 2, j * h + 3, 66, h - 6);
          t.fillStyle = 'rgba(255,255,255,0.3)';
          for (let k = 0; k < 4; k++) t.fillRect(x + 2, j * h + 5 + k * ((h - 10) / 4), 66, 1);
          t.fillStyle = '#efe7d2';
          t.fillRect(x + 28, j * h + 3, 10, h - 6);
          x += 70;
        }
      }
    },
  ],
  gold: [
    (t) => {
      fill(t, '#2f2f30');
      const rows = 5,
        h = S / rows;
      for (let j = 0; j < rows; j++)
        for (let x = (j % 2) * 30 - 30; x < S; x += 60) {
          t.fillStyle = '#b8892a';
          t.fillRect(x + 3, j * h + 8, 54, h - 12);
          t.fillStyle = '#f0c95a';
          t.fillRect(x + 9, j * h + 8, 42, (h - 12) * 0.45);
          t.fillStyle = 'rgba(255,255,255,0.4)';
          t.fillRect(x + 11, j * h + 10, 30, 2);
        }
    },
  ],
  fabric: [
    (t, r) => {
      fill(t, '#d4d4d4');
      t.fillStyle = 'rgba(0,0,0,0.06)';
      for (let x = 0; x < S; x += 3) t.fillRect(x, 0, 1, S);
      for (let y = 0; y < S; y += 3) t.fillRect(0, y, S, 1);
      grain(t, r, 3000, 0.05);
    },
  ],
  sheets: [
    (t, r) => {
      fill(t, '#5f80a8');
      for (let k = 0; k < 7; k++) {
        t.strokeStyle = `rgba(0,0,0,${r.range(0.05, 0.12)})`;
        t.lineWidth = r.range(3, 9);
        t.beginPath();
        t.moveTo(r.range(0, S), 50);
        t.bezierCurveTo(r.range(0, S), 110, r.range(0, S), 170, r.range(0, S), S);
        t.stroke();
      }
      t.fillStyle = '#f3f1ec';
      t.fillRect(0, 0, S, 48);
      t.fillStyle = 'rgba(0,0,0,0.15)';
      t.fillRect(0, 46, S, 4);
      grain(t, r, 2500, 0.04);
    },
    false,
  ],
  rug: [
    (t, r) => {
      fill(t, '#d6b56d');
      const bands: [number, string][] = [
        [10, '#7d2a26'],
        [20, '#1f2f4f'],
        [28, '#8c2f2a'],
      ];
      for (const [m, c] of bands) {
        t.fillStyle = c;
        t.fillRect(m, m, S - 2 * m, S - 2 * m);
      }
      const c = S / 2;
      t.fillStyle = '#d6b56d';
      t.beginPath();
      t.moveTo(c, 60);
      t.lineTo(c + 60, c);
      t.lineTo(c, S - 60);
      t.lineTo(c - 60, c);
      t.fill();
      t.fillStyle = '#1f2f4f';
      t.beginPath();
      t.moveTo(c, 82);
      t.lineTo(c + 38, c);
      t.lineTo(c, S - 82);
      t.lineTo(c - 38, c);
      t.fill();
      t.fillStyle = '#d6b56d';
      for (let i = 0; i < 4; i++) {
        const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
        t.beginPath();
        t.arc(c + Math.cos(a) * 75, c + Math.sin(a) * 75, 9, 0, Math.PI * 2);
        t.fill();
      }
      grain(t, r, 6000, 0.07);
    },
    false,
  ],
  painting: [
    (t, r) => {
      fill(t, '#b08a3e');
      bevel(t, 0, 0, S, S, true);
      const g = t.createLinearGradient(0, 16, 0, S - 16);
      g.addColorStop(0, '#6f9fd1');
      g.addColorStop(0.55, '#f2c99a');
      g.addColorStop(1, '#5f7d4a');
      t.fillStyle = g;
      t.fillRect(16, 16, S - 32, S - 32);
      t.fillStyle = '#fff3c4';
      t.beginPath();
      t.arc(160, 100, 18, 0, Math.PI * 2);
      t.fill();
      t.fillStyle = '#4b6a3c';
      t.beginPath();
      t.moveTo(16, 170);
      t.quadraticCurveTo(80, 120, 140, 160);
      t.quadraticCurveTo(190, 140, S - 16, 165);
      t.lineTo(S - 16, S - 16);
      t.lineTo(16, S - 16);
      t.fill();
      t.fillStyle = '#2f4b6a';
      t.fillRect(16, 190, S - 32, 14);
      grain(t, r, 2500, 0.05);
      bevel(t, 16, 16, S - 32, S - 32, false);
    },
    false,
  ],
  vault: [
    (t) => {
      const c = S / 2;
      const g = t.createRadialGradient(c - 30, c - 30, 10, c, c, c);
      g.addColorStop(0, '#d3d7db');
      g.addColorStop(1, '#6c7176');
      fill(t, g);
      for (let rr = 20; rr < c; rr += 6) {
        t.strokeStyle = `rgba(255,255,255,${rr % 12 ? 0.05 : 0.03})`;
        t.lineWidth = 1;
        t.beginPath();
        t.arc(c, c, rr, 0, Math.PI * 2);
        t.stroke();
      }
      t.strokeStyle = '#4c5156';
      t.lineWidth = 12;
      t.beginPath();
      t.arc(c, c, c - 6, 0, Math.PI * 2);
      t.stroke();
      t.strokeStyle = 'rgba(0,0,0,0.35)';
      t.lineWidth = 3;
      t.beginPath();
      t.arc(c, c, c - 32, 0, Math.PI * 2);
      t.stroke();
      for (let k = 0; k < 20; k++) {
        const a = (k / 20) * Math.PI * 2,
          x = c + Math.cos(a) * (c - 20),
          y = c + Math.sin(a) * (c - 20);
        t.fillStyle = 'rgba(0,0,0,0.35)';
        t.beginPath();
        t.arc(x + 1.5, y + 1.5, 5, 0, Math.PI * 2);
        t.fill();
        t.fillStyle = '#e3e6e9';
        t.beginPath();
        t.arc(x, y, 5, 0, Math.PI * 2);
        t.fill();
      }
      t.strokeStyle = '#cdbb7c';
      t.lineWidth = 7;
      t.beginPath();
      t.arc(c, c, 48, 0, Math.PI * 2);
      t.stroke();
      for (let k = 0; k < 6; k++) {
        const a = (k / 6) * Math.PI * 2;
        t.beginPath();
        t.moveTo(c, c);
        t.lineTo(c + Math.cos(a) * 48, c + Math.sin(a) * 48);
        t.stroke();
      }
      t.fillStyle = '#b9a868';
      t.beginPath();
      t.arc(c, c, 13, 0, Math.PI * 2);
      t.fill();
    },
    false,
  ],
  panel: [
    (t, r) => {
      fill(t, '#e6e6e6');
      const m = 22;
      t.fillStyle = '#d0d0d0';
      t.fillRect(m, m, S - 2 * m, S - 2 * m);
      bevel(t, m - 7, m - 7, S - 2 * m + 14, S - 2 * m + 14, true, 1.2);
      bevel(t, m, m, S - 2 * m, S - 2 * m, false, 1.2);
      grain(t, r, 1500, 0.04);
    },
  ],
  rustic: [
    (t, r) => {
      fill(t, '#d8cebb');
      blotch(t, r, 10, 'rgba(120,100,80,0.08)', 15, 50);
      grain(t, r, 3000, 0.05);
      const rows = 4,
        h = S / rows;
      for (let j = 0; j < rows; j++) {
        t.fillStyle = 'rgba(80,70,55,0.65)';
        t.fillRect(0, j * h, S, 6);
        t.fillStyle = 'rgba(255,255,255,0.35)';
        t.fillRect(0, j * h + 6, S, 2);
        const off = (j % 2) * (S / 4);
        for (let i = 0; i < 3; i++) {
          t.fillStyle = 'rgba(80,70,55,0.5)';
          t.fillRect(off + (i * S) / 2 - 2, j * h, 4, h);
        }
      }
    },
  ],
  awnO: [(t, r) => awning(t, r, '#e0801c', '#f6f1e6')],
  awnR: [(t, r) => awning(t, r, '#b3261e', '#b3261e', '#e3c14f')],
  awnP: [(t, r) => awning(t, r, '#5b2a6b', '#efe2c8')],
  fanlight: [
    (t) => {
      fill(t, '#1e3b2d');
      const cx = S / 2,
        cy = S - 12,
        R = S / 2 - 14;
      const g = t.createLinearGradient(0, cy - R, 0, cy);
      g.addColorStop(0, '#3d4f5c');
      g.addColorStop(1, '#1d262d');
      t.fillStyle = g;
      t.beginPath();
      t.arc(cx, cy, R, Math.PI, Math.PI * 2);
      t.closePath();
      t.fill();
      t.strokeStyle = '#101814';
      t.lineWidth = 4;
      for (let k = 0; k <= 8; k++) {
        const a = Math.PI + (k / 8) * Math.PI;
        t.beginPath();
        t.moveTo(cx, cy);
        t.lineTo(cx + Math.cos(a) * R, cy + Math.sin(a) * R);
        t.stroke();
      }
      t.lineWidth = 5;
      t.beginPath();
      t.arc(cx, cy, 34, Math.PI, Math.PI * 2);
      t.stroke();
      t.lineWidth = 8;
      t.strokeStyle = '#16281f';
      t.beginPath();
      t.arc(cx, cy, R, Math.PI, Math.PI * 2);
      t.stroke();
      t.fillStyle = '#16281f';
      t.fillRect(0, cy, S, 12);
    },
    false,
  ],
  doorPanel: [
    (t, r) => {
      fill(t, '#d4d4d4');
      for (const x of [20, 128]) {
        t.fillStyle = '#c4c4c4';
        t.fillRect(x, 20, 92, 200);
        bevel(t, x, 20, 92, 200, false);
        bevel(t, x + 10, 30, 72, 180, true, 0.8);
      }
      grain(t, r, 1200, 0.03);
    },
    false,
  ],
  black: [
    (t, r) => {
      fill(t, '#161616');
      grain(t, r, 1500, 0.04);
    },
  ],
  white: [
    (t, r) => {
      fill(t, '#f3f3f1');
      grain(t, r, 800, 0.015);
    },
  ],
  brass: [
    (t, r) => {
      const g = t.createLinearGradient(0, 0, 0, S);
      g.addColorStop(0, '#8a6726');
      g.addColorStop(0.5, '#e6c46a');
      g.addColorStop(1, '#8a6726');
      fill(t, g);
      for (let k = 0; k < 150; k++) {
        t.fillStyle = `rgba(255,255,255,${r.range(0.02, 0.08)})`;
        t.fillRect(0, r.next() * S, S, 1);
      }
    },
  ],
  pegboard: [
    (t, r) => {
      fill(t, '#b89c76');
      t.fillStyle = 'rgba(70,55,38,0.6)';
      for (let x = 6; x < S; x += 12) for (let y = 6; y < S; y += 12) t.fillRect(x, y, 2.5, 2.5);
      grain(t, r, 1000, 0.04);
    },
  ],
  // ----- glow row
  light: [
    (t) => {
      fill(t, '#7a7a7a');
      t.fillStyle = '#fffaf0';
      t.fillRect(12, 12, S - 24, S - 24);
      t.fillStyle = 'rgba(200,190,170,0.25)';
      for (let x = 12; x < S - 12; x += 22) t.fillRect(x, 12, 2, S - 24);
    },
    false,
  ],
  tv: [
    (t) => {
      fill(t, '#0e0e0e');
      const g = t.createLinearGradient(0, 10, 0, S - 10);
      g.addColorStop(0, '#2a6fd0');
      g.addColorStop(1, '#0b2c63');
      t.fillStyle = g;
      t.fillRect(10, 10, S - 20, S - 20);
      t.fillStyle = '#26282c';
      t.beginPath();
      t.moveTo(112, 130);
      t.lineTo(188, 130);
      t.lineTo(206, S - 10);
      t.lineTo(94, S - 10);
      t.fill();
      t.fillStyle = '#f0f0f0';
      t.beginPath();
      t.moveTo(140, 130);
      t.lineTo(160, 130);
      t.lineTo(150, 160);
      t.fill();
      t.fillStyle = '#e0b896';
      t.beginPath();
      t.arc(150, 100, 24, 0, Math.PI * 2);
      t.fill();
      t.fillStyle = '#3b2a20';
      t.beginPath();
      t.arc(150, 92, 25, Math.PI, Math.PI * 2);
      t.fill();
      t.fillStyle = '#d32f2f';
      t.fillRect(10, 172, S - 20, 26);
      t.fillStyle = '#ffffff';
      t.fillRect(20, 180, 120, 5);
      t.fillRect(20, 189, 80, 3);
      t.fillRect(18, 20, 44, 22);
      t.fillStyle = '#d32f2f';
      t.font = 'bold 15px Arial';
      t.fillText('INFO', 22, 37);
    },
    false,
  ],
  fridge: [
    (t, r) => {
      fill(t, '#6f757b');
      const g = t.createLinearGradient(0, 0, 0, S);
      g.addColorStop(0, '#f4f9ff');
      g.addColorStop(1, '#d9e6f2');
      t.fillStyle = g;
      t.fillRect(14, 12, S - 28, S - 24);
      const lv = 4,
        h = (S - 24) / lv;
      for (let L = 0; L < lv; L++) {
        const base = 12 + (L + 1) * h - 4;
        let x = 18;
        while (x < S - 30) {
          const w = r.range(12, 20),
            hh = r.range(h * 0.5, h * 0.85);
          t.fillStyle = jit(r.pick(PAL), r, 0.1);
          t.fillRect(x, base - hh, w - 3, hh);
          t.fillStyle = 'rgba(255,255,255,0.5)';
          t.fillRect(x + 2, base - hh * 0.6, w - 7, hh * 0.18);
          x += w;
        }
        t.fillStyle = '#8796a4';
        t.fillRect(14, base, S - 28, 4);
      }
      t.fillStyle = '#c9ced3';
      t.fillRect(S - 26, 40, 6, S - 80);
      t.fillStyle = 'rgba(255,255,255,0.16)';
      t.beginPath();
      t.moveTo(30, 12);
      t.lineTo(90, 12);
      t.lineTo(30, S - 12);
      t.lineTo(14, S - 12);
      t.fill();
    },
    false,
  ],
  monitor: [
    (t) => {
      fill(t, '#121212');
      t.fillStyle = '#2d6fb8';
      t.fillRect(12, 12, S - 24, S - 24);
      t.fillStyle = '#173f6b';
      t.fillRect(12, 12, S - 24, 26);
      t.fillStyle = 'rgba(255,255,255,0.85)';
      for (let k = 0; k < 7; k++) t.fillRect(24, 52 + k * 16, 70 + ((k * 37) % 80), 5);
      t.fillStyle = '#ffd54f';
      for (let k = 0; k < 5; k++) t.fillRect(150 + k * 14, 200 - ((k * 23) % 70) - 30, 9, ((k * 23) % 70) + 30);
    },
    false,
  ],
  atm: [
    (t, r) => {
      fill(t, '#7e848a');
      for (let k = 0; k < 120; k++) {
        t.fillStyle = `rgba(255,255,255,${r.range(0.02, 0.07)})`;
        t.fillRect(0, r.next() * S, S, 1);
      }
      t.fillStyle = '#1d5b3a';
      t.fillRect(0, 0, S, 26);
      t.fillStyle = '#e3c46b';
      t.font = 'bold 18px Arial';
      t.textAlign = 'center';
      t.fillText('RETRAIT 24/24', S / 2, 19);
      t.fillStyle = '#222';
      t.fillRect(36, 36, 168, 92);
      t.fillStyle = '#3a86e0';
      t.fillRect(42, 42, 156, 80);
      t.fillStyle = '#ffffff';
      for (let k = 0; k < 4; k++) t.fillRect(56, 56 + k * 16, 70 + k * 12, 5);
      for (let i = 0; i < 3; i++)
        for (let j = 0; j < 4; j++) {
          t.fillStyle = '#4e5459';
          t.fillRect(60 + i * 26, 142 + j * 20, 22, 16);
          t.fillStyle = 'rgba(255,255,255,0.25)';
          t.fillRect(60 + i * 26, 142 + j * 20, 22, 2);
        }
      t.fillStyle = '#111';
      t.fillRect(160, 150, 48, 8);
      t.fillRect(50, 226, 140, 8);
      t.fillStyle = '#39ff6a';
      t.fillRect(212, 150, 6, 8);
    },
    false,
  ],
  shade: [
    (t, r) => {
      fill(t, '#ffe3b2');
      grain(t, r, 3000, 0.05);
      t.fillStyle = 'rgba(0,0,0,0.06)';
      for (let x = 0; x < S; x += 3) t.fillRect(x, 0, 1, S);
    },
  ],
  niche: [
    (t) => {
      const g = t.createRadialGradient(S / 2, S * 0.4, 10, S / 2, S / 2, S * 0.7);
      g.addColorStop(0, '#fff6e4');
      g.addColorStop(1, '#a37a52');
      fill(t, g);
      t.fillStyle = '#2b1838';
      t.fillRect(104, 70, 32, 60);
      t.beginPath();
      t.moveTo(58, S);
      t.lineTo(182, S);
      t.lineTo(160, 126);
      t.lineTo(80, 126);
      t.fill();
      for (let a = 0.12; a <= 0.88; a += 0.04) {
        t.fillStyle = '#e8c35e';
        t.beginPath();
        t.arc(120 + Math.cos(a * Math.PI) * 34, 112 + Math.sin(a * Math.PI) * 34, 2.6, 0, Math.PI * 2);
        t.fill();
      }
      t.fillStyle = '#d81b60';
      t.beginPath();
      t.arc(120, 154, 7, 0, Math.PI * 2);
      t.fill();
      t.fillStyle = '#ffffff';
      t.fillRect(118, 150, 3, 3);
    },
    false,
  ],
  neon: [
    (t) => {
      fill(t, '#0b0b0d');
      t.save();
      t.scale(1, 3); // drawn for a 3:1 quad
      t.font = 'bold 50px Arial';
      t.textAlign = 'center';
      t.textBaseline = 'middle';
      t.shadowColor = '#ff2a6d';
      t.shadowBlur = 10;
      t.fillStyle = '#ff5c8a';
      t.fillText('OUVERT', S / 2, 40);
      t.shadowBlur = 0;
      t.lineWidth = 1.5;
      t.strokeStyle = '#fff0f4';
      t.strokeText('OUVERT', S / 2, 40);
      t.restore();
    },
    false,
  ],
  // ---- casino
  felt: [
    (t, r) => {
      fill(t, '#0f5a32');
      blotch(t, r, 10, 'rgba(0,0,0,0.07)', 30, 80);
      blotch(t, r, 6, 'rgba(120,255,170,0.04)', 30, 70);
      grain(t, r, 6000, 0.035);
    },
  ],
  wheel: [
    (t) => {
      fill(t, '#0f5a32');
      const c = S / 2,
        n = 37;
      const disc = (rad: number, col: string | CanvasGradient) => {
        t.fillStyle = col;
        t.beginPath();
        t.arc(c, c, rad, 0, Math.PI * 2);
        t.fill();
      };
      disc(119, '#2e1608');
      disc(110, '#7a4520');
      disc(101, '#24120a');
      for (let i = 0; i < n; i++) {
        const a0 = (i / n) * Math.PI * 2 - Math.PI / 2,
          a1 = ((i + 1) / n) * Math.PI * 2 - Math.PI / 2;
        t.fillStyle = i === 0 ? '#1f8a3e' : i % 2 ? '#c62828' : '#16181a';
        t.beginPath();
        t.arc(c, c, 97, a0, a1);
        t.arc(c, c, 73, a1, a0, true);
        t.closePath();
        t.fill();
      }
      t.strokeStyle = '#d8b25a';
      t.lineWidth = 1.2;
      t.beginPath();
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2 - Math.PI / 2;
        t.moveTo(c + Math.cos(a) * 73, c + Math.sin(a) * 73);
        t.lineTo(c + Math.cos(a) * 97, c + Math.sin(a) * 97);
      }
      t.stroke();
      const g = t.createRadialGradient(c - 18, c - 18, 4, c, c, 73);
      g.addColorStop(0, '#a87540');
      g.addColorStop(1, '#4a2a12');
      disc(73, g);
      t.strokeStyle = '#e2bf62';
      t.lineWidth = 5;
      t.beginPath();
      for (let k = 0; k < 4; k++) {
        const a = (k * Math.PI) / 2 + 0.4;
        t.moveTo(c, c);
        t.lineTo(c + Math.cos(a) * 48, c + Math.sin(a) * 48);
      }
      t.stroke();
      disc(17, '#e2bf62');
      disc(7, '#fff1c4');
      t.fillStyle = '#ffffff';
      t.beginPath();
      t.arc(c + 86, c - 22, 4.5, 0, Math.PI * 2);
      t.fill();
    },
    false,
  ],
  layout: [
    (t) => {
      fill(t, '#0f5a32');
      t.save();
      t.scale(1, 1.93); // drawn for a 2.7 x 1.4 m top (virtual 240 x 124), canvas bottom = player side
      const RED = new Set([1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36]);
      const cw = 17,
        y0 = 8,
        rh = 22,
        zx = 8 + 12 * cw;
      t.textAlign = 'center';
      t.textBaseline = 'middle';
      t.strokeStyle = 'rgba(255,255,255,0.85)';
      t.lineWidth = 1;
      // zero on the right, next to the wheel
      t.fillStyle = '#1f8a3e';
      t.fillRect(zx, y0, 22, rh * 3);
      t.strokeRect(zx, y0, 22, rh * 3);
      t.font = 'bold 11px Arial';
      t.fillStyle = '#ffffff';
      t.fillText('0', zx + 11, y0 + rh * 1.5);
      for (let c = 0; c < 12; c++)
        for (let row = 0; row < 3; row++) {
          const n = 3 * c + 3 - row,
            x = zx - (c + 1) * cw,
            y = y0 + row * rh;
          t.fillStyle = RED.has(n) ? '#b71c1c' : '#141414';
          t.fillRect(x, y, cw, rh);
          t.strokeRect(x, y, cw, rh);
          t.fillStyle = '#ffffff';
          t.fillText(String(n), x + cw / 2, y + rh / 2 + 1);
        }
      // dozens, then the even-money bets
      t.font = 'bold 8px Arial';
      const dz = ['1er 12', '2e 12', '3e 12'];
      for (let k = 0; k < 3; k++) {
        const x = zx - (k + 1) * 4 * cw;
        t.strokeRect(x, y0 + rh * 3 + 2, 4 * cw, 16);
        t.fillStyle = '#f3e6c0';
        t.fillText(dz[k], x + 2 * cw, y0 + rh * 3 + 10);
      }
      const ev = ['1-18', 'PAIR', '', '', 'IMPAIR', '19-36'];
      for (let k = 0; k < 6; k++) {
        const x = zx - (k + 1) * 2 * cw,
          y = y0 + rh * 3 + 20;
        t.strokeRect(x, y, 2 * cw, 18);
        if (k === 2 || k === 3) {
          t.fillStyle = k === 2 ? '#c62828' : '#111111';
          t.beginPath();
          t.moveTo(x + cw, y + 3);
          t.lineTo(x + cw + 10, y + 9);
          t.lineTo(x + cw, y + 15);
          t.lineTo(x + cw - 10, y + 9);
          t.closePath();
          t.fill();
        } else {
          t.fillStyle = '#f3e6c0';
          t.fillText(ev[k], x + cw, y + 9.5);
        }
      }
      t.restore();
    },
    false,
  ],
  bjTable: [
    (t) => {
      fill(t, '#0f5a32');
      t.save();
      t.scale(1, 2.32); // drawn for a 4.4 x 1.9 m top (virtual 240 x 103), canvas bottom = player side
      const cx = 120,
        cy = -50;
      t.strokeStyle = '#e8c466';
      t.lineWidth = 1.2;
      for (const R of [96, 116]) {
        t.beginPath();
        t.arc(cx, cy, R, Math.PI / 2 - 0.95, Math.PI / 2 + 0.95);
        t.stroke();
      }
      const arcText = (s: string, R: number, px: number, col: string) => {
        t.font = `bold ${px}px Georgia`;
        t.fillStyle = col;
        t.textAlign = 'center';
        t.textBaseline = 'middle';
        let a = Math.PI / 2 + t.measureText(s).width / R / 2;
        for (const ch of s) {
          const w = t.measureText(ch).width;
          a -= w / R / 2;
          t.save();
          t.translate(cx + Math.cos(a) * R, cy + Math.sin(a) * R);
          t.rotate(a - Math.PI / 2);
          t.fillText(ch, 0, 0);
          t.restore();
          a -= w / R / 2;
        }
      };
      arcText('BLACKJACK PAIE 3 POUR 2', 106, 9, '#f3cf6a');
      arcText('LA BANQUE TIRE À 16 ET RESTE À 17', 87, 6, '#e9e3cf');
      arcText('ASSURANCE PAIE 2 POUR 1', 72, 6, '#e9e3cf');
      // betting boxes
      t.lineWidth = 1.5;
      for (let k = -2; k <= 2; k++) {
        const a = Math.PI / 2 + k * 0.28;
        t.beginPath();
        t.arc(cx + Math.cos(a) * 134, cy + Math.sin(a) * 134, 8, 0, Math.PI * 2);
        t.stroke();
      }
      // dealer's chip tray outline
      t.fillStyle = 'rgba(0,0,0,0.3)';
      t.fillRect(84, 0, 72, 12);
      t.restore();
    },
    false,
  ],
  casCarpet: [
    (t, r) => {
      fill(t, '#5e0f1b');
      grain(t, r, 6000, 0.05);
      const h = S / 2;
      wrap9(t, () => {
        for (let i = 0; i < 2; i++)
          for (let j = 0; j < 2; j++) {
            const x = i * h + h / 2,
              y = j * h + h / 2;
            t.strokeStyle = '#c9a24a';
            for (const [R, w] of [
              [54, 3],
              [40, 1.2],
            ]) {
              t.lineWidth = w;
              t.beginPath();
              t.moveTo(x, y - R);
              t.lineTo(x + R, y);
              t.lineTo(x, y + R);
              t.lineTo(x - R, y);
              t.closePath();
              t.stroke();
            }
            t.fillStyle = '#1d6f6a';
            t.beginPath();
            t.arc(x, y, 15, 0, Math.PI * 2);
            t.fill();
            t.fillStyle = '#e0bb5c';
            t.beginPath();
            t.arc(x, y, 6, 0, Math.PI * 2);
            t.fill();
            // small flower where the diamonds meet
            const fx = i * h,
              fy = j * h;
            t.fillStyle = '#1d6f6a';
            for (let k = 0; k < 4; k++) {
              const a = (k * Math.PI) / 2;
              t.beginPath();
              t.arc(fx + Math.cos(a) * 9, fy + Math.sin(a) * 9, 6, 0, Math.PI * 2);
              t.fill();
            }
            t.fillStyle = '#e0bb5c';
            t.beginPath();
            t.arc(fx, fy, 4, 0, Math.PI * 2);
            t.fill();
          }
      });
      blotch(t, r, 8, 'rgba(0,0,0,0.08)', 30, 80);
    },
  ],
  // ---- casino glow cells
  reels: [
    (t) => {
      fill(t, '#160a0c');
      const g = t.createLinearGradient(0, 6, 0, 46);
      g.addColorStop(0, '#e0303f');
      g.addColorStop(1, '#7a0d18');
      t.fillStyle = g;
      t.fillRect(8, 6, S - 16, 40);
      t.textAlign = 'center';
      t.textBaseline = 'middle';
      t.font = 'bold 30px Georgia';
      t.shadowColor = '#ffd34d';
      t.shadowBlur = 10;
      t.fillStyle = '#ffe27a';
      t.fillText('JACKPOT', S / 2, 27);
      t.shadowBlur = 0;
      const seven = (x: number, y: number) => {
        t.font = 'bold 34px Georgia';
        t.fillStyle = '#d0101e';
        t.fillText('7', x, y + 1);
      };
      const bar = (x: number, y: number) => {
        t.fillStyle = '#111111';
        t.fillRect(x - 24, y - 11, 48, 22);
        t.font = 'bold 15px Arial';
        t.fillStyle = '#ffffff';
        t.fillText('BAR', x, y + 1);
      };
      const cherry = (x: number, y: number) => {
        t.strokeStyle = '#2e7d32';
        t.lineWidth = 2.5;
        t.beginPath();
        t.moveTo(x - 9, y + 4);
        t.quadraticCurveTo(x - 4, y - 12, x + 6, y - 16);
        t.moveTo(x + 8, y + 6);
        t.quadraticCurveTo(x + 8, y - 8, x + 6, y - 16);
        t.stroke();
        t.fillStyle = '#c4161c';
        for (const [px, py] of [
          [x - 9, y + 8],
          [x + 8, y + 10],
        ]) {
          t.beginPath();
          t.arc(px, py, 8, 0, Math.PI * 2);
          t.fill();
        }
        t.fillStyle = 'rgba(255,255,255,0.7)';
        t.fillRect(x - 12, y + 3, 3, 3);
        t.fillRect(x + 5, y + 5, 3, 3);
      };
      const reels = [
        [cherry, seven, bar],
        [bar, seven, cherry],
        [cherry, seven, bar],
      ];
      for (let i = 0; i < 3; i++) {
        const x = 14 + i * 74;
        const rg = t.createLinearGradient(0, 58, 0, 200);
        rg.addColorStop(0, '#8d8d8d');
        rg.addColorStop(0.25, '#ffffff');
        rg.addColorStop(0.75, '#ffffff');
        rg.addColorStop(1, '#8d8d8d');
        t.fillStyle = rg;
        t.fillRect(x, 58, 64, 142);
        for (let k = 0; k < 3; k++) reels[i][k](x + 32, 82 + k * 47);
        t.strokeStyle = '#c9a24a';
        t.lineWidth = 3;
        t.strokeRect(x, 58, 64, 142);
      }
      t.fillStyle = 'rgba(255,40,40,0.85)';
      t.fillRect(8, 128, S - 16, 3);
      t.fillStyle = '#050505';
      t.fillRect(40, 210, 160, 24);
      t.font = 'bold 17px monospace';
      t.fillStyle = '#ff9a1f';
      t.fillText('CRÉDIT 0500', S / 2, 223);
    },
    false,
  ],
  casNeon: [
    (t) => {
      fill(t, '#14060a');
      t.save();
      t.scale(1, 240 / 338); // drawn for a 1.1 x 1.55 m blade sign (virtual 240 x 338)
      t.strokeStyle = '#f3cf6a';
      t.lineWidth = 5;
      t.shadowColor = '#ffcf4a';
      t.shadowBlur = 12;
      t.strokeRect(10, 10, 220, 318);
      t.shadowBlur = 0;
      t.fillStyle = '#fff3c4';
      for (let x = 24; x <= 216; x += 24)
        for (const y of [10, 328]) {
          t.beginPath();
          t.arc(x, y, 4, 0, Math.PI * 2);
          t.fill();
        }
      for (let y = 36; y <= 304; y += 26.8)
        for (const x of [10, 230]) {
          t.beginPath();
          t.arc(x, y, 4, 0, Math.PI * 2);
          t.fill();
        }
      t.font = 'bold 48px Georgia';
      t.textAlign = 'center';
      t.textBaseline = 'middle';
      const L = 'CASINO';
      for (let i = 0; i < L.length; i++) {
        const y = 42 + i * 51;
        t.shadowColor = '#ff1a3c';
        t.shadowBlur = 16;
        t.fillStyle = '#ff3b55';
        t.fillText(L[i], 120, y);
        t.shadowBlur = 0;
        t.lineWidth = 1.6;
        t.strokeStyle = '#ffe6ea';
        t.strokeText(L[i], 120, y);
      }
      t.restore();
    },
    false,
  ],
  bulbs: [
    (t) => {
      fill(t, '#3a2a0e');
      for (let i = 0; i < 4; i++)
        for (let j = 0; j < 4; j++) {
          const x = 30 + i * 60,
            y = 30 + j * 60;
          t.fillStyle = '#20180a';
          t.beginPath();
          t.arc(x, y, 22, 0, Math.PI * 2);
          t.fill();
          const g = t.createRadialGradient(x - 4, y - 4, 2, x, y, 18);
          g.addColorStop(0, '#ffffff');
          g.addColorStop(0.45, '#ffe9a6');
          g.addColorStop(1, '#f0a83a');
          t.fillStyle = g;
          t.beginPath();
          t.arc(x, y, 18, 0, Math.PI * 2);
          t.fill();
        }
    },
  ],
  crystal: [
    (t, r) => {
      for (let x = 0; x < S; x += 20) {
        const g = t.createLinearGradient(x, 0, x + 20, 0);
        g.addColorStop(0, '#eef4ff');
        g.addColorStop(0.5, '#9fb0c6');
        g.addColorStop(1, '#f8fbff');
        t.fillStyle = g;
        t.fillRect(x, 0, 20, S);
      }
      t.fillStyle = 'rgba(255,236,190,0.55)';
      for (let y = 0; y < S; y += 40) t.fillRect(0, y, S, 3);
      for (let k = 0; k < 140; k++) {
        const x = r.next() * S,
          y = r.next() * S,
          s = r.range(1.5, 4);
        t.fillStyle = r.next() < 0.7 ? '#ffffff' : '#ffe2a0';
        t.beginPath();
        t.moveTo(x, y - s * 2);
        t.lineTo(x + s * 0.5, y);
        t.lineTo(x, y + s * 2);
        t.lineTo(x - s * 0.5, y);
        t.fill();
        t.beginPath();
        t.moveTo(x - s * 2, y);
        t.lineTo(x, y + s * 0.5);
        t.lineTo(x + s * 2, y);
        t.lineTo(x, y - s * 0.5);
        t.fill();
      }
    },
  ],
  bottles: [
    (t, r) => {
      const GL = ['#2e7d32', '#6d4c1d', '#b0bec5', '#8d1b1b', '#c9a227', '#1b3d6d', '#e0e0e0'];
      shelves(t, 3, '#ffcf8a', '#3a2414', (x, base, room) => {
        const w = r.int(11, 17),
          h = room * r.range(0.62, 0.95),
          neck = h * r.range(0.3, 0.42),
          body = h - neck;
        t.fillStyle = r.pick(GL);
        t.fillRect(x, base - body, w, body);
        t.fillRect(x + w * 0.32, base - h, w * 0.36, neck + 1);
        t.fillStyle = 'rgba(255,255,255,0.35)';
        t.fillRect(x + 2, base - body + 3, 2, body - 6);
        if (r.next() < 0.6) {
          t.fillStyle = '#f4ead2';
          t.fillRect(x + 1, base - body * 0.6, w - 2, body * 0.28);
        }
        return w + r.int(3, 7);
      });
    },
  ],
};

function hashStr(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0) % 100000;
}

function drawAtlas(): HTMLCanvasElement {
  const cvs = document.createElement('canvas');
  cvs.width = cvs.height = AT;
  const g = cvs.getContext('2d')!;
  g.fillStyle = '#808080';
  g.fillRect(0, 0, AT, AT);
  const tc = document.createElement('canvas');
  tc.width = tc.height = S;
  const t = tc.getContext('2d')!;
  for (const name of Object.keys(DRAW) as CellName[]) {
    const [fn, wrap] = DRAW[name]!;
    t.setTransform(1, 0, 0, 1, 0, 0);
    t.globalAlpha = 1;
    t.shadowBlur = 0;
    t.textAlign = 'left';
    t.textBaseline = 'alphabetic';
    t.clearRect(0, 0, S, S);
    fn(t, new Rng(hashStr(name) + 1));
    const [col, row] = K[name];
    const x = col * CELL + GUT,
      y = row * CELL + GUT;
    g.save();
    g.beginPath();
    g.rect(col * CELL, row * CELL, CELL, CELL);
    g.clip();
    if (wrap !== false) {
      for (const ox of [-S, 0, S]) for (const oy of [-S, 0, S]) g.drawImage(tc, x + ox, y + oy);
    } else {
      g.drawImage(tc, x, y);
      g.drawImage(tc, 0, 0, 1, S, x - GUT, y, GUT, S);
      g.drawImage(tc, S - 1, 0, 1, S, x + S, y, GUT, S);
      g.drawImage(tc, 0, 0, S, 1, x, y - GUT, S, GUT);
      g.drawImage(tc, 0, S - 1, S, 1, x, y + S, S, GUT);
      g.drawImage(tc, 0, 0, 1, 1, x - GUT, y - GUT, GUT, GUT);
      g.drawImage(tc, S - 1, 0, 1, 1, x + S, y - GUT, GUT, GUT);
      g.drawImage(tc, 0, S - 1, 1, 1, x - GUT, y + S, GUT, GUT);
      g.drawImage(tc, S - 1, S - 1, 1, 1, x + S, y + S, GUT, GUT);
    }
    g.restore();
  }
  return cvs;
}

function spacedText(g: Ctx, text: string, cx: number, cy: number, sp: number) {
  const chars = [...text];
  const ws = chars.map((ch) => g.measureText(ch).width);
  const total = ws.reduce((a, b) => a + b, 0) + sp * (chars.length - 1);
  let x = cx - total / 2;
  g.textAlign = 'left';
  for (let i = 0; i < chars.length; i++) {
    g.fillText(chars[i], x, cy);
    x += ws[i] + sp;
  }
  return total;
}
function fitFont(g: Ctx, text: string, font: (px: number) => string, start: number, maxW: number, sp: number) {
  const chars = [...text];
  let px = start;
  for (; px > 18; px -= 2) {
    g.font = font(px);
    const w = chars.reduce((a, ch) => a + g.measureText(ch).width, 0) + sp * (chars.length - 1);
    if (w <= maxW) break;
  }
  return px;
}

interface SignStyle {
  bg: string;
  fg: string;
  font: (px: number) => string;
  line?: string;
  sp: number;
}
const SIGN_STYLE: Record<PlaceKind, SignStyle> = {
  shop: { bg: '#d8741a', fg: '#fffaf0', font: (px) => `900 ${px}px "Arial Black", Arial, sans-serif`, sp: 10, line: '#ffe0b8' },
  tabac: { bg: '#9e2219', fg: '#ffd34d', font: (px) => `bold ${px}px Georgia, serif`, sp: 8, line: '#ffd34d' },
  bijou: { bg: '#3b1f45', fg: '#e6c36a', font: (px) => `italic bold ${px}px Georgia, serif`, sp: 14, line: '#e6c36a' },
  bank: { bg: '#163a2a', fg: '#e3c46b', font: (px) => `bold ${px}px Georgia, "Times New Roman", serif`, sp: 12, line: '#e3c46b' },
  gun: { bg: '#23292e', fg: '#eceff1', font: (px) => `bold ${px}px Impact, "Arial Black", sans-serif`, sp: 16, line: '#b71c1c' },
  apt: { bg: '#b8933a', fg: '#2b2111', font: (px) => `bold ${px}px Georgia, serif`, sp: 18 },
  casino: { bg: '#6d0f1a', fg: '#f3cf6a', font: (px) => `bold ${px}px Georgia, "Times New Roman", serif`, sp: 14, line: '#f3cf6a' },
};

function drawSigns(places: Place[]): HTMLCanvasElement {
  const cvs = document.createElement('canvas');
  cvs.width = 1024;
  cvs.height = SG_H;
  const g = cvs.getContext('2d')!;
  const W = 1024,
    H = 128;
  for (const p of places) {
    g.save();
    g.translate(0, Math.min(p.i, SIGN_ROWS - 1) * H);
    g.textBaseline = 'middle';
    const s = SIGN_STYLE[p.kind];
    if (p.kind === 'apt') {
      const gr = g.createLinearGradient(0, 0, 0, H);
      gr.addColorStop(0, '#e8c875');
      gr.addColorStop(0.5, '#b8933a');
      gr.addColorStop(1, '#7e6224');
      g.fillStyle = gr;
    } else if (p.kind === 'casino') {
      const gr = g.createLinearGradient(0, 0, 0, H);
      gr.addColorStop(0, '#9c1a28');
      gr.addColorStop(0.5, s.bg);
      gr.addColorStop(1, '#3e0810');
      g.fillStyle = gr;
    } else g.fillStyle = s.bg;
    g.fillRect(0, 0, W, H);
    if (s.line) {
      g.strokeStyle = s.line;
      g.lineWidth = 3;
      g.strokeRect(12, 10, W - 24, H - 20);
    } else {
      g.strokeStyle = 'rgba(60,40,10,0.7)';
      g.lineWidth = 4;
      g.strokeRect(6, 6, W - 12, H - 12);
      for (const [x, y] of [
        [22, 22],
        [W - 22, 22],
        [22, H - 22],
        [W - 22, H - 22],
      ]) {
        g.fillStyle = '#6b5420';
        g.beginPath();
        g.arc(x, y, 6, 0, Math.PI * 2);
        g.fill();
      }
    }
    fitFont(g, p.sign, s.font, 84, W - 120, s.sp);
    g.fillStyle = 'rgba(0,0,0,0.45)';
    spacedText(g, p.sign, W / 2 + 3, H / 2 + 5, s.sp);
    g.fillStyle = s.fg;
    spacedText(g, p.sign, W / 2, H / 2 + 2, s.sp);
    g.restore();
  }
  // carotte (tabac): drawn squashed 2:1 because its quad is about twice as tall as wide
  g.save();
  g.translate(0, MISC_Y);
  g.scale(1, 0.5);
  g.fillStyle = '#7a1610';
  g.beginPath();
  g.moveTo(64, 2);
  g.lineTo(126, 128);
  g.lineTo(64, 254);
  g.lineTo(2, 128);
  g.closePath();
  g.fill();
  g.fillStyle = '#c62f24';
  g.beginPath();
  g.moveTo(64, 14);
  g.lineTo(114, 128);
  g.lineTo(64, 242);
  g.lineTo(14, 128);
  g.closePath();
  g.fill();
  g.fillStyle = '#ffffff';
  g.font = 'bold 30px Arial';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  [...'TABAC'].forEach((ch, i) => g.fillText(ch, 64, 72 + i * 28));
  g.restore();
  // blue enamel house number
  g.save();
  g.translate(512, MISC_Y);
  g.fillStyle = '#f4f4f4';
  g.fillRect(4, 14, 120, 100);
  g.fillStyle = '#1d3f8f';
  g.fillRect(10, 20, 108, 88);
  g.strokeStyle = '#f4f4f4';
  g.lineWidth = 3;
  g.strokeRect(16, 26, 96, 76);
  g.fillStyle = '#ffffff';
  g.font = 'bold 54px Arial';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText('12', 64, 66);
  g.restore();
  return cvs;
}

// =============================================================================================
// Geometry helpers in the place frame (u along the street, d into the room, y up)
type V3 = [number, number, number];
const TMP = new THREE.Color();

/** Quad with per-vertex UVs; winding is fixed so that the face looks along n. Optional per-vertex shade k. */
function quadUV(b: GeoBuf, P: V3[], UV: [number, number][], n: V3, k?: number[]) {
  let ax = 0,
    ay = 0,
    az = 0;
  for (let i = 0; i < 4; i++) {
    const a = P[i],
      c = P[(i + 1) % 4];
    ax += (a[1] - c[1]) * (a[2] + c[2]);
    ay += (a[2] - c[2]) * (a[0] + c[0]);
    az += (a[0] - c[0]) * (a[1] + c[1]);
  }
  const ord = ax * n[0] + ay * n[1] + az * n[2] < 0 ? [1, 0, 3, 2] : [0, 1, 2, 3];
  const [p0, p1, p2, p3] = ord.map((i) => P[i]);
  b.quad(p0[0], p0[1], p0[2], p1[0], p1[1], p1[2], p2[0], p2[1], p2[2], p3[0], p3[1], p3[2], 0, 0, 1, 1, n[0], n[1], n[2]);
  const base = b.nv - 4;
  ord.forEach((i, j) => {
    b.uv[(base + j) * 2] = UV[i][0];
    b.uv[(base + j) * 2 + 1] = UV[i][1];
    if (k) for (let c = 0; c < 3; c++) b.col[(base + j) * 3 + c] *= k[i];
  });
}

/** [start, end, cell fraction start, cell fraction end] pieces of [a, b] for a texture repeating every t from o (t 0 = stretch). */
function spans(a: number, b: number, t: number, o: number): [number, number, number, number][] {
  if (!(t > 0)) return [[a, b, 0, 1]];
  const out: [number, number, number, number][] = [];
  let s = a,
    guard = 0;
  while (s < b - 1e-6 && guard++ < 400) {
    const k = Math.floor((s - o) / t + 1e-6);
    const e = Math.min(b, o + (k + 1) * t);
    out.push([s, e, Math.max(0, (s - o) / t - k), Math.min(1, (e - o) / t - k)]);
    s = e;
  }
  return out;
}

interface Face {
  c: Cell;
  tw?: number;
  th?: number;
}
interface BoxOpt {
  /** tiling (m) of the default faces; 0 = stretch the cell on each face */
  t?: number;
  top?: Face | false;
  bottom?: Face | boolean;
  u0?: Face | false;
  u1?: Face | false;
  d0?: Face | false;
  d1?: Face | false;
}
interface VOpt {
  tw?: number;
  th?: number;
  /** tile from the face's own corner instead of world-continuous coordinates */
  loc?: boolean;
  /** vertical shading */
  ky?: (y: number) => number;
}
interface Solid {
  u0: number;
  u1: number;
  d0: number;
  d1: number;
  y0: number;
  y1: number;
  m: Mat;
}

/** Room builder: geometry in the local frame of a place, written into a GeoBuf in world space. */
class RB {
  solids: Solid[] = [];
  constructor(
    public p: Place,
    public b: GeoBuf,
  ) {}
  P(u: number, y: number, d: number): V3 {
    const p = this.p;
    return [p.ox + u * p.ux + d * p.fx, y, p.oz + u * p.uz + d * p.fz];
  }
  col(c: string | number | THREE.Color, k = 1) {
    if (typeof c === 'number') this.b.color(c * k, c * k, c * k);
    else {
      if (typeof c === 'string') TMP.set(c);
      else TMP.copy(c);
      this.b.color(TMP.r * k, TMP.g * k, TMP.b * k);
    }
    return this;
  }
  solid(u0: number, u1: number, d0: number, d1: number, y0: number, y1: number, m: Mat = Mat.Wood) {
    this.solids.push({ u0, u1, d0, d1, y0, y1, m });
  }
  /** vertical rectangle from local (ua,da) to (ub,db), facing local normal (nu,nd); never mirrored */
  vr(ua: number, da: number, ub: number, db: number, ya: number, yb: number, nu: number, nd: number, c: Cell, o: VOpt = {}) {
    const p = this.p;
    let nx = nu * p.ux + nd * p.fx,
      nz = nu * p.uz + nd * p.fz;
    const nl = Math.hypot(nx, nz) || 1;
    nx /= nl;
    nz /= nl;
    const rx = nz,
      rz = -nx;
    let A = this.P(ua, 0, da),
      B = this.P(ub, 0, db);
    if ((B[0] - A[0]) * rx + (B[2] - A[2]) * rz < 0) [A, B] = [B, A];
    const sa = A[0] * rx + A[2] * rz,
      sb = B[0] * rx + B[2] * rz,
      L = sb - sa;
    if (L < 1e-5 || yb - ya < 1e-5) return this;
    const ky = o.ky;
    for (const [s0, s1, f0, f1] of spans(sa, sb, o.tw ?? 0, o.loc ? sa : 0)) {
      const t0 = (s0 - sa) / L,
        t1 = (s1 - sa) / L;
      const x0 = A[0] + (B[0] - A[0]) * t0,
        z0 = A[2] + (B[2] - A[2]) * t0;
      const x1 = A[0] + (B[0] - A[0]) * t1,
        z1 = A[2] + (B[2] - A[2]) * t1;
      for (const [y0, y1, g0, g1] of spans(ya, yb, o.th ?? 0, o.loc ? ya : 0)) {
        const k = ky ? [ky(y0), ky(y0), ky(y1), ky(y1)] : undefined;
        quadUV(
          this.b,
          [
            [x0, y0, z0],
            [x1, y0, z1],
            [x1, y1, z1],
            [x0, y1, z0],
          ],
          [
            [cu(c, f0), cv(c, g0)],
            [cu(c, f1), cv(c, g0)],
            [cu(c, f1), cv(c, g1)],
            [cu(c, f0), cv(c, g1)],
          ],
          [nx, 0, nz],
          k,
        );
      }
    }
    return this;
  }
  /** horizontal rectangle (local axis-aligned) facing up or down */
  hr(ua: number, ub: number, da: number, db: number, y: number, up: boolean, c: Cell, tu = 0, td = 0, loc = false) {
    for (const [u0, u1, f0, f1] of spans(ua, ub, tu, loc ? ua : 0))
      for (const [d0, d1, g0, g1] of spans(da, db, td, loc ? da : 0))
        quadUV(
          this.b,
          [this.P(u0, y, d0), this.P(u1, y, d0), this.P(u1, y, d1), this.P(u0, y, d1)],
          [
            [cu(c, f0), cv(c, g0)],
            [cu(c, f1), cv(c, g0)],
            [cu(c, f1), cv(c, g1)],
            [cu(c, f0), cv(c, g1)],
          ],
          [0, up ? 1 : -1, 0],
        );
    return this;
  }
  /** sloped strip along u, from (yA,dA) to (yB,dB) */
  slope(ua: number, ub: number, yA: number, dA: number, yB: number, dB: number, c: Cell, tw: number, up: boolean) {
    for (const [u0, u1, f0, f1] of spans(ua, ub, tw, 0)) {
      const P = [this.P(u0, yB, dB), this.P(u1, yB, dB), this.P(u1, yA, dA), this.P(u0, yA, dA)];
      const e1 = [P[1][0] - P[0][0], P[1][1] - P[0][1], P[1][2] - P[0][2]];
      const e2 = [P[3][0] - P[0][0], P[3][1] - P[0][1], P[3][2] - P[0][2]];
      let n: V3 = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
      const l = Math.hypot(n[0], n[1], n[2]) || 1;
      n = [n[0] / l, n[1] / l, n[2] / l];
      if (n[1] > 0 !== up) n = [-n[0], -n[1], -n[2]];
      quadUV(
        this.b,
        P,
        [
          [cu(c, f0), c.v0],
          [cu(c, f1), c.v0],
          [cu(c, f1), c.v1],
          [cu(c, f0), c.v1],
        ],
        n,
      );
    }
    return this;
  }
  /** local axis-aligned box; faces tile from their own corner */
  box(u0: number, u1: number, d0: number, d1: number, y0: number, y1: number, c: Cell, o: BoxOpt = {}) {
    const t = o.t ?? 1;
    const def: Face = { c, tw: t, th: t };
    const fl = this.p.y0;
    const ky = y0 < fl + 0.05 ? (y: number) => 0.72 + 0.28 * Math.min(1, Math.max(0, (y - fl) / 0.5)) : undefined;
    const side = (f: Face | false | undefined, a: [number, number, number, number], nu: number, nd: number) => {
      if (f === false) return;
      const F = f ?? def;
      this.vr(a[0], a[1], a[2], a[3], y0, y1, nu, nd, F.c, { tw: F.tw ?? 0, th: F.th ?? 0, loc: true, ky });
    };
    side(o.u0, [u0, d0, u0, d1], -1, 0);
    side(o.u1, [u1, d0, u1, d1], 1, 0);
    side(o.d0, [u0, d0, u1, d0], 0, -1);
    side(o.d1, [u0, d1, u1, d1], 0, 1);
    if (o.top !== false) {
      const F = o.top ?? def;
      this.hr(u0, u1, d0, d1, y1, true, F.c, F.tw ?? 0, F.th ?? 0, true);
    }
    if (o.bottom) {
      const F = o.bottom === true ? def : o.bottom;
      this.hr(u0, u1, d0, d1, y0, false, F.c, F.tw ?? 0, F.th ?? 0, true);
    }
    return this;
  }
  /** emissive ceiling panel */
  lamp(u: number, d: number, hu: number, hd: number) {
    this.col(1).hr(u - hu, u + hu, d - hd, d + hd, this.p.y0 + this.p.H - 0.012, false, C.light);
  }
}

/** Raw axis-aligned box (for the vault door, built in its own frame). */
function abox(b: GeoBuf, x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, c: Cell) {
  const uv: [number, number][] = [
    [c.u0, c.v0],
    [c.u1, c.v0],
    [c.u1, c.v1],
    [c.u0, c.v1],
  ];
  quadUV(b, [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0]], uv, [0, 0, -1]);
  quadUV(b, [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], uv, [0, 0, 1]);
  quadUV(b, [[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]], uv, [-1, 0, 0]);
  quadUV(b, [[x1, y0, z0], [x1, y0, z1], [x1, y1, z1], [x1, y1, z0]], uv, [1, 0, 0]);
  quadUV(b, [[x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1]], uv, [0, 1, 0]);
  quadUV(b, [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]], uv, [0, -1, 0]);
}

// =============================================================================================
// Room layout
interface Hole {
  u0: number;
  u1: number;
  y0: number;
  y1: number;
}
function placeHoles(p: Place): { door: Hole; win: Hole[] } {
  const y0 = p.y0,
    hw = p.W / 2;
  const door = { u0: -p.door, u1: p.door, y0, y1: y0 + DOOR_H };
  const mk = (pairs: number[][], ya: number, yb: number) => pairs.map(([a, b]) => ({ u0: a, u1: b, y0: y0 + ya, y1: y0 + yb }));
  let win: Hole[];
  if (p.kind === 'bank')
    win = mk(
      [
        [-5.2, -4.0],
        [-3.2, -2.0],
        [2.0, 3.2],
      ],
      0.9,
      3.0,
    );
  else if (p.kind === 'apt')
    win = mk(
      [
        [-3.2, -2.2],
        [2.2, 3.2],
      ],
      1.1,
      2.7,
    );
  else if (p.kind === 'casino')
    win = mk(
      [
        [-6.8, -2.8],
        [2.8, 6.8],
      ],
      0.7,
      2.7,
    );
  else
    win = mk(
      [
        [-hw + 0.4, -p.door - 0.5],
        [p.door + 0.5, hw - 0.4],
      ],
      0.6,
      2.9,
    );
  return { door, win };
}

/** Vertical strips of [ua,ub] split at hole edges, each with the holes covering it. */
function strips(ua: number, ub: number, holes: Hole[]) {
  const xs = [ua, ub];
  for (const h of holes) for (const x of [h.u0, h.u1]) if (x > ua && x < ub) xs.push(x);
  xs.sort((a, b) => a - b);
  const out: { a: number; b: number; hs: Hole[] }[] = [];
  for (let i = 0; i + 1 < xs.length; i++) {
    if (xs[i + 1] - xs[i] < 1e-4) continue;
    const m = (xs[i] + xs[i + 1]) / 2;
    out.push({ a: xs[i], b: xs[i + 1], hs: holes.filter((h) => h.u0 < m && h.u1 > m).sort((p, q) => p.y0 - q.y0) });
  }
  return out;
}
/** Solid rectangles [u0,u1,y0,y1] of a wall with rectangular holes. */
function holeRects(ua: number, ub: number, ya: number, yb: number, holes: Hole[]) {
  const out: [number, number, number, number][] = [];
  for (const s of strips(ua, ub, holes)) {
    let y = ya;
    for (const h of s.hs) {
      if (h.y0 > y + 1e-4) out.push([s.a, s.b, y, Math.min(h.y0, yb)]);
      y = Math.max(y, h.y1);
    }
    if (y < yb - 1e-4) out.push([s.a, s.b, y, yb]);
  }
  return out;
}

interface Style {
  floor: Cell;
  ft: number;
  ceil: Cell;
  ct: number;
  wall: Cell;
  wt: number;
  wallTint: string;
  low?: Cell;
  lowTint?: string;
  lowH?: number;
  lights: [number, number, number, number][];
}
const grid2 = (us: number[], ds: number[], hu: number, hd: number) => us.flatMap((u) => ds.map((d) => [u, d, hu, hd] as [number, number, number, number]));
const STY: Record<PlaceKind, Style> = {
  shop: { floor: C.checker, ft: 2.4, ceil: C.ceilTile, ct: 1.2, wall: C.paint, wt: 2, wallTint: '#f1ede4', lights: grid2([-2, 2], [1.9, 4.4, 6.9], 0.6, 0.3) },
  tabac: {
    floor: C.cement, ft: 0.8, ceil: C.plasterC, ct: 2, wall: C.paint, wt: 2, wallTint: '#eedcb8',
    low: C.wainscot, lowTint: '#ffffff', lowH: 1.1, lights: grid2([-2, 2], [1.9, 4.4, 6.9], 0.6, 0.3),
  },
  bijou: {
    floor: C.carpet, ft: 1, ceil: C.plasterC, ct: 2, wall: C.stripes, wt: 0.8, wallTint: '#f0dfe8',
    low: C.wainscot, lowTint: '#c9a0a0', lowH: 0.9, lights: grid2([-2.4, 0, 2.4], [2.2, 4.6, 6.9], 0.22, 0.22),
  },
  gun: {
    floor: C.concrete, ft: 3, ceil: C.ceilTile, ct: 1.2, wall: C.paint, wt: 2, wallTint: '#c4c7c2',
    low: C.paint, lowTint: '#4f5760', lowH: 1.0, lights: grid2([-2, 2], [1.8, 4.3, 6.8], 0.7, 0.09),
  },
  apt: { floor: C.parquet, ft: 1.6, ceil: C.plasterC, ct: 2, wall: C.stripes, wt: 0.8, wallTint: '#f3ead6', lights: [] },
  bank: {
    floor: C.marble, ft: 2, ceil: C.plasterC, ct: 2, wall: C.paint, wt: 2, wallTint: '#ebe1c9',
    low: C.wainscot, lowTint: '#ffffff', lowH: 1.2, lights: [...grid2([-3.5, 0, 3.5], [2.2, 5.4, 8.6], 0.6, 0.6), [0, 12, 0.8, 0.25]],
  },
  casino: {
    floor: C.casCarpet, ft: 2, ceil: C.plasterC, ct: 2, wall: C.stripes, wt: 0.8, wallTint: '#a23a48',
    low: C.wainscot, lowTint: '#7a4a32', lowH: 1.1, lights: grid2([-5.5, 5.5], [2.5, 9.5], 0.35, 0.35),
  },
};

const VAULT_R = 1.1,
  VAULT_YC = 1.1,
  DOOR_R = 1.05,
  DOOR_T = 0.25;
const PLATE = { u: 1.35, top: 2.45 };

// =============================================================================================
// Storefront (outside, lit by the sun) + room shell (inside) + glass + signs
function buildFront(p: Place, sf: RB, sh: RB, gl: RB, sg: RB) {
  const { W, y0, kind } = p,
    hw = W / 2;
  const lot: Lot | undefined = LOTS.find((l) => l.id === p.lot);
  const { door, win } = placeHoles(p);
  const holes = [door, ...win];
  const pc = new THREE.Color(p.color);
  const top = y0 + SHOP_H;
  const stone = new THREE.Color('#ddd4c2');
  let fc: Cell, ftw: number, fcol: THREE.Color;
  if (kind === 'bank') {
    fc = C.rustic;
    ftw = 1.6;
    fcol = new THREE.Color('#efe6d2');
  } else if (kind === 'apt') {
    fc = C.ashlar;
    ftw = 1.2;
    fcol = lot ? new THREE.Color(lot.tint[0], lot.tint[1], lot.tint[2]) : stone.clone();
  } else if (kind === 'casino') {
    fc = C.panel;
    ftw = 1.2;
    fcol = new THREE.Color('#8e1c26');
  } else {
    fc = C.panel;
    ftw = 1.2;
    fcol = pc.clone().multiplyScalar(0.8);
  }
  // facade panel with holes
  sf.col(fcol);
  for (const [a, b, c, d] of holeRects(-hw, hw, y0, top, holes)) sf.vr(a, 0, b, 0, c, d, 0, -1, fc, { tw: ftw, th: ftw });
  // reveals
  const rcol = kind === 'bank' || kind === 'apt' ? fcol.clone().multiplyScalar(0.85) : pc.clone().multiplyScalar(0.45);
  for (const h of holes) {
    sf.col(rcol);
    sf.vr(h.u0, 0, h.u0, 0.3, h.y0, h.y1, 1, 0, fc, { tw: ftw, th: ftw });
    sf.vr(h.u1, 0, h.u1, 0.3, h.y0, h.y1, -1, 0, fc, { tw: ftw, th: ftw });
    sf.hr(h.u0, h.u1, 0, 0.3, h.y1, false, fc, ftw, ftw);
    if (h.y0 > y0 + 0.01) {
      sf.hr(h.u0, h.u1, 0, 0.3, h.y0, true, fc, ftw, ftw);
      sf.col(stone).box(h.u0 - 0.06, h.u1 + 0.06, -0.07, 0, h.y0 - 0.06, h.y0, C.ashlar, { d1: false });
    }
  }
  sf.col(1).hr(-p.door, p.door, -0.02, 0.3, y0 + 0.016, true, C.brass, 0, 0);
  // window frames, glass, grilles
  const frame =
    kind === 'apt'
      ? new THREE.Color('#ecebe6')
      : kind === 'bank'
        ? new THREE.Color('#1d3a2b')
        : kind === 'gun'
          ? new THREE.Color('#1e2226')
          : kind === 'casino'
            ? new THREE.Color('#b8902e')
            : pc.clone().multiplyScalar(0.3);
  for (const h of win) {
    gl.vr(h.u0, 0.12, h.u1, 0.12, h.y0, h.y1, 0, -1, C.white);
    sf.col(frame);
    const fw = 0.06,
      a = 0.08,
      b = 0.16;
    sf.box(h.u0, h.u0 + fw, a, b, h.y0, h.y1, C.white, { t: 0 });
    sf.box(h.u1 - fw, h.u1, a, b, h.y0, h.y1, C.white, { t: 0 });
    sf.box(h.u0 + fw, h.u1 - fw, a, b, h.y0, h.y0 + fw, C.white, { t: 0 });
    sf.box(h.u0 + fw, h.u1 - fw, a, b, h.y1 - fw, h.y1, C.white, { t: 0 });
    if (h.y1 - h.y0 > 1.8) sf.box(h.u0 + fw, h.u1 - fw, a, b, h.y1 - 0.55, h.y1 - 0.5, C.white, { t: 0 });
    if (h.u1 - h.u0 > 1.5 || kind === 'apt') {
      const m = (h.u0 + h.u1) / 2;
      sf.box(m - 0.03, m + 0.03, a, b, h.y0, h.y1, C.white, { t: 0 });
    }
    if (kind === 'gun' || kind === 'bank' || kind === 'apt') {
      sf.col('#1c1f22');
      const n = Math.max(2, Math.round((h.u1 - h.u0) / 0.13));
      for (let i = 1; i < n; i++) {
        const x = h.u0 + ((h.u1 - h.u0) * i) / n;
        sf.box(x - 0.012, x + 0.012, -0.045, -0.02, h.y0, h.y1, C.black, { t: 0 });
      }
      for (const y of [h.y0 + 0.25, h.y1 - 0.25]) sf.box(h.u0, h.u1, -0.05, -0.015, y - 0.02, y + 0.02, C.black, { t: 0 });
    }
  }
  // pilasters hiding the seams with the city storefronts
  for (const s of [-1, 1]) {
    const u = s * hw;
    sf.col(kind === 'apt' ? fcol : stone);
    sf.box(u - 0.2, u + 0.2, -0.12, 0, y0, y0 + 4.45, kind === 'bank' ? C.rustic : C.ashlar, { t: 1.2, d1: false, top: false });
    sf.box(u - 0.25, u + 0.25, -0.17, 0, y0, y0 + 0.4, C.ashlar, { t: 1.2, d1: false });
  }
  // sign board
  if (kind !== 'apt') {
    const big = kind === 'bank' || kind === 'casino';
    const sw = big ? 9.6 : 6.4,
      ya = y0 + (big ? 3.15 : 3.2),
      yb = y0 + (big ? 4.3 : 4.05);
    sf.col('#262626').box(-sw / 2 - 0.05, sw / 2 + 0.05, -0.12, 0, ya - 0.05, yb + 0.05, C.black, { d1: false });
    sg.col(1).vr(-sw / 2, -0.122, sw / 2, -0.122, ya, yb, 0, -1, signCell(p));
    if (kind === 'casino') {
      // marquee bulbs above and below the sign board (shell material: they glow day and night)
      for (const [a, b] of [
        [yb + 0.05, yb + 0.2],
        [ya - 0.2, ya - 0.05],
      ])
        sh.col(1).vr(-sw / 2 - 0.05, -0.125, sw / 2 + 0.05, -0.125, a, b, 0, -1, C.bulbs, { tw: 0.6, th: 0.6, loc: true });
    }
  }
  // awning
  if (kind === 'shop' || kind === 'tabac' || kind === 'bijou') {
    const cell = kind === 'shop' ? C.awnO : kind === 'tabac' ? C.awnR : C.awnP;
    const ua = -hw + 0.3,
      ub = hw - 0.3,
      yA = y0 + 3.1,
      yB = y0 + 2.55,
      dB = -1.3;
    sf.col(1).slope(ua, ub, yA, 0, yB, dB, cell, 1, true);
    sf.col(0.45).slope(ua, ub, yA, 0, yB, dB, cell, 1, false);
    sf.col(1).vr(ua, dB, ub, dB, y0 + 2.28, yB, 0, -1, cell, { tw: 1 });
    sf.col(0.45).vr(ua, dB + 0.01, ub, dB + 0.01, y0 + 2.28, yB, 0, 1, cell, { tw: 1 });
    sf.col('#1c1c1c').hr(ua, ub, dB, dB + 0.01, y0 + 2.28, false, C.black);
  }
  if (kind === 'tabac') {
    const u = hw - 0.5;
    sf.col('#1a1a1a').box(u - 0.03, u + 0.03, -0.95, 0, y0 + 4.12, y0 + 4.18, C.black, { d1: false });
    sg.col(1).vr(u + 0.004, -0.2, u + 0.004, -0.9, y0 + 2.95, y0 + 4.1, 1, 0, CAROTTE);
    sg.vr(u - 0.004, -0.2, u - 0.004, -0.9, y0 + 2.95, y0 + 4.1, -1, 0, CAROTTE);
  }
  if (kind === 'shop') {
    sh.col(1).vr(1.45, 0.18, 2.35, 0.18, y0 + 1.75, y0 + 2.05, 0, -1, C.neon);
    sh.col(0.15).vr(1.45, 0.181, 2.35, 0.181, y0 + 1.75, y0 + 2.05, 0, 1, C.black);
  }
  if (kind === 'bank') {
    sf.col(stone);
    sf.box(-p.door - 0.32, -p.door, -0.14, 0, y0, y0 + 2.8, C.rustic, { t: 1.6, d1: false });
    sf.box(p.door, p.door + 0.32, -0.14, 0, y0, y0 + 2.8, C.rustic, { t: 1.6, d1: false });
    sf.box(-p.door - 0.4, p.door + 0.4, -0.18, 0, y0 + 2.8, y0 + 3.0, C.ashlar, { t: 1.2, d1: false });
    sf.col('#8c9297').box(4.0, 5.2, -0.08, 0, y0 + 0.75, y0 + 2.25, C.steel, { d1: false, d0: false });
    sf.col(1).vr(4.0, -0.081, 5.2, -0.081, y0 + 0.75, y0 + 2.25, 0, -1, C.atm);
  }
  if (kind === 'casino') {
    // canopy over the door: dark red top, bulbs underneath and around the edge
    const ua = -2.4,
      ub = 2.4,
      dA = -1.6,
      ya = y0 + 2.7,
      yb = y0 + 2.9;
    sf.col('#5a0c14').hr(ua, ub, dA, 0, yb, true, C.panel, 1.2, 1.2);
    sh.col(1).hr(ua, ub, dA, 0, ya, false, C.bulbs, 0.6, 0.6, true);
    sh.vr(ua, dA, ub, dA, ya, yb, 0, -1, C.bulbs, { tw: 0.6, th: 0.6, loc: true });
    sh.vr(ua, dA, ua, 0, ya, yb, -1, 0, C.bulbs, { tw: 0.6, th: 0.6, loc: true });
    sh.vr(ub, dA, ub, 0, ya, yb, 1, 0, C.bulbs, { tw: 0.6, th: 0.6, loc: true });
    // two blade signs "CASINO" at the corners, lit on both faces
    for (const s of [-1, 1]) {
      const u = s * 7.25;
      sf.col('#1a1a1a').box(u - 0.03, u + 0.03, -1.35, 0, y0 + 4.42, y0 + 4.48, C.black, { d1: false });
      sf.col('#2a0a10').box(u - 0.035, u + 0.035, -1.33, -0.17, y0 + 2.82, y0 + 4.43, C.black, { t: 0 });
      sh.col(1).vr(u + 0.037, -0.2, u + 0.037, -1.3, y0 + 2.85, y0 + 4.4, 1, 0, C.casNeon);
      sh.vr(u - 0.037, -0.2, u - 0.037, -1.3, y0 + 2.85, y0 + 4.4, -1, 0, C.casNeon);
    }
  }
  if (kind === 'apt') {
    const green = '#1f4a35';
    sf.col(green).box(-0.84, -p.door, -0.08, 0, y0, y0 + 3.4, C.white, { t: 0, d1: false });
    sf.box(p.door, 0.84, -0.08, 0, y0, y0 + 3.4, C.white, { t: 0, d1: false });
    sf.col(stone).box(-0.98, 0.98, -0.14, 0, y0 + 3.4, y0 + 3.56, C.ashlar, { d1: false });
    sf.col(1).vr(-p.door, -0.02, p.door, -0.02, y0 + DOOR_H, y0 + 3.4, 0, -1, C.fanlight);
    sg.col(1).vr(-0.15, -0.02, 0.15, -0.02, y0 + 3.64, y0 + 3.88, 0, -1, NUMBER);
    sg.vr(1.0, -0.02, 2.0, -0.02, y0 + 1.45, y0 + 1.575, 0, -1, signCell(p));
  }
}

function buildShell(p: Place, sh: RB) {
  const st = STY[p.kind];
  const { W, D, H, y0 } = p,
    hw = W / 2;
  const { door, win } = placeHoles(p);
  const ky = (y: number) => {
    const a = Math.min(1, Math.max(0, (y - y0) / 1.0)),
      b = Math.min(1, Math.max(0, (y - y0 - 2.8) / (H - 2.8)));
    return 0.7 + 0.3 * a - 0.12 * b;
  };
  const wall = (ua: number, da: number, ub: number, db: number, ya: number, yb: number, nu: number, nd: number) => {
    const split = st.low && st.lowH ? y0 + st.lowH : -1e9;
    if (ya < split) sh.col(st.lowTint ?? '#ffffff').vr(ua, da, ub, db, ya, Math.min(yb, split), nu, nd, st.low!, { tw: 1, th: st.lowH, ky });
    if (yb > split) sh.col(st.wallTint).vr(ua, da, ub, db, Math.max(ya, split), yb, nu, nd, st.wall, { tw: st.wt, th: st.wt, ky });
  };
  sh.col(1).hr(-hw, hw, 0, D, y0 + 0.01, true, st.floor, st.ft, st.ft);
  sh.col(0.85).hr(-hw, hw, 0.3, D, y0 + H, false, st.ceil, st.ct, st.ct);
  wall(-hw, 0.3, -hw, D, y0, y0 + H, 1, 0);
  wall(hw, 0.3, hw, D, y0, y0 + H, -1, 0);
  wall(-hw, D, hw, D, y0, y0 + H, 0, -1);
  for (const [a, b, c, d] of holeRects(-hw, hw, y0, y0 + H, [door, ...win])) wall(a, 0.3, b, 0.3, c, d, 0, 1);
  for (const [u, d, a, b] of st.lights) sh.lamp(u, d, a, b);
  if (p.vault) {
    const v = p.vault,
      yc = y0 + VAULT_YC;
    const plate: Hole = { u0: -PLATE.u, u1: PLATE.u, y0, y1: y0 + PLATE.top };
    const faces: [number, number][] = [
      [v.d0, -1],
      [v.d1, 1],
    ];
    for (const [d, nd] of faces) for (const [a, b, c, e] of holeRects(-hw, hw, y0, y0 + H, [plate])) wall(a, d, b, d, c, e, 0, nd);
    // steel plates with the round opening, and the tunnel through the wall
    const angs: number[] = [];
    const N = 48;
    for (let k = 0; k < N; k++) angs.push((k / N) * Math.PI * 2);
    for (const [cx, cy] of [
      [PLATE.u, PLATE.top - VAULT_YC],
      [-PLATE.u, PLATE.top - VAULT_YC],
      [-PLATE.u, -VAULT_YC],
      [PLATE.u, -VAULT_YC],
    ])
      angs.push((Math.atan2(cy, cx) + Math.PI * 2) % (Math.PI * 2));
    angs.sort((a, b) => a - b);
    angs.push(angs[0] + Math.PI * 2);
    const toRect = (a: number): [number, number] => {
      const c = Math.cos(a),
        s = Math.sin(a);
      let t = 1e9;
      if (c > 1e-6) t = Math.min(t, PLATE.u / c);
      if (c < -1e-6) t = Math.min(t, -PLATE.u / c);
      if (s > 1e-6) t = Math.min(t, (PLATE.top - VAULT_YC) / s);
      if (s < -1e-6) t = Math.min(t, -VAULT_YC / s);
      return [c * t, s * t];
    };
    const sc = C.steel;
    const puv = (u: number, y: number): [number, number] => [cu(sc, (u + PLATE.u) / (2 * PLATE.u)), cv(sc, (y - y0) / PLATE.top)];
    sh.col('#b4b9be');
    for (let k = 0; k + 1 < angs.length; k++) {
      const a0 = angs[k],
        a1 = angs[k + 1];
      if (a1 - a0 < 1e-6) continue;
      const c0: [number, number] = [Math.cos(a0) * VAULT_R, Math.sin(a0) * VAULT_R],
        c1: [number, number] = [Math.cos(a1) * VAULT_R, Math.sin(a1) * VAULT_R];
      const s0 = toRect(a0),
        s1 = toRect(a1);
      for (const [d, nd] of faces) {
        const pts = [c0, c1, s1, s0];
        quadUV(
          sh.b,
          pts.map(([u, y]) => sh.P(u, yc + y, d)),
          pts.map(([u, y]) => puv(u, yc + y)),
          [nd * p.fx, 0, nd * p.fz],
        );
      }
      const am = (a0 + a1) / 2;
      const n: V3 = [-(Math.cos(am) * p.ux), -Math.sin(am), -(Math.cos(am) * p.uz)];
      quadUV(
        sh.b,
        [sh.P(c0[0], yc + c0[1], v.d0), sh.P(c1[0], yc + c1[1], v.d0), sh.P(c1[0], yc + c1[1], v.d1), sh.P(c0[0], yc + c0[1], v.d1)],
        [
          [cu(sc, a0 / 6.3), sc.v0],
          [cu(sc, a1 / 6.3), sc.v0],
          [cu(sc, a1 / 6.3), sc.v1],
          [cu(sc, a0 / 6.3), sc.v1],
        ],
        n,
      );
    }
  }
}

// =============================================================================================
// Furniture (memoized: colliders are added from city.ts before the meshes are built)
interface Furnished {
  b: GeoBuf;
  glass: GeoBuf;
  solids: Solid[];
}
const FURN = new Map<number, Furnished>();

function furnish(p: Place): Furnished {
  const hit = FURN.get(p.i);
  if (hit) return hit;
  const r = new RB(p, new GeoBuf(8192));
  const g = new RB(p, new GeoBuf(256));
  const y0 = p.y0;
  switch (p.kind) {
    case 'shop':
    case 'tabac':
      furnShop(r, p.kind === 'tabac');
      break;
    case 'bijou':
      furnBijou(r, g);
      break;
    case 'gun':
      furnGun(r, g);
      break;
    case 'apt':
      furnApt(r);
      break;
    case 'bank':
      furnBank(r, g);
      break;
    case 'casino':
      furnCasino(r, g);
      break;
  }
  // entrance mat
  if (p.kind !== 'apt' && p.kind !== 'bank' && p.kind !== 'casino') r.col('#4a4a4a').hr(-0.9, 0.9, 0.35, 1.3, y0 + 0.025, true, C.black);
  const out = { b: r.b, glass: g.b, solids: r.solids };
  FURN.set(p.i, out);
  return out;
}

function furnShop(r: RB, tabac: boolean) {
  const y0 = r.p.y0;
  const top = tabac ? C.darkWood : C.white;
  // counter u -4..-0.8, d 5..5.8 (clerk behind it at d 6.8)
  r.col(tabac ? '#ffffff' : '#d8c7ad').box(-4, -0.8, 5, 5.8, y0, y0 + 1.0, tabac ? C.darkWood : C.wood, { d0: { c: tabac ? C.wainscot : C.wood, tw: 1, th: 1 } });
  r.col(tabac ? '#ffffff' : '#e6e3dc').box(-4.05, -0.75, 4.95, 5.85, y0 + 1.0, y0 + 1.05, top);
  r.solid(-4, -0.8, 5, 5.8, -1, y0 + 1.05);
  r.col('#2a2c2f').box(-1.85, -1.35, 5.3, 5.62, y0 + 1.05, y0 + 1.28, C.black, { t: 0 });
  r.col(1).vr(-1.8, 5.295, -1.4, 5.295, y0 + 1.1, y0 + 1.25, 0, -1, C.monitor);
  // gondola (double-sided)
  const gc = tabac ? C.press : C.goods;
  r.col('#d9dde0').box(1.15, 2.05, 1.5, 5.5, y0, y0 + 1.6, C.steel, { u0: { c: gc, tw: 1, th: 0.8 }, u1: { c: gc, tw: 1, th: 0.8 } });
  r.solid(1.15, 2.05, 1.5, 5.5, -1, y0 + 1.6, Mat.Metal);
  // right wall shelves
  r.col('#e4e6e8').box(3.6, 4, 0.6, 7.6, y0, y0 + 2, C.steel, { u0: { c: gc, tw: 1, th: 1 } });
  r.solid(3.6, 4, 0.6, 7.6, -1, y0 + 2, Mat.Metal);
  // back wall
  if (tabac) {
    r.col(1).box(-4, -0.8, 7.5, 8, y0, y0 + 0.9, C.darkWood, { d0: { c: C.wainscot, tw: 0.8, th: 0.9 } });
    r.col(1).box(-4, -0.8, 7.7, 8, y0 + 0.9, y0 + 2.7, C.darkWood, { d0: { c: C.cigs, tw: 0.8, th: 0.9 } });
    r.solid(-4, -0.8, 7.5, 8, -1, y0 + 2.7);
  } else {
    r.col('#e4e6e8').box(-4, -0.8, 7.6, 8, y0, y0 + 2, C.steel, { d0: { c: C.drinks, tw: 1, th: 1 } });
    r.solid(-4, -0.8, 7.6, 8, -1, y0 + 2, Mat.Metal);
  }
  r.col('#e4e6e8').box(-0.8, 3.6, 7.6, 8, y0, y0 + 2, C.steel, { d0: { c: gc, tw: 1, th: 1 } });
  r.solid(-0.8, 3.6, 7.6, 8, -1, y0 + 2, Mat.Metal);
  // drinks fridge on the left wall
  r.col(1).box(-4, -3.4, 1, 4, y0, y0 + 2.1, C.steel, { u1: false });
  r.col(1).vr(-3.4, 1, -3.4, 4, y0, y0 + 2.1, 1, 0, C.fridge, { tw: 1, loc: true });
  r.solid(-4, -3.4, 1, 4, -1, y0 + 2.1, Mat.Metal);
  // poster above the fridge
  r.col(1).vr(-3.985, 4.6, -3.985, 6.4, y0 + 2.1, y0 + 3.2, 1, 0, C.painting);
  if (tabac) {
    // press stand by the door
    r.col(1).box(-3.2, -2.2, 1.0, 1.6, y0, y0 + 1.3, C.darkWood, { d1: { c: C.press, tw: 1, th: 0.65 } });
    r.solid(-3.2, -2.2, 1.0, 1.6, -1, y0 + 1.3);
  }
}

function furnBijou(r: RB, g: RB) {
  const y0 = r.p.y0;
  // counter with a glass case
  r.col(1).box(-2.5, 2.5, 5, 5.8, y0, y0 + 0.85, C.darkWood, { top: { c: C.jewels, tw: 0.8, th: 0.8 }, d0: { c: C.wainscot, tw: 1, th: 0.85 } });
  g.box(-2.5, 2.5, 5, 5.8, y0 + 0.85, y0 + 1.05, C.white, { t: 0 });
  r.col(1).box(-2.5, 2.5, 5, 5.04, y0 + 1.03, y0 + 1.06, C.brass, { t: 0 });
  r.solid(-2.5, 2.5, 5, 5.8, -1, y0 + 1.06);
  // side display cases
  for (const [ua, ub] of [
    [-4, -3],
    [3, 4],
  ]) {
    r.col(1).box(ua, ub, 1.5, 4.5, y0, y0 + 0.9, C.darkWood, { top: { c: C.jewels, tw: 1, th: 1 } });
    g.box(ua, ub, 1.5, 4.5, y0 + 0.9, y0 + 1.25, C.white, { t: 0 });
    r.solid(ua, ub, 1.5, 4.5, -1, y0 + 1.25);
  }
  // lit niches on the back wall
  r.col(1).box(-3, 3, 7.7, 8, y0 + 0.9, y0 + 2.7, C.darkWood, { t: 1 });
  r.col(1).box(-3, 3, 7.45, 8, y0, y0 + 0.9, C.darkWood, { d0: { c: C.doorPanel, tw: 1, th: 0 } });
  for (const u of [-2, 0, 2]) r.col(1).vr(u - 0.55, 7.695, u + 0.55, 7.695, y0 + 1.25, y0 + 2.35, 0, -1, C.niche);
  r.solid(-3, 3, 7.45, 8, -1, y0 + 2.7);
  // safe
  r.col('#5b6066').box(2.9, 3.8, 6.9, 7.8, y0, y0 + 1.2, C.steel, { t: 0 });
  r.col('#c9b26a').box(3.25, 3.45, 6.86, 6.9, y0 + 0.75, y0 + 0.95, C.brass, { t: 0 });
  r.solid(2.9, 3.8, 6.9, 7.8, -1, y0 + 1.2, Mat.Metal);
  // mirror panel and a stool
  r.col('#9fb3bf').vr(-3.985, 5.3, -3.985, 6.7, y0 + 1.0, y0 + 2.3, 1, 0, C.white);
  r.col('#2b1838').box(-1.9, -1.5, 4.0, 4.4, y0, y0 + 0.62, C.fabric, { t: 0 });
}

function furnGun(r: RB, g: RB) {
  const y0 = r.p.y0;
  r.col('#3b4046').box(-4, 2.5, 5, 5.8, y0, y0 + 0.85, C.steel, { top: { c: C.guns, tw: 1.6, th: 0.8 } });
  g.box(-4, 2.5, 5, 5.8, y0 + 0.85, y0 + 1.05, C.white, { t: 0 });
  r.col('#22262a').box(-4, 2.5, 5, 5.04, y0 + 1.03, y0 + 1.06, C.black, { t: 0 });
  r.solid(-4, 2.5, 5, 5.8, -1, y0 + 1.06, Mat.Metal);
  // racks on the back and left walls
  r.col(1).box(-3.9, 3.9, 7.85, 8, y0 + 0.9, y0 + 2.7, C.pegboard, { d0: { c: C.guns, tw: 1.95, th: 1.8 } });
  r.solid(-3.9, 3.9, 7.85, 8, -1, y0 + 2.7, Mat.Metal);
  r.col(1).box(-4, -3.85, 1.0, 4.4, y0 + 1.0, y0 + 2.6, C.pegboard, { u1: { c: C.guns, tw: 1.7, th: 1.6 } });
  // ammo shelves on the right wall
  r.col('#6a6f74').box(3.6, 4, 1, 4.5, y0, y0 + 2, C.steel, { u0: { c: C.ammo, tw: 1, th: 1 } });
  r.solid(3.6, 4, 1, 4.5, -1, y0 + 2, Mat.Metal);
  // crates in the back corner
  r.col('#5b6b42').box(2.8, 3.6, 6.6, 7.6, y0, y0 + 0.6, C.wood, { t: 0.8 });
  r.col('#4b5a36').box(2.9, 3.5, 6.75, 7.45, y0 + 0.6, y0 + 1.0, C.wood, { t: 0.8 });
  r.solid(2.8, 3.6, 6.6, 7.6, -1, y0 + 1.0);
  // poster
  r.col(1).vr(-3.84, 5.0, -3.84, 6.5, y0 + 1.2, y0 + 2.4, 1, 0, C.painting);
}

function furnApt(r: RB) {
  const p = r.p,
    y0 = p.y0;
  // bed (back-left), interact spot at (-2.6, 5.0)
  r.col(1).box(-3.4, -1.8, 5.55, 7.65, y0, y0 + 0.32, C.darkWood);
  r.col(1).box(-3.38, -1.82, 5.57, 7.6, y0 + 0.32, y0 + 0.58, C.white, { t: 0, top: { c: C.sheets } });
  r.col('#f4f4f0').box(-3.25, -2.65, 7.05, 7.5, y0 + 0.58, y0 + 0.72, C.fabric, { t: 0.5 });
  r.box(-2.55, -1.95, 7.05, 7.5, y0 + 0.58, y0 + 0.72, C.fabric, { t: 0.5 });
  r.col(1).box(-3.45, -1.75, 7.65, 7.78, y0, y0 + 1.1, C.darkWood);
  r.solid(-3.4, -1.8, 5.55, 7.78, -1, y0 + 0.6);
  // nightstand + lamp
  r.col(1).box(-1.7, -1.25, 7.25, 7.7, y0, y0 + 0.55, C.wood);
  r.solid(-1.7, -1.25, 7.25, 7.7, -1, y0 + 0.55);
  r.col('#3a3a3a').box(-1.52, -1.43, 7.43, 7.52, y0 + 0.55, y0 + 0.78, C.black, { t: 0 });
  r.col(1).box(-1.62, -1.33, 7.33, 7.62, y0 + 0.78, y0 + 1.0, C.shade, { t: 0 });
  // TV corner (left wall)
  r.col(1).box(-4, -3.55, 3.4, 5.0, y0, y0 + 0.5, C.darkWood);
  r.solid(-4, -3.55, 3.4, 5.0, -1, y0 + 0.5);
  r.col('#202020').box(-3.9, -3.7, 4.05, 4.35, y0 + 0.5, y0 + 0.72, C.black, { t: 0 });
  r.box(-3.88, -3.8, 3.55, 4.85, y0 + 0.72, y0 + 1.48, C.black, { t: 0 });
  r.col(1).vr(-3.797, 3.6, -3.797, 4.8, y0 + 0.76, y0 + 1.44, 1, 0, C.tv);
  // sofa (right wall) facing the TV
  r.col('#8a4b3b').box(3.1, 3.95, 3.0, 5.2, y0, y0 + 0.45, C.fabric, { t: 0.5 });
  r.box(3.7, 3.95, 3.0, 5.2, y0 + 0.45, y0 + 0.95, C.fabric, { t: 0.5 });
  r.box(3.1, 3.7, 3.0, 3.2, y0 + 0.45, y0 + 0.68, C.fabric, { t: 0.5 });
  r.box(3.1, 3.7, 5.0, 5.2, y0 + 0.45, y0 + 0.68, C.fabric, { t: 0.5 });
  r.col('#a35e4b').box(3.18, 3.68, 3.22, 4.08, y0 + 0.45, y0 + 0.56, C.fabric, { t: 0.5 });
  r.box(3.18, 3.68, 4.12, 4.98, y0 + 0.45, y0 + 0.56, C.fabric, { t: 0.5 });
  r.solid(3.1, 3.95, 3.0, 5.2, -1, y0 + 0.95);
  // coffee table + rug
  r.col(1).box(1.8, 2.5, 3.5, 4.7, y0 + 0.36, y0 + 0.42, C.wood, { bottom: true });
  for (const [u, d] of [
    [1.84, 3.54],
    [2.46, 3.54],
    [1.84, 4.66],
    [2.46, 4.66],
  ])
    r.box(u - 0.03, u + 0.03, d - 0.03, d + 0.03, y0, y0 + 0.36, C.darkWood, { t: 0 });
  r.solid(1.8, 2.5, 3.5, 4.7, -1, y0 + 0.42);
  r.col(1).hr(0.8, 3.0, 2.4, 5.6, y0 + 0.02, true, C.rug);
  // kitchen along the back wall
  r.col('#ece8df').box(0.5, 3.4, 7.4, 8.0, y0, y0 + 0.88, C.white, { d0: { c: C.doorPanel, tw: 0.6, th: 0 } });
  r.col('#2e2e30').box(0.48, 3.4, 7.36, 8.0, y0 + 0.88, y0 + 0.92, C.black);
  r.col('#3a3a3a').hr(2.3, 2.9, 7.5, 7.95, y0 + 0.925, true, C.black);
  r.col(1).hr(1.0, 1.55, 7.5, 7.9, y0 + 0.925, true, C.steel);
  r.col(1).vr(0.5, 7.99, 3.4, 7.99, y0 + 0.92, y0 + 1.6, 0, -1, C.tiles, { tw: 0.6, th: 0.6, loc: true });
  r.col('#ece8df').box(0.5, 3.4, 7.62, 8.0, y0 + 1.6, y0 + 2.3, C.white, { d0: { c: C.doorPanel, tw: 0.6, th: 0 }, bottom: true });
  r.col('#f2f2f2').box(3.4, 4.0, 7.3, 8.0, y0, y0 + 1.9, C.white, { d0: { c: C.doorPanel, tw: 0, th: 0 } });
  r.solid(0.5, 3.4, 7.4, 8, -1, y0 + 0.92);
  r.solid(3.4, 4, 7.3, 8, -1, y0 + 1.9);
  // dining table + 2 chairs by the left window
  r.col(1).box(-3.0, -1.8, 1.4, 2.4, y0 + 0.72, y0 + 0.77, C.wood, { bottom: true });
  for (const [u, d] of [
    [-2.95, 1.45],
    [-1.85, 1.45],
    [-2.95, 2.35],
    [-1.85, 2.35],
  ])
    r.box(u - 0.03, u + 0.03, d - 0.03, d + 0.03, y0, y0 + 0.72, C.darkWood, { t: 0 });
  r.solid(-3.0, -1.8, 1.4, 2.4, -1, y0 + 0.77);
  for (const [d0, d1, bd0, bd1] of [
    [0.9, 1.3, 0.9, 0.94],
    [2.5, 2.9, 2.86, 2.9],
  ]) {
    r.col('#6b4a2e').box(-2.62, -2.18, d0, d1, y0 + 0.42, y0 + 0.46, C.wood, { bottom: true });
    r.box(-2.62, -2.18, bd0, bd1, y0 + 0.46, y0 + 0.95, C.wood);
    for (const u of [-2.6, -2.2]) for (const d of [d0 + 0.02, d1 - 0.02]) r.box(u - 0.02, u + 0.02, d - 0.02, d + 0.02, y0, y0 + 0.42, C.darkWood, { t: 0 });
    r.solid(-2.62, -2.18, d0, d1, -1, y0 + 0.95);
  }
  // pendant lamps
  for (const [u, d] of [
    [-2.4, 1.9],
    [2.2, 4.1],
    [-2.6, 6.4],
    [1.9, 6.9],
  ]) {
    r.col('#222222').box(u - 0.01, u + 0.01, d - 0.01, d + 0.01, y0 + 2.62, y0 + p.H, C.black, { t: 0 });
    r.col(1).box(u - 0.22, u + 0.22, d - 0.22, d + 0.22, y0 + 2.4, y0 + 2.62, C.shade, { t: 0, bottom: true });
  }
  // paintings, plant (the street door is its own mesh, see aptDoorGeometry)
  r.col(1).vr(-3.985, 0.9, -3.985, 2.2, y0 + 1.4, y0 + 2.3, 1, 0, C.painting);
  r.col(1).vr(3.985, 3.5, 3.985, 4.8, y0 + 1.35, y0 + 2.15, -1, 0, C.painting);
  r.col('#7b4a2c').box(-3.85, -3.45, 0.5, 0.9, y0, y0 + 0.4, C.wood, { t: 0 });
  r.col('#3f7a3a').box(-3.95, -3.35, 0.4, 1.0, y0 + 0.4, y0 + 1.15, C.fabric, { t: 0.5 });
  r.solid(-3.95, -3.35, 0.4, 1.0, -1, y0 + 1.15);
}

function furnBank(r: RB, g: RB) {
  const p = r.p,
    y0 = p.y0,
    H = p.H;
  // pillars
  for (const u of [-3, 3]) {
    r.col(1).box(u - 0.3, u + 0.3, 3.7, 4.3, y0, y0 + H, C.marble, { t: 1, top: false });
    r.box(u - 0.38, u + 0.38, 3.62, 4.38, y0, y0 + 0.25, C.marble, { t: 1 });
    r.box(u - 0.36, u + 0.36, 3.64, 4.36, y0 + H - 0.25, y0 + H, C.marble, { t: 1, top: false, bottom: true });
    r.solid(u - 0.38, u + 0.38, 3.62, 4.38, -1, y0 + H + 0.2, Mat.Stone);
  }
  // teller counter with a glass screen (staff gap u 3.5..6)
  r.col(1).box(-6, 3.5, 6.5, 7.3, y0, y0 + 1.1, C.darkWood, { d0: { c: C.wainscot, tw: 1, th: 1.1 } });
  r.col('#e8e4dc').box(-6, 3.56, 6.44, 7.36, y0 + 1.1, y0 + 1.16, C.marble, { t: 1 });
  g.vr(-6, 6.9, 3.5, 6.9, y0 + 1.16, y0 + 2.4, 0, -1, C.white);
  for (let i = 0; i <= 5; i++) {
    const u = Math.min(3.47, Math.max(-5.97, -6 + (9.5 * i) / 5));
    r.col(1).box(u - 0.03, u + 0.03, 6.87, 6.93, y0 + 1.16, y0 + 2.4, C.brass, { t: 0 });
  }
  r.col(1).box(-6, 3.5, 6.85, 6.95, y0 + 2.4, y0 + 2.46, C.brass, { t: 0, bottom: true });
  r.solid(-6, 3.5, 6.5, 7.3, -1, y0 + 1.16, Mat.Wood);
  r.solid(-6, 3.5, 6.5, 7.3, y0 + 1.16, y0 + 2.46, Mat.Glass);
  // staff desks with monitors (corridor along d 8.3 and the vault path u -1..1 stay free)
  for (const [ua, ub, mons] of [
    [-5.5, -2.0, [-4.6, -2.9]],
    [2.0, 4.0, [3.0]],
  ] as [number, number, number[]][]) {
    r.col(1).box(ua, ub, 9.2, 9.9, y0 + 0.72, y0 + 0.77, C.darkWood, { bottom: true });
    r.box(ua, ua + 0.05, 9.2, 9.9, y0, y0 + 0.72, C.darkWood);
    r.box(ub - 0.05, ub, 9.2, 9.9, y0, y0 + 0.72, C.darkWood);
    r.box(ua + 0.05, ub - 0.05, 9.85, 9.9, y0 + 0.2, y0 + 0.72, C.darkWood);
    for (const m of mons) {
      r.col('#1a1a1a').box(m - 0.28, m + 0.28, 9.6, 9.66, y0 + 0.86, y0 + 1.2, C.black, { t: 0 });
      r.box(m - 0.04, m + 0.04, 9.62, 9.7, y0 + 0.77, y0 + 0.86, C.black, { t: 0 });
      r.col(1).vr(m - 0.25, 9.597, m + 0.25, 9.597, y0 + 0.89, y0 + 1.17, 0, -1, C.monitor);
    }
    r.solid(ua, ub, 9.2, 9.9, -1, y0 + 0.77);
  }
  // vault room: racks of gold and cash
  for (const [ua, ub, cell] of [
    [-5.8, -1.6, C.gold],
    [1.6, 5.8, C.cash],
  ] as [number, number, Cell][]) {
    r.col('#8a9096').box(ua, ub, 12.4, 12.95, y0, y0 + 2.2, C.steel, { d0: { c: cell, tw: 1, th: 0.55 } });
    r.solid(ua, ub, 12.4, 12.95, -1, y0 + 2.2, Mat.Metal);
  }
  r.col('#8a9096').box(-5.95, -5.45, 11.1, 12.3, y0, y0 + 2.2, C.steel, { u1: { c: C.gold, tw: 1, th: 0.55 } });
  r.box(5.45, 5.95, 11.1, 12.3, y0, y0 + 2.2, C.steel, { u0: { c: C.cash, tw: 1, th: 0.55 } });
  r.solid(-5.95, -5.45, 11.1, 12.3, -1, y0 + 2.2, Mat.Metal);
  r.solid(5.45, 5.95, 11.1, 12.3, -1, y0 + 2.2, Mat.Metal);
  r.col(1).box(2.2, 3.1, 11.3, 11.9, y0, y0 + 0.55, C.cash, { t: 0.6 });
  r.solid(2.2, 3.1, 11.3, 11.9, -1, y0 + 0.55);
  // lobby benches and a painting
  r.col(1).box(-5.6, -5.15, 1.5, 3.5, y0 + 0.4, y0 + 0.47, C.darkWood, { bottom: true });
  r.box(-5.75, -5.62, 1.5, 3.5, y0 + 0.47, y0 + 0.95, C.darkWood);
  for (const d of [1.6, 3.4]) r.box(-5.55, -5.2, d - 0.04, d + 0.04, y0, y0 + 0.4, C.darkWood, { t: 0 });
  r.solid(-5.75, -5.15, 1.5, 3.5, -1, y0 + 0.95);
  r.col(1).box(5.2, 5.65, 0.8, 2.2, y0 + 0.4, y0 + 0.47, C.darkWood, { bottom: true });
  r.box(5.62, 5.75, 0.8, 2.2, y0 + 0.47, y0 + 0.95, C.darkWood);
  for (const d of [0.9, 2.1]) r.box(5.25, 5.6, d - 0.04, d + 0.04, y0, y0 + 0.4, C.darkWood, { t: 0 });
  r.solid(5.2, 5.75, 0.8, 2.2, -1, y0 + 0.95);
  r.col(1).vr(-5.985, 4.6, -5.985, 6.1, y0 + 1.6, y0 + 2.6, 1, 0, C.painting);
  // red carpet runner from the door
  r.col('#8a1c1c').hr(-0.8, 0.8, 0.35, 6.3, y0 + 0.02, true, C.carpet, 1, 1);
}

const CHIPS = ['#c62828', '#1565c0', '#2e7d32', '#f5f5f5', '#212121'];
function chipStack(r: RB, u: number, d: number, y: number, n: number, k: number) {
  for (let i = 0; i < n; i++) r.col(CHIPS[(k + (i >> 1)) % CHIPS.length]).box(u - 0.022, u + 0.022, d - 0.022, d + 0.022, y + i * 0.008, y + (i + 1) * 0.008, C.white, { t: 0 });
}

function furnCasino(r: RB, g: RB) {
  const p = r.p,
    y0 = p.y0,
    H = p.H,
    top = y0 + 0.9;
  // Kept free: guard (-2.2, 2.2), the door path, players at d 4.1, croupiers at d 7.7, bar and cashier staff at d 12.9.
  // ---- roulette u -5.2..-0.8, d 5..6.9 (wheel at the u- end, next to the zero of the layout)
  r.col(1).box(-5.1, -0.9, 5.1, 6.8, y0, y0 + 0.78, C.darkWood, { top: false });
  r.box(-5.2, -0.8, 5.0, 6.9, y0 + 0.78, top, C.darkWood, { top: false, bottom: true });
  r.hr(-5.2, -0.8, 5.0, 6.9, top, true, C.felt, 1, 1);
  r.hr(-1.0, -3.7, 5.25, 6.65, top + 0.004, true, C.layout); // reversed u: reads upright from the player side
  r.box(-5.0, -3.8, 5.35, 6.55, top, top + 0.1, C.darkWood, { t: 0, top: { c: C.wheel } });
  r.box(-4.43, -4.37, 5.92, 5.98, top + 0.1, top + 0.18, C.brass, { t: 0 });
  chipStack(r, -1.9, 5.7, top + 0.004, 6, 0);
  chipStack(r, -2.6, 6.2, top + 0.004, 4, 1);
  chipStack(r, -3.3, 5.55, top + 0.004, 8, 3);
  r.solid(-5.2, -0.8, 5.0, 6.9, -1, top + 0.1);
  // ---- blackjack u 0.8..5.2, d 5..6.9
  r.col(1).box(0.9, 5.1, 5.1, 6.8, y0, y0 + 0.78, C.darkWood, { top: false });
  r.box(0.8, 5.2, 5.0, 6.9, y0 + 0.78, top, C.darkWood, { top: false, bottom: true });
  r.hr(5.2, 0.8, 5.0, 6.9, top, true, C.bjTable); // reversed u: reads upright from the player side
  r.col('#1b1b1b').box(2.55, 3.45, 6.62, 6.82, top, top + 0.05, C.black, { t: 0 });
  for (let k = 0; k < 8; k++) chipStack(r, 2.62 + k * 0.108, 6.72, top + 0.05, 2, k);
  r.col('#7a1018').box(1.25, 1.55, 6.45, 6.75, top, top + 0.12, C.fabric, { t: 0 });
  r.col(1).box(1.28, 1.52, 6.4, 6.45, top + 0.02, top + 0.1, C.white, { t: 0 });
  chipStack(r, 2.2, 5.5, top, 5, 2);
  chipStack(r, 3.9, 5.45, top, 3, 4);
  r.solid(0.8, 5.2, 5.0, 6.9, -1, top + 0.12);
  // ---- slot machines against both side walls (the right row stops before the cashier cage)
  let n = 0;
  for (const d of SLOT_D)
    for (const s of [-1, 1]) {
      if (s > 0 && d >= 8) continue;
      const wall = s * 8,
        lo = (a: number, b: number): [number, number] => (a < b ? [a, b] : [b, a]);
      const da = d - 0.42,
        db = d + 0.42;
      const cab = n++ % 2 ? '#1c1c22' : '#8e1a22';
      const [l0, l1] = lo(wall, s * 7.2),
        [k0, k1] = lo(wall, s * 7.12),
        [u0, u1] = lo(wall, s * 7.3),
        [t0, t1] = lo(wall, s * 7.25);
      r.col(cab).box(l0, l1, da, db, y0, y0 + 0.95, C.panel, { t: 0 });
      r.col('#2a2a2a').box(k0, k1, da, db, y0 + 0.95, y0 + 1.02, C.black, { t: 0 });
      for (const [o, c] of [
        [-0.18, '#ff3030'],
        [0, '#ffd23a'],
        [0.18, '#3aff6a'],
      ] as [number, string][]) {
        const [b0, b1] = lo(s * 7.15, s * 7.2);
        r.col(c).box(b0, b1, d + o - 0.05, d + o + 0.05, y0 + 1.02, y0 + 1.04, C.light, { t: 0 });
      }
      r.col(cab, 1.25).box(u0, u1, da, db, y0 + 1.02, y0 + 1.95, C.panel, { t: 0 });
      r.col(1).vr(s * 7.296, d - 0.3, s * 7.296, d + 0.3, y0 + 1.12, y0 + 1.78, -s, 0, C.reels);
      r.col('#c9a24a').box(t0, t1, da, db, y0 + 1.95, y0 + 2.25, C.brass, { t: 0 });
      r.col(1).vr(s * 7.246, da + 0.04, s * 7.246, db - 0.04, y0 + 1.98, y0 + 2.22, -s, 0, C.bulbs, { tw: 0.24, th: 0.24, loc: true });
      // lever on the side of the cabinet
      const lu = s * 7.42;
      r.col(1).box(lu - 0.015, lu + 0.015, db, db + 0.04, y0 + 1.05, y0 + 1.55, C.steel, { t: 0 });
      r.col('#d01818').box(lu - 0.035, lu + 0.035, db - 0.005, db + 0.065, y0 + 1.55, y0 + 1.62, C.white, { t: 0 });
      r.solid(l0, l1, da, db, -1, y0 + 2.25, Mat.Metal);
    }
  // paintings above the slots
  r.col(1).vr(-7.985, 4.2, -7.985, 5.6, y0 + 2.5, y0 + 3.4, 1, 0, C.painting);
  r.vr(-7.985, 7.0, -7.985, 8.4, y0 + 2.5, y0 + 3.4, 1, 0, C.painting);
  r.vr(7.985, 4.6, 7.985, 6.0, y0 + 2.5, y0 + 3.4, -1, 0, C.painting);
  // ---- bar (back left): counter, back bar with lit bottles, stools on the hall side
  r.col(1).box(-7.7, -2.6, 11.6, 12.3, y0, y0 + 1.05, C.darkWood, { d0: { c: C.wainscot, tw: 1, th: 1.05 } });
  r.col('#e8e4dc').box(-7.75, -2.55, 11.5, 12.35, y0 + 1.05, y0 + 1.1, C.marble, { t: 1, bottom: true });
  r.solid(-7.75, -2.55, 11.5, 12.35, -1, y0 + 1.1);
  r.col(1).box(-7.7, -2.6, 13.65, 14, y0, y0 + 2.6, C.darkWood);
  r.vr(-7.5, 13.648, -2.8, 13.648, y0 + 1.0, y0 + 2.5, 0, -1, C.bottles, { tw: 1.6, th: 1.5, loc: true });
  r.solid(-7.7, -2.6, 13.65, 14, -1, y0 + 2.6);
  for (const u of [-7.0, -5.8, -4.6, -3.4]) {
    r.col(1).box(u - 0.17, u + 0.17, 10.93, 11.27, y0, y0 + 0.03, C.brass, { t: 0 });
    r.box(u - 0.025, u + 0.025, 11.075, 11.125, y0 + 0.03, y0 + 0.72, C.brass, { t: 0 });
    r.col('#8e1a22').box(u - 0.2, u + 0.2, 10.9, 11.3, y0 + 0.72, y0 + 0.8, C.fabric, { t: 0.5, bottom: true });
  }
  // ---- cashier cage (back right): counter with glass and brass bars, cash cabinet behind
  r.col(1).box(2.6, 7.7, 11.6, 12.3, y0, y0 + 1.1, C.darkWood, { d0: { c: C.wainscot, tw: 1, th: 1.1 } });
  r.col('#e8e4dc').box(2.55, 7.75, 11.55, 12.35, y0 + 1.1, y0 + 1.16, C.marble, { t: 1 });
  g.vr(2.6, 11.95, 7.7, 11.95, y0 + 1.16, y0 + 2.4, 0, -1, C.white);
  for (let i = 0; i <= 6; i++) {
    const u = Math.min(7.675, Math.max(2.625, 2.6 + (5.1 * i) / 6));
    r.col(1).box(u - 0.025, u + 0.025, 11.92, 11.98, y0 + 1.16, y0 + 2.4, C.brass, { t: 0 });
  }
  r.col(1).box(2.6, 7.7, 11.9, 12.0, y0 + 2.4, y0 + 2.46, C.brass, { t: 0, bottom: true });
  r.solid(2.6, 7.7, 11.6, 12.3, -1, y0 + 1.16, Mat.Wood);
  r.solid(2.6, 7.7, 11.6, 12.3, y0 + 1.16, y0 + 2.46, Mat.Glass);
  r.col('#8a9096').box(3, 7.4, 13.6, 14, y0, y0 + 2.2, C.steel, { d0: { c: C.cash, tw: 1, th: 0.55 } });
  r.solid(3, 7.4, 13.6, 14, -1, y0 + 2.2, Mat.Metal);
  // ---- glass doors held open against the room side of the doorway
  for (const s of [-1, 1]) {
    const u = s * 1.24;
    r.col(1);
    r.box(u - 0.03, u + 0.03, 0.32, 0.38, y0, y0 + 2.45, C.brass, { t: 0 });
    r.box(u - 0.03, u + 0.03, 1.44, 1.5, y0, y0 + 2.45, C.brass, { t: 0 });
    r.box(u - 0.03, u + 0.03, 0.38, 1.44, y0, y0 + 0.12, C.brass, { t: 0 });
    r.box(u - 0.03, u + 0.03, 0.38, 1.44, y0 + 2.35, y0 + 2.45, C.brass, { t: 0 });
    r.box(u - s * 0.08 - 0.015, u - s * 0.08 + 0.015, 0.6, 1.3, y0 + 1.0, y0 + 1.04, C.brass, { t: 0 });
    g.vr(u, 0.38, u, 1.44, y0 + 0.12, y0 + 2.35, 1, 0, C.white);
    r.solid(u - 0.03, u + 0.03, 0.32, 1.5, -1, y0 + 2.45, Mat.Glass);
  }
  // ---- crystal chandeliers
  for (const [u, d] of [
    [-3, 6],
    [3, 6],
    [0, 10],
    [0, 2.8],
  ]) {
    r.col(1).box(u - 0.012, u + 0.012, d - 0.012, d + 0.012, y0 + H - 0.45, y0 + H, C.brass, { t: 0 });
    for (const [w, a, b] of [
      [0.5, H - 0.55, H - 0.45],
      [0.4, H - 0.85, H - 0.55],
      [0.2, H - 1.05, H - 0.85],
    ])
      r.box(u - w, u + w, d - w, d + w, y0 + a, y0 + b, C.crystal, { t: 0, bottom: true });
    r.box(u - 0.53, u + 0.53, d - 0.53, d + 0.53, y0 + H - 0.47, y0 + H - 0.43, C.brass, { t: 0 });
  }
  // ---- potted palms by the windows, red runner from the door
  for (const s of [-1, 1]) {
    const u = s * 6.8,
      d = 1.2;
    r.col('#7b4a2c').box(u - 0.25, u + 0.25, d - 0.25, d + 0.25, y0, y0 + 0.5, C.wood, { t: 0 });
    r.col('#5a3a22').box(u - 0.05, u + 0.05, d - 0.05, d + 0.05, y0 + 0.5, y0 + 1.4, C.wood, { t: 0 });
    r.col('#2f6b34').box(u - 0.5, u + 0.5, d - 0.5, d + 0.5, y0 + 1.3, y0 + 1.6, C.fabric, { t: 0.5, bottom: true });
    r.col('#3f7a3a').box(u - 0.32, u + 0.32, d - 0.32, d + 0.32, y0 + 1.6, y0 + 1.9, C.fabric, { t: 0.5 });
    r.solid(u - 0.3, u + 0.3, d - 0.3, d + 0.3, -1, y0 + 1.2);
  }
  r.col('#8a1c1c').hr(-1, 1, 0.35, 4.0, y0 + 0.02, true, C.carpet, 1, 1);
}

/** Apartment street door leaf in its hinge frame: x along U from the hinge (u = +door; the leaf spans -x), z along F from
 *  the room face of the front wall (d = 0.3), y absolute. Rotating about +y swings it into the room. */
function aptDoorGeometry(p: Place): THREE.BufferGeometry {
  const b = new GeoBuf(256);
  const L = 2 * p.door - 0.01,
    y0 = p.y0,
    hx = -L + 0.1,
    hy = y0 + 1.0;
  b.color(0.16, 0.38, 0.27); // Parisian green
  abox(b, -L, 0, y0, y0 + DOOR_H - 0.02, 0.004, 0.06, C.doorPanel);
  b.color(0.8, 0.66, 0.34);
  // escutcheons and lever handles on both faces (levers point towards the hinge)
  abox(b, hx - 0.025, hx + 0.025, hy - 0.12, hy + 0.06, -0.008, 0.004, C.brass);
  abox(b, hx - 0.025, hx + 0.025, hy - 0.12, hy + 0.06, 0.06, 0.072, C.brass);
  abox(b, hx - 0.012, hx + 0.012, hy - 0.012, hy + 0.012, -0.06, -0.008, C.brass);
  abox(b, hx - 0.012, hx + 0.13, hy - 0.012, hy + 0.012, -0.075, -0.05, C.brass);
  abox(b, hx - 0.012, hx + 0.012, hy - 0.012, hy + 0.012, 0.072, 0.12, C.brass);
  abox(b, hx - 0.012, hx + 0.13, hy - 0.012, hy + 0.012, 0.11, 0.135, C.brass);
  // kick plate and letter slot on the street face
  abox(b, -L + 0.06, -0.06, y0 + 0.02, y0 + 0.2, -0.006, 0.004, C.brass);
  abox(b, -L / 2 - 0.15, -L / 2 + 0.15, y0 + 1.25, y0 + 1.3, -0.008, 0.004, C.brass);
  return b.toGeometry();
}

function vaultDoorGeometry(p: Place): THREE.BufferGeometry {
  // door frame: x along U from the hinge (u = -DOOR_R), z along F from the lobby face (d = vault.d0), y absolute
  const b = new GeoBuf(1024);
  const R = DOOR_R,
    cx = R,
    cy = p.y0 + VAULT_YC,
    T = DOOR_T,
    N = 40;
  const vc = C.vault,
    sc = C.steel;
  const pol = (c: Cell, a: number, rr: number): [number, number] => [
    (c.u0 + c.u1) / 2 + Math.cos(a) * rr * ((c.u1 - c.u0) / 2),
    (c.v0 + c.v1) / 2 + Math.sin(a) * rr * ((c.v1 - c.v0) / 2),
  ];
  b.color(0.85, 0.86, 0.88);
  for (let k = 0; k < N; k++) {
    const a0 = (k / N) * Math.PI * 2,
      a1 = ((k + 1) / N) * Math.PI * 2;
    const x0 = cx + Math.cos(a0) * R,
      y0 = cy + Math.sin(a0) * R,
      x1 = cx + Math.cos(a1) * R,
      y1 = cy + Math.sin(a1) * R;
    quadUV(
      b,
      [
        [cx, cy, 0],
        [x0, y0, 0],
        [x1, y1, 0],
        [x1, y1, 0],
      ],
      [pol(vc, 0, 0), pol(vc, -a0, 1), pol(vc, -a1, 1), pol(vc, -a1, 1)],
      [0, 0, -1],
    );
    quadUV(
      b,
      [
        [cx, cy, T],
        [x0, y0, T],
        [x1, y1, T],
        [x1, y1, T],
      ],
      [pol(sc, 0, 0), pol(sc, a0, 1), pol(sc, a1, 1), pol(sc, a1, 1)],
      [0, 0, 1],
    );
    const am = (a0 + a1) / 2;
    quadUV(
      b,
      [
        [x0, y0, 0],
        [x1, y1, 0],
        [x1, y1, T],
        [x0, y0, T],
      ],
      [
        [cu(sc, k / N), sc.v0],
        [cu(sc, (k + 1) / N), sc.v0],
        [cu(sc, (k + 1) / N), sc.v1],
        [cu(sc, k / N), sc.v1],
      ],
      [Math.cos(am), Math.sin(am), 0],
    );
  }
  b.color(0.75, 0.68, 0.45);
  abox(b, cx - 0.42, cx + 0.42, cy - 0.025, cy + 0.025, -0.07, 0, C.brass);
  abox(b, cx - 0.025, cx + 0.025, cy - 0.42, cy + 0.42, -0.07, 0, C.brass);
  abox(b, cx - 0.08, cx + 0.08, cy - 0.08, cy + 0.08, -0.11, 0, C.brass);
  b.color(0.35, 0.37, 0.4);
  for (const y of [cy - 0.6, cy + 0.35]) abox(b, -0.09, 0.07, y, y + 0.28, -0.1, 0.03, C.steel);
  return b.toGeometry();
}

// =============================================================================================
// Colliders (called from city.ts buildLot instead of the lot's solid prism)
function clipHalf(pts: P2[], f: (q: P2) => number): P2[] {
  const out: P2[] = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i],
      b = pts[(i + 1) % pts.length];
    const fa = f(a),
      fb = f(b);
    if (fa >= 0) out.push(a);
    if (fa >= 0 !== fb >= 0) {
      const t = fa / (fa - fb);
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
  }
  return out;
}
function area2(pts: P2[]) {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i],
      q = pts[(i + 1) % pts.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}

/** place index → collider of the apartment street door leaf (switched off while it is open) */
const DOOR_COL = new Map<number, number>();

/** Solid prisms of a lot that holds a place: building around the room, front wall with door and windows, furniture. */
export function addPlaceColliders(p: Place, poly: P2[], top: number) {
  const { W, D, H, y0 } = p,
    hw = W / 2,
    yt = y0 + H + 0.2;
  addPoly(poly, yt, top, Mat.Stone);
  const loc = poly.map(([x, z]) => toLocal(p, x, z));
  const pieces = [
    clipHalf(loc, (q) => -hw - q[0]),
    clipHalf(loc, (q) => q[0] - hw),
    clipHalf(
      clipHalf(
        clipHalf(loc, (q) => q[0] + hw),
        (q) => hw - q[0],
      ),
      (q) => q[1] - D,
    ),
  ];
  for (const pc of pieces)
    if (pc.length >= 3 && Math.abs(area2(pc)) > 0.02)
      addPoly(
        pc.map(([u, d]) => toWorld(p, u, d)),
        -1,
        yt,
        Mat.Stone,
      );
  const box = (u0: number, u1: number, d0: number, d1: number, ya: number, yb: number, m: Mat) =>
    addPoly([toWorld(p, u0, d0), toWorld(p, u1, d0), toWorld(p, u1, d1), toWorld(p, u0, d1)], ya, yb, m);
  // front wall: solid except the door (lintel above it); windows are glass between sill and head
  const { door, win } = placeHoles(p);
  for (const s of strips(-hw, hw, [door, ...win])) {
    const h = s.hs[0];
    if (!h) box(s.a, s.b, 0, 0.3, -1, yt, Mat.Stone);
    else if (h === door) box(s.a, s.b, 0, 0.3, y0 + DOOR_H, yt, Mat.Stone);
    else {
      box(s.a, s.b, 0, 0.3, -1, h.y0, Mat.Stone);
      box(s.a, s.b, 0, 0.3, h.y0, h.y1, Mat.Glass);
      box(s.a, s.b, 0, 0.3, h.y1, yt, Mat.Stone);
    }
  }
  // apartment street door leaf (closed at start; setDoor switches it off while open)
  if (p.kind === 'apt') DOOR_COL.set(p.i, box(-p.door, p.door, 0.26, 0.36, -1, y0 + DOOR_H, Mat.Wood));
  // bank vault wall: open gap u0..u1 (the door has no collider), lintel above the round opening
  if (p.vault) {
    const v = p.vault;
    box(-hw, v.u0, v.d0, v.d1, -1, yt, Mat.Stone);
    box(v.u1, hw, v.d0, v.d1, -1, yt, Mat.Stone);
    box(v.u0, v.u1, v.d0, v.d1, y0 + 2.15, yt, Mat.Metal);
  }
  for (const s of furnish(p).solids) box(s.u0, s.u1, s.d0, s.d1, s.y0, s.y1, s.m);
}

// =============================================================================================
// Materials and meshes
function roomMaterial(map: THREE.Texture, fill: number, amb: number, direct: number, glow: number) {
  const m = new THREE.MeshStandardMaterial({ map, vertexColors: true, roughness: 0.82, metalness: 0 });
  const uni = { uFill: { value: fill }, uAmb: { value: amb }, uDirect: { value: direct }, uGlow: { value: glow } };
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, uni);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uFill;\nuniform float uAmb;\nuniform float uDirect;\nuniform float uGlow;')
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
        totalEmissiveRadiance += diffuseColor.rgb * uFill * vec3(1.0, 0.93, 0.82);
        #ifdef USE_MAP
        if (vMapUv.y < 0.25) totalEmissiveRadiance += diffuseColor.rgb * uGlow * smoothstep(0.3, 0.6, max(diffuseColor.r, max(diffuseColor.g, diffuseColor.b)));
        #endif`,
      )
      .replace(
        '#include <lights_fragment_end>',
        `#include <lights_fragment_end>
        reflectedLight.directDiffuse *= uDirect;
        reflectedLight.directSpecular *= uDirect;
        reflectedLight.indirectDiffuse *= uAmb;
        reflectedLight.indirectSpecular *= uAmb;`,
      );
  };
  m.customProgramCacheKey = () => 'paname-room';
  return { m, uni };
}

function staticMesh(geo: THREE.BufferGeometry, mat: THREE.Material, name: string) {
  const m = new THREE.Mesh(geo, mat);
  m.name = name;
  m.castShadow = false;
  m.receiveShadow = false;
  m.matrixAutoUpdate = false;
  m.updateMatrix();
  return m;
}

/** Copies the quads of src (built only with quad()) into dst. */
function appendQuads(dst: GeoBuf, src: GeoBuf) {
  const P = src.pos,
    N = src.nor;
  for (let k = 0; k + 3 < src.nv; k += 4) {
    const i = k * 3;
    dst.color(src.col[i], src.col[i + 1], src.col[i + 2]);
    dst.quad(P[i], P[i + 1], P[i + 2], P[i + 3], P[i + 4], P[i + 5], P[i + 6], P[i + 7], P[i + 8], P[i + 9], P[i + 10], P[i + 11], 0, 0, 1, 1, N[i], N[i + 1], N[i + 2]);
  }
}

const NEAR = 95;

export function buildInteriors(mats: CityMats): Interiors {
  void mats;
  const group = new THREE.Group();
  group.name = 'interiors';
  const places = getPlaces();

  const atlas = new THREE.CanvasTexture(drawAtlas());
  atlas.colorSpace = THREE.SRGBColorSpace;
  atlas.anisotropy = 8;
  const signTex = new THREE.CanvasTexture(drawSigns(places));
  signTex.colorSpace = THREE.SRGBColorSpace;
  signTex.anisotropy = 8;

  const inMat = roomMaterial(atlas, 0.95, 0.3, 0, 2.2).m;
  const outMat = roomMaterial(atlas, 0, 1, 1, 1.2).m;
  const signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 0.3, roughness: 0.5, alphaTest: 0.5 });
  const glassMat = new THREE.MeshStandardMaterial({
    color: 0x9fb6bd,
    roughness: 0.05,
    metalness: 0.1,
    transparent: true,
    opacity: 0.2,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  const sfB = new GeoBuf(8192),
    shB = new GeoBuf(8192),
    glB = new GeoBuf(512),
    sgB = new GeoBuf(256);
  const rooms: { g: THREE.Group; x: number; z: number }[] = [];
  const vaults = new Map<number, { mesh: THREE.Mesh; base: THREE.Matrix4; k: number }>();
  const doors = new Map<number, { mesh: THREE.Mesh; base: THREE.Matrix4; k: number }>();

  for (const p of places) {
    buildFront(p, new RB(p, sfB), new RB(p, shB), new RB(p, glB), new RB(p, sgB));
    buildShell(p, new RB(p, shB));
    const f = furnish(p);
    appendQuads(glB, f.glass);
    const g = new THREE.Group();
    g.name = `room-${p.i}-${p.kind}`;
    g.add(staticMesh(f.b.toGeometry(), inMat, 'furniture'));
    if (p.vault) {
      const mesh = new THREE.Mesh(vaultDoorGeometry(p), inMat);
      mesh.name = 'vault-door';
      mesh.castShadow = mesh.receiveShadow = false;
      mesh.matrixAutoUpdate = false;
      const [hx, hz] = toWorld(p, -DOOR_R, p.vault.d0);
      const base = new THREE.Matrix4()
        .makeTranslation(hx, 0, hz)
        .multiply(new THREE.Matrix4().makeBasis(new THREE.Vector3(p.ux, 0, p.uz), new THREE.Vector3(0, 1, 0), new THREE.Vector3(p.fx, 0, p.fz)));
      mesh.matrix.copy(base);
      mesh.matrixWorldNeedsUpdate = true;
      g.add(mesh);
      vaults.set(p.i, { mesh, base, k: 0 });
    }
    if (p.kind === 'apt') {
      // street door: seen from the street too, so it lives in the always-visible group
      const mesh = new THREE.Mesh(aptDoorGeometry(p), inMat);
      mesh.name = 'apt-door';
      mesh.castShadow = mesh.receiveShadow = false;
      mesh.matrixAutoUpdate = false;
      const [hx, hz] = toWorld(p, p.door, 0.3);
      const base = new THREE.Matrix4()
        .makeTranslation(hx, 0, hz)
        .multiply(new THREE.Matrix4().makeBasis(new THREE.Vector3(p.ux, 0, p.uz), new THREE.Vector3(0, 1, 0), new THREE.Vector3(p.fx, 0, p.fz)));
      mesh.matrix.copy(base);
      mesh.matrixWorldNeedsUpdate = true;
      group.add(mesh);
      doors.set(p.i, { mesh, base, k: 0 });
    }
    const c = placeCenter(p);
    g.visible = false;
    group.add(g);
    rooms.push({ g, x: c.x, z: c.z });
  }
  group.add(staticMesh(sfB.toGeometry(), outMat, 'storefronts'));
  group.add(staticMesh(shB.toGeometry(), inMat, 'room-shells'));
  group.add(staticMesh(sgB.toGeometry(), signMat, 'place-signs'));
  const glass = staticMesh(glB.toGeometry(), glassMat, 'place-glass');
  glass.renderOrder = 2;
  group.add(glass);

  const rot = new THREE.Matrix4();
  return {
    group,
    update(camX: number, camZ: number) {
      for (const r of rooms) {
        const v = (camX - r.x) ** 2 + (camZ - r.z) ** 2 < NEAR * NEAR;
        if (r.g.visible !== v) r.g.visible = v;
      }
    },
    setVault(place: number, open01: number) {
      const v = vaults.get(place);
      if (!v) return;
      const k = Math.max(0, Math.min(1, open01));
      if (Math.abs(k - v.k) < 1e-4) return;
      v.k = k;
      v.mesh.matrix.copy(v.base).multiply(rot.makeRotationY(k * 1.75));
      v.mesh.matrixWorldNeedsUpdate = true;
    },
    setDoor(place: number, open01: number) {
      const v = doors.get(place);
      if (!v) return;
      const k = Math.max(0, Math.min(1, open01));
      if (Math.abs(k - v.k) < 1e-4) return;
      v.k = k;
      v.mesh.matrix.copy(v.base).multiply(rot.makeRotationY(k * 1.62));
      v.mesh.matrixWorldNeedsUpdate = true;
      const id = DOOR_COL.get(place);
      if (id !== undefined) setColliderOn(id, k < 0.05);
    },
  };
}
