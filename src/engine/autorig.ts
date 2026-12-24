// Auto rig: builds a preview LayeredRig from parts.json (roles, parents, anchors, rigHints) and
// the packed manifest (crop rects + alpha profiles). It is the stage-4 stand-in for the stage-5
// hand-tuned rig.layered.json, and writes the same structure, so the evaluator and renderer do
// not care which one they get. Every amount here is in canvas pixels of base.png (2210×3315).
import type { PackedManifest } from '../server/pack-model';
import { TENSHI_CHAINS } from './physics';
import { buildSwapRig, isSwapModel } from './autorig-swap';
import type { BlendMode,
  AutoRigOptions, Deformer, KeyformBlock, LayeredRig, PartForm, PhysicsGain, Rect, RigPart, RotationDeformer, WarpDeformer,
} from './rig-types';

export type { AutoRigOptions, PhysicsGain } from './rig-types';

export interface PartsSpec {
  anchorPoints: Record<string, [number, number] | null>;
  parts: {
    id: string;
    zIndex: number | null;
    parentId: string | null;
    role: string;
    clipTo: string | null;
    blend?: BlendMode;
    defaultVisible: boolean;
    rigHints: { deformer: string; pivot: string | null; params: string[] };
  }[];
}

export const DEFAULT_AUTORIG: AutoRigOptions = {
  skirtSwayPx: 10,
  apronSwayPx: 8,
  hairBackSwayPx: 42,
  hairSideSwayPx: 26,
  bangsSwayPx: 6,
  physicsGain: {
    hairBack: 4,
    hairSide: 4,
    hairFront: 3,
    bow: 2,
    skirt: 1,
    apron: 1,
  },
  turnYaw: 16,
  turnPitch: 9,
  featureDepth: 0.06,
  bangsDepth: 0.12,
  sideDepth: 0.35,
  // side locks vs back hair separate by (sideDepth − backDepth) · rx · sin(yaw) ≈ 22 px at ±30:
  // more opens the hidden, generated inside of hair_back_* (rough fill, straight mask edges)
  backDepth: -0.12,
  neckDepth: 0.45,
  bodyTurnYaw: 8,
  bodyTurnPitch: 5,
  bodyBackDepth: -0.22,
  chestBouncePx: 6,
  browGhost: 0.35,
  eyeSmileShut: 0.6,
  eyeSmileArc: [0.62, 0.68],
  eyeWideIn: [1.18, 1.22],
  eyeWideOut: [1.22, 1.23],
  mouthClosedOut: [0.06, 0.2],
};

/** Deep-merges partial AutoRigOptions onto DEFAULT_AUTORIG so older or partial configs remain valid. */
export function mergeAutoRigOptions(opt?: Partial<AutoRigOptions>): AutoRigOptions {
  const d = DEFAULT_AUTORIG;
  return {
    ...d,
    ...opt,
    physicsGain: { ...d.physicsGain, ...(opt?.physicsGain ?? {}) },
    eyeSmileArc: opt?.eyeSmileArc ? [opt.eyeSmileArc[0], opt.eyeSmileArc[1]] : [d.eyeSmileArc![0], d.eyeSmileArc![1]],
    eyeWideIn: opt?.eyeWideIn ? [opt.eyeWideIn[0], opt.eyeWideIn[1]] : [d.eyeWideIn![0], d.eyeWideIn![1]],
    eyeWideOut: opt?.eyeWideOut ? [opt.eyeWideOut[0], opt.eyeWideOut[1]] : [d.eyeWideOut![0], d.eyeWideOut![1]],
    mouthClosedOut: opt?.mouthClosedOut ? [opt.mouthClosedOut[0], opt.mouthClosedOut[1]] : [d.mouthClosedOut![0], d.mouthClosedOut![1]],
  };
}

type Pt = [number, number];
const smooth = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
const clamp01 = (t: number) => Math.min(1, Math.max(0, t));

function gridPoints(rect: Rect, cols: number, rows: number): Pt[] {
  const pts: Pt[] = [];
  for (let j = 0; j <= rows; j++) for (let i = 0; i <= cols; i++) {
    pts.push([rect[0] + (rect[2] * i) / cols, rect[1] + (rect[3] * j) / rows]);
  }
  return pts;
}

function offsetsFrom(pts: Pt[], fn: (x: number, y: number) => Pt): number[] {
  const out: number[] = [];
  for (const [x, y] of pts) { const [dx, dy] = fn(x, y); out.push(dx, dy); }
  return out;
}

function warp(id: string, parent: string | null, rect: Rect, cols: number, rows: number,
  blocks: { param: string; keys: number[]; fns: ((x: number, y: number) => Pt)[] }[]): WarpDeformer {
  const pts = gridPoints(rect, cols, rows);
  return {
    type: 'warp', id, parent, rect, cols, rows,
    keyforms: blocks.map(b => ({
      axes: [{ param: b.param, keys: b.keys }],
      forms: b.fns.map(fn => (fn === zero ? {} : { offsets: offsetsFrom(pts, fn) })),
    })),
  };
}

function rot(id: string, parent: string | null, pivot: Pt,
  blocks: { param: string; keys: number[]; forms: { angle?: number; dx?: number; dy?: number }[] }[],
  falloff?: RotationDeformer['falloff']): RotationDeformer {
  return {
    type: 'rotation', id, parent, pivot,
    keyforms: blocks.map(b => ({ axes: [{ param: b.param, keys: b.keys }], forms: b.forms })),
    ...(falloff ? { falloff } : {}),
  };
}

const zero: (x: number, y: number) => Pt = () => [0, 0];

