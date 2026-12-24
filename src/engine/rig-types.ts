// rig.layered.json (version 1). All coordinates are canvas pixels of base.png; every part and
// deformer is authored in the rest pose, so a point passes through its deformer chain from the
// innermost deformer to `root`, each mapping rest-space positions to deformed positions.
//
// Keyforms: a block lists axes (param + sorted key values) and one form per key combination,
// first axis varying fastest. A value between keys is interpolated multilinearly, and a value
// outside the keys is clamped to the end key. Several blocks on one object are combined:
// offsets / angles / translations add, opacities and scales multiply. Additive blocks keep
// procedurally authored rigs small (breath × bodyAngleX × … need no full cross product).

import type { MotionClip } from './motions';
import type { ParamDef, Params } from './params';
import type { ChainConfig, PhysicsSettings } from './physics';

export type Rect = [number, number, number, number];

/** Per-chain visual amplitude gain for multi-segment physics (<id>#k). Skirt/apron stay 1 (SPEC §9). */
export interface PhysicsGain {
  hairBack: number;
  hairSide: number;
  hairFront: number;
  bow: number;
  skirt: number;
  apron: number;
}

/** Tunables exposed by the auto rig and saved in rig.layered.json (5-5). */
export interface AutoRigOptions {
  skirtSwayPx: number;
  apronSwayPx: number;
  hairBackSwayPx: number;
  hairSideSwayPx: number;
  bangsSwayPx: number;
  physicsGain: PhysicsGain;
  /** Head turn at angleX / angleY = ±30, degrees. */
  turnYaw: number;
  turnPitch: number;
  /** Layer depths for the head turn, in head half-widths (+ = towards the viewer). */
  featureDepth: number;
  bangsDepth: number;
  sideDepth: number;
  backDepth: number;
  neckDepth: number;
  /** Body twist at bodyAngleX / bodyAngleY = ±10, degrees (E4 cylinder warp). */
  bodyTurnYaw: number;
  bodyTurnPitch: number;
  /** Back-hair depth behind the torso cylinder (- = behind torso). */
  bodyBackDepth: number;
  /** Vertical chest bounce amplitude at chest = ±1, px (neck_base + 150..350). */
  chestBouncePx: number;
  /** Opacity of the brows drawn again above the bangs (0 = off). */
  browGhost: number;
  /** Eye smile shut threshold (0..1) and closed→smile arc fade range. */
  eyeSmileShut?: number;
  eyeSmileArc?: [number, number];
  /** Eye wide variant fade-in and base-eye fade-out ranges (within eyeOpen 1..1.25). */
  eyeWideIn?: [number, number];
  eyeWideOut?: [number, number];
  /** Closed mouth line fade-out range as mouthOpen increases. */
  mouthClosedOut?: [number, number];
}

export interface RigPhysics {
  chains: ChainConfig[];
  settings: PhysicsSettings;
}

export interface ExpressionPreset {
  label: string;
  p: Params;
}

export interface KeyAxis {
  param: string;
  keys: number[];
}

export interface KeyformBlock<T> {
  axes: KeyAxis[];
  forms: T[];
}

export interface WarpForm {
  /** dx, dy for each grid point, row-major, (cols + 1) * (rows + 1) points. Omitted = no offset. */
  offsets?: number[];
}

export interface RotationForm {
  angle?: number; // degrees, positive = clockwise on screen
  dx?: number;
  dy?: number;
  scale?: number;
}

export interface WarpDeformer {
  type: 'warp';
  id: string;
  parent: string | null;
  rect: Rect;
  cols: number;
  rows: number;
  keyforms: KeyformBlock<WarpForm>[];
}

export interface RotationDeformer {
  type: 'rotation';
  id: string;
  parent: string | null;
  pivot: [number, number];
  keyforms: KeyformBlock<RotationForm>[];
  /**
   * Optional weight by rest position along an axis: weight 1 at `from`, `min` at `to`
   * (smoothstep between). Lets long hair follow the head at the root and less at the tips.
   */
  falloff?: { axis: 'x' | 'y'; from: number; to: number; min: number };
}

