// Dev-server plugin: serves models/<name>/ read-only to the studio and keeps the packed parts
// (build/) fresh. GET /models/<name>/build/manifest.json re-packs any part whose source image
// changed (only changed parts are re-cropped), so new deliveries show up on reload.
// GET /models/index.json: the names of the models that can be opened, read from the folders on every request.
import type { Plugin } from 'vite';
import { createReadStream, existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, normalize, sep } from 'node:path';
import { packModel } from './pack-model';

const TYPES: Record<string, string> = { '.png': 'image/png', '.json': 'application/json', '.md': 'text/markdown; charset=utf-8' };
// Only these sub-paths of a model are served (read-only).
// source/base.png or, after a canvas extension, source/base-<height>.png: the picture behind 元絵 / 差分.
const ALLOWED = [/^build\//, /^spec\/parts\.json$/, /^source\/base(-\d+)?\.png$/, /^rig\.layered\.json$/];
export const isServed = (rel: string): boolean => ALLOWED.some(r => r.test(rel));

/** Folders of `modelsDir` with a parts list, its base picture and at least one part image (a public clone has specs without images). */
export function listModels(modelsDir: string): string[] {
  if (!existsSync(modelsDir)) return [];
  return readdirSync(modelsDir).filter(name => {
    const dir = join(modelsDir, name);
    if (!/^[\w-]+$/.test(name) || !existsSync(join(dir, 'spec/parts.json')) || !existsSync(join(dir, 'parts'))) return false;
    try {
      const source = (JSON.parse(readFileSync(join(dir, 'spec/parts.json'), 'utf8')) as { canvas: { source: string } }).canvas.source;
      return existsSync(join(dir, source)) && readdirSync(join(dir, 'parts')).some(f => f.endsWith('.png'));
    } catch { return false; } // a broken parts list: the server log tells, the others stay selectable
  }).sort();
}

export function modelsPlugin(root: string): Plugin {
  const modelsDir = join(root, 'models');
  return {
    name: 'las-models',
    configureServer(server) {
      for (const name of existsSync(modelsDir) ? readdirSync(modelsDir) : []) {
        const dir = join(modelsDir, name);
        if (existsSync(join(dir, 'spec/parts.json'))) {
          try { packModel(dir, m => server.config.logger.info(`[models] ${name}: ${m}`)); }
          catch (e) { server.config.logger.error(`[models] ${name}: ${(e as Error).message}`); }
        }
      }
      server.middlewares.use((req, res, next) => {
        if (req.method === 'GET' && /^\/models\/index\.json(\?|$)/.test(req.url ?? '')) {
          res.setHeader('Content-Type', 'application/json');
          res.setHeader('Cache-Control', 'no-cache');
          return res.end(JSON.stringify(listModels(modelsDir)));
        }
        const m = /^\/models\/([\w-]+)\/([^?#]+)/.exec(req.url ?? '');
        if (!m || req.method !== 'GET') return next();
        const [, name, rel] = m;
        if (!isServed(rel)) { res.statusCode = 404; return res.end(); }
        const dir = join(modelsDir, name);
        const file = normalize(join(dir, rel));
        if (!file.startsWith(dir + sep)) { res.statusCode = 403; return res.end(); }
        if (rel === 'build/manifest.json') {
          try { packModel(dir, msg => server.config.logger.info(`[models] ${name}: ${msg}`)); }
          catch (e) { res.statusCode = 500; return res.end((e as Error).message); }
        }
        if (!existsSync(file) || !statSync(file).isFile()) { res.statusCode = 404; return res.end(); }
        const ext = file.slice(file.lastIndexOf('.'));
        res.setHeader('Content-Type', TYPES[ext] ?? 'application/octet-stream');
        res.setHeader('Cache-Control', 'no-cache');
        createReadStream(file).pipe(res);
      });
    },
  };
}
