// Stage 5-3 (E4): body cylinder twist, whole-body lean counter-movement, weightShift, chest physics,
// rest-pose parity (P2), SPEC §9 lower-body stability, and P5 performance budget.
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildAutoRig, DEFAULT_AUTORIG, type PartsSpec } from '../src/engine/autorig';
import { RigEvaluator } from '../src/engine/deform';
import { MotionDriver } from '../src/engine/motion';
import { defaultParams, PARAM_BY_ID } from '../src/engine/params';
import { PhysicsRig, TENSHI_CHAINS } from '../src/engine/physics';
import type { PackedManifest } from '../src/server/pack-model';

const SPEC = 'models/tenshi/spec/parts.json';
const MAN = 'models/tenshi/build/manifest.json';
const ready = existsSync(SPEC) && existsSync(MAN);

describe('E4 chest physics chain', () => {
  it('exists in TENSHI_CHAINS and PARAMS with 1 segment, high stiffness, and wind immunity', () => {
    const chest = TENSHI_CHAINS.find(c => c.id === 'chest');
    expect(chest).toBeDefined();
    expect(chest!.segments).toBe(1);
    expect(chest!.stiffness).toBe('high');
    expect(PARAM_BY_ID.has('chest')).toBe(true);
    expect(PARAM_BY_ID.has('chest#1')).toBe(true);

    // Wind alone must not jiggle the chest.
    const rig = new PhysicsRig(TENSHI_CHAINS, { wind: 1 });
    let maxChest = 0;
    for (let i = 0; i < 60 * 5; i++) {
      const o = rig.step(1 / 60, {});
      maxChest = Math.max(maxChest, Math.abs(o.chest), Math.abs(o['chest#1']));
    }
    expect(maxChest).toBeLessThanOrEqual(1e-6);
  });

  it('responds to bodyAngleY/bodyAngleZ step and settles < 2% well within 1.5s', () => {
    const rig = new PhysicsRig(TENSHI_CHAINS);
    const dt = 1 / 60;
    const hist: number[] = [];
    for (let i = 1; i <= 60 * 4; i++) {
      hist.push(rig.step(dt, { bodyAngleY: -10, bodyAngleZ: 8 })['chest#1']);
    }
    const eq = hist[hist.length - 1];
    let maxDev = 0;
    for (const v of hist) maxDev = Math.max(maxDev, Math.abs(v - eq));
    expect(maxDev).toBeGreaterThan(0.05);
    let lastOver = 0;
    for (let i = 0; i < hist.length; i++) {
      if (Math.abs(hist[i] - eq) >= 0.02 * maxDev) lastOver = (i + 1) * dt;
    }
    expect(lastOver).toBeLessThanOrEqual(1.5);
  });

  it('does not double-drive physics inputs or chest compatibility slider in MotionDriver', () => {
    const d = new MotionDriver();
    d.toggles = { breath: false, head: false, blink: false, gaze: false, physics: true };
    d.overrides = { bodyAngleX: 10, bodyAngleZ: 10 };
    for (let i = 0; i < 20; i++) d.step(1 / 60);
    // Body lean keyforms must not overwrite head angleX/angleZ params (no physics double-driving).
    expect(d.out.angleX).toBe(0);
    expect(d.out.angleZ).toBe(0);
    expect(d.out.chest).toBe(0);
    expect(Math.abs(d.out['chest#1'])).toBeGreaterThan(0.01);

    // Manual override on `chest` suppresses `chest#1`.
    d.overrides = { bodyAngleZ: 10, chest: 0.6 };
    d.step(1 / 60);
    expect(d.out.chest).toBe(0.6);
    expect(d.out['chest#1']).toBe(0);
  });
});

