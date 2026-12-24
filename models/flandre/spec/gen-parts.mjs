// Source of truth for flandre parts.json. Edit this file, then run from the repository root:
//   node models/flandre/spec/gen-parts.mjs models/flandre/spec/parts.json
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Stage-2 measurements (ROIs and anchor coordinates) and rig2 head-turn centroid measurements live next to this script.
const specDir = dirname(fileURLToPath(import.meta.url));
const measurePath = join(specDir, 'measure.json');
const measure = existsSync(measurePath) ? JSON.parse(readFileSync(measurePath, 'utf8')) : { rois: {}, anchors: {} };
const turnMeasurePath = join(specDir, 'turn-measure.json');
const turnMeasureRaw = existsSync(turnMeasurePath) ? JSON.parse(readFileSync(turnMeasurePath, 'utf8')) : null;
// outpaint (2026-12-23, spec/extend-canvas.py): the canvas got 208 rows at the top. Both measurement files stay in the
// 2496x1664 canvas they were taken in; everything is moved down here, in one place.
const TOP = 208;
const down = ([x, y]) => [x, +(y + TOP).toFixed(1)];
const rois = Object.fromEntries(Object.entries(measure.rois ?? {}).map(([k, [x, y, w, h]]) => [k, k === 'hat' ? [x, y + TOP - 40, w, h + 40] : [x, y + TOP, w, h]])); // hat: + its new top
const anchorPoints = Object.fromEntries(Object.entries(measure.anchors ?? {}).map(([k, p]) => [k, down(p)]));
const turnSide = s => Object.fromEntries(Object.entries(s).map(([k, m]) => [k, { ...m, front: down(m.front) }]));
const turnKeyforms = turnMeasureRaw ? { L: turnSide(turnMeasureRaw.L), R: turnSide(turnMeasureRaw.R) } : undefined;

const G = (id, parentId, deformer, pivot, params, physics = null, notes = '') => ({
  id, zIndex: null, parentId, role: 'group', clipTo: null, defaultVisible: false,
  extract: { method: 'none', owner: null },
  rigHints: { deformer, pivot, params, physics, notes },
});
const ph = (input, segments, stiffness, drag) => ({ input, segments, stiffness, drag });
const P = (id, zIndex, parentId, role, ex, rig, more = {}) => ({
  id, zIndex, parentId, role, clipTo: more.clipTo ?? null,
  ...(more.blend ? { blend: more.blend } : {}),
  defaultVisible: more.defaultVisible ?? true,
  ...(more.optional ? { optional: true } : {}),
  extract: {
    method: ex.method, owner: ex.owner ?? 'agy',
    extractGroup: ex.extractGroup ?? null, roi: ex.roi ?? 'full', desc: ex.desc ?? null,
    hidden: ex.hidden ?? [], marginPx: ex.marginPx ?? 0, marginUnder: ex.marginUnder ?? [],
    maxGenRatio: ex.maxGenRatio ?? 0, align: ex.align ?? 'none', ccMin: ex.ccMin ?? null, review: ex.review ?? false,
    dependsOn: ex.dependsOn ?? [], variantOf: ex.variantOf ?? null, allowRoi: ex.allowRoi ?? null,
  },
  rigHints: { deformer: rig[0], pivot: rig[1], params: rig[2], physics: rig[3] ?? null, notes: rig[4] ?? '' },
});
const grp = id => ({ extractGroup: id });

const TURN_HEAD_LAYERS = [
  ['hair_back', 60, 'head_group', 'hair_root_back'],
  ['face_base', 70, 'face_group', 'head_center'],
  ['hair_side', 80, 'face_group', 'hair_root_side'],
  ['eyes', 90, 'eyes_group', 'head_center'],
  ['brows', 100, 'face_group', 'head_center'],
  ['mouth', 110, 'mouth_group', 'mouth_center'],
  ['bangs', 120, 'face_group', 'bangs_root'],
  ['hat', 130, 'hat_group', 'hat_center'],
];

