/**
 * PANAME — procedural sound system. Everything is synthesized with the Web Audio API:
 * no audio files, no dependencies.
 *
 * Graph: one-shot voices / loops -> [distance lowpass] -> PannerNode -> sfx bus ─┐
 *        reverb sends -> ConvolverNode ("urban street" slapback IR) ───────────────┤
 *        ui / ambience / radio (ducked) buses ─────────────────────────────────────┴-> master -> compressor -> limiter -> out
 */

export type Vec3 = { x: number; y: number; z: number };
export type GunKind = 'pistol' | 'smg' | 'shotgun' | 'rocket' | 'rifle' | 'sniper';
export type ImpactKind = 'flesh' | 'metal' | 'concrete' | 'glass' | 'water';

export interface EngineSound {
  setRpm(rpm01: number): void;
  setThrottle(t01: number): void;
  setPosition(p: Vec3): void;
  setVolume(v: number): void;
  dispose(): void;
}
export interface SirenSound { setPosition(p: Vec3): void; setVelocity?(v: Vec3): void; setActive(on: boolean): void; dispose(): void; }
export interface LoopSound { setPosition(p: Vec3): void; setVolume(v: number): void; dispose(): void; }

// ───────────────────────────── guards & math ─────────────────────────────
const REF = 5, ROLL = 1, MAXD = 250, MAX_VOICES = 32, EPS = 1e-4, MASTER = 0.8, C_SND = 343;
const fin = (v: number, d = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const clamp = (v: number, a: number, b: number): number => { const x = fin(v, a); return x < a ? a : x > b ? b : x; };
const rnd = (a: number, b: number): number => a + Math.random() * (b - a);
const jit = (x: number, p: number): number => x * (1 + (Math.random() * 2 - 1) * p);
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const mtof = (m: number): number => 440 * Math.pow(2, (m - 69) / 12);
const v3 = (p?: Partial<Vec3> | null): Vec3 => ({ x: fin(p?.x ?? 0), y: fin(p?.y ?? 0), z: fin(p?.z ?? 0) });
const norm = (p: Vec3, d: Vec3): Vec3 => { const l = Math.hypot(p.x, p.y, p.z); return l > 1e-6 ? { x: p.x / l, y: p.y / l, z: p.z / l } : d; };
/** Same curve as the PannerNode "inverse" model, so voice-stealing estimates match what is heard. */
const attOf = (d: number, ref = REF): number => ref / (ref + ROLL * (clamp(d, ref, MAXD) - ref));
/** Air absorption: distant sounds get duller. */
const cutOf = (d: number): number => clamp(20000 / (1 + Math.pow(Math.max(0, d) / 30, 1.5)), 700, 20000);
const link = (...n: AudioNode[]): void => { for (let i = 0; i < n.length - 1; i++) n[i].connect(n[i + 1]); };
const wall = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now()) / 1000;

// AudioParam helpers: every value is sanitized (setValueAtTime throws on non-finite values).
const at = (p: AudioParam, v: number, t: number): void => { p.setValueAtTime(fin(v), t); };
const lin = (p: AudioParam, v: number, t: number): void => { p.linearRampToValueAtTime(fin(v), t); };
const exp = (p: AudioParam, v: number, t: number): void => { p.exponentialRampToValueAtTime(Math.max(EPS, fin(v, EPS)), t); };
const tgt = (p: AudioParam, v: number, t: number, tc: number): void => { p.setTargetAtTime(fin(v), t, Math.max(0.001, fin(tc, 0.01))); };

// ───────────────────────────── buffers ─────────────────────────────
/** kind: 0 white, 1 pink, 2 brown, 3 crackle (sparse pops). Crossfaded tail so loops are seamless. */
function noiseBuffer(ctx: BaseAudioContext, secs: number, kind: 0 | 1 | 2 | 3): AudioBuffer {
  const sr = ctx.sampleRate, n = Math.floor(sr * secs), m = Math.floor(sr * 0.05), raw = new Float32Array(n + m);
  if (kind === 3) {
    for (let p = 0; p < secs * 38; p++) {
      const s = Math.floor(Math.random() * (n + m)), amp = 0.08 + Math.pow(Math.random(), 3) * 0.9;
      const len = 8 + Math.floor(Math.random() * Math.random() * 400), tau = len * 0.25;
      for (let k = 0; k < len && s + k < n + m; k++) raw[s + k] += (Math.random() * 2 - 1) * amp * Math.exp(-k / tau);
    }
    for (let p = 0; p < secs * 260; p++) raw[Math.floor(Math.random() * (n + m))] += (Math.random() * 2 - 1) * 0.12;
  } else {
    let b0 = 0, b1 = 0, b2 = 0, br = 0;
    for (let i = 0; i < n + m; i++) {
      const w = Math.random() * 2 - 1;
      if (kind === 0) raw[i] = w * 0.8;
      else if (kind === 1) { b0 = 0.99765 * b0 + w * 0.099046; b1 = 0.963 * b1 + w * 0.2965164; b2 = 0.57 * b2 + w * 1.0526913; raw[i] = (b0 + b1 + b2 + w * 0.1848) * 0.22; }
      else { br = (br + 0.02 * w) / 1.02; raw[i] = br * 3.2; }
    }
  }
  const b = ctx.createBuffer(1, n, sr), d = b.getChannelData(0);
  for (let i = 0; i < n; i++) d[i] = raw[i];
  for (let i = 0; i < m; i++) { const x = i / m; d[i] = raw[i] * x + raw[n + i] * (1 - x); }
  return b;
}

/** Stereo "urban street" impulse: building slapbacks (different per ear) + darkening diffuse tail. */
function streetImpulse(ctx: BaseAudioContext, secs: number): AudioBuffer {
  const sr = ctx.sampleRate, n = Math.floor(sr * secs), b = ctx.createBuffer(2, n, sr);
  const taps: Array<[number, number]> = [[0.021, 0.5], [0.046, 0.38], [0.078, 0.3], [0.118, 0.24], [0.165, 0.17], [0.23, 0.11], [0.31, 0.07]];
  for (let ch = 0; ch < 2; ch++) {
    const d = b.getChannelData(ch);
    let lp = 0;
    for (let i = 0; i < n; i++) {
      const t = i / sr, k = 0.75 - 0.62 * Math.min(1, t / secs);
      lp += k * (Math.random() * 2 - 1 - lp);
      d[i] = lp * Math.exp(-t / 0.27) * Math.min(1, t / 0.015) * 0.5;
    }
    for (const [tt, a] of taps) {
      const o = Math.floor(tt * (ch ? 1.09 : 0.93) * sr);
      for (let k = 0; k < 90 && o + k < n; k++) d[o + k] += (Math.random() * 2 - 1) * a * Math.exp(-k / 18);
    }
  }
  return b;
}

function makeCurve(k: number) {
  const n = 1024, c = new Float32Array(n), nrm = Math.tanh(k);
  for (let i = 0; i < n; i++) c[i] = Math.tanh(k * ((i / (n - 1)) * 2 - 1)) / nrm;
  return c;
}
const curveCache = new Map<number, ReturnType<typeof makeCurve>>();

// ───────────────────────────── core (context, buses, factories) ─────────────────────────────
class Core {
  ctx: AudioContext | null = null;
  master!: GainNode; sfx!: GainNode; ui!: GainNode; amb!: GainNode; verbIn!: GainNode;
  radio!: GainNode; radioOut!: GainNode; duck!: GainNode;
  white!: AudioBuffer; pink!: AudioBuffer; brown!: AudioBuffer; crackle!: AudioBuffer; pulse!: PeriodicWave;
  L: Vec3 = { x: 0, y: 0, z: 0 };
  handles = new Set<Handle>();

  get x(): AudioContext { return this.ctx as AudioContext; }
  get now(): number { return this.ctx ? this.ctx.currentTime : 0; }

