// Idle motion (breath, sway, blinking, gaze saccades), expression presets (SPEC §8),
// pointer interaction springs (E5), keyframed preset motions (E5), and multi-segment pendulum
// physics (E3). Timing & spring ideas follow mesh-avatar-studio reference/engine/motion.js
// (rewritten from scratch for layered-avatar-studio, not copied).
import { CalmIdle } from './calm-idle';
import { sampleClip } from './keyframe';
import type { LipTrack } from './lipsync';
import { expressionAt, sweatAt, type ExpressionCue, type MotionCue, type Sweat, type SweatCue } from './talk';
import { ADDITIVE_TRACKS, ALL_MOTIONS, IDLE_MOTIONS, MOTIONS, type MotionClip } from './motions';
import { PARAMS, clampParam, defaultParams, type Params } from './params';
import { PhysicsRig, TENSHI_CHAINS, type ChainConfig } from './physics';
import type { ExpressionPreset, IdleConfig, LayeredRig } from './rig-types';

export { ALL_MOTIONS, IDLE_MOTIONS, MOTIONS, type MotionClip } from './motions';

function noise(t: number, seed: number): number {
  const i = Math.floor(t), f = t - i;
  const h = (n: number) => { const x = Math.sin((n + seed * 57.3) * 127.1) * 43758.5453; return x - Math.floor(x); };
  const u = f * f * (3 - 2 * f);
  return (h(i) * (1 - u) + h(i + 1) * u) * 2 - 1;
}
const fbm = (t: number, s: number) => noise(t, s) * 0.7 + noise(t * 2.3, s + 9) * 0.3;
/** Seconds a motion cue may come late (a page that joins the line, a tab that was asleep); older ones are skipped. */
const CUE_LATE = 1;
const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

/**
 * Soft range limit: identity up to 75 % of the limit, then eases into it (C¹, never exceeds it), so a
 * head that is pushed past the range slows into the stop instead of hitting a wall.
 */
export function softLimit(v: number, lo: number, hi: number): number {
  const K = 0.75;
  if (v > 0 && hi > 0) {
    const knee = K * hi;
    return v <= knee ? v : knee + (hi - knee) * (1 - Math.exp(-(v - knee) / (hi - knee)));
  }
  if (v < 0 && lo < 0) {
    const knee = K * lo;
    return v >= knee ? v : knee + (lo - knee) * (1 - Math.exp(-(v - knee) / (lo - knee)));
  }
  return clamp(v, Math.min(lo, 0), Math.max(hi, 0));
}
/** The value softLimit turns into v (v within the limits). */
export function softLimitInput(v: number, lo: number, hi: number): number {
  const lim = v < 0 ? lo : hi, knee = 0.75 * lim;
  if (Math.abs(v) <= Math.abs(knee)) return v;
  return knee - (lim - knee) * Math.log(Math.max(1e-9, 1 - (v - knee) / (lim - knee)));
}
const sstep = (a: number, b: number, x: number) => {
  if (b <= a) return x >= b ? 1 : 0;
  const u = clamp((x - a) / (b - a), 0, 1);
  return u * u * (3 - 2 * u);
};

export const EXPRESSIONS: Record<string, ExpressionPreset> = {
  smug: { label: 'ドヤ（基準）', p: { browForm: -0.2 } },
  pout: { label: 'ムッ', p: { browForm: -0.8, mouthForm: 0.6, blush: 0.3, 'exp:pout': 1 } },
  shy: { label: '照れ', p: { blush: 1, gazeX: 0.7, browForm: 0.4 } },
  surprise: { label: '驚き', p: { eyeLOpen: 1.25, eyeROpen: 1.25, mouthOpen: 0.6, browY: 0.8, 'exp:surprise': 1 } },
  sad: { label: '悲しみ', p: { browForm: 0.9, eyeLOpen: 0.7, eyeROpen: 0.7, mouthForm: 0.45 } },
  wink: { label: 'ウィンク', p: { eyeLOpen: 0, eyeLSmile: 1, blush: 0.3, mouthForm: -0.35 } },
  sleepy: { label: 'おやすみ', p: { eyeLOpen: 0, eyeROpen: 0, browY: -0.2 } },
};

