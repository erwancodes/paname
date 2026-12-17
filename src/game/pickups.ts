// Pickups: weapons, health, armour, cash drops. Spinning glowing items with a light column.
import * as THREE from 'three';
import { groundY } from '../world/layout';
import { pushCircle } from '../world/colliders';
import { WEAPONS, isThrowable } from './weapons';
import { gunGeo, type WeaponKind } from './humans';
import type { Game } from './game';

export type PickKind = 'weapon' | 'health' | 'armor' | 'cash';

export interface Pickup {
  kind: PickKind;
  weapon: WeaponKind;
  amount: number;
  x: number;
  y: number;
  z: number;
  active: boolean;
  respawn: number; // seconds, 0 = never (dropped)
  t: number;
  life: number;
  mesh: THREE.Object3D;
  color: string;
}

const COLORS: Record<PickKind, number> = { weapon: 0xffc640, health: 0xff3b3b, armor: 0x4f8dff, cash: 0x6fe05a };
const WCOL = ['#ffffff', '#ffc640', '#ffc640', '#ffc640', '#ff7a1a', '#ffc640', '#ffc640', '#ffc640', '#ff7a1a', '#ff7a1a'];
/** explosives glow orange */
const hot = (k: number) => k === 4 || k >= 8;

function gunMesh(kind: WeaponKind, mat: THREE.Material) {
  const g = new THREE.Group();
  const box = (w: number, h: number, d: number, x: number, y: number, z: number) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    m.position.set(x, y, z);
    g.add(m);
  };
  if (kind >= 5) {
    // bat, rifles, grenade, bottle: same model as in the hands, centred and a bit bigger when small
    const geo = gunGeo(kind);
    geo.center();
    g.add(new THREE.Mesh(geo, mat));
    g.scale.setScalar(isThrowable(kind) ? 4 : kind === 5 ? 1.5 : 1.8);
    return g;
  }
  if (kind === 1) {
    box(0.04, 0.05, 0.2, 0, 0.03, 0.02);
    box(0.035, 0.11, 0.05, 0, -0.05, -0.05);
  } else if (kind === 2) {
    box(0.05, 0.08, 0.28, 0, 0.02, 0);
    box(0.035, 0.14, 0.04, 0, -0.08, 0.02);
    box(0.02, 0.02, 0.1, 0, 0.03, 0.18);
  } else if (kind === 3) {
    box(0.05, 0.06, 0.75, 0, 0.02, 0.1);
    box(0.05, 0.1, 0.28, 0, -0.02, -0.38);
    box(0.06, 0.05, 0.18, 0, -0.03, 0.22);
  } else {
    const t = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 1.0, 12), mat);
    t.rotation.x = Math.PI / 2;
    g.add(t);
    const w = new THREE.Mesh(new THREE.ConeGeometry(0.09, 0.22, 12), mat);
    w.rotation.x = Math.PI / 2;
    w.position.z = 0.6;
    g.add(w);
  }
  g.scale.setScalar(2.1);
  return g;
}

export class Pickups {
  list: Pickup[] = [];
  group = new THREE.Group();
  private beamGeo = new THREE.CylinderGeometry(0.35, 0.35, 5, 16, 1, true);
  private ringGeo = new THREE.RingGeometry(0.45, 0.62, 32);
  private beamMats = new Map<number, THREE.MeshBasicMaterial>();
  private itemMats = new Map<number, THREE.MeshStandardMaterial>();
  private cashGeo = new THREE.BoxGeometry(0.32, 0.12, 0.16);
  private crossGeo: THREE.BufferGeometry;
  private shieldGeo = new THREE.CylinderGeometry(0.28, 0.22, 0.08, 6);

