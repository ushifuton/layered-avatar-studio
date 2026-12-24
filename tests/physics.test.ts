// Stage 5-2 (E3): acceptance tests A1–A8 for PhysicsRig + integration checks P2/P3/P5 & SPEC §9.
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildAutoRig, type PartsSpec } from '../src/engine/autorig';
import { RigEvaluator } from '../src/engine/deform';
import { MotionDriver } from '../src/engine/motion';
import { defaultParams, PARAM_BY_ID } from '../src/engine/params';
import { PhysicsRig, TENSHI_CHAINS, type Stiffness } from '../src/engine/physics';

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('PhysicsRig (Task A: A1–A8)', () => {
  it('A1: settles below 2% of max deviation within 1.5s after angleZ 0->30 step', () => {
    const rig = new PhysicsRig(TENSHI_CHAINS);
    const dt = 1 / 60;
    const steps = 60 * 5;
    const hist: { t: number; out: Record<string, number> }[] = [];
    for (let i = 1; i <= steps; i++) {
      hist.push({ t: i * dt, out: rig.step(dt, { angleZ: 30 }) });
    }
    const keys = Object.keys(hist[0].out);
    let worstTime = 0;
    for (const k of keys) {
      const eq = hist[hist.length - 1].out[k];
      let maxDev = 0;
      for (const h of hist) maxDev = Math.max(maxDev, Math.abs(h.out[k] - eq));
      if (maxDev < 1e-6) continue;
      let lastOver = 0;
      for (const h of hist) {
        if (Math.abs(h.out[k] - eq) >= 0.02 * maxDev) lastOver = h.t;
      }
      worstTime = Math.max(worstTime, lastOver);
      expect(lastOver, `${k} settle time`).toBeLessThanOrEqual(1.5);
    }
    expect(worstTime).toBeGreaterThan(0);
  });

  it('A2: never diverges under 60s random inputs across 30/60/144/240 Hz', () => {
    const inputIds = ['angleX', 'angleY', 'angleZ', 'bodyAngleX', 'bodyAngleY', 'bodyAngleZ', 'weightShift'];
    for (const fps of [30, 60, 144, 240]) {
      const rig = new PhysicsRig(TENSHI_CHAINS, { intensity: 1.5, wind: 0.7 });
      const rng = mulberry32(12345 + fps);
      const dt = 1 / fps;
      let curParams: Record<string, number> = {};
      let nextChange = 0;
      const total = fps * 60;
      let nonFinite = 0;
      let maxAbs = 0;
      for (let i = 0; i < total; i++) {
        const t = i * dt;
        if (t >= nextChange) {
          curParams = {};
          for (const id of inputIds) {
            const d = PARAM_BY_ID.get(id)!;
            curParams[id] = d.min + rng() * (d.max - d.min);
          }
          nextChange = t + 0.5;
        }
        const out = rig.step(dt, curParams);
        for (const v of Object.values(out)) {
          if (!Number.isFinite(v)) nonFinite++;
          else if (Math.abs(v) > maxAbs) maxAbs = Math.abs(v);
        }
      }
      expect(nonFinite, `fps=${fps} non-finite`).toBe(0);
      expect(maxAbs, `fps=${fps} maxAbs`).toBeLessThanOrEqual(1 + 1e-12);
    }
  });

  it('A3: framerate independent between 1/60 and 1/144 (max diff <= 0.02)', () => {
    const inputAt = (t: number) => ({
      angleX: 25 * Math.sin(2 * Math.PI * 0.6 * t),
      angleZ: 20 * Math.cos(2 * Math.PI * 0.45 * t),
      bodyAngleZ: 6 * Math.sin(2 * Math.PI * 0.35 * t),
      bodyAngleX: 5 * Math.cos(2 * Math.PI * 0.5 * t),
    });
    const sim60 = new PhysicsRig(TENSHI_CHAINS);
    const sim144 = new PhysicsRig(TENSHI_CHAINS);
    const s60: Record<string, number>[] = [];
    const s144: Record<string, number>[] = [];
    // Common timestamps every 1/12 s (5 frames at 60Hz = 12 frames at 144Hz) over 5s.
    for (let i = 1; i <= 60 * 5; i++) {
      const o = sim60.step(1 / 60, inputAt(i / 60));
      if (i % 5 === 0) s60.push(o);
    }
    for (let i = 1; i <= 144 * 5; i++) {
      const o = sim144.step(1 / 144, inputAt(i / 144));
      if (i % 12 === 0) s144.push(o);
    }
    expect(s60.length).toBe(s144.length);
    let maxDiff = 0;
    for (let i = 0; i < s60.length; i++) {
      for (const c of TENSHI_CHAINS) {
        maxDiff = Math.max(maxDiff, Math.abs(s60[i][c.id] - s144[i][c.id]));
      }
    }
    expect(maxDiff).toBeLessThanOrEqual(0.02);
  });

  it('A4: hairBack tip peaks in 0.15–0.30s after angleX 0->30 step, and #1 peaks <= #5', () => {
    const rig = new PhysicsRig(TENSHI_CHAINS);
    const dt = 1 / 120;
    const peakT = [0, 0, 0, 0, 0];
    const peakV = [0, 0, 0, 0, 0];
    let tipPeakT = 0;
    let tipPeakV = 0;
    for (let i = 1; i <= 120 * 2; i++) {
      const t = i * dt;
      const out = rig.step(dt, { angleX: 30 });
      if (Math.abs(out.hairBack) > tipPeakV) {
        tipPeakV = Math.abs(out.hairBack);
        tipPeakT = t;
      }
      for (let k = 0; k < 5; k++) {
        const v = Math.abs(out[`hairBack#${k + 1}`]);
        if (v > peakV[k]) {
          peakV[k] = v;
          peakT[k] = t;
        }
      }
    }
    expect(tipPeakT).toBeGreaterThanOrEqual(0.15);
    expect(tipPeakT).toBeLessThanOrEqual(0.3);
    expect(peakT[0]).toBeLessThanOrEqual(peakT[4]);
  });

  it('A5: intensity 0 zeroes all outputs; intensity 2 scales A4 amplitude by 1.8–2.2x', () => {
    const rig0 = new PhysicsRig(TENSHI_CHAINS, { intensity: 0 });
    const rig1 = new PhysicsRig(TENSHI_CHAINS, { intensity: 1 });
    const rig2 = new PhysicsRig(TENSHI_CHAINS, { intensity: 2 });
    let max1 = 0;
    let max2 = 0;
    for (let i = 1; i <= 120; i++) {
      const o0 = rig0.step(1 / 60, { angleX: 30, angleZ: 20 });
      for (const v of Object.values(o0)) expect(v).toBe(0);
      const o1 = rig1.step(1 / 60, { angleX: 30 });
      const o2 = rig2.step(1 / 60, { angleX: 30 });
      max1 = Math.max(max1, Math.abs(o1.hairBack));
      max2 = Math.max(max2, Math.abs(o2.hairBack));
    }
    expect(max1).toBeGreaterThan(0);
    expect(max2).toBeLessThan(1); // not clipped
    const ratio = max2 / max1;
    expect(ratio).toBeGreaterThanOrEqual(1.8);
    expect(ratio).toBeLessThanOrEqual(2.2);
  });

  it('A6: wind=1 yields hairBack std in 0.05–0.3 over 10s; wind=0 yields < 0.001', () => {
    const runWind = (wind: number) => {
      const rig = new PhysicsRig(TENSHI_CHAINS, { wind });
      const vals: number[] = [];
      for (let i = 0; i < 60 * 10; i++) vals.push(rig.step(1 / 60, {}).hairBack);
      const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
      return Math.sqrt(vals.reduce((a, b) => a + (b - mean) ** 2, 0) / vals.length);
    };
    const std1 = runWind(1);
    const std0 = runWind(0);
    expect(std1).toBeGreaterThanOrEqual(0.05);
    expect(std1).toBeLessThanOrEqual(0.3);
    expect(std0).toBeLessThan(0.001);
  });

  it('A7: all zero inputs and zero wind stays strictly 0 (<= 1e-6)', () => {
    const rig = new PhysicsRig(TENSHI_CHAINS, { wind: 0 });
    let maxAbs = 0;
    for (let i = 0; i < 120; i++) {
      const out = rig.step(1 / 60, {});
      for (const v of Object.values(out)) maxAbs = Math.max(maxAbs, Math.abs(v));
    }
    expect(maxAbs).toBeLessThanOrEqual(1e-6);
  });

  it('A8: 7 chains average < 0.2 ms per 1/60s step over 10,000 runs', () => {
    const rig = new PhysicsRig(TENSHI_CHAINS, { wind: 0.3 });
    const p = { angleX: 15, angleZ: 10, bodyAngleZ: 4, bodyAngleX: 3 };
    // Warm up JIT briefly
    for (let i = 0; i < 200; i++) rig.step(1 / 60, p);
    const t0 = performance.now();
    for (let i = 0; i < 10000; i++) rig.step(1 / 60, p);
    const avgMs = (performance.now() - t0) / 10000;
    expect(avgMs).toBeLessThan(0.2);
  });

  it('matches natural frequencies for 1-segment chains (soft 0.85Hz, low 1.2Hz, mid 2.0Hz, high 3.2Hz)', () => {
    const expected: [Stiffness, number][] = [['soft', 0.85], ['low', 1.2], ['mid', 2.0], ['high', 3.2]];
    for (const [stiffness, hz] of expected) {
      const rig = new PhysicsRig([
        { id: 'c', inputs: [{ param: 'angleX', weight: 0.2, kind: 'x' }], segments: 1, length: 500, stiffness, drag: 0 },
      ]);
      // Small impulse then release
      rig.step(1 / 120, { angleX: 30 });
      const crossings: number[] = [];
      let prev = rig.step(1 / 120, { angleX: 0 }).c;
      for (let i = 2; i <= 120 * 4; i++) {
        const cur = rig.step(1 / 120, { angleX: 0 }).c;
        if (prev < 0 && cur >= 0) crossings.push(i / 120);
        prev = cur;
      }
      expect(crossings.length).toBeGreaterThanOrEqual(2);
      const period = crossings[1] - crossings[0];
      const measuredHz = 1 / period;
      // Damped frequency f_d = f0 * sqrt(1 - zeta^2) with zeta = 0.15 => ~0.989 * f0
      expect(measuredHz).toBeGreaterThan(hz * 0.9);
      expect(measuredHz).toBeLessThan(hz * 1.1);
    }
  });
});

