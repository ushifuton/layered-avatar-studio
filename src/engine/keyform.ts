import type { KeyformBlock } from './rig-types';
import type { Params } from './params';

/** Weights for each form of a block at the given params (multilinear, clamped at the ends). */
export function blockWeights(block: KeyformBlock<unknown>, params: Params): { index: number; weight: number }[] {
  let entries = [{ index: 0, weight: 1 }];
  let stride = 1;
  for (const axis of block.axes) {
    const keys = axis.keys;
    const v = params[axis.param] ?? 0;
    let i0 = 0, i1 = 0, t = 0;
    if (keys.length > 1) {
      if (v <= keys[0]) { i0 = i1 = 0; }
      else if (v >= keys[keys.length - 1]) { i0 = i1 = keys.length - 1; }
      else {
        let k = 0;
        while (k < keys.length - 2 && v > keys[k + 1]) k++;
        i0 = k; i1 = k + 1;
        t = (v - keys[k]) / (keys[k + 1] - keys[k]);
      }
    }
    const next: { index: number; weight: number }[] = [];
    for (const e of entries) {
      if (i0 === i1 || t === 0) next.push({ index: e.index + i0 * stride, weight: e.weight });
      else {
        next.push({ index: e.index + i0 * stride, weight: e.weight * (1 - t) });
        next.push({ index: e.index + i1 * stride, weight: e.weight * t });
      }
    }
    entries = next;
    stride *= keys.length;
  }
  return entries;
}

/** Adds the interpolated `offsets` arrays of all blocks into `out` (length n). */
export function accumulateOffsets<T extends { offsets?: number[] }>(
  blocks: KeyformBlock<T>[], params: Params, out: Float32Array,
): void {
  for (const block of blocks) {
    for (const { index, weight } of blockWeights(block, params)) {
      const off = block.forms[index]?.offsets;
      if (!off || weight === 0) continue;
      for (let i = 0; i < out.length; i++) out[i] += off[i] * weight;
    }
  }
}

/** Interpolated scalar field of all blocks, combined additively or multiplicatively. */
export function blendScalar<T>(
  blocks: KeyformBlock<T>[], params: Params, get: (f: T) => number | undefined,
  mode: 'add' | 'mul', neutral: number,
): number {
  let acc = neutral;
  for (const block of blocks) {
    let v = 0, any = false;
    for (const { index, weight } of blockWeights(block, params)) {
      const f = block.forms[index];
      const x = f === undefined ? undefined : get(f);
      v += (x ?? neutral) * weight;
      if (x !== undefined) any = true;
    }
    if (!any) continue;
    acc = mode === 'add' ? acc + v : acc * v;
  }
  return acc;
}