function cloneChains(chains: readonly ChainConfig[]): ChainConfig[] {
  return chains.map(c => ({ ...c, inputs: c.inputs.map(inp => ({ ...inp })) }));
}

function cloneExpressions(exprs: Readonly<Record<string, ExpressionPreset>>): Record<string, ExpressionPreset> {
  const out: Record<string, ExpressionPreset> = {};
  for (const [k, v] of Object.entries(exprs)) out[k] = { label: v.label, p: { ...v.p } };
  return out;
}

function cloneMotions(clips: Readonly<Record<string, MotionClip>>): Record<string, MotionClip> {
  const out: Record<string, MotionClip> = {};
  for (const [k, c] of Object.entries(clips)) {
    const tracks: Record<string, [number, number][]> = {};
    for (const [tk, kf] of Object.entries(c.tracks)) tracks[tk] = kf.map(([t, v]) => [t, v]);
    out[k] = { ...c, tracks };
  }
  return out;
}

/** Params whose expression value replaces (not adds to) the idle value. */
const ABSOLUTE = new Set(['eyeLOpen', 'eyeROpen', 'blush', 'mouthOpen']);

export interface MotionToggles {
  breath: boolean;    // breath + small body sway
  head: boolean;      // small head drift
  blink: boolean;
  gaze: boolean;
  physics: boolean;
  pointer?: boolean;  // pointer hover gaze + drag head follow (default true)
  autoIdle?: boolean; // occasional idle motion variations (default false)
}

interface Spring1D {
  x: number;
  v: number;
  readonly w0: number;
  readonly damp: number;
}

function makeSpring(hz: number, zeta: number): Spring1D {
  const w0 = 2 * Math.PI * hz;
  return { x: 0, v: 0, w0, damp: 2 * zeta * w0 };
}

const SPRING_MAX_STEP = 1 / 120;

function stepSpring(s: Spring1D, target: number, dt: number): number {
  if (dt <= 0) return s.x;
  if (target === 0 && Math.abs(s.x) < 1e-6 && Math.abs(s.v) < 1e-6) {
    s.x = 0;
    s.v = 0;
    return 0;
  }
  const steps = Math.max(1, Math.ceil(dt / SPRING_MAX_STEP));
  const h = dt / steps;
  const k = s.w0 * s.w0;
  const c = s.damp;
  let x = s.x;
  let v = s.v;
  for (let i = 0; i < steps; i++) {
    const a = k * (target - x) - c * v;
    v += a * h;
    x += v * h;
  }
  if (target === 0 && Math.abs(x) < 1e-5 && Math.abs(v) < 1e-5) {
    x = 0;
    v = 0;
  }
  s.x = x;
  s.v = v;
  return x;
}

const DEFAULT_SEED = 0x54656e73; // 'Tens'

export class MotionDriver {
  t = 0;
  toggles: MotionToggles = {
    breath: true, head: true, blink: true, gaze: true, physics: true, pointer: true, autoIdle: false,
  };
  /** Slider values the user set; they replace the computed value for that param. */
  overrides: Params = {};
  expression: string | null = null;
  /** Sweat overlays, on top of whatever the expression is (params sweatBig / sweatSmall); cues of a speech go first. */
  sweat: Sweat = null;
  chains: ChainConfig[] = cloneChains(TENSHI_CHAINS);
  physics: PhysicsRig = new PhysicsRig(this.chains);
  expressions: Record<string, ExpressionPreset> = cloneExpressions(EXPRESSIONS);
  motions: Record<string, MotionClip> = cloneMotions(ALL_MOTIONS);
  private idleIds: string[] = Object.keys(IDLE_MOTIONS);
  /** Latest raw output from PhysicsRig (includes tip summary `<id>` and per-segment `<id>#k`). */
  physicsOut: Params = {};
  /** Optional listener fired when the active motion starts or ends. */
  onMotionChange: ((id: string | null) => void) | null = null;

