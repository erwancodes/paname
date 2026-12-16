import * as THREE from 'three';
import { Rng } from './util';

type Ctx = CanvasRenderingContext2D;

function canvas(w: number, h: number) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d', { willReadFrequently: true })!;
  return { c, g };
}

function tex(c: HTMLCanvasElement, srgb = true, repeat = true) {
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 8;
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.needsUpdate = true;
  return t;
}

/** Grayscale height canvas -> tangent-space normal map. */
function heightToNormal(h: HTMLCanvasElement, strength: number, wrap = true) {
  const w = h.width,
    hh = h.height;
  const src = h.getContext('2d')!.getImageData(0, 0, w, hh).data;
  const { c, g } = canvas(w, hh);
  const out = g.createImageData(w, hh);
  const H = (x: number, y: number) => {
    if (wrap) {
      x = (x + w) % w;
      y = (y + hh) % hh;
    } else {
      x = Math.max(0, Math.min(w - 1, x));
      y = Math.max(0, Math.min(hh - 1, y));
    }
    return src[(y * w + x) * 4] / 255;
  };
  for (let y = 0; y < hh; y++) {
    for (let x = 0; x < w; x++) {
      const dx = (H(x + 1, y) - H(x - 1, y)) * strength;
      const dy = (H(x, y + 1) - H(x, y - 1)) * strength;
      let nx = -dx,
        ny = dy,
        nz = 1;
      const l = Math.hypot(nx, ny, nz);
      nx /= l;
      ny /= l;
      nz /= l;
      const i = (y * w + x) * 4;
      out.data[i] = (nx * 0.5 + 0.5) * 255;
      out.data[i + 1] = (ny * 0.5 + 0.5) * 255;
      out.data[i + 2] = (nz * 0.5 + 0.5) * 255;
      out.data[i + 3] = 255;
    }
  }
  g.putImageData(out, 0, 0);
  return c;
}

function speckle(g: Ctx, w: number, h: number, rng: Rng, n: number, colors: string[], sMin: number, sMax: number, alpha = 1) {
  g.globalAlpha = alpha;
  for (let i = 0; i < n; i++) {
    g.fillStyle = colors[Math.floor(rng.next() * colors.length)];
    const s = rng.range(sMin, sMax);
    g.fillRect(rng.next() * w, rng.next() * h, s, s);
  }
  g.globalAlpha = 1;
}

function blotches(g: Ctx, w: number, h: number, rng: Rng, n: number, color: string, rMin: number, rMax: number, alpha: number) {
  for (let i = 0; i < n; i++) {
    const x = rng.next() * w,
      y = rng.next() * h,
      r = rng.range(rMin, rMax);
    const gr = g.createRadialGradient(x, y, 0, x, y, r);
    gr.addColorStop(0, color);
    gr.addColorStop(1, 'rgba(0,0,0,0)');
    g.globalAlpha = alpha;
    g.fillStyle = gr;
    // draw wrapped copies so it tiles
    for (const ox of [-w, 0, w]) for (const oy of [-h, 0, h]) {
      g.save();
      g.translate(ox, oy);
      g.fillRect(x - r, y - r, r * 2, r * 2);
      g.restore();
    }
  }
  g.globalAlpha = 1;
}

export interface PBRSet {
  map: THREE.Texture;
  normalMap?: THREE.Texture;
  roughnessMap?: THREE.Texture;
  emissiveMap?: THREE.Texture;
}

// ---------------------------------------------------------------------------------------------
// Haussmann facade: tile = 4 bays x 4 floors. Bay = 3.4 m, floor = 3.1 m.
export const FACADE_BAY = 3.4;
export const FACADE_FLOOR = 3.1;
export const FACADE_TILE_BAYS = 4;
export const FACADE_TILE_FLOORS = 4;

