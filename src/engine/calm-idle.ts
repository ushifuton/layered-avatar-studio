// Calm standing idle (idle-brow, 12/22): slow glances where the eyes lead and the head follows a little
// later in the same direction, and an occasional smile. Used only by rigs that carry `idle`
// (LayeredRig.idle, flandre); it replaces the random head drift and the random gaze jumps there.
// motion-plus (12/23): between the glances it also plays head gestures (tilt, nod, small shake, lean).
// flutter (12/23): some expressions bring an accent (the wings flutter to a smile) on top of everything else.
// bg-idle (12/23): the body rocks from side to side all the time, and several expressions come instead of the smile alone.
// idle-expr (12/24): the expressions go on while the pointer rests on her; only glances and gestures give way to it.
import type { IdleConfig } from './rig-types';

/** Period of the body sway in MotionDriver (bodyAngleZ), s. */
export const SWAY_PERIOD = 7.7;
/** The head arrives about this long after a glance starts; the sway must lean the same way then. */
const SWAY_LEAD = 2.8;
/** Rest after a pointer, motion or slider lets go, s. */
const RESUME = 1.5;
/** Rest after an expression, s. */
const AFTER_FACE = 0.8;
/** An expression's gesture starts this long after it, s. */
const FACE_LEAD = 0.3;
/** An accent stops within this time when its expression goes, she speaks, or something else moves her, s. */
const ACCENT_FADE = 0.25;
/** Share of the rocking left while looking aside (around a lean to that side), during a gesture, and when something else moves the head. */
const ROCK_LOOK = 0.35, ROCK_GESTURE = 0.35, ROCK_HELD = 0.45;
/** Lean towards the side of a glance, share of the rocking size. */
const LOOK_LEAN = 0.55;

/** One value on a smooth path to a target; retargeting keeps position and speed, so it never jerks. */
class Glide {
  x = 0;
  private v = 0;
  private x0 = 0; private v0 = 0; private x1 = 0; private u = 1; private dur = 1;
  get done(): boolean { return this.u >= 1; }
  to(target: number, dur: number): void {
    this.x0 = this.x; this.v0 = this.v; this.x1 = target; this.u = 0; this.dur = dur;
  }
  step(dt: number): void {
    if (this.u >= 1) return;
    this.u = Math.min(1, this.u + dt / this.dur);
    const { u, x0, x1, dur } = this, m = this.v0 * dur;
    this.x = x0 + m * u * (1 - u) * (1 - u) + (x1 - x0) * u * u * (3 - 2 * u);
    this.v = this.u >= 1 ? 0 : (m * (1 - u) * (1 - 3 * u) + (x1 - x0) * 6 * u * (1 - u)) / dur;
  }
}

export interface CalmIdleInput {
  /** Someone else moves the head or the eyes (pointer, motion clip, slider): go back to the centre and wait. The expressions go on. */
  held: boolean;
  /** Something else owns the face (chosen expression, drag, motion clip, slider …): no expression of the idle. */
  faceTaken: boolean;
  blinking: boolean;
  /** A voice is playing: no accents. */
  speaking: boolean;
}

export class CalmIdle {
  gazeX = 0;
  gazeY = 0;
  angleX = 0;
  angleZ = 0;
  bodyAngleX = 0;
  /** Body rocking (bodyAngleZ units) and the head's share of it (angleZ units); 0 without cfg.rock. */
  rock = 0;
  rockHead = 0;
  /** Expression being shown. */
  face: string | null = null;
  /** Gesture being played: clip id, its size, time (s) and weight (1, or on its way to 0 when something else takes the head). */
  gesture: { id: string; scale: number; t: number; w: number } | null = null;
  /** Clip played on top of the expression and its gesture. */
  accent: { id: string; t: number; w: number } | null = null;
  /** Time the current expression ends (valid while there is one). */
  faceEnd = 0;

  private readonly gx = new Glide();
  private readonly gy = new Glide();
  private readonly head = new Glide(); // −1 … 1, share of the head reach
  private headNext: { at: number; target: number; dur: number } | null = null;
  private side = 0; // −1 left, 0 rest, 1 right
  private until = 0;
  private readonly faces: NonNullable<IdleConfig['faces']> | null;
  private faceDue: number;
  private faceGesture: { at: number; id: string } | null = null;
  private accentDue: { at: number; id: string } | null = null;
  private lastFace = '';
  private rng: number;
  private accentRng: number; // own sequence too: with or without accents the rest of the idle is the same
  private glances = 0; // since the last gesture
  private next: 'look' | 'gesture' | null = null; // decided once per rest
  private lastGesture = '';
  // rocking: phase, seconds per swing, size factor of the current swing, and the smoothed size and lean
  private phase = 0;
  private swing = 5;
  private swell = 1;
  private readonly size = [0, 0];
  private readonly lean = [0, 0];
  private readonly free = [1, 1]; // 1 → 0 when something else moves the head: then only the body rocks

