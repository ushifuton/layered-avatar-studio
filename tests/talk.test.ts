// Speech inbox (12/23): server state machine, file formats, cues on the driver, and the served base picture.
import { copyFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildAutoRig } from '../src/engine/autorig';
import { LipTrack, parseVowelTimeline } from '../src/engine/lipsync';
import { MotionDriver } from '../src/engine/motion';
import { offeredMotions } from '../src/engine/motions';
import { expressionAt, loudness, parseCues, talkTimeline } from '../src/engine/talk';
import { isServed } from '../src/server/models';
import { TalkInbox } from '../src/server/talk-inbox';

const J = (p: string) => JSON.parse(readFileSync(p, 'utf8'));

describe('models middleware', () => {
  it('serves the base picture every model compares with (元絵 / 差分)', () => {
    const specs = readdirSync('models').filter(m => existsSync(`models/${m}/spec/parts.json`));
    expect(specs).toContain('flandre');
    for (const m of specs) { const src = J(`models/${m}/spec/parts.json`).canvas.source; expect(isServed(src), `${m}: ${src}`).toBe(true); }
    for (const f of ['source/base.original.png', 'source/roi-head.png', 'talk/inbox/a.wav', 'source/../spec/measure.json']) expect(isServed(f)).toBe(false);
  });
});