export function makeFacade(seed: number, style: 'classic' | 'ornate' | 'palace' = 'classic'): PBRSet {
  const rng = new Rng(seed);
  const W = 1024,
    H = 1024,
    cw = W / 4,
    ch = H / 4;
  const col = canvas(W, H),
    hei = canvas(W, H),
    rou = canvas(W, H),
    emi = canvas(W, H);
  const g = col.g,
    hg = hei.g,
    rg = rou.g,
    eg = emi.g;
  // base stone
  const stone = style === 'palace' ? '#ddd2bb' : '#e3d9c4';
  g.fillStyle = stone;
  g.fillRect(0, 0, W, H);
  blotches(g, W, H, rng, 60, 'rgba(120,105,80,0.5)', 20, 90, 0.12);
  blotches(g, W, H, rng, 40, 'rgba(255,250,235,0.6)', 20, 80, 0.15);
  speckle(g, W, H, rng, 9000, ['#cfc3aa', '#efe7d6', '#bfb39a'], 1, 2.5, 0.5);
  hg.fillStyle = '#8c8c8c';
  hg.fillRect(0, 0, W, H);
  speckle(hg, W, H, rng, 6000, ['#7a7a7a', '#9a9a9a'], 1, 3, 0.6);
  rg.fillStyle = '#e8e8e8';
  rg.fillRect(0, 0, W, H);
  eg.fillStyle = '#000';
  eg.fillRect(0, 0, W, H);

  // stone courses
  for (let y = 0; y < H; y += ch / 6) {
    g.fillStyle = 'rgba(90,75,55,0.22)';
    g.fillRect(0, Math.round(y), W, 2);
    hg.fillStyle = '#5a5a5a';
    hg.fillRect(0, Math.round(y), W, 2);
    const off = (Math.round(y / (ch / 6)) % 2) * 40;
    for (let x = off; x < W; x += 80) {
      g.fillRect(x, Math.round(y), 2, ch / 6);
      hg.fillRect(x, Math.round(y), 2, ch / 6);
    }
  }

  for (let fy = 0; fy < 4; fy++) {
    for (let bx = 0; bx < 4; bx++) {
      const x0 = bx * cw,
        y0 = fy * ch;
      // string course band at the bottom of each floor
      g.fillStyle = 'rgba(255,250,240,0.55)';
      g.fillRect(x0, y0 + ch - 10, cw, 7);
      g.fillStyle = 'rgba(60,45,30,0.45)';
      g.fillRect(x0, y0 + ch - 3, cw, 3);
      hg.fillStyle = '#d0d0d0';
      hg.fillRect(x0, y0 + ch - 10, cw, 7);
      hg.fillStyle = '#404040';
      hg.fillRect(x0, y0 + ch - 3, cw, 3);

      const ww = style === 'palace' ? 92 : 98,
        wh = style === 'palace' ? 196 : 186;
      const wx = x0 + (cw - ww) / 2,
        wyb = y0 + ch - 14,
        wy = wyb - wh;
      // surround
      const sur = 13;
      g.fillStyle = '#efe8d8';
      g.fillRect(wx - sur, wy - sur, ww + sur * 2, wh + sur);
      g.fillStyle = 'rgba(70,55,35,0.35)';
      g.fillRect(wx - sur, wy - sur, 3, wh + sur);
      g.fillRect(wx + ww + sur - 3, wy - sur, 3, wh + sur);
      hg.fillStyle = '#c8c8c8';
      hg.fillRect(wx - sur, wy - sur, ww + sur * 2, wh + sur);
      // lintel / pediment
      const ornate = style !== 'classic' || (fy % 2 === 0 && rng.chance(0.6));
      if (ornate) {
        g.fillStyle = '#f3ede0';
        g.beginPath();
        if (style === 'palace' || rng.chance(0.5)) {
          g.moveTo(wx - sur - 8, wy - sur - 2);
          g.lineTo(wx + ww / 2, wy - sur - 26);
          g.lineTo(wx + ww + sur + 8, wy - sur - 2);
        } else {
          g.ellipse(wx + ww / 2, wy - sur - 2, ww / 2 + sur + 8, 20, 0, Math.PI, 0);
        }
        g.closePath();
        g.fill();
        g.fillStyle = 'rgba(60,45,30,0.4)';
        g.fillRect(wx - sur - 8, wy - sur - 2, ww + sur * 2 + 16, 4);
        hg.fillStyle = '#e8e8e8';
        hg.fillRect(wx - sur - 8, wy - sur - 22, ww + sur * 2 + 16, 22);
      } else {
        g.fillStyle = '#f1ebdd';
        g.fillRect(wx - sur - 6, wy - sur - 10, ww + sur * 2 + 12, 10);
        // keystone
        g.fillRect(wx + ww / 2 - 9, wy - sur - 12, 18, 24);
        g.fillStyle = 'rgba(60,45,30,0.35)';
        g.fillRect(wx - sur - 6, wy - sur, ww + sur * 2 + 12, 2);
        hg.fillStyle = '#e0e0e0';
        hg.fillRect(wx - sur - 6, wy - sur - 10, ww + sur * 2 + 12, 10);
      }
      // glass
      const lit = rng.chance(0.38);
      const gr = g.createLinearGradient(0, wy, 0, wyb);
      const tint = rng.range(0, 1);
      gr.addColorStop(0, `rgb(${70 + tint * 30},${85 + tint * 25},${100 + tint * 20})`);
      gr.addColorStop(0.45, '#1c232b');
      gr.addColorStop(1, '#0d1115');
      g.fillStyle = gr;
      g.fillRect(wx, wy, ww, wh);
      // diagonal reflection streak
      g.save();
      g.beginPath();
      g.rect(wx, wy, ww, wh);
      g.clip();
      g.fillStyle = 'rgba(200,215,230,0.10)';
      g.beginPath();
      const s0 = rng.range(-40, 40);
      g.moveTo(wx + s0, wyb);
      g.lineTo(wx + s0 + 40, wyb);
      g.lineTo(wx + s0 + 110, wy);
      g.lineTo(wx + s0 + 70, wy);
      g.fill();
      g.restore();
      // curtains
      const curt = rng.chance(0.7);
      const curtCol = rng.pick(['#e9e2d2', '#d8cdb8', '#b8a88f', '#8f3b35', '#d9d4c7']);
      if (curt) {
        g.globalAlpha = 0.38;
        g.fillStyle = curtCol;
        const cwid = rng.range(14, 34);
        g.fillRect(wx + 3, wy + 3, cwid, wh - 6);
        g.fillRect(wx + ww - 3 - cwid, wy + 3, cwid, wh - 6);
        g.globalAlpha = 1;
      }
      hg.fillStyle = '#202020';
      hg.fillRect(wx, wy, ww, wh);
      rg.fillStyle = '#141414';
      rg.fillRect(wx, wy, ww, wh);
      if (lit) {
        const warm = rng.pick(['#ffcf8a', '#ffd9a0', '#ffe6bf', '#ffc070', '#cfe2ff', '#ffdcae']);
        const eg2 = eg.createLinearGradient(0, wy, 0, wyb);
        eg2.addColorStop(0, warm);
        eg2.addColorStop(1, '#6b4a24');
        eg.fillStyle = eg2;
        eg.fillRect(wx, wy, ww, wh);
        if (curt) {
          eg.fillStyle = 'rgba(80,45,20,0.6)';
          const cwid = rng.range(14, 30);
          eg.fillRect(wx + 3, wy + 3, cwid, wh - 6);
          eg.fillRect(wx + ww - 3 - cwid, wy + 3, cwid, wh - 6);
        }
        // silhouette sometimes
        if (rng.chance(0.15)) {
          eg.fillStyle = 'rgba(20,10,5,0.85)';
          const px = wx + rng.range(25, ww - 25);
          eg.beginPath();
          eg.arc(px, wyb - 120, 10, 0, Math.PI * 2);
          eg.fill();
          eg.fillRect(px - 16, wyb - 108, 32, 90);
        }
      }
      // frames (cream), mullion and transoms
      const frame = '#ece6da';
      g.fillStyle = frame;
      eg.fillStyle = '#000';
      const fr = (x: number, y: number, w: number, h: number) => {
        g.fillRect(x, y, w, h);
        eg.fillRect(x, y, w, h);
        hg.fillStyle = '#707070';
        hg.fillRect(x, y, w, h);
        rg.fillStyle = '#909090';
        rg.fillRect(x, y, w, h);
      };
      fr(wx, wy, ww, 5);
      fr(wx, wyb - 5, ww, 5);
      fr(wx, wy, 5, wh);
      fr(wx + ww - 5, wy, 5, wh);
      fr(wx + ww / 2 - 2, wy, 4, wh);
      for (let k = 1; k < 4; k++) fr(wx, wy + (wh * k) / 4 - 1, ww, 3);
      // wrought-iron guard rail across the lower part
      const ry = wyb - 72;
      g.fillStyle = '#15171a';
      eg.fillStyle = '#000';
      const rail = (x: number, y: number, w: number, h: number) => {
        g.fillRect(x, y, w, h);
        eg.fillRect(x, y, w, h);
        hg.fillStyle = '#b0b0b0';
        hg.fillRect(x, y, w, h);
        rg.fillStyle = '#7a7a7a';
        rg.fillRect(x, y, w, h);
      };
      rail(wx - 6, ry, ww + 12, 4);
      rail(wx - 6, wyb - 6, ww + 12, 3);
      for (let x = wx - 4; x < wx + ww + 6; x += 7) rail(x, ry, 2, 66);
      g.strokeStyle = '#15171a';
      g.lineWidth = 2;
      for (let x = wx + 4; x < wx + ww; x += 22) {
        g.beginPath();
        g.ellipse(x + 7, ry + 30, 7, 14, 0, 0, Math.PI * 2);
        g.stroke();
      }
    }
  }
  return {
    map: tex(col.c),
    normalMap: tex(heightToNormal(hei.c, 3.2), false),
    roughnessMap: tex(rou.c, false),
    emissiveMap: tex(emi.c),
  };
}

