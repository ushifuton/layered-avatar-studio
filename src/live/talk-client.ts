// Page side of the speech inbox (src/server/talk-inbox.ts): polls the dev server and performs what it hands
// out on the MotionDriver. The page chosen as the voice plays the sound and its mouth follows the audio
// clock; other open pages move along silently.
import { LipTrack } from '../engine/lipsync';
import type { MotionDriver } from '../engine/motion';
import { offeredMotions } from '../engine/motions';
import { parseCues, talkTimeline, type ExpressionCue, type MotionCue, type SweatCue } from '../engine/talk';
import type { TalkEvent, TalkReply } from '../server/talk-inbox';

export interface TalkState { playing: string | null; blocked: boolean; offline: boolean }
/** auto = sound when the server picks this page, mute = never, force = always (e.g. preview and OBS on different speakers). */
export type TalkSound = 'auto' | 'mute' | 'force';

interface Prepared { audio: AudioBuffer; track: LipTrack; cues: ExpressionCue[]; sweat: SweatCue[]; motions?: MotionCue[]; warnings: string[] }
interface Current { id: string; name: string; ready: Prepared | null; begun: boolean }

const IDLE_POLL = 500, BUSY_POLL = 250;

export class TalkClient {
  private readonly page = Math.random().toString(36).slice(2);
  private readonly ctx = new AudioContext();
  private allowed = false; // the browser lets this page make sound
  private cur: Current | null = null;
  private source: AudioBufferSourceNode | null = null;
  private timer = 0;
  private rest = 0;
  private stopped = false;
  state: TalkState = { playing: null, blocked: false, offline: false };

