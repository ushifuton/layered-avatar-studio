// Stage 5-4 (E6, Task C): 2D canvas wireframe overlay drawn cleanly on top of the WebGL2 stage.
// Uses the exact same view-to-viewport projection as LayeredRenderer so lines never drift at any
// zoom, pan, or head/body deformation (C1–C3).
import type { PartFrame } from '../engine/deform';
import type { LayeredRig } from '../engine/rig-types';

export type ViewRect = readonly [number, number, number, number]; // [x, y, w, h] in canvas px

export interface MeshOverlayOptions {
  view: ViewRect;
  hidden?: ReadonlySet<string>;
  selectedId?: string | null;
  dpr?: number;
}

/**
 * Maps a canvas-space vertex (x, y) to viewport pixel coordinates.
 * Algebraically identical to LayeredRenderer's vertex shader (gl_Position -> viewport).
 */
export function canvasToViewport(
  x: number,
  y: number,
  view: ViewRect,
  viewportW: number,
  viewportH: number,
): [number, number] {
  return [
    ((x - view[0]) / view[2]) * viewportW,
    ((y - view[1]) / view[3]) * viewportH,
  ];
}

/** Returns the deformer parent chain (innermost -> root) for display in the parts panel. */
export function deformerChainOf(rig: LayeredRig, deformerId: string | null): string[] {
  if (!deformerId) return [];
  const byId = new Map(rig.deformers.map(d => [d.id, d]));
  const chain: string[] = [];
  let cur = byId.get(deformerId);
  while (cur && chain.length < 32) {
    chain.push(cur.id);
    cur = cur.parent ? byId.get(cur.parent) : undefined;
  }
  return chain;
}

const ctxCache = new WeakMap<HTMLCanvasElement, CanvasRenderingContext2D>();

function getCtx(canvas: HTMLCanvasElement): CanvasRenderingContext2D | null {
  let ctx = ctxCache.get(canvas);
  if (!ctx) {
    ctx = canvas.getContext('2d') ?? undefined;
    if (ctx) ctxCache.set(canvas, ctx);
  }
  return ctx ?? null;
}

function boundsIfVisible(
  pos: Float32Array,
  vx0: number,
  vy0: number,
  vx1: number,
  vy1: number,
): [number, number] | null {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let k = 0; k < pos.length; k += 2) {
    const x = pos[k], y = pos[k + 1];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  if (maxX < vx0 || minX > vx1 || maxY < vy0 || minY > vy1) return null;
  return [maxX - minX, maxY - minY];
}

function traceGrid(
  ctx: CanvasRenderingContext2D,
  pos: Float32Array,
  cols: number,
  rows: number,
  vx0: number,
  vy0: number,
  sx: number,
  sy: number,
  colStep = 1,
  rowStep = 1,
): void {
  const stride = cols + 1;
  // Horizontal grid lines (always include first and last row)
  for (let j = 0; ; j += rowStep) {
    if (j > rows) j = rows;
    const rowOff = j * stride * 2;
    ctx.moveTo((pos[rowOff] - vx0) * sx, (pos[rowOff + 1] - vy0) * sy);
    for (let i = colStep; i < cols; i += colStep) {
      const k = rowOff + i * 2;
      ctx.lineTo((pos[k] - vx0) * sx, (pos[k + 1] - vy0) * sy);
    }
    const lastK = rowOff + cols * 2;
    ctx.lineTo((pos[lastK] - vx0) * sx, (pos[lastK + 1] - vy0) * sy);
    if (j === rows) break;
  }
  // Vertical grid lines (always include first and last col)
  for (let i = 0; ; i += colStep) {
    if (i > cols) i = cols;
    const colOff = i * 2;
    ctx.moveTo((pos[colOff] - vx0) * sx, (pos[colOff + 1] - vy0) * sy);
    for (let j = rowStep; j < rows; j += rowStep) {
      const k = (j * stride + i) * 2;
      ctx.lineTo((pos[k] - vx0) * sx, (pos[k + 1] - vy0) * sy);
    }
    const lastK = (rows * stride + i) * 2;
    ctx.lineTo((pos[lastK] - vx0) * sx, (pos[lastK + 1] - vy0) * sy);
    if (i === cols) break;
  }
}