  constructor(private g: Game) {
    this.beamGeo.translate(0, 2.5, 0);
    this.ringGeo.rotateX(-Math.PI / 2);
    const a = new THREE.BoxGeometry(0.5, 0.16, 0.16),
      b = new THREE.BoxGeometry(0.16, 0.5, 0.16);
    this.crossGeo = mergeTwo(a, b);
    g.scene.add(this.group);
    // fixed pickups around the start (Champ-de-Mars) and in the city
    this.add('weapon', -330, 470, 2, 90, 60);
    this.add('weapon', -380, 520, 4, 4, 90);
    this.add('health', -420, 470, 0, 100, 45);
    this.add('armor', -440, 560, 0, 100, 60);
    this.add('weapon', -380, 80, 3, 24, 60);
    this.add('weapon', 300, 0, 2, 120, 60);
    this.add('health', 140, -60, 0, 100, 45);
    this.add('armor', 620, 60, 0, 100, 60);
    this.add('weapon', 560, -60, 4, 4, 120);
    this.add('health', -600, 40, 0, 100, 45);
    this.add('weapon', -620, -120, 3, 24, 60);
    this.add('armor', 860, 70, 0, 100, 60);
    this.add('weapon', -360, 455, 5, 1, 60);
    this.add('weapon', -400, 540, 8, 3, 90);
    this.add('weapon', 580, -40, 6, 60, 90);
    this.add('weapon', 160, -80, 9, 3, 75);
    this.add('weapon', 880, 90, 7, 10, 120);
    this.add('weapon', -640, 20, 8, 3, 90);
  }

