// Stage 5-5: portable rig.layered.json (v1) serialization, validation, and round-trip helpers.
// Keeps full IEEE-754 numeric precision so exporting and re-importing reproduces the auto rig
// with 0 px rendering difference while carrying AutoRigOptions, parameters, physics, expressions,
// and motions in one self-contained JSON document.
import { DEFAULT_AUTORIG, mergeAutoRigOptions } from './autorig';
import { EXPRESSIONS } from './motion';
import { ALL_MOTIONS, type MotionClip } from './motions';
import { PARAMS, type ParamDef } from './params';
import { TENSHI_CHAINS, type ChainConfig, type Stiffness } from './physics';
import type {
  AutoRigOptions, Deformer, ExpressionPreset, IdleConfig, KeyformBlock, LayeredRig, PartForm, RigPart, RigPhysics,
  RotationDeformer, RotationForm, WarpDeformer, WarpForm,
} from './rig-types';

export interface PortableRigExtras {
  ghosts?: { id: string; zIndex: number; opacity: number }[];
  notes?: string[];
  autoRigOptions?: Partial<AutoRigOptions>;
  parameters?: readonly ParamDef[];
  physics?: RigPhysics;
  expressions?: Readonly<Record<string, ExpressionPreset>>;
  motions?: Readonly<Record<string, MotionClip>>;
}

export interface RigSummary {
  model: string;
  version: number;
  parts: number;
  deformers: number;
  warpDeformers: number;
  rotationDeformers: number;
  vertices: number;
  keyformBlocks: number;
  ghosts: number;
  parameters: number;
  physicsChains: number;
  expressions: number;
  motions: number;
  hasAutoRigOptions: boolean;
}

const VALID_STIFFNESS = new Set<Stiffness>(['soft', 'low', 'mid', 'high']);

/** Recursively clones JSON-safe data while normalizing -0 to +0. */
function cleanClone<T>(value: T): T {
  if (typeof value === 'number') return (Object.is(value, -0) ? 0 : value) as T;
  if (Array.isArray(value)) return value.map(cleanClone) as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (v !== undefined) out[k] = cleanClone(v);
    }
    return out as T;
  }
  return value;
}

/**
 * Wraps a LayeredRig (from buildAutoRig or the editor) into a complete, self-contained portable
 * rig.layered.json v1 object containing deformers, parts, meshes, keyforms, ghosts,
 * AutoRigOptions, parameters, physics chains/settings, expressions, and motions.
 */
export function createPortableRig(rig: LayeredRig, extras?: PortableRigExtras): LayeredRig {
  const autoRigOptions = mergeAutoRigOptions(extras?.autoRigOptions ?? rig.autoRigOptions ?? DEFAULT_AUTORIG);
  const parameters = (extras?.parameters ?? rig.parameters ?? PARAMS).map(p => ({ ...p }));
  const physicsSrc = extras?.physics ?? rig.physics ?? {
    chains: TENSHI_CHAINS,
    settings: { intensity: 1, wind: 0 },
  };
  const expressionsSrc = extras?.expressions ?? rig.expressions ?? EXPRESSIONS;
  const motionsSrc = extras?.motions ?? rig.motions ?? ALL_MOTIONS;
  const ghostsSrc = extras?.ghosts ?? rig.ghosts ?? [];
  const notesSrc = extras?.notes ?? rig.notes ?? [];

  const portable: LayeredRig = {
    version: 1,
    model: rig.model,
    canvas: { width: rig.canvas.width, height: rig.canvas.height },
    deformers: rig.deformers,
    parts: rig.parts,
    ghosts: ghostsSrc,
    notes: notesSrc,
    autoRigOptions,
    parameters,
    physics: {
      chains: physicsSrc.chains,
      settings: {
        intensity: physicsSrc.settings.intensity,
        wind: physicsSrc.settings.wind,
      },
    },
    expressions: expressionsSrc as Record<string, ExpressionPreset>,
    motions: motionsSrc as Record<string, MotionClip>,
    ...(rig.paramLimits ? { paramLimits: rig.paramLimits } : {}),
    ...(rig.idle ? { idle: rig.idle } : {}),
  };
  return cleanClone(portable);
}

/** Serializes a LayeredRig to lossless JSON (compact by default to keep offset arrays small). */
export function serializeRig(rig: LayeredRig, opt?: { pretty?: boolean }): string {
  const cleaned = cleanClone(rig);
  return opt?.pretty ? JSON.stringify(cleaned, null, 2) : JSON.stringify(cleaned);
}

function isFiniteNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function isRect(v: unknown): v is [number, number, number, number] {
  return Array.isArray(v) && v.length === 4 && v.every(isFiniteNum) && v[2] >= 0 && v[3] >= 0;
}

function validateKeyforms(
  blocks: unknown,
  owner: string,
  expectedOffsetsLen?: number,
): asserts blocks is KeyformBlock<WarpForm | RotationForm | PartForm>[] {
  if (!Array.isArray(blocks)) throw new Error(`${owner}: keyforms must be an array`);
  for (let bi = 0; bi < blocks.length; bi++) {
    const b = blocks[bi] as Record<string, unknown>;
    if (!b || typeof b !== 'object' || !Array.isArray(b.axes) || !Array.isArray(b.forms)) {
      throw new Error(`${owner}: invalid keyform block #${bi}`);
    }
    let expectedForms = 1;
    for (const ax of b.axes as Record<string, unknown>[]) {
      if (!ax || typeof ax.param !== 'string' || !ax.param || !Array.isArray(ax.keys) || ax.keys.length === 0) {
        throw new Error(`${owner}: invalid keyform axis in block #${bi}`);
      }
      if (!ax.keys.every(isFiniteNum)) throw new Error(`${owner}: non-finite keys in block #${bi}`);
      expectedForms *= ax.keys.length;
    }
    if (b.forms.length !== expectedForms) {
      throw new Error(`${owner}: block #${bi} has ${b.forms.length} forms, expected ${expectedForms}`);
    }
    if (expectedOffsetsLen !== undefined) {
      for (let fi = 0; fi < b.forms.length; fi++) {
        const f = b.forms[fi] as Record<string, unknown>;
        if (!f || typeof f !== 'object') throw new Error(`${owner}: invalid form #${fi} in block #${bi}`);
        if (f.offsets !== undefined) {
          if (!Array.isArray(f.offsets) || f.offsets.length !== expectedOffsetsLen || !f.offsets.every(isFiniteNum)) {
            throw new Error(
              `${owner}: block #${bi} form #${fi} offsets length ${Array.isArray(f.offsets) ? f.offsets.length : 'invalid'} != ${expectedOffsetsLen}`,
            );
          }
        }
      }
    }
  }
}

