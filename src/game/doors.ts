// Apartment street doors: a real hinged leaf (interiors.ts setDoor) that starts closed. E toggles it from either side;
// family members, cops on a 2+ star chase and friends' avatars push it open; it shuts itself once the doorway is clear.
// While closed its collider blocks the player, NPC peds, bullets and line of sight. Nothing is synced: every client
// derives the door from the avatars it sees.
import type { Game } from './game';
import { getPlaces, toWorld } from '../world/places';
import type { Vec3 } from '../audio';

const USE_R = 1.6; // E reach from the door center
const ZONE_R = 1.5; // family / cops / friends inside this radius open it; anyone inside keeps it open
const STAND_R = 0.8; // any ped this close to the leaf also keeps it open
const CLOSE_AFTER = 5; // seconds of clear doorway before it shuts itself
const SWING_T = 0.6; // seconds for a full swing
const HOLD_T = 3; // after the player shuts it, family and friends wait this long before pushing it open again

interface Door {
  /** place index */
  i: number;
  /** door center (room face of the front wall) */
  x: number;
  z: number;
  y0: number;
  /** swing progress 0 (closed) .. 1 (open), linear in time */
  k: number;
  target: 0 | 1;
  /** last value sent to setDoor */
  sent: number;
  clearT: number;
  holdT: number;
  pos: Vec3;
}

const div = (cls: string) => {
  const e = document.createElement('div');
  e.className = cls;
  return e;
};

export class Doors {
  private doors: Door[] = [];
  private promptEl = div('hz-prompt'); // style injected by heists.ts
  private shown = '';

  constructor(private g: Game) {
    for (const p of getPlaces()) {
      if (p.kind !== 'apt') continue;
      const [x, z] = toWorld(p, 0, 0.3);
      this.doors.push({ i: p.i, x, z, y0: p.y0, k: 0, target: 0, sent: 0, clearT: 0, holdT: 0, pos: { x, y: p.y0 + 1.2, z } });
      g.city.interiors.setDoor(p.i, 0);
    }
    const root = document.getElementById('ui') ?? document.body;
    root.prepend(this.promptEl);
    document.addEventListener('pointerlockchange', () => {
      if (!document.pointerLockElement) this.setPrompt('');
    });
  }

  update(dt: number) {
    const g = this.g;
    if (!g.started) return;
    const pl = g.player;
    const onFoot = !pl.dead && !pl.busted && !pl.inCar;
    const ui = !g.paused && g.input.enabled && !pl.dead;
    // dating runs first: if this E just opened one of its menus, the door stays as it is
    const eHit = ui && onFoot && !g.dating.busy && g.input.hit('KeyE');
    const chase = g.police.stars >= 2;
    let prompt = '';
    let best = USE_R * USE_R;
    let near: Door | null = null;
    for (const d of this.doors) {
      const zr2 = ZONE_R * ZONE_R;
      let occupied = false,
        push = false,
        force = false;
      // local player
      {
        const dx = pl.x - d.x,
          dz = pl.z - d.z;
        const d2 = dx * dx + dz * dz;
        if (Math.abs(pl.y - d.y0) < 2.2) {
          if (d2 < zr2) occupied = true;
          if (onFoot && d2 < best) {
            best = d2;
            near = d;
          }
        }
      }
      // peds: family (keep), chasing cops, anyone standing in the doorway
      for (const p of g.peds.list) {
        if (p.pooled || p.h.dead) continue;
        const dx = p.h.x - d.x,
          dz = p.h.z - d.z;
        const d2 = dx * dx + dz * dz;
        if (d2 >= zr2 || Math.abs(p.h.y - d.y0) > 2.2) continue;
        if (p.role === 'cop' && chase && (p.hostile || p.state === 'chase' || p.state === 'shoot' || p.state === 'fight')) {
          force = occupied = true;
        } else if (p.keep && !p.h.sit) {
          push = occupied = true;
        } else if (d2 < STAND_R * STAND_R) occupied = true;
      }
      // friends' avatars (their own client moves them, our collider cannot stop them)
      for (const r of g.net.remotes.values()) {
        if (r.inCar || r.hp <= 0) continue;
        const dx = r.h.x - d.x,
          dz = r.h.z - d.z;
        if (dx * dx + dz * dz < zr2 && Math.abs(r.h.y - d.y0) < 2.2) push = occupied = true;
      }
      d.holdT = Math.max(0, d.holdT - dt);
      if (d.target === 0 && (force || (push && d.holdT <= 0))) this.swing(d, 1);
      // shuts itself once the doorway has been clear for a while
      if (d.target === 1 && d.k >= 1 && !occupied) {
        d.clearT += dt;
        if (d.clearT >= CLOSE_AFTER) this.swing(d, 0);
      } else d.clearT = 0;
      // animate
      if (d.k !== d.target) {
        d.k = d.target ? Math.min(1, d.k + dt / SWING_T) : Math.max(0, d.k - dt / SWING_T);
        const e = d.k * d.k * (3 - 2 * d.k);
        if (e !== d.sent) {
          d.sent = e;
          g.city.interiors.setDoor(d.i, e);
        }
      }
    }
    if (near) {
      if (eHit) {
        this.swing(near, near.target ? 0 : 1);
        if (!near.target) near.holdT = HOLD_T;
      }
      if (!g.dating.busy) prompt = near.target ? '<b>E</b>fermer la porte' : '<b>E</b>ouvrir la porte';
    }
    if (!ui || pl.busted) prompt = '';
    this.setPrompt(prompt);
  }

  private swing(d: Door, to: 0 | 1) {
    if (d.target === to) return;
    d.target = to;
    d.clearT = 0;
    this.g.audio.doorOpen(d.pos);
  }

  private setPrompt(html: string) {
    if (html === this.shown) return;
    this.shown = html;
    this.promptEl.innerHTML = html;
    this.promptEl.style.display = html ? 'block' : 'none';
  }
}