  private seed: number;
  private rngState: number;
  private physicsActive = true;
  private exprMix: Params = {};
  private readonly sweatMix = { sweatBig: 0, sweatSmall: 0 };
  private blinkAt = 1.2;
  private blinkPhase = -1; // seconds since the current blink started, -1 = none
  private doubleBlink = false;
  private gaze = { x: 0, y: 0, tx: 0, ty: 0, next: 0.8 };
  private pointer: { nx: number; ny: number; dragging: boolean } | null = null;
  private wasSteered = false; // the pointer was there in the last step
  // Pointer-follow springs (5-agy-handoff.md §3: 2–3 Hz natural frequency, ~0.7 damping ratio).
  private readonly ptrSprings = {
    angleX: makeSpring(2.4, 0.70),
    angleY: makeSpring(2.4, 0.70),
    angleZ: makeSpring(2.1, 0.75),
    bodyAngleX: makeSpring(1.8, 0.80),
    gazeX: makeSpring(3.0, 0.72),
    gazeY: makeSpring(3.0, 0.72),
  };
  // Hand-over between the idle motion and the pointer (0 idle … 1 pointer). Switching in one frame made
  // the head jump by up to 85 % of its idle offset. Only eased for rigs with paramLimits (flandre):
  // the other models keep the instant switch until it is reviewed there.
  private readonly handOver = { drag: makeSpring(0.9, 1), gaze: makeSpring(2.4, 1) };
  private play: { clip: MotionClip; t: number } | null = null;
  /** Per-model range limits (LayeredRig.paramLimits); empty for tenshi. */
  paramLimits: Record<string, [number, number]> = {};
  private motionScaleCache = new Map<string, Record<string, [number, number]>>();

  /** Per-clip scale of each limited additive track (negative side, positive side) so its peaks fit 85 % of the range. */
  private motionScales(clip: MotionClip): Record<string, [number, number]> {
    let s = this.motionScaleCache.get(clip.id);
    if (s) return s;
    s = {};
    for (const [k, lim] of Object.entries(this.paramLimits)) {
      const kfs = clip.tracks[k];
      if (!kfs || !ADDITIVE_TRACKS.has(k)) continue;
      const lo = Math.min(0, ...kfs.map(kf => kf[1])), hi = Math.max(0, ...kfs.map(kf => kf[1]));
      s[k] = [lo < 0 ? Math.min(1, (0.85 * -lim[0]) / -lo) : 1, hi > 0 ? Math.min(1, (0.85 * lim[1]) / hi) : 1];
    }
    this.motionScaleCache.set(clip.id, s);
    return s;
  }
  /** Calm idle of the rig (LayeredRig.idle); null = random drift and gaze jumps (tenshi). */
  private calm: CalmIdle | null = null;
  private voice: { track: LipTrack; t: number; clock: (() => number) | null; cues: readonly ExpressionCue[] | null; sweat: readonly SweatCue[]; motions: readonly MotionCue[]; nextMotion: number } | null = null;
  private voiceW = 0; // 0 … 1: how far the voice owns the mouth
  private voiceLevel = 0; // loudness of the voice, slowed down (param `voice`)
  private nextIdleAt = 7.0;
  private lastIdleId: string | null = null;
  readonly out: Params = defaultParams();

  constructor(seed: number = DEFAULT_SEED) {
    this.seed = seed >>> 0;
    this.rngState = this.seed;
  }

