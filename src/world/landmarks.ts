// Monuments: Eiffel tower (procedural lattice), Arc de Triomphe, obelisk + Concorde fountains,
// Louvre pyramid, Trocadéro fountains. Night lighting (golden tower, sparkles, beacon).
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { Rng } from '../util';
import * as T from '../textures';
import { EIFFEL, ETOILE, OBELISK, PYRAMID, SIDEWALK_Y, TROCA } from './layout';
import { addBox, addCircle, Mat } from './colliders';

function canvas(w: number, h: number) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return { c, g: c.getContext('2d')! };
}
function ctex(c: HTMLCanvasElement, srgb = true) {
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 8;
  return t;
}
function clean(g: THREE.BufferGeometry) {
  const n = g.index ? g.toNonIndexed() : g;
  for (const k of Object.keys(n.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'uv') n.deleteAttribute(k);
  return n;
}
const merge = (l: THREE.BufferGeometry[]) => mergeGeometries(l.map(clean), false)!;

// ------------------------------------------------------------------------------------------------
// textures
function latticeTexture() {
  const S = 256;
  const { c, g } = canvas(S, S);
  g.clearRect(0, 0, S, S);
  g.strokeStyle = '#6a5442';
  g.lineCap = 'square';
  // frame
  g.lineWidth = 30;
  g.strokeRect(0, 0, S, S);
  // big X
  g.lineWidth = 20;
  g.beginPath();
  g.moveTo(0, 0);
  g.lineTo(S, S);
  g.moveTo(S, 0);
  g.lineTo(0, S);
  g.stroke();
  // secondary lattice
  g.lineWidth = 7;
  g.beginPath();
  for (let i = -S; i <= S; i += 32) {
    g.moveTo(i, 0);
    g.lineTo(i + S, S);
    g.moveTo(i + S, 0);
    g.lineTo(i, S);
  }
  g.stroke();
  g.lineWidth = 12;
  g.beginPath();
  g.moveTo(0, S / 2);
  g.lineTo(S, S / 2);
  g.stroke();
  // subtle rivet shading
  const img = g.getImageData(0, 0, S, S);
  for (let i = 0; i < img.data.length; i += 4) {
    if (img.data[i + 3] > 0) {
      const n = (Math.random() - 0.5) * 18;
      img.data[i] += n;
      img.data[i + 1] += n;
      img.data[i + 2] += n;
    }
  }
  g.putImageData(img, 0, 0);
  const t = ctex(c);
  return t;
}

function glassTexture() {
  const S = 512;
  const { c, g } = canvas(S, S);
  g.fillStyle = 'rgba(150,175,185,0.32)';
  g.fillRect(0, 0, S, S);
  g.strokeStyle = 'rgba(40,44,48,1)';
  g.lineWidth = 6;
  g.beginPath();
  for (let i = -S; i <= S * 2; i += 64) {
    g.moveTo(i, 0);
    g.lineTo(i + S, S);
    g.moveTo(i, 0);
    g.lineTo(i - S, S);
  }
  g.stroke();
  return ctex(c);
}

function reliefTexture(seed: number) {
  const r = new Rng(seed);
  const W = 256,
    H = 320;
  const { c, g } = canvas(W, H);
  g.fillStyle = '#b9ab90';
  g.fillRect(0, 0, W, H);
  for (let i = 0; i < 70; i++) {
    const x = r.range(20, W - 20),
      y = r.range(30, H - 20);
    const gr = g.createRadialGradient(x - 4, y - 6, 2, x, y, r.range(10, 34));
    gr.addColorStop(0, 'rgba(235,225,200,0.9)');
    gr.addColorStop(0.6, 'rgba(160,145,118,0.6)');
    gr.addColorStop(1, 'rgba(90,80,62,0)');
    g.fillStyle = gr;
    g.beginPath();
    g.ellipse(x, y, r.range(8, 22), r.range(18, 40), r.range(-0.6, 0.6), 0, Math.PI * 2);
    g.fill();
  }
  g.strokeStyle = 'rgba(80,70,55,0.9)';
  g.lineWidth = 8;
  g.strokeRect(4, 4, W - 8, H - 8);
  return ctex(c);
}

function hieroglyphTexture() {
  const r = new Rng(3);
  const W = 128,
    H = 1024;
  const { c, g } = canvas(W, H);
  g.fillStyle = '#b48f7a';
  g.fillRect(0, 0, W, H);
  g.fillStyle = 'rgba(70,45,35,0.55)';
  for (const x0 of [22, 56, 90])
    for (let y = 20; y < H - 20; y += r.range(14, 26)) {
      const k = r.int(0, 3);
      if (k === 0) g.fillRect(x0 - 6, y, 12, 4);
      else if (k === 1) g.fillRect(x0 - 2, y - 6, 4, 12);
      else if (k === 2) {
        g.beginPath();
        g.arc(x0, y, 5, 0, Math.PI * 2);
        g.fill();
      } else g.fillRect(x0 - 7, y - 4, 14, 8);
    }
  return ctex(c);
}

function waterSheetTexture() {
  const S = 128;
  const { c, g } = canvas(S, S);
  const r = new Rng(9);
  g.clearRect(0, 0, S, S);
  for (let i = 0; i < 160; i++) {
    g.fillStyle = `rgba(255,255,255,${r.range(0.1, 0.5)})`;
    g.fillRect(r.range(0, S), r.range(0, S), r.range(1, 3), r.range(8, 30));
  }
  return ctex(c, false);
}

// ------------------------------------------------------------------------------------------------
/** Frustum with 4 sides between two axis-aligned rectangles (centered), UV in meters/tile. */
function frustumSides(pos: number[], uv: number[], cx0: number, cz0: number, hx0: number, hz0: number, y0: number, cx1: number, cz1: number, hx1: number, hz1: number, y1: number, tile: number) {
  const b = [
    [cx0 - hx0, cz0 - hz0],
    [cx0 + hx0, cz0 - hz0],
    [cx0 + hx0, cz0 + hz0],
    [cx0 - hx0, cz0 + hz0],
  ];
  const t = [
    [cx1 - hx1, cz1 - hz1],
    [cx1 + hx1, cz1 - hz1],
    [cx1 + hx1, cz1 + hz1],
    [cx1 - hx1, cz1 + hz1],
  ];
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    const wb = Math.hypot(b[j][0] - b[i][0], b[j][1] - b[i][1]) / tile;
    const wt = Math.hypot(t[j][0] - t[i][0], t[j][1] - t[i][1]) / tile;
    const v0 = y0 / tile,
      v1 = y1 / tile;
    const ub = (wb - wt) / 2;
    // two triangles (CCW seen from outside)
    pos.push(b[i][0], y0, b[i][1], b[j][0], y0, b[j][1], t[j][0], y1, t[j][1]);
    uv.push(0, v0, wb, v0, ub + wt, v1);
    pos.push(b[i][0], y0, b[i][1], t[j][0], y1, t[j][1], t[i][0], y1, t[i][1]);
    uv.push(0, v0, ub + wt, v1, ub, v1);
  }
}
function geoFrom(pos: number[], uv: number[]) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.computeVertexNormals();
  return g;
}