describe('speech inbox', () => {
  let dir: string, t: number, box: TalkInbox;
  const start = Date.now();
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'las-talk-')); t = start; box = new TalkInbox(dir, () => t); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const wav = (n = 100) => { const b = Buffer.alloc(44 + n); b.write('RIFF'); b.writeUInt32LE(36 + n, 4); b.write('WAVE', 8); return b; };
  const put = (name: string, files: { wav?: Buffer; vowels?: string; cues?: string } = {}) => {
    if (files.cues !== undefined) writeFileSync(join(dir, 'inbox', `${name}.json`), files.cues);
    if (files.vowels !== '') writeFileSync(join(dir, 'inbox', `${name}.vowels.json`), files.vowels ?? '{}');
    writeFileSync(join(dir, 'inbox', `${name}.wav`), files.wav ?? wav());
  };
  const page = (id: string, o: object = {}) => box.poll({ id, sound: true, visible: true, obs: false, ...o });
  /** Polls every 500 ms until something is handed out. */
  const wait = (id = 'p', max = 20_000, o = {}) => { for (const end = t + max; t < end; t += 500) { const r = page(id, o); if (r.item) return r.item; } return null; };
  const say = (item: { id: string } | null | undefined, id = 'p') => { box.report(id, item!.id, { type: 'started', duration: 3 }); t += 3000; box.report(id, item!.id, { type: 'finished' }); };
  const ls = (d: string) => readdirSync(join(dir, d)).sort();

  it('speaks by name (9 before 10), one at a time, and moves the whole set to done with a result', () => {
    put('chat-10'); put('chat-9', { cues: '[]' });
    const a = wait(); expect(a).toMatchObject({ name: 'chat-9', sound: true, elapsed: null, kinds: ['wav', 'vowels', 'cues'] });
    box.report('p', a!.id, { type: 'started', duration: 3, warnings: ['w'] }); t += 1000;
    expect(page('p').item).toMatchObject({ name: 'chat-9', elapsed: 1000 });
    expect(box.status()).toMatchObject({ playing: { name: 'chat-9', elapsed: 1, duration: 3 }, waiting: ['chat-10'] });
    box.report('p', a!.id, { type: 'finished' });
    expect(ls('done')).toEqual(['chat-9.json', 'chat-9.result.json', 'chat-9.vowels.json', 'chat-9.wav']);
    expect(J(join(dir, 'done/chat-9.result.json'))).toMatchObject({ name: 'chat-9', status: 'done', duration: 3, warnings: ['w'] });
    const b = wait(); expect(b!.name).toBe('chat-10'); say(b);
    expect(ls('inbox')).toEqual([]); expect(wait('p', 3000)).toBeNull();
  });

  it('a copy of an old recording is new here (the copy keeps the times of its source)', () => {
    copyFileSync('models/flandre/handoff/lipsync-test.wav', join(dir, 'inbox', 'a.wav')); expect(wait()!.name).toBe('a');
  });

  it('waits for a set that is still arriving', () => {
    const whole = wav(1000);
    put('a', { wav: whole.subarray(0, 500) }); expect(wait('p', 4000)).toBeNull(); // cut off
    put('a', { wav: whole }); const s = t; expect(wait()!.name).toBe('a'); expect(t - s).toBeLessThanOrEqual(1000);
    say(page('p').item);
    put('b', { vowels: '' }); const u = t; expect(wait()!.kinds).toEqual(['wav']); expect(t - u).toBeGreaterThanOrEqual(3000); // spoken without vowels in the end
    say(page('p').item);
    put('c', { cues: '[{"t":' }); const v = t; expect(wait()!.name).toBe('c'); expect(t - v).toBeGreaterThanOrEqual(5000);
  });

  it('two pages: both perform, one is the voice (visible first, then OBS)', () => {
    page('preview'); page('obs', { obs: true }); put('a');
    let p, o; for (let i = 0; i < 6; i++, t += 500) { p = page('preview').item; o = page('obs', { obs: true }).item; }
    expect(o).toMatchObject({ name: 'a', sound: true }); expect(p).toMatchObject({ name: 'a', sound: false });
    box.report('preview', o!.id, { type: 'finished' }); expect(ls('done')).toEqual([]); // not the voice
    box.report('obs', o!.id, { type: 'started', duration: 3 }); t += 700; expect(page('preview').item!.elapsed).toBe(700);
    say(o, 'obs'); put('b');
    for (let i = 0; i < 6; i++, t += 500) { p = page('preview').item; o = page('obs', { obs: true, visible: false }).item; }
    expect(p!.sound).toBe(true); expect(o!.sound).toBe(false);
  });

  it('a page that may not play sound is never the voice; the line waits until one may', () => {
    put('a'); expect(wait('p', 5000, { sound: false })).toMatchObject({ sound: false }); expect(page('p', { sound: false }).blocked).toBe(true);
    const r = page('p'); expect(r.blocked).toBe(false); expect(r.item!.sound).toBe(true);
    box.report('p', r.item!.id, { type: 'blocked' }); expect(page('p', { sound: false }).blocked).toBe(true); expect(ls('inbox')).toHaveLength(2);
  });

  it('a page that goes away: another one takes over before the start, the line ends when it was already speaking', () => {
    put('a'); const a = wait('x'); expect(a!.sound).toBe(true); t += 11_000;
    expect(page('y').item).toMatchObject({ id: a!.id, sound: true });
    box.report('y', a!.id, { type: 'started', duration: 60 }); t += 11_000; expect(page('z').item).toBeNull();
    expect(J(join(dir, 'done/a.result.json')).status).toBe('interrupted');
  });

  it('failures and stale lines go to failed and the next one is spoken', () => {
    put('a'); put('b'); const a = wait(); box.report('p', a!.id, { type: 'failed', reason: 'no' });
    expect(J(join(dir, 'failed/a.result.json'))).toMatchObject({ status: 'failed', reason: 'no' });
    const b = wait(); expect(b!.name).toBe('b');
    for (let i = 0; i < 100; i++, t += 500) page('p'); // never starts
    expect(J(join(dir, 'failed/b.result.json')).status).toBe('failed');
    put('c'); t = Date.now() + 11 * 60_000; expect(wait('p', 3000)).toBeNull();
    expect(J(join(dir, 'failed/c.result.json')).status).toBe('expired'); expect(ls('inbox')).toEqual([]);
  });

  it('only files of the current item can be read', () => {
    put('a'); const a = wait()!;
    expect(box.file(a.id, 'wav')).toBe(join(dir, 'inbox', 'a.wav')); expect(box.file(a.id, 'cues')).toBeNull(); expect(box.file('x', 'wav')).toBeNull();
  });
});

