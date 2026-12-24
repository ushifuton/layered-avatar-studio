// flandre (swap model) auto rig: structure, rest pose, eye/mouth swaps, physics wiring and fold-free
// deformation over the head / body ranges. Skipped when the model has not been packed.
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { buildAutoRig, type PartsSpec } from '../src/engine/autorig';
import { RigEvaluator, meshRest, type PartFrame } from '../src/engine/deform';
import { defaultParams, PARAMS, type Params } from '../src/engine/params';
import { EXPRESSIONS, MotionDriver, softLimit, softLimitInput } from '../src/engine/motion';
import { createPortableRig, parseRig, serializeRig, validateRig } from '../src/engine/rig-io';
import { LipTrack, VOWEL_SHAPES, parseVowelTimeline } from '../src/engine/lipsync';
import { SWAP_CHAINS, isSwapModel } from '../src/engine/autorig-swap';
import { parseCues } from '../src/engine/talk';
import { PNG } from 'pngjs';

vi.setConfig({ testTimeout: 20_000 }); // the longest ones step many minutes of idle: 4.5–6 s here, over the default 5 s on a busy PC

const SPEC = 'models/flandre/spec/parts.json', MAN = 'models/flandre/build/manifest.json';
const ready = existsSync(SPEC) && existsSync(MAN);