describe('MotionDriver physics integration', () => {
  it('resets physics outputs to 0 when physics toggle is turned off', () => {
    const d = new MotionDriver();
    d.toggles = { breath: false, head: false, blink: false, gaze: false, physics: true };
    d.overrides = { angleZ: 25 };
    for (let i = 0; i < 30; i++) d.step(1 / 60);
    expect(Math.abs(d.out['hairBack#5'])).toBeGreaterThan(0.05);
    d.toggles.physics = false;
    d.step(1 / 60);
    expect(d.out['hairBack#5']).toBe(0);
    expect(d.out['hairBack#1']).toBe(0);
  });

  it('respects manual overrides without double-counting compatibility slider', () => {
    const d = new MotionDriver();
    d.toggles = { breath: false, head: false, blink: false, gaze: false, physics: true };
    d.overrides = { angleZ: 25, hairBack: 0.75 };
    for (let i = 0; i < 30; i++) d.step(1 / 60);
    expect(d.out.hairBack).toBe(0.75);
    for (let k = 1; k <= 5; k++) expect(d.out[`hairBack#${k}`]).toBe(0);
  });
});

const SPEC = 'models/tenshi/spec/parts.json';
const MAN = 'models/tenshi/build/manifest.json';
const ready = existsSync(SPEC) && existsSync(MAN);