function traceBorder(
  ctx: CanvasRenderingContext2D,
  pos: Float32Array,
  cols: number,
  rows: number,
  vx0: number,
  vy0: number,
  sx: number,
  sy: number,
): void {
  const stride = cols + 1;
  ctx.moveTo((pos[0] - vx0) * sx, (pos[1] - vy0) * sy);
  for (let i = 1; i <= cols; i++) {
    const k = i * 2;
    ctx.lineTo((pos[k] - vx0) * sx, (pos[k + 1] - vy0) * sy);
  }
  for (let j = 1; j <= rows; j++) {
    const k = (j * stride + cols) * 2;
    ctx.lineTo((pos[k] - vx0) * sx, (pos[k + 1] - vy0) * sy);
  }
  for (let i = cols - 1; i >= 0; i--) {
    const k = (rows * stride + i) * 2;
    ctx.lineTo((pos[k] - vx0) * sx, (pos[k + 1] - vy0) * sy);
  }
  for (let j = rows - 1; j >= 0; j--) {
    const k = (j * stride) * 2;
    ctx.lineTo((pos[k] - vx0) * sx, (pos[k + 1] - vy0) * sy);
  }
}

/** Clears the 2D overlay canvas without disturbing the WebGL2 canvas underneath. */
export function clearMeshOverlay(canvas: HTMLCanvasElement): void {
  const ctx = getCtx(canvas);
  if (!ctx) return;
  if (canvas.width > 0 && canvas.height > 0) ctx.clearRect(0, 0, canvas.width, canvas.height);
}

/** Draws deformed part grids onto the 2D overlay canvas. Returns number of parts drawn. */
export function drawMeshOverlay(
  canvas: HTMLCanvasElement,
  frames: readonly PartFrame[],
  opt: MeshOverlayOptions,
): number {
  const ctx = getCtx(canvas);
  if (!ctx) return 0;
  const dpr = opt.dpr ?? (window.devicePixelRatio || 1);
  const w = Math.round(canvas.clientWidth * dpr);
  const h = Math.round(canvas.clientHeight * dpr);
  if (w <= 0 || h <= 0) return 0;
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  ctx.clearRect(0, 0, w, h);

  const [vx0, vy0, vw, vh] = opt.view;
  if (vw <= 0 || vh <= 0) return 0;
  const vx1 = vx0 + vw;
  const vy1 = vy0 + vh;
  const sx = w / vw;
  const sy = h / vh;
  const hidden = opt.hidden;
  const selectedId = opt.selectedId ?? null;
  const minCellPx = 16 * dpr;

  let drawn = 0;
  let selectedFrame: PartFrame | null = null;

  // Batch all unselected visible meshes in one stroke for minimal overhead (C3).
  // Sub-dense unselected grids stride cleanly so tiny parts don't smear into solid blocks.
  ctx.beginPath();
  for (let idx = 0; idx < frames.length; idx++) {
    const f = frames[idx];
    const id = f.part.id;
    if (id === selectedId) {
      if (!hidden?.has(id)) selectedFrame = f;
      continue;
    }
    if (hidden?.has(id) || f.part.visible === false || f.opacity <= 0.001) continue;
    const span = boundsIfVisible(f.positions, vx0, vy0, vx1, vy1);
    if (!span) continue;
    const { cols, rows } = f.part.mesh;
    const cellW = (span[0] * sx) / cols;
    const cellH = (span[1] * sy) / rows;
    const colStep = cellW > 0 && cellW < minCellPx ? Math.min(cols, Math.ceil(minCellPx / cellW)) : 1;
    const rowStep = cellH > 0 && cellH < minCellPx ? Math.min(rows, Math.ceil(minCellPx / cellH)) : 1;
    traceGrid(ctx, f.positions, cols, rows, vx0, vy0, sx, sy, colStep, rowStep);
    drawn++;
  }
  if (drawn > 0) {
    ctx.strokeStyle = 'rgba(105, 210, 255, 0.34)';
    ctx.lineWidth = Math.max(0.75, 0.75 * dpr);
    ctx.stroke();
  }

  // Draw the selected part at full 1:1 grid density in high-contrast amber/orange on top.
  if (selectedFrame && boundsIfVisible(selectedFrame.positions, vx0, vy0, vx1, vy1)) {
    const { cols, rows } = selectedFrame.part.mesh;
    ctx.beginPath();
    traceGrid(ctx, selectedFrame.positions, cols, rows, vx0, vy0, sx, sy, 1, 1);
    ctx.strokeStyle = 'rgba(255, 205, 65, 0.90)';
    ctx.lineWidth = Math.max(1.0, 1.1 * dpr);
    ctx.stroke();

    ctx.beginPath();
    traceBorder(ctx, selectedFrame.positions, cols, rows, vx0, vy0, sx, sy);
    ctx.strokeStyle = 'rgba(255, 110, 50, 0.98)';
    ctx.lineWidth = Math.max(1.5, 1.8 * dpr);
    ctx.stroke();
    drawn++;
  }

  return drawn;
}
