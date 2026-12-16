// Procedural Paris: ground, sidewalks, the Seine, bridges, road markings and Haussmann buildings.
import * as THREE from 'three';
import { Rng } from '../util';
import * as T from '../textures';
import {
  CELLS, OUTER, Cell, P2, ETOILE, RIVER, SIDEWALK_Y, WORLD, XROADS, EDGES, NODES, Edge,
  CONCORDE, TUILERIES, LOUVRE, CHAMP, CENTRAL, roadW, ROADS, roadName,
} from './layout';
import { LOTS, Lot, edgeNormal, insetPoly } from './lots';
import { GeoBuf, ChunkedBufs } from './builder';
import { addPoly, addWall, addCircle, addBox, Mat } from './colliders';
import { getPlaces, PLACE_BY_LOT } from './places';
import { buildInteriors, addPlaceColliders, type Interiors } from './interiors';

export interface CityMats {
  [k: string]: THREE.MeshStandardMaterial;
}

function std(set: T.PBRSet, o: THREE.MeshStandardMaterialParameters = {}) {
  return new THREE.MeshStandardMaterial({
    map: set.map,
    normalMap: set.normalMap ?? null,
    roughnessMap: set.roughnessMap ?? null,
    emissiveMap: set.emissiveMap ?? null,
    emissive: set.emissiveMap ? new THREE.Color(1, 0.85, 0.6) : new THREE.Color(0),
    emissiveIntensity: 0,
    roughness: 0.9,
    metalness: 0,
    vertexColors: true,
    ...o,
  });
}

export function makeCityMaterials(): CityMats {
  const facA = T.makeFacade(11, 'classic');
  const facO = T.makeFacade(23, 'ornate');
  const facP = T.makeFacade(37, 'palace');
  const shop = T.makeShopfront(5);
  const zinc = T.makeZinc();
  const asphalt = T.makeAsphalt();
  const side = T.makeSidewalk();
  const cob = T.makeCobbles();
  const grass = T.makeGrass();
  const gravel = T.makeGravel();
  const plaster = T.makePlaster();
  const stone = T.makeStone();
  const rail = T.makeRail();
  const dormer = T.makeDormer();
  const water = T.makeWaterNormal();
  water.repeat.set(1, 1);
  const m: CityMats = {
    facA: std(facA),
    facO: std(facO),
    facP: std(facP),
    shop: std(shop, { roughness: 0.6 }),
    zinc: std(zinc, { roughness: 0.55, metalness: 0.35 }),
    asphalt: std(asphalt, { vertexColors: false }),
    side: std(side),
    cob: std(cob),
    grass: std(grass, { roughness: 1 }),
    gravel: std(gravel),
    plaster: std(plaster),
    stone: std(stone),
    rail: new THREE.MeshStandardMaterial({ map: rail, alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.5, metalness: 0.6, vertexColors: false }),
    dormer: new THREE.MeshStandardMaterial({ map: dormer, roughness: 0.6, vertexColors: true }),
    marking: new THREE.MeshStandardMaterial({ color: 0xf2f2ea, roughness: 0.7, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 }),
    water: new THREE.MeshStandardMaterial({
      color: 0x24332f,
      roughness: 0.06,
      metalness: 0.2,
      normalMap: water,
      normalScale: new THREE.Vector2(0.35, 0.35),
      transparent: true,
      opacity: 0.93,
    }),
    bed: new THREE.MeshStandardMaterial({ color: 0x1b211c, roughness: 1 }),
    sign: new THREE.MeshStandardMaterial({ roughness: 0.35, metalness: 0.1 }),
    dark: new THREE.MeshStandardMaterial({ color: 0x2a2f33, roughness: 0.7, vertexColors: true }),
  };
  return m;
}

const rng = new Rng(777);

