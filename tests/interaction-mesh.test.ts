// Stage 5-4 (E5 + E6): tests for keyframe interpolation, pointer-follow springs, preset & idle
// motions, deterministic seeded playback, bodyY hop deformer, C2 coordinate transform parity,
// C4 mesh metadata, and P5 performance budget.
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { canvasToViewport, deformerChainOf } from '../src/editor/mesh-overlay';
import { buildAutoRig, type PartsSpec } from '../src/engine/autorig';
import { RigEvaluator } from '../src/engine/deform';
import { sampleClip, sampleTrack, type Keyframe } from '../src/engine/keyframe';
import { ALL_MOTIONS, IDLE_MOTIONS, MOTIONS, MotionDriver } from '../src/engine/motion';
import { defaultParams, PARAM_BY_ID } from '../src/engine/params';
import type { PackedManifest } from '../src/server/pack-model';

const SPEC = 'models/tenshi/spec/parts.json';
const MAN = 'models/tenshi/build/manifest.json';
const ready = existsSync(SPEC) && existsSync(MAN);

describe('shared keyframe track interpolation (keyframe.ts)', () => {
  const track: Keyframe[] = [[0, 0], [1, 10], [3, -10]];

  it('interpolates linearly and clamps outside endpoints', () => {
    expect(sampleTrack(track, -1, 'linear')).toBe(0);
    expect(sampleTrack(track, 0, 'linear')).toBe(0);
    expect(sampleTrack(track, 0.25, 'linear')).toBeCloseTo(2.5, 6);
    expect(sampleTrack(track, 1, 'linear')).toBe(10);
    expect(sampleTrack(track, 2, 'linear')).toBeCloseTo(0, 6);
    expect(sampleTrack(track, 5, 'linear')).toBe(-10);
  });

  it('interpolates smoothly without overshooting neighboring keys', () => {
    expect(sampleTrack(track, 0, 'smooth')).toBe(0);
    expect(sampleTrack(track, 0.5, 'smooth')).toBeCloseTo(5, 6);
    expect(sampleTrack(track, 1, 'smooth')).toBe(10);
    for (let i = 0; i <= 40; i++) {
      const t = i / 40;
      const v = sampleTrack(track, t, 'smooth');
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(10);
    }
  });

  it('samples multi-track clips via sampleClip', () => {
    const out = sampleClip({ a: [[0, 0], [2, 10]], b: [[0, 1], [2, 3]] }, 1, 'linear');
    expect(out.a).toBeCloseTo(5, 6);
    expect(out.b).toBeCloseTo(2, 6);
  });
});

describe('E5 pointer interaction and spring dynamics', () => {
  it('hover steers gaze toward pointer and gently follows head, then relaxes when cleared', () => {
    const d = new MotionDriver(101);
    d.toggles = { breath: false, head: false, blink: false, gaze: false, physics: false, pointer: true };
    d.setPointer(1, 0.5, false);
    for (let i = 0; i < 60; i++) d.step(1 / 60);
    expect(d.out.gazeX).toBeGreaterThan(0.75);
    expect(d.out.gazeY).toBeGreaterThan(0.3);
    expect(d.out.angleX).toBeGreaterThan(3);
    expect(d.out.angleX).toBeLessThanOrEqual(8);

    d.clearPointer();
    for (let i = 0; i < 120; i++) d.step(1 / 60);
    expect(Math.abs(d.out.gazeX)).toBeLessThan(1e-3);
    expect(Math.abs(d.out.angleX)).toBeLessThan(1e-2);
  });

  it('left-drag drives full angleX/angleY (±30) and gazeX/gazeY via smooth 2-3Hz springs', () => {
    const d = new MotionDriver(202);
    d.toggles = { breath: false, head: false, blink: false, gaze: false, physics: false, pointer: true };
    d.setPointer(1, -0.8, true);
    let maxAx = 0;
    for (let i = 0; i < 90; i++) {
      d.step(1 / 60);
      if (d.out.angleX > maxAx) maxAx = d.out.angleX;
    }
    expect(d.out.angleX).toBeGreaterThan(27);
    expect(d.out.angleY).toBeLessThan(-21);
    expect(d.out.gazeX).toBeGreaterThan(0.95);
    expect(d.out.gazeY).toBeLessThan(-0.8);
    expect(d.out.bodyAngleX).toBeGreaterThan(4.5);
    expect(maxAx).toBeLessThanOrEqual(30); // clamped inside param range

    // Disabling pointer toggle immediately resets pointer springs to 0.
    d.toggles.pointer = false;
    d.step(1 / 60);
    expect(d.out.angleX).toBe(0);
    expect(d.out.gazeX).toBe(0);
  });
});