export type Deformer = WarpDeformer | RotationDeformer;

export interface PartForm {
  offsets?: number[]; // dx, dy per mesh vertex, row-major
  opacity?: number;
}

/** How a part is laid over what is below it; absent = normal. */
export type BlendMode = 'add' | 'multiply';

export interface RigPart {
  id: string;
  file: string;
  zIndex: number;
  /** Image rectangle in canvas pixels (the packed crop). */
  rect: Rect;
  deformer: string | null;
  mesh: { cols: number; rows: number };
  clipTo?: string | null;
  blend?: BlendMode;
  visible?: boolean;
  opacity?: number;
  keyforms: KeyformBlock<PartForm>[];
}

export interface LayeredRig {
  version: 1;
  model: string;
  canvas: { width: number; height: number };
  deformers: Deformer[];
  parts: RigPart[];
  /**
   * Default extra draws of a part at another depth (renderer `ghosts`), e.g. the brows shown
   * through the bangs at reduced opacity. Viewers use these unless the user overrides them.
   */
  ghosts?: { id: string; zIndex: number; opacity: number }[];
  /** Free-form notes the auto rig writes (decisions, skipped parts). */
  notes?: string[];
  /** AutoRigOptions used to author/tune this rig (5-5). */
  autoRigOptions?: AutoRigOptions;
  /** Parameter definitions (SPEC §6) carried for portable round-trip. */
  parameters?: ParamDef[];
  /** Multi-segment pendulum physics chains and default runtime settings. */
  physics?: RigPhysics;
  /** Expression presets (SPEC §8 + viewer presets). */
  expressions?: Record<string, ExpressionPreset>;
  /** Preset and idle motion clips (E5). */
  motions?: Record<string, MotionClip>;
  /**
   * Optional per-model range limits [min, max] in parameter units. The motion driver soft-limits the
   * final value of these parameters whatever drives them (idle, pointer / tracking, motions,
   * expressions, sliders) and scales preset motion tracks to fit. flandre (small-motion): head angles.
   */
  paramLimits?: Record<string, [number, number]>;
  /** Optional calm standing idle (glances + occasional smile) instead of the random drift. flandre only. */
  idle?: IdleConfig;
}

/** Calm standing idle, see calm-idle.ts. Times in seconds, [min, max] picked at random. */
export interface IdleConfig {
  /** Looking ahead between two glances. */
  rest: [number, number];
  /** Looking aside. */
  hold: [number, number];
  /** Head reach of a full glance in parameter units: angleX to the left / right, angleZ, bodyAngleX. */
  head: { left: number; right: number; roll: number; body: number };
  /**
   * Expressions shown now and then, picked by weight, never the same twice in a row. `every`: wait from start to start
   * (the current glance or gesture is finished first). `with`: gestures that may go along with the expression.
   * `accent`: a motion clip played on top of it, beside its gesture, with this chance (0 … 1); never while speaking.
   */
  faces?: { every: [number, number]; list: { expression: string; weight: number; hold: [number, number]; with?: string[]; accent?: { motion: string; chance: number } }[] };
  /** Only one expression, start to start and how long it stays (rigs exported before `faces`; ignored next to it). */
  smile?: { expression: string; every: [number, number]; hold: [number, number] };
  /**
   * Rocking of the body instead of the driver's slow sway: size in bodyAngleZ units, time of a full swing there and back,
   * and how much of it the head adds (angleZ units per bodyAngleZ unit, a little later).
   */
  rock?: { size: number; period: [number, number]; head: number };
  /** Factor on the constant body sway (bodyAngleZ) of the driver; 1 = as is. */
  sway?: number;
  /** Head gestures between the glances: motion clips of the rig (their pose tracks × scale), picked by weight, about as often as the glances. */
  gestures?: { motion: string; weight: number; scale?: number }[];
}