// =============================================================================================
// Buildings
function buildLot(cb: ChunkedBufs, l: Lot) {
  const n = l.poly.length;
  let cx = 0,
    cz = 0;
  for (const p of l.poly) {
    cx += p[0];
    cz += p[1];
  }
  cx /= n;
  cz /= n;
  const r = new Rng(l.seed);
  const facMat = l.style === 2 ? 'facP' : l.style === 1 ? 'facO' : 'facA';
  const fac = cb.get(facMat, cx, cz).color(...l.tint);
  const shop = cb.get('shop', cx, cz).color(1, 1, 1);
  const stone = cb.get('stone', cx, cz).color(l.tint[0] * 0.98, l.tint[1] * 0.98, l.tint[2] * 0.98);
  const plaster = cb.get('plaster', cx, cz).color(l.tint[0] * 0.95, l.tint[1] * 0.92, l.tint[2] * 0.9);
  const zk = r.range(0.85, 1.08);
  const zinc = cb.get('zinc', cx, cz).color(zk, zk, zk * 1.02);
  const rail = cb.get('rail', cx, cz);
  const dormer = cb.get('dormer', cx, cz).color(l.tint[0], l.tint[1], l.tint[2]);
  const y0 = SIDEWALK_Y;
  const palace = l.style === 2;
  const shopTop = palace ? y0 : y0 + T.SHOP_H;
  const fa = Math.max(1, Math.round((l.h - shopTop) / T.FACADE_FLOOR));
  const vTop = (l.h - shopTop) / (T.FACADE_FLOOR * T.FACADE_TILE_FLOORS);

  for (let i = 0; i < n; i++) {
    const a = l.poly[i],
      b = l.poly[(i + 1) % n];
    const [nx, nz] = edgeNormal(l, i);
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const k = l.edge[i];
    if (k === 0) {
      // street facade
      if (!palace) {
        const ns = Math.max(1, Math.round(L / (T.SHOP_TILE_W / 2)));
        const u0 = r.int(0, 1) * 0.5;
        const pl = PLACE_BY_LOT.get(l.id);
        if (pl && pl.edge === i) {
          // enterable place: its storefront (interiors.ts) fills u in [-W/2, W/2] around the edge midpoint
          const U = (t: number) => u0 + (ns * 0.5 * t) / L;
          const flip = -(b[1] - a[1]) * nx + (b[0] - a[0]) * nz < 0;
          for (const [ta, tb] of [
            [0, L / 2 - pl.W / 2],
            [L / 2 + pl.W / 2, L],
          ]) {
            if (tb - ta < 0.01) continue;
            const pa = [a[0] + ((b[0] - a[0]) * ta) / L, a[1] + ((b[1] - a[1]) * ta) / L];
            const pb = [a[0] + ((b[0] - a[0]) * tb) / L, a[1] + ((b[1] - a[1]) * tb) / L];
            if (flip) shop.wall(pa[0], pa[1], pb[0], pb[1], y0, shopTop, nx, nz, U(L - tb), 0, U(L - ta), 1);
            else shop.wall(pa[0], pa[1], pb[0], pb[1], y0, shopTop, nx, nz, U(ta), 0, U(tb), 1);
          }
        } else shop.wall(a[0], a[1], b[0], b[1], y0, shopTop, nx, nz, u0, 0, u0 + ns * 0.5, 1);
      }
      const nb = Math.max(1, Math.round(L / T.FACADE_BAY));
      const u0 = r.int(0, 3) / 4;
      fac.wall(a[0], a[1], b[0], b[1], shopTop, l.h, nx, nz, u0, 0, u0 + nb / 4, vTop);
      if (L > 3) {
        // entresol band, balconies, cornice
        if (!palace) ledge(stone, a, b, nx, nz, shopTop - 0.1, 0.35, 0.15);
        const levels = palace ? [] : [1, fa - 1];
        for (const lv of levels) {
          if (lv < 1 || lv >= fa) continue;
          const y = shopTop + lv * T.FACADE_FLOOR;
          ledge(stone, a, b, nx, nz, y - 0.18, 0.18, 0.7);
          // railing
          const ox = nx * 0.68,
            oz = nz * 0.68;
          rail.wall(a[0] + ox, a[1] + oz, b[0] + ox, b[1] + oz, y, y + 1.0, nx, nz, 0, 0, L / 1.7, 1);
        }
        ledge(stone, a, b, nx, nz, l.h - 0.55, 0.55, palace ? 0.8 : 0.5);
      }
    } else if (k === 2) {
      // courtyard: windows, no shops
      const nb = Math.max(1, Math.round(L / T.FACADE_BAY));
      fac.color(l.tint[0] * 0.82, l.tint[1] * 0.82, l.tint[2] * 0.82);
      fac.wall(a[0], a[1], b[0], b[1], y0, l.h, nx, nz, 0, 0, nb / 4, (l.h - y0) / (T.FACADE_FLOOR * 4));
      fac.color(...l.tint);
    } else {
      plaster.wall(a[0], a[1], b[0], b[1], y0, l.h, nx, nz, 0, 0, L / 8, (l.h - y0) / 8);
    }
  }

  // mansard roof
  const rh = l.roofH;
  const ins = insetPoly(
    l,
    l.edge.map((k) => (k === 1 ? 0 : Math.min(2.6, rh * 0.55))),
  );
  const top = l.h + rh;
  for (let i = 0; i < n; i++) {
    const a = l.poly[i],
      b = l.poly[(i + 1) % n];
    const a2 = ins[i],
      b2 = ins[(i + 1) % n];
    const [nx, nz] = edgeNormal(l, i);
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const dx = b[0] - a[0],
      dz = b[1] - a[1];
    const flip = -dz * nx + dx * nz < 0;
    const buf = l.edge[i] === 1 ? plaster : zinc;
    const sl = Math.hypot(rh, Math.hypot(a2[0] - a[0], a2[1] - a[1]));
    if (!flip) buf.quad(a[0], l.h, a[1], b[0], l.h, b[1], b2[0], top, b2[1], a2[0], top, a2[1], 0, 0, L / 3, sl / 3);
    else buf.quad(b[0], l.h, b[1], a[0], l.h, a[1], a2[0], top, a2[1], b2[0], top, b2[1], 0, 0, L / 3, sl / 3);

    // dormers on street-side slopes
    if (l.edge[i] === 0 && L > 6 && rh >= 4) {
      const nb = Math.max(1, Math.round(L / T.FACADE_BAY));
      const ux = dx / L,
        uz = dz / L;
      for (let q = 0; q < nb; q++) {
        if (q % 2 !== (l.seed & 1)) continue;
        const t = ((q + 0.5) / nb) * L;
        const px = a[0] + ux * t - nx * 0.55,
          pz = a[1] + uz * t - nz * 0.55;
        const hw = 0.62;
        const yb = l.h + 0.35,
          yt = l.h + 2.3;
        const lx = px - ux * hw,
          lz = pz - uz * hw,
          rx = px + ux * hw,
          rz = pz + uz * hw;
        dormer.wall(lx, lz, rx, rz, yb, yt, nx, nz, 0, 0, 1, 1);
        // roof of the dormer (2 slopes going back into the mansard)
        const bx = -nx * 1.6,
          bz = -nz * 1.6;
        const ry = yt + 0.55;
        // left slope
        zinc.quad(lx, yt, lz, px, ry, pz, px + bx, ry, pz + bz, lx + bx, yt, lz + bz, 0, 0, 1, 1);
        zinc.quad(px, ry, pz, rx, yt, rz, rx + bx, yt, rz + bz, px + bx, ry, pz + bz, 0, 0, 1, 1);
        // sides
        zinc.wall(lx + bx, lz + bz, lx, lz, yb, yt, -ux, -uz, 0, 0, 0.5, 0.6);
        zinc.wall(rx, rz, rx + bx, rz + bz, yb, yt, ux, uz, 0, 0, 0.5, 0.6);
      }
    }
    // chimney stacks along party walls
    if (l.edge[i] === 1 && L > 6) {
      const mx = (a[0] + b[0]) / 2 - nx * 0.4,
        mz = (a[1] + b[1]) / 2 - nz * 0.4;
      const yaw = Math.atan2(dx, dz);
      plaster.color(0.78, 0.62, 0.52);
      plaster.box(mx, top + 0.6, mz, 0.4, 1.0, Math.min(2.2, L * 0.2), yaw - Math.PI / 2, 0.5);
      plaster.color(0.75, 0.38, 0.25);
      const cnt = 3;
      for (let q = 0; q < cnt; q++) {
        const o = (q - (cnt - 1) / 2) * 0.55;
        plaster.box(mx + (dx / L) * o, top + 1.8, mz + (dz / L) * o, 0.12, 0.2, 0.12, 0, 0.5);
      }
      plaster.color(l.tint[0] * 0.95, l.tint[1] * 0.92, l.tint[2] * 0.9);
    }
  }
  zinc.poly(ins, top, true, 1 / 3);

  const place = PLACE_BY_LOT.get(l.id);
  if (place) addPlaceColliders(place, l.poly, top);
  else addPoly(l.poly, -1, top, Mat.Stone);
}