describe('E5 preset motions, idle variations, and seeded determinism', () => {
  it('exposes the 5 required preset motions and idle variations', () => {
    for (const id of ['nod', 'tilt', 'talk', 'breeze', 'hop']) {
      expect(MOTIONS[id], id).toBeDefined();
    }
    expect(Object.keys(IDLE_MOTIONS).length).toBeGreaterThanOrEqual(2);
  });

  it('plays every motion to completion with expected signature behavior', () => {
    const runClip = (id: string) => {
      const d = new MotionDriver(777);
      d.toggles = { breath: false, head: false, blink: false, gaze: false, physics: true, pointer: false };
      expect(d.playMotion(id)).toBe(true);
      expect(d.activeMotion).toBe(id);
      const dur = ALL_MOTIONS[id].duration;
      const samples: Record<string, number>[] = [];
      const steps = Math.ceil((dur + 0.25) * 60);
      for (let i = 0; i < steps; i++) {
        samples.push({ ...d.step(1 / 60) });
      }
      expect(d.activeMotion).toBeNull();
      expect(d.physics.settings.wind).toBe(0); // breeze must never leak wind into base settings
      return samples;
    };

    const nod = runClip('nod');
    expect(Math.min(...nod.map(s => s.angleY))).toBeLessThan(-10);

    const tilt = runClip('tilt');
    expect(Math.max(...tilt.map(s => s.angleZ))).toBeGreaterThan(15);

    const talk = runClip('talk');
    expect(Math.max(...talk.map(s => s.mouthOpen))).toBeGreaterThan(0.6);
    expect(talk[talk.length - 1].mouthOpen).toBe(0);

    const breeze = runClip('breeze');
    expect(Math.max(...breeze.map(s => Math.abs(s['hairBack#5'])))).toBeGreaterThan(0.05);

    const hop = runClip('hop');
    expect(Math.min(...hop.map(s => s.bodyY))).toBeLessThan(-10);
    expect(Math.max(...hop.map(s => s.bodyY))).toBeGreaterThan(75);
    expect(hop[hop.length - 1].bodyY).toBe(0);

    for (const idleId of Object.keys(IDLE_MOTIONS)) {
      const s = runClip(idleId);
      expect(s.length).toBeGreaterThan(60);
    }
  });

  it('produces bit-for-bit identical trajectories for the same seed', () => {
    const simulate = (seed: number) => {
      const d = new MotionDriver(seed);
      d.toggles = { breath: true, head: true, blink: true, gaze: true, physics: true, pointer: true, autoIdle: true };
      const trace: number[] = [];
      for (let i = 0; i < 60 * 12; i++) {
        if (i === 30) d.playMotion('nod');
        if (i === 180) d.triggerHop();
        if (i === 300) d.setPointer(0.6, -0.3, true);
        if (i === 360) d.clearPointer();
        const o = d.step(1 / 60);
        if (i % 10 === 0) {
          trace.push(o.angleX, o.angleY, o.angleZ, o.bodyY, o.eyeLOpen, o.gazeX, o['hairBack#5']);
        }
      }
      return trace;
    };

    const runA = simulate(20261215);
    const runB = simulate(20261215);
    const runC = simulate(99999999);
    expect(runA).toEqual(runB);
    expect(runA).not.toEqual(runC);
  });
});