// ---------------------------------------------------------------------------------------------
// Ground floor shops: tile = 2 shops (13.6 m) x 4.6 m
export const SHOP_TILE_W = 13.6;
export const SHOP_H = 4.6;
const SHOPS: [string, string, string][] = [
  ['BOULANGERIE', '#3b2a1e', '#e9c46a'],
  ['PHARMACIE', '#0f5132', '#ffffff'],
  ['TABAC', '#7a1d1d', '#ffd166'],
  ['BRASSERIE', '#1d3b2a', '#f1e3c6'],
  ['CAFÉ', '#5c1a1b', '#f4e1c1'],
  ['FROMAGERIE', '#2a3d5c', '#f4e9cd'],
  ['LIBRAIRIE', '#1a1a1a', '#e5c07b'],
  ['BISTROT', '#173f35', '#f6d49a'],
  ['PÂTISSERIE', '#e8b4c0', '#5a2333'],
  ['BOUCHERIE', '#8b1e1e', '#ffffff'],
  ['FLEURISTE', '#2f4f2f', '#f3e9d2'],
  ['CAVE À VINS', '#4a1028', '#f0d9a8'],
  ['CRÊPERIE', '#22415e', '#ffe8b0'],
  ['PRESSING', '#ececec', '#1f3a5f'],
  ['ÉPICERIE', '#355e3b', '#fff3c4'],
  ['OPTICIEN', '#101820', '#c0d6e4'],
  ['BAR-TABAC', '#6b1010', '#ffd27a'],
  ['CHOCOLATIER', '#3c2415', '#e3b778'],
];