/** Protruding horizontal band along a facade edge. */
function ledge(buf: GeoBuf, a: P2, b: P2, nx: number, nz: number, y: number, h: number, d: number) {
  const ox = nx * d,
    oz = nz * d;
  const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
  buf.wall(a[0] + ox, a[1] + oz, b[0] + ox, b[1] + oz, y, y + h, nx, nz, 0, 0, L / 4, h / 4);
  // top
  const dx = b[0] - a[0],
    dz = b[1] - a[1];
  const flip = -dz * nx + dx * nz < 0;
  if (!flip) {
    buf.quad(a[0] + ox, y + h, a[1] + oz, b[0] + ox, y + h, b[1] + oz, b[0], y + h, b[1], a[0], y + h, a[1], 0, 0, L / 4, d / 4, 0, 1, 0);
    buf.quad(a[0], y, a[1], b[0], y, b[1], b[0] + ox, y, b[1] + oz, a[0] + ox, y, a[1] + oz, 0, 0, L / 4, d / 4, 0, -1, 0);
  } else {
    buf.quad(b[0] + ox, y + h, b[1] + oz, a[0] + ox, y + h, a[1] + oz, a[0], y + h, a[1], b[0], y + h, b[1], 0, 0, L / 4, d / 4, 0, 1, 0);
    buf.quad(b[0], y, b[1], a[0], y, a[1], a[0] + ox, y, a[1] + oz, b[0] + ox, y, b[1] + oz, 0, 0, L / 4, d / 4, 0, -1, 0);
  }
}

// =============================================================================================
// Ground
function slabRect(top: GeoBuf, curb: GeoBuf, x0: number, z0: number, x1: number, z1: number, uv = 0.25, y = SIDEWALK_Y) {
  if (x1 - x0 < 0.1 || z1 - z0 < 0.1) return;
  top.poly(
    [
      [x0, z0],
      [x1, z0],
      [x1, z1],
      [x0, z1],
    ],
    y,
    true,
    uv,
  );
  curb.wall(x0, z0, x1, z0, 0, y, 0, -1, 0, 0, (x1 - x0) / 2, 0.1);
  curb.wall(x1, z0, x1, z1, 0, y, 1, 0, 0, 0, (z1 - z0) / 2, 0.1);
  curb.wall(x1, z1, x0, z1, 0, y, 0, 1, 0, 0, (x1 - x0) / 2, 0.1);
  curb.wall(x0, z1, x0, z0, 0, y, -1, 0, 0, 0, (z1 - z0) / 2, 0.1);
}

function etoileClip(c: Cell): P2[] {
  const pts: P2[] = [];
  const corners: P2[] = [
    [c.x0, c.z0],
    [c.x1, c.z0],
    [c.x1, c.z1],
    [c.x0, c.z1],
  ];
  for (let i = 0; i < 4; i++) {
    const a = corners[i],
      b = corners[(i + 1) % 4];
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const n = Math.max(1, Math.ceil(L / 2));
    for (let k = 0; k < n; k++) {
      let x = a[0] + ((b[0] - a[0]) * k) / n,
        z = a[1] + ((b[1] - a[1]) * k) / n;
      const dx = x - ETOILE.x,
        dz = z - ETOILE.z;
      const d = Math.hypot(dx, dz);
      if (d < ETOILE.ring) {
        x = ETOILE.x + (dx / d) * ETOILE.ring;
        z = ETOILE.z + (dz / d) * ETOILE.ring;
      }
      const prev = pts[pts.length - 1];
      if (!prev || Math.hypot(prev[0] - x, prev[1] - z) > 0.05) pts.push([x, z]);
    }
  }
  return pts;
}

