// Keyboard + mouse state with per-frame edge detection and pointer lock.
export class Input {
  private keys = new Set<string>();
  private hits = new Set<string>();
  mouseDX = 0;
  mouseDY = 0;
  wheel = 0;
  lmb = false;
  rmb = false;
  lmbHit = false;
  locked = false;

  constructor(private canvas: HTMLCanvasElement) {
    addEventListener('keydown', (e) => {
      // typing in a text field (pseudo, chat): not a game key
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return;
      if (e.code === 'Tab' || e.code === 'Space' || e.code.startsWith('Arrow')) e.preventDefault();
      if (!e.repeat) this.hits.add(e.code);
      this.keys.add(e.code);
    });
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    addEventListener('blur', () => {
      this.keys.clear();
      this.lmb = this.rmb = false;
    });
    canvas.addEventListener('mousedown', (e) => {
      if (!this.locked) {
        void Promise.resolve(canvas.requestPointerLock()).catch(() => {});
        return;
      }
      if (e.button === 0) {
        this.lmb = true;
        this.lmbHit = true;
      }
      if (e.button === 2) this.rmb = true;
    });
    addEventListener('mouseup', (e) => {
      if (e.button === 0) this.lmb = false;
      if (e.button === 2) this.rmb = false;
    });
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    addEventListener('mousemove', (e) => {
      if (!this.locked) return;
      this.mouseDX += e.movementX;
      this.mouseDY += e.movementY;
    });
    addEventListener(
      'wheel',
      (e) => {
        this.wheel += Math.sign(e.deltaY);
      },
      { passive: true },
    );
    document.addEventListener('pointerlockchange', () => {
      this.locked = document.pointerLockElement === canvas;
      if (!this.locked) this.lmb = this.rmb = false;
    });
  }
  /** false while the game runs paused in multiplayer or the chat is open: keys are ignored */
  enabled = true;
  down(code: string) {
    return this.enabled && this.keys.has(code);
  }
  hit(code: string) {
    return this.enabled && this.hits.has(code);
  }
  axis(neg: string, pos: string) {
    if (!this.enabled) return 0;
    return (this.keys.has(pos) ? 1 : 0) - (this.keys.has(neg) ? 1 : 0);
  }
  endFrame() {
    this.hits.clear();
    this.mouseDX = this.mouseDY = 0;
    this.wheel = 0;
    this.lmbHit = false;
  }
}