  /** Deterministic PRNG (Mulberry32) so playback is reproducible for a given seed. */
  private rand(): number {
    this.rngState = (this.rngState + 0x6d2b79f5) | 0;
    let t = Math.imul(this.rngState ^ (this.rngState >>> 15), 1 | this.rngState);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** Resets all internal motion, spring, physics, and PRNG state to a clean seeded start. */
  reset(seed?: number): void {
    if (seed !== undefined) this.seed = seed >>> 0;
    this.rngState = this.seed;
    this.t = 0;
    this.exprMix = {};
    this.sweatMix.sweatBig = this.sweatMix.sweatSmall = 0;
    this.blinkAt = 1.2;
    this.blinkPhase = -1;
    this.doubleBlink = false;
    this.gaze = { x: 0, y: 0, tx: 0, ty: 0, next: 0.8 };
    this.pointer = null; this.wasSteered = false;
    for (const s of [...Object.values(this.ptrSprings), ...Object.values(this.handOver)]) { s.x = 0; s.v = 0; }
    this.play = null;
    this.voice = null;
    this.voiceW = 0;
    this.voiceLevel = 0;
    if (this.calm) this.calm = this.newCalm(this.calm.cfg);
    this.nextIdleAt = 7.0;
    this.lastIdleId = null;
    this.physics.reset();
    this.physicsOut = {};
    Object.assign(this.out, defaultParams());
  }

  /** Currently playing preset/idle motion id, or null. */
  get activeMotion(): string | null {
    return this.play?.clip.id ?? null;
  }

  /** Updates normalized pointer offset from the face center (nx, ny in [-1, 1], +y = up). */
  setPointer(nx: number, ny: number, dragging = false): void {
    this.pointer = {
      nx: clamp(Number.isFinite(nx) ? nx : 0, -1, 1),
      ny: clamp(Number.isFinite(ny) ? ny : 0, -1, 1),
      dragging: Boolean(dragging),
    };
  }

  /** Clears the active pointer so gaze/head smoothly spring back to neutral/idle. */
  clearPointer(): void {
    this.pointer = null;
  }

  private newCalm(cfg: IdleConfig): CalmIdle {
    return new CalmIdle(cfg, this.seed, this.t, id => this.motions[id]?.duration ?? 0);
  }

  /** Applies portable physics chains/settings, expressions, and motions carried by a LayeredRig (5-5). */
  applyRigConfig(rig: Pick<LayeredRig, 'physics' | 'expressions' | 'motions' | 'paramLimits' | 'idle'>): void {
    if (rig.idle !== this.calm?.cfg) this.calm = rig.idle ? this.newCalm(rig.idle) : null;
    this.paramLimits = { ...(rig.paramLimits ?? {}) };
    this.motionScaleCache.clear();
    if (rig.physics) {
      this.chains = cloneChains(rig.physics.chains);
      this.physics = new PhysicsRig(this.chains, rig.physics.settings);
      this.physics.carryOver = Object.keys(this.paramLimits).length > 0; // same gate as handOver
      this.physicsOut = {};
    }
    if (rig.expressions) {
      this.expressions = cloneExpressions(rig.expressions);
      if (this.expression && !(this.expression in this.expressions)) this.expression = null;
    }
    if (rig.motions) {
      this.motions = cloneMotions(rig.motions);
      this.idleIds = Object.values(this.motions).filter(m => m.idle).map(m => m.id);
      if (this.play && !(this.play.clip.id in this.motions)) {
        this.play = null;
        this.onMotionChange?.(null);
      }
    }
  }

  /** Starts a named preset or idle motion clip. Returns false if unknown. */
  playMotion(id: string): boolean {
    const clip = this.motions[id];
    if (!clip) return false;
    this.play = { clip, t: 0 };
    if (clip.idle) this.lastIdleId = id;
    this.onMotionChange?.(id);
    return true;
  }

  /** Stops the currently playing motion clip, if any. */
  stopMotion(): void {
    if (!this.play) return;
    this.play = null;
    this.onMotionChange?.(null);
  }

  /**
   * Starts lip sync. With `clock` (e.g. an audio element's currentTime) the mouth follows it; without, it
   * runs on the driver's own time from `at`, so a frame-by-frame capture stays exact.
   * With `cues` (sorted by t) they alone decide the expression until the voice ends: each one holds until the
   * next, nothing is shown before the first, and the idle keeps moving the body but shows no face of its own.
   * `sweat` (sorted by t) does the same for the sweat alone, from its first cue on; expressions and idle do not notice.
   * `motions` (sorted by t) are started once each at their time, just like playMotion: a new one replaces the one still
   * playing, and one that has begun plays to its end even if the voice is over.
   */
  speak(track: LipTrack, opt: { at?: number; clock?: () => number; cues?: readonly ExpressionCue[]; sweat?: readonly SweatCue[]; motions?: readonly MotionCue[] } = {}): void {
    this.voice = { track, t: opt.at ?? 0, clock: opt.clock ?? null, cues: opt.cues?.length ? opt.cues : null, sweat: opt.sweat ?? [], motions: opt.motions ?? [], nextMotion: 0 };
  }

  /** Stops lip sync; the mouth goes back to the expression. */
  stopSpeaking(): void { this.voice = null; }

  get speaking(): boolean { return this.voice !== null; }

  /** Convenience trigger for click-to-hop ('ぴょん'). */
  triggerHop(): void {
    this.playMotion('hop');
  }

  /** Triggers one blink now (for the preview button). */
  blink(): void { this.blinkPhase = 0; }

  private blinkValue(dt: number): number {
    if (this.blinkPhase < 0) {
      if (this.t >= this.blinkAt) { this.blinkPhase = 0; this.doubleBlink = this.rand() < 0.15; }
      else return 1;
    }
    this.blinkPhase += dt;
    const close = 0.07, hold = 0.04, open = 0.13;
    const p = this.blinkPhase;
    let v: number;
    if (p < close) v = 1 - p / close;
    else if (p < close + hold) v = 0;
    else if (p < close + hold + open) { const u = (p - close - hold) / open; v = 1 - (1 - u) * (1 - u); }
    else {
      v = 1;
      this.blinkPhase = -1;
      if (this.doubleBlink) { this.doubleBlink = false; this.blinkAt = this.t + 0.12; }
      else this.blinkAt = this.t + 2.2 + this.rand() * 4;
    }
    return v;
  }

  step(dt: number): Params {
    dt = Math.min(Math.max(dt, 0), 0.05);
    this.t += dt;
    const t = this.t, tg = this.toggles;
    const p: Params = defaultParams();
    const pointerEnabled = tg.pointer !== false;
    const dragging = pointerEnabled && Boolean(this.pointer?.dragging);

    const eased = Object.keys(this.paramLimits).length > 0;
    const steered = pointerEnabled && this.pointer !== null;
    const dragW = eased ? stepSpring(this.handOver.drag, dragging ? 1 : 0, dt) : dragging ? 1 : 0;
    const gazeW = eased ? stepSpring(this.handOver.gaze, steered ? 1 : 0, dt) : steered ? 1 : 0;

    if (tg.breath) {
      p.breath = 0.5 - 0.5 * Math.cos((2 * Math.PI * t) / 3.8);
      p.bodyAngleZ = 1.4 * Math.sin((2 * Math.PI * t) / 7.7) + 0.6 * fbm(t * 0.21, 3);
      p.bodyAngleX = 1.2 * fbm(t * 0.17, 5);
    }
    // expression asked for by the voice being spoken: undefined = no cues, null = neutral
    const vc = this.voice, vt = vc ? (vc.clock ? vc.clock() : vc.t + dt) : 0;
    const cue = vc?.cues ? expressionAt(vc.cues, vt) : undefined;
    const wet = vc ? sweatAt(vc.sweat, vt) : undefined, sweat = wet === undefined ? this.sweat : wet;
    if (vc) {
      let due: MotionCue | null = null;
      while (vc.nextMotion < vc.motions.length && vc.motions[vc.nextMotion].t <= vt) due = vc.motions[vc.nextMotion++];
      if (due && vt - due.t <= CUE_LATE) this.playMotion(due.motion);
    }
    const calm = this.calm;
    if (calm && !calm.cfg.rock) p.bodyAngleZ *= calm.cfg.sway ?? 1;
    if (calm) {
      const set = (...ids: string[]) => ids.some(id => id in this.overrides);
      const wasFace = calm.face, arrives = steered && !this.wasSteered; // the pointer ends an expression when it arrives, not while it rests on her
      this.wasSteered = steered;
      const moved = this.play !== null || set('angleX', 'angleY', 'angleZ', 'gazeX', 'gazeY');
      calm.step(t, dt, {
        held: steered || moved,
        faceTaken: moved || arrives || dragging || !tg.gaze || cue !== undefined || this.expression !== null || set('eyeSmile', 'eyeLSmile', 'eyeRSmile', 'eyeLOpen', 'eyeROpen', 'mouthForm', 'mouthOpen', 'browY', 'browAngle', 'browForm', 'exp:jito', 'exp:worried', 'exp:angry', 'exp:flat', 'exp:smirk', 'exp:void', 'exp:gloom', 'exp:teary'),
        blinking: this.blinkPhase >= 0,
        speaking: vc !== null,
      });
      // no blink while the eyes change to those of the expression and back
      const eyes = (id: string | null) => id !== null && Object.keys(this.expressions[id]?.p ?? {}).some(k => k.startsWith('eye') || k === 'exp:jito' || k === 'exp:teary');
      if (calm.face && !wasFace && eyes(calm.face)) this.blinkAt = Math.max(this.blinkAt, calm.faceEnd + 1.2);
      if (!calm.face && eyes(wasFace)) this.blinkAt = Math.min(this.blinkAt, t + 1.2);
      if (calm.cfg.rock && tg.breath) p.bodyAngleZ = calm.rock;
      if (tg.head) {
        p.angleX = calm.angleX;
        p.angleZ = calm.angleZ + (tg.breath ? calm.rockHead : 0);
        p.angleY = 1.6 * (0.5 - 0.5 * Math.cos((2 * Math.PI * t) / 3.8)) * (1 - 0.85 * dragW);
        p.bodyAngleX += calm.bodyAngleX;
        const g = calm.gesture, clip = g && this.motions[g.id];
        if (g && clip) { // only the pose tracks: the face stays with the idle
          const s = sampleClip(clip.tracks, g.t, clip.interp ?? 'smooth'), scales = this.motionScales(clip), w = g.scale * sstep(0, 1, g.w);
          for (const [k, v] of Object.entries(s)) {
            if (!ADDITIVE_TRACKS.has(k) || (k.startsWith('gaze') && !tg.gaze)) continue;
            const sc = scales[k];
            p[k] = (p[k] ?? 0) + w * (sc ? v * (v < 0 ? sc[0] : sc[1]) : v);
          }
        }
      }
      const ac = calm.accent, acClip = ac && this.motions[ac.id];
      if (ac && acClip) for (const [k, v] of Object.entries(sampleClip(acClip.tracks, ac.t, acClip.interp ?? 'smooth'))) if (ADDITIVE_TRACKS.has(k)) p[k] = (p[k] ?? 0) + sstep(0, 1, ac.w) * v;
      if (tg.gaze) { p.gazeX = (p.gazeX + calm.gazeX) * (1 - gazeW); p.gazeY = (p.gazeY + calm.gazeY) * (1 - gazeW); }
    }
    if (tg.head && !calm) {
      const headScale = eased ? 1 - 0.85 * dragW : dragging ? 0.15 : 1;
      p.angleZ = (3.0 * fbm(t * 0.23, 11) + 0.8 * Math.sin((2 * Math.PI * t) / 7.7 + 0.6)) * headScale;
      p.angleX = 4.0 * fbm(t * 0.19, 13) * headScale;
      p.angleY = (2.5 * fbm(t * 0.21, 17) + 1.2 * (0.5 - 0.5 * Math.cos((2 * Math.PI * t) / 3.8))) * headScale;
    }
    if (tg.gaze && !calm) {
      const g = this.gaze;
      if (t >= g.next) {
        const center = this.rand() < 0.45;
        g.tx = center ? 0 : (this.rand() * 2 - 1) * 0.6;
        g.ty = center ? 0 : (this.rand() * 2 - 1) * 0.35;
        g.next = t + 0.9 + this.rand() * 2.8;
      }
      const a = 1 - Math.exp(-dt * 22); // saccade: fast
      g.x += (g.tx - g.x) * a; g.y += (g.ty - g.y) * a;
      // When pointer hover/drag is actively steering gaze, fade out random saccades.
      if (gazeW !== 1) {
        p.gazeX = g.x * (1 - gazeW); p.gazeY = g.y * (1 - gazeW);
      }
    }

    // Pointer follow springs (E5): hover steers gaze + gentle head; left-drag steers full head + gaze.
    if (pointerEnabled) {
      const ptr = this.pointer;
      const tAx = ptr ? (ptr.dragging ? ptr.nx * 30 : ptr.nx * 6) : 0;
      const tAy = ptr ? (ptr.dragging ? ptr.ny * 30 : ptr.ny * 4) : 0;
      const tAz = ptr && ptr.dragging ? clamp(-ptr.nx * ptr.ny * 10, -10, 10) : 0;
      const tBx = ptr && ptr.dragging ? ptr.nx * 6 : 0;
      const tGx = ptr ? clamp(ptr.nx * (ptr.dragging ? 1.15 : 0.9), -1, 1) : 0;
      const tGy = ptr ? clamp(ptr.ny * (ptr.dragging ? 1.15 : 0.75), -1, 1) : 0;

      p.angleX += stepSpring(this.ptrSprings.angleX, tAx, dt);
      p.angleY += stepSpring(this.ptrSprings.angleY, tAy, dt);
      p.angleZ += stepSpring(this.ptrSprings.angleZ, tAz, dt);
      p.bodyAngleX += stepSpring(this.ptrSprings.bodyAngleX, tBx, dt);
      p.gazeX += stepSpring(this.ptrSprings.gazeX, tGx, dt);
      p.gazeY += stepSpring(this.ptrSprings.gazeY, tGy, dt);
    } else {
      for (const s of Object.values(this.ptrSprings)) { s.x = 0; s.v = 0; }
    }

    // Optional autonomous idle motion variations (seeded PRNG).
    if (tg.autoIdle && !this.play && !dragging && tg.breath && tg.head && t >= this.nextIdleAt && this.idleIds.length > 0) {
      const pool = this.idleIds.length > 1 ? this.idleIds.filter(id => id !== this.lastIdleId) : this.idleIds;
      const pick = pool[Math.floor(this.rand() * pool.length)];
      this.playMotion(pick);
      this.nextIdleAt = t + (this.motions[pick]?.duration ?? 4) + 4.5 + this.rand() * 5.0;
    }

    // Preset / idle motion playback (E5) using shared keyframe sampling.
    let motionWind = 0;
    let motionSample: Params | null = null;
    let motionWeight = 0;
    if (this.play) {
      this.play.t += dt;
      const { clip } = this.play;
      if (this.play.t >= clip.duration) {
        this.play = null;
        this.onMotionChange?.(null);
      } else {
        const mt = this.play.t;
        motionSample = sampleClip(clip.tracks, mt, clip.interp ?? 'smooth');
        motionWeight = sstep(0, 0.08, mt) * (1 - sstep(clip.duration - 0.12, clip.duration, mt));
        if ('__wind' in motionSample) {
          motionWind = Math.max(0, motionSample.__wind);
        }
        const scales = this.motionScales(clip);
        for (const [k, v] of Object.entries(motionSample)) {
          if (k === '__wind') continue;
          if (ADDITIVE_TRACKS.has(k)) {
            const sc = scales[k];
            p[k] = (p[k] ?? 0) + (sc ? v * (v < 0 ? sc[0] : sc[1]) : v);
          } else if (k === 'breath') {
            p.breath += (v - p.breath) * motionWeight;
          }
        }
      }
    }

    const b = tg.blink ? this.blinkValue(dt) : 1;

    // expressions: smooth towards the preset values
    const expr = cue !== undefined ? cue : this.expression ?? (calm?.face ?? null);
    const target = expr ? this.expressions[expr]?.p ?? {} : {};
    const keys = new Set([...Object.keys(this.exprMix), ...Object.keys(target)]);
    const ea = 1 - Math.exp(-dt * 10);
    for (const k of keys) {
      const cur = this.exprMix[k] ?? 0, goal = target[k] ?? 0;
      const base = ABSOLUTE.has(k) ? (k.startsWith('eye') ? 1 : 0) : 0;
      const tgt = k in target ? goal : base;
      const from = k in this.exprMix ? cur : base;
      this.exprMix[k] = from + (tgt - from) * ea;
      if (!(k in target) && Math.abs(this.exprMix[k] - base) < 1e-3) delete this.exprMix[k];
    }
    for (const [k, v] of Object.entries(this.exprMix)) {
      if (ABSOLUTE.has(k)) p[k] = v; else p[k] = (p[k] ?? 0) + v;
    }

    // the sweat comes in 0.2 s and goes in 0.4 s
    for (const [k, on] of [['sweatBig', sweat === 'big' || sweat === 'both'], ['sweatSmall', sweat === 'small' || sweat === 'both']] as const) {
      this.sweatMix[k] = clamp(this.sweatMix[k] + (on ? dt / 0.2 : -dt / 0.4), 0, 1);
      p[k] = sstep(0, 1, this.sweatMix[k]);
    }

    // Apply non-additive facial motion tracks on top of expressions (before blink).
    if (motionSample) {
      const mw = motionWeight;
      for (const [k, v] of Object.entries(motionSample)) {
        if (k === '__wind' || k === 'breath' || ADDITIVE_TRACKS.has(k)) continue;
        if (k === 'eyeLOpen' || k === 'eyeROpen' || k === 'mouthForm') {
          p[k] = (p[k] ?? 0) + (v - (p[k] ?? 0)) * mw;
        } else {
          p[k] = Math.max(p[k] ?? 0, v * mw);
        }
      }
    }

    // Lip sync: while a voice plays it owns the whole mouth (also in its pauses), whatever the expression, the
    // idle smile or a motion wants there; those keep the eyes and brows.
    let mouth = null;
    if (this.voice) {
      const v = this.voice;
      v.t = v.clock ? v.clock() : v.t + dt;
      mouth = v.track.at(v.t);
      if (v.t >= v.track.duration) this.voice = null;
    }
    if (mouth || this.voiceW > 0) {
      this.voiceW = clamp(this.voiceW + (mouth ? dt : -dt) / 0.15, 0, 1);
      const w = sstep(0, 1, this.voiceW), o = mouth?.open ?? 0;
      p.mouthOpen = Math.max(p.mouthOpen * (1 - w), o);
      p.mouthForm *= 1 - w;
      for (const k of ['exp:flat', 'exp:smirk']) if (p[k]) p[k] *= 1 - w; // the other closed mouths
      // quick to rise, slow to fall: the light swells with a phrase instead of flickering with every syllable
      this.voiceLevel += (o - this.voiceLevel) * (1 - Math.exp(-dt * (o > this.voiceLevel ? 9 : 2.5)));
      p.mouthWide = mouth?.wide ?? 0; p.mouthRound = mouth?.round ?? 0;
    }

    if (this.voiceLevel > 0) {
      if (!mouth) this.voiceLevel *= Math.exp(-dt * 2.5);
      if (this.voiceLevel < 1e-3 && !mouth) this.voiceLevel = 0;
      p.voice = this.voiceLevel;
    }

    p.eyeLOpen *= b; p.eyeROpen *= b;

    for (const [k, v] of Object.entries(this.overrides)) p[k] = v;
    // A manual eye value still blinks unless blinking is off.
    if ('eyeLOpen' in this.overrides) p.eyeLOpen = this.overrides.eyeLOpen * b;
    if ('eyeROpen' in this.overrides) p.eyeROpen = this.overrides.eyeROpen * b;
    // eyeSmile (both eyes, v1 id) drives the per-side smile params the rig uses
    p.eyeLSmile = Math.max(p.eyeLSmile ?? 0, p.eyeSmile ?? 0);
    p.eyeRSmile = Math.max(p.eyeRSmile ?? 0, p.eyeSmile ?? 0);

    // Per-model range limits on the final value, whatever produced it (idle, pointer / tracking,
    // motion, expression, slider). Before physics, so the hair follows the limited head.
    for (const [k, [lo, hi]] of Object.entries(this.paramLimits)) {
      if (k in p) p[k] = softLimit(p[k], lo, hi);
    }

    if (tg.physics) {
      this.physicsActive = true;
      const savedWind = this.physics.settings.wind;
      if (motionWind > 0) this.physics.settings.wind = Math.min(1, savedWind + motionWind);
      const phys = this.physics.step(dt, p);
      this.physics.settings.wind = savedWind;
      this.physicsOut = phys;
      for (const c of this.chains) {
        // When the user overrides the legacy compatibility slider `<id>`, skip writing segment
        // outputs for that chain so the two deformer blocks do not double-count.
        if (c.id in this.overrides) continue;
        for (let k = 1; k <= c.segments; k++) {
          const segId = `${c.id}#${k}`;
          if (!(segId in this.overrides)) p[segId] = phys[segId] ?? 0;
        }
      }
    } else if (this.physicsActive) {
      this.physics.reset();
      this.physicsOut = {};
      this.physicsActive = false;
    }
    for (const d of PARAMS) this.out[d.id] = clampParam(d.id, p[d.id] ?? d.def);
    return this.out;
  }
}