  /** `duration`: length of a motion clip of the rig, s (0 = unknown, never played). */
  constructor(readonly cfg: IdleConfig, seed: number, t = 0, private readonly duration: (motion: string) => number = () => 0) {
    this.rng = (seed ^ 0x43616c6d) | 0; // own sequence: the blinks do not depend on the glances
    this.accentRng = (seed ^ 0x466c7574) | 0;
    this.until = t + RESUME + this.rand();
    const s = cfg.smile; // a glance can hold the smile back for up to ~7 s, so it is due that much early
    this.faces = cfg.faces ?? (s ? { every: [s.every[0], Math.max(s.every[0], s.every[1] - 7)], list: [{ expression: s.expression, weight: 1, hold: s.hold }] } : null);
    this.faceDue = this.faces ? t + this.between(this.faces.every) : Infinity;
    if (cfg.rock) { this.phase = 2 * Math.PI * this.rand(); this.swing = this.between(cfg.rock.period); }
  }

  private rand(seq: 'rng' | 'accentRng' = 'rng'): number {
    const s = (this[seq] = (this[seq] + 0x6d2b79f5) | 0);
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  private between([a, b]: [number, number]): number { return a + (b - a) * this.rand(); }
  /** Picked by weight; `last` only when there is nothing else. */
  private pick<T extends { weight: number }>(all: readonly T[], last: (x: T) => boolean): T {
    const pool = all.length > 1 ? all.filter(x => !last(x)) : all;
    let r = this.rand() * pool.reduce((s, x) => s + x.weight, 0);
    return pool.find(x => (r -= x.weight) < 0) ?? pool[pool.length - 1];
  }

  private look(t: number, side: number): void {
    const size = side === 0 ? 0 : 0.7 + 0.3 * this.rand(), cross = side !== 0 && this.side !== 0;
    this.gx.to(side * size, cross ? 1.4 : 1);
    this.gy.to(side === 0 ? 0 : (this.rand() - 0.35) * 0.3, cross ? 1.4 : 1);
    this.headNext = { at: t + 0.25, target: side * size, dur: side === 0 ? 1.7 : 2.1 };
    this.side = side;
    this.until = t + (side === 0 ? 1 + this.between(this.cfg.rest) : (cross ? 1.4 : 1) + this.between(this.cfg.hold));
  }

  /** Never the same gesture twice in a row, unless it is asked for by id. */
  private gesticulate(t: number, id?: string): void {
    const all = this.playable(), pick = all.find(g => g.motion === id) ?? this.pick(all, g => g.motion === this.lastGesture);
    this.gesture = { id: pick.motion, scale: pick.scale ?? 1, t: 0, w: 1 };
    this.lastGesture = pick.motion; this.glances = 0;
    this.until = t + this.duration(pick.motion) + this.between(this.cfg.rest);
  }
  private playable() { return (this.cfg.gestures ?? []).filter(g => this.duration(g.motion) > 0); }

  private showFace(t: number): void {
    const f = this.pick(this.faces!.list, x => x.expression === this.lastFace), all = this.playable();
    const moves = (f.with ?? []).filter(id => all.some(g => g.motion === id));
    this.face = this.lastFace = f.expression;
    this.faceEnd = t + this.between(f.hold);
    this.faceDue = t + this.between(this.faces!.every);
    if (moves.length && this.rand() < 0.75) {
      const id = moves[Math.floor(this.rand() * moves.length)];
      this.faceGesture = { at: t + FACE_LEAD, id };
      this.faceEnd = Math.max(this.faceEnd, t + FACE_LEAD + 0.9 * this.duration(id)); // stays until the head is nearly back
    }
    if (f.accent && this.rand('accentRng') < f.accent.chance && this.duration(f.accent.motion) > 0) this.accentDue = { at: t + FACE_LEAD, id: f.accent.motion };
  }

  private rocking(dt: number, held: boolean): void {
    const c = this.cfg.rock;
    if (!c) return;
    const was = Math.floor(this.phase / Math.PI - 0.5);
    this.phase += (2 * Math.PI * dt) / this.swing;
    if (Math.floor(this.phase / Math.PI - 0.5) !== was) { // turning point, the speed is 0: the next swing may differ
      this.swing = this.between(c.period); this.swell = 0.75 + 0.5 * this.rand();
    }
    const follow = (v: number[], to: number, tau = 0.4) => { const a = 1 - Math.exp(-dt / tau); v[0] += (to - v[0]) * a; v[1] += (v[0] - v[1]) * a; return v[1]; };
    const size = follow(this.size, this.swell * (held ? ROCK_HELD : this.side !== 0 ? ROCK_LOOK : this.gesture ? ROCK_GESTURE : 1));
    const lean = follow(this.lean, held ? 0 : this.side * LOOK_LEAN);
    this.rock = c.size * (size * Math.sin(this.phase) + lean);
    this.rockHead = c.size * c.head * size * Math.sin(this.phase - 0.5) * follow(this.free, held ? 0 : 1, 0.15);
  }

  step(t: number, dt: number, inp: CalmIdleInput): void {
    const g = this.gesture;
    if (g) {
      g.t += dt;
      if (inp.held) g.w = Math.max(0, g.w - dt / 0.5);
      if (g.w === 0 || g.t >= this.duration(g.id)) this.gesture = null;
    }
    const faceOk = this.faces !== null && !inp.faceTaken;
    if (this.face && (!faceOk || t >= this.faceEnd)) {
      this.face = null; this.faceGesture = null;
      this.until = Math.max(this.until, t + (faceOk ? AFTER_FACE : RESUME));
    }
    if (!faceOk) this.faceDue = Math.max(this.faceDue, t + 5);
    if (inp.held) this.faceGesture = null;
    if (this.faceGesture && t >= this.faceGesture.at) { this.gesticulate(t, this.faceGesture.id); this.faceGesture = null; }
    const calm = this.face !== null && !inp.speaking, a = this.accent;
    if (!calm) this.accentDue = null;
    if (a) {
      a.t += dt;
      if (!calm) a.w = Math.max(0, a.w - dt / ACCENT_FADE);
      if (a.w === 0 || a.t >= this.duration(a.id)) this.accent = null;
    }
    if (this.accentDue && t >= this.accentDue.at) { this.accent = { id: this.accentDue.id, t: 0, w: 1 }; this.accentDue = null; }
    if (inp.held) {
      if (this.side !== 0 || this.headNext) {
        this.gx.to(0, 0.6); this.gy.to(0, 0.6); this.head.to(0, 1);
        this.headNext = null; this.side = 0;
      }
      this.until = Math.max(this.until, t + RESUME);
    }
    if (!this.face) {
      const due = faceOk && t >= this.faceDue;
      if (due && this.side === 0 && this.gx.done && !this.gesture && !inp.blinking) {
        this.showFace(t);
      } else if (!inp.held && t >= this.until && !(due && this.side === 0)) {
        // The sway moves the head as far as a glance does: look to the side it is about to lean to.
        const rock = this.cfg.rock;
        const s = Math.sin(rock ? this.phase + (2 * Math.PI * 1.2) / this.swing : (2 * Math.PI * (t + SWAY_LEAD)) / SWAY_PERIOD), to = Math.sign(s);
        const clear = Math.abs(s) >= 0.35;
        if (this.side === 0) {
          // after a glance nearly always a gesture, after a gesture often another one
          this.next ??= this.playable().length && this.rand() < (this.glances > 0 ? 0.9 : 0.5) ? 'gesture' : 'look';
          if (this.next === 'gesture') { this.gesticulate(t); this.next = null; }
          else if (clear) { this.look(t, to); this.glances++; this.next = null; }
        }
        else this.look(t, clear && !due && to !== this.side && this.rand() < 0.6 ? to : 0);
      }
    }
    if (this.headNext && t >= this.headNext.at) {
      this.head.to(this.headNext.target, this.headNext.dur);
      this.headNext = null;
    }
    this.rocking(dt, inp.held);
    this.gx.step(dt); this.gy.step(dt); this.head.step(dt);
    const h = this.head.x, r = this.cfg.head;
    this.gazeX = this.gx.x; this.gazeY = this.gy.x;
    this.angleX = h * (h < 0 ? r.left : r.right); this.angleZ = h * r.roll; this.bodyAngleX = h * r.body;
  }
}