// ------------------------------------------------------------------------------------------------
function buildEiffel(lattice: THREE.Material, bronze: THREE.Material, stone: THREE.Material) {
  const grp = new THREE.Group();
  const W = (y: number) => 4 + 58 * Math.exp(-y / 70);
  const pos: number[] = [],
    uv: number[] = [];
  const Y2 = 115;
  // four legs up to the 2nd floor
  const legL = (y: number) => 24 - (24 - W(Y2)) * (y / Y2);
  const legSeg = 10;
  for (const sx of [-1, 1])
    for (const sz of [-1, 1]) {
      for (let i = 0; i < legSeg; i++) {
        const y0 = (i / legSeg) * Y2,
          y1 = ((i + 1) / legSeg) * Y2;
        const w0 = W(y0),
          w1 = W(y1);
        const l0 = legL(y0) / 2,
          l1 = legL(y1) / 2;
        frustumSides(pos, uv, sx * (w0 - l0), sz * (w0 - l0), l0, l0, y0, sx * (w1 - l1), sz * (w1 - l1), l1, l1, y1, 7);
      }
    }
  // central shaft
  const shaftSeg = 12;
  const Y3 = 276;
  for (let i = 0; i < shaftSeg; i++) {
    const y0 = Y2 + (i / shaftSeg) * (Y3 - Y2),
      y1 = Y2 + ((i + 1) / shaftSeg) * (Y3 - Y2);
    frustumSides(pos, uv, 0, 0, W(y0), W(y0), y0, 0, 0, W(y1), W(y1), y1, 5);
  }
  // campanile
  frustumSides(pos, uv, 0, 0, 4.2, 4.2, 281, 0, 0, 2.6, 2.6, 300, 3);
  // arches between the legs (under the first floor)
  for (let side = 0; side < 4; side++) {
    const seg = 24;
    const span = W(14) - legL(14) / 2 - 2; // half span between inner leg faces near the ground
    for (let i = 0; i < seg; i++) {
      const a0 = (i / seg) * Math.PI,
        a1 = ((i + 1) / seg) * Math.PI;
      const u0 = -Math.cos(a0) * span,
        u1 = -Math.cos(a1) * span;
      const y0 = 12 + Math.sin(a0) * 27,
        y1 = 12 + Math.sin(a1) * 27;
      const d = W(y0) - 1.0,
        d1 = W(y1) - 1.0;
      const th = 3.2;
      // quad in the facade plane, ribbon thickness th (radial)
      const P = (u: number, y: number, dd: number): [number, number, number] => {
        // side 0: z = -dd, u along x; rotate for others
        const v: [number, number] = [u, -dd];
        const c = [1, 0, -1, 0][side],
          s = [0, 1, 0, -1][side];
        return [v[0] * c - v[1] * s, y, v[0] * s + v[1] * c];
      };
      const p0 = P(u0, y0, d),
        p1 = P(u1, y1, d1),
        p2 = P(u1, y1 + th, d1),
        p3 = P(u0, y0 + th, d);
      pos.push(...p0, ...p1, ...p2, ...p0, ...p2, ...p3);
      const L0 = (i / seg) * 18,
        L1 = ((i + 1) / seg) * 18;
      uv.push(L0, 0, L1, 0, L1, 0.6, L0, 0, L1, 0.6, L0, 0.6);
    }
  }
  const latticeMesh = new THREE.Mesh(geoFrom(pos, uv), lattice);
  latticeMesh.castShadow = true;
  latticeMesh.receiveShadow = true;
  grp.add(latticeMesh);

  // platforms (solid bronze with lattice skirts)
  const plat: THREE.BufferGeometry[] = [];
  const ring = (y: number, h: number, outer: number, inner: number) => {
    const t = (outer - inner) / 2;
    const m = (outer + inner) / 2;
    plat.push(new THREE.BoxGeometry(outer * 2, h, t * 2).translate(0, y + h / 2, -m));
    plat.push(new THREE.BoxGeometry(outer * 2, h, t * 2).translate(0, y + h / 2, m));
    plat.push(new THREE.BoxGeometry(t * 2, h, inner * 2).translate(-m, y + h / 2, 0));
    plat.push(new THREE.BoxGeometry(t * 2, h, inner * 2).translate(m, y + h / 2, 0));
  };
  ring(57, 5, 36, 21);
  ring(Y2, 3.2, 21, 9);
  plat.push(new THREE.BoxGeometry(14, 3, 14).translate(0, Y2 + 1.5, 0));
  plat.push(new THREE.BoxGeometry(17, 6, 17).translate(0, Y3 + 3, 0));
  plat.push(new THREE.BoxGeometry(18.5, 0.8, 18.5).translate(0, Y3 + 6, 0));
  plat.push(new THREE.BoxGeometry(9, 4, 9).translate(0, 300, 0));
  plat.push(new THREE.CylinderGeometry(0.5, 0.9, 24, 8).translate(0, 314, 0));
  // leg footings
  const foot: THREE.BufferGeometry[] = [];
  for (const sx of [-1, 1])
    for (const sz of [-1, 1]) {
      foot.push(new THREE.BoxGeometry(26, 0.8, 26).translate(sx * (W(0) - 12), 0.4, sz * (W(0) - 12)));
      foot.push(new THREE.BoxGeometry(23, 0.5, 23).translate(sx * (W(0) - 12), 1.05, sz * (W(0) - 12)));
    }
  const footMesh = new THREE.Mesh(merge(foot), stone);
  footMesh.receiveShadow = true;
  grp.add(footMesh);
  const platMesh = new THREE.Mesh(merge(plat), bronze);
  platMesh.castShadow = true;
  platMesh.receiveShadow = true;
  grp.add(platMesh);
  return { grp, W };
}

