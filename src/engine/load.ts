// Loads a packed model from the dev server. Uses models/<name>/rig.layered.json when present
// (stage 5-5), and falls back to buildAutoRig when absent or when custom options / forceAuto are given.
import type { PackedManifest } from '../server/pack-model';
import { buildAutoRig, type AutoRigOptions, type PartsSpec } from './autorig';
import { checkRigFreshness, createPortableRig, parseRig, type RigStaleReport } from './rig-io';
import type { LayeredRig } from './rig-types';

export type RigSource = 'file' | 'auto' | 'imported' | 'tuned' | 'stale-fallback';

export interface LoadedModel {
  name: string;
  manifest: PackedManifest;
  spec: PartsSpec;
  rig: LayeredRig;
  rigSource: RigSource;
  /** Set only when rig.layered.json was rejected as stale (rigSource === 'stale-fallback'). */
  staleReport?: RigStaleReport;
  images: Map<string, ImageBitmap>;
  baseUrl: string;
}

/**
 * Chooses the rig: the rig.layered.json content (ileRaw, null when absent / not wanted) when it is
 * fresh against the manifest, otherwise the auto rig. A stale file is never used (6-A).
 */
export function selectRig(
  fileRaw: unknown | null, spec: PartsSpec, manifest: PackedManifest, opt?: Partial<AutoRigOptions>,
): { rig: LayeredRig; rigSource: RigSource; staleReport?: RigStaleReport } {
  let staleReport: RigStaleReport | undefined;
  if (fileRaw !== null) {
    const fileRig = parseRig(fileRaw);
    const report = checkRigFreshness(fileRig, manifest);
    if (!report.stale) return { rig: fileRig, rigSource: 'file' };
    staleReport = report;
  }
  return {
    rig: createPortableRig(buildAutoRig(spec, manifest, opt)),
    rigSource: staleReport ? 'stale-fallback' : 'auto',
    staleReport,
  };
}

export async function loadModel(
  name: string,
  opt?: Partial<AutoRigOptions>,
  onProgress?: (done: number, total: number) => void,
  opts?: { forceAuto?: boolean },
): Promise<LoadedModel> {
  const root = `/models/${name}`;
  const [manifest, spec] = await Promise.all([
    fetch(`${root}/build/manifest.json`).then(r => { if (!r.ok) throw new Error(`manifest: ${r.status}`); return r.json() as Promise<PackedManifest>; }),
    fetch(`${root}/spec/parts.json`).then(r => r.json() as Promise<PartsSpec>),
  ]);

  let fileRaw: unknown = null;
  if (!opts?.forceAuto && opt === undefined) {
    const rigRes = await fetch(`${root}/rig.layered.json`, { cache: 'no-cache' });
    if (rigRes.ok) fileRaw = await rigRes.json();
    else if (rigRes.status !== 404) throw new Error(`rig.layered.json: ${rigRes.status}`);
  }
  const { rig, rigSource, staleReport } = selectRig(fileRaw, spec, manifest, opt);
  if (staleReport) {
    console.warn(`[rig] ${root}/rig.layered.json is stale; using auto rig instead. ${staleReport.reasons.join(' | ')}`);
  }

  const images = new Map<string, ImageBitmap>();
  let done = 0;
  await Promise.all(rig.parts.map(async p => {
    const v = manifest.parts[p.id]?.mtime ?? 0;
    const blob = await fetch(`${root}/${p.file}?v=${v}`).then(r => {
      if (!r.ok) throw new Error(`${p.file}: ${r.status}`);
      return r.blob();
    });
    images.set(p.id, await createImageBitmap(blob, { premultiplyAlpha: 'premultiply', colorSpaceConversion: 'none' }));
    onProgress?.(++done, rig.parts.length);
  }));
  return { name, manifest, spec, rig, rigSource, staleReport, images, baseUrl: `${root}/${manifest.base}` };
}