/** Validates an unknown JSON payload as a LayeredRig v1 and returns a clean deep copy. */
export function validateRig(raw: unknown): LayeredRig {
  if (!raw || typeof raw !== 'object') throw new Error('rig.layered.json: root must be an object');
  const obj = raw as Record<string, unknown>;
  if (obj.version !== 1) throw new Error(`rig.layered.json: unsupported version ${String(obj.version)} (expected 1)`);
  if (typeof obj.model !== 'string' || !obj.model.trim()) throw new Error('rig.layered.json: model must be a non-empty string');

  const canvas = obj.canvas as Record<string, unknown> | undefined;
  if (!canvas || !isFiniteNum(canvas.width) || !isFiniteNum(canvas.height) || canvas.width <= 0 || canvas.height <= 0) {
    throw new Error('rig.layered.json: invalid canvas dimensions');
  }

  if (!Array.isArray(obj.deformers)) throw new Error('rig.layered.json: deformers must be an array');
  const defById = new Map<string, Deformer>();
  for (let i = 0; i < obj.deformers.length; i++) {
    const d = obj.deformers[i] as Record<string, unknown>;
    if (!d || typeof d !== 'object' || typeof d.id !== 'string' || !d.id) {
      throw new Error(`rig.layered.json: deformer #${i} missing valid id`);
    }
    if (defById.has(d.id)) throw new Error(`rig.layered.json: duplicate deformer id "${d.id}"`);
    if (d.parent !== null && typeof d.parent !== 'string') {
      throw new Error(`rig.layered.json: deformer "${d.id}" parent must be string or null`);
    }
    if (d.type === 'warp') {
      if (!isRect(d.rect) || !isFiniteNum(d.cols) || !isFiniteNum(d.rows) || d.cols < 1 || d.rows < 1) {
        throw new Error(`rig.layered.json: warp deformer "${d.id}" has invalid rect/grid`);
      }
      validateKeyforms(d.keyforms, `deformer "${d.id}"`, (d.cols + 1) * (d.rows + 1) * 2);
      defById.set(d.id, d as unknown as WarpDeformer);
    } else if (d.type === 'rotation') {
      if (!Array.isArray(d.pivot) || d.pivot.length !== 2 || !d.pivot.every(isFiniteNum)) {
        throw new Error(`rig.layered.json: rotation deformer "${d.id}" has invalid pivot`);
      }
      if (d.falloff !== undefined) {
        const fo = d.falloff as Record<string, unknown>;
        if (!fo || (fo.axis !== 'x' && fo.axis !== 'y') || !isFiniteNum(fo.from) || !isFiniteNum(fo.to) || !isFiniteNum(fo.min)) {
          throw new Error(`rig.layered.json: rotation deformer "${d.id}" has invalid falloff`);
        }
      }
      validateKeyforms(d.keyforms, `deformer "${d.id}"`);
      defById.set(d.id, d as unknown as RotationDeformer);
    } else {
      throw new Error(`rig.layered.json: deformer "${d.id}" has unknown type "${String(d.type)}"`);
    }
  }
  // Check parent links and cycle-freedom.
  for (const d of defById.values()) {
    if (d.parent !== null && !defById.has(d.parent)) {
      throw new Error(`rig.layered.json: deformer "${d.id}" references missing parent "${d.parent}"`);
    }
    const seen = new Set<string>();
    let cur: Deformer | undefined = d;
    while (cur) {
      if (seen.has(cur.id)) throw new Error(`rig.layered.json: deformer cycle detected at "${cur.id}"`);
      seen.add(cur.id);
      cur = cur.parent ? defById.get(cur.parent) : undefined;
    }
  }

  if (!Array.isArray(obj.parts)) throw new Error('rig.layered.json: parts must be an array');
  const partIds = new Set<string>();
  for (let i = 0; i < obj.parts.length; i++) {
    const p = obj.parts[i] as Record<string, unknown>;
    if (!p || typeof p !== 'object' || typeof p.id !== 'string' || !p.id) {
      throw new Error(`rig.layered.json: part #${i} missing valid id`);
    }
    if (partIds.has(p.id)) throw new Error(`rig.layered.json: duplicate part id "${p.id}"`);
    partIds.add(p.id);
    if (typeof p.file !== 'string') throw new Error(`rig.layered.json: part "${p.id}" missing file`);
    if (!isFiniteNum(p.zIndex)) throw new Error(`rig.layered.json: part "${p.id}" invalid zIndex`);
    if (!isRect(p.rect)) throw new Error(`rig.layered.json: part "${p.id}" invalid rect`);
    const mesh = p.mesh as Record<string, unknown> | undefined;
    if (!mesh || !isFiniteNum(mesh.cols) || !isFiniteNum(mesh.rows) || mesh.cols < 1 || mesh.rows < 1) {
      throw new Error(`rig.layered.json: part "${p.id}" invalid mesh`);
    }
    if (p.blend !== undefined && p.blend !== 'add' && p.blend !== 'multiply') throw new Error(`rig.layered.json: part "${p.id}" invalid blend "${String(p.blend)}"`);
    if (p.deformer !== null && (typeof p.deformer !== 'string' || !defById.has(p.deformer))) {
      throw new Error(`rig.layered.json: part "${p.id}" references missing deformer "${String(p.deformer)}"`);
    }
    validateKeyforms(p.keyforms, `part "${p.id}"`, (mesh.cols + 1) * (mesh.rows + 1) * 2);
  }

  if (obj.ghosts !== undefined) {
    if (!Array.isArray(obj.ghosts)) throw new Error('rig.layered.json: ghosts must be an array');
    for (const g of obj.ghosts as Record<string, unknown>[]) {
      if (!g || typeof g.id !== 'string' || !isFiniteNum(g.zIndex) || !isFiniteNum(g.opacity)) {
        throw new Error('rig.layered.json: invalid ghost entry');
      }
    }
  }

  if (obj.parameters !== undefined) {
    if (!Array.isArray(obj.parameters)) throw new Error('rig.layered.json: parameters must be an array');
    for (const pm of obj.parameters as Record<string, unknown>[]) {
      if (!pm || typeof pm.id !== 'string' || typeof pm.label !== 'string' || typeof pm.group !== 'string'
        || !isFiniteNum(pm.min) || !isFiniteNum(pm.max) || !isFiniteNum(pm.def)) {
        throw new Error('rig.layered.json: invalid parameter definition');
      }
    }
  }

  if (obj.physics !== undefined) {
    const ph = obj.physics as Record<string, unknown>;
    if (!ph || typeof ph !== 'object' || !Array.isArray(ph.chains) || !ph.settings || typeof ph.settings !== 'object') {
      throw new Error('rig.layered.json: invalid physics block');
    }
    const st = ph.settings as Record<string, unknown>;
    if (!isFiniteNum(st.intensity) || !isFiniteNum(st.wind)) {
      throw new Error('rig.layered.json: invalid physics settings');
    }
    for (const c of ph.chains as Record<string, unknown>[]) {
      if (!c || typeof c.id !== 'string' || !Array.isArray(c.inputs)
        || !isFiniteNum(c.segments) || !isFiniteNum(c.length)
        || !VALID_STIFFNESS.has(c.stiffness as Stiffness) || !isFiniteNum(c.drag)) {
        throw new Error(`rig.layered.json: invalid physics chain "${String(c?.id)}"`);
      }
      for (const inp of c.inputs as Record<string, unknown>[]) {
        if (!inp || typeof inp.param !== 'string' || !isFiniteNum(inp.weight) || (inp.kind !== 'x' && inp.kind !== 'angle')) {
          throw new Error(`rig.layered.json: invalid physics input in chain "${c.id}"`);
        }
      }
    }
  }

  if (obj.idle !== undefined) {
    const d = obj.idle as Partial<IdleConfig> | null;
    const span = (v: unknown) => Array.isArray(v) && v.length === 2 && v.every(isFiniteNum) && v[0] >= 0 && v[0] <= v[1];
    const ok = d && typeof d === 'object' && span(d.rest) && span(d.hold)
      && d.head && [d.head.left, d.head.right, d.head.roll, d.head.body].every(isFiniteNum)
      && (d.smile === undefined || (d.smile && typeof d.smile.expression === 'string' && span(d.smile.every) && span(d.smile.hold)))
      && (d.faces === undefined || (d.faces && span(d.faces.every) && Array.isArray(d.faces.list) && d.faces.list.every(f => f && typeof f.expression === 'string' && isFiniteNum(f.weight) && f.weight >= 0 && span(f.hold)
        && (f.with === undefined || (Array.isArray(f.with) && f.with.every(m => typeof m === 'string')))
        && (f.accent === undefined || (f.accent && typeof f.accent.motion === 'string' && isFiniteNum(f.accent.chance) && f.accent.chance >= 0 && f.accent.chance <= 1)))))
      && (d.rock === undefined || (d.rock && isFiniteNum(d.rock.size) && isFiniteNum(d.rock.head) && span(d.rock.period) && d.rock.period[0] > 0))
      && (d.sway === undefined || isFiniteNum(d.sway))
      && (d.gestures === undefined || (Array.isArray(d.gestures) && d.gestures.every(g => g && typeof g.motion === 'string' && isFiniteNum(g.weight) && g.weight >= 0 && (g.scale === undefined || isFiniteNum(g.scale)))));
    if (!ok) throw new Error('rig.layered.json: idle is malformed');
  }
  if (obj.expressions !== undefined) {
    if (!obj.expressions || typeof obj.expressions !== 'object' || Array.isArray(obj.expressions)) {
      throw new Error('rig.layered.json: expressions must be an object');
    }
    for (const [k, v] of Object.entries(obj.expressions as Record<string, unknown>)) {
      const ex = v as Record<string, unknown>;
      if (!ex || typeof ex.label !== 'string' || !ex.p || typeof ex.p !== 'object') {
        throw new Error(`rig.layered.json: invalid expression "${k}"`);
      }
    }
  }

  if (obj.motions !== undefined) {
    if (!obj.motions || typeof obj.motions !== 'object' || Array.isArray(obj.motions)) {
      throw new Error('rig.layered.json: motions must be an object');
    }
    for (const [k, v] of Object.entries(obj.motions as Record<string, unknown>)) {
      const m = v as Record<string, unknown>;
      if (!m || typeof m.id !== 'string' || typeof m.label !== 'string'
        || !isFiniteNum(m.duration) || m.duration <= 0 || !m.tracks || typeof m.tracks !== 'object') {
        throw new Error(`rig.layered.json: invalid motion "${k}"`);
      }
      for (const [tk, kfs] of Object.entries(m.tracks as Record<string, unknown>)) {
        if (!Array.isArray(kfs) || kfs.some(pt => !Array.isArray(pt) || pt.length !== 2 || !isFiniteNum(pt[0]) || !isFiniteNum(pt[1]))) {
          throw new Error(`rig.layered.json: invalid track "${tk}" in motion "${k}"`);
        }
      }
    }
  }

  const out = cleanClone(obj as unknown as LayeredRig);
  if (out.autoRigOptions) {
    out.autoRigOptions = mergeAutoRigOptions(out.autoRigOptions);
  }
  return out;
}

