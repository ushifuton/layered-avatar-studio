// Stage 5-4 (E5): preset motions and subtle idle variations authored for the layered tenshi rig.
// Uses shared keyframe interpolation (`keyframe.ts`). Rewritten for layered-avatar-studio's
// parameter set (SPEC §6) without copying v1 assets.
import type { InterpMode, Keyframe } from './keyframe';

export interface MotionClip {
  id: string;
  label: string;
  duration: number;
  idle?: boolean;
  interp?: InterpMode;
  /** Parameter tracks in [timeSec, value]. Special key `__wind` drives additive PhysicsRig wind. */
  tracks: Readonly<Record<string, readonly Keyframe[]>>;
}

/** Tracks that add onto the current idle/pointer pose rather than replacing facial state. */
export const ADDITIVE_TRACKS: ReadonlySet<string> = new Set([
  'angleX', 'angleY', 'angleZ',
  'bodyAngleX', 'bodyAngleY', 'bodyAngleZ', 'bodyY', 'weightShift',
  'gazeX', 'gazeY',
  'armSwingL', 'armSwingR', 'armLiftL', 'armLiftR', 'elbowBendL', 'elbowBendR',
  'browY', 'browAngle', 'browLY', 'browRY', 'browForm',
  'wingFlap',
]);

/** Five primary motions required by 5-agy-handoff.md §3 / 5-plan-claude.md E5. */
export const MOTIONS: Readonly<Record<string, MotionClip>> = {
  nod: {
    id: 'nod',
    label: 'うなずき',
    duration: 1.65,
    interp: 'smooth',
    tracks: {
      angleY: [[0, 0], [0.28, -14], [0.58, 2.5], [0.92, -10], [1.26, 1.5], [1.65, 0]],
      angleZ: [[0, 0], [0.35, -2.5], [0.95, -1.5], [1.65, 0]],
      bodyAngleY: [[0, 0], [0.32, -2.2], [0.64, 0.5], [0.96, -1.5], [1.65, 0]],
      eyeLSmile: [[0, 0], [0.25, 0.35], [1.2, 0.35], [1.65, 0]],
      eyeRSmile: [[0, 0], [0.25, 0.35], [1.2, 0.35], [1.65, 0]],
      mouthForm: [[0, 0], [0.25, -0.35], [1.25, -0.3], [1.65, 0]],
    },
  },
  tilt: {
    id: 'tilt',
    label: '首かしげ',
    duration: 2.5,
    interp: 'smooth',
    tracks: {
      angleZ: [[0, 0], [0.52, 18], [1.85, 16], [2.5, 0]],
      angleX: [[0, 0], [0.55, 7], [1.85, 6], [2.5, 0]],
      angleY: [[0, 0], [0.55, 4], [1.85, 3], [2.5, 0]],
      bodyAngleZ: [[0, 0], [0.65, 3.5], [1.85, 3], [2.5, 0]],
      weightShift: [[0, 0], [0.7, 0.25], [1.85, 0.2], [2.5, 0]],
      gazeX: [[0, 0], [0.35, 0.45], [1.95, 0.4], [2.5, 0]],
      gazeY: [[0, 0], [0.35, 0.25], [1.95, 0.2], [2.5, 0]],
      browY: [[0, 0], [0.45, 0.3], [1.95, 0.25], [2.5, 0]],
      browAngle: [[0, 0], [0.45, -0.45], [1.95, -0.4], [2.5, 0]],
    },
  },
  talk: {
    id: 'talk',
    label: 'おしゃべり',
    duration: 3.2,
    interp: 'smooth',
    tracks: {
      mouthOpen: [
        [0, 0], [0.14, 0.65], [0.30, 0.12], [0.48, 0.82], [0.66, 0.20],
        [0.84, 0.58], [1.02, 0.08], [1.22, 0.76], [1.42, 0.18], [1.62, 0.62],
        [1.82, 0.10], [2.04, 0.85], [2.26, 0.24], [2.46, 0.52], [2.68, 0.12],
        [2.86, 0.38], [3.08, 0], [3.2, 0],
      ],
      mouthForm: [
        [0, 0], [0.22, -0.35], [0.56, 0.25], [0.92, -0.20], [1.32, 0.35],
        [1.72, -0.40], [2.14, 0.20], [2.56, -0.25], [3.2, 0],
      ],
      angleY: [[0, 0], [0.45, -5], [0.95, 3], [1.45, -6], [2.05, 4], [2.65, -4], [3.2, 0]],
      angleX: [[0, 0], [0.6, 5], [1.5, -6], [2.35, 4], [3.2, 0]],
      angleZ: [[0, 0], [0.7, -4], [1.65, 5], [2.45, -3], [3.2, 0]],
      bodyAngleZ: [[0, 0], [0.8, 1.5], [1.8, -1.8], [2.6, 1.0], [3.2, 0]],
      browY: [[0, 0], [0.45, 0.25], [1.25, 0.05], [2.05, 0.35], [3.2, 0]],
    },
  },
  breeze: {
    id: 'breeze',
    label: 'そよ風',
    duration: 4.2,
    interp: 'smooth',
    tracks: {
      __wind: [[0, 0], [0.6, 0.85], [1.6, 0.72], [2.4, 0.95], [3.3, 0.45], [4.2, 0]],
      angleX: [[0, 0], [0.9, 7], [2.5, 9], [3.6, 3], [4.2, 0]],
      angleZ: [[0, 0], [0.9, -4.5], [2.5, -5.5], [3.6, -1.5], [4.2, 0]],
      bodyAngleZ: [[0, 0], [1.0, -2.0], [2.6, -2.5], [4.2, 0]],
      eyeLOpen: [[0, 1], [0.8, 0.82], [2.8, 0.82], [3.8, 1], [4.2, 1]],
      eyeROpen: [[0, 1], [0.8, 0.82], [2.8, 0.82], [3.8, 1], [4.2, 1]],
      breath: [[0, 0.1], [1.2, 0.85], [2.6, 0.6], [3.8, 0.1], [4.2, 0]],
    },
  },
  hop: {
    id: 'hop',
    label: 'ぴょん',
    duration: 1.05,
    interp: 'smooth',
    tracks: {
      // Anticipation crouch -> jump up (+95 px) -> soft landing crouch -> settle.
      bodyY: [[0, 0], [0.14, -22], [0.36, 95], [0.58, -16], [0.78, 8], [1.05, 0]],
      bodyAngleY: [[0, 0], [0.14, -3.5], [0.36, 4.5], [0.58, -4.0], [0.82, 1.0], [1.05, 0]],
      angleY: [[0, 0], [0.14, -5], [0.36, 9], [0.58, -6], [0.82, 2], [1.05, 0]],
      angleZ: [[0, 0], [0.36, 4], [0.62, -2], [1.05, 0]],
      armLiftL: [[0, 0], [0.14, 0], [0.36, 0.25], [0.62, 0.05], [1.05, 0]],
      armLiftR: [[0, 0], [0.14, 0], [0.36, 0.25], [0.62, 0.05], [1.05, 0]],
      eyeLSmile: [[0, 0], [0.22, 0.7], [0.62, 0.65], [0.95, 0], [1.05, 0]],
      eyeRSmile: [[0, 0], [0.22, 0.7], [0.62, 0.65], [0.95, 0], [1.05, 0]],
      browY: [[0, 0], [0.28, 0.45], [0.62, 0.2], [1.05, 0]],
      mouthForm: [[0, 0], [0.24, -0.45], [0.75, -0.3], [1.05, 0]],
    },
  },
};