const turnKeyParts = [];
for (const side of ['L', 'R']) {
  for (const [base, z, parentId, pivot] of TURN_HEAD_LAYERS) {
    turnKeyParts.push(
      P(`${base}_t${side}`, z + 1, parentId, 'turn_key',
        { method: 'generate_variant', ...grp(`decomp_turn${side}`), roi: 'head', align: 'identity', maxGenRatio: 1, variantOf: base },
        ['warp', pivot, ['angleX', 'angleY'], null, `head-turn keyform (${side === 'L' ? 'angleX < 0' : 'angleX > 0'}) for ${base} (Canvas B)`],
        { defaultVisible: false }),
    );
  }
}

const parts = [
  // --- deformer hierarchy groups (8) ---
  G('root', null, 'warp', 'waist_center', ['weightShift', 'bodyY'], null, 'whole-model translation/sway'),
  G('body_group', 'root', 'warp', 'waist_center', ['bodyAngleX', 'bodyAngleY', 'bodyAngleZ', 'breath'], null, 'upper-body warp and roll around waist_center'),
  G('wings_group', 'body_group', 'warp', 'waist_center', ['bodyAngleX', 'bodyAngleZ', 'breath'], null, 'crystal wings parented to upper torso'),
  G('head_group', 'body_group', 'rotation', 'neck_base', ['angleZ'], null, 'head roll; child face_group handles angleX/angleY'),
  G('face_group', 'head_group', 'warp', 'head_center', ['angleX', 'angleY'], null, 'head turn ellipsoid warp; inner face features get extra parallax'),
  G('eyes_group', 'face_group', 'warp', 'head_center', ['eyeLOpen', 'eyeROpen', 'eyeSmile', 'gazeX', 'gazeY'], null, 'combined left+right eyes with discrete open/half/closed swap variants'),
  G('mouth_group', 'face_group', 'warp', 'mouth_center', ['mouthOpen', 'mouthForm'], null, 'closed smile base + discrete open-mouth swap variant'),
  G('hat_group', 'face_group', 'rotation', 'hat_center', ['hatSway'], ph(['angleX', 'angleZ'], 1, 'high', 0.6), 'mob cap + red ribbon; slight secondary lag behind head'),

  // --- 14 base production parts (back-to-front order, hat-on configuration) ---
  P('background', 0, 'root', 'background',
    { method: 'generate_hidden', ...grp('decomp_f1'), roi: 'full', align: 'identity', maxGenRatio: 1 },
    ['none', null, [], null, 'plain light-gray backdrop with floor shadow (Canvas A, RGB->RGBA); hide for transparent OBS streaming'],
    { optional: true }),
  P('wing_left', 10, 'wings_group', 'accessory',
    { method: 'generate_hidden', ...grp('decomp_f1'), roi: 'full', align: 'identity', maxGenRatio: 0.2 },
    ['rotation', 'wing_root_L', ['breath', 'bodyAngleZ'], ph(['bodyAngleX', 'bodyAngleZ', 'weightShift'], 2, 'mid', 0.45), 'viewer-left crystal wing (Canvas A); gentle breathing/sway around wing_root_L']),
  P('wing_right', 20, 'wings_group', 'accessory',
    { method: 'generate_hidden', ...grp('decomp_f1'), roi: 'full', align: 'identity', maxGenRatio: 0.2 },
    ['rotation', 'wing_root_R', ['breath', 'bodyAngleZ'], ph(['bodyAngleX', 'bodyAngleZ', 'weightShift'], 2, 'mid', 0.45), 'viewer-right crystal wing (Canvas A); gentle breathing/sway around wing_root_R']),
  P('torso', 30, 'body_group', 'torso',
    { method: 'generate_hidden', ...grp('decomp_f6'), roi: 'torso', align: 'identity', marginUnder: ['skirt', 'necktie', 'face_base', 'hair_side'], maxGenRatio: 0.35 },
    ['warp', 'waist_center', ['bodyAngleX', 'bodyAngleY', 'bodyAngleZ', 'breath'], null, 'upper-body unit: skin (neck/chest/arms/legs) + blouse + frilled collar + vest (Canvas C). External wing stubs masked via decomp-f1 char silhouette; top edge cleaned in P0']),
  P('skirt', 40, 'body_group', 'cloth_physics',
    { method: 'generate_hidden', ...grp('decomp_f6'), roi: 'torso', align: 'identity', maxGenRatio: 0.2 },
    ['chain', 'skirt_waist', ['skirtSway'], ph(['bodyAngleX', 'bodyAngleZ', 'weightShift'], 3, 'mid', 0.4), 'red skirt with white frilled hem and waistband (Canvas C)']),
  P('necktie', 50, 'body_group', 'accessory',
    { method: 'generate_hidden', ...grp('decomp_f6'), roi: 'torso', align: 'identity', maxGenRatio: 0.1 },
    ['chain', 'necktie_center', ['bowSway'], ph(['bodyAngleX', 'bodyAngleZ'], 2, 'high', 0.5), 'yellow necktie at chest (Canvas C)']),
  // hair-fix (2026-12-23, spec/derive-hair-under.py): moves exactly with hair_back
  P('hair_under', 26, 'head_group', 'hair_under',
    { method: 'programmatic', owner: 'claude', roi: 'head', dependsOn: ['hair_back', 'torso', 'face_base', 'hair_side'] },
    ['chain', 'hair_root_back', ['hairBack'], null, 'the brown inner hair going on behind collar, neck and jaw; covered completely at rest, fills the gap when the head moves']),
  P('hair_back', 60, 'head_group', 'hair_back',
    { method: 'generate_hidden', ...grp('decomp_f3'), roi: 'head', align: 'identity', marginUnder: ['face_base', 'hair_side', 'bangs'], maxGenRatio: 0.5 },
    ['chain', 'hair_root_back', ['hairBack'], ph(['angleX', 'angleZ', 'bodyAngleX', 'bodyAngleZ'], 4, 'low', 0.35), 'blonde back hair behind head, neck and shoulders (Canvas B)']),
  P('face_base', 70, 'face_group', 'head_base',
    { method: 'generate_hidden', ...grp('decomp_f2'), roi: 'head', align: 'identity', marginUnder: ['bangs', 'hair_side'], maxGenRatio: 0.5 },
    ['warp', 'head_center', ['angleX', 'angleY'], null, 'clean face + ears + neck skin with nose and blush (Canvas B); below chin follows torso via neckFade']),
  P('hair_side', 80, 'face_group', 'hair_side',
    { method: 'generate_hidden', ...grp('decomp_f3'), roi: 'head', align: 'identity', marginUnder: ['bangs'], maxGenRatio: 0.35 },
    ['chain', 'hair_root_side', ['hairSideL', 'hairSideR'], ph(['angleX', 'angleZ', 'bodyAngleX'], 4, 'low', 0.3), 'blonde side hair locks + viewer-right side ponytail with red hair tie (Canvas B)']),
  P('eyes', 90, 'eyes_group', 'face_detail',
    { method: 'generate_hidden', ...grp('decomp_f2'), roi: 'head', align: 'identity', maxGenRatio: 0.1 },
    ['swap', 'head_center', ['eyeLOpen', 'eyeROpen', 'gazeX', 'gazeY'], null, 'open eyes (both eyes combined, Canvas B); swap to eyes_half / eyes_closed during blink']),
  P('brows', 100, 'face_group', 'brow',
    { method: 'generate_hidden', ...grp('decomp_f2'), roi: 'head', align: 'identity', maxGenRatio: 0.1 },
    ['warp', 'head_center', ['browY', 'browAngle', 'browForm'], null, 'default eyebrows (both brows combined, Canvas B); kept active across expression swaps']),
  P('mouth', 110, 'mouth_group', 'mouth_line',
    { method: 'generate_hidden', ...grp('decomp_f2'), roi: 'head', align: 'identity', maxGenRatio: 0.1 },
    ['swap', 'mouth_center', ['mouthOpen', 'mouthForm'], null, 'default closed smile mouth (Canvas B); swap to mouth_open when mouthOpen increases']),
  P('bangs', 120, 'face_group', 'hair_front',
    { method: 'generate_hidden', ...grp('decomp_f3'), roi: 'head', align: 'identity', maxGenRatio: 0.35 },
    ['chain', 'bangs_root', ['hairFront'], ph(['angleX', 'angleY', 'angleZ'], 2, 'mid', 0.4), 'front bangs with crown top completion under hat (Canvas B, dy=0)']),
  P('hat', 130, 'hat_group', 'accessory',
    { method: 'generate_hidden', ...grp('decomp_f3'), roi: 'head', align: 'identity', maxGenRatio: 0.2 },
    ['warp', 'hat_center', ['angleX', 'angleY', 'hatSway'], null, 'white mob cap with viewer-right red ribbon (Canvas B); regular default-visible part']),

  // --- gaze split of `eyes` (face-fix, 2026-12-22) ---
  // Derived from parts/eyes.png without generation by spec/derive-iris-parts.py (eyes.png itself is
  // untouched). Stacked they reproduce it; the rig draws these three instead of `eyes` and lets the
  // gaze move eyes_iris only.
  P('eyes_white', 84, 'eyes_group', 'eye_split',
    { method: 'programmatic', owner: 'claude', roi: 'eyes', variantOf: 'eyes', dependsOn: ['eyes'] },
    ['warp', 'head_center', [], null, 'sclera inside the reach of the iris, painted through under it; clip mask of eyes_iris']),
  P('eyes_iris', 86, 'eyes_group', 'eye_split',
    { method: 'programmatic', owner: 'claude', roi: 'eyes', variantOf: 'eyes', dependsOn: ['eyes'] },
    ['warp', 'head_center', ['gazeX', 'gazeY'], null, 'iris + pupil of both eyes without the catch-lights, continued behind the upper lash'],
    { clipTo: 'eyes_white' }),
  P('eyes_highlight', 87, 'eyes_group', 'eye_split',
    { method: 'programmatic', owner: 'claude', roi: 'eyes', variantOf: 'eyes', dependsOn: ['eyes'] },
    ['warp', 'head_center', ['gazeX', 'gazeY', 'exp:void'], ph(['eyeLOpen', 'breath', 'angleZ'], 1, 'high', 0.25), 'the white catch-lights of both eyes (trio): goes with the iris, trembles a little, taken away by exp:void'],
    { clipTo: 'eyes_white' }),
  P('eyes_lash', 88, 'eyes_group', 'eye_split',
    { method: 'programmatic', owner: 'claude', roi: 'eyes', variantOf: 'eyes', dependsOn: ['eyes'] },
    ['warp', 'head_center', [], null, 'lashes, eye outline, lids and outer sclera (never moved by the gaze)']),

  // --- crease lines above the eyes (2026-12-23, spec/derive-eyelid-lines.py): pixels of base.png, no generation ---
  P('eyelid_lines', 74, 'face_group', 'skin_line',
    { method: 'programmatic', owner: 'claude', roi: 'eyes', dependsOn: ['face_base'] },
    ['warp', 'head_center', [], null, 'crease above both eyes, lies on the skin and moves with face_base; not drawn while eyes_closed / eyes_smile (they have their own)']),

  // --- expression variants (6, Canvas B, defaultVisible: false) ---
  P('eyes_closed', 92, 'eyes_group', 'variant',
    { method: 'generate_variant', ...grp('decomp_vclosed'), roi: 'head', align: 'identity', maxGenRatio: 1, variantOf: 'eyes', allowRoi: 'eyes' },
    ['swap', 'head_center', ['eyeLOpen', 'eyeROpen', 'eyeSmile'], null, 'closed eyes lash lines (decomp-vclosed p03); replaces eyes while keeping face_base and default brows'],
    { defaultVisible: false }),
  P('eyes_half', 94, 'eyes_group', 'variant',
    { method: 'generate_variant', ...grp('decomp_vhalf'), roi: 'head', align: 'identity', maxGenRatio: 1, variantOf: 'eyes', allowRoi: 'eyes' },
    ['swap', 'head_center', ['eyeLOpen', 'eyeROpen'], null, 'half-closed eyes (decomp-vhalf p03); replaces eyes while keeping face_base and default brows'],
    { defaultVisible: false }),
  P('mouth_open', 112, 'mouth_group', 'variant',
    { method: 'generate_variant', ...grp('decomp_vopen'), roi: 'head', align: 'identity', maxGenRatio: 1, variantOf: 'mouth', allowRoi: 'mouth' },
    ['swap', 'mouth_center', ['mouthOpen'], null, 'open mouth (decomp-vopen p05); replaces mouth while keeping face_base and default brows'],
    { defaultVisible: false }),

  // --- smile expression (2026-12-22, spec/normalize-smile-parts.py): shown by eyeSmile / mouthForm −1 ---
  P('eyes_smile', 96, 'eyes_group', 'variant',
    { method: 'generate_variant', ...grp('decomp_vsmile'), roi: 'head', align: 'identity', maxGenRatio: 1, variantOf: 'eyes', allowRoi: 'eyes' },
    ['swap', 'head_center', ['eyeSmile'], null, 'smiling-eye arcs (decomp-vsmile p03); whole-eye swap, no iris split'],
    { defaultVisible: false }),
  P('mouth_smile', 114, 'mouth_group', 'variant',
    { method: 'generate_variant', ...grp('decomp_vsmile'), roi: 'head', align: 'identity', maxGenRatio: 1, variantOf: 'mouth', allowRoi: 'mouth' },
    ['swap', 'mouth_center', ['mouthForm'], null, 'closed smile, wider and higher than the neutral mouth (decomp-vsmile p05)'],
    { defaultVisible: false }),
  P('brows_smile', 108, 'face_group', 'variant',
    { method: 'generate_variant', ...grp('decomp_vsmile'), roi: 'head', align: 'identity', maxGenRatio: 1, variantOf: 'brows', allowRoi: 'brows' },
    ['swap', 'head_center', ['eyeSmile', 'browY', 'browAngle', 'browForm'], null, 'raised smiling brows (decomp-vsmile p04)'],
    { defaultVisible: false }),

  // --- worried brows / jito eyes (2026-12-22, spec/normalize-expr2-parts.py): shown by exp:worried / exp:jito ---
  P('eyes_jito', 95, 'eyes_group', 'variant',
    { method: 'generate_variant', ...grp('decomp_vjito'), roi: 'head', align: 'identity', maxGenRatio: 1, variantOf: 'eyes', allowRoi: 'eyes' },
    ['swap', 'head_center', ['exp:jito', 'eyeLOpen', 'eyeROpen', 'eyeSmile'], null, 'flat half-lidded stare (decomp-vjito p03); whole-eye swap, no iris split'],
    { defaultVisible: false }),
  P('brows_worried', 109, 'face_group', 'variant',
    { method: 'generate_variant', ...grp('decomp_vworried'), roi: 'head', align: 'identity', maxGenRatio: 1, variantOf: 'brows', allowRoi: 'brows' },
    ['swap', 'head_center', ['exp:worried', 'browY', 'browAngle', 'browForm'], null, 'troubled brows, inner ends raised (decomp-vworried p04)'],
    { defaultVisible: false }),

  // --- closed mouths / angry brows (2026-12-23 trio, spec/normalize-trio-parts.py): exp:flat / exp:smirk / exp:angry ---
  P('mouth_flat', 115, 'mouth_group', 'variant',
    { method: 'generate_variant', ...grp('decomp_vmouth'), roi: 'head', align: 'identity', maxGenRatio: 1, variantOf: 'mouth', allowRoi: 'mouth' },
    ['swap', 'mouth_center', ['exp:flat', 'mouthOpen'], null, 'closed mouth, corners down (decomp-vmouth/flat p05)'],
    { defaultVisible: false }),
  P('mouth_smirk', 116, 'mouth_group', 'variant',
    { method: 'generate_variant', ...grp('decomp_vmouth'), roi: 'head', align: 'identity', maxGenRatio: 1, variantOf: 'mouth', allowRoi: 'mouth' },
    ['swap', 'mouth_center', ['exp:smirk', 'mouthOpen'], null, 'one-sided grin with a fang on the viewer-right (decomp-vmouth/smirk p05)'],
    { defaultVisible: false }),
  P('brows_angry', 107, 'face_group', 'variant',
    { method: 'generate_variant', ...grp('decomp_vmouth'), roi: 'head', align: 'identity', maxGenRatio: 1, variantOf: 'brows', allowRoi: 'brows' },
    ['swap', 'head_center', ['exp:angry', 'browY', 'browAngle', 'browForm'], null, 'angry brows, inner ends down (decomp-vmouth/flat p04; black outline toned to the brown of the other brows)'],
    { defaultVisible: false }),

  // --- teary eyes / sweat (2026-12-23 tear-sweat, spec/normalize-tear-sweat-parts.py): exp:teary, sweatBig, sweatSmall ---
  P('eyes_teary', 91, 'eyes_group', 'variant',
    { method: 'generate_variant', ...grp('decomp_vtear'), roi: 'head', align: 'identity', maxGenRatio: 1, variantOf: 'eyes', allowRoi: 'eyes' },
    ['swap', 'head_center', ['exp:teary', 'exp:jito', 'eyeLOpen', 'eyeROpen', 'eyeSmile'], null, 'open eyes welling up, tears on the lower lids (decomp-vtear/tear p03); whole-eye swap, no iris split; eyes_jito wins over it'],
    { defaultVisible: false }),
  P('sweat_big', 125, 'face_group', 'face_overlay',
    { method: 'generate_variant', ...grp('decomp_vsweat'), roi: 'head', align: 'identity', maxGenRatio: 1 },
    ['warp', 'head_center', ['sweatBig'], null, 'one large drop beside the temple, over the hair (decomp-vsweat/sweat-big p06); belongs to no expression']),
  P('sweat_small', 126, 'face_group', 'face_overlay',
    { method: 'generate_variant', ...grp('decomp_vsweat'), roi: 'head', align: 'identity', maxGenRatio: 1 },
    ['warp', 'head_center', ['sweatSmall'], null, 'three small drops on forehead and cheeks, over the hair (decomp-vsweat/sweat-small p06); belongs to no expression']),

  // --- eyes without catch-lights (trio, spec/derive-iris-parts.py): patches over the eye images that are drawn whole ---
  ...[['eyes_half', 97], ['eyes_jito', 98]].map(([eye, z]) => P(`${eye}_void`, z, 'eyes_group', 'void_patch',
    { method: 'programmatic', owner: 'claude', roi: 'eyes', variantOf: 'eyes', dependsOn: [eye] },
    ['swap', 'head_center', ['exp:void'], null, `covers the catch-lights of ${eye}; shown exactly when that image is`],
    { defaultVisible: false })),

  // --- effect overlays (trio, spec/derive-overlays.py): computed from her own parts, no generation ---
  ...[['wing_left', 12], ['wing_right', 22]].map(([wing, z]) => P(`${wing}_glow`, z, 'wings_group', 'glow',
    { method: 'programmatic', owner: 'claude', roi: 'full', dependsOn: [wing] },
    ['rotation', wing === 'wing_left' ? 'wing_root_L' : 'wing_root_R', ['breath', 'voice', 'wingGlow'], null, 'light of the crystals and a halo around them, moves with the wing; 6-20 % by breath and voice'],
    { blend: 'add' })),
  P('blush_strong', 75, 'face_group', 'face_overlay',
    { method: 'programmatic', owner: 'claude', roi: 'face', dependsOn: ['face_base'] },
    ['warp', 'head_center', ['blush'], null, 'stronger blush on top of the painted one, with its strokes']),
  P('face_gloom', 76, 'face_group', 'face_overlay',
    { method: 'programmatic', owner: 'claude', roi: 'face', dependsOn: ['face_base'] },
    ['warp', 'head_center', ['exp:gloom'], null, 'bluish shade from the forehead down to the eyes'],
    { blend: 'multiply' }),

  // --- spare brow variants from expression decompositions (optional, default uses brows) ---
  P('brows_closed', 102, 'face_group', 'variant',
    { method: 'generate_variant', ...grp('decomp_vclosed'), roi: 'head', align: 'identity', maxGenRatio: 1, variantOf: 'brows', allowRoi: 'brows' },
    ['swap', 'head_center', ['browY', 'browForm'], null, 'spare brows from decomp-vclosed p04 (optional; default expression uses brows)'],
    { defaultVisible: false, optional: true }),
  P('brows_half', 104, 'face_group', 'variant',
    { method: 'generate_variant', ...grp('decomp_vhalf'), roi: 'head', align: 'identity', maxGenRatio: 1, variantOf: 'brows', allowRoi: 'brows' },
    ['swap', 'head_center', ['browY', 'browForm'], null, 'spare brows from decomp-vhalf p04 (optional; default expression uses brows)'],
    { defaultVisible: false, optional: true }),
  P('brows_open', 106, 'face_group', 'variant',
    { method: 'generate_variant', ...grp('decomp_vopen'), roi: 'head', align: 'identity', maxGenRatio: 1, variantOf: 'brows', allowRoi: 'brows' },
    ['swap', 'head_center', ['browY', 'browForm'], null, 'spare brows from decomp-vopen p04 (optional; default expression uses brows)'],
    { defaultVisible: false, optional: true }),

  // --- rig2 head-turn keyform layers (16: 8 head layers x L/R, defaultVisible: false) ---
  ...turnKeyParts,
];

