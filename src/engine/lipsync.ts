// Lip sync from a vowel timeline (.vowels.json: formant analysis of a WAV). The whole timeline is known
// in advance, so everything is computed once, with windows centred on each moment: smoothing adds no delay.

/**
 * File format: `rate` frames per second, `w[i]` = weights of a i u e o, `vol[i]` = loudness 0–1.
 * `close[i]` (optional) = 1 where a consonant shuts the mouth; without it only `vol` closes it.
 */
export interface VowelTimeline { version: 1; rate: number; vowels: 'aiueo'; w: number[][]; vol: number[]; close?: number[] }

export interface MouthShape { open: number; wide: number; round: number }

/** Mouth of each vowel at full loudness, in units of mouthOpen / mouthWide / mouthRound. */
export const VOWEL_SHAPES: Record<'a' | 'i' | 'u' | 'e' | 'o', MouthShape> = {
  a: { open: 0.95, wide: 0, round: 0 },
  i: { open: 0.32, wide: 1, round: 0 },
  u: { open: 0.46, wide: -1, round: 1 },
  e: { open: 0.56, wide: 0.6, round: 0 },
  o: { open: 0.8, wide: -0.7, round: 1 },
};

export interface LipTrackOptions {
  /** false = loudness only: every sound opens the same mouth. */
  vowels?: boolean;
  /** Width of the smoothing window at half height, s. Also the time to shut before a `close` mark and to open after it. */
  smooth?: number;
  /** The mouth runs this much ahead of the sound, s (an early mouth goes unnoticed, a late one does not). */
  lead?: number;
}

/**
 * `vol` dies away exponentially with this time constant after the sound has already stopped (measured on
 * lipsync-test: ×0.877 per 10 ms). Undoing it closes the mouth with the sound and deepens the dips of m / b.
 */
const RELEASE = 0.076;
/** Contrast of the weights: real vowels come out mixed (a spoken u: i 0.35 / u 0.65), a plain mean gives a slack mouth. */
const CONTRAST = 3;
/** Loudness below this is silence. */
const SILENCE = 0.03;

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export function parseVowelTimeline(input: unknown): VowelTimeline {
  const o = (typeof input === 'string' ? JSON.parse(input) : input) as Partial<VowelTimeline> | null;
  const fail = (m: string): never => { throw new Error(`vowels.json: ${m}`); };
  if (!o || typeof o !== 'object') return fail('not an object');
  if (o.version !== 1) fail(`unsupported version ${String(o.version)}`);
  if (!isNum(o.rate) || o.rate <= 0) fail('rate must be a positive number');
  if (o.vowels !== 'aiueo') fail('vowels must be "aiueo"');
  if (!Array.isArray(o.vol) || !o.vol.length || !o.vol.every(isNum)) fail('vol must be a list of numbers');
  if (!Array.isArray(o.w) || o.w.length !== o.vol!.length || !o.w.every(f => Array.isArray(f) && f.length === 5 && f.every(isNum))) fail('w must hold 5 weights for every vol');
  if (o.close !== undefined && (!Array.isArray(o.close) || o.close.length !== o.vol!.length || !o.close.every(v => v === 0 || v === 1))) fail('close must hold 0 or 1 for every vol');
  return o as VowelTimeline;
}

/** The mouth over time, ready to be sampled. */
export class LipTrack {
  readonly duration: number;
  private readonly rate: number;
  private readonly lead: number;
  private readonly open: Float32Array;
  private readonly wide: Float32Array;
  private readonly round: Float32Array;

  constructor(tl: VowelTimeline, opt: LipTrackOptions = {}) {
    const n = tl.vol.length, rate = tl.rate, shapes = Object.values(VOWEL_SHAPES);
    this.rate = rate; this.duration = n / rate; this.lead = opt.lead ?? 0.02;
    const loud = new Float32Array(n), raw = Array.from({ length: n }, (): MouthShape => ({ ...VOWEL_SHAPES.a }));
    for (let i = 0; i < n; i++) {
      const v = tl.vol[i], falling = i > 0 ? Math.min(0, v - tl.vol[i - 1]) * rate : 0;
      const l = Math.min(1, v + RELEASE * falling);
      loud[i] = l < SILENCE ? 0 : l;
      if (opt.vowels === false) continue;
      const e = tl.w[i].map(x => Math.max(0, x) ** CONTRAST), sum = e.reduce((a, b) => a + b, 0);
      if (sum <= 0) continue;
      const s = raw[i] = { open: 0, wide: 0, round: 0 };
      e.forEach((x, k) => { s.open += (x / sum) * shapes[k].open; s.wide += (x / sum) * shapes[k].wide; s.round += (x / sum) * shapes[k].round; });
    }
    // raised-cosine window; the shape is averaged by loudness, so a mouth opening after a pause already
    // has the shape of the sound to come, not of the one before the pause
    const half = Math.max(1, Math.round((opt.smooth ?? 0.08) * rate));
    const win = Array.from({ length: 2 * half - 1 }, (_, k) => 0.5 + 0.5 * Math.cos((Math.PI * (k - half + 1)) / half));
    const total = win.reduce((a, b) => a + b, 0);
    const shut = new Float32Array(n);
    this.open = new Float32Array(n); this.wide = new Float32Array(n); this.round = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      let o = 0, l = 0, w = 0, r = 0;
      win.forEach((g, k) => {
        const j = i + k - half + 1;
        if (j < 0 || j >= n) return;
        const q = g * loud[j];
        o += q * raw[j].open; l += q; w += q * raw[j].wide; r += q * raw[j].round;
      });
      this.open[i] = o / total;
      this.wide[i] = l > 1e-6 ? w / l : i > 0 ? this.wide[i - 1] : 0;
      this.round[i] = l > 1e-6 ? r / l : i > 0 ? this.round[i - 1] : 0;
    }
    // Marks are as short as 30 ms: averaged in the window above they would only dent the opening. So they
    // act on the result: shut all through the mark, with one flank of the same window on either side.
    tl.close?.forEach((c, m) => {
      if (!c) return;
      for (let i = Math.max(0, m - half + 1); i < Math.min(n, m + half); i++) shut[i] = Math.max(shut[i], win[i - m + half - 1]);
    });
    for (let i = 0; i < n; i++) this.open[i] *= 1 - shut[i];
  }

  /** Mouth at t seconds of the sound; closed outside of it. */
  at(t: number): MouthShape {
    const x = (t + this.lead) * this.rate, n = this.open.length;
    if (!(x >= 0) || x >= n) return { open: 0, wide: 0, round: 0 };
    const i = Math.min(n - 1, Math.floor(x)), j = Math.min(n - 1, i + 1), f = x - i;
    const mix = (a: Float32Array) => a[i] + (a[j] - a[i]) * f;
    return { open: mix(this.open), wide: mix(this.wide), round: mix(this.round) };
  }
}
