// hair-fix (12/23): the inner back hair goes on behind the collar (hair_under) and is one piece with hair_back.
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildAutoRig } from '../src/engine/autorig';
import { RigEvaluator } from '../src/engine/deform';
import { MotionDriver } from '../src/engine/motion';

const J = (p: string) => JSON.parse(readFileSync(p, 'utf8'));
describe.skipIf(!existsSync('models/flandre/build/manifest.json'))('flandre hair-fix', () => {
  const rig = buildAutoRig(J('models/flandre/spec/parts.json'), J('models/flandre/build/manifest.json')), part = (id: string) => rig.parts.find(p => p.id === id)!;

  it('lies behind the collar, in front of the wings, on the warp of the back hair', () => {
    const u = part('hair_under');
    expect(u.visible).toBe(true); expect(u.deformer).toBe(part('hair_back').deformer);
    expect(u.zIndex).toBeLessThan(part('torso').zIndex); for (const w of ['wing_left', 'wing_right']) expect(u.zIndex).toBeGreaterThan(part(w).zIndex);
  });

  it('never comes apart from the back hair: the two meshes agree within half a pixel beside the neck, in motion', () => {
    const ev = new RigEvaluator({ ...rig, parts: ['hair_back', 'hair_under'].map(part) }), d = new MotionDriver(3); d.applyRigConfig(rig); d.reset(3);
    /** Where a canvas point of the still picture is drawn: linear inside the triangle, as the renderer does it. */
    const at = (id: string, pos: Float32Array | number[], X: number, Y: number) => {
      const p = part(id), { cols, rows } = p.mesh, [x, y, w, h] = p.rect, u = ((X - x) / w) * cols, v = ((Y - y) / h) * rows, i = Math.floor(u), j = Math.floor(v), a = u - i, b = v - j;
      const q = (k: number, l: number, c: number) => pos[2 * (l * (cols + 1) + k) + c];
      return [0, 1].map(c => (1 - a) * (1 - b) * q(i, j, c) + a * (1 - b) * q(i + 1, j, c) + (1 - a) * b * q(i, j + 1, c) + a * b * q(i + 1, j + 1, c));
    };
    let worst = 0; const ms = ['tilt', 'tiltL', 'lean', 'leanL', 'yura', 'nod', 'shake'];
    for (let i = 0; i < 60 * 56; i++) {
      if (i % 480 === 60) d.playMotion(ms[(i / 480 | 0) % ms.length]);
      const p = d.step(1 / 60); if (i % 15) continue;
      const [a, b] = ev.evaluate(p); for (const [X, Y] of [[1075, 770], [1095, 800], [1115, 805], [1130, 800], [1345, 790], [1365, 800], [1380, 770], [1385, 830]]) { const m = at('hair_back', a.positions, X, Y), n = at('hair_under', b.positions, X, Y); worst = Math.max(worst, Math.hypot(m[0] - n[0], m[1] - n[1])); }
    }
    expect(worst).toBeLessThan(0.5);
  });
});