const EG = (owner, members, roi, method, desc, hidden, align, maxGenRatio, split, extra = {}) => ({
  owner, members, roi, method, desc, hidden, align, maxGenRatio, split,
  ccMin: extra.ccMin ?? null, review: extra.review ?? false, cut: extra.cut ?? null,
});

const extractGroups = {
  decomp_f1: EG('agy', ['background', 'wing_left', 'wing_right'], 'full', 'generate_hidden',
    'NB3 Layer Decomposition F1 (4 full-canvas 2496x1664 layers: background, left wing, right wing, character)',
    ['background behind wings/character', 'wing roots behind hair/shoulders'], 'identity', 1.0, 'layer_decomp'),
  decomp_f2: EG('agy', ['face_base', 'eyes', 'brows', 'mouth'], 'head', 'generate_hidden',
    'NB3 Layer Decomposition F2 on head ROI (2048x2048 -> 1100x1100 @ 700,0: background, face_base with neck, eyes, brows, mouth)',
    ['forehead and skull under hair', 'skin behind eyes/brows/mouth'], 'identity', 0.5, 'layer_decomp'),
  decomp_f3: EG('agy', ['hair_back', 'hair_side', 'bangs', 'hat'], 'head', 'generate_hidden',
    'NB3 Layer Decomposition F3 on head ROI (2048x2048 -> 1100x1100 @ 700,0: background, hair_back, hair_side, bangs, hat)',
    ['hair behind head', 'bangs crown under hat'], 'identity', 0.5, 'layer_decomp'),
  decomp_f6: EG('agy', ['torso', 'skirt', 'necktie'], 'torso', 'generate_hidden',
    'NB3 Layer Decomposition F6 on torso ROI (2048x2048 -> 1100x1100 @ 725,564: background, torso unit, skirt, necktie)',
    ['blouse/vest behind necktie', 'torso/legs behind skirt waistband'], 'identity', 0.35, 'layer_decomp'),
  decomp_vclosed: EG('agy', ['eyes_closed', 'brows_closed'], 'head', 'generate_variant',
    'NB3 Layer Decomposition on closed-eyes variant head ROI (layer_p03=eyes_closed, layer_p04=brows_closed)',
    [], 'identity', 1.0, 'layer_decomp', { review: true }),
  decomp_vhalf: EG('agy', ['eyes_half', 'brows_half'], 'head', 'generate_variant',
    'NB3 Layer Decomposition on half-eyes variant head ROI (layer_p03=eyes_half, layer_p04=brows_half)',
    [], 'identity', 1.0, 'layer_decomp', { review: true }),
  decomp_vopen: EG('agy', ['mouth_open', 'brows_open'], 'head', 'generate_variant',
    'NB3 Layer Decomposition on open-mouth variant head ROI (layer_p05=mouth_open, layer_p04=brows_open)',
    [], 'identity', 1.0, 'layer_decomp', { review: true }),
  decomp_vsmile: EG('muse', ['eyes_smile', 'brows_smile', 'mouth_smile'], 'head', 'generate_variant',
    'NB3 Layer Decomposition on smile variant head ROI (layer_p03=eyes_smile, layer_p04=brows_smile, layer_p05=mouth_smile)',
    [], 'identity', 1.0, 'layer_decomp', { review: true }),
  decomp_vworried: EG('muse', ['brows_worried'], 'head', 'generate_variant',
    'NB3 Layer Decomposition on worried-brow variant head ROI (layer_p04=brows_worried)',
    [], 'identity', 1.0, 'layer_decomp', { review: true }),
  decomp_vjito: EG('muse', ['eyes_jito'], 'head', 'generate_variant',
    'NB3 Layer Decomposition on jito-eye variant head ROI (layer_p03=eyes_jito)',
    [], 'identity', 1.0, 'layer_decomp', { review: true }),
  decomp_vmouth: EG('muse', ['mouth_flat', 'mouth_smirk', 'brows_angry'], 'head', 'generate_variant',
    'NB3 Layer Decomposition on two closed-mouth variants of the head ROI (flat: layer_p05=mouth_flat, layer_p04=brows_angry; smirk: layer_p05=mouth_smirk)',
    [], 'identity', 1.0, 'layer_decomp', { review: true }),
  decomp_vtear: EG('muse', ['eyes_teary'], 'head', 'generate_variant',
    'NB3 Layer Decomposition on teary-eye variant head ROI (layer_p03=eyes_teary)',
    [], 'identity', 1.0, 'layer_decomp', { review: true }),
  decomp_vsweat: EG('muse', ['sweat_big', 'sweat_small'], 'head', 'generate_variant',
    'NB3 Layer Decomposition on two sweat variants of the head ROI (sweat-big: layer_p06=sweat_big; sweat-small: layer_p06=sweat_small)',
    [], 'identity', 1.0, 'layer_decomp', { review: true }),
  decomp_turnL: EG('agy', ['face_base_tL', 'eyes_tL', 'brows_tL', 'mouth_tL', 'hair_back_tL', 'hair_side_tL', 'bangs_tL', 'hat_tL'], 'head', 'generate_variant',
    'NB3 Layer Decomposition on turned-left head ROI (decomp-turnL face_p02..p05, hair_p02..p04 + decomp-turnL-hatfix hair_p05)',
    [], 'identity', 1.0, 'layer_decomp', { review: true }),
  decomp_turnR: EG('agy', ['face_base_tR', 'eyes_tR', 'brows_tR', 'mouth_tR', 'hair_back_tR', 'hair_side_tR', 'bangs_tR', 'hat_tR'], 'head', 'generate_variant',
    'NB3 Layer Decomposition on turned-right head ROI (decomp-turnR face_p02..p05, hair_p02..p05)',
    [], 'identity', 1.0, 'layer_decomp', { review: true }),
};