function slabPoly(top: GeoBuf, curb: GeoBuf, pts: P2[], uv = 0.25) {
  const v2 = pts.map(([x, z]) => new THREE.Vector2(x, z));
  const tris = THREE.ShapeUtils.triangulateShape(v2, []);
  top.poly(pts, SIDEWALK_Y, true, uv, tris);
  // signed area to orient curbs
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i],
      b = pts[(i + 1) % pts.length];
    area += a[0] * b[1] - b[0] * a[1];
  }
  const s = area > 0 ? 1 : -1;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i],
      b = pts[(i + 1) % pts.length];
    const dx = b[0] - a[0],
      dz = b[1] - a[1];
    const L = Math.hypot(dx, dz);
    if (L < 0.01) continue;
    curb.wall(a[0], a[1], b[0], b[1], 0, SIDEWALK_Y, (dz / L) * s, (-dx / L) * s, 0, 0, L / 2, 0.1);
  }
}

function markQuad(buf: GeoBuf, e: { axis: 'x' | 'z'; c: number }, s0: number, s1: number, o0: number, o1: number, y = 0.012) {
  if (e.axis === 'x') buf.poly([[e.c + o0, s0], [e.c + o1, s0], [e.c + o1, s1], [e.c + o0, s1]], y, true, 0.5);
  else buf.poly([[s0, e.c + o0], [s1, e.c + o0], [s1, e.c + o1], [s0, e.c + o1]], y, true, 0.5);
}

function buildMarkings(buf: GeoBuf, curb: GeoBuf, med: GeoBuf) {
  for (const e of EDGES) {
    if (e.dir !== 1) continue;
    const s0 = e.s0,
      s1 = e.s1;
    if (s1 - s0 < 4) continue;
    const from = NODES[e.from],
      to = NODES[e.to];
    const half = e.median / 2;
    const carriage = half + e.lanes * e.laneW;
    const cw0 = from.ring ? s0 : s0 + 6,
      cw1 = to.ring ? s1 : s1 - 6;
    // center line / median
    if (e.median > 0) {
      // raised median strip with curbs
      const a = cw0 - 0.5,
        b = cw1 + 0.5;
      if (e.axis === 'x') slabRect(med, curb, e.c - half, a, e.c + half, b, 0.5);
      else slabRect(med, curb, a, e.c - half, b, e.c + half, 0.5);
    } else if (e.lanes >= 2) {
      markQuad(buf, e, cw0, cw1, -0.22, -0.08);
      markQuad(buf, e, cw0, cw1, 0.08, 0.22);
    } else {
      for (let s = cw0; s + 3 < cw1; s += 6.5) markQuad(buf, e, s, s + 3, -0.07, 0.07);
    }
    // lane separators
    for (let k = 1; k < e.lanes; k++) {
      const o = half + k * e.laneW;
      for (let s = cw0 + 2; s + 3 < cw1; s += 13) {
        markQuad(buf, e, s, s + 3, o - 0.07, o + 0.07);
        markQuad(buf, e, s, s + 3, -o - 0.07, -o + 0.07);
      }
    }
    // parking edge lines
    if (e.parking && carriage < e.w / 2 - 1) {
      for (const sg of [1, -1]) {
        const o = sg * carriage;
        for (let s = cw0; s + 5 < cw1; s += 6) markQuad(buf, e, s, s + 5, o - 0.06, o + 0.06);
      }
    }
    // zebra crossings + stop lines at both ends
    const zebra = (sa: number, sb: number) => {
      for (let o = -e.w / 2 + 0.6; o < e.w / 2 - 0.6; o += 1.2) {
        if (e.median > 0 && Math.abs(o + 0.25) < half + 0.2) continue;
        markQuad(buf, e, sa, sb, o, o + 0.55);
      }
    };
    if (!from.ring) {
      zebra(s0 + 0.8, s0 + 4.6);
      // traffic arriving at `from` travels -s on the +lateral side for axis z / -lateral for axis x (see lanePos)
      const side = e.axis === 'x' ? 1 : -1;
      markQuad(buf, e, s0 + 5.2, s0 + 5.7, side > 0 ? half : -carriage, side > 0 ? carriage : -half);
    }
    if (!to.ring) {
      zebra(s1 - 4.6, s1 - 0.8);
      const side = e.axis === 'x' ? -1 : 1;
      markQuad(buf, e, s1 - 5.7, s1 - 5.2, side > 0 ? half : -carriage, side > 0 ? carriage : -half);
    }
  }
}