/** Subtle idle variation clips for optional autonomous idle variety or manual preview trigger. */
export const IDLE_MOTIONS: Readonly<Record<string, MotionClip>> = {
  lookAround: {
    id: 'lookAround',
    label: 'きょろきょろ',
    duration: 4.8,
    idle: true,
    interp: 'smooth',
    tracks: {
      gazeX: [[0, 0], [0.3, -0.75], [1.4, -0.7], [1.8, 0.05], [2.15, 0.75], [3.3, 0.7], [3.7, 0], [4.8, 0]],
      gazeY: [[0, 0], [0.3, 0.15], [1.8, 0.2], [2.15, 0.1], [3.7, 0], [4.8, 0]],
      angleX: [[0, 0], [0.65, -14], [1.5, -12], [2.4, 14], [3.3, 12], [4.2, 0], [4.8, 0]],
      angleZ: [[0, 0], [0.7, 3.5], [1.8, 0], [2.5, -3.5], [4.2, 0], [4.8, 0]],
      bodyAngleX: [[0, 0], [0.9, -3], [2.6, 3], [4.3, 0], [4.8, 0]],
      browY: [[0, 0], [0.5, 0.2], [3.4, 0.2], [4.2, 0], [4.8, 0]],
    },
  },
  sway: {
    id: 'sway',
    label: 'ゆらゆら',
    duration: 5.6,
    idle: true,
    interp: 'smooth',
    tracks: {
      bodyAngleZ: [[0, 0], [1.3, 4.5], [2.8, -4.5], [4.3, 3.5], [5.6, 0]],
      weightShift: [[0, 0], [1.3, 0.45], [2.8, -0.45], [4.3, 0.35], [5.6, 0]],
      angleZ: [[0, 0], [1.45, -7], [2.95, 7], [4.45, -5.5], [5.6, 0]],
      angleX: [[0, 0], [1.45, 5], [2.95, -5], [4.45, 4], [5.6, 0]],
      gazeX: [[0, 0], [1.45, -0.25], [2.95, 0.25], [4.45, -0.2], [5.6, 0]],
    },
  },
  sigh: {
    id: 'sigh',
    label: 'ひと息',
    duration: 4.4,
    idle: true,
    interp: 'smooth',
    tracks: {
      breath: [[0, 0], [1.1, 1.0], [1.6, 0.95], [3.1, 0], [4.4, 0]],
      angleY: [[0, 0], [1.1, 6], [1.6, 6], [2.9, -6], [3.7, -4], [4.4, 0]],
      angleZ: [[0, 0], [1.1, -2], [2.9, 3.5], [4.4, 0]],
      bodyAngleY: [[0, 0], [1.1, 2.5], [2.9, -2.5], [4.4, 0]],
      eyeLOpen: [[0, 1], [1.4, 0.72], [2.9, 0.72], [3.9, 1], [4.4, 1]],
      eyeROpen: [[0, 1], [1.4, 0.72], [2.9, 0.72], [3.9, 1], [4.4, 1]],
    },
  },
};

export const ALL_MOTIONS: Readonly<Record<string, MotionClip>> = {
  ...MOTIONS,
  ...IDLE_MOTIONS,
};

/** Models that never hop, neither by button nor by click nor by cue: flandre's drawing ends at the thighs, a hop shows the cut (owner, 12/24). The clip itself stays. */
export const NO_HOP: readonly string[] = ['flandre'];

/** The motions a model offers: the list in the GUI and the names a speech cue may use. */
export function offeredMotions<T>(model: string, motions: Readonly<Record<string, T>>): Record<string, T> {
  return Object.fromEntries(Object.entries(motions).filter(([id]) => id !== 'hop' || !NO_HOP.includes(model)));
}