describe('E6 mesh overlay coordinate projection (C2)', () => {
  it('matches WebGL2 vertex shader NDC-to-viewport mapping to < 1e-9 across views', () => {
    const views: [number, number, number, number][] = [
      [865, 250, 480, 417],   // face
      [415, 260, 1380, 1200], // upper
      [-825, -33, 3860, 3381], // full
    ];
    const W = 920, H = 800;
    const pts: [number, number][] = [[1105, 480], [920, 410], [1340, 1180], [800, 2600]];
    for (const view of views) {
      for (const [x, y] of pts) {
        const [sx, sy] = canvasToViewport(x, y, view, W, H);
        // WebGL2 VS: p = (aPos - uView.xy) / uView.zw; gl_Position = (2p.x - 1, 1 - 2p.y)
        const ndcX = ((x - view[0]) / view[2]) * 2 - 1;
        const ndcY = 1 - ((y - view[1]) / view[3]) * 2;
        // Viewport transform (top-left origin): vx = (ndcX * 0.5 + 0.5) * W, vy = (0.5 - ndcY * 0.5) * H
        const glVx = (ndcX * 0.5 + 0.5) * W;
        const glVy = (0.5 - ndcY * 0.5) * H;
        expect(Math.abs(sx - glVx)).toBeLessThan(1e-9);
        expect(Math.abs(sy - glVy)).toBeLessThan(1e-9);
      }
    }
  });
});

describe.skipIf(!ready)('tenshi E5 + E6 integration (bodyY, C2, C4, P2, P5)', () => {
  const spec = ready ? (JSON.parse(readFileSync(SPEC, 'utf8')) as PartsSpec) : null!;
  const man = ready ? (JSON.parse(readFileSync(MAN, 'utf8')) as PackedManifest) : null!;
  const rig = ready ? buildAutoRig(spec, man) : null!;
  const ev = ready ? new RigEvaluator(rig) : null!;

  it('bodyY translates the entire rig vertically and is strictly identity at 0', () => {
    expect(PARAM_BY_ID.has('bodyY')).toBe(true);
    const rest = ev.evaluate(defaultParams());
    const up = ev.evaluate({ ...defaultParams(), bodyY: 80 });
    for (let i = 0; i < rest.length; i++) {
      const r = rest[i].positions, u = up[i].positions;
      for (let k = 0; k < r.length; k += 2) {
        expect(u[k] - r[k]).toBeCloseTo(0, 5);
        expect(u[k + 1] - r[k + 1]).toBeCloseTo(-80, 5);
      }
    }
  });

  it('C2 + C4: deformed angleZ=30 vertices project identically in face view and mesh sizes match vertex buffers', () => {
    const frames = ev.evaluate({ ...defaultParams(), angleZ: 30 });
    const view: [number, number, number, number] = [1105 - 276, 490 - 240, 552, 480];
    const W = 920, H = 800;
    for (const f of frames) {
      const { cols, rows } = f.part.mesh;
      expect(cols).toBeGreaterThan(0);
      expect(rows).toBeGreaterThan(0);
      expect(f.positions.length).toBe((cols + 1) * (rows + 1) * 2);

      // Every part has a valid deformer chain ending at root.
      const chain = deformerChainOf(rig, f.part.deformer);
      expect(chain.length).toBeGreaterThan(0);
      expect(chain[chain.length - 1]).toBe('root');

      // Spot-check first, middle, last vertices for exact WebGL2 projection parity.
      for (const vi of [0, Math.floor(f.positions.length / 4) * 2, f.positions.length - 2]) {
        const x = f.positions[vi], y = f.positions[vi + 1];
        const [sx, sy] = canvasToViewport(x, y, view, W, H);
        const ndcX = ((x - view[0]) / view[2]) * 2 - 1;
        const ndcY = 1 - ((y - view[1]) / view[3]) * 2;
        expect(Math.abs(sx - (ndcX * 0.5 + 0.5) * W)).toBeLessThan(1e-9);
        expect(Math.abs(sy - (0.5 - ndcY * 0.5) * H)).toBeLessThan(1e-9);
      }
    }
  });

  it('P5: active drag + preset motion + physics + evaluate stays < 2.5 ms in Node', () => {
    const driver = new MotionDriver(54);
    driver.setPointer(0.8, 0.4, true);
    driver.playMotion('talk');
    for (let i = 0; i < 30; i++) ev.evaluate(driver.step(1 / 60));
    const n = 200;
    const t0 = performance.now();
    for (let i = 0; i < n; i++) ev.evaluate(driver.step(1 / 60));
    const avgMs = (performance.now() - t0) / n;
    expect(avgMs).toBeLessThan(2.5);
  });
});
