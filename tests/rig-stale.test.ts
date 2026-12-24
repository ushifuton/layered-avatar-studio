// Stage 6-A: stale rig.layered.json guard. selectRig must reject a rig whose canvas / part id set /
// part rects disagree with the current packed manifest, and fall back to the auto rig.
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildAutoRig, type PartsSpec } from '../src/engine/autorig';
import { RigEvaluator } from '../src/engine/deform';
import { selectRig } from '../src/engine/load';
import { defaultParams } from '../src/engine/params';
import { checkRigFreshness, createPortableRig, serializeRig } from '../src/engine/rig-io';
import type { PackedManifest } from '../src/server/pack-model';

const SPEC = 'models/tenshi/spec/parts.json';
const MAN = 'models/tenshi/build/manifest.json';
const RIG_FILE = 'models/tenshi/rig.layered.json';
const ready = existsSync(SPEC) && existsSync(MAN);

describe.skipIf(!ready)('6-A stale rig guard', () => {
  const spec = (ready ? JSON.parse(readFileSync(SPEC, 'utf8')) : null) as PartsSpec;
  const man = (ready ? JSON.parse(readFileSync(MAN, 'utf8')) : null) as PackedManifest;
  const fresh = () => JSON.parse(serializeRig(createPortableRig(buildAutoRig(spec, man)))) as any;
  const rest = (rig: Parameters<typeof RigEvaluator.prototype.evaluate> extends never ? never : any) => {
    const ev = new RigEvaluator(rig);
    return ev.evaluate(defaultParams()).map(f => [f.part.id, Array.from(f.positions), f.opacity]);
  };
  const autoRest = rest(buildAutoRig(spec, man));

  it('no file: auto rig, no stale report, same rest pose', () => {
    const r = selectRig(null, spec, man);
    expect(r.rigSource).toBe('auto');
    expect(r.staleReport).toBeUndefined();
    expect(rest(r.rig)).toEqual(autoRest);
  });

  it('matching file: used as-is (file), rest pose unchanged', () => {
    const raw = fresh();
    const r = selectRig(raw, spec, man);
    expect(r.rigSource).toBe('file');
    expect(r.staleReport).toBeUndefined();
    expect(rest(r.rig)).toEqual(autoRest);
  });

  it('on-disk rig.layered.json matches the current build', () => {
    if (!existsSync(RIG_FILE)) return;
    const r = selectRig(JSON.parse(readFileSync(RIG_FILE, 'utf8')), spec, man);
    expect(r.staleReport?.reasons).toBeUndefined();
    expect(r.rigSource).toBe('file');
  });

  const expectFallback = (raw: unknown, check: (rep: NonNullable<ReturnType<typeof selectRig>['staleReport']>) => void) => {
    const r = selectRig(raw, spec, man);
    expect(r.rigSource).toBe('stale-fallback');
    expect(r.staleReport?.stale).toBe(true);
    check(r.staleReport!);
    expect(rest(r.rig)).toEqual(autoRest); // fell back to the auto rig
  };

  it('mutated rect -> fallback', () => {
    const raw = fresh();
    raw.parts[3].rect[0] += 5;
    const id = raw.parts[3].id;
    expectFallback(raw, rep => { expect(rep.rectMismatches).toEqual([id]); expect(rep.reasons[0]).toContain(id); });
  });

  it('missing part -> fallback', () => {
    const raw = fresh();
    const [gone] = raw.parts.splice(5, 1);
    expectFallback(raw, rep => expect(rep.missingParts).toEqual([gone.id]));
  });

  it('extra part -> fallback', () => {
    const raw = fresh();
    const extra = { ...raw.parts[0], id: 'ghost_part_x' };
    raw.parts.push(extra);
    expectFallback(raw, rep => expect(rep.extraParts).toEqual(['ghost_part_x']));
  });

  it('wrong canvas -> fallback', () => {
    const raw = fresh();
    raw.canvas = { width: man.canvas.width + 10, height: man.canvas.height };
    expectFallback(raw, rep => expect(rep.canvasMismatch).toBe(true));
  });

  it('checkRigFreshness is pure and deterministic', () => {
    const rig = buildAutoRig(spec, man);
    expect(checkRigFreshness(rig, man)).toEqual(checkRigFreshness(rig, man));
    expect(checkRigFreshness(rig, man).stale).toBe(false);
  });
});
