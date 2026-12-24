// Evaluates a LayeredRig for one set of parameters: deformer states, then every part's mesh
// vertices in canvas pixels, plus its opacity.
import type { Deformer, LayeredRig, RigPart, RotationDeformer, WarpDeformer } from './rig-types';
import type { Params } from './params';
import { accumulateOffsets, blendScalar } from './keyform';

// `identity`: the deformer does not move anything at these params (all offsets zero / no angle,
// shift or scale), so the per-vertex pass can skip it. With dense meshes (E1, ~22k vertices) most
// deformers are idle most of the time and this halves the evaluation cost.
interface WarpState { d: WarpDeformer; grid: Float32Array; identity: boolean }
interface RotState { d: RotationDeformer; angle: number; dx: number; dy: number; scale: number; identity: boolean }
type State = WarpState | RotState;

export interface PartFrame {
  part: RigPart;
  /** x, y per vertex (row-major grid), canvas pixels. */
  positions: Float32Array;
  opacity: number;
}

const smooth = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

export function meshRest(part: RigPart): Float32Array {
  const { cols, rows } = part.mesh;
  const [x, y, w, h] = part.rect;
  const out = new Float32Array((cols + 1) * (rows + 1) * 2);
  let k = 0;
  for (let j = 0; j <= rows; j++) for (let i = 0; i <= cols; i++) {
    out[k++] = x + (w * i) / cols;
    out[k++] = y + (h * j) / rows;
  }
  return out;
}

export function warpRest(d: WarpDeformer): Float32Array {
  const [x, y, w, h] = d.rect;
  const out = new Float32Array((d.cols + 1) * (d.rows + 1) * 2);
  let k = 0;
  for (let j = 0; j <= d.rows; j++) for (let i = 0; i <= d.cols; i++) {
    out[k++] = x + (w * i) / d.cols;
    out[k++] = y + (h * j) / d.rows;
  }
  return out;
}

export class RigEvaluator {
  private readonly byId = new Map<string, Deformer>();
  private readonly states = new Map<string, State>();
  private readonly rests = new Map<string, Float32Array>();
  private readonly warpGrids = new Map<string, Float32Array>();
  private readonly warpOffs = new Map<string, Float32Array>();
  private readonly meshRests = new Map<string, Float32Array>();
  /** Deformer chain (innermost first) per deformer id. */
  private readonly chains = new Map<string, Deformer[]>();

  constructor(readonly rig: LayeredRig) {
    for (const d of rig.deformers) this.byId.set(d.id, d);
    for (const d of rig.deformers) {
      if (d.type === 'warp') {
        const rest = warpRest(d);
        this.rests.set(d.id, rest);
        this.warpGrids.set(d.id, new Float32Array(rest.length));
        this.warpOffs.set(d.id, new Float32Array(rest.length));
      }
      const chain: Deformer[] = [];
      for (let c: Deformer | undefined = d; c; c = c.parent ? this.byId.get(c.parent) : undefined) {
        chain.push(c);
        if (chain.length > 64) throw new Error(`deformer cycle at ${d.id}`);
      }
      this.chains.set(d.id, chain);
    }
    for (const p of rig.parts) this.meshRests.set(p.id, meshRest(p));
  }

  private update(params: Params): void {
    for (const d of this.rig.deformers) {
      if (d.type === 'warp') {
        const rest = this.rests.get(d.id)!;
        const grid = this.warpGrids.get(d.id)!;
        const off = this.warpOffs.get(d.id)!;
        off.fill(0);
        accumulateOffsets(d.keyforms, params, off);
        let moved = false;
        for (let i = 0; i < grid.length; i++) {
          const o = off[i];
          if (o !== 0) moved = true;
          grid[i] = rest[i] + o;
        }
        this.states.set(d.id, { d, grid, identity: !moved });
      } else {
        const angle = blendScalar(d.keyforms, params, f => f.angle, 'add', 0);
        const dx = blendScalar(d.keyforms, params, f => f.dx, 'add', 0);
        const dy = blendScalar(d.keyforms, params, f => f.dy, 'add', 0);
        const scale = blendScalar(d.keyforms, params, f => f.scale, 'mul', 1);
        this.states.set(d.id, { d, angle, dx, dy, scale, identity: angle === 0 && dx === 0 && dy === 0 && scale === 1 });
      }
    }
  }

  /** Maps the point (x, y) in place through one deformer. */
  private apply(s: State, pt: Float32Array, k: number): void {
    const x = pt[k], y = pt[k + 1];
    if ('grid' in s) {
      const d = s.d;
      const [rx, ry, rw, rh] = d.rect;
      const u = ((x - rx) / rw) * d.cols, v = ((y - ry) / rh) * d.rows;
      const i = Math.min(d.cols - 1, Math.max(0, Math.floor(u)));
      const j = Math.min(d.rows - 1, Math.max(0, Math.floor(v)));
      const fu = u - i, fv = v - j; // may leave [0, 1] outside the rect: linear extrapolation
      const g = s.grid, w = d.cols + 1;
      const a = (j * w + i) * 2, b = a + 2, c = a + w * 2, e = c + 2;
      pt[k] = (g[a] * (1 - fu) + g[b] * fu) * (1 - fv) + (g[c] * (1 - fu) + g[e] * fu) * fv;
      pt[k + 1] = (g[a + 1] * (1 - fu) + g[b + 1] * fu) * (1 - fv) + (g[c + 1] * (1 - fu) + g[e + 1] * fu) * fv;
    } else {
      const d = s.d;
      let wgt = 1;
      if (d.falloff) {
        const f = d.falloff, p = f.axis === 'x' ? x : y;
        wgt = 1 - (1 - f.min) * smooth((p - f.from) / (f.to - f.from));
      }
      if (wgt === 0) return;
      const a = (s.angle * wgt * Math.PI) / 180;
      const sc = 1 + (s.scale - 1) * wgt;
      const cos = Math.cos(a) * sc, sin = Math.sin(a) * sc;
      const ox = x - d.pivot[0], oy = y - d.pivot[1];
      pt[k] = d.pivot[0] + ox * cos - oy * sin + s.dx * wgt;
      pt[k + 1] = d.pivot[1] + ox * sin + oy * cos + s.dy * wgt;
    }
  }