export function makeShopfront(seed: number): PBRSet {
  const rng = new Rng(seed);
  const W = 1024,
    H = 384;
  const col = canvas(W, H),
    hei = canvas(W, H),
    rou = canvas(W, H),
    emi = canvas(W, H);
  const g = col.g,
    hg = hei.g,
    rg = rou.g,
    eg = emi.g;
  g.fillStyle = '#ddd2bb';
  g.fillRect(0, 0, W, H);
  speckle(g, W, H, rng, 5000, ['#cfc3aa', '#e9e0cd', '#bfb39a'], 1, 2.5, 0.5);
  hg.fillStyle = '#8c8c8c';
  hg.fillRect(0, 0, W, H);
  rg.fillStyle = '#e8e8e8';
  rg.fillRect(0, 0, W, H);
  eg.fillStyle = '#000';
  eg.fillRect(0, 0, W, H);
  // rustication grooves
  for (let y = 18; y < H; y += 34) {
    g.fillStyle = 'rgba(70,55,35,0.45)';
    g.fillRect(0, y, W, 3);
    hg.fillStyle = '#303030';
    hg.fillRect(0, y, W, 3);
  }
  // top band (entablature)
  g.fillStyle = '#efe7d6';
  g.fillRect(0, 0, W, 16);
  g.fillStyle = 'rgba(60,45,30,0.5)';
  g.fillRect(0, 16, W, 3);
  const sw = W / 2;
  for (let s = 0; s < 2; s++) {
    const x0 = s * sw;
    const porte = rng.chance(0.18);
    if (porte) {
      // porte cochère: big carriage door with arch
      const dw = 200,
        dh = 300;
      const dx = x0 + (sw - dw) / 2,
        dy = H - dh;
      g.fillStyle = '#efe8d8';
      g.fillRect(dx - 16, dy - 16, dw + 32, dh + 16);
      const doorCol = rng.pick(['#1f3b2c', '#1d2b45', '#3b2416', '#2a2a2a', '#5a1d1d']);
      g.fillStyle = doorCol;
      g.beginPath();
      g.moveTo(dx, H);
      g.lineTo(dx, dy + 60);
      g.ellipse(dx + dw / 2, dy + 60, dw / 2, 60, 0, Math.PI, 0);
      g.lineTo(dx + dw, H);
      g.fill();
      g.strokeStyle = 'rgba(255,255,255,0.12)';
      g.lineWidth = 3;
      for (let k = 0; k < 2; k++) {
        const px = dx + 14 + k * (dw / 2);
        g.strokeRect(px, dy + 110, dw / 2 - 28, 70);
        g.strokeRect(px, dy + 200, dw / 2 - 28, 80);
      }
      g.fillStyle = '#000';
      g.fillRect(dx + dw / 2 - 1, dy + 60, 2, dh - 60);
      g.fillStyle = '#c9a227';
      g.beginPath();
      g.arc(dx + dw / 2 - 14, dy + 190, 5, 0, Math.PI * 2);
      g.arc(dx + dw / 2 + 14, dy + 190, 5, 0, Math.PI * 2);
      g.fill();
      hg.fillStyle = '#404040';
      hg.fillRect(dx, dy + 10, dw, dh);
      rg.fillStyle = '#909090';
      rg.fillRect(dx, dy + 10, dw, dh);
      // address plaque
      g.fillStyle = '#1b3a7a';
      g.fillRect(dx + dw + 22, dy + 40, 34, 26);
      g.fillStyle = '#fff';
      g.font = 'bold 18px Arial';
      g.textAlign = 'center';
      g.fillText(String(rng.int(1, 180)), dx + dw + 39, dy + 60);
      continue;
    }
    const [name, bg, fg] = rng.pick(SHOPS);
    // shop frame (painted wood)
    const fx = x0 + 22,
      fw = sw - 44,
      fy = 40,
      fh = H - 40;
    g.fillStyle = bg;
    g.fillRect(fx, fy, fw, fh);
    // sign band
    g.fillStyle = 'rgba(255,255,255,0.08)';
    g.fillRect(fx, fy, fw, 64);
    g.fillStyle = fg;
    g.font = `bold ${name.length > 10 ? 38 : 46}px Georgia, 'Times New Roman', serif`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(name, fx + fw / 2, fy + 34);
    eg.fillStyle = fg;
    eg.font = g.font;
    eg.textAlign = 'center';
    eg.textBaseline = 'middle';
    eg.globalAlpha = 0.85;
    eg.fillText(name, fx + fw / 2, fy + 34);
    eg.globalAlpha = 1;
    // window + door
    const doorLeft = rng.chance(0.5);
    const dw = 82;
    const gx = doorLeft ? fx + dw + 30 : fx + 16,
      gy = fy + 80,
      gw = fw - dw - 46,
      gh = fh - 110;
    const dx = doorLeft ? fx + 16 : fx + fw - dw - 16;
    const lightCol = rng.pick(['#ffd9a0', '#fff0d0', '#ffe2b8', '#f6f2ff']);
    const drawInterior = (ctx: Ctx, emissive: boolean) => {
      const gr = ctx.createLinearGradient(0, gy, 0, gy + gh);
      if (emissive) {
        gr.addColorStop(0, lightCol);
        gr.addColorStop(1, '#5a3a18');
      } else {
        gr.addColorStop(0, '#5b6670');
        gr.addColorStop(0.35, '#2a2f33');
        gr.addColorStop(1, '#151719');
      }
      ctx.fillStyle = gr;
      ctx.fillRect(gx, gy, gw, gh);
      ctx.fillRect(dx, gy, dw, fh - 80);
      // goods on shelves
      for (let k = 0; k < 28; k++) {
        ctx.fillStyle = emissive
          ? `rgba(${rng.int(120, 255)},${rng.int(80, 200)},${rng.int(40, 150)},0.55)`
          : `rgba(${rng.int(80, 200)},${rng.int(60, 160)},${rng.int(40, 140)},0.45)`;
        const bx = gx + rng.range(6, gw - 30),
          by = gy + gh - rng.range(18, gh * 0.6);
        ctx.fillRect(bx, by, rng.range(10, 30), rng.range(8, 26));
      }
      ctx.fillStyle = emissive ? 'rgba(40,20,5,0.7)' : 'rgba(0,0,0,0.5)';
      ctx.fillRect(gx, gy + gh - 40, gw, 40);
    };
    drawInterior(g, false);
    drawInterior(eg, true);
    // reflection
    g.fillStyle = 'rgba(220,230,240,0.10)';
    g.beginPath();
    g.moveTo(gx + 30, gy + gh);
    g.lineTo(gx + 90, gy + gh);
    g.lineTo(gx + 200, gy);
    g.lineTo(gx + 140, gy);
    g.fill();
    // mullions
    g.fillStyle = bg;
    eg.fillStyle = '#000';
    for (let k = 1; k < 3; k++) {
      g.fillRect(gx + (gw * k) / 3 - 3, gy, 6, gh);
      eg.fillRect(gx + (gw * k) / 3 - 3, gy, 6, gh);
    }
    g.fillRect(dx + dw / 2 - 2, gy, 4, fh - 80);
    hg.fillStyle = '#202020';
    hg.fillRect(gx, gy, gw, gh);
    hg.fillRect(dx, gy, dw, fh - 80);
    rg.fillStyle = '#121212';
    rg.fillRect(gx, gy, gw, gh);
    rg.fillRect(dx, gy, dw, fh - 80);
    if (name === 'PHARMACIE') {
      eg.fillStyle = '#20ff70';
      g.fillStyle = '#18c95a';
      for (const c of [g, eg]) {
        c.fillRect(fx + fw - 40, fy + 6, 16, 52);
        c.fillRect(fx + fw - 58, fy + 24, 52, 16);
      }
    }
    if (name.includes('TABAC')) {
      for (const c of [g, eg]) {
        c.fillStyle = c === g ? '#c62828' : '#ff3030';
        c.beginPath();
        const cx = fx + 30,
          cy = fy + 32;
        c.moveTo(cx, cy - 26);
        c.lineTo(cx + 14, cy);
        c.lineTo(cx, cy + 26);
        c.lineTo(cx - 14, cy);
        c.fill();
      }
    }
  }
  return {
    map: tex(col.c),
    normalMap: tex(heightToNormal(hei.c, 2.5), false),
    roughnessMap: tex(rou.c, false),
    emissiveMap: tex(emi.c),
  };
}