describe.skipIf(!ready)('flandre swap rig', () => {
  const spec = ready ? JSON.parse(readFileSync(SPEC, 'utf8')) as PartsSpec : null!;
  const man = ready ? JSON.parse(readFileSync(MAN, 'utf8')) : null!;
  const rig = ready ? buildAutoRig(spec, man) : null!;
  const ev = new RigEvaluator(rig);
  const frames = (p: Params) => ev.evaluate({ ...defaultParams(), ...p });
  // the open eye is drawn as eyes_white + eyes_iris + eyes_lash (face-fix); `eyes` stands for that stack
  const op = (p: Params) => {
    const o: Record<string, number> = Object.fromEntries(frames(p).map(f => [f.part.id, f.part.visible === false ? 0 : f.opacity]));
    if ('eyes_lash' in o) o.eyes = Math.min(o.eyes_lash, o.eyes_white);
    return o;
  };

  // same opacities for eyes, brows and mouth only: cheap enough to check every frame of a long run
  const evFace = new RigEvaluator(ready ? { ...rig, parts: rig.parts.filter(p => /^(eyes|brows|mouth)/.test(p.id)) } : rig);
  const opFace = (p: Params) => Object.fromEntries(evFace.evaluate({ ...defaultParams(), ...p }).map(f => [f.part.id, f.part.visible === false ? 0 : f.opacity])) as Record<string, number>;

  it('is detected as a swap model and every packed part is in the rig', () => {
    expect(isSwapModel(spec)).toBe(true);
    expect(rig.parts.map(p => p.id).sort()).toEqual(Object.keys(man.parts).sort());
    expect(rig.physics?.chains.map(c => c.id)).toEqual(SWAP_CHAINS.map(c => c.id));
  });

  it('every physics output it drives is a known parameter', () => {
    const ids = new Set(PARAMS.map(p => p.id));
    for (const c of SWAP_CHAINS) for (let k = 1; k <= c.segments; k++) expect(ids.has(`${c.id}#${k}`), `${c.id}#${k}`).toBe(true);
  });

  it('rest pose = the packed images exactly (no vertex moves, only default layers shown)', () => {
    let max = 0;
    for (const f of frames({})) {
      // hidden layers (turn keyforms, expression variants) may sit anywhere; what is shown must not move
      if (f.part.visible === false || f.opacity === 0) continue;
      const r = meshRest(f.part);
      for (let i = 0; i < r.length; i++) max = Math.max(max, Math.abs(f.positions[i] - r[i]));
    }
    expect(max).toBe(0);
    const o = op({});
    expect(o.eyes).toBe(1); expect(o.eyes_half).toBe(0); expect(o.eyes_closed).toBe(0);
    expect(o.mouth).toBe(1); expect(o.mouth_open).toBe(0);
  });

  it('blink: one eye image is always fully opaque on the way from open to closed', () => {
    for (let i = 0; i <= 200; i++) {
      const v = (1.25 * i) / 200;
      const o = op({ eyeLOpen: v, eyeROpen: v });
      // the topmost opaque one may change, but the stack never becomes see-through
      expect(Math.max(o.eyes, o.eyes_half, o.eyes_closed), `open ${v.toFixed(3)}`).toBeGreaterThanOrEqual(0.99);
    }
    // … and at 30 / 60 fps no frame of a blink shows two eye images at once
    for (const hz of [30, 60]) {
      const d = new MotionDriver(8); d.applyRigConfig(rig); d.reset(8);
      let twice = 0;
      for (let i = 0; i < 40 * hz; i++) { const p = d.step(1 / hz); if (p.eyeLOpen === 1) continue; const o = op(p); if ([o.eyes, o.eyes_half, o.eyes_closed].filter(v => v > 0.02).length > 1) twice++; }
      expect(twice, `${hz} fps`).toBe(0);
    }
    const shut = op({ eyeLOpen: 0, eyeROpen: 0 });
    expect(shut.eyes_closed).toBeCloseTo(1); expect(shut.eyes).toBeCloseTo(0); expect(shut.eyes_half).toBeCloseTo(0);
    const half = op({ eyeLOpen: 0.45, eyeROpen: 0.45 });
    expect(half.eyes_half).toBeCloseTo(1); expect(half.eyes).toBeCloseTo(0);
    const smile = op({ eyeSmile: 1 });
    expect(smile.eyes_smile).toBeCloseTo(1); expect(smile.eyes_closed).toBeCloseTo(0); expect(smile.eyes).toBeCloseTo(0);
  });

  describe('head-turn keyforms (rig2)', () => {
    const HEAD = ['hair_back', 'face_base', 'hair_side', 'eyes', 'brows', 'mouth', 'bangs', 'hat'];

    it('registers 16 hidden turn layers, z just above their frontal layer', () => {
      const turn = spec.parts.filter(p => p.role === 'turn_key');
      expect(turn.length).toBe(16);
      for (const p of turn) {
        const f = spec.parts.find(q => q.id === p.id.replace(/_t[LR]$/, ''))!;
        expect(p.zIndex).toBe((f.zIndex ?? 0) + 1);
        expect(p.defaultVisible).toBe(false);
      }
      const o = op({});
      for (const p of turn) expect(o[p.id], p.id).toBe(0);
    });

    it('never see-through: frontal or turned layer is opaque at every angleX', () => {
      for (let i = 0; i <= 120; i++) {
        const a = -30 + i / 2;
        const o = op({ angleX: a });
        for (const id of HEAD) {
          const t = a < 0 ? o[`${id}_tL`] : o[`${id}_tR`];
          expect(Math.max(o[id], t), `${id} @ angleX ${a}`).toBeGreaterThanOrEqual(0.99);
          // the side that is not turned to stays hidden
          expect(a < 0 ? o[`${id}_tR`] : o[`${id}_tL`]).toBe(0);
        }
      }
      const right = op({ angleX: 30 }), left = op({ angleX: -30 });
      for (const id of HEAD) {
        expect(right[id]).toBe(0); expect(right[`${id}_tR`]).toBeCloseTo(1);
        expect(left[id]).toBe(0); expect(left[`${id}_tL`]).toBeCloseTo(1);
      }
    });

    it('the frontal and the turned layer meet in the middle (warped towards each other)', () => {
      // alpha-weighted centre of the eye images, mapped through each layer's deformer chain
      const centre = (id: string) => {
        const png = PNG.sync.read(readFileSync(`models/flandre/build/${man.parts[id].file.replace(/^build\//, '')}`));
        const [rx, ry] = man.parts[id].rect;
        let sx = 0, sy = 0, sa = 0;
        for (let y = 0; y < png.height; y++) for (let x = 0; x < png.width; x++) {
          const a = png.data[(y * png.width + x) * 4 + 3];
          if (a > 128) { sx += x; sy += y; sa++; }
        }
        return [rx + sx / sa, ry + sy / sa] as const;
      };
      const dist = (a: number, id1: string, id2: string) => {
        ev.evaluate({ ...defaultParams(), angleX: a });
        const d1 = rig.parts.find(p => p.id === id1)!.deformer!, d2 = rig.parts.find(p => p.id === id2)!.deformer!;
        const c1 = centre(id1), c2 = centre(id2);
        const p1 = ev.mapPoint(d1, c1[0], c1[1]), p2 = ev.mapPoint(d2, c2[0], c2[1]);
        return Math.hypot(p1[0] - p2[0], p1[1] - p2[1]);
      };
      // undeformed, the drawings disagree by tens of px (that is the turn); mid-fade they must agree
      const restGapR = Math.hypot(centre('eyes')[0] - centre('eyes_tR')[0], centre('eyes')[1] - centre('eyes_tR')[1]);
      expect(restGapR).toBeGreaterThan(30);
      for (const [a, t] of [[12, 'eyes_tR'], [-12, 'eyes_tL']] as const) expect(dist(a, 'eyes', t), `${t} @ ${a}`).toBeLessThan(restGapR * 0.35);
    });

    it('expressions while turned: the frontal variants take over from the neutral turned eyes / mouth', () => {
      const shut = op({ angleX: 30, eyeLOpen: 0, eyeROpen: 0 });
      expect(shut.eyes_tR).toBeCloseTo(0); expect(shut.eyes_closed).toBeCloseTo(1);
      const open = op({ angleX: -30, mouthOpen: 1 });
      expect(open.mouth_tL).toBeCloseTo(0); expect(open.mouth_open).toBeCloseTo(1);
      for (let i = 0; i <= 50; i++) {
        const v = (1.25 * i) / 50;
        const o = op({ angleX: 30, eyeLOpen: v, eyeROpen: v });
        expect(Math.max(o.eyes_tR, o.eyes_half, o.eyes_closed), `turned blink ${v}`).toBeGreaterThanOrEqual(0.99);
      }
    });
  });

  describe('face-fix (12/22): rigid head in the small range, iris-only gaze', () => {
    const HEAD = ['face_base', 'eyes_white', 'eyes_iris', 'eyes_lash', 'eyes_half', 'eyes_closed', 'brows', 'mouth', 'mouth_open', 'bangs', 'hat', 'hair_side', 'hair_back',
      'eyes_highlight', 'eyes_half_void', 'eyes_jito_void', 'mouth_flat', 'mouth_smirk', 'brows_angry', 'face_gloom', 'blush_strong', 'eyes_teary', 'sweat_big', 'sweat_small'];
    const defOf = (id: string) => rig.parts.find(p => p.id === id)!.deformer!;
    const L = ready ? rig.paramLimits! : {};
    const poses: Params[] = [];
    if (ready) for (const ax of [-10, -5, 0, 5, 10]) for (const ay of [L.angleY[0], 0, L.angleY[1]]) for (const az of [L.angleZ[0], 0, L.angleZ[1]]) poses.push({ angleX: ax, angleY: ay, angleZ: az, bodyAngleZ: ax / 2 });

    it('every head layer moves with the face: the same point goes to the same place in all of them', () => {
      let worst = 0;
      for (const pose of poses) {
        frames(pose);
        for (let x = 960; x <= 1500; x += 60) for (let y = 328; y <= 858; y += 53) {
          const f = ev.mapPoint(defOf('face_base'), x, y);
          for (const id of HEAD) { const q = ev.mapPoint(defOf(id), x, y); worst = Math.max(worst, Math.hypot(q[0] - f[0], q[1] - f[1])); }
        }
      }
      expect(worst).toBeLessThan(0.1); // px; accepted: 1–2
    });

    it('the face keeps its shape: distances inside the outline do not change', () => {
      // outline of the drawn face down to the chin tip, eyes and mouth
      const pts = [[1030, 688], [1045, 748], [1090, 798], [1150, 833], [1210, 853], [1270, 838], [1340, 803], [1400, 753], [1440, 688], [1124, 672], [1352, 660], [1247, 788]];
      let worst = 0;
      for (const pose of poses) {
        frames(pose);
        const q = pts.map(([x, y]) => ev.mapPoint(defOf('face_base'), x, y));
        for (let i = 0; i < pts.length; i++) for (let j = 0; j < i; j++) {
          const r0 = Math.hypot(pts[i][0] - pts[j][0], pts[i][1] - pts[j][1]);
          worst = Math.max(worst, Math.abs(Math.hypot(q[i][0] - q[j][0], q[i][1] - q[j][1]) / r0 - 1));
        }
      }
      expect(worst).toBeLessThan(0.002); // accepted: 0.01–0.02
    });

    it('the gaze moves the iris and its lights and nothing else', () => {
      const a = new Map(frames({}).map(f => [f.part.id, f.positions.slice()]));
      for (const f of frames({ gazeX: 1, gazeY: -1 })) {
        const r = a.get(f.part.id)!;
        let m = 0;
        for (let i = 0; i < r.length; i++) m = Math.max(m, Math.abs(f.positions[i] - r[i]));
        if (/^eyes_(iris|highlight)$/.test(f.part.id)) expect(m).toBeCloseTo(8, 3);
        else if (f.part.id === 'eyes_white') expect(m).toBeLessThan(3.01); // only its inner corner, see flandre-trio.test.ts
        else expect(m, f.part.id).toBe(0);
      }
      expect(rig.parts.find(p => p.id === 'eyes_iris')!.clipTo).toBe('eyes_white');
      expect(rig.parts.find(p => p.id === 'eyes')!.visible).toBe(false);
    });

    it('idling for 20 s, eyes and mouth stay put on the face', () => {
      const d = new MotionDriver(11);
      d.applyRigConfig(rig);
      d.toggles = { ...d.toggles, breath: true, head: true, blink: true, gaze: true, physics: true, pointer: false, autoIdle: false };
      const pt: Record<string, [number, number]> = { eyes_lash: [1238, 666], mouth: [1247, 788] };
      let worst = 0;
      for (let i = 0; i < 600; i++) {
        ev.evaluate(d.step(1 / 30));
        for (const [id, [x, y]] of Object.entries(pt)) {
          const f = ev.mapPoint(defOf('face_base'), x, y), q = ev.mapPoint(defOf(id), x, y);
          worst = Math.max(worst, Math.hypot(q[0] - f[0], q[1] - f[1]));
        }
      }
      expect(worst).toBeLessThan(0.05);
    });
  });

  describe('small-motion head limits (12/21)', () => {
    it('the rig carries the limits and they keep angleX below the turn-keyform swap', () => {
      const L = rig.paramLimits!;
      expect(L.angleX).toEqual([-10, 10]);
      // pitch is 6.75° at angleY ±30 → down 5° = −22.2, up 3° = +13.3; roll 11° at ±30 → 6° = ±16.4
      expect(L.angleY[0]).toBeCloseTo(-22.22, 1); expect(L.angleY[1]).toBeCloseTo(13.33, 1);
      expect(L.angleZ[1]).toBeCloseTo(16.36, 1);
      // with angleX ≤ 10 no turn layer ever shows
      const o = op({ angleX: 10 }), o2 = op({ angleX: -10 });
      for (const p of spec.parts.filter(q => q.role === 'turn_key')) { expect(o[p.id]).toBe(0); expect(o2[p.id]).toBe(0); }
    });

    it('no input source pushes the head past the limits (idle, drag, every motion, sliders)', () => {
      const d = new MotionDriver(3);
      d.applyRigConfig(rig);
      d.toggles = { ...d.toggles, breath: true, head: true, blink: true, gaze: true, physics: true, pointer: true, autoIdle: true };
      const L = rig.paramLimits!;
      const peak: Record<string, [number, number]> = { angleX: [0, 0], angleY: [0, 0], angleZ: [0, 0] };
      const track = (p: Record<string, number>) => { for (const k of Object.keys(peak)) { peak[k][0] = Math.min(peak[k][0], p[k]); peak[k][1] = Math.max(peak[k][1], p[k]); } };
      const dt = 1 / 60;
      for (let i = 0; i < 600; i++) { d.setPointer(Math.sin(i / 30), Math.cos(i / 41), true); track(d.step(dt)); }  // full drag
      d.clearPointer();
      for (const id of Object.keys(d.motions)) { d.playMotion(id); for (let i = 0; i < 360; i++) track(d.step(dt)); }
      d.overrides = { angleX: 30, angleY: -30, angleZ: 30 }; track(d.step(dt));
      d.overrides = { angleX: -30, angleY: 30, angleZ: -30 }; track(d.step(dt));
      for (const k of Object.keys(peak)) {
        expect(peak[k][0], `${k} min`).toBeGreaterThanOrEqual(L[k][0] - 1e-9);
        expect(peak[k][1], `${k} max`).toBeLessThanOrEqual(L[k][1] + 1e-9);
      }
    });

    it('a nod still reads (scaled into the range, not flattened against it)', () => {
      const d = new MotionDriver(5);
      d.applyRigConfig(rig);
      d.toggles = { ...d.toggles, breath: false, head: false, blink: false, gaze: false, physics: false, pointer: false, autoIdle: false };
      d.playMotion('nod');
      let lo = 0;
      for (let i = 0; i < 120; i++) lo = Math.min(lo, d.step(1 / 60).angleY);
      expect(lo).toBeLessThan(0.6 * rig.paramLimits!.angleY[0]); // reaches well into the downward range
    });

    it('tenshi has no limits (its driver path is unchanged)', () => {
      const t = buildAutoRig(JSON.parse(readFileSync('models/tenshi/spec/parts.json', 'utf8')), JSON.parse(readFileSync('models/tenshi/build/manifest.json', 'utf8')));
      expect(t.paramLimits).toBeUndefined();
    });
  });

  it('mouth: closed line swaps to the open mouth', () => {
    expect(op({ mouthOpen: 1 }).mouth).toBeCloseTo(0);
    expect(op({ mouthOpen: 1 }).mouth_open).toBeCloseTo(1);
    for (let i = 0; i <= 100; i++) {
      const o = op({ mouthOpen: i / 100 });
      expect(Math.max(o.mouth, o.mouth_open)).toBeGreaterThanOrEqual(0.99);
    }
  });

  function folds(fr: PartFrame[]) {
    let n = 0;
    for (const f of fr) {
      if (f.part.visible === false || f.opacity === 0) continue; // hidden layers are parked, not drawn
      const r = meshRest(f.part), P = f.positions, { cols, rows } = f.part.mesh;
      const area = (p: Float32Array, a: number, b: number, c: number) => (p[2 * b] - p[2 * a]) * (p[2 * c + 1] - p[2 * a + 1]) - (p[2 * c] - p[2 * a]) * (p[2 * b + 1] - p[2 * a + 1]);
      for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
        const a = j * (cols + 1) + i, b = a + 1, c = a + cols + 1, d = c + 1;
        for (const [x, y, z] of [[a, b, c], [b, d, c]]) { const r0 = area(r, x, y, z); if (r0 !== 0 && area(P, x, y, z) / r0 < 0) n++; }
      }
    }
    return n;
  }

  // neck-fix: the neck drawn on face_base stays with the torso; only the part right under the jaw gives
  describe('neck hold', () => {
    const shift = (p: Params, x: number, y: number) => {
      const f = frames(p).find(q => q.part.id === 'face_base')!;
      const r = meshRest(f.part), out = [0, 0]; let best = 1e9;
      for (let i = 0; i < r.length; i += 2) {
        const d = Math.hypot(r[i] - x, r[i + 1] - y);
        if (d < best) { best = d; out[0] = f.positions[i] - r[i]; out[1] = f.positions[i + 1] - r[i + 1]; }
      }
      return out;
    };
    // where the drawn neck meets the collar, from its upper corners down to the V tip
    const COLLAR = [[1160, 850], [1336, 850], [1164, 868], [1331, 868], [1171, 888], [1325, 888], [1179, 908], [1317, 908], [1210, 978], [1244, 1020]];

    it('does not slide sideways along the collar at the left / right limits, while the face travels 14 px', () => {
      for (const ax of [-10, 10]) {
        for (const [x, y] of COLLAR) expect(Math.abs(shift({ angleX: ax }, x, y)[0]), `${ax} @${x},${y}`).toBeLessThan(1.5);
        expect(shift({ angleX: ax }, 1240, 708)[0]).toBeCloseTo(1.4 * ax, 3);
        expect(shift({ angleX: ax }, 1248, 848)[0]).toBeCloseTo(1.4 * ax, 3); // chin tip: still rigid
      }
    });

    it('stays put at the base of the neck for nod and tilt, and never folds within the head limits', () => {
      for (const p of [{ angleY: -22.2 }, { angleY: 13.3 }, { angleZ: 16.4 }, { angleZ: -16.4 }] as Params[]) {
        for (const [x, y] of COLLAR) {
          const [dx, dy] = shift(p, x, y);
          expect(Math.abs(dx), JSON.stringify(p)).toBeLessThan(2);
          if (y >= 978) expect(Math.abs(dy), JSON.stringify(p)).toBeLessThan(0.1);
        }
      }
      let total = 0;
      for (const ax of [-10, -5, 0, 5, 10]) for (const ay of [-22.2, -10, 0, 13.3]) for (const az of [-16.4, -8, 0, 8, 16.4]) total += folds(frames({ angleX: ax, angleY: ay, angleZ: az }));
      expect(total).toBe(0);
    });
  });

  describe('smile expression', () => {
    const GROUPS = { eyes: ['eyes_lash', 'eyes_half', 'eyes_closed', 'eyes_smile'], mouth: ['mouth', 'mouth_open', 'mouth_smile'], brows: ['brows', 'brows_smile'] };

    it('is a preset of this rig only, on top of the shared ones without the wink (12/24)', () => {
      const own = Object.keys(rig.expressions!);
      expect(own).toHaveLength(21);
      expect(own).toEqual(expect.arrayContaining(['smile', ...Object.keys(EXPRESSIONS).filter(k => k !== 'wink')]));
      expect(own).not.toContain('wink');
      expect(new MotionDriver(1).expressions.smile).toBeUndefined();
      expect(EXPRESSIONS.wink).toBeDefined(); // tenshi keeps it
      expect(parseCues([{ t: 0, expression: 'wink' }], rig.expressions!)).toMatchObject({ cues: [{ t: 0, expression: 'smile' }], warnings: [] }); // as before
    });

    it('goes in and out without a see-through frame, with or without a blink, and ends on one image each', () => {
      const d = new MotionDriver(3); d.applyRigConfig(rig); d.reset(3);
      d.toggles = { ...d.toggles, autoIdle: false };
      const cover = (p: Params) => { const o = opFace(p); for (const [g, ids] of Object.entries(GROUPS)) expect(1 - ids.reduce((s, id) => s * (1 - o[id]), 1), g).toBeGreaterThan(0.95); return o; };
      let half = 0;
      for (let i = 0; i < 60 * 24; i++) {
        d.expression = Math.floor(i / 97) % 2 ? 'smile' : null; // period unrelated to the blinks
        const p = d.step(1 / 60), o = cover(p);
        if (p.eyeSmile > 0.02 && p.eyeLOpen === 1) { // no see-through eyes on the way, whatever frame is caught
          for (const id of GROUPS.eyes) if (o[id] > 0.02 && o[id] < 0.98) half++;
        }
      }
      expect(half).toBeLessThanOrEqual(2); // of ~30 changes; the cuts are 0.001 wide
      d.expression = 'smile'; for (let i = 0; i < 90; i++) d.step(1 / 60);
      const s = cover(d.out);
      for (const id of ['eyes_smile', 'mouth_smile', 'brows_smile']) expect(s[id], id).toBeCloseTo(1, 3);
      for (const id of ['eyes_lash', 'eyes_white', 'eyes_half', 'eyes_closed', 'mouth', 'mouth_open', 'brows']) expect(s[id], id).toBeCloseTo(0, 3);
      d.expression = null; d.toggles.blink = false; for (let i = 0; i < 120; i++) d.step(1 / 60);
      const n = cover(d.out);
      for (const id of ['eyes_lash', 'mouth', 'brows']) expect(n[id], id).toBeCloseTo(1, 3);
      for (const id of ['eyes_smile', 'mouth_smile', 'brows_smile', 'eyes_closed']) expect(n[id], id).toBeCloseTo(0, 3);
    });
  });

  describe('worried brows / jito eyes (expr2)', () => {
    const EYES = ['eyes_lash', 'eyes_half', 'eyes_closed', 'eyes_jito', 'eyes_smile'], BROWS = ['brows', 'brows_smile', 'brows_worried'];
    const start = (seed: number) => { const d = new MotionDriver(seed); d.applyRigConfig(rig); d.reset(seed); return d; };
    const shown = (o: Record<string, number>, ids: string[]) => ids.filter(id => o[id] > 0.001);

    it('each preset ends on exactly the images it names, and goes back to the neutral ones', () => {
      const d = start(3); d.toggles = { ...d.toggles, blink: false };
      const want: [string | null, string, string][] = [
        ['worried', 'eyes_lash', 'brows_worried'], ['jito', 'eyes_jito', 'brows'], ['jito_worried', 'eyes_jito', 'brows_worried'],
        ['smile', 'eyes_smile', 'brows_smile'], ['jito_worried', 'eyes_jito', 'brows_worried'], ['brow_up', 'eyes_lash', 'brows'],
      ];
      for (const [id, eyes, brows] of want) {
        d.expression = id; for (let i = 0; i < 120; i++) d.step(1 / 60);
        const o = op(d.out);
        expect(shown(o, EYES), id!).toEqual([eyes]); expect(shown(o, BROWS), id!).toEqual([brows]);
        expect(shown(o, ['mouth', 'mouth_open', 'mouth_smile']), id!).toEqual([id === 'smile' ? 'mouth_smile' : 'mouth']);
      }
      expect(new MotionDriver(1).expressions.jito).toBeUndefined();
    });

    it('every change between presets stays covered, with one opaque pair of eyes, blinks included', () => {
      const seq = [null, 'worried', 'jito', 'jito_worried', null, 'jito', 'smile', 'worried', 'smile', 'jito_worried', 'jito'], d = start(5);
      let see = 0, two = 0, jitoBlinks = 0;
      for (let i = 0; i < 60 * 22; i++) {
        d.expression = seq[Math.floor(i / 61) % seq.length];
        if (i % 47 === 0) d.blink(); // lands on every phase of the changes
        const p = d.step(1 / 60), o = opFace(p);
        expect(1 - BROWS.reduce((s, id) => s * (1 - o[id]), 1)).toBeGreaterThan(0.95);
        expect(Math.max(...EYES.map(id => o[id]))).toBeGreaterThan(0.95);
        if (EYES.some(id => o[id] > 0.02 && o[id] < 0.98)) see++;
        if (shown(o, EYES).length > 1) two++;
        if (p['exp:jito'] > 0.9 && p.eyeLOpen < 0.3) { jitoBlinks++; expect(shown(o, EYES)).toEqual(['eyes_closed']); }
      }
      expect(jitoBlinks).toBeGreaterThan(0);
      expect(see).toBeLessThanOrEqual(3); expect(two).toBeLessThanOrEqual(3); // of ~80 changes; the cuts are 0.001 wide
    });

    it('any slider position is covered and never shows an opened eye under the jito lids', () => {
      for (const j of [0, 0.3, 0.5, 0.501, 0.502, 0.6, 1]) for (const s of [0, 0.1, 0.2, 0.4, 0.7, 1]) for (const e of [0, 0.3, 0.5, 0.8, 1, 1.25]) {
        const o = op({ 'exp:jito': j, eyeSmile: s, eyeLOpen: e, eyeROpen: e });
        expect(Math.max(...EYES.map(id => o[id])), `${j} ${s} ${e}`).toBeGreaterThan(0.99);
        if (j > 0.51) { expect(o.eyes_lash).toBe(0); expect(o.eyes_white).toBe(0); expect(o.eyes_half).toBe(0); }
      }
    });

    it('the brow height works the same on the worried brows, all the way through the swap', () => {
      const y = (p: Params, id: string) => frames(p).find(f => f.part.id === id)!.positions.slice();
      for (const w of [0, 0.4, 0.6, 0.7, 1]) for (const v of [-1, 1]) {
        const base = { 'exp:worried': w, 'exp:jito': 1 }, o = op({ ...base, browY: v });
        expect(Math.max(...BROWS.map(id => o[id]))).toBeGreaterThan(0.99);
        for (const id of BROWS) { const a = y(base, id), b = y({ ...base, browY: v }, id); for (let i = 1; i < a.length; i += 2) expect(b[i] - a[i]).toBeCloseTo(-6 * v, 2); }
      }
    });

    it('moves nothing but the brows, and the new layers ride on the face', () => {
      const a = new Map(frames({}).map(f => [f.part.id, f.positions.slice()]));
      for (const f of frames({ 'exp:worried': 1, 'exp:jito': 1 })) if (!/^brows/.test(f.part.id)) expect([...f.positions], f.part.id).toEqual([...a.get(f.part.id)!]);
      const at = (id: string) => ev.mapPoint(rig.parts.find(p => p.id === id)!.deformer!, 1238, 648);
      for (const pose of [{ angleX: 10, angleY: 13, angleZ: 16 }, { angleX: -10, angleY: -22, angleZ: -16 }] as Params[]) {
        frames(pose); const f = at('face_base');
        for (const id of ['eyes_jito', 'brows_worried']) { const q = at(id); expect(Math.hypot(q[0] - f[0], q[1] - f[1]), id).toBeLessThan(0.05); }
      }
    });

    it('looking aside, the iris is at the centre when the jito eyes cut in or out, and does not jump', () => {
      const iris = (p: Params) => { const f = evFace.evaluate({ ...defaultParams(), gazeX: p.gazeX, gazeY: p.gazeY, 'exp:jito': p['exp:jito'] }).find(q => q.part.id === 'eyes_iris')!; return f.positions[0] - meshRest(f.part)[0]; };
      expect(iris({ gazeX: -1, gazeY: 0, 'exp:jito': 0 })).toBeCloseTo(-8, 3);
      for (const g of [-1, 1]) expect(iris({ gazeX: g, gazeY: 1, 'exp:jito': 0.5 })).toBeCloseTo(0, 3);
      const d = start(1); d.toggles = { ...d.toggles, gaze: false }; d.overrides = { gazeX: -1 };
      let last = -8, max = 0;
      for (let i = 0; i < 240; i++) { d.expression = i >= 60 && i < 150 ? 'jito' : null; const x = d.step(1 / 60)['exp:jito'] > 0.5 ? 0 : iris(d.out); max = Math.max(max, Math.abs(x - last)); last = x; }
      expect(max).toBeLessThan(3); // was 8 in one frame
    });

    it('stands idle with them: no automatic smile, blinks and head go on', () => {
      const d = start(2); d.expression = 'jito_worried'; let head = 0, blinks = 0;
      for (let i = 0; i < 60 * 60; i++) { const p = d.step(1 / 60); expect(p.eyeSmile).toBe(0); head = Math.max(head, Math.abs(p.angleX)); if (p.eyeLOpen < 0.1) blinks++; }
      expect(head).toBeGreaterThan(3); expect(blinks).toBeGreaterThan(10);
    });
  });

  describe('lip sync', () => {
    const evMouth = new RigEvaluator(ready ? { ...rig, parts: rig.parts.filter(p => /^mouth/.test(p.id)) } : rig);
    const mouth = (p: Params) => new Map(evMouth.evaluate({ ...defaultParams(), ...p }).map(f => [f.part.id, f]));
    // corners of the drawn open mouth: left / right end, middle of the upper and lower edge
    const size = (p: Params) => {
      const f = mouth(p).get('mouth_open')!, r = meshRest(f.part);
      const at = (x: number, y: number) => { // bilinear in the mesh grid
        const { cols, rows } = f.part.mesh, [rx, ry, rw, rh] = f.part.rect;
        const gx = ((x - rx) / rw) * cols, gy = ((y - ry) / rh) * rows, i = Math.min(cols - 1, Math.floor(gx)), j = Math.min(rows - 1, Math.floor(gy)), a = gx - i, b = gy - j;
        const q = (ii: number, jj: number, c: number) => f.positions[2 * (jj * (cols + 1) + ii) + c];
        return [0, 1].map(c => (q(i, j, c) * (1 - a) + q(i + 1, j, c) * a) * (1 - b) + (q(i, j + 1, c) * (1 - a) + q(i + 1, j + 1, c) * a) * b);
      };
      void r;
      const l = at(1208, 787), rr = at(1284, 782), t = at(1246, 774), b = at(1246, 812);
      return { w: rr[0] - l[0], h: b[1] - t[1], top: t[1], bottom: b[1], cornerDrop: (l[1] + rr[1]) / 2 - t[1] };
    };

    it('opens without a step: a thin line on the closed mouth first, then steadily up to the drawn one', () => {
      let last = size({ mouthOpen: 0.015 }); expect(last.h).toBeLessThan(6); expect(Math.abs((last.top + last.bottom) / 2 - 794.6)).toBeLessThan(2);
      for (let i = 4; i <= 200; i++) {
        const m = i / 200, s = size({ mouthOpen: m }), o = mouth({ mouthOpen: m });
        for (const k of ['h', 'top', 'bottom', 'w'] as const) expect(Math.abs(s[k] - last[k]), `${k} @ ${m}`).toBeLessThan(1); // px per 0.005 (was 28 at once)
        expect(s.h).toBeGreaterThanOrEqual(last.h - 1e-6); last = s;
        expect(Math.max(o.get('mouth')!.opacity, o.get('mouth_open')!.opacity)).toBeGreaterThanOrEqual(0.99);
        if (m >= 0.045) expect(o.get('mouth')!.opacity).toBe(0);
      }
      expect(size({ mouthOpen: 1 }).h).toBeCloseTo(38, 1);
      expect(size({ mouthOpen: 0.1 }).h).toBeGreaterThan(38 * 0.1);
    });

    it('width and roundness move the open mouth only, never fold it, and tell the vowels apart', () => {
      const a = new Map(frames({ mouthOpen: 0.5 }).map(f => [f.part.id, f.positions.slice()]));
      for (const f of frames({ mouthOpen: 0.5, mouthWide: -1, mouthRound: 1 })) if (f.part.id !== 'mouth_open') expect([...f.positions], f.part.id).toEqual([...a.get(f.part.id)!]);
      for (const m of [0.03, 0.05, 0.1, 0.17, 0.22, 0.4, 0.8, 1]) for (const w of [-1, -0.5, 0, 1]) for (const r of [0, 0.5, 1]) expect(folds([...mouth({ mouthOpen: m, mouthWide: w, mouthRound: r }).values()])).toBe(0);
      const s = Object.fromEntries(Object.entries(VOWEL_SHAPES).map(([k, v]) => [k, size({ mouthOpen: v.open, mouthWide: v.wide, mouthRound: v.round })]));
      expect(s.i.w / s.i.h).toBeGreaterThan(5); expect(s.u.w / s.u.h).toBeLessThan(2); expect(s.o.w / s.o.h).toBeLessThan(1.6);
      expect(s.u.w).toBeLessThan(0.75 * s.o.w); expect(s.u.h).toBeLessThan(0.7 * s.o.h); expect(s.a.h).toBeGreaterThan(s.e.h); expect(s.e.h).toBeGreaterThan(s.i.h);
      for (const k of ['u', 'o']) expect(s[k].cornerDrop / s[k].h, k).toBeCloseTo(0.5, 1); // corners at half height = oval
    });

    const tl = (n: number, f: (t: number) => [number[], number]) => ({ version: 1, rate: 100, vowels: 'aiueo', ...Object.fromEntries((['w', 'vol'] as const).map((k, q) => [k, Array.from({ length: n }, (_, i) => f(i / 100)[q])])) });
    const say = tl(200, t => [[1, 0, 0, 0, 0], t >= 0.5 && t < 1 ? 1 : t >= 1 ? Math.exp(-(t - 1) / 0.076) : 0]);

    it('follows the sound: open with it, closed with it in spite of the tail of vol, never late', () => {
      const k = new LipTrack(parseVowelTimeline(JSON.stringify(say)));
      expect(k.at(0.35).open).toBe(0); expect(k.at(0.5).open).toBeGreaterThan(0.4); expect(k.at(0.75).open).toBeCloseTo(0.95, 2);
      expect(k.at(1).open).toBeLessThan(0.6); expect(k.at(1.08).open).toBeCloseTo(0, 6); expect(k.at(5).open).toBe(0); expect(k.at(-1).open).toBe(0);
    });

    it('takes the shape of the next sound out of a pause, and pulls mixed weights to the stronger vowel', () => {
      const k = new LipTrack(parseVowelTimeline(tl(200, t => [t < 1 ? [0, 1, 0, 0, 0] : [0, 0.35, 0.65, 0, 0], t < 0.5 || t > 1 ? 1 : 0])));
      expect(k.at(0.3).wide).toBeCloseTo(1, 2); expect(k.at(0.97).open).toBeGreaterThan(0); expect(k.at(0.97).wide).toBeLessThan(-0.6); expect(k.at(1.5).round).toBeGreaterThan(0.8);
      const v = new LipTrack(parseVowelTimeline(tl(200, () => [[0, 0, 1, 0, 0], 1])), { vowels: false });
      expect(v.at(1)).toMatchObject({ wide: 0, round: 0 }); expect(v.at(1).open).toBeCloseTo(0.95, 3);
    });

    it('refuses files that are not a vowel timeline', () => {
      for (const bad of [null, {}, { ...say, version: 2 }, { ...say, vowels: 'aeiou' }, { ...say, rate: 0 }, { ...say, w: [[1, 0, 0, 0, 0]] }, { ...say, vol: ['x'] }]) expect(() => parseVowelTimeline(bad)).toThrow(/vowels\.json/);
    });

    it('owns the mouth while it plays; the smile keeps eyes and brows and gets the mouth back; sliders win', () => {
      const d = new MotionDriver(3); d.applyRigConfig(rig); d.reset(3); d.toggles = { ...d.toggles, blink: false };
      const run = (n: number) => { for (let i = 0; i < n; i++) d.step(1 / 60); return d.out; };
      d.expression = 'smile'; run(90); expect(d.out.mouthForm).toBeCloseTo(-1, 2);
      const k = new LipTrack(parseVowelTimeline(say)); d.speak(k);
      let p = run(45); expect(p.mouthForm).toBeCloseTo(0, 3); expect(p.mouthOpen).toBeGreaterThan(0.9); expect(p.eyeSmile).toBeCloseTo(1, 2);
      const o = op(p); expect(o.mouth_open).toBe(1); expect(o.mouth_smile).toBe(0); expect(o.mouth).toBe(0); expect(o.eyes_smile).toBe(1);
      p = run(50); expect(d.speaking).toBe(true); expect(p.mouthOpen).toBe(0); expect(p.mouthForm).toBeCloseTo(0, 3); // a pause: still the voice's
      run(90); expect(d.speaking).toBe(false); expect(d.out.mouthForm).toBeCloseTo(-1, 2); expect(d.out.mouthWide).toBe(0);
      let clock = 0.75; d.speak(k, { clock: () => clock }); run(20); expect(d.out.mouthOpen).toBeGreaterThan(0.9);
      d.overrides = { mouthOpen: 0.2 }; expect(run(1).mouthOpen).toBe(0.2); d.overrides = {};
      clock = 1.5; expect(run(1).mouthOpen).toBe(0);
      d.stopSpeaking(); d.expression = 'surprise'; run(90); expect(d.out.mouthOpen).toBeCloseTo(0.85, 2);
    });

    // lipsync2 (12/22)
    it('close marks shut the mouth, however short, and it goes there and back without a jump', () => {
      const base = tl(200, () => [[1, 0, 0, 0, 0], 1]), marks = [[60, 63], [100, 109], [115, 120]];
      const k = new LipTrack(parseVowelTimeline({ ...base, close: Array.from({ length: 200 }, (_, i) => +marks.some(([a, b]) => i >= a && i < b)) }), { lead: 0 });
      for (const [a, b] of marks) for (let i = a; i < b; i++) expect(k.at(i / 100).open, `${i}`).toBeCloseTo(0, 6);
      for (const t of [0.5, 0.52, 0.71, 0.85, 1.5]) expect(k.at(t).open).toBeCloseTo(0.95, 5); // 80 ms away: untouched
      for (let ph = 0; ph < 33; ph++) { // 30 fps at any phase meets the 30 ms mark, no step above 2/3 of the opening
        let min = 1; for (let t = 0.4 + ph / 1000; t < 0.8; t += 1 / 30) { min = Math.min(min, k.at(t).open); expect(Math.abs(k.at(t + 1 / 30).open - k.at(t).open)).toBeLessThan(0.63); }
        expect(min).toBeLessThan(0.03); // below 0.03 the closed line is still drawn in full
      }
      const v = new LipTrack(parseVowelTimeline({ ...base, close: Array.from({ length: 200 }, (_, i) => +(i > 60 && i < 70)) }), { vowels: false, lead: 0 });
      expect(v.at(0.65).open).toBe(0);
    });

    it('a file without close (or with none set) gives the same mouth as before; a bad close is refused', () => {
      const a = new LipTrack(parseVowelTimeline(say)), b = new LipTrack(parseVowelTimeline({ ...say, close: Array(200).fill(0) }));
      for (let i = 0; i < 400; i++) expect(b.at(i / 200)).toEqual(a.at(i / 200));
      for (const close of [[1], Array(200).fill(0.5), Array(200).fill(true), 'x', null]) expect(() => parseVowelTimeline({ ...say, close })).toThrow(/close/);
    });

    it('surprise opens the mouth as far as it did before the join was fixed; the shared preset is untouched', () => {
      expect(size({ mouthOpen: rig.expressions!.surprise.p.mouthOpen }).h / size({ mouthOpen: 1 }).h).toBeCloseTo(0.86, 1.5);
      expect({ ...rig.expressions!.surprise.p, mouthOpen: 0.6 }).toEqual(EXPRESSIONS.surprise.p);
    });

    it('sliders of limited parameters: the shown value is what reaches the rig, over the whole range', () => {
      for (const [id, [lo, hi]] of Object.entries(rig.paramLimits!)) for (let v = -30; v <= 30; v += 0.5) {
        const s = softLimit(v, lo, hi); expect(softLimitInput(s, lo, hi), id).toBeCloseTo(v, 3);
        const d = new MotionDriver(1); d.applyRigConfig(rig); d.overrides = { [id]: softLimitInput(s, lo, hi) }; expect(d.step(1 / 60)[id]).toBeCloseTo(s, 6);
      }
    });

    it('the automatic smile of the idle may come while speaking and leaves the mouth alone', () => {
      const d = new MotionDriver(4); d.applyRigConfig(rig); d.reset(4);
      d.speak(new LipTrack(parseVowelTimeline(tl(4500, () => [[1, 0, 0, 0, 0], 1])))); let smiles = 0;
      for (let i = 0; i < 60 * 44; i++) { const p = d.step(1 / 60); if (p.eyeSmile > 0.9) smiles++; if (i > 30) { expect(p.mouthForm).toBeCloseTo(0, 6); expect(p.mouthOpen).toBeGreaterThan(0.9); } }
      expect(smiles).toBeGreaterThan(60);
    });
  });

  // smooth (12/22)
  describe('motion over time', () => {
    const run = (hz: number, sec: number, each: (d: MotionDriver, i: number, p: Params) => void) => {
      const d = new MotionDriver(5); d.applyRigConfig(rig); d.reset(5);
      for (let i = 0; i < sec * hz; i++) each(d, i, d.step(1 / hz));
    };

    it('taking hold of / letting go of the head does not make it jump in one frame', () => {
      let last = 0, max = 0;
      run(60, 8, (d, i, p) => {
        if (i > 0) max = Math.max(max, Math.abs(p.angleX - last));
        last = p.angleX;
        if (i % 120 === 60) d.setPointer(0, 0, true);  // held still: only the hand-over itself moves the head
        if (i % 120 === 0) d.clearPointer();
      });
      expect(max).toBeLessThan(0.25); // 0.35 px of head travel
    });

    it('hair does not stop and go on displays faster than the 120 Hz physics', () => {
      for (const hz of [60, 144, 165]) {
        const v: number[] = []; let last = 0;
        run(hz, 10, (_d, _i, p) => { v.push(p['hairSideL#4'] - last); last = p['hairSideL#4']; });
        let stalls = 0;
        for (let i = hz; i < v.length - 1; i++) if (Math.abs(v[i]) < 0.3 * Math.min(Math.abs(v[i - 1]), Math.abs(v[i + 1]))) stalls++;
        expect(stalls, `${hz} Hz`).toBeLessThan(10); // was ~250–400 at 144 / 165 Hz
      }
    });
  });

  describe('standing idle (idle-brow)', () => {
    const start = (seed: number) => { const d = new MotionDriver(seed); d.applyRigConfig(rig); d.reset(seed); return d; };
    const run = (d: MotionDriver, sec: number, each: (p: Params, i: number) => void = () => {}) => { for (let i = 0; i < sec * 60; i++) each(d.step(1 / 60), i); };
    /** Runs until the condition holds (at most 120 s). */
    const until = (d: MotionDriver, ok: (p: Params) => boolean) => { for (let i = 0; i < 7200; i++) if (ok(d.step(1 / 60))) return; throw new Error('not reached'); };

    it('eyes lead, the head follows to the same side, on both sides, without a jump', () => {
      for (const seed of [1, 2, 3]) {
        const d = start(seed), sides = new Set<number>(); let last: Params | null = null;
        d.applyRigConfig({ ...rig, idle: { ...rig.idle!, gestures: [] } }); // the glances alone; gestures: see motion-plus
        let eyes = 0, lead = 0;
        run(d, 120, p => {
          if (last) for (const k of ['angleX', 'angleZ', 'angleY']) expect(Math.abs(p[k] - last[k]), k).toBeLessThan(0.15);
          last = { ...p };
          if (Math.abs(p.gazeX) > 0.3 && eyes === 0) { eyes = Math.sign(p.gazeX); lead = p.angleX * eyes; sides.add(eyes); }
          if (Math.abs(p.gazeX) < 0.01) eyes = 0;
          expect(lead).toBeLessThan(1); // the head has hardly started to that side when the eyes are on their way
          if (Math.abs(p.gazeX) > 0.69 && Math.abs(p.angleX) > 3.9) expect(Math.sign(p.angleX)).toBe(Math.sign(p.gazeX));
        });
        expect([...sides].sort()).toEqual([-1, 1]);
      }
    });

    it('while looking aside the drawn head is on the side of the look (sway included)', () => {
      const d = start(4); let n = 0, wrong = 0, side = 0, since = 0;
      run(d, 120, (p, i) => {
        const s = Math.abs(p.gazeX) > 0.65 ? Math.sign(p.gazeX) : 0;
        if (s !== side) { side = s; since = i; }
        if (s === 0 || i - since < 90 || i % 6) return;
        ev.evaluate(p); n++;
        if (Math.sign(ev.mapPoint(rig.parts.find(q => q.id === 'face_base')!.deformer!, 1240, 708)[0] - 1240) !== s) wrong++;
      });
      expect(n).toBeGreaterThan(40);
      expect(wrong / n).toBeLessThan(0.05);
    });

    it('a rig with only a smile (exported before `faces`): every 20–40 s for a few seconds, looking ahead and not blinking on the way', () => {
      const { rest: _r, faces: _f, rock: _k, gestures: _g, ...old } = rig.idle!;
      const idle = { ...old, rest: [1, 3] as [number, number], sway: 0.65, smile: { expression: 'smile', every: [20, 40] as [number, number], hold: [3, 4.5] as [number, number] } };
      for (const seed of [1, 2, 3, 4]) {
        const d = start(seed); d.applyRigConfig({ ...rig, idle }); const on: number[] = [], off: number[] = []; let was = false;
        run(d, 300, p => {
          const now = p.eyeSmile > 0.5;
          if (now !== was) { (now ? on : off).push(d.t); expect(Math.abs(p.gazeX)).toBeLessThan(0.01); expect(p.eyeLOpen).toBe(1); }
          was = now;
        });
        expect(on.length).toBeGreaterThanOrEqual(7);
        on.forEach((t, i) => {
          const gap = t - (on[i - 1] ?? 0);
          expect(gap).toBeGreaterThanOrEqual(19.9); expect(gap).toBeLessThanOrEqual(40.5);
          if (off[i]) { expect(off[i] - t).toBeGreaterThan(2.8); expect(off[i] - t).toBeLessThan(4.8); }
        });
      }
    });

    it('pointer, motion and sliders take over at once, and the idle comes back after them', () => {
      const takes: [string, (d: MotionDriver) => void, (d: MotionDriver) => void][] = [
        ['hover', d => d.setPointer(1, 0), d => d.clearPointer()],
        ['drag', d => d.setPointer(1, 0, true), d => d.clearPointer()],
        ['slider', d => { d.overrides = { angleX: 5 }; }, d => { d.overrides = {}; }],
        ['motion', d => { d.playMotion('nod'); }, d => d.stopMotion()],
      ];
      for (const [name, take, release] of takes) for (const when of ['smile', 'glance']) {
        const d = start(6);
        until(d, p => when === 'smile' ? p.eyeSmile > 0.95 : p.gazeX < -0.65 && p.angleX < -3.5);
        take(d); run(d, 1.2);
        expect(d.out.eyeSmile, `${name} ${when}`).toBeLessThan(0.01);
        if (name === 'hover') { expect(d.out.gazeX).toBeCloseTo(0.9, 1); expect(d.out.angleX).toBeGreaterThan(5); }
        if (name === 'drag') { expect(d.out.gazeX).toBeGreaterThan(0.95); expect(d.out.angleX).toBeGreaterThan(9); }
        if (name === 'slider') expect(d.out.angleX).toBeCloseTo(5, 1);
        release(d);
        until(d, p => p.gazeX < -0.65); until(d, p => p.gazeX > 0.65); until(d, p => p.eyeSmile > 0.95);
      }
    });

    it('a chosen expression is not replaced by the smile, and switching gaze / head off stops them', () => {
      const d = start(7); d.expression = 'sad'; run(d, 90, p => expect(p.eyeSmile).toBe(0));
      const e = start(7); e.toggles = { ...e.toggles, gaze: false, head: false };
      run(e, 90, p => { expect(p.eyeSmile).toBe(0); expect(p.gazeX).toBe(0); expect(p.angleX).toBe(0); });
    });

    it('survives export and import; a malformed one is refused; tenshi has none', () => {
      const out = parseRig(serializeRig(createPortableRig(rig)));
      expect(out.idle).toEqual(rig.idle); expect(rig.idle).toBeDefined();
      expect(() => validateRig({ ...createPortableRig(rig), idle: { rest: [5, 2] } })).toThrow(/idle/);
      const t = buildAutoRig(JSON.parse(readFileSync('models/tenshi/spec/parts.json', 'utf8')), JSON.parse(readFileSync('models/tenshi/build/manifest.json', 'utf8')));
      expect(t.idle).toBeUndefined();
    });
  });

  describe('brow up / down (idle-brow)', () => {
    const dy = (p: Params, id: string) => { // vertical travel, the same for the whole part
      const a = frames({ ...p, browY: 0 }).find(f => f.part.id === id)!.positions.slice(), b = frames(p).find(f => f.part.id === id)!.positions;
      const v: number[] = []; for (let i = 0; i < a.length; i += 2) { v.push(b[i + 1] - a[i + 1]); expect(b[i] - a[i]).toBeCloseTo(0, 3); }
      expect(Math.max(...v) - Math.min(...v)).toBeLessThan(0.01);
      return v[0];
    };
    it('moves 6 px each way, the same for the normal and the smiling brows, and nothing else', () => {
      for (const s of [0, 0.3, 0.6, 0.65, 0.7, 1]) for (const id of ['brows', 'brows_smile']) {
        expect(dy({ eyeSmile: s, browY: 1 }, id)).toBeCloseTo(-6, 2);
        expect(dy({ eyeSmile: s, browY: -1 }, id)).toBeCloseTo(6, 2);
      }
      const a = new Map(frames({}).map(f => [f.part.id, f.positions.slice()]));
      for (const f of frames({ browY: 1 })) if (!/^brows/.test(f.part.id)) expect([...f.positions], f.part.id).toEqual([...a.get(f.part.id)!]);
    });
    it('the swap to the smiling brows covers at every brow height', () => {
      for (const y of [-1, 0, 1]) for (let i = 0; i <= 100; i++) {
        const o = op({ browY: y, eyeSmile: i / 100 });
        expect(Math.max(o.brows, o.brows_smile)).toBeGreaterThanOrEqual(0.99);
      }
    });
    it('works from presets, also together with the smile', () => {
      const d = new MotionDriver(1); d.applyRigConfig(rig); d.reset(1);
      for (const [id, v] of [['brow_up', 1], ['brow_down', -1]] as const) {
        d.expression = id; for (let i = 0; i < 90; i++) d.step(1 / 60);
        expect(d.out.browY).toBeCloseTo(v, 3);
      }
      d.expression = 'smile'; d.overrides = { browY: 1 }; for (let i = 0; i < 90; i++) d.step(1 / 60);
      expect(d.out.browY).toBe(1); expect(op(d.out).brows_smile).toBeCloseTo(1, 3); expect(op(d.out).brows).toBeCloseTo(0, 3);
    });
  });

  describe('motion-plus (12/23): body lean, head gestures, trailing hair and wings', () => {
    const deg = (id: string, x: number, y: number) => { const a = ev.mapPoint(id, x, y), b = ev.mapPoint(id, x, y - 200); return (Math.atan2(b[0] - a[0], a[1] - b[1]) * 180) / Math.PI; };
    const start = (seed: number) => { const d = new MotionDriver(seed); d.applyRigConfig(rig); d.reset(seed); return d; };
    const still = () => { const d = start(1); d.toggles = { ...d.toggles, breath: false, head: false, gaze: false, blink: false }; return d; };

    it('the body leans 8° each way; leaning, the head stays rigid and the neck keeps its place at the collar', () => {
      const face = rig.parts.find(p => p.id === 'face_base')!, r = meshRest(face);
      const near = (x: number, y: number) => { let b = 1e9, k = 0; for (let i = 0; i < r.length; i += 2) { const d = Math.hypot(r[i] - x, r[i + 1] - y); if (d < b) { b = d; k = i; } } return k; };
      const collar = [[1160, 850], [1336, 850], [1164, 868], [1331, 868], [1179, 908], [1317, 908], [1244, 1020]].map(([x, y]) => near(x, y));
      // sideways shift of the neck against the torso, seen in the torso's own frame
      const slip = (p: Params) => {
        const P = frames(p).find(f => f.part.id === 'face_base')!.positions, a = ev.mapPoint('body_group', 1160, 850), b = ev.mapPoint('body_group', 1336, 850), l = Math.hypot(b[0] - a[0], b[1] - a[1]);
        return collar.map(k => { const q = ev.mapPoint('body_group', r[k], r[k + 1]); return ((P[k] - q[0]) * (b[0] - a[0]) + (P[k + 1] - q[1]) * (b[1] - a[1])) / l; });
      };
      for (const bz of [-10, 10]) {
        frames({ bodyAngleZ: bz }); expect(deg('body_group', 1240, 1208)).toBeCloseTo(0.8 * bz, 1);
        for (const ax of [-10, 0, 10]) for (const ay of [-22.2, 0, 13.3]) for (const az of [-16.4, 0, 16.4]) {
          const head = { angleX: ax, angleY: ay, angleZ: az }, a = slip({ ...head, bodyAngleZ: bz }), b = slip(head);
          a.forEach((v, i) => { expect(Math.abs(v), JSON.stringify(head)).toBeLessThan(1.4); expect(Math.abs(v - b[i])).toBeLessThan(0.05); }); // the lean adds nothing
          const f = ev.mapPoint(face.deformer!, 1238, 666);
          for (const id of ['eyes_lash', 'eyes_iris', 'brows', 'bangs', 'hat']) { const q = ev.mapPoint(rig.parts.find(p => p.id === id)!.deformer!, 1238, 666); expect(Math.hypot(q[0] - f[0], q[1] - f[1]), id).toBeLessThan(0.1); }
        }
      }
    });

    it('gestures are clips of this rig: head + body tilt about 8°, a shake stays small, both sides mirrored', () => {
      const own = ['tiltL', 'nodSmall', 'shake', 'lean', 'leanL'];
      for (const id of own) { expect(rig.motions![id], id).toBeDefined(); expect(new MotionDriver(1).motions[id]).toBeUndefined(); }
      const peak = (id: string) => { const d = still(); d.playMotion(id); const o = { head: 0, body: 0, ax: 0 }; for (let i = 0; i < 150; i++) { frames(d.step(1 / 60)); for (const [k, v] of [['head', deg('head_group', 1240, 708)], ['body', deg('body_group', 1240, 1208)], ['ax', d.out.angleX]] as const) if (Math.abs(v) > Math.abs(o[k])) o[k] = v; } return o; };
      const t = peak('tilt'), tl = peak('tiltL'), l = peak('lean'), s = peak('shake');
      expect(t.head).toBeGreaterThan(7.5); expect(t.head).toBeLessThan(9); expect(t.ax).toBe(0);
      expect(tl.head).toBeCloseTo(-t.head, 2); expect(l.body).toBeGreaterThan(6); expect(l.body).toBeLessThan(7.2);
      expect(Math.abs(s.ax)).toBeGreaterThan(4); expect(Math.abs(s.ax)).toBeLessThan(7);
    });

    it('the idle mixes them in 6–11 times a minute, eyes on the viewer, and drops them at once when the head is taken', () => {
      let gestures = 0, glances = 0;
      for (const seed of [1, 2, 3, 4]) {
        const d = start(seed); let tilted = false, side = false, last: Params | null = null;
        for (let i = 0; i < 60 * 180; i++) {
          const p = d.step(1 / 60), g = (d as unknown as { calm: { gesture: object | null } }).calm.gesture !== null, l = Math.abs(p.gazeX) > 0.5;
          if (g && !tilted) gestures++; if (l && !side) glances++;
          if (g) expect(l).toBe(false);
          tilted = g; side = l;
          if (last) for (const [k, v] of [['angleX', 0.7], ['angleY', 1], ['angleZ', 0.6], ['bodyAngleZ', 0.22]] as const) expect(Math.abs(p[k] - last[k]), k).toBeLessThan(v);
          last = { ...p };
        }
      }
      expect(gestures / 12).toBeGreaterThan(6); expect(gestures / 12).toBeLessThan(11);
      expect(glances / 12).toBeGreaterThan(2.5); // the glances stay
      const d = start(4); for (let i = 0; i < 7200 && Math.abs(d.step(1 / 60).angleZ) < 9; i++);
      expect(Math.abs(d.out.angleZ)).toBeGreaterThanOrEqual(9);
      d.setPointer(0, 0); for (let i = 0; i < 45; i++) d.step(1 / 60);
      expect(Math.abs(d.out.angleZ)).toBeLessThan(0.5);
    });

    it('hair and wings trail behind a tilt, swing past and come to rest', () => {
      const d = still(); d.playMotion('tilt'); const hair: number[] = [], wing: number[] = [], head: number[] = [];
      for (let i = 0; i < 60 * 8; i++) { const p = d.step(1 / 60); hair.push(p['hairSideR#4']); wing.push(p['wingR#1']); head.push(p.angleZ); }
      const at = (v: number[], share: number) => { const m = Math.max(...v); return v.findIndex(x => x >= share * m) / 60; };
      expect(at(hair, 0.5) - at(head, 0.5)).toBeGreaterThan(0.12);
      const end = 2.6 * 60; expect(Math.min(...hair.slice(end))).toBeLessThan(-0.08); // swings past the rest
      expect(Math.min(...wing.slice(0, 40))).toBeLessThan(-0.01);                      // first left behind by the body
      for (const v of [hair, wing]) expect(Math.max(...v.slice(60 * 6).map(Math.abs))).toBeLessThan(0.02);
    });

    it('survives export and import; malformed gestures are refused', () => {
      const out = parseRig(serializeRig(createPortableRig(rig)));
      expect(out.idle!.gestures).toEqual(rig.idle!.gestures); expect(out.motions!.tiltL).toEqual(rig.motions!.tiltL); expect(out.physics!.chains).toEqual(rig.physics!.chains);
      expect(() => validateRig({ ...createPortableRig(rig), idle: { ...rig.idle, gestures: [{ motion: 3 }] } })).toThrow(/idle/);
    });
  });

  describe('bg-idle (12/23): rocking and expressions while standing', () => {
    type Calm = { face: string | null; side: number; gesture: { id: string } | null };
    const start = (seed: number) => { const d = new MotionDriver(seed); d.applyRigConfig(rig); d.reset(seed); return d; };
    const calmOf = (d: MotionDriver) => (d as unknown as { calm: Calm }).calm;

    it('the body rocks all the time, about 2.2° each way between the gestures, and leans to the side of a glance', () => {
      let turns = 0, dir = 1, ext = 0, quiet = 0, n = 0, wrong = 0, looks = 0;
      for (const seed of [1, 2, 3, 4]) {
        const d = start(seed); let since = 0;
        for (let i = 0; i < 60 * 120; i++) {
          const p = d.step(1 / 60), deg = 0.8 * p.bodyAngleZ, c = calmOf(d);
          if (dir * (deg - ext) > 0) ext = deg; else if (Math.abs(deg - ext) > 1) { turns++; ext = deg; dir = -dir; }
          if (!c.gesture && c.side === 0) { quiet = Math.max(quiet, Math.abs(deg)); } n++;
          since = c.side !== 0 ? since + 1 : 0;
          if (since > 100) { looks++; if (Math.sign(p.bodyAngleZ) !== c.side) wrong++; }
        }
      }
      expect(turns / 8).toBeGreaterThan(20); expect(turns / 8).toBeLessThan(34); // one-way swings a minute; 16 before
      expect(quiet).toBeGreaterThan(2); expect(quiet).toBeLessThan(4.5); expect(n).toBeGreaterThan(0);
      expect(looks).toBeGreaterThan(200); expect(wrong / looks).toBeLessThan(0.1);
    });

    it('shows all eight expressions, 3.5–6 a minute, never one twice running, looking ahead, eyes never changing in a blink', () => {
      const seen = new Map<string, number>(); let total = 0;
      for (const seed of [1, 2, 3, 4, 5, 6]) {
        const d = start(seed); let was: string | null = null, last = '', at = -99;
        for (let i = 0; i < 60 * 180; i++) {
          const p = d.step(1 / 60), f = calmOf(d).face;
          if (f && !was) { total++; seen.set(f, (seen.get(f) ?? 0) + 1); expect(f).not.toBe(last); last = f; expect(d.t - at).toBeGreaterThan(7.9); at = d.t; expect(Math.abs(p.gazeX)).toBeLessThan(0.01); }
          if (f && /smile|jito/.test(f)) expect(p.eyeLOpen).toBe(1);
          was = f;
        }
      }
      expect([...seen.keys()].sort()).toEqual(['brow_down', 'brow_up', 'flat', 'jito', 'jito_worried', 'smile', 'smirk', 'worried']); // + flat, smirk (tear-sweat)
      expect(Math.max(...seen.values())).toBe(seen.get('smile'));
      expect(total / 18).toBeGreaterThan(3.5); expect(total / 18).toBeLessThan(6);
    });

    it('a chosen expression, a brow slider, a motion or a drag keep them away', () => {
      const cases: ((d: MotionDriver) => void)[] = [d => { d.expression = 'sad'; }, d => { d.overrides = { browY: 0.5 }; }, d => { if (!d.activeMotion) d.playMotion('lean'); }, d => d.setPointer(0.2, 0, true)];
      for (const hold of cases) {
        const d = start(3); let i = 0;
        while (!calmOf(d).face && i++ < 3600) d.step(1 / 60);
        hold(d); d.step(1 / 60); expect(calmOf(d).face).toBeNull();
        for (i = 0; i < 60 * 40; i++) { hold(d); d.step(1 / 60); expect(calmOf(d).face).toBeNull(); }
      }
    });

    it('idle-expr (12/24): they go on while the mouse rests on her or moves over her, 3.5–6 a minute; the head stays with the mouse', () => {
      for (const moves of [false, true]) {
        const seen = new Set<string>(); let total = 0, lid = 1, aside = 0, gaze = 0, jump = 0;
        for (const seed of [1, 2, 3, 4]) {
          const d = start(seed); let was: string | null = null, last = NaN; d.toggles = { ...d.toggles, physics: false }; d.setPointer(0.3, 0.1); for (let i = 0; i < 120; i++) d.step(1 / 60);
          for (let i = 0; i < 60 * 180; i++) {
            if (moves) d.setPointer(0.5 * Math.sin(i / 70), 0.4 * Math.sin(i / 110));
            const p = d.step(1 / 60), c = calmOf(d);
            if (c.face && !was) { total++; seen.add(c.face); }
            if (c.face && /smile|jito/.test(c.face)) lid = Math.min(lid, p.eyeLOpen);
            if (c.gesture || c.side !== 0) aside++;
            if (!moves) gaze = Math.max(gaze, Math.abs(p.gazeX - 0.27));
            jump = Math.max(jump, Math.abs(p.angleZ - (i ? last : p.angleZ))); was = c.face; last = p.angleZ;
          }
        }
        expect(lid).toBe(1); expect(aside).toBe(0); expect(gaze).toBeLessThan(0.02); expect(jump).toBeLessThan(0.6); // no change within a blink
        expect(total / 12).toBeGreaterThan(3.5); expect(total / 12).toBeLessThan(6); expect(seen.size).toBe(8);
        for (const never of ['angry', 'void', 'gloom', 'dark', 'teary']) expect(seen.has(never)).toBe(false);
      }
    });

    it('idle-expr (12/24): after a spoken line with its own expressions they come back, with and without the mouse on her', () => {
      const line = { version: 1, rate: 100, vowels: 'aiueo', w: Array.from({ length: 600 }, () => [1, 0, 0, 0, 0]), vol: Array.from({ length: 600 }, (_, i) => 0.5 + 0.5 * Math.sin(i / 8)) };
      for (const mouse of [false, true]) for (const seed of [1, 2, 3, 4, 5]) {
        const d = start(seed); if (mouse) d.setPointer(0.3, 0.1); for (let i = 0; i < 1200; i++) d.step(1 / 60);
        d.speak(new LipTrack(parseVowelTimeline(line)), { cues: [{ t: 0, expression: 'smile' }, { t: 3, expression: null }] });
        let i = 0; while (d.speaking && i++ < 1000) { d.step(1 / 60); if (d.speaking) expect(calmOf(d).face).toBeNull(); }
        expect(d.speaking).toBe(false); for (i = 0; !calmOf(d).face && i < 60 * 30; i++) d.step(1 / 60);
        expect(i / 60).toBeGreaterThan(4); expect(i / 60).toBeLessThan(20);
      }
    });

    it('survives export and import; malformed ones are refused', () => {
      const out = parseRig(serializeRig(createPortableRig(rig)));
      expect(out.idle).toEqual(rig.idle);
      for (const bad of [{ faces: { every: [8, 14], list: [{ expression: 1 }] } }, { faces: { every: [9, 3], list: [] } }, { rock: { size: 2, period: [0, 4], head: 1 } }])
        expect(() => validateRig({ ...createPortableRig(rig), idle: { ...rig.idle, ...bad } as never })).toThrow(/idle/);
    });
  });

  it('outpaint (12/23): the hat is complete, nothing but the painted background touches the top of the canvas, also when leaning', () => {
    expect(man.canvas).toEqual({ width: 2496, height: 1872 });
    for (const [id, p] of Object.entries(man.parts as Record<string, { rect: number[] }>)) if (id !== 'background') expect(p.rect[1], id).toBeGreaterThan(150);
    const hat = man.parts.hat.rect; expect(hat[1]).toBeLessThan(181); expect(hat[1]).toBeGreaterThan(172); // the old edge was at 208
    let top = 1e9;
    for (const bz of [-10, 0, 10]) for (const az of [-16.4, 0, 16.4]) for (const f of frames({ bodyAngleZ: bz, angleZ: az, angleY: 13.3, breath: 1 })) if (f.part.id === 'hat') for (let i = 1; i < f.positions.length; i += 2) top = Math.min(top, f.positions[i]);
    expect(top).toBeGreaterThan(0);
  });

  describe('eyelid (12/23): crease lines above the eyes', () => {
    const line = rig?.parts.find(p => p.id === 'eyelid_lines');
    it('lies between face and bangs, under the eyes, and moves exactly with face_base', () => {
      const part = (id: string) => rig.parts.find(p => p.id === id)!;
      expect(line!.deformer).toBe(part('face_base').deformer);
      expect(line!.zIndex).toBeGreaterThan(part('face_base').zIndex); expect(line!.zIndex).toBeLessThan(part('eyes_white').zIndex); expect(line!.zIndex).toBeLessThan(part('bangs').zIndex);
      // no movement of its own: only opacity
      for (const b of line!.keyforms) for (const f of b.forms) expect(f.offsets).toBeUndefined();
      const face = part('face_base'), r = meshRest(face), lr = meshRest(line!);
      const near = (x: number, y: number) => { let b = 1e9, k = 0; for (let i = 0; i < r.length; i += 2) { const d = Math.hypot(r[i] - x, r[i + 1] - y); if (d < b) { b = d; k = i; } } return k; };
      for (const p of [{ angleX: 10, angleY: 13, angleZ: 16, bodyAngleZ: 10 }, { angleX: -10, angleY: -22, angleZ: -16, bodyAngleZ: -10 }]) {
        const fr = frames(p), P = fr.find(f => f.part.id === 'face_base')!.positions.slice(), k = near(lr[0], lr[1]);
        const a = ev.mapPoint(line!.deformer!, r[k], r[k + 1]); expect(Math.hypot(a[0] - P[k], a[1] - P[k + 1])).toBeLessThan(0.1);
      }
    });
    it('is there with every open, half and jito eye, and gone only while the closed or smiling eyes (with their own crease) show', () => {
      for (const p of [{}, { eyeLOpen: 0.8, eyeROpen: 0.8 }, { eyeLOpen: 0.5, eyeROpen: 0.5 }, { 'exp:jito': 1 }, { eyeLOpen: 1.25, eyeROpen: 1.25 }] as Params[]) expect(op(p).eyelid_lines, JSON.stringify(p)).toBe(1);
      for (const p of [{ eyeLOpen: 0, eyeROpen: 0 }, { eyeSmile: 1 }, { 'exp:jito': 1, eyeLOpen: 0, eyeROpen: 0 }] as unknown as Params[]) expect(op(p).eyelid_lines, JSON.stringify(p)).toBe(0);
      for (let i = 0; i <= 60; i++) for (const s of [0, i / 60]) { const o = op(s ? { eyeSmile: s } : { eyeLOpen: i / 60, eyeROpen: i / 60 }), own = Math.max(o.eyes_closed, o.eyes_smile); expect(o.eyelid_lines + own).toBeCloseTo(1, 5); }
    });
  });

  it('no folded triangles over head × body extremes and all physics segments at ±1', () => {
    const seg = (s: number) => Object.fromEntries(PARAMS.filter(p => p.id.includes('#')).map(p => [p.id, s]));
    let total = 0;
    for (const ax of [-30, 0, 30]) for (const ay of [-30, 0, 30]) for (const az of [-30, 0, 30]) for (const bz of [-10, 10]) for (const s of [-1, 1]) {
      total += folds(frames({ angleX: ax, angleY: ay, angleZ: az, bodyAngleZ: bz, bodyAngleX: bz, ...seg(s) }));
    }
    expect(total).toBe(0);
  });

  it('physics moves the hair, wings and skirt within bounds when the head and body swing', () => {
    const d = new MotionDriver(7);
    d.applyRigConfig(rig);
    d.toggles = { ...d.toggles, breath: false, head: false, blink: false, gaze: false, physics: true };
    const rest = new Map(frames({}).map(f => [f.part.id, f.positions.slice()]));
    const mx: Record<string, number> = {};
    const dt = 1 / 60;
    for (let i = 0; i < 240; i++) {
      const s = Math.sin(2 * Math.PI * i * dt);
      d.overrides = { angleX: 30 * s, angleZ: 8 * s, bodyAngleZ: 6 * s };
      const p = d.step(dt);
      const pz = { ...p }; for (const k of Object.keys(pz)) if (k.includes('#')) pz[k] = 0;
      const a = ev.evaluate(p).map(f => [f.part.id, f.positions.slice()] as const);
      const b = new Map(ev.evaluate(pz).map(f => [f.part.id, f.positions]));
      for (const [id, P] of a) {
        const B = b.get(id)!;
        for (let k = 0; k < P.length; k += 2) mx[id] = Math.max(mx[id] ?? 0, Math.abs(P[k] - B[k]));
      }
    }
    void rest;
    // motion-plus (12/23): hair ×2.6, wings ×8 on the owner's request; this swing is far wilder than any motion clip
    for (const [id, lo, hi] of [['hair_back', 40, 75], ['hair_side', 40, 75], ['wing_left', 80, 230], ['wing_right', 80, 230], ['skirt', 2, 60]] as const) {
      expect(mx[id], id).toBeGreaterThan(lo);  // visibly moves
      expect(mx[id], id).toBeLessThan(hi);     // but does not fly off
    }
    expect(mx.face_base ?? 0).toBe(0);         // the face itself is not driven by physics
  });
});
