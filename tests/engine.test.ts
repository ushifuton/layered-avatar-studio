import { describe, expect, it } from 'vitest';
import { blockWeights, blendScalar } from '../src/engine/keyform';
import { RigEvaluator } from '../src/engine/deform';
import type { LayeredRig } from '../src/engine/rig-types';
import { defaultParams } from '../src/engine/params';

describe('keyform interpolation', () => {
  const block = { axes: [{ param: 'a', keys: [-1, 0, 1] }, { param: 'b', keys: [0, 1] }], forms: [] };
  it('is multilinear between keys', () => {
    const w = blockWeights(block, { a: 0.5, b: 0.25 });
    const byIndex = Object.fromEntries(w.map(e => [e.index, e.weight]));
    // index = ia + 3 * ib
    expect(byIndex[1]).toBeCloseTo(0.5 * 0.75);
    expect(byIndex[2]).toBeCloseTo(0.5 * 0.75);
    expect(byIndex[4]).toBeCloseTo(0.5 * 0.25);
    expect(byIndex[5]).toBeCloseTo(0.5 * 0.25);
    expect(w.reduce((s, e) => s + e.weight, 0)).toBeCloseTo(1);
  });
  it('clamps outside the key range', () => {
    expect(blockWeights(block, { a: 5, b: -3 })).toEqual([{ index: 2, weight: 1 }]);
  });
  it('multiplies opacity blocks', () => {
    const blocks = [
      { axes: [{ param: 'x', keys: [0, 1] }], forms: [{ opacity: 0 }, { opacity: 1 }] },
      { axes: [{ param: 'y', keys: [0, 1] }], forms: [{ opacity: 1 }, { opacity: 0.5 }] },
    ];
    expect(blendScalar(blocks, { x: 0.5, y: 1 }, f => f.opacity, 'mul', 1)).toBeCloseTo(0.25);
  });
});

function rig(): LayeredRig {
  return {
    version: 1, model: 't', canvas: { width: 100, height: 100 },
    deformers: [
      { type: 'rotation', id: 'r', parent: null, pivot: [50, 50],
        keyforms: [{ axes: [{ param: 'angleZ', keys: [-30, 30] }], forms: [{ angle: -90 }, { angle: 90 }] }] },
      { type: 'warp', id: 'w', parent: 'r', rect: [0, 0, 100, 100], cols: 1, rows: 1,
        keyforms: [{ axes: [{ param: 'breath', keys: [0, 1] }], forms: [{}, { offsets: [0, 10, 0, 10, 0, 10, 0, 10] }] }] },
    ],
    parts: [{ id: 'p', file: '', zIndex: 0, rect: [40, 40, 20, 20], deformer: 'w', mesh: { cols: 1, rows: 1 }, keyforms: [] }],
  };
}

describe('RigEvaluator', () => {
  it('is the identity at default params', () => {
    const ev = new RigEvaluator(rig());
    const [f] = ev.evaluate(defaultParams());
    expect([...f.positions]).toEqual([40, 40, 60, 40, 40, 60, 60, 60]);
    expect(f.opacity).toBe(1);
  });
  it('applies the inner warp before the outer rotation', () => {
    const ev = new RigEvaluator(rig());
    ev.evaluate({ ...defaultParams(), breath: 1, angleZ: 30 });
    // (40,40) -> warp +10y -> (40,50) -> rotate 90° cw about (50,50) -> (50,40)
    const [x, y] = ev.mapPoint('w', 40, 40);
    expect(x).toBeCloseTo(50);
    expect(y).toBeCloseTo(40);
  });
});