// ---------------------------------------------------------------------------------------------
export function makeZinc(): PBRSet {
  const rng = new Rng(77);
  const S = 512;
  const col = canvas(S, S),
    hei = canvas(S, S);
  const g = col.g,
    hg = hei.g;
  g.fillStyle = '#7f8a94';
  g.fillRect(0, 0, S, S);
  blotches(g, S, S, rng, 30, 'rgba(60,70,80,0.6)', 20, 80, 0.2);
  blotches(g, S, S, rng, 30, 'rgba(170,180,190,0.6)', 20, 70, 0.15);
  hg.fillStyle = '#808080';
  hg.fillRect(0, 0, S, S);
  for (let x = 0; x < S; x += 64) {
    g.fillStyle = 'rgba(200,210,220,0.5)';
    g.fillRect(x, 0, 4, S);
    g.fillStyle = 'rgba(30,35,40,0.45)';
    g.fillRect(x + 4, 0, 3, S);
    hg.fillStyle = '#ffffff';
    hg.fillRect(x, 0, 5, S);
  }
  // vertical rain streaks
  for (let i = 0; i < 120; i++) {
    g.fillStyle = `rgba(40,45,50,${rng.range(0.03, 0.1)})`;
    g.fillRect(rng.next() * S, rng.next() * S, rng.range(1, 3), rng.range(30, 160));
  }
  return { map: tex(col.c), normalMap: tex(heightToNormal(hei.c, 2), false) };
}

export function makeAsphalt(): PBRSet {
  const rng = new Rng(11);
  const S = 1024;
  const col = canvas(S, S),
    hei = canvas(S, S),
    rou = canvas(S, S);
  const g = col.g,
    hg = hei.g,
    rg = rou.g;
  g.fillStyle = '#3b3c3e';
  g.fillRect(0, 0, S, S);
  blotches(g, S, S, rng, 50, 'rgba(20,20,22,0.8)', 40, 160, 0.25);
  blotches(g, S, S, rng, 40, 'rgba(110,108,104,0.8)', 30, 120, 0.12);
  speckle(g, S, S, rng, 60000, ['#2a2b2d', '#4c4d50', '#58585a', '#323335', '#6a6966'], 1, 2.5, 0.8);
  hg.fillStyle = '#808080';
  hg.fillRect(0, 0, S, S);
  speckle(hg, S, S, rng, 50000, ['#606060', '#a0a0a0', '#b8b8b8'], 1, 2, 1);
  rg.fillStyle = '#d8d8d8';
  rg.fillRect(0, 0, S, S);
  blotches(rg, S, S, rng, 25, 'rgba(60,60,60,1)', 40, 140, 0.45);
  // cracks + tar repairs
  g.strokeStyle = 'rgba(15,15,15,0.6)';
  g.lineWidth = 2;
  for (let i = 0; i < 14; i++) {
    let x = rng.next() * S,
      y = rng.next() * S;
    g.beginPath();
    g.moveTo(x, y);
    for (let k = 0; k < 10; k++) {
      x += rng.range(-30, 30);
      y += rng.range(-30, 30);
      g.lineTo(x, y);
    }
    g.stroke();
  }
  return {
    map: tex(col.c),
    normalMap: tex(heightToNormal(hei.c, 1.4), false),
    roughnessMap: tex(rou.c, false),
  };
}

export function makeSidewalk(): PBRSet {
  const rng = new Rng(21);
  const S = 512;
  const col = canvas(S, S),
    hei = canvas(S, S);
  const g = col.g,
    hg = hei.g;
  g.fillStyle = '#8a8682';
  g.fillRect(0, 0, S, S);
  blotches(g, S, S, rng, 30, 'rgba(60,58,55,0.8)', 20, 80, 0.15);
  speckle(g, S, S, rng, 20000, ['#77736f', '#9a9692', '#6b6763', '#a5a19c'], 1, 2, 0.7);
  hg.fillStyle = '#808080';
  hg.fillRect(0, 0, S, S);
  speckle(hg, S, S, rng, 15000, ['#6a6a6a', '#9a9a9a'], 1, 2, 1);
  // gum spots
  speckle(g, S, S, rng, 40, ['#5c5955', '#b5b0aa'], 3, 7, 0.6);
  return { map: tex(col.c), normalMap: tex(heightToNormal(hei.c, 1), false) };
}

export function makeCobbles(): PBRSet {
  const rng = new Rng(31);
  const S = 1024;
  const col = canvas(S, S),
    hei = canvas(S, S);
  const g = col.g,
    hg = hei.g;
  g.fillStyle = '#2b2a28';
  g.fillRect(0, 0, S, S);
  hg.fillStyle = '#000';
  hg.fillRect(0, 0, S, S);
  const rows = 22,
    rh = S / rows;
  for (let r = 0; r < rows; r++) {
    const off = (r % 2) * rh * 0.6;
    let x = -off;
    while (x < S) {
      const w = rh * rng.range(1.0, 1.35);
      const c = rng.int(95, 145);
      const warm = rng.int(-6, 10);
      g.fillStyle = `rgb(${c + warm},${c},${c - warm})`;
      const rr = 6;
      const bx = x + 2,
        by = r * rh + 2,
        bw = w - 4,
        bh = rh - 4;
      for (const ox of [0, S]) {
        g.beginPath();
        g.roundRect(bx + ox - (ox ? S : 0), by, bw, bh, rr);
        g.fill();
        const gr = hg.createRadialGradient(bx + bw / 2, by + bh / 2, 2, bx + bw / 2, by + bh / 2, bw * 0.7);
        gr.addColorStop(0, '#ffffff');
        gr.addColorStop(1, '#505050');
        hg.fillStyle = gr;
        hg.beginPath();
        hg.roundRect(bx, by, bw, bh, rr);
        hg.fill();
      }
      x += w;
    }
  }
  speckle(g, S, S, rng, 30000, ['rgba(0,0,0,0.3)', 'rgba(255,255,255,0.15)'], 1, 2, 0.7);
  return { map: tex(col.c), normalMap: tex(heightToNormal(hei.c, 4), false) };
}

