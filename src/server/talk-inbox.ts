// Speech inbox: files dropped into models/<name>/talk/inbox are spoken by the open pages of that model.
// Same convention as avatar-performer: <name>.wav + optional <name>.vowels.json (mouth) + <name>.json
// (expression cues), WAV placed last, all moved to done/ or failed/ afterwards.
//
// Every open page performs the item, but only one of them (the "voice") makes the sound, so a preview and
// an OBS page on the same PC do not echo. All work happens while pages poll; without a page nothing runs.
import type { Plugin } from 'vite';
import type { IncomingMessage } from 'node:http';
import { closeSync, createReadStream, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const STABLE = 600;          // ms a complete set must stay unchanged
const WAIT_VOWELS = 3000;    // … when there is no .vowels.json (it may still be on its way)
const WAIT_BROKEN = 5000;    // … when the WAV looks cut off or a JSON does not parse (still being written?)
const EXPIRE = 10 * 60_000;  // nobody could speak it for this long: stale chat is not spoken later
const PAGE_GONE = 10_000;    // a page not heard of for this long is closed
const START_LIMIT = 15_000;  // from being chosen to the first sound
const MAX_TRIES = 3;

export interface PageInfo { id: string; sound: boolean; visible: boolean; obs: boolean }
type Kind = 'wav' | 'vowels' | 'cues';
type Outcome = 'done' | 'failed';
interface Item {
  id: string; name: string; kinds: Kind[];
  voice: string | null; chosenAt: number; tries: number;
  startedAt: number | null; duration: number; warnings: string[];
}
export interface TalkReply {
  /** `sound`: this page makes the sound. `elapsed`: ms since the sound began, null = not yet. */
  item: { id: string; name: string; kinds: Kind[]; sound: boolean; elapsed: number | null } | null;
  /** An item waits, but no open page may play sound (browser autoplay rule). */
  blocked: boolean;
}
export type TalkEvent =
  | { type: 'started'; duration: number; warnings?: string[] }
  | { type: 'finished' }
  | { type: 'blocked' }
  | { type: 'failed'; reason: string };

const SUFFIX: Record<Kind, string> = { wav: '.wav', vowels: '.vowels.json', cues: '.json' };
const byName = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true }); // chat-9 before chat-10

export class TalkInbox {
  private item: Item | null = null;
  private count = 0;
  private readonly pages = new Map<string, PageInfo & { at: number; since: number }>();
  private readonly seen = new Map<string, { sig: string; at: number }>();
  private readonly unmoved = new Map<string, { to: Outcome; kinds: Kind[]; result: object }>();

  constructor(readonly dir: string, private readonly now: () => number = Date.now) {
    for (const d of ['inbox', 'done', 'failed']) mkdirSync(join(dir, d), { recursive: true });
  }

  poll(p: PageInfo): TalkReply {
    const t = this.now(), old = this.pages.get(p.id);
    this.pages.set(p.id, { ...p, at: t, since: old?.since ?? t });
    for (const [id, q] of this.pages) if (t - q.at > PAGE_GONE) this.pages.delete(id);
    for (const [name, m] of [...this.unmoved]) this.move(name, m);
    this.check(t);
    if (!this.item) this.item = this.next(t);
    const it = this.item;
    if (!it) return { item: null, blocked: false };
    if (!it.voice) {
      const best = [...this.pages.values()].filter(q => q.sound)
        .sort((a, b) => +b.visible - +a.visible || +b.obs - +a.obs || b.since - a.since)[0];
      if (best) { it.voice = best.id; it.chosenAt = t; it.tries++; }
    }
    return {
      item: { id: it.id, name: it.name, kinds: it.kinds, sound: it.voice === p.id, elapsed: it.startedAt === null ? null : t - it.startedAt },
      blocked: it.voice === null,
    };
  }