describe.skipIf(!ready)('tenshi E3 rig integration (P2/P3/P5 & SPEC §9)', () => {
  const rig = ready
    ? buildAutoRig(JSON.parse(readFileSync(SPEC, 'utf8')) as PartsSpec, JSON.parse(readFileSync(MAN, 'utf8')))
    : null!;
  const ev = ready ? new RigEvaluator(rig) : null!;

  it('SPEC §9: skirt hem moves <= 10px sideways & ~0 vertical; apron <= 8px & ~0 vertical', () => {
    const restFrames = ev.evaluate(defaultParams());
    const maxFrames = ev.evaluate({
      ...defaultParams(),
      'skirtSway#1': 1, 'skirtSway#2': 1, 'skirtSway#3': 1,
      'apronSway#1': 1, 'apronSway#2': 1,
    });
    const measure = (id: string) => {
      const r = restFrames.find(f => f.part.id === id)!.positions;
      const m = maxFrames.find(f => f.part.id === id)!.positions;
      let maxDx = 0, maxDy = 0;
      for (let i = 0; i < r.length; i += 2) {
        maxDx = Math.max(maxDx, Math.abs(m[i] - r[i]));
        maxDy = Math.max(maxDy, Math.abs(m[i + 1] - r[i + 1]));
      }
      return { maxDx, maxDy };
    };
    const skirt = measure('skirt_front');
    const apron = measure('apron');
    expect(skirt.maxDx).toBeGreaterThan(5);
    expect(skirt.maxDx).toBeLessThanOrEqual(10.01);
    expect(skirt.maxDy).toBeLessThanOrEqual(0.05);
    expect(apron.maxDx).toBeGreaterThan(4);
    expect(apron.maxDx).toBeLessThanOrEqual(8.01);
    expect(apron.maxDy).toBeLessThanOrEqual(0.05);
  });

  it('P3 (G2-4): back hair tip vertex settles < 2% of max within 1.5s after angleX 0->30', () => {
    const driver = new MotionDriver();
    driver.toggles = { breath: false, head: false, blink: false, gaze: false, physics: true };
    driver.overrides = { angleX: 30 };
    const dt = 1 / 60;
    const tipX: number[] = [];
    const tipY: number[] = [];
    for (let i = 1; i <= 60 * 5; i++) {
      const frames = ev.evaluate(driver.step(dt));
      const f = frames.find(x => x.part.id === 'hair_back_L')!;
      // Bottom-most row center vertex
      const cols = f.part.mesh.cols;
      const rows = f.part.mesh.rows;
      const idx = (rows * (cols + 1) + Math.floor(cols / 2)) * 2;
      tipX.push(f.positions[idx]);
      tipY.push(f.positions[idx + 1]);
    }
    const eqX = tipX[tipX.length - 1];
    const eqY = tipY[tipY.length - 1];
    let maxDist = 0;
    const dists = tipX.map((x, i) => {
      const d = Math.hypot(x - eqX, tipY[i] - eqY);
      if (d > maxDist) maxDist = d;
      return d;
    });
    expect(maxDist).toBeGreaterThan(0.5);
    let lastOver = 0;
    for (let i = 0; i < dists.length; i++) {
      if (dists[i] >= 0.02 * maxDist) lastOver = (i + 1) * dt;
    }
    expect(lastOver).toBeLessThanOrEqual(1.5);
  });

  it('P7: normal head swing (angleX ±30, angleZ ±8, 1Hz, 3s) produces target hair sway amplitudes', () => {
    const driver = new MotionDriver();
    driver.toggles = { breath: false, head: false, blink: false, gaze: false, physics: true };
    const dt = 1 / 60;
    const partIds = ['hair_back_L', 'hair_back_R', 'hair_side_L', 'hair_side_R', 'bangs_L', 'bangs_R'];
    const maxDist: Record<string, number> = Object.fromEntries(partIds.map(id => [id, 0]));
    for (let i = 1; i <= 60 * 3; i++) {
      const t = i * dt;
      driver.overrides = {
        angleX: 30 * Math.sin(2 * Math.PI * 1 * t),
        angleZ: 8 * Math.sin(2 * Math.PI * 1 * t),
      };
      const pWith = driver.step(dt);
      const pZero = { ...pWith };
      for (const c of TENSHI_CHAINS) {
        pZero[c.id] = 0;
        for (let k = 1; k <= c.segments; k++) pZero[`${c.id}#${k}`] = 0;
      }
      const fWith = ev.evaluate(pWith);
      const fZero = ev.evaluate(pZero);
      for (const id of partIds) {
        const a = fWith.find(f => f.part.id === id)!.positions;
        const b = fZero.find(f => f.part.id === id)!.positions;
        for (let j = 0; j < a.length; j += 2) {
          const d = Math.hypot(a[j] - b[j], a[j + 1] - b[j + 1]);
          if (d > maxDist[id]) maxDist[id] = d;
        }
      }
    }
    const hairBack = Math.max(maxDist.hair_back_L, maxDist.hair_back_R);
    const hairSide = Math.max(maxDist.hair_side_L, maxDist.hair_side_R);
    const hairFront = Math.max(maxDist.bangs_L, maxDist.bangs_R);
    expect(hairBack).toBeGreaterThanOrEqual(20);
    expect(hairBack).toBeLessThanOrEqual(45);
    expect(hairSide).toBeGreaterThanOrEqual(12);
    expect(hairSide).toBeLessThanOrEqual(26);
    expect(hairFront).toBeGreaterThanOrEqual(3);
    expect(hairFront).toBeLessThanOrEqual(8);
  });

  it('P5: physics step + full rig evaluate averages < 2.5 ms in Node', () => {
    const driver = new MotionDriver();
    driver.physics.settings.wind = 0.4;
    for (let i = 0; i < 30; i++) ev.evaluate(driver.step(1 / 60));
    const n = 200;
    const t0 = performance.now();
    for (let i = 0; i < n; i++) ev.evaluate(driver.step(1 / 60));
    const avgMs = (performance.now() - t0) / n;
    expect(avgMs).toBeLessThan(2.5);
  });
});