  setup(ctx: AudioContext, vol: number): void {
    this.ctx = ctx;
    this.white = noiseBuffer(ctx, 2.5, 0); this.pink = noiseBuffer(ctx, 3, 1);
    this.brown = noiseBuffer(ctx, 3, 2); this.crackle = noiseBuffer(ctx, 6, 3);
    const re = [0, 1, 0.9, 0.8, 0.7, 0.6, 0.5, 0.4, 0.3];
    this.pulse = ctx.createPeriodicWave(re, re.map(() => 0)); // pulse train for rotor chop
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -18; comp.knee.value = 8; comp.ratio.value = 4; comp.attack.value = 0.003; comp.release.value = 0.2;
    const lim = ctx.createDynamicsCompressor();
    lim.threshold.value = -2; lim.knee.value = 0; lim.ratio.value = 20; lim.attack.value = 0.001; lim.release.value = 0.06;
    this.master = this.gain(vol);
    link(this.master, comp, this.gain(0.6), lim, ctx.destination);
    this.sfx = this.gain(1); this.ui = this.gain(0.8); this.amb = this.gain(1);
    for (const b of [this.sfx, this.ui, this.amb]) b.connect(this.master);
    const conv = ctx.createConvolver();
    conv.buffer = streetImpulse(ctx, 2.2);
    this.verbIn = this.gain(1);
    link(this.verbIn, conv, this.gain(0.55), this.master);
    this.radio = this.gain(1); this.radioOut = this.gain(0); this.duck = this.gain(1);
    link(this.radio, this.bq('highpass', 45), this.bq('lowpass', 12000), this.radioOut, this.duck, this.master);
  }
  hz(f: number): number { return clamp(f, 1, (this.ctx ? this.ctx.sampleRate : 44100) * 0.48); }
  gain(v: number): GainNode { const g = this.x.createGain(); g.gain.value = fin(v); return g; }
  bq(type: BiquadFilterType, f: number, q = 0.707, db = 0): BiquadFilterNode {
    const b = this.x.createBiquadFilter();
    b.type = type; b.frequency.value = this.hz(f); b.Q.value = clamp(q, 0.0001, 100); b.gain.value = clamp(db, -40, 40);
    return b;
  }
  osc(type: OscillatorType | PeriodicWave, f: number): OscillatorNode {
    const o = this.x.createOscillator();
    if (typeof type === 'string') o.type = type as OscillatorType; else o.setPeriodicWave(type);
    o.frequency.value = this.hz(f);
    return o;
  }
  buf(b: AudioBuffer, rate = 1): AudioBufferSourceNode {
    const s = this.x.createBufferSource();
    s.buffer = b; s.loop = true; s.playbackRate.value = clamp(rate, 0.05, 8);
    return s;
  }
  shaper(k: number): WaveShaperNode {
    const key = Math.round(clamp(k, 0.5, 20) * 10);
    let c = curveCache.get(key);
    if (!c) { c = makeCurve(key / 10); curveCache.set(key, c); }
    const w = this.x.createWaveShaper(); w.curve = c;
    return w;
  }
  /** Gain with linear attack + exponential decay. */
  env(t: number, a: number, peak: number, dec: number): GainNode {
    const g = this.gain(0), p = g.gain, ta = t + Math.max(0.0005, a);
    at(p, 0, t); lin(p, peak, ta); exp(p, EPS, ta + Math.max(0.004, dec));
    return g;
  }
  sweep(p: AudioParam, f0: number, f1: number, t0: number, t1: number): void { at(p, this.hz(f0), t0); exp(p, this.hz(f1), t1); }
  dist(p: Vec3): number { return Math.hypot(p.x - this.L.x, p.y - this.L.y, p.z - this.L.z); }
  panner(p: Vec3, hrtf: boolean, ref = REF): PannerNode {
    const pn = this.x.createPanner();
    pn.panningModel = hrtf ? 'HRTF' : 'equalpower'; pn.distanceModel = 'inverse';
    pn.refDistance = ref; pn.rolloffFactor = ROLL; pn.maxDistance = MAXD;
    this.place(pn, p, false);
    return pn;
  }
  place(pn: PannerNode, p: Vec3, smooth: boolean): void {
    if (pn.positionX) {
      if (smooth) { const t = this.now + 0.025; lin(pn.positionX, p.x, t); lin(pn.positionY, p.y, t); lin(pn.positionZ, p.z, t); }
      else { pn.positionX.value = p.x; pn.positionY.value = p.y; pn.positionZ.value = p.z; }
    } else pn.setPosition(p.x, p.y, p.z);
  }
}

// ───────────────────────────── persistent handles (loops) ─────────────────────────────
/** Handles can be created before init(): their graph is built as soon as the context exists. */
abstract class Handle {
  protected c: Core;
  protected built = false;
  protected dead = false;
  protected srcs: AudioScheduledSourceNode[] = [];
  protected out: GainNode | null = null;
  protected nodes: AudioNode[] = [];
  constructor(c: Core) { this.c = c; }
  make(): void {
    if (this.built || this.dead || !this.c.ctx) return;
    this.built = true;
    this.build();
    const t = this.c.now;
    for (const s of this.srcs) {
      if (s instanceof AudioBufferSourceNode && s.buffer) s.start(t, Math.random() * s.buffer.duration); else s.start(t);
    }
  }
  protected abstract build(): void;
  tick(): void { /* per-frame hook */ }
  dispose(): void {
    if (this.dead) return;
    this.dead = true; this.c.handles.delete(this);
    if (!this.built) return;
    const t = this.c.now, nodes = this.nodes;
    if (this.out) { this.out.gain.cancelScheduledValues(t); tgt(this.out.gain, 0, t, 0.04); }
    for (const s of this.srcs) { try { s.stop(t + 0.3); } catch { /* already stopped */ } }
    const drop = (): void => { for (const n of nodes) n.disconnect(); };
    const first = this.srcs[0];
    if (first) first.onended = drop; else drop();
  }
}

abstract class Spatial extends Handle {
  protected pos: Vec3 = { x: 0, y: 0, z: 0 };
  protected vol = 1;
  protected ref = REF;
  protected hrtf = true;
  protected pan: PannerNode | null = null;
  protected lp: BiquadFilterNode | null = null;
  /** Doppler factor estimated from the source/listener distance rate. */
  protected dop = 1;
  private placed = false; private lastCut = 0; private lastVol = -1; private lastD = -1; private lastT = 0; private vr = 0;

  setPosition(p: Vec3): void {
    this.pos = v3(p);
    if (this.pan && !this.dead) { this.c.place(this.pan, this.pos, this.placed); this.placed = true; }
  }
  setVolume(v: number): void { this.vol = clamp(v, 0, 1); this.applyVol(); }
  protected level(): number { return 1; }
  protected applyVol(): void {
    if (!this.out || this.dead) return;
    const g = this.vol * this.level();
    if (Math.abs(g - this.lastVol) < 0.004) return;
    this.lastVol = g; tgt(this.out.gain, g, this.c.now, 0.05);
  }
  /** out -> distance lowpass -> panner -> sfx bus. */
  protected spatial(): GainNode {
    const c = this.c;
    this.out = c.gain(0); this.lp = c.bq('lowpass', 20000, 0.5); this.pan = c.panner(this.pos, this.hrtf, this.ref);
    link(this.out, this.lp, this.pan, c.sfx); this.nodes.push(this.out, this.lp, this.pan);
    return this.out;
  }
  tick(): void {
    if (!this.lp || this.dead) return;
    const c = this.c, d = c.dist(this.pos), w = wall(), f = cutOf(d);
    if (Math.abs(f - this.lastCut) > this.lastCut * 0.03) { this.lastCut = f; tgt(this.lp.frequency, c.hz(f), c.now, 0.08); }
    if (this.lastD < 0 || w - this.lastT > 0.5) { this.lastD = d; this.lastT = w; return; }
    if (w - this.lastT < 0.008) return;
    const r = clamp((d - this.lastD) / (w - this.lastT), -150, 150);
    this.vr += (r - this.vr) * 0.2; this.lastD = d; this.lastT = w;
    this.dop = clamp(C_SND / (C_SND + (Math.abs(this.vr) < 1.5 ? 0 : this.vr)), 0.7, 1.4);
  }
}

type EngKind = 'car' | 'van' | 'sport' | 'heli';
const ENG = {
  car: { idle: 28, max: 170, drive: 3, bright: 1, gain: 0.5, noise: 0.16, sub: 0.35 },
  van: { idle: 24, max: 125, drive: 2.2, bright: 0.7, gain: 0.55, noise: 0.1, sub: 0.5 },
  sport: { idle: 33, max: 200, drive: 5, bright: 1.45, gain: 0.55, noise: 0.24, sub: 0.3 },
};

class Engine extends Spatial implements EngineSound {
  private kind: EngKind; private rpm = 0; private thr = 0; private cents = 0;
  private osc: OscillatorNode[] = []; private det: number[] = [];
  private tone: BiquadFilterNode | null = null; private nbp: BiquadFilterNode | null = null; private ng: GainNode | null = null;
  private lfo: OscillatorNode | null = null; private whine: OscillatorNode | null = null; private wg: GainNode | null = null;
  constructor(c: Core, kind: EngKind) { super(c); this.kind = kind; this.hrtf = false; this.ref = kind === 'heli' ? 18 : 6; }
  setRpm(r: number): void { this.rpm = clamp(r, 0, 1); this.apply(); }
  setThrottle(t: number): void { this.thr = clamp(t, 0, 1); this.apply(); }
  protected level(): number {
    if (this.kind === 'heli') return 0.7 * (0.55 + 0.25 * this.thr + 0.2 * this.rpm);
    return ENG[this.kind].gain * (0.45 + 0.3 * this.thr + 0.25 * this.rpm);
  }
  protected build(): void {
    const c = this.c, out = this.spatial();
    if (this.kind === 'heli') {
      // rotor chop: noise + low body amplitude-modulated by a pulse-train LFO (~13–20 Hz), plus turbine whine
      const chop = c.gain(0.3), n = c.buf(c.brown), w = c.buf(c.white), body = c.osc('sine', 56);
      this.tone = c.bq('lowpass', 700, 0.7);
      link(n, this.tone, chop); link(body, c.gain(0.5), chop); link(w, c.bq('bandpass', 1300, 0.8), c.gain(0.15), chop); chop.connect(out);
      this.lfo = c.osc(c.pulse, 16); const depth = c.gain(0.7); this.lfo.connect(depth); depth.connect(chop.gain);
      this.whine = c.osc('sine', 2400); this.wg = c.gain(0.02); link(this.whine, this.wg, out);
      this.srcs.push(n, w, body, this.lfo, this.whine);
    } else {
      // firing-frequency oscillators (2 detuned saws + sub pulse) -> waveshaper grit -> throttle lowpass
      const s = ENG[this.kind], mix = c.gain(1);
      this.tone = c.bq('lowpass', 600, 1.2);
      const defs: Array<[OscillatorType, number, number]> = [['sawtooth', -6, 0.35], ['sawtooth', 9, 0.3], ['square', 0, s.sub]];
      for (const [type, det, amp] of defs) {
        const o = c.osc(type, s.idle); o.detune.value = det;
        link(o, c.gain(amp), mix); this.osc.push(o); this.det.push(det); this.srcs.push(o);
      }
      link(mix, c.shaper(s.drive), this.tone, out);
      const n = c.buf(c.pink); this.nbp = c.bq('bandpass', 900, 0.9); this.ng = c.gain(0);
      link(n, this.nbp, this.ng, out); this.srcs.push(n);
    }
    this.apply();
  }
  tick(): void {
    super.tick();
    if (this.kind === 'heli' || !this.osc.length || this.dead) return;
    const cents = 1200 * Math.log2(this.dop);
    if (Math.abs(cents - this.cents) > 2) { this.cents = cents; this.osc.forEach((o, i) => tgt(o.detune, this.det[i] + cents, this.c.now, 0.06)); }
  }
  private apply(): void {
    if (!this.built || this.dead || !this.tone) return;
    const c = this.c, t = c.now, r = this.rpm, th = this.thr;
    if (this.kind === 'heli') {
      if (this.lfo) tgt(this.lfo.frequency, 12 + 8 * r, t, 0.3);
      if (this.whine) tgt(this.whine.frequency, c.hz(1800 + 1700 * r), t, 0.3);
      if (this.wg) tgt(this.wg.gain, 0.012 + 0.025 * r, t, 0.2);
      tgt(this.tone.frequency, c.hz(420 + 1000 * th), t, 0.1);
    } else {
      const s = ENG[this.kind], f = lerp(s.idle, s.max, r);
      this.osc.forEach((o, i) => tgt(o.frequency, c.hz(i === 2 ? f / 2 : f), t, 0.05));
      tgt(this.tone.frequency, c.hz((220 + 1100 * r + 2600 * th * (0.4 + 0.6 * r)) * s.bright), t, 0.06);
      if (this.nbp) tgt(this.nbp.frequency, c.hz(500 + 2300 * r), t, 0.06);
      if (this.ng) tgt(this.ng.gain, s.noise * (0.15 + 0.85 * th) * (0.4 + 0.6 * r), t, 0.06);
    }
    this.applyVol();
  }
}

