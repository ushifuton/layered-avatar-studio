// Stage-5 preview: renders the layered model with the auto rig, idle motion, pointer follow &
// preset motions (E5), mesh wireframe overlay & parts layer inspector (E6), and sliders for every
// parameter. Comparison overlays (base.png / difference) check the layer reconstruction.
import { useEffect, useMemo, useRef, useState } from 'react';
import { buildAutoRig, DEFAULT_AUTORIG, mergeAutoRigOptions } from '../engine/autorig';
import { RigEvaluator } from '../engine/deform';
import { loadModel, type LoadedModel, type RigSource } from '../engine/load';
import {
  ALL_MOTIONS, EXPRESSIONS, IDLE_MOTIONS, MOTIONS, MotionDriver, softLimit, softLimitInput, type MotionToggles,
} from '../engine/motion';
import { LipTrack, parseVowelTimeline, type VowelTimeline } from '../engine/lipsync';
import { parseCues } from '../engine/talk';
import { PARAMS, defaultParams, type Params } from '../engine/params';
import { TENSHI_CHAINS, type PhysicsSettings } from '../engine/physics';
import { LayeredRenderer } from '../engine/renderer';
import { createPortableRig, parseRig, serializeRig, summarizeRig } from '../engine/rig-io';
import type { AutoRigOptions, LayeredRig } from '../engine/rig-types';
import { TalkClient, type TalkState } from '../live/talk-client';
import { deletePicture, storePicture, storedPictures } from './bg-store';
import { clearMeshOverlay, deformerChainOf, drawMeshOverlay } from './mesh-overlay';

type Compare = 'none' | 'base' | 'diff';
type Bg = 'gray' | 'checker' | 'none' | 'green';
interface View { cx: number; cy: number; s: number } // s = canvas px per CSS px

const BG: Record<Bg, [number, number, number, number] | null> = {
  gray: [0x2b / 255, 0x2d / 255, 0x33 / 255, 1],
  checker: null, // transparent, the page shows a checkerboard behind it
  none: null,    // transparent down to the page itself (OBS browser source, window capture with alpha)
  green: [0, 177 / 255, 64 / 255, 1],
};

/** Choices of the background row. 'art' = the painted background part of the model (flandre), shown over the gray. */
type BgChoice = Bg | 'art';
const BG_LABELS: [BgChoice, string, string][] = [
  ['art', '背景の絵', 'モデルに入っている背景の絵を表示する（従来の表示）'],
  ['checker', '透過（市松）', '背景を抜いて、透明な所を市松模様で見せる'],
  ['none', '透過（下地なし）', '背景を抜いて、下地も描かない。OBS のブラウザソースではこの表示がそのまま透ける'],
  ['gray', 'グレー', '背景を抜いて、グレーを敷く'],
  ['green', 'グリーン', '背景を抜いて、グリーンバックを敷く'],
];
const isBgChoice = (v: unknown): v is BgChoice => BG_LABELS.some(([k]) => k === v);
/** How an imported background picture fits the stage: CSS object-fit, always centred. */
type BgFit = 'cover' | 'contain' | 'none';
const BG_FITS: [BgFit, string, string][] = [
  ['cover', '画面いっぱい', 'はみ出す分を切り取って、画面いっぱいに敷く'],
  ['contain', '全体表示', '切り取らずに、画像の全体を収める。余白が出ることがある'],
  ['none', '原寸', '拡大も縮小もせず、中央に置く。大きい画像ははみ出す分が切れる'],
];
/** `id`: its number in the browser's store; a preset has none, nor a picture that could not be stored. */
type BgImage = { url: string; name: string; id?: number };
/** Background pictures that come with the app (public/backgrounds/), for every model. */
const BG_PRESETS: BgImage[] = [
  { url: '/backgrounds/flandre-room.jpg', name: 'フランの部屋' },
];
/** The picture shown last, for every model: a preset by its address, an imported one by its number, and how it fits. */
const BG_SHOWN = 'las.bgImage';
function lastBgImage(): { key: string | number; fit: BgFit } | null {
  if (isBgChoice(new URLSearchParams(location.search).get('bg'))) return null; // the address wins, as for the other backgrounds
  try {
    const s = JSON.parse(localStorage.getItem(BG_SHOWN) ?? 'null') as { key: string | number; fit: BgFit } | null;
    return s && BG_FITS.some(([k]) => k === s.fit) ? s : null;
  } catch { return null; }
}
/** ?bg=none|checker|gray|green|art wins over the choice remembered for this model. */
function initialBg(model: string): BgChoice | null {
  const url = new URLSearchParams(location.search).get('bg');
  if (isBgChoice(url)) return url;
  try { const s = localStorage.getItem(`las.bg.${model}`); return isBgChoice(s) ? s : null; } catch { return null; }
}
/** ?ui=0: the figure alone, no panel (for OBS). */
const SHOW_UI = new URLSearchParams(location.search).get('ui') !== '0';
/** Speech inbox: ?talk=0 = off (captures); ?sound=0 = never the voice, ?sound=1 = always audible, else the server picks one page. */
const TALK = new URLSearchParams(location.search).get('talk') !== '0';
const TALK_SOUND = ({ '0': 'mute', '1': 'force' } as const)[new URLSearchParams(location.search).get('sound') ?? ''] ?? 'auto';
const MAX_EXPORT = 4096; // px, longer side of an exported image

const TOGGLE_LABELS: [keyof MotionToggles, string][] = [
  ['breath', '呼吸・体のゆれ'],
  ['head', '頭の動き'],
  ['blink', 'まばたき'],
  ['gaze', '視線'],
  ['physics', '揺れもの'],
  ['pointer', 'ポインター追従'],
  ['autoIdle', 'アイドル変化'],
];

/** Models that never hop here, neither by button nor by click: flandre's drawing ends at the thighs, a hop shows the cut (owner, 12/24). The clip itself stays. */
const NO_HOP: readonly string[] = ['flandre'];

const GROUPS = [...new Set(PARAMS.map(p => p.group))];

const RIG_SOURCE_LABEL: Record<RigSource, string> = {
  file: 'rig.layered.json',
  'stale-fallback': '自動リグ（rig.layered.json は古い）',
  auto: '自動リグ',
  imported: 'インポート済み',
  tuned: '手直し中',
};

type NumericAutoRigKey =
  | 'turnYaw' | 'turnPitch' | 'bodyTurnYaw' | 'bodyTurnPitch'
  | 'featureDepth' | 'bangsDepth' | 'sideDepth' | 'backDepth' | 'neckDepth' | 'bodyBackDepth'
  | 'hairBackSwayPx' | 'hairSideSwayPx' | 'bangsSwayPx' | 'skirtSwayPx' | 'apronSwayPx' | 'chestBouncePx'
  | 'eyeSmileShut';

const TUNING_SLIDERS: { key: NumericAutoRigKey; label: string; min: number; max: number; step: number }[] = [
  { key: 'turnYaw', label: '頭 回転 X°', min: 4, max: 28, step: 0.5 },
  { key: 'turnPitch', label: '頭 回転 Y°', min: 2, max: 18, step: 0.5 },
  { key: 'bodyTurnYaw', label: '体 ひねり X°', min: 0, max: 16, step: 0.5 },
  { key: 'bodyTurnPitch', label: '体 前後 Y°', min: 0, max: 12, step: 0.5 },
  { key: 'featureDepth', label: '顔パーツ奥行き', min: -0.2, max: 0.4, step: 0.01 },
  { key: 'bangsDepth', label: '前髪 奥行き', min: -0.2, max: 0.5, step: 0.01 },
  { key: 'sideDepth', label: '横髪 奥行き', min: -0.2, max: 0.8, step: 0.01 },
  { key: 'backDepth', label: '後ろ髪 奥行き', min: -0.5, max: 0.2, step: 0.01 },
  { key: 'neckDepth', label: '首 奥行き', min: 0, max: 0.8, step: 0.01 },
  { key: 'bodyBackDepth', label: '後ろ髪 体奥行き', min: -0.6, max: 0.2, step: 0.01 },
  { key: 'hairBackSwayPx', label: '後ろ髪 揺れpx', min: 0, max: 80, step: 1 },
  { key: 'hairSideSwayPx', label: '横髪 揺れpx', min: 0, max: 60, step: 1 },
  { key: 'bangsSwayPx', label: '前髪 揺れpx', min: 0, max: 24, step: 0.5 },
  { key: 'skirtSwayPx', label: 'スカート px (≤10)', min: 0, max: 10, step: 0.5 },
  { key: 'apronSwayPx', label: 'エプロン px (≤8)', min: 0, max: 8, step: 0.5 },
  { key: 'chestBouncePx', label: '胸 揺れpx', min: 0, max: 14, step: 0.5 },
  { key: 'eyeSmileShut', label: '笑い目 閉じ位置', min: 0.3, max: 0.8, step: 0.02 },
];