  /** What the voice page says about the item; anything from other pages or about older items is ignored. */
  report(page: string, id: string, e: TalkEvent): void {
    const it = this.item;
    if (!it || it.id !== id || it.voice !== page) return;
    if (e.type === 'started') { it.startedAt = this.now(); it.duration = e.duration; it.warnings.push(...(e.warnings ?? [])); }
    if (e.type === 'finished') this.finish('done', { status: 'done' });
    if (e.type === 'failed') this.finish('failed', { status: 'failed', reason: e.reason });
    if (e.type === 'blocked') { it.voice = null; it.tries--; const p = this.pages.get(page); if (p) p.sound = false; }
  }

  file(id: string, kind: Kind): string | null {
    const it = this.item;
    return it && it.id === id && it.kinds.includes(kind) ? this.path('inbox', it.name, kind) : null;
  }

  status() {
    const t = this.now(), it = this.item;
    return {
      playing: it && it.startedAt !== null ? { name: it.name, elapsed: (t - it.startedAt) / 1000, duration: it.duration } : null,
      waiting: this.names().filter(n => !(it?.name === n && it.startedAt !== null)),
      pages: [...this.pages.values()].filter(p => t - p.at <= PAGE_GONE).map(({ sound, visible, obs }) => ({ sound, visible, obs })),
    };
  }

  private path(where: 'inbox' | Outcome, name: string, kind: Kind): string { return join(this.dir, where, name + SUFFIX[kind]); }

  private names(): string[] {
    return readdirSync(join(this.dir, 'inbox')).filter(f => /^[^.~].*\.wav$/i.test(f)).map(f => f.slice(0, -4)).filter(n => !this.unmoved.has(n)).sort(byName);
  }

  /** Ends an item whose page is gone, never started, or that waited too long. */
  private check(t: number): void {
    const it = this.item;
    if (!it) return;
    const lost = it.voice !== null && !this.pages.has(it.voice);
    if (it.startedAt !== null) {
      if (lost || t - it.startedAt > it.duration * 1000 + 15_000) this.finish('done', { status: 'interrupted', reason: 'the page was closed or reloaded while speaking' });
      return;
    }
    const wav = this.path('inbox', it.name, 'wav');
    if (!existsSync(wav)) { this.item = null; return; } // taken back by the sender
    if (it.voice !== null && (lost || t - it.chosenAt > START_LIMIT)) {
      if (it.tries >= MAX_TRIES) return this.finish('failed', { status: 'failed', reason: 'the page did not start speaking' });
      it.voice = null;
    }
    if (it.voice === null && this.expired(wav, t)) this.finish('failed', { status: 'expired', reason: 'no page could speak it within 10 minutes' });
  }

  // arrival here: a copy keeps the modification and even the change time of its source, a new file has its own birth
  private expired(wav: string, t: number): boolean { const s = statSync(wav); return t - Math.max(s.birthtimeMs, s.ctimeMs) > EXPIRE; }

  /** First item by name, once it is complete. Later ones wait for it. */
  private next(t: number): Item | null {
    for (const name of this.names()) {
      const kinds = (['wav', 'vowels', 'cues'] as Kind[]).filter(k => existsSync(this.path('inbox', name, k)));
      try {
        if (this.expired(this.path('inbox', name, 'wav'), t)) {
          this.move(name, { to: 'failed', kinds, result: { name, status: 'expired', reason: 'no page was open within 10 minutes' } });
          continue;
        }
        const sig = kinds.map(k => { const s = statSync(this.path('inbox', name, k)); return `${k}:${s.size}:${s.mtimeMs}`; }).join();
        const was = this.seen.get(name);
        if (was?.sig !== sig) { this.seen.set(name, { sig, at: t }); return null; }
        const whole = wavComplete(this.path('inbox', name, 'wav')) && kinds.every(k => k === 'wav' || parses(this.path('inbox', name, k)));
        if (t - was.at < (whole ? (kinds.includes('vowels') ? STABLE : WAIT_VOWELS) : WAIT_BROKEN)) return null;
      } catch { return null; } // locked by the transfer or just gone: look again
      this.seen.delete(name);
      return { id: `${t.toString(36)}-${++this.count}`, name, kinds, voice: null, chosenAt: 0, tries: 0, startedAt: null, duration: 0, warnings: [] };
    }
    return null;
  }

