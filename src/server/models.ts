// Dev-server plugin: serves models/<name>/ read-only to the studio and keeps the packed parts
// (build/) fresh. GET /models/<name>/build/manifest.json re-packs any part whose source image
// changed (only changed parts are re-cropped), so new deliveries show up on reload.
import type { Plugin } from 'vite';
import { createReadStream, existsSync, readdirSync, statSync } from 'node:fs';
import { join, normalize, sep } from 'node:path';
import { packModel } from './pack-model';

const TYPES: Record<string, string> = { '.png': 'image/png', '.json': 'application/json', '.md': 'text/markdown; charset=utf-8' };
// Only these sub-paths of a model are served (read-only).
// source/base.png or, after a canvas extension, source/base-<height>.png: the picture behind 元絵 / 差分.
const ALLOWED = [/^build\//, /^spec\/parts\.json$/, /^source\/base(-\d+)?\.png$/, /^rig\.layered\.json$/];
export const isServed = (rel: string): boolean => ALLOWED.some(r => r.test(rel));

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
