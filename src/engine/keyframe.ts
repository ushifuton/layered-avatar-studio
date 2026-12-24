// Shared keyframe track interpolation used by both preset motions (E5) and clip capture scripts.
// Each track is a sorted array of [timeSec, value] pairs, clamped outside its endpoints.
import type { Params } from './params';

export type Keyframe = readonly [number, number];
export type InterpMode = 'linear' | 'smooth';

/** Evaluates a single keyframe track at time `t` (seconds). */
export function sampleTrack(keys: readonly Keyframe[], t: number, mode: InterpMode = 'linear'): number {
  const n = keys.length;
  if (n === 0) return 0;
  if (n === 1 || t <= keys[0][0]) return keys[0][1];
  if (t >= keys[n - 1][0]) return keys[n - 1][1];
  // Binary search for segment [i, i + 1] containing t.
  let lo = 0;
  let hi = n - 2;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (keys[mid][0] <= t) lo = mid;
    else hi = mid - 1;
  }
  const [t0, v0] = keys[lo];
  const [t1, v1] = keys[lo + 1];
  const dt = t1 - t0;
  if (dt <= 0) return v1;
  const u = (t - t0) / dt;
  const s = mode === 'smooth' ? u * u * (3 - 2 * u) : u;
  return v0 + (v1 - v0) * s;
}

/** Evaluates every track in a clip map at time `t` (seconds). */
export function sampleClip(
  tracks: Readonly<Record<string, readonly Keyframe[]>>,
  t: number,
  mode: InterpMode = 'linear',
): Params {
  const out: Params = {};
  for (const [id, keys] of Object.entries(tracks)) {
    out[id] = sampleTrack(keys, t, mode);
  }
  return out;
}
