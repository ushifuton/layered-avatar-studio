// Stage 5-5: rig.layered.json portable export, validation, re-import round-trip fidelity,
// AutoRigOptions persistence, MotionDriver config round-trip, and P5 performance verification.
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildAutoRig, DEFAULT_AUTORIG, mergeAutoRigOptions, type PartsSpec } from '../src/engine/autorig';
import { RigEvaluator } from '../src/engine/deform';
import { ALL_MOTIONS, EXPRESSIONS, MotionDriver } from '../src/engine/motion';
import { defaultParams, PARAMS, type Params } from '../src/engine/params';
import { TENSHI_CHAINS } from '../src/engine/physics';
import { createPortableRig, parseRig, serializeRig, summarizeRig, validateRig } from '../src/engine/rig-io';
import type { LayeredRig } from '../src/engine/rig-types';
import { modelsPlugin } from '../src/server/models';
import type { PackedManifest } from '../src/server/pack-model';

const SPEC = 'models/tenshi/spec/parts.json';
const MAN = 'models/tenshi/build/manifest.json';
const RIG_FILE = 'models/tenshi/rig.layered.json';
const ready = existsSync(SPEC) && existsSync(MAN);

function minimalRig(): LayeredRig {
  return {
    version: 1,
    model: 'mini',
    canvas: { width: 200, height: 300 },
    deformers: [
      {
        type: 'rotation',
        id: 'root',
        parent: null,
        pivot: [100, 150],
        keyforms: [{ axes: [{ param: 'angleZ', keys: [-30, 30] }], forms: [{ angle: -15 }, { angle: 15 }] }],
      },
      {
        type: 'warp',
        id: 'w1',
        parent: 'root',
        rect: [0, 0, 200, 300],
        cols: 2,
        rows: 2,
        keyforms: [{ axes: [{ param: 'breath', keys: [0, 1] }], forms: [{}, { offsets: new Array(18).fill(0) }] }],
      },
    ],
    parts: [
      {
        id: 'p1',
        file: 'build/parts/p1.png',
        zIndex: 10,
        rect: [50, 50, 100, 100],
        deformer: 'w1',
        mesh: { cols: 2, rows: 2 },
        visible: true,
        keyforms: [],
      },
    ],
    ghosts: [{ id: 'p1', zIndex: 20, opacity: 0.35 }],
  };
}