describe.skipIf(!ready)('tenshi E4 body lean & twist integration', () => {
  const spec = ready ? (JSON.parse(readFileSync(SPEC, 'utf8')) as PartsSpec) : null!;
  const man = ready ? (JSON.parse(readFileSync(MAN, 'utf8')) as PackedManifest) : null!;
  const rig = ready ? buildAutoRig(spec, man) : null!;
  const ev = ready ? new RigEvaluator(rig) : null!;
  const waist = spec?.anchorPoints.waist_center ?? [1100, 1190];
  const neck = spec?.anchorPoints.neck_base ?? [1105, 680];

  it('deformer tree wires torso/arms/bowtie under body_twist and back hair under body_twist_back', () => {
    const byId = new Map(rig.deformers.map(d => [d.id, d]));
    expect(byId.get('body_twist')?.parent).toBe('body_group');
    expect(byId.get('body_twist_back')?.parent).toBe('hair_follow');
    expect(byId.get('turn_back')?.parent).toBe('body_twist_back');
    expect(byId.get('arm_L_group')?.parent).toBe('body_twist');
    expect(byId.get('arm_R_group')?.parent).toBe('body_twist');
    expect(byId.get('bow_sway')?.parent).toBe('body_twist');
    expect(rig.parts.find(p => p.id === 'torso')?.deformer).toBe('body_twist');
    // Every part points to a valid deformer.
    for (const p of rig.parts) {
      if (p.deformer) expect(byId.has(p.deformer), p.id).toBe(true);
    }
  });

  it('rest pose is strictly identity for body_twist, body_twist_back, body_group, and body_roll', () => {
    ev.evaluate(defaultParams());
    for (const id of ['body_roll', 'body_group', 'body_twist', 'body_twist_back', 'head_group', 'neck_follow', 'arm_L_group', 'arm_R_group']) {
      for (const [x, y] of [[waist[0], neck[1]], [waist[0], neck[1] + 250], [waist[0] - 250, 900], [waist[0] + 250, 900]]) {
        const [mx, my] = ev.mapPoint(id, x, y);
        expect(mx).toBeCloseTo(x, 6);
        expect(my).toBeCloseTo(y, 6);
      }
    }
  });

  it('bodyAngleX ±10 creates 3D cylinder twist (front chest > outer edges) and opposite back-hair parallax', () => {
    ev.evaluate({ ...defaultParams(), bodyAngleX: 10 });
    const [cx] = ev.mapPoint('body_twist', waist[0], neck[1] + 240);
    const [lx] = ev.mapPoint('body_twist', waist[0] - 240, neck[1] + 240);
    const [rx] = ev.mapPoint('body_twist', waist[0] + 240, neck[1] + 240);
    const dCenter = cx - waist[0];
    const dLeft = lx - (waist[0] - 240);
    const dRight = rx - (waist[0] + 240);
    // Front of cylinder shifts significantly more to the right than the silhouette rims.
    expect(dCenter).toBeGreaterThan(30);
    expect(dCenter - dLeft).toBeGreaterThan(20);
    expect(dCenter - dRight).toBeGreaterThan(20);

    // Back hair behind torso has negative depth -> moves less right than body_group (opposing parallax).
    const [bgX] = ev.mapPoint('body_group', waist[0], neck[1] + 240);
    const [bhX] = ev.mapPoint('body_twist_back', waist[0], neck[1] + 240);
    expect(bhX - waist[0]).toBeLessThan(bgX - waist[0] + 6); // back hair trails behind front chest
    expect(dCenter - (bhX - waist[0])).toBeGreaterThan(25);
  });

  it('bodyAngleZ ±10 tilts torso while head counter-stabilizes, arms counter-hang, and lower legs stay planted', () => {
    const rest = ev.evaluate(defaultParams());
    const lean = ev.evaluate({ ...defaultParams(), bodyAngleZ: 10 });

    // Torso top-center shifts right, lower legs (y >= waist + 500) stay strictly at 0px.
    const legRest = rest.find(f => f.part.id === 'leg_L')!.positions;
    const legLean = lean.find(f => f.part.id === 'leg_L')!.positions;
    let maxLowerLegDiff = 0;
    for (let i = 0; i < legRest.length; i += 2) {
      if (legRest[i + 1] >= waist[1] + 500) {
        maxLowerLegDiff = Math.max(maxLowerLegDiff, Math.hypot(legLean[i] - legRest[i], legLean[i + 1] - legRest[i + 1]));
      }
    }
    expect(maxLowerLegDiff).toBeLessThan(1e-4);

    // Measure effective tilt angles of torso vs head vs upper arm via two-point vectors.
    const angleOf = (defId: string, p0: [number, number], p1: [number, number]) => {
      const a = ev.mapPoint(defId, p0[0], p0[1]);
      const b = ev.mapPoint(defId, p1[0], p1[1]);
      return Math.atan2(b[0] - a[0], a[1] - b[1]) * (180 / Math.PI); // clockwise tilt deg from vertical up
    };
    const torsoTilt = angleOf('body_twist', [waist[0], waist[1]], [waist[0], neck[1]]);
    const headTilt = angleOf('head_group', [neck[0], neck[1]], [neck[0], neck[1] - 250]);
    const armTilt = angleOf('arm_L_group', [845, 1150], [845, 915]);
    expect(torsoTilt).toBeGreaterThan(5);
    expect(headTilt).toBeGreaterThan(1);
    expect(headTilt).toBeLessThan(torsoTilt - 1.5); // counter-stabilized
    expect(armTilt).toBeLessThan(torsoTilt - 2); // arms hang toward gravity
  });

  it('weightShift ±1 shifts upper body laterally while skirt hem and lower legs stay planted (SPEC §9)', () => {
    const rest = ev.evaluate(defaultParams());
    const shifted = ev.evaluate({ ...defaultParams(), weightShift: 1 });

    const [tx] = ev.mapPoint('body_twist', waist[0], neck[1] + 200);
    expect(tx - waist[0]).toBeGreaterThan(18);

    // Skirt hem (bottom row of skirt_front, y > waist + 500) stays planted.
    const sfR = rest.find(f => f.part.id === 'skirt_front')!.positions;
    const sfS = shifted.find(f => f.part.id === 'skirt_front')!.positions;
    let maxHemDiff = 0;
    for (let i = 0; i < sfR.length; i += 2) {
      if (sfR[i + 1] >= waist[1] + 500) {
        maxHemDiff = Math.max(maxHemDiff, Math.hypot(sfS[i] - sfR[i], sfS[i + 1] - sfR[i + 1]));
      }
    }
    expect(maxHemDiff).toBeLessThan(1e-4);
  });

  it('chest#1 deforms chest region vertically without moving collar, sleeves, waist, or legs', () => {
    ev.evaluate({ ...defaultParams(), 'chest#1': 1 });
    const [cx, cy] = ev.mapPoint('body_twist', waist[0], neck[1] + 250);
    expect(cx).toBeCloseTo(waist[0], 4);
    expect(cy - (neck[1] + 250)).toBeGreaterThan(DEFAULT_AUTORIG.chestBouncePx * 0.85);
    expect(cy - (neck[1] + 250)).toBeLessThanOrEqual(DEFAULT_AUTORIG.chestBouncePx + 0.1);

    // Collar, waist, and sleeve outer points are untouched.
    for (const [x, y] of [
      [waist[0], neck[1]],
      [waist[0], waist[1]],
      [820, neck[1] + 250],
      [1380, neck[1] + 250],
    ]) {
      const [mx, my] = ev.mapPoint('body_twist', x, y);
      expect(Math.hypot(mx - x, my - y)).toBeLessThan(0.05);
    }
  });

  it('P5: full frame with active body lean + head turn + physics averages < 2.5 ms in Node', () => {
    const driver = new MotionDriver();
    driver.physics.settings.wind = 0.4;
    driver.overrides = { bodyAngleX: 7, bodyAngleY: -4, bodyAngleZ: 6, weightShift: 0.5 };
    for (let i = 0; i < 30; i++) ev.evaluate(driver.step(1 / 60));
    const n = 200;
    const t0 = performance.now();
    for (let i = 0; i < n; i++) ev.evaluate(driver.step(1 / 60));
    const avgMs = (performance.now() - t0) / n;
    expect(avgMs).toBeLessThan(2.5);
  });
});
