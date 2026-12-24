// tear-sweat (12/23): teary eyes, sweat over any expression, smirk and flat in the idle.
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildAutoRig } from '../src/engine/autorig';
import { meshRest, RigEvaluator } from '../src/engine/deform';
import { LipTrack } from '../src/engine/lipsync';
import { MotionDriver } from '../src/engine/motion';
import { defaultParams, type Params } from '../src/engine/params';
import { parseCues, sweatAt } from '../src/engine/talk';

const J = (p: string) => JSON.parse(readFileSync(p, 'utf8'));
const ready = existsSync('models/flandre/build/manifest.json');

describe.skipIf(!ready)('flandre tear-sweat', () => {
  const rig = ready ? buildAutoRig(J('models/flandre/spec/parts.json'), J('models/flandre/build/manifest.json')) : (null as never);
  const ev = ready ? new RigEvaluator(rig) : (null as never);
  const face = ready ? new RigEvaluator({ ...rig, parts: rig.parts.filter(p => /^(eyes|brows|mouth|sweat)/.test(p.id)) }) : (null as never);
  // opacities alone, without moving any mesh
  const light = ready ? new RigEvaluator({ ...rig, deformers: [], parts: rig.parts.filter(p => /^(eyes|brows|mouth|sweat)/.test(p.id)).map(p => ({ ...p, deformer: null, mesh: { cols: 1, rows: 1 }, keyforms: p.keyforms.map(k => ({ ...k, forms: k.forms.map(f => (f.opacity === undefined ? {} : { opacity: f.opacity })) })) })) }) : (null as never);
  const op = (p: Params): Record<string, number> => Object.fromEntries(light.evaluate({ ...defaultParams(), ...p }).map(f => [f.part.id, f.part.visible === false ? 0 : f.opacity]));
  const start = (seed: number) => { const d = new MotionDriver(seed); d.applyRigConfig(rig); d.reset(seed); return d; };
  const shown = (o: Record<string, number>, re: RegExp) => Object.keys(o).filter(id => re.test(id) && o[id] > 0.001).sort();
  const part = (id: string) => rig.parts.find(p => p.id === id)!;
  const EYES = /^eyes_(lash|half|closed|jito|smile|teary)$/, BROWS = /^brows/, MOUTH = /^mouth/;
  const track = (s = 2.5) => { const vol = Array(s * 100).fill(0.9); return new LipTrack({ version: 1, rate: 100, vowels: 'aiueo', vol, w: vol.map(() => [1, 0, 0, 0, 0]) }); };

  it('teary: the presets end on the teary eyes, with the brows and mouths there already were', () => {
    const d = start(3); d.toggles = { ...d.toggles, blink: false };
    for (const [id, brows] of [['teary', 'brows'], ['teary_worried', 'brows_worried']]) {
      d.expression = id; for (let i = 0; i < 120; i++) d.step(1 / 60);
      const o = op(d.out); expect([shown(o, EYES), shown(o, BROWS), shown(o, MOUTH)]).toEqual([['eyes_teary'], [brows], ['mouth']]);
      expect(o.eyes_white).toBe(0); // and with it the iris and the lights clipped to it
    }
    for (const [q, brows, mouth] of [[{ 'exp:angry': 1 }, 'brows_angry', 'mouth'], [{ 'exp:flat': 1 }, 'brows', 'mouth_flat'], [{ 'exp:smirk': 1 }, 'brows', 'mouth_smirk']] as const) {
      const o = op({ 'exp:teary': 1, ...q }); expect([shown(o, EYES), shown(o, BROWS), shown(o, MOUTH)]).toEqual([['eyes_teary'], [brows], [mouth]]);
    }
  });

  it('teary: placed like the jito eyes, on the eyes it replaces, moving with the same warp', () => {
    const box = (id: string) => { const [x, y, w, h] = J('models/flandre/build/manifest.json').parts[id].rect; return [x, y, x + w, y + h]; };
    const off = (id: string) => Math.max(...box(id).map((v, i) => Math.abs(v - box('eyes')[i])));
    expect(off('eyes_teary')).toBeLessThanOrEqual(6); expect(off('eyes_teary')).toBeLessThanOrEqual(off('eyes_jito'));
    expect(part('eyes_teary').deformer).toBe(part('eyes_jito').deformer);
  });

  it('teary: every change to and from it keeps eyes, brows and mouth covered, blinks included', () => {
    const others = [null, 'teary', 'teary_worried', 'smile', 'jito', 'jito_worried', 'worried', 'angry', 'smirk', 'flat'], d = start(5);
    const cover = (o: Record<string, number>, re: RegExp) => 1 - Object.keys(o).filter(k => re.test(k)).reduce((s, k) => s * (1 - o[k]), 1);
    let n = 0;
    for (const a of ['teary', 'teary_worried']) for (const b of others) for (const [id, frames] of [[a, 34], [b, 34]] as const) for (let i = 0; i < frames; i++) {
      d.expression = id; if (++n % 47 === 0) d.blink();
      const o = op(d.step(1 / 60)); for (const re of [EYES, BROWS, MOUTH]) expect(cover(o, re), `${a} ↔ ${b} ${re}`).toBeGreaterThan(0.95);
    }
  });

  it('teary: a blink closes over it through the half eyes and comes back; jito wins when both are on; never two pairs of eyes', () => {
    const at = (e: number, q: Params = {}) => shown(op({ 'exp:teary': 1, eyeLOpen: e, eyeROpen: e, ...q }), EYES);
    expect([1, 0.8, 0.6, 0.4, 0.3, 0].map(e => at(e))).toEqual([['eyes_teary'], ['eyes_teary'], ['eyes_half'], ['eyes_half'], ['eyes_closed'], ['eyes_closed']]);
    expect(at(1, { eyeSmile: 1 })).toEqual(['eyes_smile']); expect(at(1, { 'exp:jito': 1 })).toEqual(['eyes_jito']);
    for (const t of [0, 0.4, 0.6, 1]) for (const j of [0, 0.4, 0.6, 1]) for (const s of [0, 0.2, 0.5, 1]) for (const e of [0, 0.3, 0.5, 0.8, 1])
      expect(shown(op({ 'exp:teary': t, 'exp:jito': j, eyeSmile: s, eyeLOpen: e, eyeROpen: e }), EYES), `${t} ${j} ${s} ${e}`).toHaveLength(1);
  });

  it('teary: the iris is back in the middle when the teary eyes cut in, and gazes as before without them', () => {
    const at = (p: Params) => [...face.evaluate({ ...defaultParams(), ...p }).find(f => f.part.id === 'eyes_iris')!.positions], r = [...meshRest(part('eyes_iris'))];
    expect(Math.max(...at({ gazeX: 1, gazeY: 1, 'exp:teary': 0.5 }).map((v, i) => Math.abs(v - r[i])))).toBeLessThan(1e-4);
    expect(at({ gazeX: -1 })[0] - r[0]).toBeCloseTo(-8, 3); expect(at({ gazeX: 1, 'exp:teary': 0.25 })[0] - r[0]).toBeCloseTo(4, 3);
  });

  it('teary: stays while she speaks, the mouth is the voice\'s', () => {
    const d = start(2); d.toggles = { ...d.toggles, blink: false }; d.speak(track(), { cues: [{ t: 0.3, expression: 'teary_worried' }] });
    for (let i = 0; i < 140; i++) { const o = op(d.step(1 / 60)); if (i > 60) { expect(shown(o, EYES)).toEqual(['eyes_teary']); expect(shown(o, MOUTH)).toEqual(['mouth_open']); } }
  });

  it('sweat: over all the hair, under the hat, exactly with the face', () => {
    for (const id of ['sweat_big', 'sweat_small']) {
      expect(part(id).deformer).toBe('face_group'); expect(part(id).zIndex).toBeLessThan(part('hat').zIndex); expect(part(id).clipTo).toBeNull();
      for (const p of rig.parts) if (/^(bangs|hair_|eyes|brows|mouth|face)/.test(p.id)) expect(part(id).zIndex, p.id).toBeGreaterThan(p.zIndex);
    }
    expect(op({})).toMatchObject({ sweat_big: 0, sweat_small: 0 });
    expect(op({ sweatBig: 1 })).toMatchObject({ sweat_big: 1, sweat_small: 0 }); expect(op({ sweatSmall: 1 })).toMatchObject({ sweat_big: 0, sweat_small: 1 });
  });

  it('sweat: changes nothing else, in every expression and pose', () => {
    const L = rig.paramLimits!;
    for (const [i, e] of Object.values(rig.expressions!).entries()) {
      const p = { ...defaultParams(), ...e.p, angleX: L.angleX[i % 2], angleY: L.angleY[(i >> 1) % 2], angleZ: L.angleZ[(i >> 2) % 2], bodyAngleZ: 5 };
      const dry = ev.evaluate(p).map(f => [f.part.id, f.opacity, f.positions.slice()] as const), wet = ev.evaluate({ ...p, sweatBig: 1, sweatSmall: 1 });
      dry.forEach(([id, o, q], k) => { if (id.startsWith('sweat')) return expect(wet[k].opacity).toBe(1); expect(wet[k].opacity).toBe(o); expect(Buffer.from(wet[k].positions.buffer, wet[k].positions.byteOffset, wet[k].positions.byteLength).equals(Buffer.from(q.buffer, q.byteOffset, q.byteLength)), id).toBe(true); });
    }
  });

  it('sweat: on the driver it fades in and out and the rest, idle faces included, runs on unchanged', () => {
    const a = start(8), b = start(8); let step = 0, last = 0;
    for (let i = 0; i < 60 * 60; i++) {
      if (i === 300) b.sweat = 'both'; if (i === 2400) b.sweat = 'small'; if (i === 3000) b.sweat = null;
      const p = { ...a.step(1 / 60) }, q = { ...b.step(1 / 60) };
      step = Math.max(step, Math.abs(q.sweatBig - last)); last = q.sweatBig;
      if (i === 330) expect([q.sweatBig, q.sweatSmall]).toEqual([1, 1]); if (i === 2430) expect([q.sweatBig, q.sweatSmall]).toEqual([0, 1]); if (i === 3030) expect([q.sweatBig, q.sweatSmall]).toEqual([0, 0]);
      expect([p.sweatBig, p.sweatSmall]).toEqual([0, 0]);
      expect({ ...q, sweatBig: 0, sweatSmall: 0 }).toEqual(p);
    }
    expect(step).toBeLessThan(0.13); // no pop
  });

  it('cues: sweat beside or without expressions, old files as before, bad halves dropped alone', () => {
    const known = { smile: 1, jito: 1 };
    const r = parseCues([{ t: 3, sweat: 'off' }, { t: 1.2, sweat: 'big' }, { t: 1, expression: 'jito' }, { t: 2, expression: 'smile', sweat: 'small' }, { t: 2.5, sweat: 'both' }], known);
    expect(r).toEqual({ cues: [{ t: 1, expression: 'jito' }, { t: 2, expression: 'smile' }], sweat: [{ t: 1.2, sweat: 'big' }, { t: 2, sweat: 'small' }, { t: 2.5, sweat: 'both' }, { t: 3, sweat: null }], warnings: [] });
    expect([0, 1.2, 2.1, 2.6, 9].map(t => sweatAt(r.sweat, t))).toEqual([undefined, 'big', 'small', 'both', null]);
    const bad = parseCues([{ t: 1, sweat: 'huge' }, { t: 2, sweat: 'big', expression: 'zzz' }, { t: 3, sweat: 5, expression: 'smile' }, { sweat: 'big' }, { t: 4 }, { t: 5, sweat: 'constructor' }], known);
    expect(bad).toMatchObject({ cues: [{ t: 3, expression: 'smile' }], sweat: [{ t: 2, sweat: 'big' }] }); expect(bad.warnings).toHaveLength(6);
    expect(parseCues([{ t: 0, expression: 'smile' }], known)).toEqual({ cues: [{ t: 0, expression: 'smile' }], sweat: [], warnings: [] });
  });

  it('cues: sweat alone comes and goes in mid-speech, the idle keeps its faces; afterwards the button counts again', () => {
    const a = start(4), b = start(4), T = 40; let faces = 0;
    a.speak(track(T)); b.speak(track(T), parseCues([{ t: 5, sweat: 'big' }, { t: 9, sweat: 'off' }, { t: 20, sweat: 'small' }], rig.expressions!)); b.sweat = null;
    for (let i = 1; i <= T * 60; i++) {
      const p = { ...a.step(1 / 60) }, q = { ...b.step(1 / 60) }, s = i / 60;
      expect({ ...q, sweatBig: 0, sweatSmall: 0 }).toEqual(p); if ((b as any).calm.face) faces++;
      expect(q.sweatBig, `${s}`).toBe(s > 5.3 && s < 8.95 ? 1 : s < 4.95 || s > 9.45 ? 0 : q.sweatBig); if (s > 20.3 && s < T - 0.1) expect(q.sweatSmall).toBe(1);
    }
    expect(faces).toBeGreaterThan(60);
    for (let i = 0; i < 60; i++) b.step(1 / 60); expect([b.speaking, b.out.sweatSmall]).toEqual([false, 0]);
    b.sweat = 'big'; b.speak(track(4), { sweat: [{ t: 2, sweat: null }] });
    for (let i = 0; i < 100; i++) b.step(1 / 60); expect(b.out.sweatBig).toBe(1); // before the first cue
    for (let i = 0; i < 60; i++) b.step(1 / 60); expect(b.out.sweatBig).toBe(0);
    for (let i = 0; i < 180; i++) b.step(1 / 60); expect(b.out.sweatBig).toBe(1);
  });

  it('cues: with expressions, both run on their own', () => {
    const d = start(6); d.speak(track(8), parseCues([{ t: 1, expression: 'jito' }, { t: 2, sweat: 'big' }, { t: 4, expression: 'neutral' }, { t: 6, sweat: 'off' }], rig.expressions!));
    const at: number[][] = []; for (let i = 1; i <= 8 * 60; i++) { const p = d.step(1 / 60); if (i % 60 === 59) at.push([Math.round(p['exp:jito']), p.sweatBig]); }
    expect(at).toEqual([[0, 0], [1, 0], [1, 1], [1, 1], [0, 1], [0, 1], [0, 0], [0, 0]]);
  });

  it('idle: smirk and flat are in, the heavy ones, the tears and the sweat never', () => {
    const list = rig.idle!.faces!.list, sum = list.reduce((s, f) => s + f.weight, 0);
    expect(list.map(f => f.expression).sort()).toEqual(['brow_down', 'brow_up', 'flat', 'jito', 'jito_worried', 'smile', 'smirk', 'worried']);
    expect(Math.max(...list.map(f => f.weight))).toBe(list.find(f => f.expression === 'smile')!.weight); expect(list.find(f => f.expression === 'smile')!.weight / sum).toBeGreaterThan(0.25);
    for (const f of list) for (const g of f.with ?? []) expect(rig.motions![g], g).toBeDefined();
    const d = start(9);
    for (let i = 0; i < 60 * 300; i++) { const p = d.step(1 / 60); expect(p['exp:angry'] + p['exp:void'] + p['exp:gloom'] + p['exp:teary'] + p.sweatBig + p.sweatSmall).toBe(0); }
  });
});