/** Piecewise-linear lookup of a sampled profile, extended flat beyond the known samples. */
function profileFn(xs: number[], ys: (number | null)[]): ((x: number) => number) | null {
  const pts = xs.map((x, i) => [x, ys[i]] as const).filter((p): p is readonly [number, number] => p[1] !== null);
  if (pts.length === 0) return null;
  // median-of-3 to drop single-column spikes (stray hair tips in lid images)
  const sm = pts.map((p, i) => {
    const w = [pts[i - 1]?.[1], p[1], pts[i + 1]?.[1]].filter((v): v is number => v !== undefined).sort((a, b) => a - b);
    return [p[0], w[Math.floor(w.length / 2)]] as const;
  });
  return (x: number) => {
    if (x <= sm[0][0]) return sm[0][1];
    for (let i = 1; i < sm.length; i++) {
      if (x <= sm[i][0]) {
        const t = (x - sm[i - 1][0]) / (sm[i][0] - sm[i - 1][0] || 1);
        return sm[i - 1][1] + (sm[i][1] - sm[i - 1][1]) * t;
      }
    }
    return sm[sm.length - 1][1];
  };
}

function expand(r: Rect, m: number): Rect { return [r[0] - m, r[1] - m, r[2] + 2 * m, r[3] + 2 * m]; }
function union(rs: Rect[]): Rect {
  const x0 = Math.min(...rs.map(r => r[0])), y0 = Math.min(...rs.map(r => r[1]));
  const x1 = Math.max(...rs.map(r => r[0] + r[2])), y1 = Math.max(...rs.map(r => r[1] + r[3]));
  return [x0, y0, x1 - x0, y1 - y0];
}

