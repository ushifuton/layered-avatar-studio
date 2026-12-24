// Packs a model's parts for the runtime: every `parts/<id>.png` is a full-canvas RGBA image
// (SPEC §2). Uploading 40+ full canvases to the GPU would cost ~1.3 GB, so each part is cropped
// to its opaque bounding box and written to `<model>/build/parts/<id>.png`, with the offsets,
// plus a coarse per-column alpha profile (top/bottom opaque edge) that the auto rig uses to fit
// eyelids and eye whites, in `<model>/build/manifest.json`.
// Outputs are regenerated only when a source part is newer than its packed copy.
import { PNG } from 'pngjs';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const PROFILE_COLUMNS = 24;
const PAD = 2;

export interface PackedPart {
  file: string;
  /** Crop rectangle in canvas pixels: [x, y, w, h]. */
  rect: [number, number, number, number];
  /** Opaque top / bottom edge (canvas y, alpha > 127) at PROFILE_COLUMNS evenly spaced canvas x; null where empty. */
  profile: { x: number[]; top: (number | null)[]; bottom: (number | null)[] };
  mtime: number;
}

export interface PackedManifest {
  model: string;
  canvas: { width: number; height: number };
  parts: Record<string, PackedPart>;
  missing: string[];
  base: string;
}

interface PartsJson {
  canvas: { source: string };
  parts: { id: string; zIndex: number | null; role: string }[];
}

/** Width and height from the PNG IHDR chunk, without decoding the image. */
function pngSize(path: string): { width: number; height: number } {
  const b = readFileSync(path).subarray(0, 24);
  if (b.toString('latin1', 12, 16) !== 'IHDR') throw new Error(`${path}: not a PNG`);
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
}

function cropPart(src: string, dst: string): Omit<PackedPart, 'file' | 'mtime'> & { width: number; height: number } {
  const im = PNG.sync.read(readFileSync(src));
  const { width: W, height: H, data } = im;
  let x0 = W, y0 = H, x1 = -1, y1 = -1;
  for (let y = 0; y < H; y++) {
    const row = y * W * 4;
    for (let x = 0; x < W; x++) {
      if (data[row + x * 4 + 3] > 0) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  if (x1 < 0) { x0 = 0; y0 = 0; x1 = 0; y1 = 0; }
  x0 = Math.max(0, x0 - PAD); y0 = Math.max(0, y0 - PAD);
  x1 = Math.min(W - 1, x1 + PAD); y1 = Math.min(H - 1, y1 + PAD);
  const w = x1 - x0 + 1, h = y1 - y0 + 1;
  const out = new PNG({ width: w, height: h });
  for (let y = 0; y < h; y++) {
    data.copy(out.data, y * w * 4, ((y0 + y) * W + x0) * 4, ((y0 + y) * W + x0 + w) * 4);
  }
  writeFileSync(dst, PNG.sync.write(out));

  const xs: number[] = [], top: (number | null)[] = [], bottom: (number | null)[] = [];
  const band = Math.max(1, Math.floor(w / PROFILE_COLUMNS / 2));
  for (let i = 0; i < PROFILE_COLUMNS; i++) {
    const cx = Math.round(x0 + (w - 1) * (i / (PROFILE_COLUMNS - 1)));
    let t: number | null = null, b: number | null = null;
    for (let y = y0; y <= y1; y++) {
      for (let x = Math.max(x0, cx - band); x <= Math.min(x1, cx + band); x++) {
        if (data[(y * W + x) * 4 + 3] > 127) {
          if (t === null) t = y;
          b = y;
          break;
        }
      }
    }
    xs.push(cx); top.push(t); bottom.push(b);
  }
  return { rect: [x0, y0, w, h], profile: { x: xs, top, bottom }, width: W, height: H };
}

/** Packs `modelDir` (e.g. models/tenshi) and returns the manifest. */
export function packModel(modelDir: string, log: (msg: string) => void = () => {}): PackedManifest {
  const spec = JSON.parse(readFileSync(join(modelDir, 'spec/parts.json'), 'utf8')) as PartsJson;
  const buildDir = join(modelDir, 'build');
  const outParts = join(buildDir, 'parts');
  mkdirSync(outParts, { recursive: true });
  const manifestPath = join(buildDir, 'manifest.json');
  const prev: PackedManifest | null = existsSync(manifestPath)
    ? JSON.parse(readFileSync(manifestPath, 'utf8')) : null;

  const basePath = join(modelDir, spec.canvas.source);
  const baseHeader = pngSize(basePath);
  const manifest: PackedManifest = {
    model: modelDir.replace(/\\/g, '/').split('/').pop() ?? '',
    canvas: { width: baseHeader.width, height: baseHeader.height },
    parts: {},
    missing: [],
    base: spec.canvas.source,
  };

  let packed = 0;
  for (const part of spec.parts) {
    if (part.zIndex === null) continue; // groups and reference images are not drawn
    const src = join(modelDir, 'parts', `${part.id}.png`);
    if (!existsSync(src)) { manifest.missing.push(part.id); continue; }
    const mtime = statSync(src).mtimeMs;
    const dst = join(outParts, `${part.id}.png`);
    const old = prev?.parts[part.id];
    if (old && old.mtime === mtime && existsSync(dst)) { manifest.parts[part.id] = old; continue; }
    const r = cropPart(src, dst);
    if (r.width !== manifest.canvas.width || r.height !== manifest.canvas.height) {
      throw new Error(`${part.id}: canvas ${r.width}x${r.height} differs from base ${manifest.canvas.width}x${manifest.canvas.height}`);
    }
    manifest.parts[part.id] = { file: `build/parts/${part.id}.png`, rect: r.rect, profile: r.profile, mtime };
    packed++;
  }
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 1));
  log(`packed ${packed} part(s), ${Object.keys(manifest.parts).length} ready, missing: ${manifest.missing.join(', ') || 'none'}`);
  return manifest;
}