function buildArc(stone: THREE.MeshStandardMaterial, reliefMats: THREE.Material[]) {
  const grp = new THREE.Group();
  const parts: THREE.BufferGeometry[] = [];
  const archHole = (half: number, spring: number) => {
    const p = new THREE.Path();
    p.moveTo(-half, 0);
    p.lineTo(half, 0);
    p.lineTo(half, spring);
    p.absarc(0, spring, half, 0, Math.PI, false);
    p.lineTo(-half, 0);
    return p;
  };
  // piers (with transverse arches): shape in (x, y), extruded along z
  for (const zs of [-1, 1]) {
    const sh = new THREE.Shape();
    sh.moveTo(-11, 0);
    sh.lineTo(-4.22, 0);
    sh.lineTo(-4.22, 14.46);
    sh.absarc(0, 14.46, 4.22, Math.PI, 0, true);
    sh.lineTo(4.22, 0);
    sh.lineTo(11, 0);
    sh.lineTo(11, 37);
    sh.lineTo(-11, 37);
    sh.lineTo(-11, 0);
    const g = new THREE.ExtrudeGeometry(sh, { depth: 15.2, bevelEnabled: false, curveSegments: 16 });
    g.translate(0, 0, zs < 0 ? -22.5 : 7.3);
    parts.push(g);
  }
  // span over the main arch: inverted U in (z, y), extruded along x
  {
    const sh = new THREE.Shape();
    sh.moveTo(-7.3, 21.89);
    sh.absarc(0, 21.89, 7.3, Math.PI, 0, true);
    sh.lineTo(7.3, 37);
    sh.lineTo(-7.3, 37);
    sh.lineTo(-7.3, 21.89);
    const g = new THREE.ExtrudeGeometry(sh, { depth: 22, bevelEnabled: false, curveSegments: 20 });
    g.rotateY(Math.PI / 2);
    g.translate(-11, 0, 0);
    parts.push(g);
  }
  // entablature, attic and cornices
  parts.push(new THREE.BoxGeometry(22, 13, 45).translate(0, 43.5, 0));
  parts.push(new THREE.BoxGeometry(23.6, 1.3, 46.6).translate(0, 37.9, 0));
  parts.push(new THREE.BoxGeometry(23.2, 1.6, 46.2).translate(0, 31.5, 0));
  parts.push(new THREE.BoxGeometry(23.0, 1.0, 46.0).translate(0, 48.9, 0));
  parts.push(new THREE.BoxGeometry(22.6, 0.8, 45.6).translate(0, 50.2, 0));
  // impost bands
  for (const zs of [-1, 1]) parts.push(new THREE.BoxGeometry(22.8, 1.1, 15.6).translate(0, 21.4, zs * 14.9));
  const g = merge(parts);
  // world-ish UV (triplanar-lite): project by dominant normal axis
  const p = g.attributes.position as THREE.BufferAttribute,
    n = g.attributes.normal as THREE.BufferAttribute,
    uvA = g.attributes.uv as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    const ax = Math.abs(n.getX(i)),
      ay = Math.abs(n.getY(i)),
      az = Math.abs(n.getZ(i));
    const x = p.getX(i),
      y = p.getY(i),
      z = p.getZ(i);
    if (ay > ax && ay > az) uvA.setXY(i, x * 0.12, z * 0.12);
    else if (ax > az) uvA.setXY(i, z * 0.12, y * 0.12);
    else uvA.setXY(i, x * 0.12, y * 0.12);
  }
  const m = new THREE.Mesh(g, stone);
  m.castShadow = true;
  m.receiveShadow = true;
  grp.add(m);
  // sculpture groups on the main facades (±x), one per pier
  let k = 0;
  for (const xs of [-1, 1])
    for (const zs of [-1, 1]) {
      const relief = new THREE.Mesh(new THREE.BoxGeometry(1.4, 11.5, 8.6), reliefMats[k++ % reliefMats.length]);
      relief.position.set(xs * 11.6, 8.5, zs * 14.9);
      relief.castShadow = true;
      grp.add(relief);
    }
  // frieze reliefs on the side faces
  for (const zs of [-1, 1]) {
    const relief = new THREE.Mesh(new THREE.BoxGeometry(14, 6, 0.8), reliefMats[(k++ + 1) % reliefMats.length]);
    relief.position.set(0, 27, zs * 22.7);
    grp.add(relief);
  }
  return grp;
}

