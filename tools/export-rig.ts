// Stage 5-5 CLI tool: exports a model's portable rig.layered.json (v1).
// The dev server is strictly read-only (5-agy-handoff.md §3), so writing models/<name>/rig.layered.json
// is performed through this tool.
//
// Usage:
//   npm run export-rig -- models/tenshi
//   npm run export-rig -- models/tenshi --options tuned.json
//   npm run export-rig -- models/tenshi --from downloaded-rig.layered.json [--rebuild]
//   npm run export-rig -- models/tenshi --out path/to/out.json [--pretty]
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Allow importing src/engine/*.ts modules (which use extensionless relative imports for Vite/TS)
// directly under Node's --experimental-strip-types without modifying engine import specifiers.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      (specifier.startsWith('./') || specifier.startsWith('../')) &&
      !/\.[a-z0-9]+$/i.test(specifier) &&
      context.parentURL
    ) {
      const candidate = resolve(dirname(fileURLToPath(context.parentURL)), `${specifier}.ts`);
      if (existsSync(candidate)) {
        return { url: pathToFileURL(candidate).href, shortCircuit: true };
      }
    }
    return nextResolve(specifier, context);
  },
});

const { packModel } = await import('../src/server/pack-model.ts');
const { buildAutoRig, mergeAutoRigOptions } = await import('../src/engine/autorig.ts');
const { createPortableRig, parseRig, serializeRig, summarizeRig } = await import('../src/engine/rig-io.ts');

import type { PartsSpec } from '../src/engine/autorig.ts';
import type { AutoRigOptions, LayeredRig } from '../src/engine/rig-types.ts';
import type { PackedManifest } from '../src/server/pack-model.ts';

function parseArgs(argv: string[]) {
  let modelDir = 'models/tenshi';
  let outPath: string | null = null;
  let optionsPath: string | null = null;
  let fromPath: string | null = null;
  let rebuild = false;
  let pretty = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--out' && argv[i + 1]) outPath = argv[++i];
    else if (a === '--options' && argv[i + 1]) optionsPath = argv[++i];
    else if (a === '--from' && argv[i + 1]) fromPath = argv[++i];
    else if (a === '--rebuild') rebuild = true;
    else if (a === '--pretty') pretty = true;
    else if (!a.startsWith('--')) modelDir = a;
  }
  return { modelDir, outPath, optionsPath, fromPath, rebuild, pretty };
}

const args = parseArgs(process.argv.slice(2));
const modelDir = resolve(args.modelDir);
const outPath = args.outPath ? resolve(args.outPath) : join(modelDir, 'rig.layered.json');

let rig: LayeredRig;

if (args.fromPath && !args.rebuild) {
  const srcText = readFileSync(resolve(args.fromPath), 'utf8');
  rig = createPortableRig(parseRig(srcText));
} else {
  const specPath = join(modelDir, 'spec/parts.json');
  const manPath = join(modelDir, 'build/manifest.json');
  if (!existsSync(specPath)) throw new Error(`Missing parts spec: ${specPath}`);
  const manifest: PackedManifest = existsSync(manPath)
    ? (JSON.parse(readFileSync(manPath, 'utf8')) as PackedManifest)
    : packModel(modelDir, console.log);
  const spec = JSON.parse(readFileSync(specPath, 'utf8')) as PartsSpec;

  let optPatch: Partial<AutoRigOptions> | undefined;
  let extras: Partial<Pick<LayeredRig, 'physics' | 'expressions' | 'motions' | 'parameters'>> = {};

  if (args.fromPath) {
    const imported = parseRig(readFileSync(resolve(args.fromPath), 'utf8'));
    optPatch = imported.autoRigOptions;
    extras = {
      physics: imported.physics,
      expressions: imported.expressions,
      motions: imported.motions,
      parameters: imported.parameters,
    };
  }
  if (args.optionsPath) {
    const raw = JSON.parse(readFileSync(resolve(args.optionsPath), 'utf8')) as Record<string, unknown>;
    const candidate = (raw.autoRigOptions && typeof raw.autoRigOptions === 'object')
      ? (raw.autoRigOptions as Partial<AutoRigOptions>)
      : (raw as Partial<AutoRigOptions>);
    optPatch = mergeAutoRigOptions({ ...(optPatch ?? {}), ...candidate });
  }

  rig = createPortableRig(buildAutoRig(spec, manifest, optPatch), extras);
}

const json = serializeRig(rig, { pretty: args.pretty });
// Validate the exact serialized output before saving so corrupt files are never written.
const verified = parseRig(json);
const sum = summarizeRig(verified);
writeFileSync(outPath, json, 'utf8');

console.log(
  `[export-rig] wrote ${outPath} (${(Buffer.byteLength(json, 'utf8') / 1024).toFixed(1)} KB): ` +
  `v${sum.version} ${sum.model} — ${sum.parts} parts (${sum.vertices} verts), ` +
  `${sum.deformers} deformers (${sum.warpDeformers} warp / ${sum.rotationDeformers} rot), ` +
  `${sum.keyformBlocks} keyform blocks, ${sum.ghosts} ghosts, ` +
  `${sum.parameters} params, ${sum.physicsChains} physics chains, ` +
  `${sum.expressions} expressions, ${sum.motions} motions`,
);
