// E3 multi-segment pendulum physics (Live2D-style position-based rod chains).
// Driven by head/body input parameters; outputs per-segment normalized angles (<id>#1..#<n>,
// 1 = 45 deg) and tip deflection (<id>) in [-1, 1].
import { PARAM_BY_ID } from './params';

export type Stiffness = 'soft' | 'low' | 'mid' | 'high';

export interface ChainInput {
  param: string;
  weight: number;
  kind: 'x' | 'angle'; // x: root horizontal shift, angle: root orientation rotation
}

export interface ChainConfig {
  id: string;
  inputs: ChainInput[];
  segments: number; // 1..8 (parts.json rigHints.physics.segments)
  length: number; // total chain length in canvas px; segment length = length / segments
  stiffness: Stiffness;
  drag: number; // 0..1 (damping ratio = 0.15 + 0.6 * drag)
  windScale?: number; // multiplier on ambient wind force (default 1; 0 for internal body chains like chest)
}

export interface PhysicsSettings {
  intensity: number; // 0..2, default 1
  wind: number; // 0..1, default 0
}

export const TENSHI_CHAINS: ChainConfig[] = [
  {
    id: 'hairBack',
    inputs: [
      { param: 'angleZ', weight: 0.6, kind: 'angle' },
      { param: 'angleX', weight: 0.3, kind: 'x' },
      { param: 'bodyAngleZ', weight: 0.8, kind: 'angle' },
      { param: 'bodyAngleX', weight: 0.5, kind: 'x' },
    ],
    segments: 5,
    length: 1500,
    stiffness: 'low',
    drag: 0.3,
  },
  {
    id: 'hairSideL',
    inputs: [
      { param: 'angleZ', weight: 0.7, kind: 'angle' },
      { param: 'angleX', weight: 0.4, kind: 'x' },
      { param: 'bodyAngleZ', weight: 0.6, kind: 'angle' },
    ],
    segments: 4,
    length: 1000,
    stiffness: 'low',
    drag: 0.35,
  },
  {
    id: 'hairSideR',
    inputs: [
      { param: 'angleZ', weight: 0.7, kind: 'angle' },
      { param: 'angleX', weight: 0.4, kind: 'x' },
      { param: 'bodyAngleZ', weight: 0.6, kind: 'angle' },
    ],
    segments: 4,
    length: 1000,
    stiffness: 'low',
    drag: 0.35,
  },
  {
    id: 'hairFront',
    inputs: [
      { param: 'angleZ', weight: 0.5, kind: 'angle' },
      { param: 'angleX', weight: 0.3, kind: 'x' },
    ],
    segments: 2,
    length: 300,
    stiffness: 'mid',
    drag: 0.5,
  },
  {
    id: 'skirtSway',
    inputs: [
      { param: 'bodyAngleZ', weight: 1.0, kind: 'angle' },
      { param: 'bodyAngleX', weight: 0.6, kind: 'x' },
      { param: 'weightShift', weight: 0.5, kind: 'x' },
    ],
    segments: 3,
    length: 900,
    stiffness: 'mid',
    drag: 0.4,
  },
  {
    id: 'apronSway',
    inputs: [
      { param: 'bodyAngleZ', weight: 1.0, kind: 'angle' },
      { param: 'bodyAngleX', weight: 0.6, kind: 'x' },
      { param: 'weightShift', weight: 0.5, kind: 'x' },
    ],
    segments: 2,
    length: 700,
    stiffness: 'mid',
    drag: 0.45,
  },
  {
    id: 'bowSway',
    inputs: [
      { param: 'bodyAngleZ', weight: 0.6, kind: 'angle' },
      { param: 'angleZ', weight: 0.3, kind: 'angle' },
    ],
    segments: 2,
    length: 200,
    stiffness: 'mid',
    drag: 0.4,
  },
  {
    id: 'chest',
    inputs: [
      { param: 'bodyAngleY', weight: 0.7, kind: 'x' },
      { param: 'bodyAngleZ', weight: 0.5, kind: 'angle' },
      { param: 'bodyAngleX', weight: 0.4, kind: 'x' },
      { param: 'weightShift', weight: 0.4, kind: 'x' },
      { param: 'breath', weight: 0.25, kind: 'x' },
    ],
    segments: 1,
    length: 200,
    stiffness: 'high',
    drag: 0.45,
    windScale: 0,
  },
];