// =============================================================================================
// River and bridges
function buildRiver(group: THREE.Group, mats: CityMats, cb: ChunkedBufs) {
  const W0 = -1400,
    W1 = 1400;
  const water = new THREE.Mesh(new THREE.PlaneGeometry(W1 - W0, RIVER.z1 - RIVER.z0, 1, 1), mats.water);
  water.rotation.x = -Math.PI / 2;
  water.position.set(0, RIVER.water, (RIVER.z0 + RIVER.z1) / 2);
  water.receiveShadow = true;
  (water.material as THREE.MeshStandardMaterial).normalMap!.repeat.set((W1 - W0) / 30, (RIVER.z1 - RIVER.z0) / 30);
  water.name = 'water';
  group.add(water);
  const bed = new THREE.Mesh(new THREE.PlaneGeometry(W1 - W0, RIVER.z1 - RIVER.z0), mats.bed);
  bed.rotation.x = -Math.PI / 2;
  bed.position.set(0, RIVER.bed, (RIVER.z0 + RIVER.z1) / 2);
  group.add(bed);

  const bridges = XROADS.filter((r) => r.bridge);
  const bw = (r: (typeof XROADS)[number]) => r.w / 2 + 3.2;
  // quay walls (full length, bridges pass above)
  for (let x = W0; x < W1; x += 200) {
    const stone = cb.get('stone', x + 100, 200).color(0.86, 0.82, 0.74);
    stone.wall(x, RIVER.z0, x + 200, RIVER.z0, RIVER.bed, SIDEWALK_Y, 0, 1, 0, RIVER.bed / 4, 50, SIDEWALK_Y / 4);
    stone.wall(x + 200, RIVER.z1, x, RIVER.z1, RIVER.bed, SIDEWALK_Y, 0, -1, 0, RIVER.bed / 4, 50, SIDEWALK_Y / 4);
  }
  // quay sidewalks + parapets, split at bridges
  const xs: [number, number][] = [];
  let cur = W0;
  for (const b of bridges) {
    xs.push([cur, b.c - b.w / 2]);
    cur = b.c + b.w / 2;
  }
  xs.push([cur, W1]);
  for (const [a, b] of xs) {
    for (let x = a; x < b; x += 100) {
      const x1 = Math.min(b, x + 100);
      const side = cb.get('side', x, 140);
      const curb = cb.get('stone', x, 140);
      slabRect(side, curb, x, RIVER.quayN, x1, RIVER.z0);
      slabRect(side, curb, x, RIVER.z1, x1, RIVER.quayS);
    }
  }
  // parapets along the water (skip bridge decks)
  let px = W0;
  const segs: [number, number][] = [];
  for (const b of bridges) {
    segs.push([px, b.c - bw(b)]);
    px = b.c + bw(b);
  }
  segs.push([px, W1]);
  for (const [a, b] of segs) {
    for (let x = a; x < b; x += 100) {
      const x1 = Math.min(b, x + 100);
      const st = cb.get('stone', x, 150).color(0.9, 0.86, 0.78);
      for (const [z, s] of [
        [RIVER.z0 - 0.3, 1],
        [RIVER.z1 + 0.3, -1],
      ] as const) {
        st.box((x + x1) / 2, SIDEWALK_Y + 0.5, z, (x1 - x) / 2, 0.5, 0.3, 0, 0.5);
        void s;
      }
      addBox((x + x1) / 2, RIVER.z0 - 0.3, (x1 - x) / 2, 0.3, 0, 0, 1.15, Mat.Stone);
      addBox((x + x1) / 2, RIVER.z1 + 0.3, (x1 - x) / 2, 0.3, 0, 0, 1.15, Mat.Stone);
    }
  }

  // bridges
  for (const r of bridges) {
    const half = bw(r);
    const W = half * 2;
    const shape = new THREE.Shape();
    const uL = -RIVER.quayS,
      uR = -RIVER.quayN;
    shape.moveTo(uL, -0.02);
    shape.lineTo(uR, -0.02);
    shape.lineTo(uR, RIVER.bed - 0.5);
    // arches from right (north) to left (south) in u
    const n = 3;
    const span = RIVER.z1 - RIVER.z0;
    const pier = 7;
    const aw = (span - pier * (n - 1)) / n;
    let u = -RIVER.z0;
    shape.lineTo(u, RIVER.bed - 0.5);
    for (let k = 0; k < n; k++) {
      const ub = u,
        ua = u - aw;
      const mid = (ua + ub) / 2;
      shape.lineTo(ub, RIVER.water - 1);
      shape.absellipse(mid, RIVER.water - 1, aw / 2, -1.4 - (RIVER.water - 1), 0, Math.PI, false);
      shape.lineTo(ua, RIVER.bed - 0.5);
      u = ua - pier;
      if (k < n - 1) shape.lineTo(u, RIVER.bed - 0.5);
    }
    shape.lineTo(uL, RIVER.bed - 0.5);
    shape.closePath();
    const geo = new THREE.ExtrudeGeometry(shape, { depth: W, bevelEnabled: false, curveSegments: 18 });
    geo.rotateY(Math.PI / 2);
    geo.translate(r.c - half, 0, 0);
    const uv = geo.attributes.uv as THREE.BufferAttribute;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * 0.25, uv.getY(i) * 0.25);
    const colors = new Float32Array(geo.attributes.position.count * 3).fill(0.92);
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    const m = new THREE.Mesh(geo, mats.stone);
    m.castShadow = m.receiveShadow = true;
    group.add(m);
    // deck: road + sidewalks + parapets
    const z0 = RIVER.quayN,
      z1 = RIVER.quayS;
    const asphalt = new THREE.Mesh(new THREE.PlaneGeometry(r.w, z1 - z0), mats.asphalt);
    asphalt.rotation.x = -Math.PI / 2;
    asphalt.position.set(r.c, 0, (z0 + z1) / 2);
    asphalt.receiveShadow = true;
    const uva = asphalt.geometry.attributes.uv as THREE.BufferAttribute;
    for (let i = 0; i < uva.count; i++) uva.setXY(i, (uva.getX(i) * r.w) / 6, (uva.getY(i) * (z1 - z0)) / 6);
    group.add(asphalt);
    const side = cb.get('side', r.c, 200);
    const curb = cb.get('stone', r.c, 200);
    slabRect(side, curb, r.c - half, z0, r.c - r.w / 2, z1);
    slabRect(side, curb, r.c + r.w / 2, z0, r.c + half, z1);
    const st = cb.get('stone', r.c, 200).color(0.92, 0.88, 0.8);
    for (const sx of [-1, 1]) {
      st.box(r.c + sx * (half - 0.3), SIDEWALK_Y + 0.55, (z0 + z1) / 2, 0.3, 0.55, (z1 - z0) / 2, 0, 0.5);
      addBox(r.c + sx * (half - 0.3), (z0 + z1) / 2, 0.3, (z1 - z0) / 2, 0, -12, 1.25, Mat.Stone);
    }
    // piers as colliders for boats/swimmers
    let pu = RIVER.z0 + aw;
    for (let k = 0; k < n - 1; k++) {
      addBox(r.c, pu + pier / 2, half, pier / 2, 0, RIVER.bed, -1.2, Mat.Stone);
      pu += pier + aw;
    }
  }
}