/** French "deux-tons": square LFO (smoothed for a short glide) toggles 435 / 580 Hz every ~0.57 s. */
class Siren extends Spatial implements SirenSound {
  private on = false; private vel: Vec3 | null = null; private oscs: OscillatorNode[] = []; private cents = 0;
  constructor(c: Core) { super(c); this.ref = 10; }
  protected level(): number { return this.on ? 0.42 : 0; }
  setActive(on: boolean): void { this.on = !!on; this.applyVol(); }
  setVelocity(v: Vec3): void { this.vel = v3(v); }
  protected build(): void {
    const c = this.c, out = this.spatial(), mix = c.gain(1);
    const lfo = c.osc('square', 0.877), dep = c.gain(72.5);
    link(lfo, c.bq('lowpass', 28), dep); this.srcs.push(lfo);
    const defs: Array<[OscillatorType, number, number]> = [['square', 0, 0.22], ['sawtooth', 7, 0.28]];
    for (const [type, det, amp] of defs) {
      const o = c.osc(type, 507.5); o.detune.value = det; dep.connect(o.frequency);
      link(o, c.gain(amp), mix); this.oscs.push(o); this.srcs.push(o);
    }
    link(mix, c.shaper(2.5), c.bq('highpass', 320), c.bq('peaking', 1150, 1.3, 7), c.bq('lowpass', 4200), out);
    this.applyVol();
  }
  tick(): void {
    super.tick();
    if (!this.built || this.dead) return;
    let dop = this.dop;
    if (this.vel) {
      const L = this.c.L, dir = norm({ x: this.pos.x - L.x, y: this.pos.y - L.y, z: this.pos.z - L.z }, { x: 0, y: 0, z: 0 });
      dop = clamp(C_SND / (C_SND + this.vel.x * dir.x + this.vel.y * dir.y + this.vel.z * dir.z), 0.7, 1.4);
    }
    const cents = 1200 * Math.log2(dop);
    if (Math.abs(cents - this.cents) > 2) { this.cents = cents; this.oscs.forEach((o, i) => tgt(o.detune, (i ? 7 : 0) + cents, this.c.now, 0.05)); }
  }
}

class Fire extends Spatial implements LoopSound {
  constructor(c: Core, p: Vec3) { super(c); this.pos = v3(p); this.ref = 4; }
  protected level(): number { return 0.75; }
  protected build(): void {
    const c = this.c, out = this.spatial();
    const r = c.buf(c.brown, rnd(0.8, 1.2)), rg = c.gain(0.6);
    link(r, c.bq('lowpass', 380), rg, out);
    const fl = c.osc('sine', rnd(0.5, 0.9)), flg = c.gain(0.25); fl.connect(flg); flg.connect(rg.gain); // flicker
    const k = c.buf(c.crackle, rnd(0.85, 1.15)); link(k, c.bq('highpass', 900), c.gain(0.9), out);
    const k2 = c.buf(c.crackle, rnd(0.4, 0.6)); link(k2, c.bq('bandpass', 600, 1), c.gain(0.6), out);
    const h = c.buf(c.white); link(h, c.bq('bandpass', 3200, 0.6), c.gain(0.04), out);
    this.srcs.push(r, fl, k, k2, h);
    this.applyVol();
  }
}

class Rocket extends Spatial implements LoopSound {
  private noise: AudioBufferSourceNode[] = []; private lastDop = 1;
  constructor(c: Core) { super(c); this.ref = 6; }
  protected level(): number { return 0.8; }
  protected build(): void {
    const c = this.c, out = this.spatial();
    const w = c.buf(c.white), bp = c.bq('bandpass', 1000, 0.9);
    link(w, bp, c.gain(0.6), out);
    const fl = c.osc('sine', 7), flg = c.gain(220); fl.connect(flg); flg.connect(bp.frequency); // flutter
    const b = c.buf(c.brown); link(b, c.bq('lowpass', 260), c.gain(0.8), out);
    const k = c.buf(c.crackle, 2.2); link(k, c.bq('highpass', 2500), c.gain(0.35), out);
    this.noise.push(w, b, k); this.srcs.push(w, b, k, fl);
    this.applyVol();
  }
  tick(): void {
    super.tick();
    if (!this.built || this.dead || Math.abs(this.dop - this.lastDop) < 0.01) return;
    this.lastDop = this.dop;
    this.noise.forEach((s, i) => tgt(s.playbackRate, (i === 2 ? 2.2 : 1) * this.dop, this.c.now, 0.05));
  }
}

// ───────────────────────────── one-shot voices ─────────────────────────────
interface Voice { inp: GainNode; tail: AudioNode[]; srcs: AudioScheduledSourceNode[]; sp: StereoPannerNode | null; t: number; t0: number; end: number; est: number; d: number; }
interface VoiceOpts { bus?: AudioNode; pan?: number; ref?: number; cut?: number }

const GUNS = {
  pistol: { lvl: 1, wet: 0.35, hp: 2600, ck: 0.9, ckd: 0.016, bf: 1100, q: 0.9, bd: 1, bdd: 0.1, bm: 0.55, t0: 170, t1: 48, td: 0.11, th: 0.9 },
  smg: { lvl: 1, wet: 0.25, hp: 3300, ck: 0.8, ckd: 0.011, bf: 1700, q: 1.1, bd: 0.85, bdd: 0.065, bm: 0.35, t0: 210, t1: 70, td: 0.07, th: 0.6 },
  shotgun: { lvl: 1.25, wet: 0.5, hp: 1800, ck: 1, ckd: 0.024, bf: 750, q: 0.6, bd: 1.2, bdd: 0.22, bm: 1, t0: 130, t1: 36, td: 0.22, th: 1.3 },
  rifle: { lvl: 1.1, wet: 0.35, hp: 2900, ck: 1, ckd: 0.014, bf: 1300, q: 1, bd: 1, bdd: 0.09, bm: 0.6, t0: 190, t1: 55, td: 0.1, th: 0.85 },
  sniper: { lvl: 1.4, wet: 0.75, hp: 2200, ck: 1.2, ckd: 0.03, bf: 900, q: 0.7, bd: 1.3, bdd: 0.26, bm: 1.1, t0: 120, t1: 32, td: 0.3, th: 1.4 },
};

// Radio Paname: 98 BPM boom-bap in D minor (Dm9 – Bbmaj9 – Gm9 – A7b9), FM e-piano stabs, musette-accordion lead.
const STEP = 60 / 98 / 4;
const CHORDS: Array<{ r: number; n: number[] }> = [
  { r: 38, n: [65, 69, 72, 76] }, { r: 46, n: [62, 65, 69, 72] }, { r: 43, n: [58, 62, 65, 69] }, { r: 45, n: [61, 64, 67, 70] },
];
const BASS: Array<Array<[number, number, number]>> = [
  [[0, 0, 6], [7, 0, 3], [10, 0, 3], [14, 7, 2]],
  [[0, 0, 3], [3, 0, 4], [8, 12, 2], [10, 0, 3], [14, 7, 2]],
];
const LEAD: Array<Array<[number, number, number]>> = [
  [[0, 69, 3], [3, 74, 3], [6, 72, 2], [8, 69, 4], [12, 65, 2], [14, 67, 2]],
  [[0, 69, 3], [3, 65, 3], [6, 62, 2], [8, 65, 6], [14, 67, 2]],
  [[0, 70, 3], [3, 74, 3], [6, 77, 2], [8, 76, 4], [12, 74, 2], [14, 72, 2]],
  [[0, 73, 3], [3, 76, 3], [6, 79, 2], [8, 77, 2], [10, 76, 2], [12, 73, 4]],
];
const REEDS: Array<[OscillatorType, number, number, number]> = [['sawtooth', 0, 1, 0.05], ['sawtooth', 14, 1, 0.045], ['sawtooth', -12, 1, 0.04], ['square', 0, 0.5, 0.03]];