export function makeGrass(): PBRSet {
  const rng = new Rng(41);
  const S = 512;
  const { c, g } = canvas(S, S);
  g.fillStyle = '#4c6b2a';
  g.fillRect(0, 0, S, S);
  blotches(g, S, S, rng, 40, 'rgba(110,140,50,0.9)', 20, 90, 0.25);
  blotches(g, S, S, rng, 30, 'rgba(40,60,20,0.9)', 20, 90, 0.25);
  for (let i = 0; i < 26000; i++) {
    const x = rng.next() * S,
      y = rng.next() * S;
    g.strokeStyle = rng.pick(['#3f5e22', '#5e8233', '#6f9440', '#3a521d', '#80a050']);
    g.globalAlpha = 0.6;
    g.beginPath();
    g.moveTo(x, y);
    g.lineTo(x + rng.range(-2, 2), y - rng.range(3, 7));
    g.stroke();
  }
  g.globalAlpha = 1;
  return { map: tex(c) };
}

export function makeGravel(): PBRSet {
  const rng = new Rng(51);
  const S = 512;
  const { c, g } = canvas(S, S);
  g.fillStyle = '#c4ad86';
  g.fillRect(0, 0, S, S);
  blotches(g, S, S, rng, 30, 'rgba(150,125,90,0.9)', 20, 90, 0.2);
  speckle(g, S, S, rng, 40000, ['#b39b74', '#d7c4a0', '#9e8763', '#e4d4b4'], 1, 2.5, 0.7);
  return { map: tex(c) };
}

export function makeBark(): THREE.Texture {
  const rng = new Rng(61);
  const S = 256;
  const { c, g } = canvas(S, S);
  g.fillStyle = '#8a8a6a';
  g.fillRect(0, 0, S, S);
  for (let i = 0; i < 90; i++) {
    g.fillStyle = rng.pick(['#c9c3a0', '#6e6e4e', '#a8a581', '#d8d2b4', '#5b5a40']);
    g.beginPath();
    g.ellipse(rng.next() * S, rng.next() * S, rng.range(8, 30), rng.range(6, 20), rng.next() * 3, 0, Math.PI * 2);
    g.fill();
  }
  return tex(c);
}

export function makeLeaves(): THREE.Texture {
  const rng = new Rng(71);
  const S = 512;
  const { c, g } = canvas(S, S);
  g.clearRect(0, 0, S, S);
  for (let i = 0; i < 1400; i++) {
    const a = rng.next() * Math.PI * 2,
      r = Math.sqrt(rng.next()) * S * 0.46;
    const x = S / 2 + Math.cos(a) * r,
      y = S / 2 + Math.sin(a) * r;
    const shade = rng.range(0, 1);
    const cr = Math.floor(50 + shade * 60),
      cg = Math.floor(80 + shade * 70),
      cb = Math.floor(25 + shade * 25);
    g.fillStyle = `rgb(${cr},${cg},${cb})`;
    g.save();
    g.translate(x, y);
    g.rotate(rng.next() * Math.PI * 2);
    g.beginPath();
    g.ellipse(0, 0, rng.range(7, 13), rng.range(5, 9), 0, 0, Math.PI * 2);
    g.fill();
    g.restore();
  }
  const t = tex(c, true, false);
  return t;
}

export function makeWaterNormal(): THREE.Texture {
  const S = 512;
  const h = canvas(S, S);
  const img = h.g.createImageData(S, S);
  const rng = new Rng(81);
  const waves: [number, number, number, number][] = [];
  for (let i = 0; i < 18; i++) waves.push([rng.int(1, 9) * (rng.chance(0.5) ? 1 : -1), rng.int(1, 9), rng.range(0, 6.28), rng.range(0.3, 1)]);
  for (let y = 0; y < S; y++)
    for (let x = 0; x < S; x++) {
      let v = 0;
      for (const [kx, ky, p, a] of waves) v += Math.sin(((x * kx + y * ky) / S) * Math.PI * 2 + p) * a;
      const c = 128 + v * 9;
      const i = (y * S + x) * 4;
      img.data[i] = img.data[i + 1] = img.data[i + 2] = c;
      img.data[i + 3] = 255;
    }
  h.g.putImageData(img, 0, 0);
  return tex(heightToNormal(h.c, 2.5), false);
}

export function makeMarking(): THREE.Texture {
  const rng = new Rng(91);
  const S = 128;
  const { c, g } = canvas(S, S);
  g.fillStyle = '#e8e8e4';
  g.fillRect(0, 0, S, S);
  speckle(g, S, S, rng, 1400, ['#7a7a78', '#9c9c98', '#5e5e5c'], 1, 3, 0.8);
  return tex(c);
}

export function radialSprite(inner: string, outer: string, size = 128) {
  const { c, g } = canvas(size, size);
  const gr = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  gr.addColorStop(0, inner);
  gr.addColorStop(1, outer);
  g.fillStyle = gr;
  g.fillRect(0, 0, size, size);
  return tex(c, true, false);
}