// =============================================================================================
// Special zones: Concorde, Tuileries, Louvre court, Champ-de-Mars, Étoile island
function buildZones(cb: ChunkedBufs) {
  const curb = (x: number, z: number) => cb.get('stone', x, z).color(0.85, 0.83, 0.8);
  // Concorde: cobbles
  slabRect(cb.get('cob', 130, 0), curb(130, 0), CONCORDE.x0, CONCORDE.z0, CONCORDE.x1, CONCORDE.z1, 0.2);
  // Tuileries: gravel with grass parterres
  slabRect(cb.get('gravel', 360, 0), curb(360, 0), TUILERIES.x0, TUILERIES.z0, TUILERIES.x1, TUILERIES.z1, 0.15);
  const g = cb.get('grass', 360, 0);
  for (const [x0, x1] of [
    [215, 300],
    [315, 410],
    [425, 505],
  ])
    for (const [z0, z1] of [
      [-105, -62],
      [-18, 18],
      [62, 104],
    ]) {
      if (z0 === -18 && x0 !== 315) continue;
      g.poly(
        [
          [x0, z0],
          [x1, z0],
          [x1, z1],
          [x0, z1],
        ],
        SIDEWALK_Y + 0.02,
        true,
        0.2,
      );
    }
  // Louvre / Cour Napoléon: cobbles
  slabRect(cb.get('cob', 640, 0), curb(640, 0), LOUVRE.x0, LOUVRE.z0, LOUVRE.x1, LOUVRE.z1, 0.2);
  // Champ-de-Mars: gravel with long lawns
  slabRect(cb.get('gravel', -380, 530), curb(-380, 530), CHAMP.x0, CHAMP.z0, CHAMP.x1, CHAMP.z1, 0.15);
  const cg = cb.get('grass', -380, 530);
  for (const [x0, x1] of [
    [-480, -405],
    [-355, -280],
  ])
    cg.poly(
      [
        [x0, 455],
        [x1, 455],
        [x1, 765],
        [x0, 765],
      ],
      SIDEWALK_Y + 0.02,
      true,
      0.2,
    );
  cg.poly(
    [
      [-480, 300],
      [-280, 300],
      [-280, 318],
      [-480, 318],
    ],
    SIDEWALK_Y + 0.02,
    true,
    0.2,
  );
  // Étoile island (disc)
  const pts: P2[] = [];
  for (let k = 0; k < 48; k++) {
    const t = (k / 48) * Math.PI * 2;
    pts.push([ETOILE.x + Math.cos(t) * ETOILE.island, ETOILE.z + Math.sin(t) * ETOILE.island]);
  }
  slabPoly(cb.get('cob', ETOILE.x, ETOILE.z), curb(ETOILE.x, ETOILE.z), pts, 0.2);
}

// =============================================================================================
// Far city: low-detail boxes beyond the playable area + skyline landmarks
function buildFarCity(cb: ChunkedBufs) {
  const r = new Rng(31337);
  const inner = { x0: WORLD.x0 - 95, x1: WORLD.x1 + 95, z0: WORLD.z0 - 95, z1: WORLD.z1 + 95 };
  for (let x = -2600; x < 2600; x += 60) {
    for (let z = -2500; z < 2500; z += 60) {
      if (x + 60 > inner.x0 && x < inner.x1 && z + 60 > inner.z0 && z < inner.z1) continue;
      if (z + 60 > RIVER.z0 - 20 && z < RIVER.z1 + 20) continue;
      const d = Math.max(Math.abs(x), Math.abs(z));
      if (d > 2500) continue;
      // a block = 4 buildings
      for (const [ox, oz] of [
        [6, 6],
        [32, 6],
        [6, 32],
        [32, 32],
      ]) {
        const w = r.range(18, 24),
          dd = r.range(18, 24);
        const fl = r.int(5, 8);
        const h = 4.6 + fl * 3.1;
        const cx = x + ox + w / 2,
          cz = z + oz + dd / 2;
        const t = 0.85 + r.next() * 0.15;
        const fac = cb.get('facA', cx, cz).color(t, t * 0.95, t * 0.87);
        const poly: P2[] = [
          [cx - w / 2, cz - dd / 2],
          [cx + w / 2, cz - dd / 2],
          [cx + w / 2, cz + dd / 2],
          [cx - w / 2, cz + dd / 2],
        ];
        const nrm: P2[] = [
          [0, -1],
          [1, 0],
          [0, 1],
          [-1, 0],
        ];
        for (let i = 0; i < 4; i++) {
          const a = poly[i],
            b = poly[(i + 1) % 4];
          const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
          fac.wall(a[0], a[1], b[0], b[1], 0, h, nrm[i][0], nrm[i][1], 0, -0.25, L / 13.6, h / 12.4 - 0.25);
        }
        const zc = cb.get('zinc', cx, cz).color(0.9, 0.9, 0.92);
        zc.poly(poly, h, true, 1 / 3);
      }
    }
  }
}