const STIFFNESS_HZ: Record<Stiffness, number> = { soft: 0.85, low: 1.2, mid: 2.0, high: 3.2 };
const STEP = 1 / 120;
const INV_STEP = 120;
const MAX_DT = 0.1;
const PBD_ITERS = 8;
const DEG2RAD = Math.PI / 180;
const NORM_45 = 4 / Math.PI; // 1.0 = 45 degrees
const ROOT_SHIFT_PX = 150; // horizontal root shift at full x-input range (5-2-fix spec)

interface ResolvedInput {
  param: string;
  scale: number; // for 'x': (weight * ROOT_SHIFT_PX) / halfRange; for 'angle': weight * DEG2RAD
  isAngle: boolean;
}

interface ChainState {
  config: ChainConfig;
  inputs: ResolvedInput[];
  n: number;
  segLen: number;
  g: number;
  damp: number;
  windScale: number;
  phase: number;
  segKeys: string[];
  x: Float64Array;
  y: Float64Array;
  vx: Float64Array;
  vy: Float64Array;
  px: Float64Array;
  py: Float64Array;
  prevAngle: Float64Array; // segment angles before the last substep (carryOver)
}

function halfRange(param: string): number {
  const d = PARAM_BY_ID.get(param);
  if (!d) return 1;
  return Math.max(Math.abs(d.min), Math.abs(d.max)) || 1;
}

/** Slowly varying wind modulation composed of 0.2..0.6 Hz sinusoids. */
function windWave(t: number, phase: number): number {
  return (
    0.45 * Math.sin(2 * Math.PI * 0.23 * t + phase) +
    0.35 * Math.sin(2 * Math.PI * 0.41 * t + phase * 1.7 + 1.1) +
    0.2 * Math.sin(2 * Math.PI * 0.57 * t + phase * 2.3 + 2.4)
  );
}

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

export class PhysicsRig {
  settings: PhysicsSettings;
  private readonly states: ChainState[];
  private readonly out: Record<string, number> = {};
  /**
   * Carry the outputs on by the time left over after the last 1/120 s substep. Without it, displays
   * faster than 120 Hz get frames with no substep at all, and hair / skirt stop and go. The simulation
   * itself is unchanged, and at 30 / 60 / 120 fps (nothing left over) so are the outputs. Off by default.
   */
  carryOver = false;
  private acc = 0;
  private time = 0;

  constructor(chains: ChainConfig[], settings?: Partial<PhysicsSettings>) {
    this.settings = {
      intensity: settings?.intensity ?? 1,
      wind: settings?.wind ?? 0,
    };
    this.states = chains.map((config, idx) => {
      const n = Math.max(1, Math.min(8, Math.round(config.segments)));
      const length = Math.max(1, config.length);
      const segLen = length / n;
      const f0 = STIFFNESS_HZ[config.stiffness];
      const w0 = 2 * Math.PI * f0;
      const drag = clamp(config.drag, 0, 1);
      const zeta = 0.15 + 0.6 * drag;
      const g = w0 * w0 * length;
      const damp = Math.exp(-2 * zeta * w0 * STEP);
      const inputs: ResolvedInput[] = config.inputs.map(inp =>
        inp.kind === 'angle'
          ? { param: inp.param, scale: inp.weight * DEG2RAD, isAngle: true }
          : { param: inp.param, scale: (inp.weight * ROOT_SHIFT_PX) / halfRange(inp.param), isAngle: false },
      );
      const segKeys = Array.from({ length: n }, (_, k) => `${config.id}#${k + 1}`);
      return {
        config,
        inputs,
        n,
        segLen,
        g,
        damp,
        windScale: config.windScale ?? 1,
        phase: idx * 1.37,
        segKeys,
        x: new Float64Array(n + 1),
        y: new Float64Array(n + 1),
        vx: new Float64Array(n + 1),
        vy: new Float64Array(n + 1),
        px: new Float64Array(n + 1),
        py: new Float64Array(n + 1),
        prevAngle: new Float64Array(n + 1),
      };
    });
    this.reset();
  }

  reset(): void {
    this.acc = 0;
    this.time = 0;
    for (const s of this.states) {
      for (let k = 0; k <= s.n; k++) {
        s.x[k] = 0;
        s.y[k] = k * s.segLen;
        s.vx[k] = 0;
        s.vy[k] = 0;
        s.px[k] = 0;
        s.py[k] = k * s.segLen;
        s.prevAngle[k] = 0;
      }
      this.out[s.config.id] = 0;
      for (const key of s.segKeys) this.out[key] = 0;
    }
  }