export function buildAutoRig(spec: PartsSpec, man: PackedManifest, rawOpt?: Partial<AutoRigOptions>): LayeredRig {
  const opt = mergeAutoRigOptions(rawOpt);
  // Models built from a few combined parts with whole-eye / whole-mouth swaps (flandre) get their
  // own builder; tenshi (separate eye whites, irises, lids) continues below unchanged.
  if (isSwapModel(spec)) return buildSwapRig(spec, man, opt);
  const A = (name: string, fallback: Pt): Pt => (spec.anchorPoints[name] as Pt | null) ?? fallback;
  const W = man.canvas.width, H = man.canvas.height;
  const waist = A('waist_center', [W / 2, H * 0.36]);
  const neck = A('neck_base', [W / 2, H * 0.2]);
  const headC = A('head_center', [W / 2, H * 0.15]);
  const notes: string[] = [];
  const has = (id: string) => id in man.parts;
  const rectOf = (id: string) => man.parts[id].rect;

  const deformers: Deformer[] = [];

  // ---- body (E4: whole-body lean, cylinder twist, chest bounce; E5: whole-body vertical hop via bodyY) ----
  deformers.push(rot('root', null, waist, [
    { param: 'bodyY', keys: [-120, 0, 120], forms: [{ dy: 120 }, {}, { dy: -120 }] },
  ]));
  // Upper body roll around the waist; legs and skirt hem stay planted (SPEC §9).
  deformers.push(rot('body_roll', 'root', waist, [
    { param: 'bodyAngleZ', keys: [-10, 10], forms: [{ angle: -6 }, { angle: 6 }] },
    { param: 'weightShift', keys: [-1, 1], forms: [{ angle: -1.5 }, { angle: 1.5 }] },
  ], { axis: 'y', from: waist[1], to: waist[1] + 500, min: 0 }));
  // Breath and upper-body lean / weight shift: everything above the waist moves coherently while
  // skirt hem and legs remain planted.
  const upper = (y: number) => 1 - smooth((y - (neck[1] + 120)) / (waist[1] - neck[1] - 120));
  const chest = (y: number) => Math.max(0, 1 - Math.abs(y - (neck[1] + 260)) / 260);
  deformers.push(warp('body_group', 'body_roll', [0, 0, W, waist[1] + 400], 8, 24, [
    { param: 'breath', keys: [0, 1], fns: [zero, (x, y) => [Math.sign(x - waist[0]) * 1.6 * chest(y), -4.5 * upper(y)]] },
    { param: 'bodyAngleX', keys: [-10, 0, 10], fns: [(_x, y) => [-14 * upper(y), 0], zero, (_x, y) => [14 * upper(y), 0]] },
    { param: 'bodyAngleY', keys: [-10, 0, 10], fns: [(_x, y) => [0, 6 * upper(y)], zero, (_x, y) => [0, -6 * upper(y)]] },
    { param: 'weightShift', keys: [-1, 0, 1], fns: [(_x, y) => [-18 * upper(y), 2 * upper(y)], zero, (_x, y) => [18 * upper(y), 2 * upper(y)]] },
  ]));

  // ---- body twist (E4): vertical cylinder 5×5 warp (bodyAngleX × bodyAngleY) + chest bounce ----
  // Treats the torso as a vertical cylinder (centre BC, radius rx) with weak perspective, mirroring
  // E2's head turn. Fades smoothly to 0 by waist + 60 px and outside |x - BC.x| >= 750 px so the
  // border rows/columns are strictly 0 (no extrapolation) and skirt/legs stay planted (SPEC §9).
  const tr = has('torso') ? rectOf('torso') : null;
  const BC = { x: waist[0], y: (neck[1] + waist[1]) / 2, rx: tr ? tr[2] * 0.45 : 220 };
  const FOCAL_B = 10 * BC.rx;
  const BODY_KEYS = [-10, -5, 0, 5, 10];
  const bodyTurn = (
    id: string, parent: string, rect: Rect, cols: number, rows: number,
    depth: (x: number, y: number) => number,
    weight: (x: number, y: number) => number,
    extraBlocks: { param: string; keys: number[]; fns: ((x: number, y: number) => Pt)[] }[] = [],
  ): WarpDeformer => {
    const pts = gridPoints(rect, cols, rows);
    const forms: { offsets?: number[] }[] = [];
    for (const ky of BODY_KEYS) for (const kx of BODY_KEYS) { // first axis (bodyAngleX) varies fastest
      if (kx === 0 && ky === 0) { forms.push({}); continue; }
      const a = ((opt.bodyTurnYaw * kx) / 10) * (Math.PI / 180);
      const b = ((opt.bodyTurnPitch * ky) / 10) * (Math.PI / 180);
      const cosA = Math.cos(a), sinA = Math.sin(a), cosB = Math.cos(b), sinB = Math.sin(b);
      forms.push({
        offsets: offsetsFrom(pts, (x, y) => {
          const w = weight(x, y);
          if (w === 0) return [0, 0];
          const X = x - BC.x, Y = y - BC.y, Z = depth(x, y) * BC.rx;
          const X1 = X * cosA + Z * sinA, Z1 = -X * sinA + Z * cosA;
          const Y2 = Y * cosB - Z1 * sinB, Z2 = Y * sinB + Z1 * cosB;
          const k = (FOCAL_B - Z) / (FOCAL_B - Z2);
          return [(X1 * k - X) * w, (Y2 * k - Y) * w];
        }),
      });
    }
    const keyforms: KeyformBlock<{ offsets?: number[] }>[] = [
      { axes: [{ param: 'bodyAngleX', keys: BODY_KEYS }, { param: 'bodyAngleY', keys: BODY_KEYS }], forms },
      ...extraBlocks.map(bl => ({
        axes: [{ param: bl.param, keys: bl.keys }],
        forms: bl.fns.map(fn => (fn === zero ? {} : { offsets: offsetsFrom(pts, fn) })),
      })),
    ];
    return { type: 'warp', id, parent, rect, cols, rows, keyforms };
  };
  // Collar tapers gently to ~0.55 cylinder depth so torso collar stays seated on the neck even at
  // opposing bodyAngleX ±10 × angleX ∓30 extremes, while full chest depth applies from y >= neck+130.
  const cylSurface = (x: number, y: number) => {
    const nx = (x - BC.x) / BC.rx;
    const collar = 0.55 + 0.45 * smooth((y - (neck[1] + 10)) / 120);
    return Math.sqrt(Math.max(0, 1 - nx * nx)) * collar;
  };
  const bodyWeight = (x: number, y: number) => {
    const wy = 1 - smooth((y - (neck[1] + 240)) / Math.max(1, waist[1] + 60 - (neck[1] + 240)));
    const wx = 1 - smooth((Math.abs(x - BC.x) - 450) / 300);
    return wx * wy;
  };
  // Chest vertical bounce region: neck_base + 150..350 px (no extra part added).
  const chestCenterY = neck[1] + 250;
  const chestMask = (x: number, y: number) => {
    const wy = smooth(1 - Math.abs(y - chestCenterY) / 100);
    const wx = smooth(1 - Math.abs(x - BC.x) / 165);
    return wx * wy;
  };
  const chestUp = (x: number, y: number): Pt => [0, -opt.chestBouncePx * chestMask(x, y)];
  const chestDown = (x: number, y: number): Pt => [0, opt.chestBouncePx * chestMask(x, y)];
  const bodyTwistTop = Math.max(0, neck[1] - 160);
  const bodyTwistBot = Math.min(H, waist[1] + 400);
  const bodyTwistRect: Rect = [0, bodyTwistTop, W, Math.max(100, bodyTwistBot - bodyTwistTop)];
  deformers.push(bodyTurn('body_twist', 'body_group', bodyTwistRect, 32, 24, cylSurface, bodyWeight, [
    { param: 'chest#1', keys: [-1, 0, 1], fns: [chestUp, zero, chestDown] },
    { param: 'chest', keys: [-1, 0, 1], fns: [chestUp, zero, chestDown] },
  ]));
  notes.push(`body twist (E4): cylinder centre (${BC.x.toFixed(0)}, ${BC.y.toFixed(0)}), rx ${BC.rx.toFixed(0)}; ±10 → yaw ±${opt.bodyTurnYaw}°, pitch ±${opt.bodyTurnPitch}°, chest ±${opt.chestBouncePx}px`);

  // ---- head ----
  // Includes subtle counter-movement to bodyAngleZ / bodyAngleX / weightShift so leaning reads as
  // an organic whole-body pose rather than a rigid tilt (does not alter physics input params).
  const headBlocks = [
    { param: 'angleZ', keys: [-30, 30], forms: [{ angle: -15 }, { angle: 15 }] },
    { param: 'angleX', keys: [-30, 30], forms: [{ dx: -10 }, { dx: 10 }] },
    { param: 'angleY', keys: [-30, 30], forms: [{ dy: 6 }, { dy: -6 }] },
    { param: 'bodyAngleZ', keys: [-10, 10], forms: [{ angle: 2.8 }, { angle: -2.8 }] },
    { param: 'bodyAngleX', keys: [-10, 10], forms: [{ dx: -6, angle: 1.5 }, { dx: 6, angle: -1.5 }] },
    { param: 'weightShift', keys: [-1, 1], forms: [{ angle: 1.5 }, { angle: -1.5 }] },
  ];
  deformers.push(rot('head_group', 'body_group', neck, headBlocks));

  // ---- head turn (E2): pseudo-3D rotation with a depth per layer ----
  // The head is an ellipsoid (centre `head`, half axes rx × ry in the picture, depth rx). Every
  // layer class gets its own warp over the same area whose points sit at a class depth: the face
  // on the ellipsoid surface, the features a little in front, the bangs in front of the forehead,
  // the side locks near the ear plane, the back hair behind the head. angleX/angleY (±30) turn the
  // points by ±opt.turnYaw / ±opt.turnPitch degrees and project them with a weak perspective, so
  // near layers move more than far ones (parallax), the outline on the turning side narrows and the
  // far side opens up. One 5×5 block per warp (exact at the diagonals, multilinear between).
  const hb = has('head_base') ? rectOf('head_base') : null;
  const head = {
    cx: hb ? hb[0] + hb[2] / 2 : headC[0],
    // skull from the top of the hair roots to the chin
    top: Math.min(A('hair_root_back', [headC[0], headC[1] - 300])[1] - 20, hb ? hb[1] : Infinity),
    bottom: hb ? hb[1] + hb[3] : headC[1] + 200,
    rx: hb ? hb[2] * 0.5 : 180, // ear to ear: the cheek outline sits near the ellipsoid rim
  };
  // ry is taller than the skull so the chin keeps some depth (a face is flatter than a sphere
  // from brow to chin, and the chin swings with the turn)
  const HC = { x: head.cx, y: (head.top + head.bottom) / 2, rx: head.rx, ry: ((head.bottom - head.top) / 2) * 1.35 };
  const surface = (x: number, y: number) => {
    const nx = (x - HC.x) / HC.rx, ny = (y - HC.y) / HC.ry;
    return Math.sqrt(Math.max(0, 1 - nx * nx - ny * ny));
  };
  const FOCAL = 10 * HC.rx; // weak perspective: a point rx nearer is ~10 % larger
  const TURN_KEYS = [-30, -15, 0, 15, 30];
  const turn = (id: string, parent: string, rect: Rect, depth: (x: number, y: number) => number, weight: (x: number, y: number) => number): WarpDeformer => {
    const cols = Math.max(8, Math.round(rect[2] / 40)), rows = Math.max(8, Math.round(rect[3] / 40));
    const pts = gridPoints(rect, cols, rows);
    const forms: { offsets: number[] }[] = [];
    for (const ky of TURN_KEYS) for (const kx of TURN_KEYS) { // first axis (angleX) varies fastest
      const a = ((opt.turnYaw * kx) / 30) * (Math.PI / 180), b = ((opt.turnPitch * ky) / 30) * (Math.PI / 180);
      forms.push({
        offsets: offsetsFrom(pts, (x, y) => {
          const w = weight(x, y);
          if (w === 0 || (kx === 0 && ky === 0)) return [0, 0];
          const X = x - HC.x, Y = y - HC.y, Z = depth(x, y) * HC.rx;
          const X1 = X * Math.cos(a) + Z * Math.sin(a), Z1 = -X * Math.sin(a) + Z * Math.cos(a);
          const Y2 = Y * Math.cos(b) - Z1 * Math.sin(b), Z2 = Y * Math.sin(b) + Z1 * Math.cos(b);
          const k = (FOCAL - Z) / (FOCAL - Z2); // 1 at rest, > 1 when the point comes nearer
          return [(X1 * k - X) * w, (Y2 * k - Y) * w];
        }),
      });
    }
    return {
      type: 'warp', id, parent, rect, cols, rows,
      keyforms: [{ axes: [{ param: 'angleX', keys: TURN_KEYS }, { param: 'angleY', keys: TURN_KEYS }], forms }],
    };
  };
  const one = () => 1;
  // hanging hair follows the turn at the head and not at all from ~350 px below the chin
  const hang = (_x: number, y: number) => 1 - smooth((y - head.bottom) / 350);
  const headIds = ['head_base', 'bangs_C', 'bangs_L', 'bangs_R', 'brow_L', 'brow_R', 'fx_anger', 'fx_sweat', 'hair_side_L', 'hair_side_R'].filter(has);
  const headRect = expand(union(headIds.map(rectOf)), 80);
  deformers.push(turn('face_group', 'head_group', headRect, surface, one));
  deformers.push(turn('face_features', 'head_group', headRect, (x, y) => surface(x, y) + opt.featureDepth, one));
  deformers.push(turn('turn_bangs', 'head_group', headRect, (x, y) => surface(x, y) + opt.bangsDepth, one));
  // side locks and back hair: rect reaches well below the fade so its last rows are exactly zero
  // (points beyond a warp rect extrapolate from the border cells)
  const hangIds = ['hair_side_L', 'hair_side_R', 'hair_back_C', 'hair_back_L', 'hair_back_R'].filter(has);
  const hangRect = union([headRect, ...hangIds.map(id => expand(rectOf(id), 60))]);
  hangRect[3] = Math.max(hangRect[3], head.bottom + 500 - hangRect[1]);
  deformers.push(turn('turn_side', 'hair_follow', hangRect, () => opt.sideDepth, hang));
  // Back hair sits behind the torso: negative depth in body_twist_back gives opposing parallax to
  // the front torso twist while staying locked to the skull above the chin (zero border cells).
  const backBodyWeight = (x: number, y: number) => {
    const wTop = smooth((y - (head.bottom - 120)) / Math.max(1, neck[1] + 100 - (head.bottom - 120)));
    const wBot = 1 - smooth((y - (waist[1] - 40)) / 330);
    const wx = 1 - smooth((Math.abs(x - BC.x) - 650) / 300);
    return wTop * wBot * wx;
  };
  const backBodyTop = Math.max(0, head.top - 80);
  const backBodyBot = Math.min(H, waist[1] + 560);
  const backBodyRect: Rect = [0, backBodyTop, W, Math.max(100, backBodyBot - backBodyTop)];
  deformers.push(bodyTurn('body_twist_back', 'hair_follow', backBodyRect, 24, 24, () => opt.bodyBackDepth, backBodyWeight));
  deformers.push(turn('turn_back', 'body_twist_back', hangRect, () => opt.backDepth, hang));
  // The neck's sides follow the jaw near the chin (they show when the head turns away from the
  // side lock that covered them) and stay planted at the collar.
  if (has('neck')) {
    const nr = expand(rectOf('neck'), 40);
    nr[3] += 200; // zero rows below the collar
    deformers.push(turn('turn_neck', 'neck_follow', nr, () => opt.neckDepth,
      (_x, y) => 1 - smooth((y - (head.bottom - 60)) / 160)));
  }
  notes.push(`head turn: ellipsoid centre (${HC.x.toFixed(0)}, ${HC.y.toFixed(0)}), rx ${HC.rx.toFixed(0)}, ry ${HC.ry.toFixed(0)}; ±30 → yaw ±${opt.turnYaw}°, pitch ±${opt.turnPitch}°`);
  // Neck: follows head roll at ~30 %, and bridges collar twist / body lean smoothly.
  deformers.push(rot('neck_follow', 'body_group', neck, [
    { param: 'angleZ', keys: [-30, 30], forms: [{ angle: -5 }, { angle: 5 }] },
    { param: 'angleX', keys: [-30, 30], forms: [{ dx: -3 }, { dx: 3 }] },
    { param: 'bodyAngleZ', keys: [-10, 10], forms: [{ angle: 1.2 }, { angle: -1.2 }] },
    { param: 'bodyAngleX', keys: [-10, 10], forms: [{ dx: -10 }, { dx: 10 }] },
    { param: 'weightShift', keys: [-1, 1], forms: [{ angle: 0.7 }, { angle: -0.7 }] },
  ]));
  // Long hair hanging from the head: follows head roll at the root, less towards the tips.
  deformers.push(rot('hair_follow', 'body_group', neck, headBlocks,
    { axis: 'y', from: neck[1] - 150, to: waist[1] + 400, min: 0.25 }));

  // ---- swaying (physics outputs, E3 multi-segment chains) ----
  // Each chain has per-segment hinge blocks (<id>#1..#<n>) with keys [-1, 0, 1] (zero at rest
  // so 5-1 rest-pose parity P2 holds exactly) plus the legacy single-param <id> block for manual
  // slider compatibility. Because physics outputs are absolute segment angles from vertical, each
  // segment's hinge contribution is clamped to its own segment length: clamp(y - y_k, 0, segStep),
  // scaled so all segments at +1 yield `amp * gain` (skirt <= 10px, apron <= 8px, ~0 vertical per SPEC §9).
  const SIN45 = Math.SQRT1_2;
  const COS45_DROP = 1 - Math.SQRT1_2;
  const chainById = new Map(TENSHI_CHAINS.map(c => [c.id, c]));
  const sway = (
    id: string, parent: string, rect: Rect, param: string,
    rootY: number, tipY: number, amp: number, pow: number, segVertRatio = 0.08, gain = 1,
  ) => {
    const chain = chainById.get(param);
    const segs = chain ? chain.segments : 1;
    const span = Math.max(1, tipY - rootY);
    const effLen = chain ? Math.min(chain.length, span) : span;
    const segStep = effLen / segs;
    const joints: number[] = [];
    let sumLever = 0;
    for (let k = 1; k <= segs; k++) {
      const yk = rootY + (k - 1) * segStep;
      joints.push(yk);
      sumLever += Math.min(segStep, Math.max(0, tipY - yk));
    }
    const segAmp = amp * gain;
    const scaleX = sumLever > 0 ? segAmp / (SIN45 * sumLever) : 0;
    const scaleY = sumLever > 0 ? (segAmp * segVertRatio) / (COS45_DROP * sumLever) : 0;
    const swayFn = (s: number) => (_x: number, y: number): Pt => {
      const t = clamp01((y - rootY) / (tipY - rootY));
      return [s * amp * Math.pow(t, pow), -Math.abs(s) * amp * 0.08 * t * t];
    };
    const blocks: { param: string; keys: number[]; fns: ((x: number, y: number) => Pt)[] }[] = [
      { param, keys: [-1, 0, 1], fns: [swayFn(-1), zero, swayFn(1)] },
    ];
    for (let k = 1; k <= segs; k++) {
      const yk = joints[k - 1];
      const segFn = (s: number) => (_x: number, y: number): Pt => {
        if (y <= yk) return [0, 0];
        const dyLen = Math.min(segStep, y - yk);
        return [s * SIN45 * dyLen * scaleX, -COS45_DROP * dyLen * scaleY];
      };
      blocks.push({ param: `${param}#${k}`, keys: [-1, 0, 1], fns: [segFn(-1), zero, segFn(1)] });
    }
    return warp(id, parent, rect, 8, Math.max(12, Math.round(rect[3] / 40)), blocks);
  };
  const backIds = ['hair_back_C', 'hair_back_L', 'hair_back_R'].filter(has);
  if (backIds.length) {
    const r = expand(union(backIds.map(rectOf)), 60);
    deformers.push(sway('hair_back_sway', 'turn_back', r, 'hairBack', A('hair_root_back', headC)[1] + 120, r[1] + r[3], opt.hairBackSwayPx, 1.6, 0.08, opt.physicsGain.hairBack));
  }
  for (const s of ['L', 'R'] as const) {
    if (!has(`hair_side_${s}`)) { notes.push(`hair_side_${s}: missing, skipped`); continue; }
    const r = expand(rectOf(`hair_side_${s}`), 40);
    deformers.push(sway(`hair_side_${s}_sway`, 'turn_side', r, `hairSide${s}`, A(`hair_root_side_${s}`, headC)[1] + 60, r[1] + r[3], opt.hairSideSwayPx, 1.5, 0.08, opt.physicsGain.hairSide));
  }
  const bangIds = ['bangs_C', 'bangs_L', 'bangs_R'].filter(has);
  if (bangIds.length) {
    const r = expand(union(bangIds.map(rectOf)), 30);
    deformers.push(sway('bangs_sway', 'turn_bangs', r, 'hairFront', A('bangs_root', headC)[1] + 40, r[1] + r[3], opt.bangsSwayPx, 1.4, 0.08, opt.physicsGain.hairFront));
  }
  const skirtTop = A('skirt_waist', waist)[1];
  const skirtIds = ['skirt_front', 'skirt_back'].filter(has);
  if (skirtIds.length) {
    const r = expand(union(skirtIds.map(rectOf)), 40);
    deformers.push(sway('skirt_sway', 'body_group', r, 'skirtSway', skirtTop, r[1] + r[3], opt.skirtSwayPx, 1.3, 0, opt.physicsGain.skirt));
  }
  if (has('apron')) {
    const r = expand(rectOf('apron'), 40);
    deformers.push(sway('apron_sway', 'body_group', r, 'apronSway', skirtTop - 40, r[1] + r[3], opt.apronSwayPx, 1.3, 0, opt.physicsGain.apron));
  }
  if (has('bowtie')) {
    const r = expand(rectOf('bowtie'), 20);
    deformers.push(sway('bow_sway', 'body_twist', r, 'bowSway', A('bowtie_center', neck)[1], r[1] + r[3], 4, 1, 0.08, opt.physicsGain.bow));
  }

  // ---- arms ----
  for (const s of ['L', 'R'] as const) {
    const sign = s === 'L' ? 1 : -1; // L arm hangs on the viewer's left: lifting it outward is clockwise
    const sh = A(`shoulder_${s}`, [waist[0] - sign * 250, neck[1] + 230]);
    const el = A(`elbow_${s}`, [sh[0], sh[1] + 400]);
    const wr = A(`wrist_${s}`, [el[0], el[1] + 350]);
    deformers.push(rot(`arm_${s}_group`, 'body_twist', sh, [
      { param: `armSwing${s}`, keys: [-1, 1], forms: [{ angle: -6 }, { angle: 6 }] },
      { param: `armLift${s}`, keys: [0, 1], forms: [{ angle: 0 }, { angle: 30 * sign }] },
      // Gravitational counter-hang during body roll/weightShift + subtle shoulder twist response.
      { param: 'bodyAngleZ', keys: [-10, 10], forms: [{ angle: 3.5 }, { angle: -3.5 }] },
      { param: 'bodyAngleX', keys: [-10, 10], forms: [{ angle: -2.5 }, { angle: 2.5 }] },
      { param: 'weightShift', keys: [-1, 1], forms: [{ angle: 1.5 }, { angle: -1.5 }] },
    ]));
    deformers.push(rot(`arm_${s}_lower`, `arm_${s}_group`, el, [
      { param: `elbowBend${s}`, keys: [0, 1], forms: [{ angle: 0 }, { angle: -40 * sign }] },
    ]));
    deformers.push(rot(`hand_${s}`, `arm_${s}_lower`, wr, []));
  }

  // ---- parts ----
  const parts: RigPart[] = [];
  const partDeformer: Record<string, string> = {
    hair_back_C: 'hair_back_sway', hair_back_L: 'hair_back_sway', hair_back_R: 'hair_back_sway',
    hair_side_L: 'hair_side_L_sway', hair_side_R: 'hair_side_R_sway',
    bangs_C: 'bangs_sway', bangs_L: 'bangs_sway', bangs_R: 'bangs_sway',
    leg_L: 'body_group', leg_R: 'body_group', torso: 'body_twist', neck: 'turn_neck',
    skirt_front: 'skirt_sway', skirt_back: 'skirt_sway', apron: 'apron_sway', bowtie: 'bow_sway',
    arm_L_upper: 'arm_L_group', sleeve_L: 'arm_L_group', arm_L_lower: 'arm_L_lower', hand_L: 'hand_L',
    arm_R_upper: 'arm_R_group', sleeve_R: 'arm_R_group', arm_R_lower: 'arm_R_lower', hand_R: 'hand_R',
  };

  const eyeGeom: Record<'L' | 'R', { closed: (x: number) => number; top: (x: number) => number; bottom: (x: number) => number; width: number } | null> = { L: null, R: null };
  for (const s of ['L', 'R'] as const) {
    const white = man.parts[`eye_white_${s}`], closed = man.parts[`eye_closed_${s}`];
    if (!white) continue;
    const top = profileFn(white.profile.x, white.profile.top)!;
    const bottom = profileFn(white.profile.x, white.profile.bottom)!;
    // Where the lids meet: the middle of the closed-eye lash line (or 60 % down the opening).
    const cb = closed ? profileFn(closed.profile.x, closed.profile.bottom) : null;
    const closedY = (x: number) => Math.max(top(x), cb ? cb(x) - 6 : top(x) + (bottom(x) - top(x)) * 0.6);
    eyeGeom[s] = { closed: closedY, top, bottom, width: white.rect[2] };
  }

  for (const p of spec.parts) {
    if (p.zIndex === null || !has(p.id)) continue;
    const pk = man.parts[p.id];
    const [, , w, h] = pk.rect;
    const side = /_(L|R)$/.exec(p.id)?.[1] as 'L' | 'R' | undefined;
    // E1 mesh density: cell size by role (base.png px), capped like the reference viewer
    // (face parts up to 44 × 42, hair 26 × 28 and more). Small parts still get a few cells.
    const FEATURES = ['eye_white', 'eyelid_upper', 'eyelid_lower', 'variant', 'brow', 'iris', 'eye_highlight', 'mouth_line', 'mouth_inner', 'face_detail'];
    const [cell, cap, floor] =
      FEATURES.includes(p.role) ? [4, 44, 6]
        : p.role === 'head_base' ? [8, 44, 8]
          : p.role.startsWith('hair') ? [12, 48, 8]
            : [30, 32, 4];
    const cols = Math.min(cap, Math.max(floor, Math.round(w / cell)));
    const rows = Math.min(cap, Math.max(floor, Math.round(h / cell)));
    const pts = gridPoints(pk.rect, cols, rows);
    const blocks: KeyformBlock<PartForm>[] = [];
    const add = (param: string, keys: number[], forms: PartForm[]) => blocks.push({ axes: [{ param, keys }], forms });
    const offs = (fn: (x: number, y: number) => Pt) => offsetsFrom(pts, fn);
    let visible = p.defaultVisible;
    let deformer = partDeformer[p.id] ?? (FEATURES.includes(p.role) ? 'face_features' : 'face_group');
    if (!(deformer in Object.fromEntries(deformers.map(d => [d.id, 1])))) deformer = 'body_group';

    const eye = side ? eyeGeom[side] : null;
    const openParam = side ? `eye${side}Open` : '';
    const smileParam = side ? `eye${side}Smile` : '';
    const WIDE = 5; // px the upper lid rises between eyeOpen 1 and 1.25 (before the eye_wide swap)
    // eye_smile / eye_wide (12/15 variants). A cross-fade between two differently drawn eyes shows
    // both at once (double iris, grey ghost), so the eye first changes shape and the swap is short:
    //  - smile: 0 → SMILE_SHUT the open eye closes like a blink, SMILE_SHUT → 1 the closed lash
    //    line turns into the smile arc (eye_closed → eye_smile, both thin lash lines).
    //  - wide: 1 → 1.25 the lid rises; the swap to eye_wide happens within WIDE_IN / WIDE_OUT. While wide,
    //    the base eye (white, and with it the clipped iris/highlight) is hidden, so the gaze does
    //    not move the iris (the variant has its own painted iris).
    // Where the two drawings cover the same place (lid → eye_closed, base eye → eye_wide) the upper
    // layer fades in first while the one below stays opaque, then the lower one drops: no
    // see-through frame. Where they lie apart (eye_closed → eye_smile) it is a plain cross-fade.
    const SMILE_SHUT = opt.eyeSmileShut ?? 0.6;
    const SMILE_ARC: [number, number] = opt.eyeSmileArc ?? [0.62, 0.68];
    const WIDE_IN: [number, number] = opt.eyeWideIn ?? [1.18, 1.22];
    const WIDE_OUT: [number, number] = opt.eyeWideOut ?? [1.22, 1.23];
    const hasSmile = side ? has(`eye_smile_${side}`) : false;
    const hasWide = side ? has(`eye_wide_${side}`) : false;
    /** open × smile block: `forms(open)` while not smiling, the closed form once the smile has shut the eye. */
    const openSmile = (closedForm: PartForm, rest: PartForm[]) => {
      if (!hasSmile) { add(openParam, [0, 1, 1.25], rest); return; }
      blocks.push({
        axes: [{ param: openParam, keys: [0, 1, 1.25] }, { param: smileParam, keys: [0, SMILE_SHUT] }],
        forms: [...rest, closedForm, closedForm, closedForm],
      });
    };
    if (hasWide && (p.role === 'eyelid_upper' || p.role === 'eye_white')) {
      add(openParam, WIDE_OUT, [{ opacity: 1 }, { opacity: 0 }]);
    }
    switch (p.role) {
      case 'eyelid_upper':
        if (eye) {
          // Only the lash band follows the lid down; the skin and stray hair-tip fragments above it
          // (generated pixels, hidden under the bangs at rest) stay put and stretch instead.
          const band = (x: number, y: number) => clamp01((y - (eye.top(x) - 34)) / 26);
          const shut: PartForm = { offsets: offs((x, y) => [0, (eye.closed(x) - eye.top(x) + 3) * band(x, y)]) };
          openSmile(shut, [shut, {}, { offsets: offs((x, y) => [0, -WIDE * band(x, y)]) }]);
          add(openParam, [0, 0.15], [{ opacity: 0 }, { opacity: 1 }]);
          if (hasSmile) add(smileParam, [SMILE_SHUT - 0.02, SMILE_SHUT], [{ opacity: 1 }, { opacity: 0 }]);
        }
        break;
      case 'eye_white':
        if (eye) {
          const shut: PartForm = { offsets: offs((x, y) => [0, eye.closed(x) - y]) };
          openSmile(shut, [
            shut,
            {},
            { offsets: offs((x, y) => [0, -WIDE * clamp01((eye.bottom(x) - y) / Math.max(1, eye.bottom(x) - eye.top(x)))]) },
          ]);
        }
        break;
      case 'eyelid_lower':
        if (eye) add(openParam, [0, 1], [{ offsets: offs(() => [0, -2]) }, {}]);
        if (hasSmile) add(smileParam, SMILE_ARC, [{ opacity: 1 }, { opacity: 0 }]);
        break;
      case 'variant':
        if (p.id.startsWith('eye_closed_') && side) {
          visible = true;
          if (hasSmile) {
            // visible when blinking (open < 0.15) or when the smile has shut the eye, until the arc takes over
            blocks.push({
              // the closed line and the smile arc lie in different places: a plain cross-fade
              // (a doubled line would read as an almond-shaped eye)
              axes: [{ param: openParam, keys: [0, 0.15] }, { param: smileParam, keys: [0, SMILE_SHUT - 0.1, SMILE_SHUT - 0.02, SMILE_ARC[0], SMILE_ARC[1]] }],
              forms: [1, 0, 1, 0, 1, 1, 1, 1, 0, 0].map(opacity => ({ opacity })),
            });
          } else {
            add(openParam, [0, 0.15], [{ opacity: 1 }, { opacity: 0 }]);
          }
        } else if (p.id.startsWith('eye_smile_') && side) {
          visible = true;
          add(smileParam, SMILE_ARC, [{ opacity: 0 }, { opacity: 1 }]);
        } else if (p.id.startsWith('eye_wide_') && side) {
          visible = true;
          add(openParam, WIDE_IN, [{ opacity: 0 }, { opacity: 1 }]);
        } else {
          notes.push(`${p.id}: variant not wired yet`);
          visible = false;
        }
        break;
      case 'iris':
      case 'eye_highlight': {
        const k = p.role === 'iris' ? 1 : 0.8;
        const gx = eye ? eye.width * 0.17 : 14;
        add('gazeX', [-1, 1], [{ offsets: offs(() => [-gx * k, 0]) }, { offsets: offs(() => [gx * k, 0]) }]);
        add('gazeY', [-1, 1], [{ offsets: offs(() => [0, 6 * k]) }, { offsets: offs(() => [0, -6 * k]) }]);
        break;
      }
      case 'brow': {
        if (!side) break;
        const [bx, by, bw, bh] = pk.rect;
        const cx = bx + bw / 2, cy = by + bh / 2;
        // inner end = towards the face centre (right end of the L brow)
        const inner = (x: number) => clamp01(side === 'L' ? (x - bx) / bw : (bx + bw - x) / bw);
        const rotTo = (deg: number) => (x: number, y: number): Pt => {
          const a = (deg * Math.PI) / 180, ox = x - cx, oy = y - cy;
          return [ox * Math.cos(a) - oy * Math.sin(a) - ox, ox * Math.sin(a) + oy * Math.cos(a) - oy];
        };
        const dir = side === 'L' ? 1 : -1;
        add('browY', [-1, 1], [{ offsets: offs(() => [0, 9]) }, { offsets: offs(() => [0, -11]) }]);
        add(`brow${side}Y`, [-1, 1], [{ offsets: offs(() => [0, 9]) }, { offsets: offs(() => [0, -11]) }]);
        // + = inner ends down (angry look), − = inner ends up
        add('browAngle', [-1, 1], [{ offsets: offs(rotTo(-8 * dir)) }, { offsets: offs(rotTo(8 * dir)) }]);
        // browForm: − anger (inner end pulled down and in), + troubled (inner end raised, slight arch)
        add('browForm', [-1, 1], [
          { offsets: offs(x => [dir * 4 * inner(x), 12 * inner(x) ** 1.5]) },
          { offsets: offs(x => [0, -11 * inner(x) ** 1.5 + 2 * Math.sin(Math.PI * inner(x))]) },
        ]);
        break;
      }
      case 'mouth_inner':
      case 'mouth_line': {
        // mouth_line_lower / mouth_inner are drawn at the open position (12/15 delivery, untested):
        // closed = collapsed onto the upper line and hidden.
        if (p.id !== 'mouth_line_upper' && has('mouth_line_upper')) {
          const up = rectOf('mouth_line_upper');
          const upY = up[1] + up[3] / 2;
          visible = true;
          add('mouthOpen', [0, 1], [{ offsets: offs((_x, y) => [0, upY - y]) }, {}]);
          add('mouthOpen', [0, 0.12], [{ opacity: 0 }, { opacity: 1 }]);
        }
        // The open mouth (inner + lower line) carries its own upper lip edge; the closed smile line
        // would otherwise lie across the opening with its light fringe.
        if (p.id === 'mouth_line_upper' && has('mouth_inner')) add('mouthOpen', [...(opt.mouthClosedOut ?? [0.06, 0.2])], [{ opacity: 1 }, { opacity: 0 }]);
        if (p.role === 'mouth_inner') break;
        const [mx, , mw] = pk.rect;
        const cx = mx + mw / 2;
        const end = (x: number) => Math.abs(x - cx) / (mw / 2);
        // − = corners up and out (smile), + = corners down and in (pout / sad). The 5-0 review
        // found ±3–4 px too weak at the presets' 0.4 / 0.2: corners now move up to 9 px.
        add('mouthForm', [-1, 1], [
          { offsets: offs(x => [Math.sign(x - cx) * 4 * end(x), -8 * end(x) ** 2]) },
          { offsets: offs(x => [-Math.sign(x - cx) * 6 * end(x), 9 * end(x) ** 2]) },
        ]);
        break;
      }
      case 'fx':
        if (p.id === 'blush') { visible = true; add('blush', [0, 1], [{ opacity: 0 }, { opacity: 1 }]); }
        // fx images sit at the head edge; moved in so they stay inside the face view (5-0 review:
        // the sweat drop was cut at the right, the anger mark at the top)
        else if (p.id === 'fx_anger') {
          visible = true;
          const sh = offs(() => [-25, 45]);
          add('exp:pout', [0, 1], [{ opacity: 0, offsets: sh }, { opacity: 1, offsets: sh }]);
        } else if (p.id === 'fx_sweat') {
          visible = true;
          const sh = offs(() => [-45, 15]);
          add('exp:surprise', [0, 1], [{ opacity: 0, offsets: sh }, { opacity: 1, offsets: sh }]);
        }
        break;
    }
    parts.push({
      id: p.id, file: pk.file, zIndex: p.zIndex, rect: pk.rect, deformer,
      mesh: { cols, rows }, clipTo: p.clipTo && has(p.clipTo) ? p.clipTo : null,
      visible, keyforms: blocks,
    });
  }
  for (const id of man.missing) notes.push(`${id}: no image yet`);
  notes.push(`skirt sway capped at ${opt.skirtSwayPx}px at the hem: the skirt's shadow is painted on the thighs (SPEC §9)`);
  // brows show through the bangs (5-0 review: on by default, 0.30–0.40), drawn just above them
  const bangZ = Math.max(...parts.filter(p => p.id.startsWith('bangs_')).map(p => p.zIndex), 0);
  const ghosts = opt.browGhost > 0
    ? ['brow_L', 'brow_R'].filter(has).map(id => ({ id, zIndex: bangZ + 1, opacity: opt.browGhost }))
    : [];
  return {
    version: 1, model: man.model, canvas: man.canvas, deformers, parts, ghosts, notes,
    autoRigOptions: mergeAutoRigOptions(opt),
  };
}