  private beamMat(c: number) {
    let m = this.beamMats.get(c);
    if (!m) {
      m = new THREE.MeshBasicMaterial({ color: c, transparent: true, opacity: 0.16, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
      this.beamMats.set(c, m);
    }
    return m;
  }
  private itemMat(c: number) {
    let m = this.itemMats.get(c);
    if (!m) {
      m = new THREE.MeshStandardMaterial({ color: c, emissive: c, emissiveIntensity: 0.9, metalness: 0.4, roughness: 0.35 });
      this.itemMats.set(c, m);
    }
    return m;
  }

  add(kind: PickKind, x: number, z: number, weapon: number, amount: number, respawn: number) {
    const col = COLORS[kind];
    const root = new THREE.Group();
    const item = new THREE.Group();
    item.name = 'item';
    let mesh: THREE.Object3D;
    if (kind === 'weapon') mesh = gunMesh(weapon as WeaponKind, this.itemMat(hot(weapon) ? 0xff7a1a : col));
    else if (kind === 'health') mesh = new THREE.Mesh(this.crossGeo, this.itemMat(col));
    else if (kind === 'armor') {
      mesh = new THREE.Mesh(this.shieldGeo, this.itemMat(col));
      mesh.rotation.x = Math.PI / 2;
    } else {
      const g = new THREE.Group();
      for (let i = 0; i < 3; i++) {
        const b = new THREE.Mesh(this.cashGeo, this.itemMat(col));
        b.position.set((i - 1) * 0.05, i * 0.12, (i % 2) * 0.04);
        b.rotation.y = i * 0.4;
        g.add(b);
      }
      mesh = g;
    }
    item.add(mesh);
    item.position.y = 0.9;
    root.add(item);
    const beam = new THREE.Mesh(this.beamGeo, this.beamMat(kind === 'weapon' && hot(weapon) ? 0xff7a1a : col));
    beam.scale.set(kind === 'cash' ? 0.6 : 1, kind === 'cash' ? 0.4 : 1, kind === 'cash' ? 0.6 : 1);
    root.add(beam);
    const ring = new THREE.Mesh(this.ringGeo, this.beamMat(col));
    ring.position.y = 0.03;
    root.add(ring);
    // keep it out of walls / buildings
    const q = { x, z };
    for (let it = 0; it < 6; it++) if (!pushCircle(q, 0.7, groundY(q.x, q.z), 1.8, true).hit) break;
    x = q.x;
    z = q.z;
    const y = groundY(x, z);
    root.position.set(x, y, z);
    this.group.add(root);
    const p: Pickup = {
      kind,
      weapon: weapon as WeaponKind,
      amount,
      x,
      y,
      z,
      active: true,
      respawn,
      t: 0,
      life: respawn > 0 ? 1e9 : 40,
      mesh: root,
      color: kind === 'weapon' ? (WCOL[weapon] ?? '#ffc640') : '#' + col.toString(16).padStart(6, '0'),
    };
    this.list.push(p);
    return p;
  }

  cash(x: number, z: number, amount: number) {
    if (amount <= 0) return;
    this.add('cash', x + (Math.random() - 0.5) * 0.6, z + (Math.random() - 0.5) * 0.6, 0, amount, 0);
  }
  weaponDrop(x: number, z: number, kind: WeaponKind) {
    const def = WEAPONS[kind];
    const amt = kind === 4 || isThrowable(kind) ? 2 : kind === 5 ? 1 : Math.max(def.clip, Math.round(def.clip * 1.5));
    this.add('weapon', x + (Math.random() - 0.5), z + (Math.random() - 0.5), kind, amt, 0);
  }

  update(dt: number) {
    const g = this.g;
    const pl = g.player;
    const t = g.time;
    for (let i = this.list.length - 1; i >= 0; i--) {
      const p = this.list[i];
      if (!p.active) {
        p.t -= dt;
        if (p.t <= 0) {
          p.active = true;
          p.mesh.visible = true;
        }
        continue;
      }
      p.life -= dt;
      if (p.life <= 0) {
        this.group.remove(p.mesh);
        this.list.splice(i, 1);
        continue;
      }
      const near = Math.abs(p.x - pl.x) < 60 && Math.abs(p.z - pl.z) < 60;
      p.mesh.visible = near || p.respawn > 0;
      if (!near) continue;
      const item = p.mesh.children[0];
      item.rotation.y = t * 2.2 + i;
      item.position.y = 0.85 + Math.sin(t * 3 + i) * 0.08;
      if (p.life < 6) p.mesh.visible = Math.floor(t * 6) % 2 === 0;
      // collect (on foot, or driving over it slowly is fine too)
      if (pl.dead || pl.busted) continue;
      const r = pl.inCar ? 2.4 : 1.4;
      if ((p.x - pl.x) ** 2 + (p.z - pl.z) ** 2 > r * r || Math.abs(pl.y - p.y) > 2.5) continue;
      if (!this.collect(p)) continue;
      g.audio.pickup();
      if (p.respawn > 0) {
        p.active = false;
        p.t = p.respawn;
        p.mesh.visible = false;
      } else {
        this.group.remove(p.mesh);
        this.list.splice(i, 1);
      }
    }
  }

  private collect(p: Pickup) {
    const g = this.g;
    const pl = g.player;
    switch (p.kind) {
      case 'cash':
        pl.money += p.amount;
        return true;
      case 'health':
        if (pl.hp >= 100) return false;
        pl.hp = Math.min(100, pl.hp + p.amount);
        g.hud.note('Santé restaurée');
        return true;
      case 'armor':
        if (pl.armor >= 100) return false;
        pl.armor = Math.min(100, pl.armor + p.amount);
        g.hud.note('Gilet pare-balles');
        return true;
      case 'weapon': {
        const k = p.weapon;
        const def = WEAPONS[k];
        if (pl.owned[k] && pl.ammo[k] >= def.maxAmmo) return false;
        const first = !pl.owned[k];
        pl.give(k, p.amount);
        if (first) g.hud.note(`${def.name} récupéré`);
        return true;
      }
    }
  }
}

function mergeTwo(a: THREE.BufferGeometry, b: THREE.BufferGeometry) {
  const ai = a.index!.array,
    bi = b.index!.array;
  const ap = a.attributes.position.array as Float32Array,
    bp = b.attributes.position.array as Float32Array;
  const an = a.attributes.normal.array as Float32Array,
    bn = b.attributes.normal.array as Float32Array;
  const pos = new Float32Array(ap.length + bp.length);
  pos.set(ap);
  pos.set(bp, ap.length);
  const nor = new Float32Array(an.length + bn.length);
  nor.set(an);
  nor.set(bn, an.length);
  const off = ap.length / 3;
  const idx: number[] = [];
  for (let i = 0; i < ai.length; i++) idx.push(ai[i]);
  for (let i = 0; i < bi.length; i++) idx.push(bi[i] + off);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  g.setIndex(idx);
  return g;
}