  private substep(params: Record<string, number>, wind: number): void {
    this.time += STEP;
    const t = this.time;
    for (const s of this.states) {
      const { inputs, n, segLen, g, damp, x, y, vx, vy, px, py } = s;
      let rootX = 0;
      let rootAngle = 0;
      for (let i = 0; i < inputs.length; i++) {
        const inp = inputs[i];
        const raw = params[inp.param];
        if (!raw) continue;
        if (inp.isAngle) rootAngle += raw * inp.scale;
        else rootX += raw * inp.scale;
      }

      // Gravity in root-local space (rotates opposite to root tilt so hair droops toward vertical).
      const gx = g * Math.sin(rootAngle);
      const gy = g * Math.cos(rootAngle);
      const wBase = wind > 0 && s.windScale > 0 ? wind * s.windScale * g * 0.22 * (0.35 + windWave(t, s.phase)) : 0;

      // Semi-implicit Euler prediction with exponential velocity damping.
      for (let k = 1; k <= n; k++) {
        px[k] = x[k];
        py[k] = y[k];
        const wx = wBase !== 0 ? wBase * (0.25 + 0.75 * (k / n)) : 0;
        vx[k] = vx[k] * damp + (gx + wx) * STEP;
        vy[k] = vy[k] * damp + gy * STEP;
        x[k] = px[k] + vx[k] * STEP;
        y[k] = py[k] + vy[k] * STEP;
      }

      // Pin root particle and solve bidirectional distance constraints (equal mass per particle).
      x[0] = rootX;
      y[0] = 0;
      for (let it = 0; it < PBD_ITERS; it++) {
        for (let k = 1; k <= n; k++) {
          const dx = x[k] - x[k - 1];
          const dy = y[k] - y[k - 1];
          const d = Math.hypot(dx, dy);
          if (d < 1e-9) {
            x[k] = x[k - 1];
            y[k] = y[k - 1] + segLen;
            continue;
          }
          const diff = (d - segLen) / d;
          if (k === 1) {
            x[1] -= dx * diff;
            y[1] -= dy * diff;
          } else {
            const half = diff * 0.5;
            x[k - 1] += dx * half;
            y[k - 1] += dy * half;
            x[k] -= dx * half;
            y[k] -= dy * half;
          }
        }
      }

      // Derive constrained velocities (PBD).
      for (let k = 1; k <= n; k++) {
        vx[k] = (x[k] - px[k]) * INV_STEP;
        vy[k] = (y[k] - py[k]) * INV_STEP;
      }
    }
  }

  private writeOutputs(): void {
    const intensity = clamp(Number.isFinite(this.settings.intensity) ? this.settings.intensity : 1, 0, 2);
    const ahead = this.carryOver && this.acc > 1e-9 ? this.acc / STEP : 0;
    for (const s of this.states) {
      const { n, x, y, segKeys, prevAngle } = s;
      if (intensity === 0) {
        for (let k = 0; k < n; k++) this.out[segKeys[k]] = 0;
        this.out[s.config.id] = 0;
        continue;
      }
      let last = 0;
      for (let k = 1; k <= n; k++) {
        let angle = Math.atan2(x[k] - x[k - 1], y[k] - y[k - 1]);
        if (ahead > 0) angle += (angle - prevAngle[k]) * ahead;
        const v = clamp(angle * NORM_45 * intensity, -1, 1);
        this.out[segKeys[k - 1]] = v;
        last = v;
      }
      this.out[s.config.id] = last;
    }
  }

  step(dt: number, params: Record<string, number>): Record<string, number> {
    const clampedDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, MAX_DT) : 0;
    const wind = clamp(Number.isFinite(this.settings.wind) ? this.settings.wind : 0, 0, 1);
    this.acc += clampedDt;
    while (this.acc >= STEP - 1e-12) {
      if (this.carryOver) {
        for (const { n, x, y, prevAngle } of this.states) for (let k = 1; k <= n; k++) prevAngle[k] = Math.atan2(x[k] - x[k - 1], y[k] - y[k - 1]);
      }
      this.substep(params, wind);
      this.acc -= STEP;
    }
    if (this.acc < 0) this.acc = 0;
    this.writeOutputs();
    return { ...this.out };
  }
}