export function PreviewApp({ model }: { model: string }) {
  const canHop = !NO_HOP.includes(model);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const meshCanvasRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [loaded, setLoaded] = useState<LoadedModel | null>(null);
  const [progress, setProgress] = useState('読み込み中…');
  const [error, setError] = useState<string | null>(null);
  const [rigStatus, setRigStatus] = useState<string | null>(null);
  const [autoRigOpt, setAutoRigOpt] = useState<AutoRigOptions>(() => mergeAutoRigOptions(DEFAULT_AUTORIG));
  const driver = useMemo(() => new MotionDriver(), []);
  const [toggles, setToggles] = useState<MotionToggles>({ ...driver.toggles });
  const [compare, setCompare] = useState<Compare>('none');
  const [bg, setBg] = useState<Bg>('gray');
  const [browGhost, setBrowGhost] = useState(0);
  const [physIntensity, setPhysIntensity] = useState(1);
  const [physWind, setPhysWind] = useState(0);
  const [paused, setPaused] = useState(false);
  const [expr, setExpr] = useState<string | null>(null);
  const [wet, setWet] = useState({ big: false, small: false });
  const [activeMotion, setActiveMotion] = useState<string | null>(null);
  const [overrides, setOverrides] = useState<Params>({});
  const [live, setLive] = useState<Params>(defaultParams());
  const [view, setView] = useState<View>({ cx: 1105, cy: 1660, s: 3.6 });
  const [stageSize, setStageSize] = useState({ w: 800, h: 900 });
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [showMesh, setShowMesh] = useState(false);
  const [selectedPart, setSelectedPart] = useState<string | null>(null);
  const [panning, setPanning] = useState(false);
  const [menuOpen, setMenuOpen] = useState(true);
  const [voice, setVoice] = useState<{ name: string; timeline: VowelTimeline | null; url: string | null }>({ name: '', timeline: null, url: null });
  const [voiceVowels, setVoiceVowels] = useState(true);
  const [voiceStatus, setVoiceStatus] = useState('');
  const voiceAudio = useRef<HTMLAudioElement>(null);
  const voiceInput = useRef<HTMLInputElement>(null);
  const [talk, setTalk] = useState<TalkState | null>(null);
  /** The mouth has the vowel shapes (flandre); the others have no lip sync, so no speech inbox either. */
  const canTalk = useMemo(() => Boolean(loaded?.rig.parts.some(p => p.keyforms.some(b => b.axes.some(a => a.param === 'mouthWide')))), [loaded]);
  useEffect(() => {
    if (!canTalk || !TALK) return;
    const c = new TalkClient(model, driver, { sound: TALK_SOUND, obs: !SHOW_UI, onState: setTalk, onBegin: () => voiceAudio.current?.pause() });
    return () => { c.stop(); setTalk(null); };
  }, [canTalk, model, driver]);

  const viewRef = useRef(view); viewRef.current = view;
  const loadedRef = useRef(loaded); loadedRef.current = loaded;
  const stageSizeRef = useRef(stageSize); stageSizeRef.current = stageSize;
  const autoRigOptRef = useRef(autoRigOpt); autoRigOptRef.current = autoRigOpt;
  /** Painted background parts of the model: opaque over the whole canvas, so nothing is transparent while they are drawn. */
  const artIds = useMemo(() => (loaded ? loaded.spec.parts.filter(p => p.role === 'background' && loaded.images.has(p.id)).map(p => p.id) : []), [loaded]);
  /** Models of the server for the select, each one a folder under models/; the one shown is always among them. */
  const [models, setModels] = useState<string[]>([model]);
  useEffect(() => {
    if (!SHOW_UI) return;
    fetch('/models/index.json').then(r => r.json()).then((names: string[]) => setModels([...new Set([...names, model])].sort())).catch(() => { /* no list: only the one shown */ });
  }, [model]);
  const openModel = (name: string) => {
    const url = new URL(location.href);
    url.searchParams.set('model', name);
    location.assign(url);
  };

  /**
   * Background picture, a preset or an imported one: a plain <img> behind the canvas (no part of the model, not in the PNG export).
   * Imported ones are kept in the browser (bg-store.ts) and come back with the next page, as does the one shown. While it is on, the page draws the figure alone; `bg` and `hidden` stay as chosen, so off = as before.
   */
  const [bgImage, setBgImage] = useState<BgImage | null>(null);
  const [imported, setImported] = useState<BgImage[]>([]); // listed until they are deleted
  const [bgImageOn, setBgImageOn] = useState(false);
  const [bgFit, setBgFit] = useState<BgFit>('cover');
  const [bgStatus, setBgStatus] = useState('');
  const bgInput = useRef<HTMLInputElement>(null);
  const imageShown = bgImageOn && bgImage !== null;
  const bgPick = useRef(0); // the last background picked wins over a picture still loading
  /** Shows the picture once it is decoded; if it cannot be, the background stays as it is. True = it is a picture. */
  const showBgImage = async (image: BgImage): Promise<boolean> => {
    const pick = ++bgPick.current, probe = new Image();
    probe.src = image.url;
    const ok = await probe.decode().then(() => true, () => false);
    if (pick === bgPick.current) {
      if (ok) { setBgImage(image); setBgImageOn(true); }
      setBgStatus(ok ? '' : `「${image.name}」は画像として読み込めませんでした`);
    }
    return ok;
  };
  const loadBgImage = async (file: File | undefined) => {
    if (!file) return;
    const image: BgImage = { url: URL.createObjectURL(file), name: file.name };
    if (!await showBgImage(image)) { URL.revokeObjectURL(image.url); return; }
    const id = await storePicture(file.name, file).catch(() => undefined);
    const kept = { ...image, id };
    setImported(all => [...all.filter(i => id === undefined || i.id !== id), kept]); // the list may have been read from the store meanwhile
    setBgImage(shown => (shown === image ? kept : shown));
    if (id === undefined) setBgStatus(`「${file.name}」はブラウザに保存できなかったため、このページを閉じるまでの表示になります`);
  };
  /** Takes an imported picture off the list; if it is the one shown, the background chosen before comes back. */
  const deleteBgImage = (image: BgImage) => {
    bgPick.current++;
    setImported(all => all.filter(i => i !== image));
    if (bgImage === image) { setBgImage(null); setBgImageOn(false); }
    setBgStatus('');
    URL.revokeObjectURL(image.url);
    if (image.id !== undefined) deletePicture(image.id).catch(() => setBgStatus(`「${image.name}」をブラウザの保存から消せませんでした。再読み込みすると一覧に戻ります`));
  };
  const dropBgImage = SHOW_UI ? {
    onDragOver: (e: React.DragEvent) => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); },
    onDrop: (e: React.DragEvent) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); void loadBgImage(e.dataTransfer.files[0]); } },
  } : {};

  /** Brightness of the figure alone, to match it to a background; for this page only, 1 = as drawn. */
  const [brightness, setBrightness] = useState(1);
  const unlit = useMemo(() => new Set(artIds), [artIds]);

  const drawnBg: Bg = imageShown ? 'none' : bg;
  const drawnHidden = useMemo(() => (imageShown ? new Set([...hidden, ...artIds]) : hidden), [imageShown, hidden, artIds]);
  const opts = { bg: drawnBg, browGhost, paused, hidden: drawnHidden, showMesh, selectedPart, physIntensity, physWind, brightness, unlit };
  const optsRef = useRef(opts);
  optsRef.current = opts;

  const artShown = artIds.some(id => !hidden.has(id));
  const bgChoice: BgChoice | 'image' = imageShown ? 'image' : artShown ? 'art' : bg;
  const chooseBg = (c: BgChoice, ids = artIds) => {
    bgPick.current++;
    setBgImageOn(false);
    setBg(c === 'art' ? 'gray' : c);
    setHidden(h => { const n = new Set(h); for (const id of ids) if (c === 'art') n.delete(id); else n.add(id); return n; });
  };
  const pickBg = (c: BgChoice) => {
    chooseBg(c);
    try { localStorage.setItem(`las.bg.${model}`, c); } catch { /* private window: just not remembered */ }
  };
  useEffect(() => {
    const c = loaded && initialBg(model);
    if (c) chooseBg(c === 'art' && artIds.length === 0 ? 'gray' : c);
  }, [loaded !== null, model]); // eslint-disable-line react-hooks/exhaustive-deps
  // the stored pictures, then the one shown last; after the effect above, which picks the background without a picture
  const [stored, setStored] = useState(false);
  useEffect(() => {
    if (!SHOW_UI) return;
    storedPictures().then(all => setImported(now => {
      const old = all.filter(p => !now.some(i => i.id === p.id)).map(p => ({ id: p.id, name: p.name, url: URL.createObjectURL(p.blob) }));
      return [...old, ...now];
    })).catch(() => { /* no store (private window): the pictures last as long as the page */ }).finally(() => setStored(true));
  }, []);
  useEffect(() => {
    const last = stored && loaded ? lastBgImage() : null;
    const image = last && [...BG_PRESETS, ...imported].find(i => (i.id ?? i.url) === last.key);
    if (image) { setBgFit(last.fit); void showBgImage(image); }
  }, [stored, loaded !== null]); // eslint-disable-line react-hooks/exhaustive-deps
  const wasShown = useRef(false); // only a picture taken away here is forgotten, not one that never came up (?bg=)
  useEffect(() => {
    if (!imageShown && !wasShown.current) return;
    wasShown.current = imageShown;
    const key = bgImage && (bgImage.id ?? (BG_PRESETS.includes(bgImage) ? bgImage.url : null));
    try {
      if (imageShown && key !== null) localStorage.setItem(BG_SHOWN, JSON.stringify({ key, fit: bgFit }));
      else localStorage.removeItem(BG_SHOWN);
    } catch { /* private window: just not remembered */ }
  }, [imageShown, bgImage, bgFit]);
  useEffect(() => { document.documentElement.classList.toggle('bg-none', bgChoice === 'none'); }, [bgChoice]);
  const pngRef = useRef<((area: 'canvas' | 'view') => Promise<{ blob: Blob; width: number; height: number }>) | null>(null);
  const [pngStatus, setPngStatus] = useState('');
  const savePng = async (area: 'canvas' | 'view') => {
    try {
      const r = await pngRef.current!(area), url = URL.createObjectURL(r.blob), a = document.createElement('a');
      a.href = url; a.download = `${model}-${area === 'canvas' ? 'full' : 'view'}-${new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-')}.png`;
      document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
      setPngStatus(`書き出し完了: ${a.download}（${r.width}×${r.height}、背景は透明）`);
    } catch (e) { setPngStatus(`書き出しエラー: ${(e as Error).message}`); }
  };

  const syncDriverFromRig = (rig: LayeredRig) => {
    driver.applyRigConfig(rig);
    const ps = rig.physics?.settings;
    const nextIntensity = ps ? ps.intensity : 1;
    const nextWind = ps ? ps.wind : 0;
    const nextGhost = rig.ghosts?.[0]?.opacity ?? 0;
    const nextOpt = mergeAutoRigOptions(rig.autoRigOptions);
    autoRigOptRef.current = nextOpt;
    optsRef.current = {
      ...optsRef.current,
      browGhost: nextGhost,
      physIntensity: nextIntensity,
      physWind: nextWind,
    };
    setPhysIntensity(nextIntensity);
    setPhysWind(nextWind);
    setBrowGhost(nextGhost);
    setAutoRigOpt(nextOpt);
  };

  useEffect(() => {
    const forceAuto = new URLSearchParams(location.search).get('rig') === 'auto';
    loadModel(model, undefined, (d, t) => setProgress(`パーツ読み込み ${d}/${t}`), { forceAuto })
      .then(m => {
        syncDriverFromRig(m.rig);
        setLoaded(m);
        setProgress('');
        setRigStatus(null);
      })
      .catch(e => setError(String(e)));
  }, [model]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setStageSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    driver.onMotionChange = id => setActiveMotion(id);
    return () => { driver.onMotionChange = null; };
  }, [driver]);

  // fit bust-up once the stage size is known
  const fitted = useRef(false);
  useEffect(() => {
    if (!loaded || fitted.current || stageSize.h < 50) return;
    fitted.current = true;
    preset('upper'); // bust-up by default, like the reference viewer
  }); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { driver.toggles = { ...toggles }; }, [toggles, driver]);
  useEffect(() => { driver.overrides = { ...overrides }; }, [overrides, driver]);
  useEffect(() => { driver.expression = expr; }, [expr, driver]);
  useEffect(() => { driver.sweat = wet.big ? (wet.small ? 'both' : 'big') : wet.small ? 'small' : null; }, [wet, driver]);
  useEffect(() => { driver.physics.settings.intensity = physIntensity; }, [physIntensity, driver]);
  useEffect(() => { driver.physics.settings.wind = physWind; }, [physWind, driver]);
  useEffect(() => {
    if (!showMesh && meshCanvasRef.current) clearMeshOverlay(meshCanvasRef.current);
  }, [showMesh]);

  const sortedParts = useMemo(
    () => (loaded ? [...loaded.rig.parts].sort((a, b) => b.zIndex - a.zIndex) : []),
    [loaded],
  );
  const deformerChains = useMemo(() => {
    if (!loaded) return new Map<string, string[]>();
    const map = new Map<string, string[]>();
    for (const p of loaded.rig.parts) {
      map.set(p.id, deformerChainOf(loaded.rig, p.deformer));
    }
    return map;
  }, [loaded]);
  const selectedPartObj = useMemo(
    () => (loaded && selectedPart ? loaded.rig.parts.find(p => p.id === selectedPart) ?? null : null),
    [loaded, selectedPart],
  );
  const rigExpressions = useMemo(
    () => loaded?.rig.expressions ?? EXPRESSIONS,
    [loaded],
  );
  const rigMotions = useMemo(
    () => loaded?.rig.motions ?? ALL_MOTIONS,
    [loaded],
  );
  const primaryMotions = useMemo(
    () => Object.values(rigMotions).filter(m => !m.idle && (canHop || m.id !== 'hop')),
    [rigMotions, canHop],
  );
  const idleMotions = useMemo(
    () => Object.values(rigMotions).filter(m => Boolean(m.idle)),
    [rigMotions],
  );

  const buildCurrentPortableRig = (): LayeredRig => {
    const cur = loadedRef.current;
    if (!cur) throw new Error('モデル読み込み前です');
    const o = optsRef.current;
    const bangZ = Math.max(...cur.rig.parts.filter(p => p.id.startsWith('bangs_')).map(p => p.zIndex), 154);
    const ghosts = o.browGhost > 0
      ? (cur.rig.ghosts?.length
        ? cur.rig.ghosts.map(g => ({ ...g, opacity: o.browGhost }))
        : ['brow_L', 'brow_R'].filter(id => cur.images.has(id)).map(id => ({ id, zIndex: bangZ + 1, opacity: o.browGhost })))
      : [];
    const nextAutoOpt = mergeAutoRigOptions({ ...autoRigOptRef.current, browGhost: o.browGhost });
    return createPortableRig(cur.rig, {
      ghosts,
      autoRigOptions: nextAutoOpt,
      parameters: cur.rig.parameters ?? PARAMS,
      physics: {
        chains: driver.chains,
        settings: { intensity: driver.physics.settings.intensity, wind: driver.physics.settings.wind },
      },
      expressions: driver.expressions,
      motions: driver.motions,
    });
  };

  const handleExportRigDownload = () => {
    try {
      const portable = buildCurrentPortableRig();
      const json = serializeRig(portable);
      const sum = summarizeRig(portable);
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'rig.layered.json';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setRigStatus(`書き出し完了: ${(blob.size / 1024).toFixed(1)} KB (${sum.parts}パーツ / ${sum.deformers}デフォーマ)`);
    } catch (e) {
      setRigStatus(`書き出しエラー: ${(e as Error).message}`);
    }
  };

  const applyImportedRig = (input: string | LayeredRig, label = 'rig.layered.json') => {
    const cur = loadedRef.current;
    if (!cur) throw new Error('モデル読み込み前です');
    const parsed = parseRig(input);
    const missing = parsed.parts.filter(p => !cur.images.has(p.id)).map(p => p.id);
    if (missing.length > 0) {
      throw new Error(`未読み込みパーツがあります: ${missing.slice(0, 5).join(', ')}`);
    }
    syncDriverFromRig(parsed);
    const nextLoaded: LoadedModel = { ...cur, rig: parsed, rigSource: 'imported', staleReport: undefined };
    loadedRef.current = nextLoaded;
    setLoaded(nextLoaded);
    const sum = summarizeRig(parsed);
    setRigStatus(`読み込み完了: ${label} (${sum.parts}パーツ / ${sum.deformers}デフォーマ / 物理${sum.physicsChains})`);
    return sum;
  };

  const applyAutoRigPatch = (patch: Partial<AutoRigOptions>) => {
    const cur = loadedRef.current;
    if (!cur) return;
    const nextOpt = mergeAutoRigOptions({ ...autoRigOptRef.current, ...patch });
    autoRigOptRef.current = nextOpt;
    setAutoRigOpt(nextOpt);
    if (patch.browGhost !== undefined) {
      optsRef.current = { ...optsRef.current, browGhost: patch.browGhost };
      setBrowGhost(patch.browGhost);
    }
    const rebuilt = createPortableRig(buildAutoRig(cur.spec, cur.manifest, nextOpt), {
      parameters: cur.rig.parameters ?? PARAMS,
      physics: {
        chains: driver.chains,
        settings: { intensity: driver.physics.settings.intensity, wind: driver.physics.settings.wind },
      },
      expressions: driver.expressions,
      motions: driver.motions,
    });
    const nextLoaded: LoadedModel = { ...cur, rig: rebuilt, rigSource: 'tuned', staleReport: undefined };
    loadedRef.current = nextLoaded;
    setLoaded(nextLoaded);
    setRigStatus('AutoRigOptions を反映しました（未保存）');
  };

  const handleResetToAutoRig = () => {
    const cur = loadedRef.current;
    if (!cur) return;
    const auto = buildAutoRig(cur.spec, cur.manifest, DEFAULT_AUTORIG);
    const fresh = createPortableRig(auto, {
      // swap models (flandre) bring their own chains, expressions and motions; tenshi keeps the shared ones
      physics: auto.physics ?? { chains: TENSHI_CHAINS, settings: { intensity: 1, wind: 0 } },
      expressions: auto.expressions ?? EXPRESSIONS,
      motions: auto.motions ?? ALL_MOTIONS,
      parameters: PARAMS,
    });
    syncDriverFromRig(fresh);
    const nextLoaded: LoadedModel = { ...cur, rig: fresh, rigSource: 'auto', staleReport: undefined };
    loadedRef.current = nextLoaded;
    setLoaded(nextLoaded);
    setRigStatus('自動リグの既定値に戻しました');
  };

  /** Picks a WAV and / or its .vowels.json; both can be chosen at once. */
  const handleVoiceFiles = async (files: File[]) => {
    try {
      let next = voice;
      for (const f of files) {
        if (/\.json$/i.test(f.name)) next = { ...next, timeline: parseVowelTimeline(await f.text()), name: f.name };
        else {
          if (next.url) URL.revokeObjectURL(next.url);
          next = { ...next, url: URL.createObjectURL(f), name: next.name || f.name };
        }
      }
      driver.stopSpeaking();
      setVoice(next);
      setVoiceStatus(next.timeline && next.url ? `準備完了: ${next.name}` : next.timeline ? '音声ファイルも選んでください' : '.vowels.json も選んでください');
    } catch (e) { setVoiceStatus(`読み込みエラー: ${(e as Error).message}`); }
  };
  const startVoice = () => {
    const a = voiceAudio.current;
    if (!a || !voice.timeline) return;
    driver.speak(new LipTrack(voice.timeline, { vowels: voiceVowels }), { clock: () => a.currentTime });
  };

  const handleImportFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    file.text()
      .then(text => applyImportedRig(text, file.name))
      .catch(err => setRigStatus(`読み込みエラー: ${(err as Error).message}`));
  };

  function preset(kind: 'full' | 'upper' | 'face') {
    const m = loadedRef.current;
    if (!m) return;
    const H = m.manifest.canvas.height, W = m.manifest.canvas.width;
    const head = m.spec.anchorPoints.head_center ?? [W / 2, H * 0.15];
    const sh = stageSizeRef.current.h || 900, sw = stageSizeRef.current.w || 800;
    // Framing scales with the head size (head centre → neck base), so models drawn at other scales
    // (flandre: 3:2 bust-up canvas) frame like tenshi. tenshi: u = 190 → 1200 / 480 px windows.
    const neckA = m.spec.anchorPoints.neck_base ?? [head[0], head[1] + 190];
    const u = Math.max(60, neckA[1] - head[1]);
    const fitAll = Math.max((H * 1.02) / sh, (W * 1.02) / sw);
    if (kind === 'full') setView({ cx: W / 2, cy: H / 2, s: fitAll });
    if (kind === 'upper') {
      const win = 6.3 * u;
      // a canvas that is already a bust-up (window ≥ 85 % of its height) is shown whole
      if (win >= H * 0.85) setView({ cx: W / 2, cy: H / 2, s: Math.min(fitAll, (H * 1.02) / sh) });
      else setView({ cx: head[0], cy: head[1] + 2 * u, s: win / sh });
    }
    if (kind === 'face') setView({ cx: head[0], cy: head[1] + 0.05 * u, s: (2.5 * u) / sh });
  }

  useEffect(() => {
    if (!loaded || !canvasRef.current) return;
    const renderer = new LayeredRenderer(canvasRef.current);
    for (const p of loaded.rig.parts) renderer.addPart(p, loaded.images.get(p.id)!);
    const evaluator = new RigEvaluator(loaded.rig);
    let raf = 0, last = performance.now(), lastUi = 0;
    let fpsN = 0, fpsT = last;
    let held = false; // capture scripts step the driver themselves (api.hold)
    const buildGhosts = (browOp: number) => (browOp > 0
      ? (loaded.rig.ghosts?.length ? loaded.rig.ghosts : ['brow_L', 'brow_R'].map(id => ({ id, zIndex: 155, opacity: 1 })))
        .map(g => ({ ...g, opacity: browOp }))
      : []);

    /**
     * The pose of this moment as PNG with alpha, never with a background: the whole canvas in its own size, or what the
     * stage shows (also one image pixel per canvas pixel). Draws in the visible canvas and puts it back in the same task.
     */
    const exportPng = async (area: 'canvas' | 'view', p?: Params) => {
      const o = optsRef.current, v = viewRef.current, c = canvasRef.current!, { width, height } = loaded.manifest.canvas;
      const vw = c.clientWidth * v.s, vh = c.clientHeight * v.s;
      const stage: [number, number, number, number] = [v.cx - vw / 2, v.cy - vh / 2, vw, vh];
      const rect: [number, number, number, number] = area === 'canvas' ? [0, 0, width, height] : stage;
      const k = Math.min(1, MAX_EXPORT / Math.max(rect[2], rect[3])), size: [number, number] = [Math.round(rect[2] * k), Math.round(rect[3] * k)];
      const hide = new Set([...o.hidden, ...loaded.spec.parts.filter(q => q.role === 'background').map(q => q.id)]);
      const frames = evaluator.evaluate(p ?? driver.out), ghosts = buildGhosts(o.browGhost);
      renderer.draw(frames, { view: rect, background: null, hidden: hide, ghosts, size, brightness: o.brightness });
      const got = new Promise<Blob | null>(done => c.toBlob(done, 'image/png')); // copies the pixels now, encodes later
      renderer.draw(frames, { view: stage, background: BG[o.bg], hidden: o.hidden, ghosts, brightness: o.brightness, unlit: o.unlit });
      const blob = await got;
      if (!blob) throw new Error('画像にできませんでした');
      return { blob, width: size[0], height: size[1] };
    };
    pngRef.current = exportPng;

    const api = {
      exportPng,
      /** Same as the buttons of the background row ('art' = with the painted background), without remembering it. */
      chooseBg: (c: BgChoice) => chooseBg(c),
      params: driver.out,
      driver,
      rig: loaded.rig,
      anchors: loaded.spec.anchorPoints,
      rigSource: loaded.rigSource,
      rigStale: loaded.staleReport ?? null,
      fps: 0,
      evaluate: (p: Params) => evaluator.evaluate(p),
      exportRig: () => buildCurrentPortableRig(),
      exportRigJson: () => serializeRig(buildCurrentPortableRig()),
      importRig: (input: string | LayeredRig, label?: string) => applyImportedRig(input, label),
      getAutoRigOptions: () => ({ ...autoRigOptRef.current }),
      setAutoRigOptions: (patch: Partial<AutoRigOptions>) => applyAutoRigPatch(patch),
      resetToAutoRig: () => handleResetToAutoRig(),
      setView: (cx: number, cy: number, s: number) => setView({ cx, cy, s }),
      preset: (kind: 'full' | 'upper' | 'face') => preset(kind),
      resetView: () => preset('upper'),
      setOverrides: (o: Params) => setOverrides(o),
      setHidden: (ids: string[]) => setHidden(new Set(ids)),
      setBg: (b: Bg) => setBg(b),
      setToggles: (t: Partial<MotionToggles>) => setToggles(cur => ({ ...cur, ...t })),
      setExpression: (id: string | null) => setExpr(id),
      playMotion: (id: string | null) => {
        if (id === null) driver.stopMotion();
        else driver.playMotion(id);
      },
      stopMotion: () => driver.stopMotion(),
      triggerHop: () => driver.triggerHop(),
      /** Lip sync on the driver's own clock (frame-by-frame capture); `at` = time of the sound before the first step. */
      speak: (timeline: unknown, opt: { vowels?: boolean; at?: number; cues?: unknown } = {}) => driver.speak(new LipTrack(parseVowelTimeline(timeline), { vowels: opt.vowels }), { at: opt.at, ...(opt.cues ? parseCues(opt.cues, driver.expressions) : {}) }),
      stopSpeaking: () => driver.stopSpeaking(),
      setPointer: (nx: number, ny: number, dragging = false) => driver.setPointer(nx, ny, dragging),
      clearPointer: () => driver.clearPointer(),
      setShowMesh: (on: boolean) => setShowMesh(on),
      setSelectedPart: (id: string | null) => setSelectedPart(id),
      setPhysicsSettings: (s: Partial<PhysicsSettings>) => {
        if (s.intensity !== undefined) { driver.physics.settings.intensity = s.intensity; setPhysIntensity(s.intensity); }
        if (s.wind !== undefined) { driver.physics.settings.wind = s.wind; setPhysWind(s.wind); }
      },
      /** Stops the live loop from stepping / drawing, so a frame-by-frame capture is the only clock. */
      hold: (on: boolean) => { held = on; },
      renderNow: (p?: Params, bgOverride?: Bg) => {
        const o = optsRef.current, v = viewRef.current, c = canvasRef.current!;
        const vw = c.clientWidth * v.s, vh = c.clientHeight * v.s;
        const viewRect: [number, number, number, number] = [v.cx - vw / 2, v.cy - vh / 2, vw, vh];
        const frames = evaluator.evaluate(p ?? driver.out);
        renderer.draw(frames, {
          view: viewRect,
          background: BG[bgOverride ?? o.bg],
          hidden: o.hidden,
          ghosts: buildGhosts(o.browGhost),
          brightness: o.brightness, unlit: o.unlit,
        });
        if (meshCanvasRef.current) {
          if (o.showMesh) {
            drawMeshOverlay(meshCanvasRef.current, frames, {
              view: viewRect, hidden: o.hidden, selectedId: o.selectedPart,
            });
          } else {
            clearMeshOverlay(meshCanvasRef.current);
          }
        }
      },
      /** ms per evaluate + draw (+ mesh overlay when enabled + gl.finish), independent of rAF throttling. */
      bench: (n = 30) => {
        const o = optsRef.current, c = canvasRef.current!, v = viewRef.current;
        const vw = c.clientWidth * v.s, vh = c.clientHeight * v.s;
        const viewRect: [number, number, number, number] = [v.cx - vw / 2, v.cy - vh / 2, vw, vh];
        const t0 = performance.now();
        for (let i = 0; i < n; i++) {
          const frames = evaluator.evaluate(driver.out);
          renderer.draw(frames, { view: viewRect, background: BG.gray, hidden: o.hidden });
          if (o.showMesh && meshCanvasRef.current) {
            drawMeshOverlay(meshCanvasRef.current, frames, {
              view: viewRect, hidden: o.hidden, selectedId: o.selectedPart,
            });
          }
        }
        renderer.gl.finish();
        return (performance.now() - t0) / n;
      },
    };
    (window as unknown as { __las: typeof api }).__las = api;
    const frame = (now: number) => {
      if (held) { last = now; raf = requestAnimationFrame(frame); return; }
      const o = optsRef.current;
      const dt = o.paused ? 0 : (now - last) / 1000;
      last = now;
      const params = driver.step(dt);
      const frames = evaluator.evaluate(params);
      const v = viewRef.current, c = canvasRef.current!;
      const vw = c.clientWidth * v.s, vh = c.clientHeight * v.s;
      const viewRect: [number, number, number, number] = [v.cx - vw / 2, v.cy - vh / 2, vw, vh];
      renderer.draw(frames, {
        view: viewRect,
        background: BG[o.bg],
        hidden: o.hidden,
        ghosts: buildGhosts(o.browGhost),
        brightness: o.brightness, unlit: o.unlit,
      });
      if (o.showMesh && meshCanvasRef.current) {
        drawMeshOverlay(meshCanvasRef.current, frames, {
          view: viewRect, hidden: o.hidden, selectedId: o.selectedPart,
        });
      }
      fpsN++;
      if (now - fpsT > 1000) { api.fps = Math.round((fpsN * 1000) / (now - fpsT)); fpsN = 0; fpsT = now; }
      if (now - lastUi > 120) { lastUi = now; setLive({ ...params, ...driver.physicsOut, __fps: api.fps }); }
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      renderer.dispose();
      pngRef.current = null;
    };
  }, [loaded, driver]);

  // Stage pointer interaction (E5):
  // - Hover: gaze follows pointer (with subtle head turn)
  // - Left-drag: head + gaze follow pointer via springs
  // - Left-click: trigger hop ('ぴょん'), unless the model has none (NO_HOP): then only the look towards the pointer
  // - Right-drag / Middle-drag / Shift+Left-drag: pan camera view
  // - Wheel: zoom around cursor
  const ptrAction = useRef<
    | { mode: 'pan'; x: number; y: number; v: View; pointerId: number }
    | { mode: 'follow'; x: number; y: number; t: number; moved: boolean; pointerId: number }
    | null
  >(null);

  const normalizedPointer = (e: React.PointerEvent<HTMLDivElement>): [number, number] => {
    const r = e.currentTarget.getBoundingClientRect();
    const v = viewRef.current;
    const m = loadedRef.current;
    const W = m?.manifest.canvas.width ?? 2210;
    const H = m?.manifest.canvas.height ?? 3315;
    const head = m?.spec.anchorPoints.head_center ?? [W / 2, H * 0.15];
    const faceSx = r.width / 2 + (head[0] - v.cx) / v.s;
    const faceSy = r.height / 2 + (head[1] - v.cy) / v.s;
    const scale = Math.max(160, Math.min(r.width, r.height) * 0.42);
    const nx = Math.max(-1, Math.min(1, (e.clientX - r.left - faceSx) / scale));
    const ny = Math.max(-1, Math.min(1, -(e.clientY - r.top - faceSy) / scale));
    return [nx, ny];
  };

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const isPan = e.button === 2 || e.button === 1 || (e.button === 0 && e.shiftKey);
    if (isPan) {
      ptrAction.current = { mode: 'pan', x: e.clientX, y: e.clientY, v: viewRef.current, pointerId: e.pointerId };
      setPanning(true);
      e.currentTarget.setPointerCapture(e.pointerId);
    } else if (e.button === 0) {
      ptrAction.current = { mode: 'follow', x: e.clientX, y: e.clientY, t: performance.now(), moved: false, pointerId: e.pointerId };
      e.currentTarget.setPointerCapture(e.pointerId);
      const [nx, ny] = normalizedPointer(e);
      driver.setPointer(nx, ny, true);
    }
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const act = ptrAction.current;
    if (act?.mode === 'pan') {
      setView({ ...act.v, cx: act.v.cx - (e.clientX - act.x) * act.v.s, cy: act.v.cy - (e.clientY - act.y) * act.v.s });
      return;
    }
    const [nx, ny] = normalizedPointer(e);
    if (act?.mode === 'follow') {
      if (!act.moved && Math.hypot(e.clientX - act.x, e.clientY - act.y) >= 6) act.moved = true;
      driver.setPointer(nx, ny, true);
    } else if (e.pointerType !== 'touch') {
      driver.setPointer(nx, ny, false);
    }
  };

  const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const act = ptrAction.current;
    if (!act || act.pointerId !== e.pointerId) return;
    ptrAction.current = null;
    if (act.mode === 'pan') {
      setPanning(false);
    } else {
      const elapsed = performance.now() - act.t;
      const dist = Math.hypot(e.clientX - act.x, e.clientY - act.y);
      if (canHop && !act.moved && dist < 6 && elapsed < 350) {
        driver.triggerHop();
      }
      if (e.pointerType === 'touch') {
        driver.clearPointer();
      } else {
        const [nx, ny] = normalizedPointer(e);
        driver.setPointer(nx, ny, false);
      }
    }
  };

  const onPointerLeave = () => {
    if (!ptrAction.current) driver.clearPointer();
  };

  const onWheel = (e: React.WheelEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const mx = e.clientX - r.left - r.width / 2, my = e.clientY - r.top - r.height / 2;
    const f = Math.exp(e.deltaY * 0.0012);
    setView(v => {
      const px = v.cx + mx * v.s, py = v.cy + my * v.s, s = Math.min(8, Math.max(0.15, v.s * f));
      return { cx: px - mx * s, cy: py - my * s, s };
    });
  };

  const setOverride = (id: string, v: number | null) => setOverrides(o => {
    const n = { ...o };
    if (v === null) delete n[id]; else n[id] = v;
    return n;
  });

  const v = view;
  const W = loaded?.manifest.canvas.width ?? 0, H = loaded?.manifest.canvas.height ?? 0;
  const imgStyle: React.CSSProperties = {
    left: stageSize.w / 2 + (0 - v.cx) / v.s,
    top: stageSize.h / 2 + (0 - v.cy) / v.s,
    width: W / v.s, height: H / v.s,
    mixBlendMode: compare === 'diff' ? 'difference' : 'normal',
    opacity: compare === 'base' ? 1 : 1,
  };

  return (
    <div className={`app${menuOpen ? '' : ' menu-closed'}`} {...dropBgImage}>
      <div
        ref={stageRef}
        className={`stage bg-${drawnBg}${panning ? ' panning' : ''}`}
        onWheel={onWheel}
        onContextMenu={e => e.preventDefault()}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onPointerLeave={onPointerLeave}
      >
        {imageShown && <img className="bg-image" src={bgImage.url} style={{ objectFit: bgFit }} alt="" draggable={false} />}
        <canvas ref={canvasRef} className="gl" />
        <canvas ref={meshCanvasRef} className="mesh-overlay" />
        {loaded && compare !== 'none' && <img className="compare" src={loaded.baseUrl} style={imgStyle} alt="" draggable={false} />}
        {talk?.blocked && <div className="status">声を出すには、画面を一度クリックしてください</div>}
        {(progress || error) && <div className="status">{error ?? progress}</div>}
        {SHOW_UI && bgChoice !== 'none' && <div className="hud">
          {activeMotion ? `${rigMotions[activeMotion]?.label ?? MOTIONS[activeMotion]?.label ?? IDLE_MOTIONS[activeMotion]?.label ?? activeMotion} · ` : ''}
          {live.__fps ? `${live.__fps} fps` : ''}
        </div>}
      </div>

      {/* beside the stage, not in it: a click here must not reach the figure. The closed menu stays mounted (sound, scroll, open sections). */}
      {SHOW_UI && (
        <button className="menu-toggle" aria-expanded={menuOpen} aria-controls="menu" onClick={() => setMenuOpen(o => !o)}>
          {menuOpen ? 'メニューを閉じる' : 'メニューを開く'}
        </button>
      )}
      {SHOW_UI && <aside id="menu" className="panel" hidden={!menuOpen}>
        <h1>Layered Avatar Studio <small>工程5・{loaded ? RIG_SOURCE_LABEL[loaded.rigSource] : '読み込み中'}</small></h1>
        <label className="row" data-model>
          <span className="lbl">モデル</span>
          <select value={model} title="models/ にあるモデル。選ぶと、そのモデルで読み込み直す" onChange={e => openModel(e.target.value)}>
            {models.map(m => <option key={m} value={m}>{m}</option>)}
          </select>
        </label>
        {loaded?.staleReport && (
          <p className="rig-stale-warning" role="alert" data-rig-stale="true">
            ⚠ rig.layered.json が古い（{loaded.staleReport.reasons.join(' / ')}）。自動リグで表示中。<code>npm run export-rig -- models/{model}</code> で作り直してください。
          </p>
        )}
        {loaded && (
          <p className="meta">
            パーツ {loaded.rig.parts.length} 枚 ／ デフォーマ {loaded.rig.deformers.length}
            {loaded.manifest.missing.length > 0 && <> ／ 未着 {loaded.manifest.missing.length}: <span className="dim">{loaded.manifest.missing.join(', ')}</span></>}
          </p>
        )}

        <section>
          <h2>表示</h2>
          <div className="row wrap">
            <button onClick={() => preset('upper')}>上半身</button>
            <button onClick={() => preset('full')}>全身</button>
            <button onClick={() => preset('face')}>顔</button>
            <button onClick={() => preset('upper')} title="既定の上半身視点に戻す">視点リセット</button>
          </div>
          <div className="row wrap">
            <span className="lbl">背景</span>
            {BG_LABELS.filter(([k]) => k !== 'art' || artIds.length > 0).map(([k, label, title]) => (
              <button key={k} data-bg={k} className={bgChoice === k ? 'on' : ''} title={title} onClick={() => pickBg(k)}>{label}</button>
            ))}
          </div>
          <div className="row wrap" data-bg-image>
            <span className="lbl">背景の画像</span>
            <button onClick={() => bgInput.current?.click()} title="画像ファイルを選ぶ。画面へドラッグ＆ドロップしてもよい">取り込み</button>
            <input ref={bgInput} type="file" accept="image/*" style={{ display: 'none' }}
              onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; void loadBgImage(f); }} />
            {bgImage && (
              <button className={imageShown ? 'on' : ''} title={`${bgImage.name}。オフにすると、上で選んでいる背景に戻る`} onClick={() => setBgImageOn(on => !on)}>{imageShown ? 'オン' : 'オフ'}</button>
            )}
          </div>
          <ul className="bg-list" data-bg-list>
            {[...BG_PRESETS, ...imported].map(p => (
              <li key={p.url}>
                <button className={imageShown && bgImage === p ? 'on' : ''} title={`背景の画像を「${p.name}」にする`} onClick={() => void showBgImage(p)}>
                  <img src={p.url} alt="" draggable={false} /><span>{p.name}</span>
                </button>
                {!BG_PRESETS.includes(p) && (
                  <button className="mini" aria-label={`「${p.name}」を削除`} title="一覧から外す。元のファイルは消えない" onClick={() => deleteBgImage(p)}>削除</button>
                )}
              </li>
            ))}
          </ul>
          {imported.length > 0 && <p className="hint">取り込んだ画像は、削除するまでこのブラウザに残る。</p>}
          <div className="row" data-bg-fit>
            <span className="lbl">画像の合わせ方</span>
            {BG_FITS.map(([k, label, title]) => (
              <button key={k} className={bgFit === k ? 'on' : ''} disabled={!bgImage} title={bgImage ? title : '背景の画像を選ぶか取り込むと選べる'} onClick={() => setBgFit(k)}>{label}</button>
            ))}
          </div>
          {bgStatus && <p className="rig-status">{bgStatus}</p>}
          <div className="row" data-brightness>
            <span className="lbl">明るさ</span>
            <input type="range" min={0.7} max={1.3} step={0.01} value={brightness} title="キャラだけの明るさ。背景は変わらない" onChange={e => setBrightness(+e.target.value)} />
            <span className="val">{brightness.toFixed(2)}</span>
            <button className="mini" disabled={brightness === 1} onClick={() => setBrightness(1)} title="1.00（無調整）に戻す">戻す</button>
          </div>
          <div className="row wrap">
            <span className="lbl">透過 PNG</span>
            <button data-png="canvas" disabled={!loaded} onClick={() => void savePng('canvas')} title="絵の全体を原寸で書き出す">全体（原寸）</button>
            <button data-png="view" disabled={!loaded} onClick={() => void savePng('view')} title="今見えている範囲を書き出す">今の画角</button>
          </div>
          {pngStatus && <p className="rig-status">{pngStatus}</p>}
          <div className="row wrap">
            <span className="lbl">メッシュ表示</span>
            <button className={showMesh ? 'on' : ''} onClick={() => setShowMesh(s => !s)}>
              {showMesh ? 'オン' : 'オフ'}
            </button>
            {selectedPart && (
              <button className="mini" onClick={() => setSelectedPart(null)} title="選択パーツを解除">
                選択: {selectedPart} ×
              </button>
            )}
          </div>
          <div className="row">
            <span className="lbl">元絵と比較</span>
            {(['none', 'base', 'diff'] as Compare[]).map(c => (
              <button key={c} className={compare === c ? 'on' : ''} onClick={() => setCompare(c)}>{({ none: 'なし', base: '元絵', diff: '差分' })[c]}</button>
            ))}
          </div>
          <p className="hint">左ドラッグ: 顔・視線追従 ／ {canHop && 'クリック: ぴょん ／ '}右ドラッグ（Shift+左）: 移動 ／ ホイール: 拡大縮小。</p>
        </section>

        <section>
          <h2>動き</h2>
          <div className="row wrap">
            {TOGGLE_LABELS.map(([k, label]) => (
              <label key={k} className="chk">
                <input
                  type="checkbox"
                  checked={Boolean(toggles[k])}
                  onChange={e => setToggles(t => ({ ...t, [k]: e.target.checked }))}
                /> {label}
              </label>
            ))}
          </div>
          <div className="row wrap">
            <button onClick={() => driver.blink()}>まばたき</button>
            <button onClick={() => {
              setToggles({ breath: false, head: false, blink: false, gaze: false, physics: false, pointer: false, autoIdle: false });
              setOverrides({});
              setExpr(null);
              setWet({ big: false, small: false });
              driver.stopMotion();
              driver.clearPointer();
            }}>動きを止める</button>
            <button onClick={() => setToggles({ breath: true, head: true, blink: true, gaze: true, physics: true, pointer: true, autoIdle: false })}>全部オン</button>
            <button className={paused ? 'on' : ''} onClick={() => setPaused(p => !p)}>{paused ? '再開' : '一時停止'}</button>
          </div>
          <div className="row">
            <span className="lbl">物理 強度</span>
            <input type="range" min={0} max={2} step={0.05} value={physIntensity} onChange={e => setPhysIntensity(+e.target.value)} />
            <span className="val">{physIntensity.toFixed(2)}</span>
          </div>
          <div className="row">
            <span className="lbl">風</span>
            <input type="range" min={0} max={1} step={0.05} value={physWind} onChange={e => setPhysWind(+e.target.value)} />
            <span className="val">{physWind.toFixed(2)}</span>
          </div>
        </section>

        <section>
          <h2>
            モーション（E5）
            {activeMotion && <button className="mini" onClick={() => driver.stopMotion()}>停止</button>}
          </h2>
          <div className="row wrap">
            {primaryMotions.map(m => (
              <button
                key={m.id}
                className={activeMotion === m.id ? 'on' : ''}
                onClick={() => driver.playMotion(m.id)}
              >{m.label}</button>
            ))}
          </div>
          <div className="row wrap">
            <span className="lbl">待機変化</span>
            {idleMotions.map(m => (
              <button
                key={m.id}
                className={`mini${activeMotion === m.id ? ' on' : ''}`}
                onClick={() => driver.playMotion(m.id)}
              >{m.label}</button>
            ))}
          </div>
        </section>

        {canTalk && (
          <section>
            <h2>口パク</h2>
            <div className="row wrap">
              <button onClick={() => voiceInput.current?.click()}>音声と .vowels.json を選ぶ</button>
              <label className="chk">
                <input type="checkbox" checked={voiceVowels} onChange={e => { voiceAudio.current?.pause(); setVoiceVowels(e.target.checked); }} /> 母音の形（オフ = 音量だけ）
              </label>
              <input ref={voiceInput} data-voice-files type="file" multiple accept=".wav,.mp3,.m4a,.ogg,.json,audio/*,application/json" style={{ display: 'none' }}
                onChange={e => { const files = [...(e.target.files ?? [])]; e.target.value = ''; void handleVoiceFiles(files); }} />
            </div>
            {voice.timeline && voice.url && (
              <audio ref={voiceAudio} src={voice.url} controls style={{ width: '100%' }} onPlay={startVoice} onPause={() => driver.stopSpeaking()} onEnded={() => driver.stopSpeaking()} />
            )}
            {voiceStatus && <p className="hint">{voiceStatus}</p>}
            {TALK && <p className="hint" data-talk>自動おしゃべり: {talk?.playing ? `再生中 ${talk.playing}` : talk?.offline ? 'サーバーにつながらない' : '待ち受け中'}</p>}
          </section>
        )}

        <section>
          <h2>表情（SPEC §8）</h2>
          <div className="row wrap">
            <button className={expr === null ? 'on' : ''} onClick={() => setExpr(null)}>なし</button>
            {Object.entries(rigExpressions).map(([k, e]) => (
              <button key={k} className={expr === k ? 'on' : ''} onClick={() => setExpr(k)}>{e.label}</button>
            ))}
          </div>
          {loaded?.rig.parts.some(p => p.id === 'sweat_big') && (
            <div className="row wrap" data-sweat>
              <span className="lbl">汗（どの表情とも）</span>
              {(['big', 'small'] as const).map(k => (
                <button key={k} className={wet[k] ? 'on' : ''} onClick={() => setWet(w => ({ ...w, [k]: !w[k] }))}>{k === 'big' ? '大' : '小'}</button>
              ))}
            </div>
          )}
          <div className="row">
            <span className="lbl">眉を前髪に透かす</span>
            <input type="range" min={0} max={1} step={0.05} value={browGhost} onChange={e => setBrowGhost(+e.target.value)} />
            <span className="val">{browGhost.toFixed(2)}</span>
          </div>
          <p className="hint">目 開き 1.18〜1.23 で見開き（eye_wide）に切り替わる。見開きの間は視線で瞳が動かない。笑い目は 0〜0.6 で目が閉じ、0.62〜0.68 で笑いの弧に替わる。眉の透かしの既定（0.35）はリグが決める。</p>
        </section>

        {loaded && (
          <section>
            <h2>リグ 書き出し・手直し（5-5）</h2>
            <div className="row wrap">
              <button onClick={handleExportRigDownload}>rig.layered.json 書き出し</button>
              <button onClick={() => fileInputRef.current?.click()}>rig.layered.json 読み込み</button>
              <button className="mini" onClick={handleResetToAutoRig}>既定に戻す</button>
              <input
                ref={fileInputRef}
                type="file"
                accept=".json,application/json"
                style={{ display: 'none' }}
                onChange={handleImportFileChange}
              />
            </div>
            {rigStatus && <p className="rig-status">{rigStatus}</p>}
            <p className="hint">
              現在のリグ（パーツ・メッシュ・デフォーマ・キーフォーム・物理・表情・モーション・手直し設定）を JSON で書き出し／再読み込みします。モデル配置は <code>npm run export-rig -- models/{model}</code> を使用。
            </p>
            <details>
              <summary>手直し（AutoRigOptions）</summary>
              {TUNING_SLIDERS.map(s => {
                const val = autoRigOpt[s.key] ?? DEFAULT_AUTORIG[s.key] ?? 0;
                return (
                  <div key={s.key} className="param">
                    <span className="pl" title={s.key}>{s.label}</span>
                    <input
                      type="range"
                      min={s.min}
                      max={s.max}
                      step={s.step}
                      value={val}
                      onChange={e => applyAutoRigPatch({ [s.key]: +e.target.value })}
                    />
                    <span className="val">{Number(val).toFixed(2)}</span>
                  </div>
                );
              })}
            </details>
          </section>
        )}

        {loaded && (
          <section>
            <h2>
              パーツレイヤー（{sortedParts.length}）
              {[...hidden].some(id => !artIds.includes(id)) && <button className="mini" onClick={() => setHidden(h => new Set([...h].filter(id => artIds.includes(id))))}>すべて表示</button>}
              {selectedPart && <button className="mini" onClick={() => setSelectedPart(null)}>選択解除</button>}
            </h2>
            {selectedPartObj && (
              <div className="part-detail">
                <div><strong>{selectedPartObj.id}</strong> (z={selectedPartObj.zIndex}, 格子 {selectedPartObj.mesh.cols}×{selectedPartObj.mesh.rows})</div>
                <div className="dim">
                  親: {(deformerChains.get(selectedPartObj.id) ?? []).join(' → ') || 'なし'}
                  {selectedPartObj.clipTo ? ` ／ clipTo: ${selectedPartObj.clipTo}` : ''}
                </div>
              </div>
            )}
            <details open>
              <summary>パーツ一覧（zIndex 順・格子サイズ・デフォーマ）</summary>
              <div className="parts">
                {sortedParts.map(p => {
                  const isSel = selectedPart === p.id;
                  const chain = deformerChains.get(p.id) ?? [];
                  return (
                    <div
                      key={p.id}
                      className={`part-row${isSel ? ' selected' : ''}${hidden.has(p.id) ? ' is-hidden' : ''}`}
                      onClick={() => setSelectedPart(cur => (cur === p.id ? null : p.id))}
                      title={`deformer: ${chain.join(' → ') || 'none'}${p.clipTo ? ` | clipTo: ${p.clipTo}` : ''}`}
                    >
                      <input
                        type="checkbox"
                        checked={!hidden.has(p.id)}
                        onClick={e => e.stopPropagation()}
                        onChange={e => setHidden(h => {
                          const n = new Set(h);
                          if (e.target.checked) n.delete(p.id); else n.add(p.id);
                          return n;
                        })}
                      />
                      <span className="z">{p.zIndex}</span>
                      <span className="pname">{p.id}</span>
                      <span className="pgrid">{p.mesh.cols}×{p.mesh.rows}</span>
                      <span className="pdef">{p.deformer ?? '—'}</span>
                    </div>
                  );
                })}
              </div>
            </details>
            <details>
              <summary>自動リグのメモ</summary>
              <ul className="notes">{loaded.rig.notes?.map(n => <li key={n}>{n}</li>)}</ul>
            </details>
          </section>
        )}

        <section>
          <h2>パラメータ <button className="mini" onClick={() => setOverrides({})}>手動値をすべて解除</button></h2>
          <p className="hint">スライダーを動かすと手動値になる（太字）。ダブルクリックで自動に戻す。</p>
          {GROUPS.map(g => {
            const list = PARAMS.filter(p => p.group === g);
            const primary = list.filter(p => !p.id.includes('#'));
            const segments = list.filter(p => p.id.includes('#'));
            const renderParam = (p: (typeof PARAMS)[number]) => {
              const manual = p.id in overrides;
              // with a per-model limit the slider shows what reaches the rig; the manual value behind it stays the driver's input
              const lim = loaded?.rig.paramLimits?.[p.id];
              const shown = (v: number) => (lim ? softLimit(v, ...lim) : v);
              const min = shown(p.min), max = shown(p.max);
              const val = manual ? shown(overrides[p.id]) : live[p.id] ?? p.def;
              return (
                <div key={p.id} className={`param ${manual ? 'manual' : ''}`} onDoubleClick={() => setOverride(p.id, null)}>
                  <span className="pl" title={p.id}>{p.label}</span>
                  <input type="range" min={min} max={max} step={lim ? 'any' : (p.max - p.min) / 200} value={val}
                    onChange={e => setOverride(p.id, lim ? Math.min(p.max, Math.max(p.min, softLimitInput(+e.target.value, ...lim))) : +e.target.value)} />
                  <span className="val">{val.toFixed(2)}</span>
                </div>
              );
            };
            return (
              <details key={g} open={['頭', '体', '目', '眉'].includes(g)}>
                <summary>{g}</summary>
                {primary.map(renderParam)}
                {segments.length > 0 && (
                  <details>
                    <summary>節ごとの出力（{segments.length}）</summary>
                    {segments.map(renderParam)}
                  </details>
                )}
              </details>
            );
          })}
        </section>
      </aside>}
    </div>
  );
}
