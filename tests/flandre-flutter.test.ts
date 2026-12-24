// flutter (12/23): the wings alone flap, from the button and to some of the idle's smiles.
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildAutoRig } from '../src/engine/autorig';
import { RigEvaluator } from '../src/engine/deform';
import { LipTrack } from '../src/engine/lipsync';
import { MotionDriver } from '../src/engine/motion';
import { defaultParams, type Params } from '../src/engine/params';
import { createPortableRig, parseRig, serializeRig, validateRig } from '../src/engine/rig-io';
import type { LayeredRig } from '../src/engine/rig-types';

const J = (p: string) => JSON.parse(readFileSync(p, 'utf8'));
const ready = existsSync('models/flandre/build/manifest.json');

describe.skipIf(!ready)('flandre flutter', () => {
  const rig = ready ? buildAutoRig(J('models/flandre/spec/parts.json'), J('models/flandre/build/manifest.json')) : (null as never);
  const start = (seed: number, r: LayeredRig = rig) => { const d = new MotionDriver(seed); d.applyRigConfig(r); d.reset(seed); return d; };
  const calm = (d: MotionDriver) => (d as unknown as { calm: { face: string | null; accent: { id: string } | null } }).calm;
  const still = (p: Params) => ({ ...p, wingFlap: 0 });
  const range = (v: number[]) => Math.max(...v) - Math.min(...v);
  const ev = ready ? new RigEvaluator(rig) : (null as never);
  /** Angle of a wing in the picture, degrees: the line between two points 500 px apart on it. */
  const wing = (p: Params, side: 'L' | 'R') => { ev.evaluate(p); const id = side === 'L' ? 'wing_left_rot' : 'wing_right_rot', x = side === 'L' ? 700 : 1780, a = ev.mapPoint(id, x, 700), b = ev.mapPoint(id, x + (side === 'L' ? -500 : 500), 700); return (Math.atan2(b[1] - a[1], Math.abs(b[0] - a[0])) * 180) / Math.PI; };

  it('is a clip of this rig that drives the wings and nothing else: three beats in 1.5–2 s, from rest to rest', () => {
    const m = rig.motions!.flutter; expect(m.label).toBe('はねぱた'); expect(m.idle).toBeFalsy(); // = a button in the main row
    expect(new MotionDriver(1).motions.flutter).toBeUndefined(); // not tenshi's
    expect(Object.keys(m.tracks)).toEqual(['wingFlap']); expect(m.duration).toBeGreaterThanOrEqual(1.5); expect(m.duration).toBeLessThanOrEqual(2);
    const k = m.tracks.wingFlap; expect(k[0]).toEqual([0, 0]); expect(k.at(-1)).toEqual([m.duration, 0]); expect(k.filter(([, v]) => v > 0.5)).toHaveLength(3);
  });

  it('the body stays where it is: every other parameter and every vertex but the wings\' are those of a motion that does nothing', () => {
    const none = { ...rig, motions: { ...rig.motions!, flutter: { ...rig.motions!.flutter, tracks: {} } } };
    for (const seed of [2, 5]) {
      const a = start(seed), b = start(seed, none); for (let i = 0; i < 300; i++) { a.step(1 / 60); b.step(1 / 60); }
      a.playMotion('flutter'); b.playMotion('flutter'); let top = 0;
      for (let i = 0; i < 180; i++) {
        const p = { ...a.step(1 / 60) }, q = { ...b.step(1 / 60) };
        expect(still(p)).toEqual(q); expect(p.bodyY).toBe(0); top = Math.max(top, p.wingFlap);
        if (i % 12) continue;
        const P = ev.evaluate(p).map(f => Float32Array.from(f.positions));
        ev.evaluate(q).forEach((f, k) => { if (!/^wing_/.test(f.part.id)) for (let v = 0; v < P[k].length; v++) if (P[k][v] !== f.positions[v]) throw new Error(`${f.part.id} moved`); });
      }
      expect(top).toBeGreaterThan(0.98); expect(a.out.wingFlap).toBe(0);
    }
  });

  it('swings both wings alike, about as far as a hop does, without a jump', () => {
    const run = (id: string) => { const d = start(3); d.toggles = { ...d.toggles, breath: false, head: false }; for (let i = 0; i < 120; i++) d.step(1 / 60); d.playMotion(id); const v: [number, number][] = []; for (let i = 0; i < 150; i++) { const p = d.step(1 / 60); v.push([wing(p, 'L'), wing(p, 'R')]); } return v; };
    const f = run('flutter'), h = run('hop');
    for (const k of [0, 1]) {
      const a = range(f.map(v => v[k])), b = range(h.map(v => v[k])); expect(a / b, `${a} : ${b}`).toBeGreaterThan(0.8); expect(a / b, `${a} : ${b}`).toBeLessThan(1.35);
    }
    for (const v of f) expect(Math.abs(v[0] - v[1])).toBeLessThan(1);
    const up = wing({ ...defaultParams(), wingFlap: 1 }, 'L'), rest = wing(defaultParams(), 'L');
    expect(rest - up).toBeCloseTo(10, 1); expect(rig.motions!.flutter.tracks.wingFlap[1][1]).toBe(1); // + is up (y points down), and up it goes first
  });

  it('idle: goes with about three smiles in ten, with nothing else, and leaves the rest of the idle as it was', () => {
    const list = rig.idle!.faces!.list, bare = { ...rig, idle: { ...rig.idle!, faces: { ...rig.idle!.faces!, list: list.map(({ accent: _a, ...f }) => f) } } };
    expect(list.filter(f => f.accent).map(f => f.expression)).toEqual(['smile']);
    let seen = 0;
    for (const seed of [1, 2]) {
      const a = start(seed), b = start(seed, bare);
      for (let i = 0; i < 30 * 240; i++) {
        const p = a.step(1 / 30), q = b.step(1 / 30); seen = Math.max(seen, p.wingFlap);
        for (const k in q) if (k !== 'wingFlap' && p[k] !== q[k]) throw new Error(`${k} differs at ${i / 30} s`);
        if (q.wingFlap !== 0) throw new Error('flutter without accent');
      }
    }
    expect(seen).toBeGreaterThan(0.95);
    let smiles = 0, flutters = 0; const T = 600;
    for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
      const a = start(seed); a.toggles = { ...a.toggles, physics: false }; let face: string | null = null, on = false;
      for (let i = 0; i < 20 * T; i++) {
        a.step(1 / 20); const c = calm(a);
        if (c.face !== face) { if (c.face === 'smile') smiles++; face = c.face; }
        if (c.accent && !on) { flutters++; expect(c.face).toBe('smile'); } on = !!c.accent;
      }
    }
    expect(flutters / smiles, `${flutters} of ${smiles}`).toBeGreaterThan(0.2); expect(flutters / smiles, `${flutters} of ${smiles}`).toBeLessThan(0.4);
    expect(flutters / ((8 * T) / 60)).toBeLessThan(1); // a minute
  }, 20000);

  it('never while she speaks; stops softly when a voice, the pointer or a chosen expression takes over', () => {
    const always = { ...rig, idle: { ...rig.idle!, faces: { ...rig.idle!.faces!, list: rig.idle!.faces!.list.map(f => (f.accent ? { ...f, accent: { ...f.accent, chance: 1 } } : f)) } } };
    const voice = (s: number) => { const vol = Array(s * 100).fill(0.8); return new LipTrack({ version: 1, rate: 100, vowels: 'aiueo', vol, w: vol.map(() => [1, 0, 0, 0, 0]) }); };
    const d = start(4, always); d.speak(voice(240)); let smiled = 0;
    for (let i = 0; i < 60 * 239; i++) { const p = d.step(1 / 60); if (calm(d).face === 'smile') smiled++; if (p.wingFlap !== 0) throw new Error('flutter while speaking'); }
    expect(smiled).toBeGreaterThan(300);
    for (const take of [(e: MotionDriver) => e.speak(voice(5)), (e: MotionDriver) => e.setPointer(0.3, 0, true), (e: MotionDriver) => { e.expression = 'angry'; }]) {
      const e = start(4, always); let i = 0; while (!(calm(e).accent && Math.abs(e.out.wingFlap) > 0.8) && i++ < 60 * 300) e.step(1 / 60);
      expect(Math.abs(e.out.wingFlap)).toBeGreaterThan(0.8); take(e); let last = e.out.wingFlap, step = 0;
      for (let k = 0; k < 20; k++) { const v = e.step(1 / 60).wingFlap; step = Math.max(step, Math.abs(v - last)); last = v; }
      expect(last).toBe(0); expect(step).toBeLessThan(0.2);
    }
  });

  it('survives export and import; malformed accents are refused', () => {
    const out = parseRig(serializeRig(createPortableRig(rig))); expect(out.idle).toEqual(rig.idle); expect(out.motions!.flutter).toEqual(rig.motions!.flutter);
    for (const accent of [{ motion: 3, chance: 0.3 }, { motion: 'flutter', chance: 2 }, { motion: 'flutter' }, null])
      expect(() => validateRig({ ...createPortableRig(rig), idle: { ...rig.idle, faces: { every: [8, 14], list: [{ expression: 'smile', weight: 1, hold: [3, 4], accent }] } } as never })).toThrow(/idle/);
  });
});