// ------------------------------------------------------------------------------------------------
export interface Landmarks {
  group: THREE.Group;
  reflective: THREE.MeshStandardMaterial[];
  update(dt: number, time: number, night: number, hour: number): void;
}

export function buildLandmarks(cityStone: THREE.MeshStandardMaterial, water: THREE.MeshStandardMaterial): Landmarks {
  const stone = cityStone.clone();
  stone.vertexColors = false;
  const group = new THREE.Group();
  group.name = 'landmarks';

  // ---------------------------------------------------------------- Eiffel
  const lattice = new THREE.MeshStandardMaterial({
    map: latticeTexture(),
    alphaTest: 0.42,
    side: THREE.DoubleSide,
    roughness: 0.65,
    metalness: 0.35,
    emissive: 0xffa040,
    emissiveIntensity: 0,
  });
  lattice.map!.anisotropy = 16;
  const bronze = new THREE.MeshStandardMaterial({ color: 0x5c4a3a, roughness: 0.6, metalness: 0.4, emissive: 0xffa040, emissiveIntensity: 0 });
  const eiffel = buildEiffel(lattice, bronze, stone);
  eiffel.grp.position.set(EIFFEL.x, SIDEWALK_Y, EIFFEL.z);
  group.add(eiffel.grp);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) addBox(EIFFEL.x + sx * (eiffel.W(0) - 12), EIFFEL.z + sz * (eiffel.W(0) - 12), 13, 13, 0, 0, 60, Mat.Metal);

  // sparkles (hourly at night) and beacon
  const spN = 2600;
  const spPos = new Float32Array(spN * 3);
  const spRng = new Rng(17);
  for (let i = 0; i < spN; i++) {
    const y = Math.pow(spRng.next(), 1.35) * 290;
    const w = y < 115 ? eiffel.W(y) - spRng.range(0, 10) : eiffel.W(y);
    const side = spRng.int(0, 3);
    const u = spRng.range(-1, 1) * w;
    const v = (spRng.chance(0.5) ? 1 : -1) * w;
    spPos[i * 3] = side < 2 ? u : v;
    spPos[i * 3 + 1] = y + 1;
    spPos[i * 3 + 2] = side < 2 ? v : u;
  }
  const spGeo = new THREE.BufferGeometry();
  spGeo.setAttribute('position', new THREE.BufferAttribute(spPos, 3));
  const spCol = new Float32Array(spN * 3);
  spGeo.setAttribute('color', new THREE.BufferAttribute(spCol, 3));
  const sparkMat = new THREE.PointsMaterial({
    size: 2.2,
    map: T.radialSprite('rgba(255,255,255,1)', 'rgba(255,255,255,0)', 64),
    vertexColors: true,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    sizeAttenuation: true,
    fog: false,
  });
  const sparkles = new THREE.Points(spGeo, sparkMat);
  sparkles.frustumCulled = false;
  sparkles.visible = false;
  eiffel.grp.add(sparkles);
  const beamMat = new THREE.MeshBasicMaterial({
    color: 0xfff2c0,
    transparent: true,
    opacity: 0.0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
    fog: false,
    vertexColors: true,
  });
  const beamGeo = new THREE.ConeGeometry(34, 1400, 16, 10, true);
  beamGeo.translate(0, -700, 0);
  {
    const bp = beamGeo.attributes.position;
    const bc = new Float32Array(bp.count * 3);
    for (let i = 0; i < bp.count; i++) {
      const f = Math.pow(1 - Math.min(1, -bp.getY(i) / 1400), 2.2);
      bc[i * 3] = bc[i * 3 + 1] = bc[i * 3 + 2] = f;
    }
    beamGeo.setAttribute('color', new THREE.BufferAttribute(bc, 3));
  }
  beamGeo.rotateZ(Math.PI / 2 - 0.03);
  const beacon = new THREE.Group();
  beacon.position.set(0, 306, 0);
  const b1 = new THREE.Mesh(beamGeo, beamMat);
  const b2 = new THREE.Mesh(beamGeo, beamMat);
  b2.rotation.y = Math.PI;
  beacon.add(b1, b2);
  eiffel.grp.add(beacon);

  // ---------------------------------------------------------------- Arc de Triomphe
  const reliefMats = [11, 12, 13].map((s) => new THREE.MeshStandardMaterial({ map: reliefTexture(s), roughness: 0.9 }));
  const arc = buildArc(stone, reliefMats);
  arc.position.set(ETOILE.x, SIDEWALK_Y, ETOILE.z);
  group.add(arc);
  for (const xs of [-1, 1]) {
    // four piers: each pier is split by the transverse arch into two blocks
    for (const zs of [-1, 1]) {
      addBox(ETOILE.x + xs * 7.6, ETOILE.z + zs * 14.9, 3.4, 7.6, 0, 0, 50, Mat.Stone);
    }
  }

  // ---------------------------------------------------------------- Obelisk
  {
    const og = new THREE.Group();
    const granite = new THREE.MeshStandardMaterial({ color: 0x8d8780, roughness: 0.6 });
    const ped = new THREE.Mesh(new THREE.BoxGeometry(5, 8.5, 5).translate(0, 4.25, 0), granite);
    const ped2 = new THREE.Mesh(new THREE.BoxGeometry(6.2, 1.2, 6.2).translate(0, 0.6, 0), granite);
    const pos: number[] = [],
      uv: number[] = [];
    frustumSides(pos, uv, 0, 0, 1.25, 1.25, 8.5, 0, 0, 0.8, 0.8, 29.5, 1);
    const shaftGeo = geoFrom(pos, uv);
    // remap UV to the hieroglyph strip
    const u = shaftGeo.attributes.uv as THREE.BufferAttribute;
    for (let i = 0; i < u.count; i++) u.setXY(i, u.getX(i) / 2.5, (u.getY(i) - 8.5) / 21);
    const shaft = new THREE.Mesh(shaftGeo, new THREE.MeshStandardMaterial({ map: hieroglyphTexture(), roughness: 0.55 }));
    const tip = new THREE.Mesh(new THREE.ConeGeometry(1.13, 2.6, 4).rotateY(Math.PI / 4).translate(0, 30.8, 0), new THREE.MeshStandardMaterial({ color: 0xd8a640, metalness: 1, roughness: 0.25 }));
    for (const m of [ped, ped2, shaft, tip]) {
      m.castShadow = true;
      m.receiveShadow = true;
      og.add(m);
    }
    og.position.set(OBELISK.x, SIDEWALK_Y, OBELISK.z);
    group.add(og);
    addBox(OBELISK.x, OBELISK.z, 3.1, 3.1, 0, 0, 30, Mat.Stone);
  }

  // ---------------------------------------------------------------- Fountains (Concorde + Trocadéro)
  const sheetTex = waterSheetTexture();
  const sheetMat = new THREE.MeshBasicMaterial({ map: sheetTex, transparent: true, opacity: 0.75, depthWrite: false, side: THREE.DoubleSide, color: 0xdfeaf0 });
  const bronzeDark = new THREE.MeshStandardMaterial({ color: 0x2e3a30, metalness: 0.7, roughness: 0.35 });
  const fountain = (x: number, z: number) => {
    const fg = new THREE.Group();
    const rim = new THREE.Mesh(new THREE.TorusGeometry(8, 0.45, 8, 48).rotateX(Math.PI / 2).translate(0, 0.65, 0), stone);
    const wall = new THREE.Mesh(new THREE.CylinderGeometry(8.2, 8.2, 0.7, 48, 1, true).translate(0, 0.35, 0), stone);
    const pool = new THREE.Mesh(new THREE.CircleGeometry(7.9, 48).rotateX(-Math.PI / 2).translate(0, 0.45, 0), water);
    const col = new THREE.Mesh(
      merge([
        new THREE.CylinderGeometry(1.1, 1.6, 3, 16).translate(0, 1.5, 0),
        new THREE.CylinderGeometry(3.4, 0.9, 0.7, 24).translate(0, 3.3, 0),
        new THREE.CylinderGeometry(0.6, 0.8, 2.6, 12).translate(0, 4.9, 0),
        new THREE.CylinderGeometry(1.9, 0.5, 0.5, 20).translate(0, 6.4, 0),
        new THREE.CylinderGeometry(0.15, 0.3, 1.4, 8).translate(0, 7.3, 0),
      ]),
      bronzeDark,
    );
    const s1 = new THREE.Mesh(new THREE.CylinderGeometry(3.4, 4.2, 3.2, 32, 1, true).translate(0, 2.05, 0), sheetMat);
    const s2 = new THREE.Mesh(new THREE.CylinderGeometry(1.9, 2.4, 2.5, 24, 1, true).translate(0, 5.4, 0), sheetMat);
    const jet = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.35, 3, 10, 1, true).translate(0, 9.3, 0), sheetMat);
    for (const m of [rim, wall, col]) {
      m.castShadow = true;
      m.receiveShadow = true;
    }
    fg.add(rim, wall, pool, col, s1, s2, jet);
    fg.position.set(x, SIDEWALK_Y, z);
    group.add(fg);
    addCircle(x, z, 8.6, 0, 1.1, Mat.Stone);
  };
  fountain(OBELISK.x, OBELISK.z - 46);
  fountain(OBELISK.x, OBELISK.z + 46);

  // Trocadéro: long basin with water cannons aimed at the Eiffel tower
  {
    const tx = EIFFEL.x,
      z0 = TROCA.z0 + 6,
      z1 = TROCA.z1 - 14;
    const basin = new THREE.Mesh(new THREE.PlaneGeometry(36, z1 - z0).rotateX(-Math.PI / 2), water);
    basin.position.set(tx, SIDEWALK_Y - 0.25, (z0 + z1) / 2);
    group.add(basin);
    const edge = new THREE.Mesh(
      merge([
        new THREE.BoxGeometry(37.6, 0.6, 0.8).translate(0, 0.3, z0 - 0.4 - (z0 + z1) / 2),
        new THREE.BoxGeometry(37.6, 0.6, 0.8).translate(0, 0.3, z1 + 0.4 - (z0 + z1) / 2),
        new THREE.BoxGeometry(0.8, 0.6, z1 - z0).translate(-18.4, 0.3, 0),
        new THREE.BoxGeometry(0.8, 0.6, z1 - z0).translate(18.4, 0.3, 0),
      ]),
      stone,
    );
    edge.position.set(tx, SIDEWALK_Y - 0.3, (z0 + z1) / 2);
    edge.receiveShadow = true;
    group.add(edge);
    addBox(tx, (z0 + z1) / 2, 18.8, (z1 - z0) / 2, 0, 0, 0.6, Mat.Stone);
    // vertical jets
    const jets: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 12; i++) {
      const x = -14 + (i % 6) * 5.6,
        z = -((z1 - z0) / 2) + 8 + Math.floor(i / 6) * ((z1 - z0) - 16);
      jets.push(new THREE.CylinderGeometry(0.1, 0.45, 7, 8, 1, true).translate(x, 3.5, z));
    }
    const jm = new THREE.Mesh(merge(jets), sheetMat);
    jm.position.set(tx, SIDEWALK_Y, (z0 + z1) / 2);
    group.add(jm);
  }

  // ---------------------------------------------------------------- Louvre pyramid
  const glass = new THREE.MeshStandardMaterial({
    map: glassTexture(),
    transparent: true,
    side: THREE.DoubleSide,
    depthWrite: false,
    metalness: 0.7,
    roughness: 0.05,
    color: 0xc6d6de,
  });
  {
    const pg = new THREE.Group();
    const half = 17.7,
      h = 21.6;
    const geo = new THREE.ConeGeometry(half * Math.SQRT2, h, 4, 1, true).rotateY(Math.PI / 4).translate(0, h / 2, 0);
    const u = geo.attributes.uv as THREE.BufferAttribute,
      p = geo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < u.count; i++) u.setXY(i, (p.getX(i) + p.getZ(i)) / 9, p.getY(i) / 6);
    const pyr = new THREE.Mesh(geo, glass);
    pyr.renderOrder = 3;
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(half * 2, half * 2).rotateX(-Math.PI / 2).translate(0, -3, 0), new THREE.MeshStandardMaterial({ color: 0x9c9388, roughness: 0.5 }));
    const frame = new THREE.Mesh(
      merge([
        new THREE.BoxGeometry(half * 2 + 0.6, 0.5, 0.6).translate(0, 0.25, -half),
        new THREE.BoxGeometry(half * 2 + 0.6, 0.5, 0.6).translate(0, 0.25, half),
        new THREE.BoxGeometry(0.6, 0.5, half * 2).translate(-half, 0.25, 0),
        new THREE.BoxGeometry(0.6, 0.5, half * 2).translate(half, 0.25, 0),
      ]),
      new THREE.MeshStandardMaterial({ color: 0x33373b, metalness: 0.8, roughness: 0.3 }),
    );
    pg.add(floor, frame, pyr);
    // triangular pools around
    for (let k = 0; k < 4; k++) {
      const a = (k * Math.PI) / 2;
      const tri = new THREE.Shape([new THREE.Vector2(-26, 20), new THREE.Vector2(26, 20), new THREE.Vector2(0, 44)]);
      const tg = new THREE.ShapeGeometry(tri).rotateX(Math.PI / 2).rotateY(a).translate(0, 0.32, 0);
      const tw = new THREE.Mesh(tg, water);
      pg.add(tw);
      const rimG = new THREE.EdgesGeometry(tg);
      void rimG;
    }
    pg.position.set(PYRAMID.x, SIDEWALK_Y, PYRAMID.z);
    group.add(pg);
    addBox(PYRAMID.x, PYRAMID.z, half + 0.3, half + 0.3, 0, 0, h, Mat.Glass);
  }

  // ---------------------------------------------------------------- update
  let sparkT = 0;
  return {
    group,
    reflective: [glass],
    update(dt, time, night, hour) {
      const k = THREE.MathUtils.smoothstep(night, 0.2, 0.7);
      lattice.emissiveIntensity = k * 0.55;
      bronze.emissiveIntensity = k * 0.35;
      // beacon rotates at night
      beamMat.opacity = k * 0.16;
      beacon.visible = k > 0.02;
      beacon.rotation.y = time * 0.6;
      // sparkles during the first 10 minutes of every hour
      const minute = (hour % 1) * 60;
      const on = k > 0.3 && minute < 10;
      sparkles.visible = on;
      if (on) {
        sparkT += dt;
        if (sparkT > 0.05) {
          sparkT = 0;
          for (let i = 0; i < spN; i++) {
            const v = Math.random() < 0.06 ? 3 + Math.random() * 3 : 0;
            spCol[i * 3] = v;
            spCol[i * 3 + 1] = v * 0.97;
            spCol[i * 3 + 2] = v * 0.9;
          }
          (spGeo.attributes.color as THREE.BufferAttribute).needsUpdate = true;
        }
      }
      sheetTex.offset.y = (time * 1.6) % 1;
    },
  };
}