describe('rig-io validation and schema checks (5-5)', () => {
  it('round-trips a minimal rig with full portable metadata', () => {
    const portable = createPortableRig(minimalRig());
    const json = serializeRig(portable);
    const parsed = parseRig(json);
    expect(parsed).toEqual(portable);
    const sum = summarizeRig(parsed);
    expect(sum.parts).toBe(1);
    expect(sum.deformers).toBe(2);
    expect(sum.ghosts).toBe(1);
    expect(sum.parameters).toBe(PARAMS.length);
    expect(sum.physicsChains).toBe(TENSHI_CHAINS.length);
    expect(sum.expressions).toBe(Object.keys(EXPRESSIONS).length);
    expect(sum.motions).toBe(Object.keys(ALL_MOTIONS).length);
    expect(sum.hasAutoRigOptions).toBe(true);
  });

  it('rejects malformed rigs (bad version, cycle, missing parent, bad offset length)', () => {
    const badVer = { ...minimalRig(), version: 2 };
    expect(() => validateRig(badVer)).toThrow(/unsupported version/);

    const missingParent = minimalRig();
    missingParent.deformers[1].parent = 'does_not_exist';
    expect(() => validateRig(missingParent)).toThrow(/missing parent/);

    const cycle = minimalRig();
    cycle.deformers[0].parent = 'w1';
    expect(() => validateRig(cycle)).toThrow(/cycle/);

    const badOffsets = minimalRig();
    if (badOffsets.deformers[1].type === 'warp') {
      badOffsets.deformers[1].keyforms[0].forms[1] = { offsets: [1, 2, 3] };
    }
    expect(() => validateRig(badOffsets)).toThrow(/offsets length/);

    const badPartDef = minimalRig();
    badPartDef.parts[0].deformer = 'unknown_def';
    expect(() => validateRig(badPartDef)).toThrow(/missing deformer/);
  });

  it('fills missing AutoRigOptions fields conservatively from DEFAULT_AUTORIG', () => {
    const base = minimalRig();
    const partial = { ...base, autoRigOptions: { turnYaw: 20 } };
    const parsed = validateRig(partial);
    expect(parsed.autoRigOptions?.turnYaw).toBe(20);
    expect(parsed.autoRigOptions?.turnPitch).toBe(DEFAULT_AUTORIG.turnPitch);
    expect(parsed.autoRigOptions?.physicsGain).toEqual(DEFAULT_AUTORIG.physicsGain);
    expect(parsed.autoRigOptions?.eyeSmileShut).toBe(DEFAULT_AUTORIG.eyeSmileShut);
  });

  it('modelsPlugin serves rig.layered.json read-only (GET allowed, POST/PUT ignored, disallowed paths 404)', async () => {
    type Middleware = (req: { url?: string; method?: string }, res: { statusCode: number; setHeader: (k: string, v: string) => void; end: () => void }, next: () => void) => void;
    let mw: Middleware | null = null;
    const plugin = modelsPlugin(resolve('.'));
    (plugin.configureServer as (srv: unknown) => void)({
      config: { logger: { info: () => {}, error: () => {} } },
      middlewares: { use: (fn: Middleware) => { mw = fn; } },
    });
    expect(mw).not.toBeNull();

    // Non-GET requests must pass through to next() (no write endpoint).
    let passed = false;
    mw!({ url: '/models/tenshi/rig.layered.json', method: 'POST' }, { statusCode: 200, setHeader: () => {}, end: () => {} }, () => { passed = true; });
    expect(passed).toBe(true);

    let passedPut = false;
    mw!({ url: '/models/tenshi/rig.layered.json', method: 'PUT' }, { statusCode: 200, setHeader: () => {}, end: () => {} }, () => { passedPut = true; });
    expect(passedPut).toBe(true);

    // Disallowed model path gets 404.
    const badRes = { statusCode: 200, setHeader: () => {}, end: () => {} };
    mw!({ url: '/models/tenshi/handoff/5-agy-handoff.md', method: 'GET' }, badRes, () => {});
    expect(badRes.statusCode).toBe(404);
  });
});