export class AudioSystem {
  private c = new Core();
  private voices: Voice[] = [];
  private dying: Voice[] = [];
  private vol = 1;
  private ambDay = 1; private ambInt = 0; private ambWanted = false; private ambNext = 0;
  private bed: { rumble: GainNode; traffic: GainNode; wind: GainNode } | null = null;
  private radioWanted = false; private radioOn = false; private rStep = 0; private rNext = 0;
  private vinyl: AudioBufferSourceNode | null = null;

  // ───────── lifecycle ─────────
  init(): void {
    const c = this.c;
    if (c.ctx) { this.resume(); return; }
    const g = globalThis as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext };
    const AC = g.AudioContext ?? g.webkitAudioContext;
    if (!AC) return;
    let ctx: AudioContext;
    try { ctx = new AC({ latencyHint: 'interactive' }); } catch { return; }
    c.setup(ctx, this.vol * MASTER);
    for (const h of c.handles) h.make();
    if (this.ambWanted) this.setAmbience(this.ambDay, this.ambInt);
    if (this.radioWanted) this.setRadio(true);
    this.resume();
  }
  get ready(): boolean { return this.c.ctx !== null && this.c.ctx.state === 'running'; }
  private resume(): void { const ctx = this.c.ctx; if (ctx && ctx.state !== 'running') ctx.resume().catch(() => undefined); }

  setMasterVolume(v: number): void {
    this.vol = clamp(v, 0, 1);
    if (this.c.ctx) tgt(this.c.master.gain, this.vol * MASTER, this.c.now, 0.03);
  }

  setListener(pos: Vec3, forward: Vec3, up?: Vec3): void {
    const c = this.c, p = v3(pos);
    c.L = p;
    const ctx = c.ctx;
    if (!ctx) return;
    const f = norm(v3(forward), { x: 0, y: 0, z: -1 });
    let u = norm(v3(up ?? { x: 0, y: 1, z: 0 }), { x: 0, y: 1, z: 0 });
    if (Math.abs(f.x * u.x + f.y * u.y + f.z * u.z) > 0.999) u = Math.abs(f.y) < 0.9 ? { x: 0, y: 1, z: 0 } : { x: 0, y: 0, z: 1 };
    const l = ctx.listener;
    if (l.positionX) {
      l.positionX.value = p.x; l.positionY.value = p.y; l.positionZ.value = p.z;
      l.forwardX.value = f.x; l.forwardY.value = f.y; l.forwardZ.value = f.z;
      l.upX.value = u.x; l.upY.value = u.y; l.upZ.value = u.z;
    } else { l.setPosition(p.x, p.y, p.z); l.setOrientation(f.x, f.y, f.z, u.x, u.y, u.z); }
  }

  update(dt: number): void {
    void dt;
    const ctx = this.c.ctx;
    if (!ctx) return;
    const now = ctx.currentTime;
    this.prune(now);
    for (const h of this.c.handles) h.tick();
    if (ctx.state !== 'running') return;
    this.radioTick(now);
    if (this.bed && now >= this.ambNext) {
      if (this.ambNext > 0) this.ambEvent();
      this.ambNext = now + rnd(2.5, 7) / ((0.35 + 0.65 * this.ambDay) * (1 + 1.5 * this.ambInt));
    }
  }

  // ───────── voice management ─────────
  private begin(pos: Vec3 | null, level: number, wet: number, o: VoiceOpts = {}): Voice | null {
    const c = this.c, ctx = c.ctx;
    if (!ctx || ctx.state !== 'running') return null;
    const now = ctx.currentTime;
    this.prune(now);
    const ref = o.ref ?? REF, d = pos ? c.dist(pos) : 0;
    if (d > MAXD * 1.2) return null;
    const lvl = clamp(level, 0, 4), att = pos ? attOf(d, ref) : 1, est = lvl * att;
    if (this.voices.length >= MAX_VOICES) {
      // steal the quietest (perceived level, weighted by remaining life => old voices go first)
      let wi = -1, ws = Infinity;
      for (let i = 0; i < this.voices.length; i++) {
        const v = this.voices[i], life = clamp((v.end - now) / Math.max(0.01, v.end - v.t0), 0, 1), s = v.est * (0.25 + 0.75 * life);
        if (s < ws) { ws = s; wi = i; }
      }
      if (wi < 0 || est < ws * 0.5) return null;
      this.kill(this.voices.splice(wi, 1)[0], now);
    }
    const inp = c.gain(lvl), tail: AudioNode[] = [inp];
    let head: AudioNode = inp, sp: StereoPannerNode | null = null;
    const cut = pos && d > 12 ? cutOf(d) : o.cut;
    if (cut !== undefined) { const f = c.bq('lowpass', cut, 0.6); head.connect(f); head = f; tail.push(f); }
    if (wet > 0) { const s = c.gain(clamp(wet, 0, 2) * Math.sqrt(att)); head.connect(s); s.connect(c.verbIn); tail.push(s); }
    if (pos) { const pn = c.panner(pos, this.voices.length < 16, ref); head.connect(pn); head = pn; tail.push(pn); }
    else if (o.pan !== undefined) { sp = ctx.createStereoPanner(); sp.pan.value = clamp(o.pan, -1, 1); head.connect(sp); head = sp; tail.push(sp); }
    head.connect(o.bus ?? c.sfx);
    const v: Voice = { inp, tail, srcs: [], sp, t: now + 0.005, t0: now, end: now + 0.1, est, d };
    this.voices.push(v);
    return v;
  }
  private kill(v: Voice, now: number): void {
    const g = v.inp.gain;
    g.cancelScheduledValues(now); at(g, g.value, now); tgt(g, 0, now, 0.015);
    for (const s of v.srcs) { try { s.stop(now + 0.08); } catch { /* not started */ } }
    v.end = now + 0.1; this.dying.push(v);
  }
  private prune(now: number): void {
    let j = 0;
    for (let i = 0; i < this.voices.length; i++) { const v = this.voices[i]; if (v.end + 0.05 < now) this.free(v); else this.voices[j++] = v; }
    this.voices.length = j;
    j = 0;
    for (let i = 0; i < this.dying.length; i++) { const v = this.dying[i]; if (v.end < now) this.free(v); else this.dying[j++] = v; }
    this.dying.length = j;
  }
  private free(v: Voice): void { for (const n of v.tail) { try { n.disconnect(); } catch { /* ignore */ } } }
  private reg(v: Voice, s: AudioScheduledSourceNode, t: number, dur: number): void {
    const d = Math.max(0.01, fin(dur, 0.1));
    if (s instanceof AudioBufferSourceNode && s.buffer) s.start(t, Math.random() * s.buffer.duration); else s.start(t);
    s.stop(t + d); v.srcs.push(s);
    if (t + d > v.end) v.end = t + d;
  }
  /** Noise layer: buffer -> fx -> AD envelope -> voice. */
  private nz(v: Voice, b: AudioBuffer, t: number, a: number, pk: number, dec: number, fx: AudioNode[], rate = 1): void {
    const c = this.c, s = c.buf(b, rate * jit(1, 0.04)), g = c.env(t, a, pk, dec);
    link(s, ...fx, g, v.inp); this.reg(v, s, t, a + dec + 0.02);
  }
  /** Tone layer with optional exponential pitch glide. */
  private tn(v: Voice, type: OscillatorType, f0: number, f1: number, gl: number, t: number, a: number, pk: number, dec: number, fx: AudioNode[] = []): void {
    const c = this.c, o = c.osc(type, f0), g = c.env(t, a, pk, dec);
    if (gl > 0 && f1 !== f0) c.sweep(o.frequency, f0, f1, t, t + gl);
    link(o, ...fx, g, v.inp); this.reg(v, o, t, a + dec + 0.02);
  }
  private uiV(level: number): Voice | null { return this.begin(null, level, 0.04, { bus: this.c.ui }); }
  private duck(depth: number, rel: number): void {
    if (!this.radioOn || !this.c.ctx) return;
    const p = this.c.duck.gain, t = this.c.now;
    p.cancelScheduledValues(t); at(p, p.value, t); lin(p, 1 - clamp(depth, 0, 0.9), t + 0.03); tgt(p, 1, t + 0.08, rel / 3);
  }

  // ───────── weapons & violence ─────────
  gunshot(kind: GunKind, pos: Vec3, isPlayer = false): void {
    const c = this.c, p = isPlayer ? null : v3(pos);
    if (kind === 'rocket') {
      const v = this.begin(p, 1.1, 0.45);
      if (!v) return;
      const t = v.t, bp = c.bq('bandpass', 350, 1.3);
      this.tn(v, 'sine', 100, 30, 0.3, t, 0.002, 1.1, 0.45, [c.shaper(2)]);
      c.sweep(bp.frequency, 350, 2800, t, t + 0.45);
      this.nz(v, c.white, t, 0.03, 0.9, 0.75, [bp]);
      this.nz(v, c.crackle, t, 0.01, 0.8, 0.5, [c.bq('highpass', 1200)], 1.4);
      this.nz(v, c.white, t, 0.0005, 0.6, 0.03, [c.bq('highpass', 2200)]);
      if (isPlayer || v.d < 20) this.duck(0.5, 0.6);
      return;
    }
    const g = GUNS[kind] ?? GUNS.pistol;
    const v = this.begin(p, g.lvl * (isPlayer ? 0.8 : 1), g.wet * (isPlayer ? 0.8 : 1));
    if (!v) return;
    const t = v.t, k = rnd(0.93, 1.07);
    this.nz(v, c.white, t, 0.0004, g.ck, g.ckd, [c.bq('highpass', g.hp * k, 0.8)]);                 // crack
    this.nz(v, c.white, t, 0.001, g.bd, g.bdd, [c.bq('bandpass', g.bf * k, g.q), c.shaper(2.5)]);   // body
    this.nz(v, c.brown, t, 0.002, g.bm, g.bdd * 2, [c.shaper(3), c.bq('lowpass', 1000 * k, 0.8)]); // boom
    this.tn(v, 'sine', g.t0 * k, g.t1, g.td * 0.6, t, 0.001, g.th, g.td);                           // thump
    if (kind === 'shotgun') this.nz(v, c.white, t + 0.006, 0.001, 0.5, 0.05, [c.bq('bandpass', 2500, 0.7)]);
    if (kind === 'sniper') {
      this.nz(v, c.white, t, 0.0003, 0.9, 0.008, [c.bq('highpass', 5000)]);                     // supersonic snap
      this.nz(v, c.pink, t + 0.08, 0.06, 0.35, 1.2, [c.bq('lowpass', 700, 0.7)]);               // rolling echo
    }
    if (isPlayer) { this.nz(v, c.white, t + 0.025, 0.0005, 0.12, 0.01, [c.bq('bandpass', 4200, 4)]); this.duck(0.35, 0.4); }
    else if (v.d < 15) this.duck(0.2, 0.3);
  }

  explosion(pos: Vec3, size = 1): void {
    const s = clamp(size, 0.2, 3), q = Math.sqrt(s);
    const v = this.begin(v3(pos), 1.3 * q, 0.9, { ref: REF * (0.7 + 0.6 * s) });
    if (!v) return;
    const c = this.c, t = v.t, L = 2.2 * q, lp = c.bq('lowpass', 5000, 0.8);
    this.tn(v, 'sine', 72 / q, 24, 0.7, t, 0.004, 1.3, 1.1 * q, [c.shaper(2)]);         // sub thump
    c.sweep(lp.frequency, 5500, 140, t, t + 1.8 * q);
    this.nz(v, c.brown, t, 0.005, 1.4, L, [c.shaper(3), lp]);                              // blast, sweeping dark
    this.nz(v, c.white, t, 0.0005, 0.9, 0.07, [c.bq('highpass', 1000)]);                    // crack
    this.nz(v, c.pink, t, 0.01, 0.5, 1.1 * q, [c.bq('bandpass', 500, 0.6)]);                // roar
    this.nz(v, c.crackle, t + 0.06, 0.3, 0.8, L * 1.2, [c.bq('highpass', 1400)]);           // crackle tail
    this.nz(v, c.crackle, t + 0.03, 0.05, 0.9, L * 0.6, [c.bq('bandpass', 400, 0.8)], 0.5); // big pops
    const n = Math.round(5 + 9 * s);
    for (let i = 0; i < n; i++) {                                                            // debris rattle
      const dt = 0.25 + Math.pow(Math.random(), 1.7) * 2 * q, a = Math.max(0.02, 0.22 * (1 - dt / (2.6 * q)));
      if (Math.random() < 0.6) this.nz(v, c.white, t + dt, 0.001, a, rnd(0.02, 0.07), [c.bq('bandpass', rnd(1500, 6000), rnd(4, 12))]);
      else { const f = rnd(900, 3200); this.tn(v, 'triangle', f, f * 0.97, 0.1, t + dt, 0.001, a * 0.5, rnd(0.06, 0.2)); }
    }
    if (v.d < 40) this.duck(0.75, 1.6);
    if (v.d < 9 * s) { const r = this.uiV(0.05); if (r) this.tn(r, 'sine', 3700, 3700, 0, r.t + 0.05, 0.08, 1, 2.6); } // ear ring
  }

  impact(kind: ImpactKind, pos: Vec3): void {
    const v = this.begin(v3(pos), kind === 'flesh' || kind === 'water' ? 0.55 : 0.85, 0.2);
    if (!v) return;
    const c = this.c, t = v.t;
    switch (kind) {
      case 'flesh':
        this.nz(v, c.brown, t, 0.001, 1.2, 0.07, [c.bq('lowpass', jit(700, 0.2), 1)]);
        this.tn(v, 'sine', jit(140, 0.15), 60, 0.06, t, 0.001, 0.6, 0.08);
        this.nz(v, c.white, t + 0.004, 0.002, 0.25, 0.05, [c.bq('bandpass', jit(1800, 0.2), 2)]);
        break;
      case 'metal': {
        this.nz(v, c.white, t, 0.0005, 0.7, 0.012, [c.bq('highpass', 3000)]);
        const f = rnd(1400, 2600);
        for (const r of [1, 2.76, 5.4]) this.tn(v, 'sine', f * r * jit(1, 0.02), 0, 0, t, 0.0005, 0.22 / r, rnd(0.12, 0.3));
        if (Math.random() < 0.35) this.ricochet(v, t + 0.01);
        break;
      }
      case 'glass': this.glass(v, t, 0.6, 8); break;
      case 'water': {
        const bp = c.bq('bandpass', 2000, 1);
        c.sweep(bp.frequency, 2400, 500, t, t + 0.18);
        this.nz(v, c.white, t, 0.002, 0.6, 0.18, [bp]);
        this.tn(v, 'sine', rnd(500, 700), rnd(1100, 1500), 0.06, t + 0.02, 0.003, 0.25, 0.07);
        break;
      }
      default: // concrete
        this.nz(v, c.white, t, 0.0005, 0.9, 0.035, [c.bq('bandpass', jit(1600, 0.25), 0.9)]);
        this.nz(v, c.pink, t + 0.01, 0.005, 0.3, 0.12, [c.bq('highpass', 2500)]);
        this.nz(v, c.crackle, t + 0.01, 0.003, 0.5, 0.15, [c.bq('highpass', 1800)], 1.5);
        if (Math.random() < 0.25) this.ricochet(v, t + 0.01);
    }
  }
  private ricochet(v: Voice, t: number): void { const f = rnd(2200, 3600); this.tn(v, 'sine', f, f * rnd(0.35, 0.5), rnd(0.25, 0.4), t, 0.005, 0.18, rnd(0.3, 0.45)); }
  private glass(v: Voice, t: number, amp: number, n: number): void {
    this.nz(v, this.c.white, t, 0.0005, amp, 0.08, [this.c.bq('highpass', 3500)]);
    for (let i = 0; i < n; i++) this.tn(v, 'sine', rnd(2800, 7500), 0, 0, t + Math.pow(Math.random(), 1.5) * 0.45, 0.0005, amp * rnd(0.08, 0.25), rnd(0.04, 0.18));
  }

  carCrash(pos: Vec3, intensity01: number): void {
    const k = clamp(intensity01, 0, 1), v = this.begin(v3(pos), 0.6 + 0.9 * k, 0.5);
    if (!v) return;
    const c = this.c, t = v.t, dur = 0.25 + 0.7 * k;
    this.tn(v, 'sine', 95, 32, 0.25, t, 0.002, 0.3 + 1.1 * k, 0.35 + 0.3 * k, [c.shaper(2)]);
    this.nz(v, c.brown, t, 0.003, 1, dur, [c.bq('lowpass', 1400, 1), c.shaper(4)]);
    this.nz(v, c.crackle, t, 0.002, 1.2, dur * 1.2, [c.bq('bandpass', rnd(700, 1300), 0.8), c.shaper(3)], rnd(0.5, 0.8)); // crunch
    this.nz(v, c.white, t, 0.0005, 0.7, 0.05, [c.bq('highpass', 1500)]);
    for (let i = 0; i < 3; i++) { // bending sheet-metal resonances
      const f = rnd(180, 900);
      this.tn(v, 'sawtooth', f, f * rnd(0.85, 0.95), dur, t + rnd(0, 0.06), 0.003, 0.12 * (0.4 + k), dur * rnd(0.8, 1.6), [c.bq('bandpass', f * 2, 3)]);
    }
    if (k > 0.35) this.glass(v, t + 0.03, 0.35 + 0.35 * k, Math.round(4 + 10 * k));
    for (let i = 0; i < 3 + 6 * k; i++) this.nz(v, c.white, t + rnd(0.1, dur + 0.4), 0.001, rnd(0.05, 0.15), rnd(0.02, 0.06), [c.bq('bandpass', rnd(1500, 5000), 8)]);
    if (v.d < 25) this.duck(0.5 * k, 0.8);
  }

  /** Formant voice: glottal saw (+vibrato/jitter) -> 3 parallel bandpass formants ("aah" / "uh") + breath. */
  scream(pos: Vec3, kind: 'panic' | 'death' | 'pain', voice?: number): void {
    const fem = voice === undefined ? Math.random() : clamp(voice, 0, 1), pain = kind === 'pain';
    const v = this.begin(v3(pos), pain ? 0.55 : kind === 'death' ? 0.75 : 0.7, 0.3);
    if (!v) return;
    const c = this.c, t = v.t, fs = lerp(1, 1.17, fem) * jit(1, 0.05);
    const vowel = pain ? [640, 1190, 2390] : [760, 1150, 2500];
    const src = c.osc('sawtooth', 200), pre = c.bq('lowpass', 4200, 0.5), sum = c.gain(pain ? 2.4 : 2), am = c.gain(1), amp = c.gain(0);
    const vib = c.osc('sine', rnd(5.2, 7)), vibG = c.gain(pain ? 15 : rnd(30, 55)), jo = c.osc('triangle', rnd(11, 17)), jg = c.gain(12);
    link(vib, vibG); vibG.connect(src.detune); link(jo, jg); jg.connect(src.detune);
    link(src, pre);
    const forms = vowel.map((f, i) => { const bp = c.bq('bandpass', f * fs, i ? 8 : 5); link(pre, bp, c.gain([1, 0.55, 0.22][i]), sum); return bp; });
    link(pre, c.gain(0.12), sum);
    const br = c.buf(c.white); link(br, c.bq('bandpass', 1500 * fs, 0.8), c.gain(pain ? 0.35 : 0.12), sum);
    link(sum, am, amp, v.inp);
    const base = pain ? lerp(125, 235, fem) : kind === 'death' ? lerp(360, 720, fem) : lerp(330, 760, fem);
    const f0 = jit(base, 0.08), F = src.frequency, A = amp.gain;
    at(A, 0, t);
    let end: number;
    if (kind === 'panic') {
      let tt = t;
      for (let i = 0, n = 2 + Math.floor(Math.random() * 3); i < n; i++) {
        const d = rnd(0.28, 0.55), pk = f0 * rnd(0.95, 1.15);
        at(F, c.hz(pk * 0.72), tt); exp(F, c.hz(pk), tt + 0.07); exp(F, c.hz(pk * rnd(0.82, 0.92)), tt + d);
        at(A, 0, tt); lin(A, 1, tt + 0.035); lin(A, 0.8, tt + d * 0.7); lin(A, 0, tt + d);
        tt += d + rnd(0.08, 0.22);
      }
      end = tt;
    } else if (kind === 'death') {
      const d = rnd(1, 1.5);
      at(F, c.hz(f0 * 0.85), t); exp(F, c.hz(f0 * 1.08), t + 0.12); exp(F, c.hz(f0 * 0.42), t + d);
      lin(A, 1, t + 0.05); lin(A, 0.75, t + d * 0.5); exp(A, 0.001, t + d);
      forms.forEach((bp, i) => c.sweep(bp.frequency, vowel[i] * fs, vowel[i] * fs * 0.78, t + 0.2, t + d)); // aah -> uh
      tgt(vibG.gain, 80, t + d * 0.5, 0.3); // shaky
      end = t + d;
    } else {
      const d = rnd(0.16, 0.3);
      at(F, c.hz(f0 * 1.15), t); exp(F, c.hz(f0 * 0.75), t + d);
      lin(A, 1, t + 0.015); exp(A, 0.001, t + d);
      am.gain.value = 0.65; // creaky subharmonic roughness
      const cr = c.osc('square', f0 * 0.5), crg = c.gain(0.35); cr.connect(crg); crg.connect(am.gain);
      this.reg(v, cr, t, d + 0.05);
      end = t + d;
    }
    for (const s of [src, vib, jo, br]) this.reg(v, s, t, end - t + 0.05);
  }

  horn(pos: Vec3, long = false): void {
    const v = this.begin(v3(pos), 0.6, 0.3);
    if (!v) return;
    this.honk(v, rnd(370, 470), long ? [[0, rnd(0.8, 1.3)]] : Math.random() < 0.45 ? [[0, 0.13], [0.2, 0.16]] : [[0, rnd(0.18, 0.3)]]);
  }
  /** Dual-tone (major third) square horn; distortion on the mix gives the intermod "honk". */
  private honk(v: Voice, f: number, honks: Array<[number, number]>): void {
    const c = this.c, mix = c.gain(1), amp = c.gain(0), A = amp.gain;
    link(mix, c.shaper(3), c.bq('bandpass', 1500, 0.6), c.bq('lowpass', 3500), amp, v.inp);
    at(A, 0, v.t);
    let end = 0;
    for (const [o, d] of honks) {
      const t0 = v.t + o;
      at(A, 0, t0); lin(A, 1, t0 + 0.012); at(A, 1, t0 + d); lin(A, 0, t0 + d + 0.03);
      end = Math.max(end, o + d + 0.05);
    }
    for (const [m, a] of [[1, 0.3], [1.26, 0.25]]) { const os = c.osc('square', f * m); link(os, c.gain(a), mix); this.reg(v, os, v.t, end); }
  }

  punch(pos: Vec3): void {
    const v = this.begin(v3(pos), 0.6, 0.15);
    if (!v) return;
    const c = this.c, t = v.t;
    this.tn(v, 'sine', jit(150, 0.15), 48, 0.09, t, 0.001, 1, 0.13);
    this.nz(v, c.brown, t, 0.001, 0.9, 0.06, [c.bq('lowpass', 900)]);
    this.nz(v, c.white, t, 0.0005, 0.45, 0.025, [c.bq('bandpass', jit(2200, 0.2), 1.2)]);
  }

  /** Bat swinging through the air (whoosh with a doppler-ish sweep). */
  batSwing(pos: Vec3): void {
    const v = this.begin(v3(pos), 0.45, 0.05);
    if (!v) return;
    const c = this.c, t = v.t, bp = c.bq('bandpass', 500, 2.2);
    c.sweep(bp.frequency, 450, 1700, t, t + 0.16);
    this.nz(v, c.white, t, 0.07, 0.9, 0.14, [bp]);
  }
  /** Wooden bat hitting a body: dull knock + crack. */
  batHit(pos: Vec3): void {
    const v = this.begin(v3(pos), 0.85, 0.2);
    if (!v) return;
    const c = this.c, t = v.t;
    this.tn(v, 'sine', jit(120, 0.12), 42, 0.1, t, 0.001, 1.2, 0.16, [c.shaper(2)]);
    this.nz(v, c.brown, t, 0.001, 1, 0.08, [c.bq('lowpass', 800)]);
    this.nz(v, c.white, t, 0.0005, 0.6, 0.03, [c.bq('bandpass', jit(1100, 0.15), 3)]);               // wood knock
    this.tn(v, 'triangle', jit(620, 0.1), 0, 0, t, 0.0005, 0.25, 0.06, [c.bq('bandpass', 700, 5)]);
  }
  /** Something thrown by hand (grenade, bottle). */
  throwWhoosh(pos: Vec3): void {
    const v = this.begin(v3(pos), 0.3, 0.05);
    if (!v) return;
    const c = this.c, t = v.t, bp = c.bq('bandpass', 700, 1.5);
    c.sweep(bp.frequency, 700, 1300, t, t + 0.2);
    this.nz(v, c.pink, t, 0.05, 0.7, 0.18, [bp]);
  }
  /** Grenade bouncing on the ground: metal clank. */
  grenadeBounce(pos: Vec3, strength = 1): void {
    const k = clamp(strength, 0.2, 1);
    const v = this.begin(v3(pos), 0.45 * k, 0.1);
    if (!v) return;
    const c = this.c, t = v.t, f = rnd(900, 1300);
    this.nz(v, c.white, t, 0.0005, 0.6, 0.015, [c.bq('bandpass', 2600, 1.5)]);
    for (const r of [1, 2.3]) this.tn(v, 'sine', f * r, 0, 0, t, 0.0005, 0.18 / r, rnd(0.05, 0.1));
    this.nz(v, c.brown, t, 0.001, 0.5, 0.04, [c.bq('lowpass', 400)]);
  }
  /** Molotov: bottle shatters and the fuel catches (glass + whoomp). */
  bottleBreak(pos: Vec3): void {
    const v = this.begin(v3(pos), 1, 0.4);
    if (!v) return;
    const c = this.c, t = v.t, lp = c.bq('lowpass', 600, 0.7);
    this.glass(v, t, 0.75, 12);
    c.sweep(lp.frequency, 300, 2400, t + 0.03, t + 0.35);
    this.nz(v, c.brown, t + 0.03, 0.08, 1.2, 0.9, [lp, c.shaper(2)]);                             // whoomp
    this.nz(v, c.crackle, t + 0.1, 0.15, 0.7, 0.9, [c.bq('highpass', 1800)], 1.6);                  // flames
    if (v.d < 20) this.duck(0.3, 0.5);
  }

  footstep(pos: Vec3, run = false): void {
    const p = v3(pos);
    if (this.c.dist(p) > 40) return;
    const v = this.begin(p, run ? 0.8 : 0.55, 0.05);
    if (!v) return;
    const c = this.c, t = v.t;
    this.nz(v, c.brown, t, 0.002, 1, run ? 0.06 : 0.05, [c.bq('bandpass', jit(320, 0.25), 1.2)]);
    this.nz(v, c.white, t + 0.006, 0.002, run ? 0.22 : 0.15, 0.025, [c.bq('highpass', jit(3000, 0.3))]);
  }

  // ───────── UI / player feedback (non-spatial) ─────────
  private click(v: Voice, t: number, f: number, a: number): void {
    this.nz(v, this.c.white, t, 0.0005, a, 0.018, [this.c.bq('bandpass', f, 3)]);
    this.tn(v, 'triangle', f * 0.5, 0, 0, t, 0.0005, a * 0.3, 0.03);
  }
  reload(): void {
    const v = this.uiV(0.65);
    if (!v) return;
    const c = this.c, t = v.t;
    this.click(v, t, 2400, 0.7);                                                   // mag release
    this.nz(v, c.pink, t + 0.05, 0.03, 0.12, 0.15, [c.bq('bandpass', 1200, 1)]);   // slide out
    this.click(v, t + 0.42, 1500, 0.9);                                            // mag in
    this.nz(v, c.brown, t + 0.42, 0.001, 0.5, 0.05, [c.bq('lowpass', 500)]);
    this.click(v, t + 0.68, 3000, 0.6); this.click(v, t + 0.76, 2000, 0.8);       // rack
  }
  dryFire(): void {
    const v = this.uiV(0.4);
    if (!v) return;
    this.click(v, v.t, 3500, 0.6);
    this.tn(v, 'triangle', 1900, 0, 0, v.t, 0.0005, 0.2, 0.03);
  }
  pickup(): void {
    const v = this.uiV(0.35);
    if (!v) return;
    [76, 83, 88].forEach((m, i) => {
      this.tn(v, 'triangle', mtof(m), 0, 0, v.t + i * 0.06, 0.003, 0.5, 0.25);
      this.tn(v, 'sine', mtof(m) * 2, 0, 0, v.t + i * 0.06, 0.003, 0.15, 0.15);
    });
    this.nz(v, this.c.white, v.t + 0.12, 0.002, 0.08, 0.12, [this.c.bq('highpass', 8000)]);
  }
  wantedUp(): void {
    const v = this.uiV(0.5);
    if (!v) return;
    const c = this.c, t = v.t;
    this.tn(v, 'sine', 120, 45, 0.15, t, 0.002, 0.9, 0.3);
    this.nz(v, c.white, t, 0.001, 0.35, 0.18, [c.bq('bandpass', 1800, 0.8)]);
    for (const m of [45, 52, 57, 60]) this.tn(v, 'sawtooth', mtof(m), 0, 0, t, 0.005, 0.12, 0.55, [c.bq('lowpass', 1400, 2)]);
    this.tn(v, 'square', 880, 0, 0, t + 0.12, 0.002, 0.1, 0.12, [c.bq('lowpass', 3000)]);
    this.tn(v, 'square', 1175, 0, 0, t + 0.26, 0.002, 0.1, 0.2, [c.bq('lowpass', 3000)]);
  }
  wantedLost(): void {
    const v = this.uiV(0.45);
    if (!v) return;
    [79, 76, 72, 67].forEach((m, i) => this.tn(v, 'triangle', mtof(m), 0, 0, v.t + i * 0.09, 0.005, 0.18, 0.6));
    for (const m of [60, 64, 67]) this.tn(v, 'sine', mtof(m), 0, 0, v.t + 0.3, 0.15, 0.08, 0.9);
  }
  uiClick(): void {
    const v = this.uiV(0.3);
    if (!v) return;
    this.tn(v, 'sine', 2000, 1400, 0.02, v.t, 0.001, 0.5, 0.025);
    this.nz(v, this.c.white, v.t, 0.0005, 0.2, 0.006, [this.c.bq('highpass', 5000)]);
  }

  // ───────── world foley ─────────
  /** Electric alarm bell (shops, bank): one ~1.1 s ring. heists.ts repeats it while the alarm runs. */
  alarm(pos: Vec3): void {
    const v = this.begin(v3(pos), 0.5, 0.45, { ref: 9 });
    if (!v) return;
    const c = this.c, t = v.t, dur = 1.05, f = jit(2350, 0.01);
    // the clapper hits the gong ~24 times a second: a square LFO swings the gong's gain 0..1
    const gong = c.gain(0.5), lfo = c.osc('square', jit(24, 0.03)), depth = c.gain(0.5);
    link(lfo, depth); depth.connect(gong.gain);
    const env = c.gain(0), E = env.gain;
    at(E, 0, t); lin(E, 1, t + 0.012); at(E, 1, t + dur); lin(E, 0, t + dur + 0.07);
    link(gong, c.shaper(1.6), c.bq('highpass', 900), env, v.inp);
    for (const [k, a] of [[1, 0.55], [1.51, 0.2], [2.76, 0.12]]) {
      const o = c.osc('triangle', f * k), g = c.gain(a);
      link(o, g, gong); this.reg(v, o, t, dur + 0.09);
    }
    // metallic clatter of the hammer
    const s = c.buf(c.white, 1), ng = c.gain(0.12);
    link(s, c.bq('bandpass', 3400, 2), ng, gong); this.reg(v, s, t, dur + 0.09);
    this.reg(v, lfo, t, dur + 0.09);
  }
  doorOpen(pos: Vec3): void {
    const v = this.begin(v3(pos), 0.9, 0.15);
    if (!v) return;
    const c = this.c, t = v.t;
    this.nz(v, c.white, t, 0.0005, 0.7, 0.02, [c.bq('bandpass', jit(2200, 0.1), 2)]);           // latch
    this.nz(v, c.brown, t + 0.015, 0.002, 0.9, 0.09, [c.bq('lowpass', 400)]);                   // chunk
    this.tn(v, 'sawtooth', jit(160, 0.1), 210, 0.2, t + 0.05, 0.03, 0.06, 0.2, [c.bq('bandpass', 900, 4)]); // hinge
  }
  splash(pos: Vec3): void {
    const v = this.begin(v3(pos), 0.7, 0.3);
    if (!v) return;
    const c = this.c, t = v.t, lp = c.bq('lowpass', 3500, 0.7);
    c.sweep(lp.frequency, 4000, 500, t, t + 0.8);
    this.nz(v, c.white, t, 0.004, 0.8, 0.9, [lp]);
    this.nz(v, c.brown, t, 0.003, 1, 0.25, [c.bq('lowpass', 300)]);
    for (let i = 0; i < 7; i++) { const f = rnd(350, 900); this.tn(v, 'sine', f, f * rnd(1.6, 2.4), 0.04, t + rnd(0.05, 0.9), 0.002, rnd(0.05, 0.15), 0.05); }
    this.nz(v, c.crackle, t + 0.1, 0.05, 0.25, 0.8, [c.bq('highpass', 3000)], 2); // droplets
  }

  // ───────── persistent sounds ─────────
  private track<T extends Handle>(h: T): T { this.c.handles.add(h); h.make(); return h; }
  rocketWhoosh(): LoopSound { return this.track(new Rocket(this.c)); }
  fire(pos: Vec3): LoopSound { return this.track(new Fire(this.c, pos)); }
  createEngine(kind?: 'car' | 'van' | 'sport' | 'heli'): EngineSound {
    const k: EngKind = kind === 'van' || kind === 'sport' || kind === 'heli' ? kind : 'car';
    return this.track(new Engine(this.c, k));
  }
  createSiren(): SirenSound { return this.track(new Siren(this.c)); }

  // ───────── city ambience ─────────
  setAmbience(day01: number, intensity01: number): void {
    this.ambDay = clamp(day01, 0, 1); this.ambInt = clamp(intensity01, 0, 1); this.ambWanted = true;
    const c = this.c, ctx = c.ctx;
    if (!ctx) return;
    if (!this.bed) {
      const mk = (b: AudioBuffer, f: BiquadFilterNode, pan: number): GainNode => {
        const s = c.buf(b), g = c.gain(0), p = ctx.createStereoPanner();
        p.pan.value = pan; link(s, f, g, p, c.amb); s.start(ctx.currentTime, Math.random() * b.duration);
        return g;
      };
      const windF = c.bq('bandpass', 600, 1.3);
      this.bed = { rumble: mk(c.brown, c.bq('lowpass', 170, 0.6), 0), traffic: mk(c.pink, c.bq('bandpass', 420, 0.5), -0.25), wind: mk(c.pink, windF, 0.3) };
      const l1 = c.osc('sine', 0.06), l1g = c.gain(250); l1.connect(l1g); l1g.connect(windF.frequency); // gusts
      const l2 = c.osc('sine', 0.11), l2g = c.gain(0.03); l2.connect(l2g); l2g.connect(this.bed.traffic.gain); // passing traffic swell
      l1.start(); l2.start();
    }
    const d = this.ambDay, k = this.ambInt, t = ctx.currentTime;
    tgt(this.bed.rumble.gain, 0.25 + 0.2 * d + 0.25 * k, t, 1.2);
    tgt(this.bed.traffic.gain, 0.05 + 0.12 * d + 0.12 * k, t, 1.2);
    tgt(this.bed.wind.gain, 0.06 + 0.06 * (1 - d), t, 2);
  }
  private ambEvent(): void {
    const c = this.c, d = this.ambDay, k = this.ambInt;
    const w = [(0.5 + 1.5 * d) * (1 + 2 * k), 1.6 * d * (1 - k), 0.9 * d * (1 - k), 1.1, 2.4 * k]; // horn, birds, pigeon, scooter, siren
    let r = Math.random() * w.reduce((a, b) => a + b, 0), i = 0;
    while (i < w.length - 1 && (r -= w[i]) > 0) i++;
    const mk = (lvl: number, cut: number): Voice | null => this.begin(null, lvl, 0.5, { bus: c.amb, pan: rnd(-0.85, 0.85), cut });
    if (i === 0) {
      const v = mk(0.06, 1100);
      if (v) this.honk(v, rnd(360, 480), Math.random() < 0.4 ? [[0, 0.15], [0.22, 0.2]] : [[0, rnd(0.25, 0.8)]]);
    } else if (i === 1) {
      const v = mk(0.03, 9000);
      if (!v) return;
      const f = rnd(3200, 5200);
      for (let j = 0, n = 3 + Math.floor(Math.random() * 4), tt = v.t; j < n; j++, tt += rnd(0.08, 0.2)) { const ff = jit(f, 0.1); this.tn(v, 'sine', ff, ff * rnd(0.55, 0.8), 0.06, tt, 0.004, 1, 0.07); }
    } else if (i === 2) { // pigeon coo: tremolo'd low sine
      const v = mk(0.05, 1500);
      if (!v) return;
      for (let j = 0; j < 2; j++) {
        const t0 = v.t + j * rnd(0.7, 1), o = c.osc('sine', 360), am = c.gain(0.5), tr = c.osc('sine', rnd(22, 30)), trg = c.gain(0.5);
        c.sweep(o.frequency, 340, 420, t0, t0 + 0.15); exp(o.frequency, 360, t0 + 0.55);
        tr.connect(trg); trg.connect(am.gain); link(o, am, c.env(t0, 0.08, 1, 0.5), v.inp);
        this.reg(v, o, t0, 0.65); this.reg(v, tr, t0, 0.65);
      }
    } else if (i === 3) { // moped passing by, panning across
      const v = mk(0.07, 2200);
      if (!v) return;
      const T = rnd(2.6, 3.6), dir = Math.random() < 0.5 ? -1 : 1, g = c.gain(0), sh = c.shaper(3);
      if (v.sp) { at(v.sp.pan, -0.9 * dir, v.t); lin(v.sp.pan, 0.9 * dir, v.t + T); }
      for (const m of [1, 2.01]) {
        const o = c.osc(m === 1 ? 'sawtooth' : 'square', 105 * m), F = o.frequency;
        at(F, 105 * m, v.t); exp(F, 165 * m, v.t + T * 0.45); exp(F, 128 * m, v.t + T * 0.55); exp(F, 150 * m, v.t + T);
        link(o, c.gain(m === 1 ? 1 : 0.3), sh); this.reg(v, o, v.t, T);
      }
      link(sh, g, v.inp); at(g.gain, 0, v.t); lin(g.gain, 1, v.t + T * 0.5); lin(g.gain, 0, v.t + T);
    } else { // distant police two-tone
      const v = mk(0.045, 1300);
      if (!v) return;
      const dur = rnd(3, 5.5), o = c.osc('square', 435), g = c.gain(0);
      for (let x = 0, j = 0; x < dur; x += 0.56, j++) at(o.frequency, j % 2 ? 580 : 435, v.t + x);
      at(o.detune, 30, v.t); lin(o.detune, -40, v.t + dur);
      link(o, g, v.inp); at(g.gain, 0, v.t); lin(g.gain, 1, v.t + 1.2); at(g.gain, 1, v.t + dur - 1.2); lin(g.gain, 0, v.t + dur);
      this.reg(v, o, v.t, dur + 0.05);
    }
  }

  // ───────── Radio Paname ─────────
  setRadio(on: boolean): void {
    this.radioWanted = !!on;
    const c = this.c, ctx = c.ctx;
    if (!ctx) return;
    const now = ctx.currentTime;
    if (on && !this.radioOn) {
      this.radioOn = true; this.rStep = 0; this.rNext = now + 0.35;
      at(c.radioOut.gain, 0, now); tgt(c.radioOut.gain, 0.3, now + 0.3, 0.05);
      const s = c.buf(c.crackle); link(s, c.bq('highpass', 2000), c.gain(0.05), c.radio); s.start(now); this.vinyl = s;
      const v = this.uiV(0.25); // tuning static
      if (v) {
        const bp = c.bq('bandpass', 2500, 0.5); c.sweep(bp.frequency, 1200, 4000, v.t, v.t + 0.3);
        this.nz(v, c.white, v.t, 0.01, 0.6, 0.3, [bp]);
        this.tn(v, 'sine', 3000, 1200, 0.3, v.t, 0.01, 0.08, 0.3);
      }
    } else if (!on && this.radioOn) {
      this.radioOn = false;
      c.radioOut.gain.cancelScheduledValues(now); tgt(c.radioOut.gain, 0, now, 0.04);
      if (this.vinyl) { this.vinyl.stop(now + 0.3); this.vinyl = null; }
    }
  }
  private radioTick(now: number): void {
    if (!this.radioOn) return;
    if (this.rNext < now) this.rNext = now + 0.02; // resync after a stall
    while (this.rNext < now + 0.2) {
      const s = this.rStep;
      this.rPlayStep(s, this.rNext + (s % 2 ? STEP * 0.17 : 0)); // swung 16ths
      this.rNext += STEP; this.rStep = (s + 1) % 128;
    }
  }
  private rPlayStep(s: number, t: number): void {
    const bar = s >> 4, st = s & 15, ch = CHORDS[bar & 3], odd = (bar & 1) === 1, fill = bar === 7 && st >= 12, h = (): number => rnd(0.88, 1.04);
    if (!fill && (odd ? [0, 3, 8, 10] : [0, 7, 10]).includes(st)) this.rKick(t, (st === 0 ? 1 : 0.85) * h());
    if (st === 4 || st === 12) this.rSnare(t, h());
    else if (fill) this.rSnare(t, 0.3 + (st - 12) * 0.17);
    else if (odd && st === 15) this.rSnare(t, 0.15);
    if (st % 2 === 0) this.rHat(t, (st % 4 === 2 ? 0.8 : 0.55) * h(), odd && st === 14);
    else if (st === 7 || st === 15) this.rHat(t, 0.3, false);
    for (const [b, iv, len] of BASS[odd ? 1 : 0]) if (b === st) this.rBass(t, ch.r + iv, len * STEP * 0.9);
    if (st === 0) this.rStab(t, ch.n, 5 * STEP, 1);
    else if (st === 11) this.rStab(t, ch.n, 1.6 * STEP, 0.7);
    else if (odd && st === 14) this.rStab(t, ch.n, 1.2 * STEP, 0.55);
    if (bar >= 4) for (const [b, m, len] of LEAD[bar & 3]) if (b === st) this.rLead(t, m, len * STEP * 0.95);
  }
  /** Fire-and-forget source on the radio bus; `last` is disconnected when it ends. */
  private rp(s: AudioScheduledSourceNode, t: number, dur: number, last: AudioNode | null): void {
    if (s instanceof AudioBufferSourceNode && s.buffer) s.start(t, Math.random() * s.buffer.duration); else s.start(t);
    s.stop(t + dur);
    if (last) s.onended = () => last.disconnect();
  }
  private rKick(t: number, vel: number): void {
    const c = this.c, o = c.osc('sine', 145), g = c.env(t, 0.002, 0.95 * vel, 0.42);
    c.sweep(o.frequency, 145, 43, t, t + 0.12); link(o, g, c.radio); this.rp(o, t, 0.5, g);
    const n = c.buf(c.white), ng = c.env(t, 0.0005, 0.25 * vel, 0.012); link(n, c.bq('highpass', 2500), ng, c.radio); this.rp(n, t, 0.03, ng);
  }
  private rSnare(t: number, vel: number): void {
    const c = this.c, n = c.buf(c.white), g = c.env(t, 0.001, 0.55 * vel, 0.16), g2 = c.env(t, 0.001, 0.25 * vel, 0.09);
    link(n, c.bq('bandpass', 1800, 0.7), g, c.radio); link(n, c.bq('highpass', 5000), g2, c.radio);
    this.rp(n, t, 0.22, null); n.onended = () => { g.disconnect(); g2.disconnect(); };
    const o = c.osc('triangle', 200), og = c.env(t, 0.001, 0.4 * vel, 0.07);
    c.sweep(o.frequency, 200, 165, t, t + 0.07); link(o, og, c.radio); this.rp(o, t, 0.1, og);
  }
  private rHat(t: number, vel: number, open: boolean): void {
    const c = this.c, n = c.buf(c.white), g = c.env(t, 0.0005, 0.2 * vel, open ? 0.25 : 0.035);
    link(n, c.bq('highpass', 7500), g, c.radio); this.rp(n, t, open ? 0.3 : 0.06, g);
  }
  private rBass(t: number, m: number, d: number): void {
    const c = this.c, f = mtof(m), g = c.gain(0), lp = c.bq('lowpass', 700, 1.5), A = g.gain;
    link(lp, c.shaper(1.8), g, c.radio);
    at(A, 0, t); lin(A, 0.55, t + 0.008); tgt(A, 0.38, t + 0.01, 0.12); tgt(A, 0, t + d, 0.025);
    for (const type of ['triangle', 'sine'] as const) {
      const o = c.osc(type, f); c.sweep(o.frequency, f * 0.94, f, t, t + 0.03); // little 808-ish scoop
      link(o, lp); this.rp(o, t, d + 0.2, type === 'sine' ? g : null);
    }
  }
  private rStab(t: number, notes: number[], d: number, vel: number): void {
    const c = this.c, bus = c.gain(0), A = bus.gain;
    link(bus, c.bq('lowpass', 2600), c.radio);
    at(A, 0, t); lin(A, 0.16 * vel, t + 0.004); tgt(A, 0.09 * vel, t + 0.01, 0.25); tgt(A, 0, t + d, 0.07);
    notes.forEach((m, i) => { // 2-op FM electric piano
      const f = mtof(m), car = c.osc('sine', f), mod = c.osc('sine', f), mg = c.gain(0);
      at(mg.gain, f * 2.2, t); exp(mg.gain, f * 0.25, t + 0.25);
      mod.connect(mg); mg.connect(car.frequency); car.connect(bus);
      this.rp(car, t, d + 0.4, i === 0 ? bus : null); this.rp(mod, t, d + 0.4, null);
    });
  }
  private rLead(t: number, m: number, d: number): void {
    const c = this.c, f = mtof(m), g = c.gain(0), A = g.gain;
    link(g, c.bq('peaking', 1300, 1.5, 5), c.bq('lowpass', 2800, 0.8), c.radio);
    at(A, 0, t); lin(A, 1, t + 0.03); tgt(A, 0.85, t + 0.05, 0.1); tgt(A, 0, t + d, 0.04);
    REEDS.forEach(([type, det, mul, amp], i) => { // musette: three detuned reeds + low reed
      const o = c.osc(type, f * mul); o.detune.value = det;
      link(o, c.gain(amp), g); this.rp(o, t, d + 0.25, i === 0 ? g : null);
    });
  }
}