const doc = {
  schemaVersion: 3,
  project: 'flandre',
  status: 'stage-2 normalized + rig2 head-turn keyforms (hat-on base)',
  canvas: {
    aspect: '4:3',
    recommended: [2496, 1872],
    max: [4096, 3072],
    source: 'source/base-1872.png',
    fallbackBackground: '#c9cad0',
    rois: {
      head: null, torso: null, face: null, eyes: null, brows: null, mouth: null, hat: null,
      ...rois,
    },
    genAspects: ['1:1', '2:3', '3:2', '3:4', '4:3', '9:16', '16:9'],
  },
  align: {
    ccMin: { ecc: 0.9, ecc_edge: 0.85, variant_anchor: 0.9, identity: 0.0 },
    maxScaleDeviation: 0.03,
    maxAttempts: 2,
  },
  conventions: {
    side: "image (L = viewer's left). Map tracking eyeLOpen/eyeROpen etc. to image sides in stage 6.",
    zStep: 10,
    fileName: 'parts/<id>.png (RGBA, 2496x1872: F1 canvas + 208 rows at the top)',
    rawFileName: 'parts/raw/decomp-*/{layer,face,hair}_p*.png',
    roiFormat: '[x, y, w, h] in canvas pixels (2496x1872)',
    marginPxBasis: '2496x1872',
  },
  anchors: {
    waist_center: 'center of the skirt waistband (body rotation pivot)',
    neck_base: 'base of the neck above the collar opening (head rotation pivot)',
    head_center: 'center of the face ellipse',
    eye_center_L: 'center of the image-left eye',
    eye_center_R: 'center of the image-right eye',
    mouth_center: 'center of the closed mouth line',
    hair_root_back: 'crown of the head where back hair originates',
    hair_root_side: 'upper root of the side hair locks',
    ponytail_root: 'attachment root of the viewer-right side ponytail at the red hair tie',
    bangs_root: 'hairline root of the bangs',
    hat_center: 'center of the mob cap brim',
    necktie_center: 'knot of the yellow necktie',
    skirt_waist: 'skirt waistband line center',
    wing_root_L: 'attachment point of the viewer-left crystal wing branch behind the shoulder',
    wing_root_R: 'attachment point of the viewer-right crystal wing branch behind the shoulder',
  },
  anchorPoints,
  // drawn jaw outline of face_base (canvas px, left to right): below it is neck, which stays with the torso
  ...(measure.jawLine ? { jawLine: measure.jawLine.map(down) } : {}),
  ...(turnKeyforms ? { turnKeyforms } : {}),
  extractGroups,
  parts,
};

writeFileSync(process.argv[2], JSON.stringify(doc, null, 2) + '\n');
