// Parameter table: SPEC §6 as code. Ids and ranges shared with mesh-avatar-studio v1 are kept
// identical so the ported tracking code can drive this runtime unchanged (docs/porting-plan.md).

export interface ParamDef {
  id: string;
  label: string;
  min: number;
  max: number;
  def: number;
  group: string;
}

const LR = ['L', 'R'] as const;

function segParams(id: string, label: string, count: number): ParamDef[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `${id}#${i + 1}`, label: `${label} #${i + 1}`, min: -1, max: 1, def: 0, group: '物理',
  }));
}

export const PARAMS: readonly ParamDef[] = [
  { id: 'angleX', label: '頭 左右', min: -30, max: 30, def: 0, group: '頭' },
  { id: 'angleY', label: '頭 上下', min: -30, max: 30, def: 0, group: '頭' },
  { id: 'angleZ', label: '頭 傾き', min: -30, max: 30, def: 0, group: '頭' },
  { id: 'bodyAngleX', label: '体 左右', min: -10, max: 10, def: 0, group: '体' },
  { id: 'bodyAngleY', label: '体 前後', min: -10, max: 10, def: 0, group: '体' },
  { id: 'bodyAngleZ', label: '体 傾き', min: -10, max: 10, def: 0, group: '体' },
  { id: 'bodyY', label: '体 上下', min: -120, max: 120, def: 0, group: '体' },
  { id: 'breath', label: '呼吸', min: 0, max: 1, def: 0, group: '体' },
  { id: 'weightShift', label: '重心', min: -1, max: 1, def: 0, group: '体' },
  // The half-lidded eye of the base drawing is eyeOpen = 1 (SPEC v0.6); 1.25 = wide.
  { id: 'eyeLOpen', label: '左目 開き', min: 0, max: 1.25, def: 1, group: '目' },
  { id: 'eyeROpen', label: '右目 開き', min: 0, max: 1.25, def: 1, group: '目' },
  { id: 'eyeSmile', label: '笑い目', min: 0, max: 1, def: 0, group: '目' },
  { id: 'eyeLSmile', label: '左 笑い目', min: 0, max: 1, def: 0, group: '目' },
  { id: 'eyeRSmile', label: '右 笑い目', min: 0, max: 1, def: 0, group: '目' },
  { id: 'gazeX', label: '視線 左右', min: -1, max: 1, def: 0, group: '目' },
  { id: 'gazeY', label: '視線 上下', min: -1, max: 1, def: 0, group: '目' },
  { id: 'browY', label: '眉 上下', min: -1, max: 1, def: 0, group: '眉' },
  { id: 'browAngle', label: '眉 角度', min: -1, max: 1, def: 0, group: '眉' },
  { id: 'browLY', label: '左眉 上下', min: -1, max: 1, def: 0, group: '眉' },
  { id: 'browRY', label: '右眉 上下', min: -1, max: 1, def: 0, group: '眉' },
  { id: 'browForm', label: '眉 怒り↔困り', min: -1, max: 1, def: 0, group: '眉' },
  { id: 'mouthOpen', label: '口 開き', min: 0, max: 1, def: 0, group: '口' },
  { id: 'mouthForm', label: '口 形', min: -1, max: 1, def: 0, group: '口' },
  { id: 'mouthWide', label: '口 すぼめ↔横', min: -1, max: 1, def: 0, group: '口' },
  { id: 'mouthRound', label: '口 丸み', min: 0, max: 1, def: 0, group: '口' },
  { id: 'blush', label: '頬', min: 0, max: 1, def: 0, group: '口' },
  ...LR.flatMap(s => [
    { id: `armSwing${s}`, label: `腕 振り ${s}`, min: -1, max: 1, def: 0, group: '腕' },
    { id: `elbowBend${s}`, label: `肘 ${s}`, min: 0, max: 1, def: 0, group: '腕' },
    { id: `armLift${s}`, label: `腕 上げ ${s}`, min: 0, max: 1, def: 0, group: '腕' },
    { id: `handPose${s}`, label: `手の形 ${s}`, min: 0, max: 3, def: 0, group: '腕' },
  ]),
  { id: 'hairFront', label: '前髪', min: -1, max: 1, def: 0, group: '物理' },
  { id: 'hairSideL', label: '横髪 L', min: -1, max: 1, def: 0, group: '物理' },
  { id: 'hairSideR', label: '横髪 R', min: -1, max: 1, def: 0, group: '物理' },
  { id: 'hairBack', label: '後ろ髪', min: -1, max: 1, def: 0, group: '物理' },
  { id: 'skirtSway', label: 'スカート', min: -1, max: 1, def: 0, group: '物理' },
  { id: 'apronSway', label: 'エプロン', min: -1, max: 1, def: 0, group: '物理' },
  { id: 'bowSway', label: 'リボン', min: -1, max: 1, def: 0, group: '物理' },
  { id: 'chest', label: '胸 揺れ', min: -1, max: 1, def: 0, group: '物理' },
  { id: 'hatSway', label: '帽子', min: -1, max: 1, def: 0, group: '物理' },
  { id: 'peachSway', label: '桃', min: -1, max: 1, def: 0, group: '物理' },
  // flandre (swap models): crystal wings and the mob cap get their own physics chains
  { id: 'wingL', label: '翼 L', min: -1, max: 1, def: 0, group: '物理' },
  { id: 'wingR', label: '翼 R', min: -1, max: 1, def: 0, group: '物理' },
  ...segParams('wingL', '翼 L', 2),
  ...segParams('wingR', '翼 R', 2),
  ...segParams('hatSway', '帽子', 1),
  ...segParams('hairFront', '前髪', 2),
  ...segParams('hairSideL', '横髪 L', 4),
  ...segParams('hairSideR', '横髪 R', 4),
  ...segParams('hairBack', '後ろ髪', 5),
  ...segParams('skirtSway', 'スカート', 3),
  ...segParams('apronSway', 'エプロン', 2),
  ...segParams('bowSway', 'リボン', 2),
  ...segParams('chest', '胸 揺れ', 1),
  ...['smug', 'pout', 'shy', 'surprise', 'sad'].map(e => (
    { id: `exp:${e}`, label: e, min: 0, max: 1, def: 0, group: '表情' })),
  // flandre: image swaps (brows_worried, eyes_jito)
  { id: 'exp:worried', label: 'ハの字眉', min: 0, max: 1, def: 0, group: '表情' },
  { id: 'exp:jito', label: 'ジト目', min: 0, max: 1, def: 0, group: '表情' },
  // trio (12/23)
  { id: 'exp:angry', label: '怒り眉', min: 0, max: 1, def: 0, group: '表情' },
  { id: 'exp:flat', label: 'への字口', min: 0, max: 1, def: 0, group: '表情' },
  { id: 'exp:smirk', label: 'ニヤリ（八重歯）', min: 0, max: 1, def: 0, group: '表情' },
  { id: 'exp:void', label: '虚無目（瞳の光を消す）', min: 0, max: 1, def: 0, group: '表情' },
  { id: 'exp:gloom', label: '顔の影', min: 0, max: 1, def: 0, group: '表情' },
  // tear-sweat (12/23)
  { id: 'exp:teary', label: '涙目', min: 0, max: 1, def: 0, group: '表情' },
  { id: 'sweatBig', label: '汗・大', min: 0, max: 1, def: 0, group: 'エフェクト' },
  { id: 'sweatSmall', label: '汗・小', min: 0, max: 1, def: 0, group: 'エフェクト' },
  { id: 'voice', label: '声の強さ', min: 0, max: 1, def: 0, group: 'エフェクト' },
  { id: 'wingGlow', label: '翼の光', min: 0, max: 2, def: 1, group: 'エフェクト' },
  // flutter (12/23): both wings up (+) / down (−), on top of breath and physics; nothing else listens to it
  { id: 'wingFlap', label: '翼 ぱたぱた', min: -1, max: 1, def: 0, group: 'エフェクト' },
  { id: 'eyeShine', label: '瞳の光 揺れ', min: -1, max: 1, def: 0, group: '物理' },
  ...segParams('eyeShine', '瞳の光 揺れ', 1),
];

export const PARAM_BY_ID: ReadonlyMap<string, ParamDef> = new Map(PARAMS.map(p => [p.id, p]));

export type Params = Record<string, number>;

export function defaultParams(): Params {
  return Object.fromEntries(PARAMS.map(p => [p.id, p.def]));
}

export function clampParam(id: string, v: number): number {
  const d = PARAM_BY_ID.get(id);
  return d ? Math.min(d.max, Math.max(d.min, v)) : v;
}