export function makeSmokeSprite() {
  const rng = new Rng(101);
  const S = 128;
  const { c, g } = canvas(S, S);
  for (let i = 0; i < 40; i++) {
    const a = rng.next() * Math.PI * 2,
      r = rng.range(0, 30);
    const x = S / 2 + Math.cos(a) * r,
      y = S / 2 + Math.sin(a) * r;
    const rr = rng.range(14, 34);
    const gr = g.createRadialGradient(x, y, 0, x, y, rr);
    gr.addColorStop(0, 'rgba(255,255,255,0.28)');
    gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr;
    g.fillRect(0, 0, S, S);
  }
  return tex(c, true, false);
}

export function makeBloodSplat(seed: number, pool = false) {
  const rng = new Rng(seed);
  const S = 256;
  const { c, g } = canvas(S, S);
  const col = () => `rgb(${rng.int(70, 120)},${rng.int(0, 8)},${rng.int(0, 8)})`;
  if (pool) {
    g.fillStyle = '#5a0404';
    g.beginPath();
    for (let i = 0; i <= 24; i++) {
      const a = (i / 24) * Math.PI * 2;
      const r = S * 0.36 * (0.8 + rng.range(0, 0.3));
      const x = S / 2 + Math.cos(a) * r,
        y = S / 2 + Math.sin(a) * r;
      if (i === 0) g.moveTo(x, y);
      else g.lineTo(x, y);
    }
    g.fill();
    g.filter = 'blur(3px)';
    g.drawImage(c, 0, 0);
    g.filter = 'none';
    const gr = g.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S * 0.4);
    gr.addColorStop(0, 'rgba(120,10,10,0.6)');
    gr.addColorStop(1, 'rgba(60,0,0,0)');
    g.fillStyle = gr;
    g.globalCompositeOperation = 'source-atop';
    g.fillRect(0, 0, S, S);
    g.globalCompositeOperation = 'source-over';
  } else {
    for (let i = 0; i < 6; i++) {
      g.fillStyle = col();
      g.beginPath();
      g.ellipse(S / 2 + rng.range(-25, 25), S / 2 + rng.range(-25, 25), rng.range(15, 45), rng.range(12, 35), rng.next() * 3, 0, Math.PI * 2);
      g.fill();
    }
    for (let i = 0; i < 50; i++) {
      const a = rng.next() * Math.PI * 2,
        r = rng.range(40, 120);
      g.fillStyle = col();
      g.beginPath();
      g.arc(S / 2 + Math.cos(a) * r, S / 2 + Math.sin(a) * r, rng.range(1.5, 7), 0, Math.PI * 2);
      g.fill();
    }
  }
  return tex(c, true, false);
}

export function makeScorch() {
  const S = 256;
  const rng = new Rng(111);
  const { c, g } = canvas(S, S);
  for (let i = 0; i < 30; i++) {
    const x = S / 2 + rng.range(-40, 40),
      y = S / 2 + rng.range(-40, 40),
      r = rng.range(40, 110);
    const gr = g.createRadialGradient(x, y, 0, x, y, r);
    gr.addColorStop(0, 'rgba(5,5,5,0.35)');
    gr.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = gr;
    g.fillRect(0, 0, S, S);
  }
  return tex(c, true, false);
}

export function makeBulletHole() {
  const S = 64;
  const { c, g } = canvas(S, S);
  const gr = g.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
  gr.addColorStop(0, 'rgba(10,10,10,1)');
  gr.addColorStop(0.25, 'rgba(25,22,20,0.95)');
  gr.addColorStop(0.45, 'rgba(90,85,80,0.5)');
  gr.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = gr;
  g.fillRect(0, 0, S, S);
  return tex(c, true, false);
}

export function makePlate(text: string) {
  const W = 256,
    H = 56;
  const { c, g } = canvas(W, H);
  g.fillStyle = '#f4f4f0';
  g.fillRect(0, 0, W, H);
  g.fillStyle = '#1f3fa6';
  g.fillRect(0, 0, 28, H);
  g.fillRect(W - 28, 0, 28, H);
  g.fillStyle = '#ffd200';
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    g.fillRect(14 + Math.cos(a) * 8 - 1, 16 + Math.sin(a) * 8 - 1, 2, 2);
  }
  g.fillStyle = '#fff';
  g.font = 'bold 16px Arial';
  g.textAlign = 'center';
  g.fillText('F', 14, 46);
  g.fillText('75', W - 14, 46);
  g.fillStyle = '#111';
  g.font = 'bold 38px Arial Narrow, Arial';
  g.fillText(text, W / 2, 43);
  g.strokeStyle = '#111';
  g.lineWidth = 2;
  g.strokeRect(1, 1, W - 2, H - 2);
  const t = tex(c, true, false);
  return t;
}

export function makeStreetSignAtlas(names: string[]) {
  // 4 columns x N rows; each cell 512x128
  const cols = 4;
  const rows = Math.ceil(names.length / cols);
  const W = 2048,
    H = Math.max(128, 2 ** Math.ceil(Math.log2(rows * 128)));
  const { c, g } = canvas(W, H);
  names.forEach((n, i) => {
    const x = (i % cols) * 512,
      y = Math.floor(i / cols) * 128;
    g.fillStyle = '#1d3f8f';
    g.fillRect(x, y, 512, 128);
    g.strokeStyle = '#2f7d4a';
    g.lineWidth = 10;
    g.strokeRect(x + 8, y + 8, 496, 112);
    g.strokeStyle = '#fff';
    g.lineWidth = 3;
    g.strokeRect(x + 16, y + 16, 480, 96);
    g.fillStyle = '#fff';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    const parts = n.split('|');
    if (parts.length === 2) {
      g.font = 'bold 26px Arial';
      g.fillText(parts[0], x + 256, y + 42);
      g.font = 'bold 34px Arial';
      g.fillText(parts[1], x + 256, y + 80);
    } else {
      g.font = 'bold 36px Arial';
      g.fillText(n, x + 256, y + 64);
    }
  });
  const t = tex(c, true, false);
  return { texture: t, cols, rows: H / 128, cellW: 512 / W, cellH: 128 / H };
}

