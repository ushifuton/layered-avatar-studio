// trio (12/23): closed-mouth and angry presets, separate catch-lights, blend modes, wing light, face overlays, gaze to the right.
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildAutoRig } from '../src/engine/autorig';
import { meshRest, RigEvaluator } from '../src/engine/deform';
import { LipTrack } from '../src/engine/lipsync';
import { MotionDriver } from '../src/engine/motion';
import { defaultParams, type Params } from '../src/engine/params';
import { parseRig, serializeRig } from '../src/engine/rig-io';

const J = (p: string) => JSON.parse(readFileSync(p, 'utf8'));
const ready = existsSync('models/flandre/build/manifest.json');

describe.skipIf(!ready)('flandre trio', () => {
  const rig = ready ? buildAutoRig(J('models/flandre/spec/parts.json'), J('models/flandre/build/manifest.json')) : (null as never);
  const ev = ready ? new RigEvaluator(rig) : (null as never);
  const face = ready ? new RigEvaluator({ ...rig, parts: rig.parts.filter(p => /^(eyes|brows|mouth)/.test(p.id)) }) : (null as never);
  const glow = ready ? new RigEvaluator({ ...rig, parts: rig.parts.filter(p => /_glow$/.test(p.id)) }) : (null as never);
  const op = (p: Params, e = face): Record<string, number> => Object.fromEntries(e.evaluate({ ...defaultParams(), ...p }).map(f => [f.part.id, f.part.visible === false ? 0 : f.opacity]));
  // opacities alone, without moving any mesh: cheap enough for every frame of every change
  const light = ready ? new RigEvaluator({ ...rig, deformers: [], parts: rig.parts.filter(p => /^(eyes|brows|mouth)/.test(p.id)).map(p => ({ ...p, deformer: null, mesh: { cols: 1, rows: 1 }, keyforms: p.keyforms.map(k => ({ ...k, forms: k.forms.map(f => (f.opacity === undefined ? {} : { opacity: f.opacity })) })) })) }) : (null as never);
  const pos = (p: Params, id: string, e = face) => e.evaluate({ ...defaultParams(), ...p }).find(f => f.part.id === id)!.positions.slice();
  const start = (seed: number) => { const d = new MotionDriver(seed); d.applyRigConfig(rig); d.reset(seed); return d; };
  const shown = (o: Record<string, number>, re: RegExp) => Object.keys(o).filter(id => re.test(id) && o[id] > 0.001).sort();
  const EYES = /^eyes_(lash|half|closed|jito|smile)$/, BROWS = /^brows/, MOUTH = /^mouth/;
  // one second of "a", a pause of half a second, one second of "a"
  const track = () => { const vol = Array.from({ length: 250 }, (_, i) => (i < 100 || i >= 150 ? 0.9 : 0)); return new LipTrack({ version: 1, rate: 100, vowels: 'aiueo', vol, w: vol.map(() => [1, 0, 0, 0, 0]) }); };

  const WANT: Record<string, { eyes?: string; brows?: string; mouth?: string; p?: string[] }> = {
    flat: { mouth: 'mouth_flat' }, angry: { brows: 'brows_angry', mouth: 'mouth_flat' },
    jito_angry: { eyes: 'eyes_jito', brows: 'brows_angry', mouth: 'mouth_flat' }, smirk: { mouth: 'mouth_smirk' },
    void: {}, gloom: { brows: 'brows_worried', mouth: 'mouth_flat' }, dark: {},
  };

  it('each new preset ends on exactly the images it names', () => {
    const d = start(3); d.toggles = { ...d.toggles, blink: false };
    for (const [id, w] of Object.entries(WANT)) {
      expect(rig.expressions![id], id).toBeDefined();
      d.expression = id; for (let i = 0; i < 120; i++) d.step(1 / 60);
      const o = op(d.out);
      expect(shown(o, EYES), id).toEqual([w.eyes ?? 'eyes_lash']); expect(shown(o, BROWS), id).toEqual([w.brows ?? 'brows']); expect(shown(o, MOUTH), id).toEqual([w.mouth ?? 'mouth']);
    }
  });

  it('every change between all presets keeps eyes, brows and mouth covered, blinks included', () => {
    const ids = [null, ...Object.keys(WANT), 'smile', 'worried', 'jito', 'jito_worried'], d = start(5);
    const cover = (o: Record<string, number>, re: RegExp) => 1 - Object.keys(o).filter(k => re.test(k)).reduce((s, k) => s * (1 - o[k]), 1);
    let last: string | null = null, n = 0;
    for (const a of ids) for (const b of ids) {
      if (a === b) continue;
      for (const [id, frames] of [[a, last === a ? 0 : 30], [b, 34]] as const) for (let i = 0; i < frames; i++) {
        d.expression = id; if (++n % 47 === 0) d.blink();
        const o = op(d.step(1 / 60), light);
        for (const re of [EYES, BROWS, MOUTH]) expect(cover(o, re), `${a} → ${b} ${re}`).toBeGreaterThan(0.95);
      }
      last = b;
    }
  });

  it('the lines meet where one image takes over from the other', () => {
    // the ends of the neutral mouth, bent on to the new one, lie on the ends of the new one (measured on the images)
    const at = (p: Params, x: number, y: number) => {
      const part = rig.parts.find(q => q.id === 'mouth')!, r = meshRest(part), q = pos(p, 'mouth');
      let best = 0, dist = Infinity;
      for (let i = 0; i < r.length; i += 2) { const h = Math.hypot(r[i] - x, r[i + 1] - y); if (h < dist) { dist = h; best = i; } }
      return [q[best] + x - r[best], q[best + 1] + y - r[best + 1]];
    };
    for (const [param, l, r] of [['exp:flat', [1221, 793.8], [1272, 792.5]], ['exp:smirk', [1204, 788.4], [1300, 771.9]]] as const) {
      const a = at({ [param]: 0.5 }, 1204, 786.8), b = at({ [param]: 0.5 }, 1290, 782);
      expect(Math.hypot(a[0] - l[0], a[1] - l[1])).toBeLessThan(2.5); expect(Math.hypot(b[0] - r[0], b[1] - r[1])).toBeLessThan(3);
    }
  });

  it('while she speaks the voice has the mouth, whatever the expression; brows stay angry', () => {
    const d = start(2); d.expression = 'angry'; for (let i = 0; i < 60; i++) d.step(1 / 60);
    d.speak(track());
    for (let i = 0; i < 140; i++) {
      const p = d.step(1 / 60), o = op(p);
      if (i > 12) { expect(p['exp:flat']).toBe(0); expect(o.mouth_flat).toBe(0); }
      expect(o.brows_angry).toBeCloseTo(1);
    }
    for (let i = 0; i < 90; i++) d.step(1 / 60);
    expect(shown(op(d.out), MOUTH)).toEqual(['mouth_flat']);
  });

  it('catch-lights: with the iris, trembling 1.4 px at most, and gone in the void eyes', () => {
    const dx = (p: Params) => { const h = pos(p, 'eyes_highlight'), i = pos(p, 'eyes_iris'), r = (id: string) => meshRest(rig.parts.find(q => q.id === id)!); return [h[0] - r('eyes_highlight')[0] - i[0] + r('eyes_iris')[0], h[1] - r('eyes_highlight')[1] - i[1] + r('eyes_iris')[1]]; };
    for (const g of [-1, 0, 1]) expect(Math.hypot(...dx({ gazeX: g, gazeY: g }))).toBeLessThan(1e-4);
    // of what the driver gives only the parts that move the lights: a tilted head moves the two meshes' corners differently
    const own = (p: Params) => dx({ gazeX: p.gazeX, gazeY: p.gazeY, breath: p.breath, 'eyeShine#1': p['eyeShine#1'] });
    const d = start(4); d.toggles = { ...d.toggles, blink: false };
    let max = 0, calm = 0, after = 0;
    for (let i = 0; i < 900; i++) {
      if (i === 600) { d.toggles = { ...d.toggles, blink: true }; d.blink(); }
      const m = Math.hypot(...own(d.step(1 / 60)));
      max = Math.max(max, m); if (i > 540 && i < 600) calm = Math.max(calm, Math.abs(own(d.out)[0])); if (i > 600 && i < 660) after = Math.max(after, Math.abs(own(d.out)[0]));
    }
    expect(max).toBeLessThan(1.41); expect(after).toBeGreaterThan(0.6); expect(after).toBeGreaterThan(calm + 0.3);
    expect(op({}).eyes_highlight).toBe(1); expect(op({ 'exp:void': 1 }).eyes_highlight).toBe(0);
  });

  it('void: the patches are there exactly when the eye image they belong to is', () => {
    for (const j of [0, 0.5, 0.501, 0.502, 1]) for (const s of [0, 0.2, 0.5, 1]) for (const e of [0, 0.38, 0.5, 0.7095, 1]) {
      const o = op({ 'exp:void': 1, 'exp:jito': j, eyeSmile: s, eyeLOpen: e, eyeROpen: e }), n = op({ 'exp:jito': j, eyeSmile: s, eyeLOpen: e, eyeROpen: e });
      for (const id of ['eyes_half', 'eyes_jito']) { expect(o[`${id}_void`], `${id} ${j} ${s} ${e}`).toBeCloseTo(o[id], 6); expect(n[`${id}_void`]).toBe(0); expect(o[id]).toBe(n[id]); }
    }
  });

  it('gaze 8 px to both sides; to the right only the inner corner of the left eye gives way, 3 px', () => {
    const r = meshRest(rig.parts.find(p => p.id === 'eyes_iris')!);
    for (const g of [-1, 1]) { const q = pos({ gazeX: g }, 'eyes_iris'); for (let i = 0; i < q.length; i += 2) expect(q[i] - r[i]).toBeCloseTo(8 * g, 3); }
    const w = meshRest(rig.parts.find(p => p.id === 'eyes_white')!), left = pos({ gazeX: -1 }, 'eyes_white'), right = pos({ gazeX: 1 }, 'eyes_white');
    let max = 0;
    for (let i = 0; i < w.length; i += 2) {
      expect(left[i] - w[i]).toBe(0); expect(left[i + 1] - w[i + 1]).toBe(0);
      const d = Math.hypot(right[i] - w[i], right[i + 1] - w[i + 1]); max = Math.max(max, d);
      if (w[i] < 1150 || w[i] > 1240) expect(d, `x ${w[i]}`).toBe(0);
    }
    expect(max).toBeGreaterThan(2.9); expect(max).toBeLessThan(3.3);
    // looking ahead nothing of it is left when the jito eyes cut in
    expect([...pos({ gazeX: 1, 'exp:jito': 0.5 }, 'eyes_white')]).toEqual([...w]);
  });

  it('wings shine 5–20 %: with the breath, more with the voice, off at wingGlow 0, and move with the wing', () => {
    const d = start(6), o = () => op(d.out, glow).wing_left_glow;
    let lo = 1, hi = 0, talk = 0, jump = 0, last = -1;
    for (let i = 0; i < 480; i++) { d.step(1 / 60); lo = Math.min(lo, o()); hi = Math.max(hi, o()); expect(d.out.voice).toBe(0); }
    expect(lo).toBeGreaterThanOrEqual(0.05); expect(hi).toBeLessThan(0.13); expect(hi - lo).toBeGreaterThan(0.04);
    d.speak(track());
    for (let i = 0; i < 400; i++) { d.step(1 / 60); talk = Math.max(talk, o()); if (last >= 0) jump = Math.max(jump, Math.abs(o() - last)); last = o(); }
    expect(talk).toBeGreaterThan(hi + 0.02); expect(talk).toBeLessThanOrEqual(0.2001); expect(jump).toBeLessThan(0.012); // no flicker
    expect(d.out.voice).toBeLessThan(0.01);
    expect(op({ breath: 1, voice: 1, wingGlow: 0 }, glow)).toEqual({ wing_left_glow: 0, wing_right_glow: 0 });
    for (const s of ['left', 'right']) expect(rig.parts.find(p => p.id === `wing_${s}_glow`)!.deformer).toBe(rig.parts.find(p => p.id === `wing_${s}`)!.deformer);
  });

  it('shade and blush lie on the face, under the eyes, and are not there at rest', () => {
    const o = op({}, ev), z = (id: string) => rig.parts.find(p => p.id === id)!.zIndex;
    for (const id of ['face_gloom', 'blush_strong']) {
      expect(o[id]).toBe(0); expect(rig.parts.find(p => p.id === id)!.deformer).toBe('face_group');
      expect(z(id)).toBeGreaterThan(z('face_base')); expect(z(id)).toBeLessThan(z('hair_side'));
    }
    expect(op({ 'exp:gloom': 1 }, ev).face_gloom).toBeCloseTo(0.6); expect(op({ blush: 1 }, ev).blush_strong).toBeCloseTo(1);
  });

  it('blend modes: on the light and the shade only, kept by export and import, a bad one refused, none in tenshi', () => {
    expect(Object.fromEntries(rig.parts.filter(p => p.blend).map(p => [p.id, p.blend]))).toEqual({ wing_left_glow: 'add', wing_right_glow: 'add', face_gloom: 'multiply' });
    const text = serializeRig(rig);
    expect(parseRig(text).parts.find(p => p.id === 'face_gloom')!.blend).toBe('multiply');
    expect(() => parseRig(text.replace(/"blend":\s*"multiply"/, '"blend":"screen"'))).toThrow(/blend/);
    expect(buildAutoRig(J('models/tenshi/spec/parts.json'), J('models/tenshi/build/manifest.json')).parts.some(p => 'blend' in p)).toBe(false);
  });
});