describe('speech files', () => {
  const known = { smile: 1, jito: 1, pout: 1, shy: 1 };
  it('cues: performer names, sorted; a bad one is dropped, not the line', () => {
    const r = parseCues([{ t: 2, expression: 'neutral' }, { t: 0.5, expression: 'smile' }, { t: 1, expression: 'halfLidded' }, { t: 3, expression: 'zzz' }, { t: -1, expression: 'smile' }, null], known);
    expect(r.cues).toEqual([{ t: 0.5, expression: 'smile' }, { t: 1, expression: 'jito' }, { t: 2, expression: null }]); expect(r.warnings).toHaveLength(3);
    expect([0, 0.5, 1.9, 2, 9].map(t => expressionAt(r.cues, t))).toEqual([null, 'smile', 'jito', null, null]);
    expect(parseCues({}, known).warnings).toHaveLength(1);
  });

  it('motion cues: alone or beside expression and sweat, sorted; of several parts only the bad one is dropped', () => {
    const moves = { flutter: 1, nod: 1 };
    const r = parseCues([{ t: 4, motion: 'nod' }, { t: 1, motion: 'flutter' }, { t: 2, expression: 'smile', sweat: 'big', motion: 'flutter' }, { t: 3, expression: 'neutral', motion: 'nod' }], known, moves);
    expect(r).toEqual({ cues: [{ t: 2, expression: 'smile' }, { t: 3, expression: null }], sweat: [{ t: 2, sweat: 'big' }], motions: [{ t: 1, motion: 'flutter' }, { t: 2, motion: 'flutter' }, { t: 3, motion: 'nod' }, { t: 4, motion: 'nod' }], warnings: [] });
    const bad = parseCues([{ t: 1, motion: 'zzz' }, { t: 2, motion: 'zzz', expression: 'smile', sweat: 'small' }, { t: 3, motion: 'nod', expression: 'zzz', sweat: 'zzz' }, { t: 4, motion: 'constructor' }, { t: 5, motion: 7 }, { motion: 'nod' }, { t: -1, motion: 'nod' }, { t: 6, motion: 'nod', expression: 5 }], known, moves);
    expect(bad).toMatchObject({ cues: [{ t: 2, expression: 'smile' }], sweat: [{ t: 2, sweat: 'small' }], motions: [{ t: 3, motion: 'nod' }, { t: 6, motion: 'nod' }] });
    expect(bad.warnings).toHaveLength(9); expect(bad.warnings[0]).toBe('cue 1: unknown motion "zzz", ignored');
    expect(parseCues([{ t: 0, expression: 'smile' }], known, moves)).toEqual({ cues: [{ t: 0, expression: 'smile' }], sweat: [], warnings: [] }); // no motions, no trace of them
  });

  it('motion cues: the names are those of the GUI list; no hop for flandre', () => {
    const rig = buildAutoRig(J('models/flandre/spec/parts.json'), J('models/flandre/build/manifest.json')), ids = Object.keys(rig.motions!);
    const all = ids.map((motion, t) => ({ t, motion })), r = parseCues(all, {}, offeredMotions('flandre', rig.motions!));
    expect(ids).toContain('hop'); expect(r.motions!.map(m => m.motion)).toEqual(ids.filter(id => id !== 'hop')); expect(r.warnings).toEqual([`cue ${ids.indexOf('hop') + 1}: unknown motion "hop", ignored`]);
    expect(parseCues(all, {}, offeredMotions('tenshi', rig.motions!)).warnings).toEqual([]);
  });

  it('every name of the performer shows something on flandre', () => {
    const rig = buildAutoRig(J('models/flandre/spec/parts.json'), J('models/flandre/build/manifest.json'));
    const names = ['neutral', 'smile', 'shy', 'surprise', 'halfLidded', 'angry', 'sad', 'wink'];
    expect(parseCues(names.map((expression, t) => ({ t, expression })), rig.expressions!)).toMatchObject({ warnings: [], cues: { length: 8 } });
  });

  it('without vowels (or vol) the mouth follows the sound', () => {
    const rate = 24000, pcm = Float32Array.from({ length: rate * 3 }, (_, i) => (i > rate && i < 2 * rate ? 0.3 * Math.sin(i / 20) : 0));
    const vol = loudness(pcm, rate); expect(vol).toHaveLength(300); expect(vol[50]).toBe(0); expect(vol[150]).toBeGreaterThan(0.9);
    for (const input of [undefined, { broken: 1 }]) {
      const r = talkTimeline(input, pcm, rate), k = new LipTrack(r.timeline, { vowels: r.vowels }); expect(r.warnings).toHaveLength(1);
      expect(k.at(1.5).open).toBeGreaterThan(0.8); expect(k.at(0.5).open).toBe(0); expect(k.at(2.2).open).toBeLessThan(0.05);
    }
    const w = Array.from({ length: 150 }, () => [0, 1, 0, 0, 0]), r = talkTimeline({ rate: 50, w }, pcm, rate);
    expect(r).toMatchObject({ vowels: true, warnings: [] }); expect(new LipTrack(r.timeline).at(1.5).wide).toBeCloseTo(1, 2);
    expect(talkTimeline({ version: 1, rate: 50, vowels: 'aiueo', w: w.slice(0, 50), vol: Array(50).fill(1) }, pcm, rate).warnings[0]).toMatch(/2.0 s shorter/);
  });
});

