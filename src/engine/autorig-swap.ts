// Auto rig for "discrete swap" models (flandre, 12/2026): few combined parts, whole-eye and
// whole-mouth variants swapped by opacity instead of tenshi's separate eye white / iris / lids.
// Selected by buildAutoRig when the spec has no `eye_white` role, so the tenshi rig is untouched.
// Same rig structure as autorig.ts (LayeredRig v1): rotation / warp deformers, 5×5 head-turn
// warps with a depth per layer, multi-segment physics sway (<id>#k) and opacity swaps.
import type { PackedManifest } from '../server/pack-model';
import { EXPRESSIONS } from './motion';
import { ALL_MOTIONS, type MotionClip } from './motions';
import type { ChainConfig } from './physics';
import type {
  AutoRigOptions, Deformer, IdleConfig, KeyformBlock, LayeredRig, PartForm, Rect, RigPart, RotationDeformer, WarpDeformer,
} from './rig-types';
import type { PartsSpec } from './autorig';

type Pt = [number, number];
const smooth = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
const clamp01 = (t: number) => Math.min(1, Math.max(0, t));
const zero = (): Pt => [0, 0];

function gridPoints(rect: Rect, cols: number, rows: number): Pt[] {
  const pts: Pt[] = [];
  for (let j = 0; j <= rows; j++) for (let i = 0; i <= cols; i++) pts.push([rect[0] + (rect[2] * i) / cols, rect[1] + (rect[3] * j) / rows]);
  return pts;
}
function offsetsFrom(pts: Pt[], fn: (x: number, y: number) => Pt): number[] {
  const out: number[] = [];
  for (const [x, y] of pts) { const [dx, dy] = fn(x, y); out.push(dx, dy); }
  return out;
}
type WarpBlock = { params: string[]; keys: number[][]; fns: ((x: number, y: number) => Pt)[] };
function warp(id: string, parent: string | null, rect: Rect, cols: number, rows: number, blocks: WarpBlock[]): WarpDeformer {
  const pts = gridPoints(rect, cols, rows);
  return {
    type: 'warp', id, parent, rect, cols, rows,
    keyforms: blocks.map(b => ({
      axes: b.params.map((param, i) => ({ param, keys: b.keys[i] })),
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
function expand(r: Rect, m: number): Rect { return [r[0] - m, r[1] - m, r[2] + 2 * m, r[3] + 2 * m]; }
function union(rs: Rect[]): Rect {
  const x0 = Math.min(...rs.map(r => r[0])), y0 = Math.min(...rs.map(r => r[1]));
  const x1 = Math.max(...rs.map(r => r[0] + r[2])), y1 = Math.max(...rs.map(r => r[1] + r[3]));
  return [x0, y0, x1 - x0, y1 - y0];
}

/**
 * Physics chains of swap models (lengths in canvas px of a ~2500 px wide bust-up canvas).
 * motion-plus (12/23): hair and wings softer, less damped and driven about twice as hard, so they trail behind the head
 * and body and swing on after them. A nod parts the side locks and lifts both wings (opposite signs left / right).
 */
export const SWAP_CHAINS: ChainConfig[] = [
  { id: 'hairBack', inputs: [{ param: 'angleZ', weight: 1.1, kind: 'angle' }, { param: 'angleX', weight: 0.8, kind: 'x' }, { param: 'bodyAngleZ', weight: 2, kind: 'angle' }, { param: 'bodyAngleX', weight: 1, kind: 'x' }], segments: 4, length: 600, stiffness: 'soft', drag: 0.22 },
  { id: 'hairSideL', inputs: [{ param: 'angleZ', weight: 1.2, kind: 'angle' }, { param: 'angleX', weight: 1.1, kind: 'x' }, { param: 'angleY', weight: 0.6, kind: 'x' }, { param: 'bodyAngleZ', weight: 2, kind: 'angle' }], segments: 4, length: 520, stiffness: 'soft', drag: 0.2 },
  { id: 'hairSideR', inputs: [{ param: 'angleZ', weight: 1.2, kind: 'angle' }, { param: 'angleX', weight: 1.1, kind: 'x' }, { param: 'angleY', weight: -0.6, kind: 'x' }, { param: 'bodyAngleZ', weight: 2, kind: 'angle' }], segments: 4, length: 520, stiffness: 'soft', drag: 0.15 },
  { id: 'hairFront', inputs: [{ param: 'angleZ', weight: 0.9, kind: 'angle' }, { param: 'angleX', weight: 0.6, kind: 'x' }, { param: 'bodyAngleZ', weight: 1.2, kind: 'angle' }], segments: 2, length: 260, stiffness: 'low', drag: 0.3 },
  { id: 'skirtSway', inputs: [{ param: 'bodyAngleZ', weight: 1.6, kind: 'angle' }, { param: 'bodyAngleX', weight: 0.6, kind: 'x' }, { param: 'weightShift', weight: 0.5, kind: 'x' }], segments: 3, length: 520, stiffness: 'mid', drag: 0.4 },
  { id: 'bowSway', inputs: [{ param: 'bodyAngleZ', weight: 1.2, kind: 'angle' }, { param: 'bodyAngleX', weight: 0.4, kind: 'x' }, { param: 'angleZ', weight: 0.2, kind: 'angle' }], segments: 2, length: 300, stiffness: 'mid', drag: 0.4 },
  { id: 'hatSway', inputs: [{ param: 'angleZ', weight: 0.5, kind: 'angle' }, { param: 'angleX', weight: 0.3, kind: 'x' }], segments: 1, length: 220, stiffness: 'high', drag: 0.6, windScale: 0.3 },
  { id: 'wingL', inputs: [{ param: 'bodyAngleZ', weight: 0.8, kind: 'angle' }, { param: 'bodyAngleZ', weight: 1.6, kind: 'x' }, { param: 'bodyAngleX', weight: 2, kind: 'x' }, { param: 'weightShift', weight: 1, kind: 'x' }, { param: 'angleY', weight: 0.6, kind: 'x' }, { param: 'bodyY', weight: 1, kind: 'x' }], segments: 2, length: 600, stiffness: 'low', drag: 0.28, windScale: 0.3 },
  { id: 'wingR', inputs: [{ param: 'bodyAngleZ', weight: 0.8, kind: 'angle' }, { param: 'bodyAngleZ', weight: 1.6, kind: 'x' }, { param: 'bodyAngleX', weight: 2, kind: 'x' }, { param: 'weightShift', weight: 1, kind: 'x' }, { param: 'angleY', weight: -0.6, kind: 'x' }, { param: 'bodyY', weight: -1, kind: 'x' }], segments: 2, length: 600, stiffness: 'low', drag: 0.28, windScale: 0.3 },
  // the catch-lights of the eyes lag a little behind a blink, the breath and a tilt (trio, 12/23). Last: a chain's place in
  // the list decides its phase in the wind.
  { id: 'eyeShine', inputs: [{ param: 'eyeLOpen', weight: 0.35, kind: 'x' }, { param: 'breath', weight: 0.12, kind: 'x' }, { param: 'angleZ', weight: 0.8, kind: 'angle' }], segments: 1, length: 100, stiffness: 'high', drag: 0.25, windScale: 0 },
];

/** True for specs built from combined parts with whole-eye swaps (no separate eye whites). */
export function isSwapModel(spec: PartsSpec): boolean {
  return !spec.parts.some(p => p.role === 'eye_white') && spec.parts.some(p => p.role === 'variant');
}

/** Canvas px the brows travel up / down at browY ±1 (measured, idle-brow 12/22). */
const BROW_Y = 6;

/** Wing rotation in degrees: lift of a full breath, and at full deflection of the two physics segments (2.2 / 7 / 5 until motion-plus). */
const WING = { breath: 4.2, root: 14, tip: 9 };
/** The same at wingFlap ±1 (flutter, 12/23): the flutter swings them about as far as a hop does. */
const WING_FLAP = 10;

/** Body roll at bodyAngleZ ±10, degrees (4 until motion-plus, 12/23). */
const BODY_ROLL = 8;

/**
 * Standing idle the owner approved in the smile review: glances with the head following, a smile now and then.
 * motion-plus (12/23): head gestures between the glances.
 * bg-idle (12/23, owner: "ゆらゆら more often, and use the expressions"): constant rocking, more gestures, six expressions.
 * flutter (12/23): the wings flutter to about three smiles in ten.
 * tear-sweat (12/23): smirk and flat too. Never angry, void, gloom, dark, teary or the sweat: those are for a reason (owner).
 */
const IDLE: IdleConfig = {
  rest: [0.8, 2.2], hold: [1.6, 2.8],
  head: { left: 6, right: 5.5, roll: 1.5, body: 0.6 },
  rock: { size: 2.2 / (BODY_ROLL / 10), period: [4.2, 5.4], head: 0.8 }, // ±2.2° of body, the head adds about 0.65°
  faces: {
    every: [8, 14],
    list: [
      { expression: 'smile', weight: 3.6, hold: [3, 4.5], with: ['tilt', 'tiltL', 'yura'], accent: { motion: 'flutter', chance: 0.3 } },
      { expression: 'jito', weight: 1.6, hold: [2.6, 3.8], with: ['lean', 'leanL'] },
      { expression: 'worried', weight: 1.6, hold: [2.8, 4], with: ['tilt', 'tiltL'] },
      { expression: 'jito_worried', weight: 1.4, hold: [2.8, 4], with: ['shake', 'leanL'] },
      { expression: 'brow_up', weight: 1.4, hold: [1.8, 2.8], with: ['nodSmall', 'tilt'] },
      { expression: 'brow_down', weight: 1, hold: [1.8, 2.8], with: ['nodSmall', 'lean'] },
      { expression: 'smirk', weight: 1.6, hold: [2.6, 3.8], with: ['tilt', 'leanL'] },
      { expression: 'flat', weight: 1.2, hold: [2.2, 3.2], with: ['tiltL', 'lean'] },
    ],
  },
  gestures: [
    { motion: 'tilt', weight: 2, scale: 0.85 }, { motion: 'tiltL', weight: 2, scale: 0.85 },
    { motion: 'nodSmall', weight: 1.5 }, { motion: 'shake', weight: 1.2, scale: 0.8 },
    { motion: 'lean', weight: 1.3, scale: 0.7 }, { motion: 'leanL', weight: 1.3, scale: 0.7 },
    { motion: 'yura', weight: 3 },
  ],
};

const mirrored = (c: MotionClip, id: string, label: string): MotionClip => ({
  ...c, id, label,
  tracks: Object.fromEntries(Object.entries(c.tracks).map(([k, v]) => [k, ['angleX', 'angleZ', 'bodyAngleX', 'bodyAngleZ', 'weightShift', 'gazeX'].includes(k) ? v.map(([t, x]) => [t, x ? -x : 0] as const) : v])),
});
/**
 * Gestures of this model (motion-plus). The head itself rolls at most 6° (beyond, the neck shifts at the collar), so
 * a tilt is head + body. The face keeps looking at the viewer: no yaw in the tilts, eyes held against the shake.
 */
const TILT: MotionClip = {
  id: 'tilt', label: '首かしげ 右', duration: 2.6, interp: 'smooth',
  tracks: {
    angleZ: [[0, 0], [0.6, 13.5], [1.75, 12.5], [2.6, 0]],
    angleY: [[0, 0], [0.6, 3], [1.75, 2.5], [2.6, 0]],
    bodyAngleZ: [[0, 0], [0.75, 4], [1.75, 3.6], [2.6, 0]],
    browY: [[0, 0], [0.5, 0.35], [1.8, 0.3], [2.6, 0]],
  },
};
const LEAN: MotionClip = {
  id: 'lean', label: '体かたむけ 右', duration: 3.6, interp: 'smooth',
  tracks: {
    bodyAngleZ: [[0, 0], [1.05, 7.5], [2.3, 7], [3.6, 0]],
    angleZ: [[0, 0], [0.9, -6], [2.2, -5], [3.5, 0]],
    weightShift: [[0, 0], [1.05, 0.35], [2.3, 0.35], [3.6, 0]],
  },
};
/** Rocking from side to side, clearly larger than the constant one of the idle; the head swings a little after the body. */
const YURA: MotionClip = {
  id: 'yura', label: '大きくゆらゆら', duration: 5.4, interp: 'smooth',
  tracks: {
    bodyAngleZ: [[0, 0], [0.95, 5], [2.45, -5.2], [3.95, 4.4], [5.4, 0]],
    angleZ: [[0, 0], [1.15, 5], [2.65, -5], [4.15, 4], [5.4, 0]],
    weightShift: [[0, 0], [0.95, 0.3], [2.45, -0.3], [3.95, 0.25], [5.4, 0]],
  },
};
/** Happy flutter without a jump (owner, 12/23): three beats of the wings, about two a second. The wings alone. */
const FLUTTER: MotionClip = {
  id: 'flutter', label: 'はねぱた', duration: 1.8, interp: 'smooth',
  tracks: { wingFlap: [[0, 0], [0.24, 1], [0.48, -0.65], [0.74, 1], [0.98, -0.65], [1.24, 0.9], [1.5, -0.35], [1.8, 0]] },
};
const SWAP_MOTIONS: Record<string, MotionClip> = {
  nod: {
    id: 'nod', label: 'うなずき', duration: 1.7, interp: 'smooth',
    tracks: {
      ...ALL_MOTIONS.nod.tracks,
      angleY: [[0, 0], [0.3, -18], [0.62, 4], [0.96, -13], [1.3, 2], [1.7, 0]],
      angleZ: [[0, 0], [1.7, 0]],
      bodyAngleY: [[0, 0], [0.34, -4], [0.68, 1], [1, -2.5], [1.7, 0]],
    },
  },
  nodSmall: {
    id: 'nodSmall', label: '小さくうなずき', duration: 1.3, interp: 'smooth',
    tracks: { angleY: [[0, 0], [0.34, -12], [0.72, 2], [1.3, 0]], bodyAngleY: [[0, 0], [0.38, -2.5], [0.8, 0.5], [1.3, 0]] },
  },
  shake: {
    id: 'shake', label: '小さく首ふり', duration: 1.9, interp: 'smooth',
    tracks: {
      angleX: [[0, 0], [0.26, -5.5], [0.62, 6], [0.98, -5], [1.34, 3], [1.9, 0]],
      angleZ: [[0, 0], [0.28, -2], [0.64, 2], [1, -1.6], [1.36, 1], [1.9, 0]],
      gazeX: [[0, 0], [0.26, 0.3], [0.62, -0.3], [0.98, 0.25], [1.34, -0.15], [1.9, 0]],
    },
  },
  tilt: TILT, tiltL: mirrored(TILT, 'tiltL', '首かしげ 左'),
  lean: LEAN, leanL: mirrored(LEAN, 'leanL', '体かたむけ 左'),
  yura: YURA,
  flutter: FLUTTER,
};

/** The shared presets without the wink: both eyes of these models are one image, so it only half-closed both (owner, 12/24). Voice cues still turn wink into smile. */
const { wink: _noWink, ...SHARED_EXPRESSIONS } = EXPRESSIONS;

/** Vertical distance from the middle line of `brows` / `brows_smile` to `brows_worried`, [canvas x, px] (measured on the images). */
const TO_WORRIED: Record<string, [number, number][]> = {
  brows: [[1072, 5.3], [1084, 7.2], [1108, 8.2], [1120, 7], [1132, 4.5], [1144, 0.5], [1156, -4.3], [1288, -8.1], [1300, -3], [1312, -0.7], [1324, 2], [1336, 4.7], [1348, 7.2], [1360, 7.4], [1372, 5.1], [1384, 4.1]],
  brows_smile: [[1072, 1.2], [1084, 4.8], [1096, 7.7], [1108, 9.6], [1120, 9.7], [1132, 8.9], [1144, 6.8], [1156, 1.8], [1288, -6.1], [1300, 2.4], [1312, 6.9], [1324, 9.2], [1336, 10.1], [1348, 9.9], [1360, 8.9], [1372, 6.4], [1384, 3.1]],
};
/** The same to `brows_angry` (trio, 12/23). */
const TO_ANGRY: Record<string, [number, number][]> = {
  brows: [[1075, -14.8], [1087, -8.8], [1099, -0.1], [1111, 8], [1123, 14.7], [1135, 19.9], [1147, 24.1], [1159, 28.2], [1171, 32], [1279, 36.1], [1291, 34.8], [1303, 30.1], [1315, 24.5], [1327, 19.6], [1339, 14.7], [1351, 9], [1363, 0.9], [1375, -6.9], [1387, -11.7]],
  brows_smile: [[1070, -21.5], [1082, -14.4], [1094, -4.4], [1106, 5.9], [1118, 14.5], [1130, 21.8], [1142, 28.3], [1154, 32.7], [1166, 33.9], [1286, 37.5], [1298, 37.3], [1310, 34], [1322, 28.8], [1334, 22.5], [1346, 15.1], [1358, 6.9], [1370, -2.4], [1382, -10.7], [1394, -15]],
};
/** From the neutral closed mouth to the other closed mouths: new left / right end, vertical distance along the line. */
const MOUTHS = [
  { id: 'mouth_flat', param: 'exp:flat', ends: [1221, 1272], dy: [[1204, 7], [1210, 4.3], [1216, 0.8], [1222, -1.6], [1236, -4.7], [1254, -4.3], [1270, 0.8], [1276, 3.4], [1282, 6.6], [1288, 10.1]] as [number, number][] },
  { id: 'mouth_smirk', param: 'exp:smirk', ends: [1204, 1300], dy: [[1204, 1.6], [1210, 2.1], [1216, 1.3], [1222, 0.2], [1270, -5.1], [1276, -4], [1282, -6.2], [1288, -8.9]] as [number, number][] },
];
/** Opacity of the crystals' light: breathed out / in, silent and at full voice (owner: weak, 5–20 %). */
const GLOW = { silent: [0.06, 0.12], voice: [0.12, 0.2] };
/** What lies over the whole face (role face_overlay): the parameter that shows it and its opacity at 1. The sweat belongs to no expression. */
const OVERLAYS: Record<string, [param: string, opacity: number]> = {
  face_gloom: ['exp:gloom', 0.6], blush_strong: ['blush', 1], sweat_big: ['sweatBig', 1], sweat_small: ['sweatSmall', 1],
};
const along = (table: [number, number][], x: number): number => {
  if (x <= table[0][0]) return table[0][1];
  for (let i = 1; i < table.length; i++) {
    const [x0, y0] = table[i - 1], [x1, y1] = table[i];
    if (x <= x1) return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
  }
  return table[table.length - 1][1];
};

export function buildSwapRig(spec: PartsSpec, man: PackedManifest, opt: AutoRigOptions): LayeredRig {
  const A = (name: string, fallback: Pt): Pt => (spec.anchorPoints[name] as Pt | null) ?? fallback;
  const W = man.canvas.width, H = man.canvas.height;
  const has = (id: string) => id in man.parts;
  const rectOf = (id: string) => man.parts[id].rect;
  const roleOf = new Map(spec.parts.map(p => [p.id, p.role]));
  const idByRole = (role: string) => spec.parts.find(p => p.role === role && has(p.id))?.id;
  const notes: string[] = [];
  const waist = A('waist_center', [W / 2, H * 0.7]);
  const neck = A('neck_base', [W / 2, H * 0.43]);
  const headC = A('head_center', [W / 2, H * 0.27]);
  const deformers: Deformer[] = [];

  // ---- body ----
  deformers.push(rot('root', null, waist, [
    { param: 'bodyY', keys: [-120, 0, 120], forms: [{ dy: 120 }, {}, { dy: -120 }] },
  ]));
  deformers.push(rot('body_roll', 'root', waist, [
    { param: 'bodyAngleZ', keys: [-10, 10], forms: [{ angle: -BODY_ROLL }, { angle: BODY_ROLL }] },
    { param: 'weightShift', keys: [-1, 1], forms: [{ angle: -1.2 }, { angle: 1.2 }] },
  ], { axis: 'y', from: waist[1], to: waist[1] + 350, min: 0 }));
  const upper = (y: number) => 1 - smooth((y - (neck[1] + 80)) / Math.max(1, waist[1] - neck[1] - 80));
  const chest = (y: number) => Math.max(0, 1 - Math.abs(y - (neck[1] + 180)) / 180);
  deformers.push(warp('body_group', 'body_roll', [0, 0, W, H], 8, Math.round(H / 104), [ // rows of 104 px
    { params: ['breath'], keys: [[0, 1]], fns: [zero, (x, y) => [Math.sign(x - waist[0]) * 1.2 * chest(y), -3.5 * upper(y)]] },
    { params: ['bodyAngleX'], keys: [[-10, 0, 10]], fns: [(_x, y) => [-10 * upper(y), 0], zero, (_x, y) => [10 * upper(y), 0]] },
    { params: ['bodyAngleY'], keys: [[-10, 0, 10]], fns: [(_x, y) => [0, 4 * upper(y)], zero, (_x, y) => [0, -4 * upper(y)]] },
    { params: ['weightShift'], keys: [[-1, 0, 1]], fns: [(_x, y) => [-12 * upper(y), 0], zero, (_x, y) => [12 * upper(y), 0]] },
  ]));

  // ---- head ----
  // rig2 (12/21): torso.png's top edge was cleaned (torso-cleanup-report.md), so the roll and the
  // upward pitch are no longer held back for it (AGY review P2-8: up +6.8°, roll ±11°).
  const faceId = idByRole('head_base');
  const fb = faceId ? rectOf(faceId) : null;
  const chinY = spec.anchorPoints.mouth_center ? (spec.anchorPoints.mouth_center as Pt)[1] + 75 : (fb ? fb[1] + fb[3] * 0.75 : headC[1] + 200);
  const headBlocks = [
    { param: 'angleZ', keys: [-30, 30], forms: [{ angle: -11 }, { angle: 11 }] },
    { param: 'angleX', keys: [-30, 30], forms: [{ dx: -6 }, { dx: 6 }] },
    { param: 'angleY', keys: [-30, 30], forms: [{ dy: 3 }, { dy: -3 }] },
  ];
  // face_base also holds the neck skin: below the chin it stays with the torso. AGY P1-6 asked for a
  // shorter band (−15…+25) so the two neck outlines drift less; with the wider pitch / roll of rig2 a
  // 40 px band folds the face_base mesh under the chin (up/down 30 + roll 30), so it is 80 px, moved
  // 10 px up from rig1 (−10…+70 → −20…+60).
  // face-fix (12/22): starts 22 px below the chin line (the head nods down up to ~20 px before this rotation
  // is applied), so no part of the face outline is ever in the band: a fade across the jaw bent the outline.
  const neckFade = { axis: 'y' as const, from: chinY + 22, to: chinY + 102, min: 0 };
  deformers.push(rot('head_group', 'body_group', neck, headBlocks, neckFade));
  deformers.push(rot('hair_follow', 'body_group', neck, headBlocks, { axis: 'y', from: chinY + 22, to: waist[1], min: 0.3 }));

  // ---- head turn ----
  // Every head layer gets a 9×5 (angleX × angleY) ellipsoid warp with its own depth (as tenshi E2).
  // With the turn keyform layers (`turn_key`, the head drawn turned left / right) the horizontal turn
  // is no longer only a warp of the frontal drawing: each frontal layer cross-fades into its turned
  // drawing while both are warped to meet half way — the frontal layer is turned forward by
  // D·|a|/30, the turned layer is turned back from its drawn pose by D·(|a|/30 − 1) — so what the
  // eye follows is the drawn angle arriving, not a flat face being stretched.
  // D (per layer and side) is the turn that reproduces the drawing's own displacement of that layer
  // (parts.json turnKeyforms, measured centroids): the material turns the features (mouth ≈ 20–25°,
  // eyes ≈ 8–16°) but keeps the hair / hat silhouette almost in place, so hair layers get D = 0
  // (pure cross-fade) and the face outline only a few degrees.
  const top = Math.min(A('hair_root_back', [headC[0], headC[1] - 300])[1], fb ? fb[1] : Infinity);
  const HC = { x: headC[0], y: (top + chinY) / 2, rx: fb ? fb[2] * 0.5 : 220, ry: ((chinY - top) / 2) * 1.35 };
  const surface = (x: number, y: number) => {
    const nx = (x - HC.x) / HC.rx, ny = (y - HC.y) / HC.ry;
    return Math.sqrt(Math.max(0, 1 - nx * nx - ny * ny));
  };
  const turnSides = (['L', 'R'] as const).filter(s => spec.parts.some(p => p.role === 'turn_key' && p.id.endsWith(`_t${s}`) && has(p.id)));
  type TurnMeasure = Record<'L' | 'R', Record<string, { front: Pt; dx: number; dy: number }>>;
  const tk = (spec as unknown as { turnKeyforms?: TurnMeasure }).turnKeyforms;
  const hasTurn = turnSides.length === 2 && !!tk;
  const NO_TURN_YAW = opt.turnYaw * 0.65; // ±10.4°: the plain-warp turn of rig1 (no keyform drawings)
  const pitchDown = opt.turnPitch * 0.75, pitchUp = opt.turnPitch * 0.75;
  const FOCAL = 10 * HC.rx;
  const TX = [-30, -22.5, -15, -13, 0, 13, 15, 22.5, 30];
  // ---- one rigid transform for the whole head inside the small range (face-fix, 12/22) ----
  // Up to |angleX| = SMALL every frontal head layer (hair_back, face_base, hair_side, eyes, brows, mouth,
  // bangs, hat) gets the SAME translation, linear in angleX / angleY: eyes, mouth and outline cannot
  // drift against each other and the outline cannot swell or shrink. The per-layer turns below (own
  // yaw / depth per layer, ellipsoid) only start beyond it, in the turn-keyform swap band.
  // It only fades over the neck (face) and down the hanging hair.
  const SMALL = 13;
  const HEAD_SHIFT = { x: 1.2, y: 0.8 }; // canvas px per unit of angleX / angleY (up = +)
  const TY = [-30, -15, 0, 15, 30];
  type Mode = 'F' | 'L' | 'R';
  /** signed turn (deg) and vertical shift (px) of a layer's drawing on each side */
  type Drawn = { L: { yaw: number; dy: number }; R: { yaw: number; dy: number } };
  const turn = (id: string, parent: string, rect: Rect, depth: (x: number, y: number) => number,
    weight: (x: number, y: number) => number, drawn: Drawn, mode: Mode = 'F', rigidW: (y: number) => number = () => 1): WarpDeformer => {
    const cols = Math.max(8, Math.round(rect[2] / 40)), rows = Math.max(8, Math.round(rect[3] / 40));
    const pts = gridPoints(rect, cols, rows);
    const forms: PartForm[] = [];
    for (const ky of TY) for (const kx of TX) {
      if (mode === 'F' && Math.abs(kx) <= SMALL) {
        const tx = HEAD_SHIFT.x * kx, ty = -HEAD_SHIFT.y * ky;
        forms.push(kx === 0 && ky === 0 ? {} : { offsets: offsetsFrom(pts, (_x, y) => { const w = rigidW(y); return [tx * w, ty * w]; }) });
        continue;
      }
      // progress towards the side the head turns to (0 front … 1 = the drawn pose)
      const side: 'L' | 'R' = kx < 0 ? 'L' : 'R', f = Math.abs(kx) / 30;
      let yaw: number, dy: number;
      if (mode === 'F') { yaw = drawn[side].yaw * f; dy = drawn[side].dy * f; }
      else if (mode === side && kx !== 0) { yaw = drawn[mode].yaw * (f - 1); dy = drawn[mode].dy * (f - 1); }
      else { yaw = -drawn[mode].yaw; dy = -drawn[mode].dy; } // the other side / centre: hidden, parked at the front pose
      const a = yaw * (Math.PI / 180), b = (((ky > 0 ? pitchUp : pitchDown) * ky) / 30) * (Math.PI / 180);
      if (a === 0 && b === 0 && dy === 0) { forms.push({}); continue; }
      forms.push({
        offsets: offsetsFrom(pts, (x, y) => {
          const w = weight(x, y);
          if (w === 0) return [0, 0];
          const X = x - HC.x, Y = y - HC.y, Z = depth(x, y) * HC.rx;
          const X1 = X * Math.cos(a) + Z * Math.sin(a), Z1 = -X * Math.sin(a) + Z * Math.cos(a);
          const Y2 = Y * Math.cos(b) - Z1 * Math.sin(b), Z2 = Y * Math.sin(b) + Z1 * Math.cos(b);
          const k = (FOCAL - Z) / (FOCAL - Z2);
          return [(X1 * k - X) * w, (Y2 * k - Y + dy) * w];
        }),
      });
    }
    return { type: 'warp', id, parent, rect, cols, rows, keyforms: [{ axes: [{ param: 'angleX', keys: TX }, { param: 'angleY', keys: TY }], forms }] };
  };
  // the drawn turn of a layer: yaw that moves its centroid by the measured dx at its own depth
  const HAIR_LAYERS = new Set(['hair_back', 'hair_side', 'bangs', 'hat']);
  const drawnOf = (layer: string, depth: (x: number, y: number) => number): Drawn => {
    if (!hasTurn) return { L: { yaw: -NO_TURN_YAW, dy: 0 }, R: { yaw: NO_TURN_YAW, dy: 0 } };
    const one = (s: 'L' | 'R') => {
      const m = tk![s]?.[layer];
      if (!m || HAIR_LAYERS.has(layer)) return { yaw: 0, dy: 0 };
      const Z = Math.max(0.2, depth(m.front[0], m.front[1])) * HC.rx;
      return { yaw: (Math.asin(Math.max(-0.7, Math.min(0.7, m.dx / Z))) * 180) / Math.PI, dy: m.dy };
    };
    return { L: one('L'), R: one('R') };
  };
  const headIds = spec.parts.filter(p => p.zIndex !== null && has(p.id) && ['head_base', 'hair_front', 'face_detail', 'brow', 'mouth_line', 'variant', 'turn_key'].includes(p.role)).map(p => p.id);
  const headRect = expand(union(headIds.map(rectOf)), 100);
  const faceW = (_x: number, y: number) => 1 - smooth((y - (chinY - 40)) / 100);
  const hang = (_x: number, y: number) => 1 - smooth((y - chinY) / 260);
  // fades of the rigid head motion: start one warp row (40 px) below the chin line, so that the
  // bilinear grid is exactly rigid everywhere above it
  const rigidFace = (y: number) => 1 - smooth((y - (chinY + 20)) / 90);
  // neck-fix (12/22): face_base also carries the neck, whose edges touch the collar beside the jaw, above
  // the chin tip: a fade by height alone let them slide along the collar. With the drawn jaw line in the
  // spec, the whole layer moves rigidly here and the neck is held in place on the part itself (neckHold).
  const jaw = (spec as unknown as { jawLine?: Pt[] }).jawLine;
  const rigidHair = (y: number) => 1 - smooth((y - (chinY + 20)) / 260);
  const sideId = idByRole('hair_side'), backId = idByRole('hair_back'), bangsId = idByRole('hair_front');
  const hatId = has('hat') ? 'hat' : undefined;
  const frontLayerOf = (id: string) => id.replace(/_t[LR]$/, '');
  const withTurns = (id: string | undefined) => id ? [id, ...turnSides.map(s => `${id}_t${s}`).filter(has)] : [];
  const hangRect = union([headRect, ...[...withTurns(sideId), ...withTurns(backId)].map(id => expand(rectOf(id), 100))]);
  hangRect[3] = Math.max(hangRect[3], chinY + 420 - hangRect[1]);

  // ---- physics sway (multi-segment, as autorig.ts 5-2-fix) ----
  // Order: part → its turn warp → the sway warp → head / hair_follow. Turning first lets the frontal
  // and the turned layers share one sway warp (rect covers both, and the turned positions).
  const chainById = new Map(SWAP_CHAINS.map(c => [c.id, c]));
  const SIN45 = Math.SQRT1_2;
  const segBlocks = (param: string, rootY: number, tipY: number, amp: number, vert: number, xw: (x: number) => number = () => 1): WarpBlock[] => {
    const c = chainById.get(param)!;
    const span = Math.max(1, tipY - rootY), effLen = Math.min(c.length, span), step = effLen / c.segments;
    let lever = 0;
    for (let k = 0; k < c.segments; k++) lever += Math.min(step, Math.max(0, tipY - (rootY + k * step)));
    const sx = lever > 0 ? amp / (SIN45 * lever) : 0;
    const out: WarpBlock[] = [];
    for (let k = 1; k <= c.segments; k++) {
      const yk = rootY + (k - 1) * step;
      const f = (s: number) => (x: number, y: number): Pt => {
        if (y <= yk) return [0, 0];
        const d = Math.min(step, y - yk);
        return [s * SIN45 * d * sx * xw(x), -Math.abs(s) * d * sx * vert * xw(x)];
      };
      out.push({ params: [`${param}#${k}`], keys: [[-1, 0, 1]], fns: [f(-1), zero, f(1)] });
    }
    return out;
  };
  const swayWarp = (id: string, parent: string, rect: Rect, blocks: WarpBlock[]) =>
    warp(id, parent, rect, 8, Math.max(12, Math.round(rect[3] / 40)), blocks);
  const g = opt.physicsGain;
  // per head layer class: [front part id, depth, weight, turn-warp id prefix, parent of the turn warps]
  const classes: { ids: string[]; depth: (x: number, y: number) => number; weight: (x: number, y: number) => number; name: string; parent: string }[] = [];
  if (backId) {
    const r = expand(union(withTurns(backId).map(rectOf)), 120);
    deformers.push(swayWarp('hair_back_sway', 'hair_follow', r, segBlocks('hairBack', A('hair_root_back', headC)[1] + 120, r[1] + r[3], 0.5 * opt.hairBackSwayPx * g.hairBack, 0.06)));
    classes.push({ ids: [backId], depth: () => opt.backDepth, weight: hang, name: 'turn_back', parent: 'hair_back_sway' });
  }
  if (sideId) {
    const r = expand(union(withTurns(sideId).map(rectOf)), 120);
    // combined side locks and right ponytail: left half follows hairSideL, right half hairSideR
    // (the ponytail: a little more amplitude and less drag, AGY P2-9)
    const wl = (x: number) => 1 - smooth((x - (headC[0] - 60)) / 120);
    const amp = opt.hairSideSwayPx * g.hairSide;
    const rootY = A('hair_root_side', headC)[1] + 100;
    deformers.push(swayWarp('hair_side_sway', 'hair_follow', r, [
      ...segBlocks('hairSideL', rootY, r[1] + r[3], 0.6 * amp, 0.06, wl),
      ...segBlocks('hairSideR', rootY, r[1] + r[3], 0.68 * amp, 0.06, x => 1 - wl(x)),
    ]));
    // side locks lie on the cheeks: they turn with the face surface (just in front of it)
    classes.push({ ids: [sideId], depth: (x, y) => surface(x, y) + 0.05, weight: hang, name: 'turn_side', parent: 'hair_side_sway' });
  }
  if (bangsId) {
    const r = expand(union(withTurns(bangsId).map(rectOf)), 120);
    deformers.push(swayWarp('bangs_sway', 'head_group', r, segBlocks('hairFront', A('bangs_root', headC)[1] + 60, r[1] + r[3], opt.bangsSwayPx * g.hairFront, 0.06)));
    classes.push({ ids: [bangsId], depth: (x, y) => surface(x, y) + opt.bangsDepth, weight: () => 1, name: 'turn_bangs', parent: 'bangs_sway' });
  }
  if (hatId) {
    const hc = A('hat_center', [headC[0], headC[1] - 250]);
    // ±4.5° (AGY P1-5): the mob cap sits on the skull, ±10° made it look like slipping off
    deformers.push(rot('hat_sway', 'head_group', [hc[0], hc[1] + 80], [{ param: 'hatSway#1', keys: [-1, 1], forms: [{ angle: -4.5 }, { angle: 4.5 }] }]));
    classes.push({ ids: [hatId], depth: (x, y) => surface(x, y) + opt.bangsDepth + 0.05, weight: () => 1, name: 'turn_hat', parent: 'hat_sway' });
  }
  const FACE = ['face_detail', 'brow', 'mouth_line', 'variant', 'void_patch'];
  if (faceId) classes.push({ ids: [faceId], depth: surface, weight: faceW, name: 'face_group', parent: 'head_group' });
  // features: one warp per frontal feature layer (its expression variants share it)
  const featureDepth = (x: number, y: number) => surface(x, y) + opt.featureDepth;
  for (const [layer, name] of [['eyes', 'face_eyes'], ['brows', 'face_brows'], ['mouth', 'face_mouth']] as const) {
    const ids = spec.parts.filter(p => p.zIndex !== null && has(p.id) && (p.id === layer || ((p.role === 'variant' || p.role === 'eye_split' || p.role === 'void_patch') && (p as unknown as { extract?: { variantOf?: string } }).extract?.variantOf === layer))).map(p => p.id);
    if (ids.length) classes.push({ ids, depth: featureDepth, weight: () => 1, name, parent: 'head_group' });
  }
  const restFeatures = spec.parts.filter(p => FACE.includes(p.role) && p.zIndex !== null && has(p.id) && !classes.some(c => c.ids.includes(p.id))).map(p => p.id);
  if (restFeatures.length) classes.push({ ids: restFeatures, depth: featureDepth, weight: () => 1, name: 'face_features', parent: 'head_group' });

  const partDeformer: Record<string, string> = {};
  const rectFor = (name: string) => name === 'turn_back' || name === 'turn_side' ? hangRect : name === 'turn_hat' ? expand(union(withTurns(hatId).map(rectOf)), 100) : headRect;
  const drawnTurns: Record<string, Drawn> = {};
  for (const c of classes) {
    const layer = frontLayerOf(c.ids[0]);
    const drawn = drawnOf(layer, c.depth);
    drawnTurns[c.name] = drawn;
    const rigidW = c.name === 'face_group' ? (jaw ? undefined : rigidFace) : c.name === 'turn_back' || c.name === 'turn_side' ? rigidHair : undefined;
    deformers.push(turn(c.name, c.parent, rectFor(c.name), c.depth, c.weight, drawn, 'F', rigidW));
    for (const id of c.ids) partDeformer[id] = c.name;
    if (!hasTurn) continue;
    for (const s of turnSides) {
      const tName = `${c.name}_t${s}`;
      deformers.push(turn(tName, c.parent, rectFor(c.name), c.depth, c.weight, drawn, s));
      for (const id of c.ids) if (has(`${id}_t${s}`)) partDeformer[`${id}_t${s}`] = tName;
    }
  }
  notes.push(`turn keyforms: ${hasTurn ? Object.entries(drawnTurns).map(([n, d]) => `${n} L ${d.L.yaw.toFixed(1)}° R ${d.R.yaw.toFixed(1)}°`).join(', ') : 'none (plain warp)'}`);
  notes.push(`swap rig: head ellipsoid (${HC.x.toFixed(0)}, ${HC.y.toFixed(0)}) rx ${HC.rx.toFixed(0)} ry ${HC.ry.toFixed(0)}; turn ${hasTurn ? 'from the drawn keyforms (below)' : `±${NO_TURN_YAW.toFixed(1)}°`}, pitch +${pitchUp.toFixed(1)}° / −${pitchDown.toFixed(1)}°, roll ±11° (fades below the chin)`);

  const skirtId = spec.parts.find(p => p.role === 'cloth_physics' && has(p.id))?.id;
  if (skirtId) {
    const r = expand(rectOf(skirtId), 40);
    deformers.push(swayWarp('skirt_sway', 'body_group', r, segBlocks('skirtSway', A('skirt_waist', waist)[1] - 40, r[1] + r[3], opt.skirtSwayPx * 3, 0)));
    partDeformer[skirtId] = 'skirt_sway';
  }
  if (has('necktie')) {
    const r = expand(rectOf('necktie'), 20);
    // 10 → 16 px (AGY P2-9: it read as almost still)
    deformers.push(swayWarp('tie_sway', 'body_group', r, segBlocks('bowSway', A('necktie_center', neck)[1] - 20, r[1] + r[3], 16, 0.05)));
    partDeformer.necktie = 'tie_sway';
  }
  for (const [id, side, root] of [['wing_left', 'L', 'wing_root_L'], ['wing_right', 'R', 'wing_root_R']] as const) {
    if (!has(id)) continue;
    const pivot = A(root, [W / 2, neck[1]]);
    const sgn = side === 'L' ? -1 : 1; // breathing lifts both wing tips outward
    deformers.push(rot(`${id}_rot`, 'body_group', pivot, [
      { param: 'breath', keys: [0, 1], forms: [{}, { angle: WING.breath * sgn }] },
      { param: `wing${side}#1`, keys: [-1, 1], forms: [{ angle: -WING.root }, { angle: WING.root }] },
      { param: `wing${side}#2`, keys: [-1, 1], forms: [{ angle: -WING.tip }, { angle: WING.tip }] },
      { param: 'wingFlap', keys: [-1, 1], forms: [{ angle: WING_FLAP * sgn }, { angle: -WING_FLAP * sgn }] }, // + = tips up
    ]));
    partDeformer[id] = `${id}_rot`;
    if (has(`${id}_glow`)) partDeformer[`${id}_glow`] = `${id}_rot`;
  }

  // ---- parts ----
  const eyesOpen = ['eyes', 'eyes_half', 'eyes_closed'].every(has);
  const mouthSwap = has('mouth') && has('mouth_open');
  // sclera / iris / lash split of the open eyes (spec/derive-iris-parts.py): drawn instead of `eyes`
  const EYE_SPLIT = ['eyes_white', 'eyes_iris', 'eyes_lash'];
  const eyeSplit = eyesOpen && EYE_SPLIT.every(has);
  // canvas px the iris travels at gaze ±1. To the right the iris of the left eye reaches the inner corner of the eye
  // (no lid line there to hide it): there the sclera gives way by `corner` px sideways
  // and `below` px down (trio, 12/23; without it, until then, the iris was cut beyond 6 px).
  const GAZE = { x: 8, y: 2, corner: 3, below: 1.2 };
  // smile (12/22): with rising eyeSmile the eyes go open → half → closed → smiling arcs, like a blink.
  // These are cuts (EPS wide), not dissolves: an expression eases out slowly, and a frame caught inside
  // a dissolve shows grey see-through eyes. Mouth and brows first move onto the smiling image and then
  // change over (new one in first, old one out after).
  const LID = { half: 0.15, closed: 0.32, arcs: 0.6 }, EPS = 0.001;
  const smileEyes = eyesOpen && has('eyes_smile');
  const smileMouth = mouthSwap && has('mouth_smile');
  const smileBrows = smileEyes && has('brows_smile');
  // expr2 (12/22): eyes_jito replaces the open and the half eyes in one cut (its lids are where eyes_half
  // has them, so no step in between); a blink and the smile still close over it. brows_worried takes over
  // from both other brows, which first bend onto it.
  const jitoEyes = eyesOpen && has('eyes_jito'), JITO = 0.5;
  // tear-sweat (12/23): eyes_teary stands in for the open eyes only, with the same cut. Below that a blink goes through the
  // same half and closed eyes, and jito, which has no tears, wins when both are asked for.
  const tearyEyes = eyesOpen && has('eyes_teary');
  const worriedBrows = has('brows') && has('brows_worried');
  // trio (12/23): angry brows the same way, two more closed mouths, eyes without catch-lights
  const angryBrows = has('brows') && has('brows_angry');
  const browSwaps = [
    { id: 'brows_worried', param: 'exp:worried', to: TO_WORRIED, on: worriedBrows },
    { id: 'brows_angry', param: 'exp:angry', to: TO_ANGRY, on: angryBrows },
  ].filter(b => b.on);
  const mouths = MOUTHS.filter(m => mouthSwap && has(m.id));
  const voidEyes = eyeSplit && has('eyes_highlight');
  // eye openness (average of both eyes, eyeSmile closes them) → which eye image is shown. Upper
  // layers fade in first and the lower one drops after (no see-through frame); z: eyes < closed < half.
  // Thresholds from AGY P1-4: closed below 0.38, so a blink holds the closed image ≈2 frames at 30 fps.
  const OK = [0, 0.379, 0.38, 0.381, 0.708, 0.709, 0.71, 1, 1.25]; // cuts, 0.001 wide: a wider overlap shows doubled lashes for a frame
  const SK = smileEyes ? [0, LID.half, LID.half + EPS, LID.closed, LID.closed + EPS, LID.arcs + EPS, LID.arcs + 2 * EPS, 1] : [0, 0.4, 0.5, 1];
  const eyeOpacity = (id: string, o: number): number => {
    if (id === 'eyes') return o >= 0.709 ? 1 : o <= 0.708 ? 0 : (o - 0.708) / 0.001;
    if (id === 'eyes_jito') return o >= 0.38 ? 1 : o <= 0.379 ? 0 : (o - 0.379) / 0.001;
    if (id === 'eyes_half') return o >= 0.71 ? 0 : o >= 0.709 ? (0.71 - o) / 0.001 : o >= 0.38 ? 1 : o <= 0.379 ? 0 : (o - 0.379) / 0.001;
    return o >= 0.381 ? 0 : o <= 0.38 ? 1 : (0.381 - o) / 0.001; // eyes_closed
  };
  const eyeBlock = (id: string): KeyformBlock<PartForm> => {
    const forms: PartForm[] = [];
    for (const s of SK) for (const r of OK) for (const l of OK) {
      const most = smileEyes ? (s <= LID.half ? 2 : s <= LID.closed ? 0.5 : 0) : s >= 0.5 ? 0 : 2; // widest the lids may be
      const gone = smileEyes && id === 'eyes_closed' && s > LID.arcs + EPS;
      forms.push({ opacity: gone ? 0 : eyeOpacity(id, Math.min((l + r) / 2, most)) });
    }
    return { axes: [{ param: 'eyeLOpen', keys: OK }, { param: 'eyeROpen', keys: OK }, { param: 'eyeSmile', keys: SK }], forms };
  };
  // Cross-fade of the frontal head layers and their turn keyforms (angleX only). The turned layer
  // (z + 1) fades in over the frontal one; the frontal one stays opaque underneath and only drops when
  // the turned one is fully there, so no frame is see-through.
  const AX = [-30, -19, -18, -17, -16, -15, -14, -13, 0, 13, 14, 15, 16, 17, 18, 19, 30];
  // A long dissolve of two different drawings reads as a ghosted double head (rig2 first capture at
  // angleX 12): the swap is kept short and placed mid-turn, where the warps have brought both
  // drawings closest together; outside the band each side shows one drawing only.
  const turnIn = (a: number) => smooth((Math.abs(a) - 13) / 4);     // 0 at |a| ≤ 13, 1 at |a| ≥ 17
  const frontOut = (a: number) => 1 - smooth((Math.abs(a) - 17) / 2); // 1 until |a| 17, 0 at 19
  const frontFade: KeyformBlock<PartForm> = { axes: [{ param: 'angleX', keys: AX }], forms: AX.map(a => ({ opacity: hasTurn ? frontOut(a) : 1 })) };
  const turnFade = (s: 'L' | 'R'): KeyformBlock<PartForm> => ({ axes: [{ param: 'angleX', keys: AX }], forms: AX.map(a => ({ opacity: (s === 'L' ? a < 0 : a > 0) ? turnIn(a) : 0 })) });
  // lipsync (12/22): the open mouth starts as a thin line lying on the closed one, takes over there, and from
  // then on opens continuously. Closed line out only after the thin one is fully in.
  const THIN = 0.03;
  // Middle of the drawn open mouth in each column, share of its height. The columns are as high as those of an
  // ellipse, but hang from a flat upper edge: lining up their middles turns it into an oval (mouthRound).
  const OPEN_MIDDLE: [number, number][] = [[1208, 0.33], [1212, 0.355], [1218, 0.42], [1224, 0.46], [1230, 0.485], [1236, 0.5], [1248, 0.5], [1260, 0.46], [1266, 0.435], [1272, 0.395], [1278, 0.325], [1284, 0.21]];
  // Where the points of the drawn open mouth go at mouthOpen m, mouthWide wd, mouthRound r. (1, 0, 0) = as drawn.
  const my = A('mouth_center', [1247, 580])[1]; // the heights below are measured from the middle of the closed mouth
  const [mL, mT, mR, mB] = [1208, my - 14, 1284, my + 24]; // the drawn open mouth (alpha > 0.5)
  const CLOSED_LINE: [number, number][] = [[1206, my - 1], [1212, my + 1.4], [1218, my + 3.2], [1224, my + 4.8], [1230, my + 5.8], [1236, my + 6.7], [1254, my + 6.5], [1260, my + 4.9], [1266, my + 3.1], [1272, my + 1.1], [1278, my - 1], [1284, my - 4], [1290, my - 6.3]];
  const mouthShape = (m: number, wd: number, r: number) => (x: number, y: number): Pt => {
    const mx = (mL + mR) / 2, half = (mR - mL) / 2, H = mB - mT;
    const u = (x - mx) / half, v = (y - mT) / H;
    const onLine = 1 - smooth((m - THIN) / 0.22);      // 1 = lies on the closed line, 0 = free
    const h = 0.09 + 0.91 * clamp01((m - THIN) / (1 - THIN)); // height, share of the drawn one
    const w = wd * (1 - onLine), k = r * (1 - onLine);
    const tx = mx + half * u * (w < 0 ? 1 + 0.58 * w : 1 + 0.15 * w) * (1 + 0.13 * onLine);
    const oval = k * (0.5 - along(OPEN_MIDDLE, x));
    const free = mT + 9 * (1 - h) + H * h * (v + oval);
    const line = along(CLOSED_LINE, mx + half * u * 1.13) + H * h * (v - 0.5);
    return [tx - x, free + (line - free) * onLine - y];
  };
  // the mouth line is shown while the mouth is closed (AGY P1-2: narrow cross-fade, no double mouth)
  const mouthClosedBlock = (): KeyformBlock<PartForm> => ({ axes: [{ param: 'mouthOpen', keys: [0, THIN, 0.045] }], forms: [{ opacity: 1 }, { opacity: 1 }, { opacity: 0 }] });
  // neutral image out / smile image in; between the two the neutral one has moved onto the smiling one
  const outBy = (param: string, keys: number[]): KeyformBlock<PartForm> => ({ axes: [{ param, keys }], forms: keys.map((_, i) => ({ opacity: param === 'mouthForm' ? (i === 0 ? 0 : 1) : (i === keys.length - 1 ? 0 : 1) })) });
  const inBy = (param: string, keys: number[]): KeyformBlock<PartForm> => ({ axes: [{ param, keys }], forms: keys.map((_, i) => ({ opacity: param === 'mouthForm' ? (i === 0 ? 1 : 0) : (i === keys.length - 1 ? 1 : 0) })) });
  const eyeOut = (param: string) => outBy(param, [JITO + EPS, JITO + 2 * EPS]), eyeIn = (param: string) => inBy(param, [JITO, JITO + EPS]);
  const frontOf = (id: string) => id.replace(/_t[LR]$/, '');
  const frontRole = (id: string) => roleOf.get(frontOf(id)) ?? '';

  // ---- neck hold: counter-offsets of face_base below the jaw line ----
  // Weight of the head motion at a point: 1 down to JAW_GAP px below the drawn jaw (the outline is never
  // touched), then falling to 0 = fixed to the torso. The band is short beside the neck, where the
  // collar begins ~27 px under the jaw, and longer in the middle, so the neck bends softly. Up / down
  // gets a longer band (NECK_V): the chin comes down onto the neck and must not fold it. Beyond the
  // neck's sides nothing is drawn; the band only widens there to keep the empty mesh unfolded.
  const JAW_GAP = 6, NECK_V = 92;
  const jawY = (x: number) => {
    const j = jaw!;
    if (x <= j[0][0]) return j[0][1];
    for (let i = 1; i < j.length; i++) if (x <= j[i][0]) return j[i - 1][1] + ((j[i][1] - j[i - 1][1]) * (x - j[i - 1][0])) / (j[i][0] - j[i - 1][0]);
    return j[j.length - 1][1];
  };
  const neckX = jaw ? (jaw[0][0] + jaw[jaw.length - 1][0]) / 2 : 0;
  const neckW = (x: number, y: number, band: number) => {
    const d = y - jawY(x) - JAW_GAP;
    if (d <= 0) return 1;
    const t = clamp01(d / (band + 1.5 * Math.max(0, Math.abs(x - neckX) - 95)));
    return 1 - (0.7 * t + 0.3 * smooth(t)); // near linear: soft ends, no steep middle
  };
  // sides: the collar meets the neck a little closer under the jaw on the left (28 px, right 35 px)
  const neckWx = (x: number, y: number) => {
    const side = x < neckX ? 23 : 28;
    return neckW(x, y, side + (56 - side) * smooth((85 - Math.abs(x - neckX)) / 40));
  };
  const neckWy = (x: number, y: number) => neckW(x, y, NECK_V);
  const neckHold = (pts: Pt[]): KeyformBlock<PartForm>[] => {
    const fall = (y: number) => 1 - (1 - neckFade.min) * smooth((y - neckFade.from) / (neckFade.to - neckFade.from));
    const KX = [-15, -SMALL, 0, SMALL, 15]; // beyond SMALL the per-layer turn has its own fade
    const move: PartForm[] = [];
    for (const ky of TY) for (const kx of KX) {
      if (Math.abs(kx) > SMALL || (kx === 0 && ky === 0)) { move.push({}); continue; }
      const sx = HEAD_SHIFT.x * kx, sy = -HEAD_SHIFT.y * ky;     // face_group warp
      const gx = (6 * kx) / 30, gy = (-3 * ky) / 30;             // head_group shift (headBlocks)
      move.push({ offsets: offsetsFrom(pts, (x, y) => {
        const dx = neckWx(x, y) * (sx + gx), dy = neckWy(x, y) * (sy + gy), f = fall(y + dy);
        return [dx - sx - gx * f, dy - sy - gy * f];
      }) });
    }
    const KZ = [-30, -15, 0, 15, 30];
    const turnBy = (x: number, y: number, deg: number): Pt => {
      const a = (deg * Math.PI) / 180, ox = x - neck[0], oy = y - neck[1];
      return [neck[0] + ox * Math.cos(a) - oy * Math.sin(a), neck[1] + ox * Math.sin(a) + oy * Math.cos(a)];
    };
    const roll: PartForm[] = KZ.map(kz => kz === 0 ? {} : { offsets: offsetsFrom(pts, (x, y) => {
      const deg = (11 * kz) / 30, wx = neckWx(x, y), wy = neckWy(x, y);
      if (wx === 1 && wy === 1) return [0, 0];
      const g = turnBy(x, y, deg), tx = x + (g[0] - x) * wx, ty = y + (g[1] - y) * wy; // where the point should end up
      let q: Pt = [tx, ty];                                                            // … before head_group's roll
      for (let i = 0; i < 4; i++) q = turnBy(tx, ty, -deg * fall(q[1]));
      return [q[0] - x, q[1] - y];
    }) });
    return [
      { axes: [{ param: 'angleX', keys: KX }, { param: 'angleY', keys: TY }], forms: move },
      { axes: [{ param: 'angleZ', keys: KZ }], forms: roll },
    ];
  };

  const parts: RigPart[] = [];
  for (const p of spec.parts) {
    if (p.zIndex === null || !has(p.id)) continue;
    const pk = man.parts[p.id];
    const [px, py, w, h] = pk.rect;
    const isTurn = p.role === 'turn_key';
    const tSide = isTurn ? (p.id.endsWith('_tL') ? 'L' : 'R') : null;
    const front = frontOf(p.id);
    const under = p.role === 'hair_under'; // hair-fix (12/23): the back hair behind the collar, one piece with hair_back
    const role = isTurn ? frontRole(p.id) : (roleOf.get(p.id) ?? p.role);
    const [cell, cap, floor] =
      FACE.includes(role) || role === 'eye_split' || role === 'skin_line' ? [6, 44, 6]
        : role === 'head_base' || role === 'face_overlay' ? [8, 48, 8]
          : role.startsWith('hair') ? [12, 48, 8]
            : role === 'background' ? [1e9, 1, 1]
              : [24, 40, 4];
    const cols = Math.min(cap, Math.max(floor, Math.round(w / cell)));
    const heldNeck = !!jaw && p.id === faceId; // finer rows: the neck band is only ~20 px high beside the collar
    const rows = heldNeck ? Math.round(h / 6) : Math.min(cap, Math.max(floor, Math.round(h / cell)));
    const pts = gridPoints(pk.rect, cols, rows);
    const offs = (fn: (x: number, y: number) => Pt) => offsetsFrom(pts, fn);
    const blocks: KeyformBlock<PartForm>[] = [];
    const add = (param: string, keys: number[], forms: PartForm[]) => blocks.push({ axes: [{ param, keys }], forms });
    let visible = p.defaultVisible;
    const deformer: string | null = partDeformer[under && backId ? backId : p.id]
      ?? (role === 'background' ? null : role === 'head_base' || role === 'skin_line' || role === 'face_overlay' ? 'face_group' : FACE.includes(role) ? 'face_features' : 'body_group');
    const cx = px + w / 2;
    if (heldNeck) blocks.push(...neckHold(pts));

    if (isTurn) {
      if (!hasTurn) { visible = false; notes.push(`${p.id}: turn keyform without its opposite side, not wired`); }
      else {
        visible = true;
        blocks.push(turnFade(tSide!));
        // expressions exist only for the front: the turned eyes / mouth are the neutral open eye and
        // closed mouth, shown only while that is the current state; otherwise the frontal variant
        // (half / closed eyes, open mouth), turned by the warp, shows instead (see rig2 report §制約).
        if (front === 'eyes' && eyesOpen) blocks.push(eyeBlock('eyes'));
        if (front === 'mouth' && mouthSwap) blocks.push(mouthClosedBlock());
      }
    } else if (hasTurn && ['hair_back', 'face_base', 'hair_side', 'eyes', 'brows', 'mouth', 'bangs', 'hat'].includes(p.id) && turnSides.every(s => has(`${p.id}_t${s}`))) {
      blocks.push(frontFade);
    }
    if (under && hasTurn) blocks.push(frontFade);

    if (role === 'skin_line') {
      // eyelid (12/23): the crease above the eyes stays on the skin, whatever the lids do. Only the closed and the
      // smiling eyes, which are drawn with their own crease, take it out (same cut), or there would be two.
      if (eyesOpen) blocks.push(eyeBlock('eyes_jito')); // = shown with every eye image that is not closed
      if (hasTurn) blocks.push(frontFade);
    } else if (role === 'glow') {
      // trio (12/23): the crystals shine a little, swelling with the breath and with the voice; wingGlow is the slider
      const forms = [0, 1, 2].flatMap(k => [GLOW.silent, GLOW.voice].flatMap(v => v.map(o => ({ opacity: k * o }))));
      visible = true;
      blocks.push({ axes: [{ param: 'breath', keys: [0, 1] }, { param: 'voice', keys: [0, 1] }, { param: 'wingGlow', keys: [0, 1, 2] }], forms });
    } else if (role === 'face_overlay') {
      visible = true;
      const over = OVERLAYS[p.id];
      if (over) add(over[0], [0, 1], [{ opacity: 0 }, { opacity: over[1] }]);
      else { visible = false; notes.push(`${p.id}: overlay without a parameter, not wired`); }
      if (hasTurn) blocks.push(frontFade);
    } else if (role === 'void_patch') {
      // covers the catch-lights of an eye image that is drawn whole; there exactly when that image is
      const eye = p.id.replace(/_void$/, '');
      visible = voidEyes && has(eye);
      blocks.push(eyeBlock(eye), inBy('exp:void', [0.3, 0.7]));
      if (jitoEyes) blocks.push(eye === 'eyes_jito' ? eyeIn('exp:jito') : eyeOut('exp:jito'));
    } else if (role === 'eye_split') {
      visible = eyeSplit;
      // eyes_jito and eyes_teary are drawn looking ahead: the iris slides to the centre before the cut to them (and out
      // from there after the cut back), otherwise it would jump by the whole gaze in one frame.
      const ahead = [...(jitoEyes ? ['exp:jito'] : []), ...(tearyEyes ? ['exp:teary'] : [])];
      const gaze = (param: string, forms: PartForm[]) => blocks.push({
        axes: [{ param, keys: [-1, 0, 1] }, ...ahead.map(a => ({ param: a, keys: [0, JITO] }))],
        forms: Array.from({ length: 3 * 2 ** ahead.length }, (_, i) => forms[i] ?? {}),
      });
      if (p.id === 'eyes_iris' || p.id === 'eyes_highlight') {
        // The gaze moves the iris only; lashes, outline and sclera stay. Clipped to eyes_white, whose
        // opacity (open / turn swap) it inherits in the renderer.
        gaze('gazeX', [{ offsets: offs(() => [-GAZE.x, 0]) }, {}, { offsets: offs(() => [GAZE.x, 0]) }]);
        gaze('gazeY', [{ offsets: offs(() => [0, GAZE.y]) }, {}, { offsets: offs(() => [0, -GAZE.y]) }]);
        if (p.id === 'eyes_highlight') {
          // the lights tremble: 1.3 px at most, however hard the chain swings, and float up a little with the breath
          const s = (dx: number): PartForm => ({ offsets: offs(() => [dx, 0]) });
          add('eyeShine#1', [-1, -0.3, 0, 0.3, 1], [s(-1.3), s(-1.1), {}, s(1.1), s(1.3)]);
          add('breath', [0, 1], [{}, { offsets: offs(() => [0, -0.5]) }]);
          blocks.push(outBy('exp:void', [0.3, 0.7]));
        }
      } else {
        blocks.push(eyeBlock('eyes'));
        if (jitoEyes) blocks.push(eyeOut('exp:jito'));
        if (tearyEyes) blocks.push(eyeOut('exp:teary'));
        if (hasTurn) blocks.push(frontFade);
        // inner corner of the left eye: the last 20 px of the sclera stretch, the rest of it stays
        if (p.id === 'eyes_white' && voidEyes) gaze('gazeX', [{}, {}, { offsets: offs((x, y) => x < cx ? [GAZE.corner * smooth((x - 1158) / 20), GAZE.below * smooth((x - 1150) / 15) * smooth((y - 680) / 10)] : [0, 0]) }]);
      }
    } else if (eyesOpen && (front === 'eyes' || p.id === 'eyes_half' || p.id === 'eyes_closed')) {
      if (!isTurn) { visible = !(eyeSplit && p.id === 'eyes'); blocks.push(eyeBlock(p.id)); }
      if (jitoEyes && p.id !== 'eyes_closed') blocks.push(eyeOut('exp:jito'));
      if (tearyEyes && front === 'eyes') blocks.push(eyeOut('exp:teary'));
      // no gaze here: these images have no separate iris, and moving a whole eye reads as the eye
      // sliding over the face (owner's review 12/22)
    } else if (jitoEyes && p.id === 'eyes_jito') {
      visible = true;
      blocks.push(eyeBlock('eyes_jito'), eyeIn('exp:jito'));
    } else if (tearyEyes && p.id === 'eyes_teary') {
      visible = true;
      blocks.push(eyeBlock('eyes'), eyeIn('exp:teary'));
      if (jitoEyes) blocks.push(eyeOut('exp:jito'));
    } else if (smileEyes && p.id === 'eyes_smile') {
      visible = true;
      blocks.push(inBy('eyeSmile', [LID.arcs, LID.arcs + EPS]));
    } else if (smileMouth && p.id === 'mouth_smile') {
      visible = true;
      blocks.push(inBy('mouthForm', [-0.85, -0.7]), mouthClosedBlock());
    } else if (mouths.some(m => m.id === p.id)) {
      visible = true;
      blocks.push(inBy(mouths.find(m => m.id === p.id)!.param, [0.5, 0.65]), mouthClosedBlock());
    } else if (mouthSwap && (front === 'mouth' || p.id === 'mouth_open')) {
      if (p.id === 'mouth' || front === 'mouth') {
        if (!isTurn) { visible = true; blocks.push(mouthClosedBlock()); }
        const half = w / 2;
        if (smileMouth) {
          blocks.push(outBy('mouthForm', [-0.95, -0.85]));
          const lift = { offsets: offs(x => [(2.3 * (x - cx)) / half, -3.5]) }; // onto mouth_smile (4.6 px higher, 8 px wider)
          add('mouthForm', [-0.85, -0.5], [lift, {}]);
        }
        for (const m of mouths) { // like the brows: bend onto the other mouth, new one in, old one out
          blocks.push(outBy(m.param, [0.65, 0.8]));
          const k = (m.ends[1] - m.ends[0]) / 86; // the neutral line is drawn from x 1204 to 1290
          if (!isTurn) add(m.param, [0, 0.5], [{}, { offsets: offs(x => [m.ends[0] + (x - 1204) * k - x, along(m.dy, x)]) }]);
        }
        add('mouthForm', [-1, 0, 1], [
          { offsets: offs(x => [Math.sign(x - cx) * 2 * Math.abs(x - cx) / half, -5 * ((x - cx) / half) ** 2]) }, {},
          { offsets: offs(x => [-Math.sign(x - cx) * 3 * Math.abs(x - cx) / half, 5 * ((x - cx) / half) ** 2]) },
        ]);
      } else {
        visible = true;
        add('mouthOpen', [0, THIN / 2, THIN], [{ opacity: 0 }, { opacity: 0 }, { opacity: 1 }]);
        const MO = [0, THIN / 2, THIN, 0.08, 0.14, 0.2, 0.25, 0.6, 1], MW = [-1, 0, 1], RD = [0, 1];
        blocks.push({
          axes: [{ param: 'mouthOpen', keys: MO }, { param: 'mouthWide', keys: MW }, { param: 'mouthRound', keys: RD }],
          forms: RD.flatMap(r => MW.flatMap(wd => MO.map((m): PartForm => m === 0 || (m === 1 && wd === 0 && r === 0) ? {} : { offsets: offs(mouthShape(m, wd, r)) }))),
        }); // identity at rest (hidden there anyway)
      }
    } else if ((role === 'brow' && front === 'brows') || (smileBrows && p.id === 'brows_smile') || browSwaps.some(b => b.id === p.id)) {
      for (const b of browSwaps) {
        if (p.id === b.id) { visible = true; blocks.push(inBy(b.param, [0.5, 0.65])); continue; }
        blocks.push(outBy(b.param, [0.65, 0.8]));
        const table = isTurn ? null : b.to[p.id]; // the turned brows are drawn elsewhere
        if (table) add(b.param, [0, 0.5], [{}, { offsets: offs(x => [0, along(table, x)]) }]);
      }
      if (smileBrows && !browSwaps.some(b => b.id === p.id)) {
        if (p.id === 'brows_smile') { visible = true; blocks.push(inBy('eyeSmile', [0.5, 0.65])); }
        else {
          blocks.push(outBy('eyeSmile', [0.65, 0.8]));
          add('eyeSmile', [0, 0.5], [{}, { offsets: offs(() => [0, -5]) }]); // brows_smile is drawn 5 px higher
        }
      }
      // AGY P1-3: the inner halves of the brows hide under the bangs, so each brow tilts about its own
      // visible middle (|x − cx| ≈ 0.58·half): u = +1 at the inner visible end, −1 at the outer end.
      const half = w / 2;
      const u = (x: number) => clamp01((0.62 * half - Math.abs(x - cx)) / (0.38 * half)) * 2 - 1;
      const side = (x: number) => Math.sign(x - cx);
      // idle-brow: ±6 px, measured on the drawn parts: the ends stay under the bangs and ≥ 37 px stay between brow
      // and eye, also for brows_smile, which moves by the same amount.
      add('browY', [-1, 0, 1], [{ offsets: offs(() => [0, BROW_Y]) }, {}, { offsets: offs(() => [0, -BROW_Y]) }]);
      add('browAngle', [-1, 0, 1], [{ offsets: offs(x => [0, -12 * u(x)]) }, {}, { offsets: offs(x => [0, 12 * u(x)]) }]);
      add('browForm', [-1, 0, 1], [
        { offsets: offs(x => [-side(x) * 6, 14 * u(x) + 4]) }, {},
        { offsets: offs(x => [0, -12 * u(x) - 4]) },
      ]);
    } else if (role === 'variant') {
      visible = false; // spare brows etc.: registered but not wired (assembly report §5)
      notes.push(`${p.id}: spare variant, not wired`);
    }
    parts.push({ id: p.id, file: pk.file, zIndex: p.zIndex, rect: pk.rect, deformer, mesh: { cols, rows }, clipTo: p.clipTo && has(p.clipTo) ? p.clipTo : null, visible, ...(p.blend ? { blend: p.blend } : {}), keyforms: blocks });
  }
  for (const id of man.missing) notes.push(`${id}: no image yet`);
  // small-motion (12/21, owner's decision: keep the hat, small natural head motion). Limits in
  // parameter units, derived from the wanted rotation: angleX ±10 (stays below the turn-keyform
  // swap at |angleX| 13: turn layers and per-layer turns are not reached, the head moves rigidly), angleY down 5° /
  // up 3° of pitch, angleZ ±6° of roll. The turn layers and their code stay in the rig.
  const ROLL = 11; // degrees of head roll at angleZ ±30 (headBlocks above)
  const paramLimits: Record<string, [number, number]> = {
    angleX: [-10, 10],
    angleY: [-(5 / pitchDown) * 30, (3 / pitchUp) * 30],
    angleZ: [-(6 / ROLL) * 30, (6 / ROLL) * 30],
  };
  notes.push(`small-motion limits (param units): ${Object.entries(paramLimits).map(([k, [lo, hi]]) => `${k} ${lo.toFixed(1)}…${hi.toFixed(1)}`).join(', ')}`);
  return {
    version: 1, model: man.model, canvas: man.canvas, deformers, parts, ghosts: [], notes, paramLimits,
    ...(smileEyes && smileMouth ? {
      expressions: {
        smile: { label: '笑顔', p: { eyeSmile: 1, mouthForm: -1 } },
        ...(worriedBrows ? { worried: { label: 'ハの字眉', p: { 'exp:worried': 1 } } } : {}),
        ...(jitoEyes ? { jito: { label: 'ジト目', p: { 'exp:jito': 1 } } } : {}),
        ...(worriedBrows && jitoEyes ? { jito_worried: { label: '呆れ（ジト目＋ハの字眉）', p: { 'exp:jito': 1, 'exp:worried': 1 } } } : {}),
        ...(tearyEyes ? { teary: { label: '涙目', p: { 'exp:teary': 1 } } } : {}),
        ...(tearyEyes && worriedBrows ? { teary_worried: { label: '涙目＋ハの字眉', p: { 'exp:teary': 1, 'exp:worried': 1 } } } : {}),
        ...(mouths.length === 2 && angryBrows ? {
          flat: { label: 'への字口', p: { 'exp:flat': 1 } },
          angry: { label: '怒り', p: { 'exp:flat': 1, 'exp:angry': 1 } },
          jito_angry: { label: '怒り（ジト目）', p: { 'exp:flat': 1, 'exp:angry': 1, 'exp:jito': 1 } },
          smirk: { label: 'ニヤリ', p: { 'exp:smirk': 1 } },
        } : {}),
        ...(voidEyes ? { void: { label: '虚無目', p: { 'exp:void': 1 } } } : {}),
        ...(has('face_gloom') && mouths.length === 2 && worriedBrows ? { gloom: { label: '青ざめ', p: { 'exp:gloom': 1, 'exp:worried': 1, 'exp:flat': 1 } } } : {}),
        ...(has('face_gloom') && voidEyes ? { dark: { label: '闇（影＋虚無目）', p: { 'exp:gloom': 1, 'exp:void': 1 } } } : {}),
        brow_up: { label: '眉上げ', p: { browY: 1 } },
        brow_down: { label: '眉下げ', p: { browY: -1 } },
        ...SHARED_EXPRESSIONS,
        // this mouth grows steadily with mouthOpen: 0.85 draws the 86 % open mouth that 0.6 gave before (lipsync, 12/22)
        surprise: { ...EXPRESSIONS.surprise, p: { ...EXPRESSIONS.surprise.p, mouthOpen: 0.85 } },
      },
      idle: IDLE,
    } : {}),
    motions: { ...ALL_MOTIONS, ...SWAP_MOTIONS },
    physics: { chains: SWAP_CHAINS.map(c => ({ ...c, inputs: c.inputs.map(i => ({ ...i })) })), settings: { intensity: 1, wind: 0 } },
  };
}