function buildSkyline(group: THREE.Group) {
  const mat = new THREE.MeshStandardMaterial({ color: 0x8a8f96, roughness: 0.6, metalness: 0.3 });
  const glass = new THREE.MeshStandardMaterial({ color: 0x4b5a6a, roughness: 0.15, metalness: 0.8 });
  const white = new THREE.MeshStandardMaterial({ color: 0xf1ece0, roughness: 0.8 });
  // Tour Montparnasse (south)
  const mp = new THREE.Mesh(new THREE.BoxGeometry(50, 210, 32), glass);
  mp.position.set(250, 105, 1900);
  group.add(mp);
  // La Défense towers + Grande Arche (west)
  const r = new Rng(5);
  for (let i = 0; i < 14; i++) {
    const h = r.range(90, 230);
    const t = new THREE.Mesh(new THREE.BoxGeometry(r.range(25, 45), h, r.range(25, 45)), r.chance(0.5) ? glass : mat);
    t.position.set(-2900 + r.range(-250, 250), h / 2, -40 + r.range(-350, 350));
    group.add(t);
  }
  const arche = new THREE.Group();
  const s = 110;
  const parts: [number, number, number, number, number, number][] = [
    [0, s - 6, 0, s, 12, 70],
    [0, 6, 0, s, 12, 70],
    [-s / 2 + 6, s / 2, 0, 12, s, 70],
    [s / 2 - 6, s / 2, 0, 12, s, 70],
  ];
  for (const [x, y, z, w, h, d] of parts) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), white);
    m.position.set(x, y, z);
    arche.add(m);
  }
  arche.position.set(-2650, 0, -40);
  arche.rotation.y = Math.PI / 2;
  group.add(arche);
  // Sacré-Cœur on the Montmartre hill (north)
  const hill = new THREE.Mesh(new THREE.SphereGeometry(420, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0x55633f, roughness: 1 }));
  hill.scale.y = 0.18;
  hill.position.set(500, -10, -2500);
  group.add(hill);
  const sc = new THREE.Group();
  const body = new THREE.Mesh(new THREE.BoxGeometry(60, 30, 80), white);
  body.position.y = 15;
  sc.add(body);
  const dome = new THREE.Mesh(new THREE.SphereGeometry(16, 20, 12), white);
  dome.scale.y = 1.4;
  dome.position.y = 50;
  sc.add(dome);
  const drum = new THREE.Mesh(new THREE.CylinderGeometry(14, 14, 18, 20), white);
  drum.position.y = 36;
  sc.add(drum);
  for (const [dx, dz] of [
    [-22, -26],
    [22, -26],
    [-22, 26],
    [22, 26],
  ]) {
    const d = new THREE.Mesh(new THREE.SphereGeometry(7, 14, 10), white);
    d.scale.y = 1.4;
    d.position.set(dx, 36, dz);
    sc.add(d);
  }
  const tower = new THREE.Mesh(new THREE.BoxGeometry(12, 70, 12), white);
  tower.position.set(0, 35, 45);
  sc.add(tower);
  sc.position.set(500, 65, -2500);
  group.add(sc);
  group.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) o.castShadow = false;
  });
}

// =============================================================================================
export interface City {
  group: THREE.Group;
  mats: CityMats;
  setNight(k: number): void;
  update(dt: number, time: number, camX: number, camZ: number): void;
  signNames: string[];
  /** enterable rooms (apartment, shops, bank) */
  interiors: Interiors;
}