  private finish(to: Outcome, result: { status: string; reason?: string }): void {
    const it = this.item!;
    this.item = null;
    this.move(it.name, { to, kinds: it.kinds, result: {
      name: it.name, ...result, startedAt: it.startedAt === null ? null : new Date(it.startedAt).toISOString(),
      finishedAt: new Date(this.now()).toISOString(), duration: it.duration || null, warnings: it.warnings,
    } });
  }

  /** The result file comes last, so its existence means everything is in place. A locked file is tried again at the next poll. */
  private move(name: string, m: { to: Outcome; kinds: Kind[]; result: object }): void {
    try {
      for (const k of m.kinds) if (existsSync(this.path('inbox', name, k))) renameSync(this.path('inbox', name, k), this.path(m.to, name, k));
      writeFileSync(join(this.dir, m.to, `${name}.result.json`), JSON.stringify(m.result, null, 2));
      this.unmoved.delete(name);
    } catch { this.unmoved.set(name, m); }
    this.seen.delete(name);
  }
}

function parses(file: string): boolean {
  try { JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); return true; } catch { return false; }
}

/** The length in the RIFF header is there. */
function wavComplete(file: string): boolean {
  const fd = openSync(file, 'r'), b = Buffer.alloc(12);
  try { return readSync(fd, b, 0, 12, 0) === 12 && b.toString('latin1', 0, 4) === 'RIFF' && statSync(file).size >= b.readUInt32LE(4) + 8; } finally { closeSync(fd); }
}

async function body(req: IncomingMessage): Promise<Record<string, unknown>> {
  let s = '';
  for await (const c of req) { s += c; if (s.length > 20_000) throw new Error('too long'); }
  return JSON.parse(s) as Record<string, unknown>;
}

/** POST /__talk/<model>/poll, /report (pages only); GET /status, /file/<id>/<kind>. */
export function talkPlugin(root: string): Plugin {
  const models = join(root, 'models'), boxes = new Map<string, TalkInbox>();
  // LAS_TALK_ROOT: other place for the folders, so tests never touch the real inbox
  const box = (model: string): TalkInbox | null => {
    if (!boxes.has(model) && existsSync(join(models, model, 'spec', 'parts.json'))) {
      boxes.set(model, new TalkInbox(process.env.LAS_TALK_ROOT ? join(process.env.LAS_TALK_ROOT, model) : join(models, model, 'talk')));
    }
    return boxes.get(model) ?? null;
  };
  return {
    name: 'las-talk',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const m = /^\/__talk\/([\w-]+)\/([\w/-]+)$/.exec((req.url ?? '').split('?')[0]);
        if (!m) return next();
        const json = (code: number, o: unknown) => { res.statusCode = code; res.setHeader('Content-Type', 'application/json'); res.setHeader('Cache-Control', 'no-store'); res.end(JSON.stringify(o)); };
        void (async () => {
          const b = box(m[1]), [what, id, kind] = m[2].split('/');
          if (!b) return json(404, { error: 'no such model' });
          if (req.method === 'GET' && what === 'status') return json(200, b.status());
          if (req.method === 'GET' && what === 'file') {
            const f = b.file(id, kind as Kind);
            if (!f) return json(404, { error: 'not the current item' });
            res.setHeader('Content-Type', kind === 'wav' ? 'audio/wav' : 'application/json');
            res.setHeader('Cache-Control', 'no-store');
            return void createReadStream(f).on('error', e => res.destroy(e)).pipe(res);
          }
          // the header keeps other web sites from posting here (it needs a CORS preflight, which Vite refuses them)
          if (req.method !== 'POST' || !req.headers['x-las-talk']) return json(405, { error: 'for the avatar page only' });
          const q = await body(req), page = String(q.page);
          if (what === 'poll') return json(200, b.poll({ id: page, sound: q.sound === true, visible: q.visible === true, obs: q.obs === true }));
          if (what === 'report') { b.report(page, String(q.id), q.event as TalkEvent); return json(200, {}); }
          return json(404, { error: 'unknown' });
        })().catch(e => { if (!res.headersSent) json(400, { error: (e as Error).message }); });
      });
    },
  };
}