  /** `apply` for every point of `pt`, with the per-deformer constants hoisted (hot path). */
  private applyAll(s: State, pt: Float32Array): void {
    const n = pt.length;
    if ('grid' in s) {
      const d = s.d, g = s.grid, w = d.cols + 1, cols = d.cols, rows = d.rows;
      const rx = d.rect[0], ry = d.rect[1], su = cols / d.rect[2], sv = rows / d.rect[3];
      for (let k = 0; k < n; k += 2) {
        const u = (pt[k] - rx) * su, v = (pt[k + 1] - ry) * sv;
        let i = Math.floor(u), j = Math.floor(v);
        if (i < 0) i = 0; else if (i > cols - 1) i = cols - 1;
        if (j < 0) j = 0; else if (j > rows - 1) j = rows - 1;
        const fu = u - i, fv = v - j, gu = 1 - fu, gv = 1 - fv;
        const a = (j * w + i) * 2, b = a + 2, c = a + w * 2, e = c + 2;
        pt[k] = (g[a] * gu + g[b] * fu) * gv + (g[c] * gu + g[e] * fu) * fv;
        pt[k + 1] = (g[a + 1] * gu + g[b + 1] * fu) * gv + (g[c + 1] * gu + g[e + 1] * fu) * fv;
      }
      return;
    }
    const d = s.d;
    const px = d.pivot[0], py = d.pivot[1], dx = s.dx, dy = s.dy;
    const angRad = (s.angle * Math.PI) / 180;
    const dScale = s.scale - 1;
    if (d.falloff) {
      const f = d.falloff;
      const useX = f.axis === 'x';
      const from = f.from, invSpan = 1 / (f.to - f.from), oneMinusMin = 1 - f.min, minW = f.min;
      const cos1 = Math.cos(angRad) * s.scale, sin1 = Math.sin(angRad) * s.scale;
      const aMin = angRad * minW, scMin = 1 + dScale * minW;
      const cosMin = Math.cos(aMin) * scMin, sinMin = Math.sin(aMin) * scMin;
      const dxMin = dx * minW, dyMin = dy * minW;
      for (let k = 0; k < n; k += 2) {
        const x = pt[k], y = pt[k + 1];
        const t = ((useX ? x : y) - from) * invSpan;
        if (t <= 0) {
          const ox = x - px, oy = y - py;
          pt[k] = px + ox * cos1 - oy * sin1 + dx;
          pt[k + 1] = py + ox * sin1 + oy * cos1 + dy;
        } else if (t >= 1) {
          if (minW === 0) continue;
          const ox = x - px, oy = y - py;
          pt[k] = px + ox * cosMin - oy * sinMin + dxMin;
          pt[k + 1] = py + ox * sinMin + oy * cosMin + dyMin;
        } else {
          const wgt = 1 - oneMinusMin * (t * t * (3 - 2 * t));
          if (wgt === 0) continue;
          const a = angRad * wgt, sc = 1 + dScale * wgt;
          const cos = Math.cos(a) * sc, sin = Math.sin(a) * sc;
          const ox = x - px, oy = y - py;
          pt[k] = px + ox * cos - oy * sin + dx * wgt;
          pt[k + 1] = py + ox * sin + oy * cos + dy * wgt;
        }
      }
      return;
    }
    const cos = Math.cos(angRad) * s.scale, sin = Math.sin(angRad) * s.scale;
    for (let k = 0; k < n; k += 2) {
      const ox = pt[k] - px, oy = pt[k + 1] - py;
      pt[k] = px + ox * cos - oy * sin + dx;
      pt[k + 1] = py + ox * sin + oy * cos + dy;
    }
  }

  /** Maps a single rest-space point through a deformer chain (for tools and tests). */
  mapPoint(deformerId: string | null, x: number, y: number): [number, number] {
    const pt = new Float32Array([x, y]);
    if (deformerId) for (const d of this.chains.get(deformerId) ?? []) this.apply(this.states.get(d.id)!, pt, 0);
    return [pt[0], pt[1]];
  }

  evaluate(params: Params): PartFrame[] {
    this.update(params);
    const frames: PartFrame[] = [];
    for (const part of this.rig.parts) {
      const rest = this.meshRests.get(part.id)!;
      const positions = new Float32Array(rest.length);
      accumulateOffsets(part.keyforms, params, positions);
      for (let i = 0; i < positions.length; i++) positions[i] += rest[i];
      const chain = part.deformer ? this.chains.get(part.deformer) ?? [] : [];
      for (const d of chain) {
        const s = this.states.get(d.id)!;
        if (s.identity) continue;
        this.applyAll(s, positions);
      }
      const opacity = (part.opacity ?? 1) * blendScalar(part.keyforms, params, f => f.opacity, 'mul', 1);
      frames.push({ part, positions, opacity });
    }
    return frames;
  }
}