export function buildCity(): City {
  const group = new THREE.Group();
  group.name = 'city';
  const mats = makeCityMaterials();
  const cb = new ChunkedBufs(400);
  getPlaces(); // marks the lots that hold a place before buildLot runs

  // asphalt planes (north and south of the Seine)
  const ground = (z0: number, z1: number) => {
    const w = 2800,
      h = z1 - z0;
    const geo = new THREE.PlaneGeometry(w, h, 1, 1);
    const uv = geo.attributes.uv as THREE.BufferAttribute;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, (uv.getX(i) * w) / 6, (uv.getY(i) * h) / 6);
    const m = new THREE.Mesh(geo, mats.asphalt);
    m.rotation.x = -Math.PI / 2;
    m.position.set(0, 0, (z0 + z1) / 2);
    m.receiveShadow = true;
    group.add(m);
  };
  ground(-2600, RIVER.quayN);
  ground(RIVER.quayS, 2600);

  // sidewalk slabs per cell
  for (const c of [...CELLS, ...OUTER]) {
    const cx = (c.x0 + c.x1) / 2,
      cz = (c.z0 + c.z1) / 2;
    const top = cb.get(c.kind === 'garden' ? 'grass' : 'side', cx, cz);
    const curb = cb.get('stone', cx, cz).color(0.85, 0.83, 0.8);
    if (c.etoile) slabPoly(top, curb, etoileClip(c));
    else slabRect(top, curb, c.x0, c.z0, c.x1, c.z1);
    if (c.kind === 'square') {
      const g = cb.get('grass', cx, cz);
      const m = Math.max(c.sw.n, c.sw.w) + 2;
      g.poly(
        [
          [c.x0 + m, c.z0 + m],
          [c.x1 - m, c.z0 + m],
          [c.x1 - m, c.z1 - m],
          [c.x0 + m, c.z1 - m],
        ],
        SIDEWALK_Y + 0.02,
        true,
        0.2,
      );
    }
  }
  buildZones(cb);

  // markings + medians
  const mk = new GeoBuf(1 << 16);
  const medTop = cb.get('side', 0, -1000);
  const medCurb = cb.get('stone', 0, -1000);
  buildMarkings(mk, medCurb, medTop);
  const mkMesh = new THREE.Mesh(mk.toGeometry(), mats.marking);
  mkMesh.receiveShadow = true;
  group.add(mkMesh);

  buildRiver(group, mats, cb);

  // buildings
  for (const l of LOTS) buildLot(cb, l);

  // ground-level static colliders for the special zones
  for (const p of [[-1, 1]]) void p;

  buildFarCity(cb);
  const n0 = group.children.length;
  cb.build(mats as unknown as Record<string, THREE.Material>, group);
  // distance culling of the 400 m chunk meshes: small details go first, facades last
  // (FogExp2 0.00085 hides 70% of a colour at 1300 m and 98% at 2400 m)
  const CULL: Record<string, number> = { rail: 600, shop: 900, dormer: 1100, side: 1300, grass: 1300, gravel: 1300, cob: 1300, stone: 1800 };
  const matKey = new Map<THREE.Material, string>(Object.entries(mats).map(([k, m]) => [m as THREE.Material, k]));
  const chunks = group.children.slice(n0).flatMap((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return [];
    m.geometry.computeBoundingBox();
    const b = m.geometry.boundingBox!;
    const d = CULL[matKey.get(m.material as THREE.Material) ?? ''] ?? 2400;
    return [{ m, x0: b.min.x, x1: b.max.x, z0: b.min.z, z1: b.max.z, d2: d * d }];
  });
  let lastX = 1e9,
    lastZ = 1e9;
  buildSkyline(group);
  const interiors = buildInteriors(mats);
  group.add(interiors.group);

  // street name plaques (blue enamel) at block corners
  const names = Array.from(new Set(ROADS.flatMap((r) => r.names.map((n) => n.name)))).filter((n) => !n.startsWith('Pont') && !n.startsWith('Quai') && !n.startsWith('Cours'));
  const label = (n: string) => {
    const sp = n.indexOf(' ');
    const idx = n.indexOf(' ', sp + 1);
    const split = n.length > 16 ? (n.startsWith('Rue de') || n.startsWith('Avenue de') ? idx : sp) : -1;
    return split > 0 ? `${n.slice(0, split).toUpperCase()}|${n.slice(split + 1).toUpperCase()}` : n.toUpperCase();
  };
  const atlas = T.makeStreetSignAtlas(names.map(label));
  mats.sign.map = atlas.texture;
  mats.sign.needsUpdate = true;
  const sb = new GeoBuf(4096);
  const plaque = (x: number, z: number, nx: number, nz: number, name: string) => {
    const i = names.indexOf(name);
    if (i < 0) return;
    const col = i % atlas.cols,
      row = Math.floor(i / atlas.cols);
    const u0 = col * atlas.cellW,
      u1 = u0 + atlas.cellW;
    const v1 = 1 - row * atlas.cellH,
      v0 = v1 - atlas.cellH;
    const hw = 0.55,
      y0 = 3.1,
      y1 = 3.1 + 0.28;
    const tx = -nz,
      tz = nx;
    const px = x + nx * 0.06,
      pz = z + nz * 0.06;
    sb.wall(px - tx * hw, pz - tz * hw, px + tx * hw, pz + tz * hw, y0, y1, nx, nz, 0, 0, 1, 1);
    // fix uvs of the last quad to the atlas cell (wall() may have flipped direction)
    const k = sb.nv - 4;
    const flipped = sb.pos[k * 3] !== px - tx * hw;
    const us = flipped ? [u1, u0] : [u0, u1];
    sb.uv[k * 2] = us[0];
    sb.uv[k * 2 + 1] = v0;
    sb.uv[k * 2 + 2] = us[1];
    sb.uv[k * 2 + 3] = v0;
    sb.uv[k * 2 + 4] = us[1];
    sb.uv[k * 2 + 5] = v1;
    sb.uv[k * 2 + 6] = us[0];
    sb.uv[k * 2 + 7] = v1;
  };
  for (const c of CELLS) {
    if (c.kind !== 'block' || c.etoile) continue;
    const R = { x0: c.x0 + c.sw.w, x1: c.x1 - c.sw.e, z0: c.z0 + c.sw.n, z1: c.z1 - c.sw.s };
    const xrW = XROADS[c.i],
      xrE = XROADS[c.i + 1];
    const zrN = roadsZ[c.j],
      zrS = roadsZ[c.j + 1];
    const cx = (c.x0 + c.x1) / 2,
      cz = (c.z0 + c.z1) / 2;
    const off = 7;
    plaque(R.x0 + off, R.z0, 0, -1, roadName(zrN, cx));
    plaque(R.x1 - off, R.z1, 0, 1, roadName(zrS, cx));
    plaque(R.x0, R.z1 - off, -1, 0, roadName(xrW, cz));
    plaque(R.x1, R.z0 + off, 1, 0, roadName(xrE, cz));
  }
  if (!sb.empty) {
    const m = new THREE.Mesh(sb.toGeometry(), mats.sign);
    group.add(m);
  }

  const emissive = [mats.facA, mats.facO, mats.facP, mats.shop];
  let nightK = -1;
  return {
    group,
    mats,
    signNames: names,
    interiors,
    setNight(k: number) {
      if (Math.abs(k - nightK) < 0.01) return;
      nightK = k;
      for (const m of emissive) m.emissiveIntensity = k * (m === mats.shop ? 2.2 : 1.6);
    },
    update(dt: number, time: number, camX: number, camZ: number) {
      const nm = mats.water.normalMap!;
      nm.offset.x = time * 0.004;
      nm.offset.y = time * 0.011;
      void dt;
      interiors.update(camX, camZ);
      if ((camX - lastX) ** 2 + (camZ - lastZ) ** 2 < 400) return;
      lastX = camX;
      lastZ = camZ;
      for (const c of chunks) {
        const dx = Math.max(0, c.x0 - camX, camX - c.x1),
          dz = Math.max(0, c.z0 - camZ, camZ - c.z1);
        c.m.visible = dx * dx + dz * dz < c.d2;
      }
    },
  };
}

const roadsZ = ROADS.filter((r) => r.axis === 'z');
void CENTRAL;
void roadW;
void addWall;
void addCircle;
void ({} as Edge);