describe.skipIf(!ready)('tenshi 5-5 portable rig export & round-trip fidelity', () => {
  const spec = ready ? (JSON.parse(readFileSync(SPEC, 'utf8')) as PartsSpec) : null!;
  const man = ready ? (JSON.parse(readFileSync(MAN, 'utf8')) as PackedManifest) : null!;
  const autoRig = ready ? buildAutoRig(spec, man) : null!;
  const portable = ready ? createPortableRig(autoRig) : null!;
  const serialized = ready ? serializeRig(portable) : '';
  const reimported = ready ? parseRig(serialized) : null!;

  it('includes all deformers (incl. body_twist, body_twist_back, root/bodyY), ghosts, params, physics, expressions, and motions', () => {
    const defIds = new Set(reimported.deformers.map(d => d.id));
    for (const id of ['root', 'body_roll', 'body_group', 'body_twist', 'body_twist_back', 'head_group', 'face_group', 'face_features', 'turn_bangs', 'turn_side', 'turn_back', 'hair_back_sway', 'skirt_sway', 'arm_L_group', 'arm_R_group']) {
      expect(defIds.has(id), id).toBe(true);
    }
    const root = reimported.deformers.find(d => d.id === 'root')!;
    expect(root.keyforms.some(k => k.axes.some(a => a.param === 'bodyY'))).toBe(true);

    const twist = reimported.deformers.find(d => d.id === 'body_twist')!;
    expect(twist.keyforms.some(k => k.axes.some(a => a.param === 'chest#1'))).toBe(true);

    expect(reimported.parts.length).toBe(autoRig.parts.length);
    expect(reimported.ghosts).toEqual(autoRig.ghosts);
    expect(reimported.ghosts?.map(g => g.id).sort()).toEqual(['brow_L', 'brow_R']);
    expect(reimported.ghosts?.[0].opacity).toBeCloseTo(0.35, 6);

    expect(reimported.parameters).toEqual(PARAMS);
    expect(reimported.physics?.chains).toEqual(TENSHI_CHAINS);
    expect(reimported.physics?.settings).toEqual({ intensity: 1, wind: 0 });
    expect(reimported.expressions).toEqual(EXPRESSIONS);
    expect(reimported.motions).toEqual(ALL_MOTIONS);
    expect(reimported.autoRigOptions).toEqual(mergeAutoRigOptions(DEFAULT_AUTORIG));
  });

  it('matches buildAutoRig to 0.0 px across rest pose and 12 posed configurations', () => {
    const evAuto = new RigEvaluator(autoRig);
    const evReimp = new RigEvaluator(reimported);

    const poses: Params[] = [
      defaultParams(),
      { ...defaultParams(), angleX: 30, angleY: -20, angleZ: 15 },
      { ...defaultParams(), angleX: -30, angleY: 25, angleZ: -20 },
      { ...defaultParams(), bodyAngleX: 10, bodyAngleY: -8, bodyAngleZ: 8, weightShift: 0.8 },
      { ...defaultParams(), bodyAngleX: -10, bodyAngleY: 10, bodyAngleZ: -10, 'chest#1': 0.9 },
      { ...defaultParams(), bodyY: 95, armLiftL: 0.4, armLiftR: 0.4, eyeLSmile: 0.7, eyeRSmile: 0.7 },
      { ...defaultParams(), bodyY: -40, elbowBendL: 0.8, elbowBendR: 0.6 },
      { ...defaultParams(), eyeLOpen: 0, eyeROpen: 0, mouthOpen: 0.85, mouthForm: -0.5 },
      { ...defaultParams(), eyeLOpen: 1.25, eyeROpen: 1.25, 'exp:surprise': 1, browY: 0.8 },
      { ...defaultParams(), 'exp:pout': 1, browForm: -0.8, mouthForm: 0.6, blush: 0.5 },
      {
        ...defaultParams(),
        'hairBack#1': 0.5, 'hairBack#2': 0.6, 'hairBack#3': 0.7, 'hairBack#4': 0.8, 'hairBack#5': 0.9,
        'hairSideL#4': -0.6, 'hairSideR#4': 0.6, 'skirtSway#3': 0.8, 'apronSway#2': -0.8,
      },
      { ...defaultParams(), breath: 1, gazeX: -0.8, gazeY: 0.6, browAngle: 0.7 },
    ];

    let maxPosDiff = 0;
    let maxOpDiff = 0;
    for (const pose of poses) {
      const fa = evAuto.evaluate(pose);
      const fb = evReimp.evaluate(pose);
      expect(fb.length).toBe(fa.length);
      for (let i = 0; i < fa.length; i++) {
        expect(fb[i].part.id).toBe(fa[i].part.id);
        maxOpDiff = Math.max(maxOpDiff, Math.abs(fb[i].opacity - fa[i].opacity));
        const pa = fa[i].positions;
        const pb = fb[i].positions;
        expect(pb.length).toBe(pa.length);
        for (let k = 0; k < pa.length; k++) {
          const d = Math.abs(pb[k] - pa[k]);
          if (d > maxPosDiff) maxPosDiff = d;
        }
      }
    }
    expect(maxPosDiff).toBe(0);
    expect(maxOpDiff).toBe(0);
  });

  it('preserves tuned AutoRigOptions, physics settings, custom expressions, and custom motions through round-trip', () => {
    const tunedOpt = mergeAutoRigOptions({
      turnYaw: 22,
      turnPitch: 12,
      bodyTurnYaw: 11,
      hairBackSwayPx: 54,
      browGhost: 0.55,
      eyeSmileShut: 0.52,
    });
    const tunedBase = buildAutoRig(spec, man, tunedOpt);
    const customExpressions = {
      ...EXPRESSIONS,
      customGrin: { label: 'ニヤリ', p: { mouthForm: -0.9, eyeLSmile: 0.4, blush: 0.5 } },
    };
    const customMotions = {
      ...ALL_MOTIONS,
      quickWave: {
        id: 'quickWave',
        label: '手振り',
        duration: 1.2,
        interp: 'smooth' as const,
        tracks: { armLiftR: [[0, 0], [0.4, 0.8], [0.8, 0.3], [1.2, 0]] as [number, number][] },
      },
    };
    const customPhysics = {
      chains: TENSHI_CHAINS.map(c => (c.id === 'hairBack' ? { ...c, drag: 0.42 } : c)),
      settings: { intensity: 1.45, wind: 0.35 },
    };

    const exported = createPortableRig(tunedBase, {
      physics: customPhysics,
      expressions: customExpressions,
      motions: customMotions,
    });
    const roundTripped = parseRig(serializeRig(exported));

    expect(roundTripped.autoRigOptions).toEqual(tunedOpt);
    expect(roundTripped.ghosts?.[0].opacity).toBeCloseTo(0.55, 6);
    expect(roundTripped.physics).toEqual(customPhysics);
    expect(roundTripped.expressions?.customGrin).toEqual(customExpressions.customGrin);
    expect(roundTripped.motions?.quickWave).toEqual(customMotions.quickWave);

    // Confirm tuned geometry actually differs from default auto rig AND survives round-trip identically.
    const evDef = new RigEvaluator(autoRig);
    const evTuned = new RigEvaluator(tunedBase);
    const evRT = new RigEvaluator(roundTripped);
    const pose = { ...defaultParams(), angleX: 30, bodyAngleX: 10 };
    const fDef = evDef.evaluate(pose).find(f => f.part.id === 'head_base')!.positions;
    const fTuned = evTuned.evaluate(pose).find(f => f.part.id === 'head_base')!.positions;
    const fRT = evRT.evaluate(pose).find(f => f.part.id === 'head_base')!.positions;

    let diffFromDefault = 0;
    let diffFromTuned = 0;
    for (let i = 0; i < fTuned.length; i++) {
      diffFromDefault = Math.max(diffFromDefault, Math.abs(fTuned[i] - fDef[i]));
      diffFromTuned = Math.max(diffFromTuned, Math.abs(fRT[i] - fTuned[i]));
    }
    expect(diffFromDefault).toBeGreaterThan(5);
    expect(diffFromTuned).toBe(0);

    // Confirm MotionDriver reproduces identical seeded trajectories using re-imported physics, expression, and motion.
    const runDriver = (rigCfg: LayeredRig) => {
      const d = new MotionDriver(552026);
      d.applyRigConfig(rigCfg);
      d.expression = 'customGrin';
      expect(d.playMotion('quickWave')).toBe(true);
      expect(d.physics.settings.intensity).toBeCloseTo(1.45, 6);
      expect(d.physics.settings.wind).toBeCloseTo(0.35, 6);
      const trace: number[] = [];
      for (let i = 0; i < 180; i++) {
        const o = d.step(1 / 60);
        if (i % 6 === 0) trace.push(o.armLiftR, o.mouthForm, o.blush, o['hairBack#5']);
      }
      return trace;
    };
    const tA = runDriver(exported);
    const tB = runDriver(roundTripped);
    expect(tA).toEqual(tB);
    expect(Math.max(...tA)).toBeGreaterThan(0.5); // armLiftR / blush active
  });

  it('verifies exported models/tenshi/rig.layered.json on disk matches buildAutoRig exactly', () => {
    if (!existsSync(RIG_FILE)) return;
    const diskRig = parseRig(readFileSync(RIG_FILE, 'utf8'));
    const evAuto = new RigEvaluator(autoRig);
    const evDisk = new RigEvaluator(diskRig);
    for (const p of [defaultParams(), { ...defaultParams(), angleX: 25, bodyAngleX: -8, bodyY: 50, mouthOpen: 0.7 }]) {
      const a = evAuto.evaluate(p);
      const b = evDisk.evaluate(p);
      expect(b.length).toBe(a.length);
      for (let i = 0; i < a.length; i++) {
        for (let k = 0; k < a[i].positions.length; k++) {
          expect(b[i].positions[k]).toBe(a[i].positions[k]);
        }
        expect(b[i].opacity).toBe(a[i].opacity);
      }
    }
  });

  it('P5: re-imported rig + MotionDriver averages < 2.5 ms/frame in Node', () => {
    const ev = new RigEvaluator(reimported);
    const driver = new MotionDriver(55);
    driver.applyRigConfig(reimported);
    driver.setPointer(0.7, -0.3, true);
    driver.playMotion('breeze');
    for (let i = 0; i < 30; i++) ev.evaluate(driver.step(1 / 60));
    const n = 200;
    const t0 = performance.now();
    for (let i = 0; i < n; i++) ev.evaluate(driver.step(1 / 60));
    const avgMs = (performance.now() - t0) / n;
    expect(avgMs).toBeLessThan(2.5);
  });
});