describe('cues on the driver (flandre)', () => {
  const rig = buildAutoRig(J('models/flandre/spec/parts.json'), J('models/flandre/build/manifest.json'));
  const talk = (s: number) => new LipTrack(parseVowelTimeline({ version: 1, rate: 100, vowels: 'aiueo', w: Array.from({ length: s * 100 }, () => [1, 0, 0, 0, 0]), vol: Array(s * 100).fill(1) }));
  const make = (seed: number) => { const d = new MotionDriver(seed); d.applyRigConfig(rig); d.reset(seed); return d; };

  it('each cue holds until the next, the idle shows no face of its own, the body keeps moving, then the idle is back', () => {
    const d = make(3), T = 60, body: number[] = [];
    for (let i = 0; i < 120; i++) d.step(1 / 60);
    d.speak(talk(T), { cues: [{ t: 2, expression: 'smile' }, { t: 5, expression: null }, { t: 50, expression: 'jito' }] });
    for (let i = 1; i <= T * 60; i++) {
      const p = d.step(1 / 60), s = i / 60; body.push(p.bodyAngleZ);
      if (s < 1.9 || (s > 6.5 && s < 49.9)) { expect(p.eyeSmile).toBeLessThan(0.01); expect(p['exp:jito']).toBeLessThan(0.01); expect(p['exp:worried']).toBeLessThan(0.01); }
      if (s > 3 && s < 5) expect(p.eyeSmile).toBeGreaterThan(0.95);
      if (s > 51 && s < T - 0.1) expect(p['exp:jito']).toBeGreaterThan(0.95);
      if (s > 0.5 && s < T - 0.5) expect(p.mouthOpen).toBeGreaterThan(0.9);
    }
    expect(Math.max(...body) - Math.min(...body)).toBeGreaterThan(3);
    let idleFace = false;
    for (let i = 0; i < 60 * 60; i++) { d.step(1 / 60); if (i === 120) expect([d.speaking, d.out.mouthOpen < 0.01, d.out['exp:jito'] < 0.01]).toEqual([false, true, true]); idleFace ||= (d as any).calm.face !== null; }
    expect(idleFace).toBe(true);
  });

  it('the body and the head move exactly as without the speech until an idle face would have come', () => {
    const a = make(5), b = make(5); b.speak(talk(8), { cues: [{ t: 0, expression: 'smile' }] });
    for (let i = 0; i < 8 * 60; i++) { const p = { ...a.step(1 / 60) }, q = b.step(1 / 60); if ((a as any).calm.face) break; for (const k of ['angleX', 'angleY', 'angleZ', 'bodyAngleX', 'bodyAngleZ']) expect(q[k]).toBe(p[k]); }
  });

  /** Start times (s of the voice) of the motions while `frames` run; `now` gives the voice time of the coming frame. */
  const starts = (d: MotionDriver, frames: number, now: (i: number) => number) => {
    const log: [string, number][] = []; let s = 0; d.onMotionChange = id => { if (id) log.push([id, s]); };
    for (let i = 0; i < frames; i++) { s = now(i); d.step(1 / 60); }
    return log;
  };
  const cue = (list: object[]) => parseCues(list, rig.expressions!, offeredMotions('flandre', rig.motions!));

  it('motion cues start once each at their time, on the driver clock and on an audio clock', () => {
    const c = cue([{ t: 5, motion: 'nod' }, { t: 0, motion: 'flutter' }, { t: 2.5, motion: 'tilt', expression: 'smile', sweat: 'big' }, { t: 30, motion: 'nod' }]);
    let clock = -0.05; // as in talk-client: the sound starts a little after speak()
    for (const audio of [false, true]) {
      const d = make(3); d.speak(talk(8), audio ? { ...c, clock: () => clock } : c);
      const log = starts(d, 12 * 60, i => (audio ? (clock = i / 60 - 0.05) : (i + 1) / 60));
      expect(log.map(l => l[0])).toEqual(['flutter', 'tilt', 'nod']); // the one after the end of the voice never comes
      [0, 2.5, 5].forEach((t, i) => { expect(log[i][1]).toBeGreaterThanOrEqual(t - 1e-6); expect(log[i][1]).toBeLessThan(t + 0.034); });
    }
  });

  it('a motion cue is the GUI button pressed at that moment: the same frames, the voice keeps the mouth', () => {
    for (const id of ['flutter', 'talk', 'sigh']) {
      const a = make(7), b = make(7); a.speak(talk(6)); b.speak(talk(6), cue([{ t: 2, motion: id }])); let pressed = false, open = 1;
      for (let i = 1; i <= 9 * 60; i++) {
        if (!pressed && (a as any).voice?.t + 1 / 60 >= 2) { a.playMotion(id); pressed = true; }
        const p = { ...a.step(1 / 60) }, q = b.step(1 / 60); expect(q).toEqual(p); expect(b.activeMotion).toBe(a.activeMotion);
        if (i > 60 && i < 350) open = Math.min(open, q.mouthOpen);
      }
      expect(pressed).toBe(true); expect(open).toBeGreaterThan(0.9);
    }
  });

  it('motion cues leave expression and sweat cues alone, and stop with the voice; a begun one plays to its end', () => {
    const base = [{ t: 1, expression: 'jito' }, { t: 2, sweat: 'big' }, { t: 4, expression: 'neutral', sweat: 'off' }], a = make(6), b = make(6);
    a.speak(talk(8), cue(base)); b.speak(talk(8), cue([...base, { t: 1.5, motion: 'flutter' }, { t: 3.9, motion: 'flutter' }]));
    for (let i = 0; i < 480; i++) { const p = { ...a.step(1 / 60) }, q = b.step(1 / 60); for (const k of ['exp:jito', 'sweatBig', 'mouthOpen']) expect(q[k]).toBe(p[k]); }
    const d = make(6); d.speak(talk(8), cue([{ t: 0.5, motion: 'flutter' }, { t: 3, motion: 'nod' }]));
    for (let i = 0; i < 60; i++) d.step(1 / 60); d.stopSpeaking(); expect(d.activeMotion).toBe('flutter');
    expect(starts(d, 300, i => i / 60)).toEqual([]); expect(d.activeMotion).toBeNull();
  });

  it('a page that joins late, or slept, plays only what is due now; of several due at once the last', () => {
    const c = cue([{ t: 0, motion: 'nod' }, { t: 3, motion: 'tilt' }, { t: 3.4, motion: 'flutter' }, { t: 5, motion: 'nod' }, { t: 20, motion: 'shake' }]);
    const run = (from: number) => { const d = make(2); let s = from; d.speak(talk(30), { ...c, clock: () => s }); return { d, log: (n: number) => starts(d, n, i => (s = from + i / 60)), jump: (t: number) => { from = t; } }; };
    expect(run(0.6).log(60).map(l => l[0])).toEqual(['nod']); expect(run(1.5).log(60)).toEqual([]);
    const r = run(3.5); expect(r.log(120).map(l => l[0])).toEqual(['flutter', 'nod']); r.jump(25); expect(r.log(60)).toEqual([]);
  });
});