/** Parses and validates a rig.layered.json string or already-parsed JSON object. */
export function parseRig(input: string | unknown): LayeredRig {
  const raw = typeof input === 'string' ? JSON.parse(input) : input;
  return validateRig(raw);
}

/** Computes concise structural statistics for a LayeredRig. */
export function summarizeRig(rig: LayeredRig): RigSummary {
  let warpDeformers = 0;
  let rotationDeformers = 0;
  let keyformBlocks = 0;
  for (const d of rig.deformers) {
    if (d.type === 'warp') warpDeformers++;
    else rotationDeformers++;
    keyformBlocks += d.keyforms.length;
  }
  let vertices = 0;
  for (const p of rig.parts) {
    vertices += (p.mesh.cols + 1) * (p.mesh.rows + 1);
    keyformBlocks += p.keyforms.length;
  }
  return {
    model: rig.model,
    version: rig.version,
    parts: rig.parts.length,
    deformers: rig.deformers.length,
    warpDeformers,
    rotationDeformers,
    vertices,
    keyformBlocks,
    ghosts: rig.ghosts?.length ?? 0,
    parameters: rig.parameters?.length ?? 0,
    physicsChains: rig.physics?.chains.length ?? 0,
    expressions: rig.expressions ? Object.keys(rig.expressions).length : 0,
    motions: rig.motions ? Object.keys(rig.motions).length : 0,
    hasAutoRigOptions: Boolean(rig.autoRigOptions),
  };
}