  constructor(
    private readonly model: string, private readonly driver: MotionDriver,
    private readonly opt: { sound: TalkSound; obs: boolean; onState?: (s: TalkState) => void; onBegin?: () => void },
  ) {
    for (const e of ['pointerdown', 'keydown'] as const) window.addEventListener(e, this.unlock);
    void this.unlock();
    void this.tick();
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer); clearTimeout(this.rest);
    for (const e of ['pointerdown', 'keydown'] as const) window.removeEventListener(e, this.unlock);
    if (this.source) { this.source.onended = null; this.driver.stopSpeaking(); }
    void this.ctx.close();
  }

  /** OBS and T3 Code allow sound at once; an ordinary browser only after the first click or key on the page. */
  private readonly unlock = async (): Promise<void> => {
    if (this.allowed || this.opt.sound === 'mute' || this.stopped) return;
    this.allowed = await this.resume();
    if (this.allowed && !this.source) void this.ctx.suspend(); // no open audio device between the lines
  };

  /** resume() stays pending while the browser forbids sound. */
  private async resume(): Promise<boolean> {
    await Promise.race([this.ctx.resume().catch(() => undefined), new Promise(r => setTimeout(r, 1000))]);
    return this.ctx.state === 'running';
  }

  private async post<T>(what: string, data: object): Promise<T> {
    const r = await fetch(`/__talk/${this.model}/${what}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-LAS-Talk': '1' }, body: JSON.stringify({ page: this.page, ...data }), keepalive: true,
    });
    if (!r.ok) throw new Error(`${what}: ${r.status}`);
    return r.json() as Promise<T>;
  }
  private async report(id: string, event: TalkEvent): Promise<void> {
    for (let i = 0; i < 3; i++) try { await this.post('report', { id, event }); return; } catch { await new Promise(r => setTimeout(r, 300)); }
  }

  private set(p: Partial<TalkState>): void {
    const n = { ...this.state, ...p };
    if (n.playing === this.state.playing && n.blocked === this.state.blocked && n.offline === this.state.offline) return;
    this.state = n;
    this.opt.onState?.(n);
  }

  private async tick(): Promise<void> {
    let busy = false;
    try {
      const r = await this.post<TalkReply>('poll', { sound: this.allowed, visible: document.visibilityState === 'visible', obs: this.opt.obs });
      if (this.stopped) return;
      busy = r.item !== null;
      this.set({ blocked: r.blocked && this.opt.sound !== 'mute', offline: false });
      if (r.item) await this.perform(r.item);
    } catch { this.set({ offline: true }); } // the dev server restarts: try again
    if (!this.stopped) this.timer = window.setTimeout(() => void this.tick(), busy ? BUSY_POLL : IDLE_POLL);
  }

  private async perform(item: NonNullable<TalkReply['item']>): Promise<void> {
    if (this.cur?.id !== item.id) this.cur = { id: item.id, name: item.name, ready: null, begun: false };
    const cur = this.cur;
    if (cur.begun) return;
    if (!cur.ready) {
      try { cur.ready = await this.prepare(item); } catch (e) {
        cur.begun = true; // not again on this page
        if (item.sound) await this.report(item.id, { type: 'failed', reason: (e as Error).message });
        return;
      }
    }
    const loud = item.sound || (this.opt.sound === 'force' && this.allowed);
    if (!item.sound && item.elapsed === null) return; // follow the voice page
    clearTimeout(this.rest);
    if (loud && !(await this.resume())) {
      this.allowed = false;
      if (item.sound) return this.report(item.id, { type: 'blocked' });
    }
    if (this.stopped) return;
    cur.begun = true;
    this.begin(cur, cur.ready, (item.elapsed ?? 0) / 1000, loud && this.allowed, item.sound);
  }

  private async prepare(item: NonNullable<TalkReply['item']>): Promise<Prepared> {
    const get = async (kind: string) => {
      const r = await fetch(`/__talk/${this.model}/file/${item.id}/${kind}`);
      if (!r.ok) throw new Error(`${kind}: ${r.status}`);
      return r;
    };
    const warnings: string[] = [];
    // a JSON that does not parse costs the mouth shapes or the expressions, not the line
    const json = async (kind: 'vowels' | 'cues'): Promise<unknown> => {
      if (!item.kinds.includes(kind)) return undefined;
      const s = await (await get(kind)).text();
      try { return JSON.parse(s.replace(/^\uFEFF/, '')); } catch { warnings.push(`${kind}: not valid JSON, ignored`); return undefined; }
    };
    const [wav, vowels, cues] = await Promise.all([get('wav').then(r => r.arrayBuffer()), json('vowels'), json('cues')]);
    const audio = await this.ctx.decodeAudioData(wav).catch(() => { throw new Error('the WAV cannot be decoded'); });
    const tl = talkTimeline(vowels, audio.getChannelData(0), audio.sampleRate);
    const c: ReturnType<typeof parseCues> = cues === undefined ? { cues: [], sweat: [], warnings: [] } : parseCues(cues, this.driver.expressions, offeredMotions(this.model, this.driver.motions));
    return { audio, track: new LipTrack(tl.timeline, { vowels: tl.vowels }), cues: c.cues, sweat: c.sweat, motions: c.motions, warnings: [...warnings, ...tl.warnings, ...c.warnings] };
  }

  private begin(cur: Current, p: Prepared, from: number, loud: boolean, voice: boolean): void {
    this.opt.onBegin?.();
    const left = p.audio.duration - from;
    if (left <= 0) return;
    const ended = () => {
      if (this.cur === cur) {
        this.source = null; this.driver.stopSpeaking(); this.set({ playing: null });
        if (loud) this.rest = window.setTimeout(() => { if (!this.source) void this.ctx.suspend(); }, 500); // after the last of it has left the speaker
      }
      if (voice) void this.report(cur.id, { type: 'finished' });
    };
    let clock: () => number;
    if (loud) {
      const src = this.source = this.ctx.createBufferSource(), at = this.ctx.currentTime + 0.05;
      src.buffer = p.audio; src.connect(this.ctx.destination);
      src.onended = ended;
      src.start(at, from);
      // what is heard now left the clock outputLatency ago
      clock = () => this.ctx.currentTime - at + from - Math.min(0.5, this.ctx.outputLatency || 0);
    } else {
      const at = performance.now();
      clock = () => (performance.now() - at) / 1000 + from;
      setTimeout(ended, left * 1000);
    }
    this.driver.speak(p.track, { clock, cues: p.cues, sweat: p.sweat, motions: p.motions });
    this.set({ playing: cur.name });
    if (voice) void this.report(cur.id, { type: 'started', duration: p.audio.duration, warnings: p.warnings });
  }
}
