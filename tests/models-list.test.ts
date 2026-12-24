// gui3 (12/24): the model select lists what lies under models/, without a list to maintain.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { listModels, modelsPlugin } from '../src/server/models';

const root = mkdtempSync(join(tmpdir(), 'las-models-')), models = join(root, 'models');
afterAll(() => rmSync(root, { recursive: true, force: true }));
const put = (file: string, text = '') => { const f = join(models, file); mkdirSync(join(f, '..'), { recursive: true }); writeFileSync(f, text); };
const add = (name: string) => { put(`${name}/spec/parts.json`, '{"canvas":{"source":"source/base.png"},"parts":[]}'); put(`${name}/source/base.png`); put(`${name}/parts/a.png`); };

describe('model list', () => {
  it('has the models that can be opened, a new folder included without a restart', () => {
    expect(listModels(models)).toEqual([]); // no models/ at all
    add('flandre');
    put('spec-only/spec/parts.json', '{"canvas":{"source":"source/base.png"},"parts":[]}'); // as in a clone without the images
    put('broken/spec/parts.json', '{'); put('broken/parts/a.png');
    put('notes.txt');
    expect(listModels(models)).toEqual(['flandre']);
    add('another');
    expect(listModels(models)).toEqual(['another', 'flandre']);
  });

  it('is served at /models/index.json, for GET only', () => {
    type Middleware = (req: { url: string; method: string }, res: { setHeader: () => void; end: (s?: string) => void }, next: () => void) => void;
    let mw: Middleware = null!;
    // configureServer packs the models it finds: point it at a root without any, then add one
    const empty = join(root, 'other');
    (modelsPlugin(empty).configureServer as (s: unknown) => void)({ config: { logger: { info: () => {}, error: () => {} } }, middlewares: { use: (f: Middleware) => { mw = f; } } });
    const get = (url: string, method = 'GET') => { let body = '', passed = false; mw({ url, method }, { setHeader: () => {}, end: s => { body = s ?? ''; } }, () => { passed = true; }); return passed ? null : body; };
    expect(get('/models/index.json')).toBe('[]');
    expect(get('/models/index.json', 'POST')).toBeNull();
    expect(get('/models/index.jsonx')).toBeNull();
  });
});