// ---- Stage 6-A: stale rig.layered.json guard -------------------------------------------------

/** Minimal slice of the packed manifest the freshness check needs. */
export interface FreshnessManifest {
  canvas: { width: number; height: number };
  parts: Record<string, { rect: [number, number, number, number] }>;
}

export interface RigStaleReport {
  stale: boolean;
  /** Human-readable reasons, deterministic order (canvas, missing, extra, rect). Capped at 20. */
  reasons: string[];
  canvasMismatch: boolean;
  /** In manifest but not in rig. */
  missingParts: string[];
  /** In rig but not in manifest. */
  extraParts: string[];
  /** Same id, different rect. */
  rectMismatches: string[];
}

/**
 * Compares a parsed rig against the current packed manifest: canvas size, the part id set, and each
 * part's crop rect (exact equality; rects are integer pixels from pack-model). Pure, O(parts).
 */
export function checkRigFreshness(rig: LayeredRig, manifest: FreshnessManifest): RigStaleReport {
  const canvasMismatch = rig.canvas.width !== manifest.canvas.width || rig.canvas.height !== manifest.canvas.height;
  const rigIds = new Set(rig.parts.map(p => p.id));
  const manIds = Object.keys(manifest.parts);
  const missingParts = manIds.filter(id => !rigIds.has(id)).sort();
  const extraParts = [...rigIds].filter(id => !(id in manifest.parts)).sort();
  const rectMismatches = rig.parts
    .filter(p => p.id in manifest.parts && p.rect.some((v, i) => v !== manifest.parts[p.id].rect[i]))
    .map(p => p.id).sort();
  const reasons: string[] = [];
  if (canvasMismatch) {
    reasons.push(`canvas ${rig.canvas.width}x${rig.canvas.height} != ${manifest.canvas.width}x${manifest.canvas.height}`);
  }
  if (missingParts.length) reasons.push(`missing parts: ${missingParts.join(', ')}`);
  if (extraParts.length) reasons.push(`extra parts: ${extraParts.join(', ')}`);
  if (rectMismatches.length) reasons.push(`rect mismatch: ${rectMismatches.join(', ')}`);
  return {
    stale: reasons.length > 0,
    reasons: reasons.slice(0, 20),
    canvasMismatch, missingParts, extraParts, rectMismatches,
  };
}
