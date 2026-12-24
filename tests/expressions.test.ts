// Stage 5-0: the eye / mouth swaps of the auto rig on the real tenshi model. Skipped when the
// model has not been packed (models/*/build is not committed).
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildAutoRig, type PartsSpec } from '../src/engine/autorig';
import { RigEvaluator } from '../src/engine/deform';
import { defaultParams, type Params } from '../src/engine/params';

const SPEC = 'models/tenshi/spec/parts.json', MAN = 'models/tenshi/build/manifest.json';
const ready = existsSync(SPEC) && existsSync(MAN);

describe.skipIf(!ready)('tenshi expressions (auto rig)', () => {
  const rig = ready ? buildAutoRig(JSON.parse(readFileSync(SPEC, 'utf8')) as PartsSpec, JSON.parse(readFileSync(MAN, 'utf8'))) : null!;
  const ev = new RigEvaluator(rig);
  const op = (p: Params) => Object.fromEntries(ev.evaluate({ ...defaultParams(), ...p }).map(f => [f.part.id, f.part.visible === false ? 0 : f.opacity]));
  const steps = (a: number, b: number, n: number) => Array.from({ length: n + 1 }, (_, i) => a + ((b - a) * i) / n);

  it('shows only the base face at rest', () => {
    const o = op({});
    for (const id of ['eye_closed_L', 'eye_smile_L', 'eye_wide_L', 'eye_closed_R', 'eye_smile_R', 'eye_wide_R', 'mouth_inner', 'mouth_line_lower']) {
      expect(o[id], id).toBe(0);
    }
    for (const id of ['eyelid_upper_L', 'eye_white_L', 'eyelid_upper_R', 'eye_white_R', 'mouth_line_upper']) expect(o[id], id).toBe(1);
  });

  it('always draws one lash line while smiling (no empty eye)', () => {
    for (const s of steps(0, 1, 100)) {
      const o = op({ eyeLSmile: s, eyeRSmile: s });
      for (const side of ['L', 'R']) {
        const lash = Math.max(o[`eyelid_upper_${side}`], o[`eye_closed_${side}`], o[`eye_smile_${side}`]);
        expect(lash, `smile ${s.toFixed(2)} ${side}`).toBeGreaterThanOrEqual(0.5);
      }
    }
  });

  it('never makes the eye see-through on the way to eye_wide', () => {
    for (const v of steps(1, 1.25, 50)) {
      const o = op({ eyeLOpen: v, eyeROpen: v });
      for (const side of ['L', 'R']) {
        // eye_wide is drawn above the base eye: as long as either is fully opaque nothing shows through
        expect(Math.max(o[`eyelid_upper_${side}`], o[`eye_wide_${side}`]), `open ${v.toFixed(3)} ${side}`).toBe(1);
        expect(Math.max(o[`eye_white_${side}`], o[`eye_wide_${side}`]), `open ${v.toFixed(3)} ${side}`).toBe(1);
      }
    }
    const wide = op({ eyeLOpen: 1.25, eyeROpen: 1.25 });
    expect(wide.eye_wide_L).toBe(1);
    expect(wide.eye_white_L).toBe(0); // the base iris (clipped to the white) cannot peek out with the gaze
  });

  it('shows the brows through the bangs by default (5-0 review: 0.35)', () => {
    const g = rig.ghosts ?? [];
    expect(g.map(x => x.id).sort()).toEqual(['brow_L', 'brow_R']);
    for (const x of g) expect(x.opacity).toBeCloseTo(0.35);
    const bangZ = Math.max(...rig.parts.filter(p => p.id.startsWith('bangs_')).map(p => p.zIndex));
    for (const x of g) expect(x.zIndex).toBeGreaterThan(bangZ);
  });

  it('swaps the closed mouth line for the open mouth', () => {
    const shut = op({}), open = op({ mouthOpen: 1 });
    expect(shut.mouth_line_upper).toBe(1);
    expect(open.mouth_line_upper).toBe(0);
    expect(open.mouth_inner).toBe(1);
    expect(open.mouth_line_lower).toBe(1);
  });

  it('keeps the eye shut at the end of a smile', () => {
    // eyelid_upper must have travelled to the closed line by SMILE_SHUT: compare with a blink
    const smile = ev.evaluate({ ...defaultParams(), eyeLSmile: 0.6 }).find(f => f.part.id === 'eyelid_upper_L')!.positions.slice();
    const blink = ev.evaluate({ ...defaultParams(), eyeLOpen: 0 }).find(f => f.part.id === 'eyelid_upper_L')!.positions;
    let max = 0;
    for (let i = 0; i < smile.length; i++) max = Math.max(max, Math.abs(smile[i] - blink[i]));
    expect(max).toBeLessThan(0.01);
  });
});
