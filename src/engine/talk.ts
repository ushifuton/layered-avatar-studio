// A spoken performance = WAV + optional vowel timeline + optional expression cues, in the file formats of
// avatar-performer (mesh-avatar-studio's my-avatar), so the same sender can feed both avatars.
import { parseVowelTimeline, type VowelTimeline } from './lipsync';

/** `expression` = id in the rig's expressions, null = neutral. */
export interface ExpressionCue { t: number; expression: string | null }
/** The sweat overlays (tear-sweat, 12/23); null = none. They go with every expression and belong to none. */
export type Sweat = 'big' | 'small' | 'both' | null;
export interface SweatCue { t: number; sweat: Sweat }
/** `motion` = id of a clip, played once from t on. */
export interface MotionCue { t: number; motion: string }

/** Expression in force at t (cues sorted by t). */
export function expressionAt(cues: readonly ExpressionCue[], t: number): string | null {
  let e: string | null = null;
  for (const c of cues) { if (c.t > t) break; e = c.expression; }
  return e;
}

/** Sweat asked for at t; undefined before the first cue. */
export function sweatAt(cues: readonly SweatCue[], t: number): Sweat | undefined {
  let s: Sweat | undefined;
  for (const c of cues) { if (c.t > t) break; s = c.sweat; }
  return s;
}

/**
 * avatar-performer's names that flandre has under another name or cannot show: both of her eyes are one
 * image, so there is no wink; the drawn smile is the closest.
 */
const ALIASES: Record<string, string | null> = { neutral: null, halfLidded: 'jito', wink: 'smile' };

const SWEAT: Record<string, Sweat> = { big: 'big', small: 'small', both: 'both', off: null };

/**
 * Reads the cue file: `{ t, expression }`, `{ t, sweat }`, `{ t, motion }` or several of them in one entry, in any order. The
 * lists do not touch each other. A bad entry is dropped with a warning (of several parts only the bad one): a typo must not
 * silence the whole line. `moves` = the motions on offer (offeredMotions); `motions` is only there when the file has some.
 */
export function parseCues(input: unknown, known: Readonly<Record<string, unknown>>, moves: Readonly<Record<string, unknown>> = {}): { cues: ExpressionCue[]; sweat: SweatCue[]; motions?: MotionCue[]; warnings: string[] } {
  const warnings: string[] = [], cues: ExpressionCue[] = [], sweat: SweatCue[] = [], motions: MotionCue[] = [];
  if (!Array.isArray(input)) return { cues, sweat, warnings: ['cues: not a list, ignored'] };
  input.forEach((c: { t?: unknown; expression?: unknown; sweat?: unknown; motion?: unknown } | null, i) => {
    const t = c?.t, name = c?.expression, wet = c?.sweat, move = c?.motion;
    if (typeof t !== 'number' || !Number.isFinite(t) || t < 0 || (typeof name !== 'string' && wet === undefined && move === undefined)) { warnings.push(`cue ${i + 1}: needs t (seconds, 0 or more) and expression, sweat or motion, ignored`); return; }
    if (wet !== undefined) {
      if (typeof wet === 'string' && Object.hasOwn(SWEAT, wet)) sweat.push({ t, sweat: SWEAT[wet] });
      else warnings.push(`cue ${i + 1}: unknown sweat ${JSON.stringify(wet)} (big, small, both, off), ignored`);
    }
    if (move !== undefined) {
      if (typeof move === 'string' && Object.hasOwn(moves, move)) motions.push({ t, motion: move });
      else warnings.push(`cue ${i + 1}: unknown motion ${JSON.stringify(move)}, ignored`);
    }
    if (name === undefined) return;
    if (typeof name !== 'string') { warnings.push(`cue ${i + 1}: expression is not a name, ignored`); return; }
    const id = Object.hasOwn(ALIASES, name) ? ALIASES[name] : name;
    if (id !== null && !Object.hasOwn(known, id)) { warnings.push(`cue ${i + 1}: unknown expression "${name}", ignored`); return; }
    cues.push({ t, expression: id });
  });
  cues.sort((a, b) => a.t - b.t); sweat.sort((a, b) => a.t - b.t); motions.sort((a, b) => a.t - b.t);
  return { cues, sweat, ...(motions.length ? { motions } : {}), warnings };
}

/** Loudness of the sound itself, 100 frames per second, on the scale and with the decay of `vol` in .vowels.json. */
export function loudness(pcm: Float32Array, sampleRate: number): number[] {
  const n = Math.ceil((pcm.length / sampleRate) * 100), rms: number[] = [];
  for (let i = 0; i < n; i++) {
    const a = Math.floor((i * sampleRate) / 100), b = Math.min(pcm.length, Math.floor(((i + 1) * sampleRate) / 100));
    let e = 0;
    for (let k = a; k < b; k++) e += pcm[k] * pcm[k];
    rms.push(Math.sqrt(e / Math.max(1, b - a)));
  }
  const loud = rms.filter(v => v > 1e-3).sort((x, y) => x - y), ref = loud.length ? loud[Math.floor(0.95 * (loud.length - 1))] : 1;
  let v = 0;
  return rms.map(r => (v = Math.max(Math.min(1, r / ref), v * 0.877)));
}

/**
 * The timeline to speak with. Without a usable file (`input` undefined or broken) or without `vol` in it the
 * loudness is measured from the sound; without vowels the mouth then only opens and closes.
 */
export function talkTimeline(input: unknown, pcm: Float32Array, sampleRate: number): { timeline: VowelTimeline; vowels: boolean; warnings: string[] } {
  const warnings: string[] = [];
  if (input !== undefined) {
    try {
      const o = input as Partial<VowelTimeline> | null, rate = Number(o?.rate);
      const measured = o && Array.isArray(o.w) && o.vol === undefined && rate > 0 ? loudness(pcm, sampleRate) : null;
      const vol = measured && o!.w!.map((_, i) => measured[Math.min(measured.length - 1, Math.floor((i * 100) / rate))] ?? 0);
      const timeline = parseVowelTimeline({ version: 1, vowels: 'aiueo', ...o, ...(vol ? { vol } : {}) });
      const off = timeline.vol.length / timeline.rate - pcm.length / sampleRate;
      if (Math.abs(off) > 0.3) warnings.push(`vowels.json is ${Math.abs(off).toFixed(1)} s ${off > 0 ? 'longer' : 'shorter'} than the sound`);
      return { timeline, vowels: true, warnings };
    } catch (e) { warnings.push(`${(e as Error).message}; mouth follows the loudness only`); }
  } else warnings.push('no vowels.json; mouth follows the loudness only');
  const vol = loudness(pcm, sampleRate);
  return { timeline: { version: 1, rate: 100, vowels: 'aiueo', w: vol.map(() => [1, 0, 0, 0, 0]), vol }, vowels: false, warnings };
}