export function makeDormer(): THREE.Texture {
  const S = 128;
  const { c, g } = canvas(S, S);
  g.fillStyle = '#7f8a94';
  g.fillRect(0, 0, S, S);
  g.fillStyle = '#e9e2d4';
  g.fillRect(28, 22, 72, 106);
  g.fillStyle = '#1a2229';
  g.fillRect(36, 30, 56, 98);
  g.fillStyle = '#e9e2d4';
  g.fillRect(62, 30, 4, 98);
  g.fillRect(36, 60, 56, 3);
  g.fillRect(36, 92, 56, 3);
  g.fillStyle = '#8f9aa4';
  g.beginPath();
  g.moveTo(18, 24);
  g.lineTo(64, 2);
  g.lineTo(110, 24);
  g.fill();
  return tex(c, true, false);
}

export function makeMorris(): THREE.Texture {
  const W = 512,
    H = 256;
  const rng = new Rng(121);
  const { c, g } = canvas(W, H);
  g.fillStyle = '#1e4d2b';
  g.fillRect(0, 0, W, H);
  const posters = ['THÉÂTRE', 'CONCERT', 'OPÉRA', 'EXPO', 'CINÉMA', 'CIRQUE'];
  for (let i = 0; i < 4; i++) {
    const x = i * 128 + 8;
    g.fillStyle = `hsl(${rng.int(0, 360)},55%,${rng.int(40, 70)}%)`;
    g.fillRect(x, 14, 112, 228);
    g.fillStyle = 'rgba(0,0,0,0.6)';
    g.font = 'bold 22px Georgia';
    g.textAlign = 'center';
    g.fillText(rng.pick(posters), x + 56, 60);
    g.fillStyle = 'rgba(255,255,255,0.8)';
    g.fillRect(x + 16, 90, 80, 100);
  }
  return tex(c);
}

export function makeLightPool() {
  return radialSprite('rgba(255,200,130,0.55)', 'rgba(255,170,90,0)', 128);
}

/** Pale plaster for blind party walls and courtyards. */
export function makePlaster(): PBRSet {
  const S = 512;
  const rng = new Rng(77);
  const { c, g } = canvas(S, S);
  g.fillStyle = '#d9d0bf';
  g.fillRect(0, 0, S, S);
  blotches(g, S, S, rng, 40, 'rgba(120,105,85,1)', 20, 90, 0.08);
  blotches(g, S, S, rng, 20, 'rgba(255,250,240,1)', 30, 120, 0.1);
  speckle(g, S, S, rng, 4000, ['#c8bfae', '#e6dfd0', '#bfb5a2'], 1, 3, 0.5);
  // rain streaks
  for (let i = 0; i < 30; i++) {
    const x = rng.next() * S;
    const gr = g.createLinearGradient(0, 0, 0, S);
    gr.addColorStop(0, 'rgba(70,60,50,0.12)');
    gr.addColorStop(1, 'rgba(70,60,50,0)');
    g.fillStyle = gr;
    g.fillRect(x, 0, rng.range(2, 8), rng.range(80, S));
  }
  const hc = canvas(S, S);
  hc.g.drawImage(c, 0, 0);
  return { map: tex(c), normalMap: tex(heightToNormal(hc.c, 1.5), false) };
}

/** Plain cut stone (cornices, balcony slabs, monuments). */
export function makeStone(): PBRSet {
  const S = 512;
  const rng = new Rng(99);
  const { c, g } = canvas(S, S);
  const h = canvas(S, S);
  g.fillStyle = '#ddd3c0';
  g.fillRect(0, 0, S, S);
  h.g.fillStyle = '#bbb';
  h.g.fillRect(0, 0, S, S);
  const rowH = 64;
  for (let y = 0; y < S; y += rowH) {
    const off = (y / rowH) % 2 ? 64 : 0;
    for (let x = -off; x < S; x += 128) {
      const l = rng.range(-10, 10);
      g.fillStyle = `rgb(${221 + l},${211 + l},${192 + l})`;
      g.fillRect(x + 1, y + 1, 126, rowH - 2);
      h.g.fillStyle = '#ddd';
      h.g.fillRect(x + 2, y + 2, 124, rowH - 4);
    }
    g.fillStyle = 'rgba(150,135,110,0.6)';
    g.fillRect(0, y, S, 2);
  }
  speckle(g, S, S, rng, 3000, ['#c9bea8', '#ebe3d3'], 1, 3, 0.5);
  blotches(g, S, S, rng, 25, 'rgba(90,80,60,1)', 20, 80, 0.06);
  return { map: tex(c), normalMap: tex(heightToNormal(h.c, 2), false) };
}

/** Wrought-iron balcony railing, alpha-tested. 1 tile = 1.7 m wide x 1 m high. */
export function makeRail(): THREE.Texture {
  const W = 256,
    H = 128;
  const { c, g } = canvas(W, H);
  g.clearRect(0, 0, W, H);
  g.strokeStyle = '#15181b';
  g.fillStyle = '#15181b';
  g.lineWidth = 5;
  g.fillRect(0, 4, W, 8); // top rail
  g.fillRect(0, H - 10, W, 8); // bottom rail
  g.lineWidth = 3;
  for (let x = 0; x < W; x += 16) {
    g.beginPath();
    g.moveTo(x + 8, 12);
    g.lineTo(x + 8, H - 10);
    g.stroke();
  }
  g.lineWidth = 3;
  for (let x = 0; x < W; x += 64) {
    g.beginPath();
    g.ellipse(x + 32, 46, 18, 22, 0, 0, Math.PI * 2);
    g.stroke();
    g.beginPath();
    g.ellipse(x + 32, 90, 10, 12, 0, 0, Math.PI * 2);
    g.stroke();
  }
  const t = tex(c, true, true);
  return t;
}
