// Record: one recording in progress. Microphone → waiting line → server → text, always in order.
import type { Ctx } from '../app';
import { newId } from '../data';
import { ServerError, suggest, transcribe } from '../server';
import { listen, stopMic } from '../voice';
import type { Listening, Phrase } from '../voice';
import { addSeg, clip, missing, oneLine, speakerLabel, tail, wrap } from './record-text';
import type { Session, Who } from './record-text';
import { say, usedUp } from './record-store';
import type { Shelf } from './record-store';

const BYTES_PER_S = 32_000;
const JOIN = 30 * BYTES_PER_S;       // when behind, up to 30 s of speech goes in one request
const KEEP = 10 * 60 * BYTES_PER_S;  // at most 10 minutes of unsent sound in memory (about 19 MB)
const CALM_MS = 4_000;               // between requests, so many short phrases don't use up the day's allowance
const SAVE_MS = 20_000;
const SUGGEST_MS = 45_000;
const SUGGEST_CHARS = 150;           // "enough new was said"
const CARD_MS = 14_000;
const LOST_S = 10 * 60;              // no sound data: a class can be quiet, or Bluetooth can drop for a while
const LONGEST_S = 4 * 3600;          // a forgotten recording ends by itself
export const CAPTION_LINES = 9;
export const CAPTION_W = 556;

type Waiting = { pcm: Uint8Array | null; secs: number; sec: number; who: Who }; // pcm null: had to be dropped
export type Live = ReturnType<typeof startLive>;

export function startLive(ctx: Ctx, shelf: Shelf, o: { changed(): void; tooLong(): void }) {
  const s: Session = { id: newId(), at: Date.now(), secs: 0, lost: 0, segs: [] };
  const live = {
    s,
    starting: true,
    paused: false,
    over: false,        // no more sound will come
    behind: 0,          // seconds of speech not written down yet
    problem: '',        // why the server is not answering
    unsaved: false,     // the last save failed
    micProblem: '',
    lines: [] as string[],
    ideas: [] as string[],
    idea: 0,
    cardUntil: 0,
    alert: { head: '', body: '', until: 0 }, // trouble worth reading, shown for a moment in the card's place
    hearing: () => since > 0, // the microphone is really on
    noSound: () => since ? (Date.now() - soundAt) / 1000 : 0, // seconds without any sound data
    begin, pause, resume, finish, giveUp, save, elapsed,
    turnIdea(dir: number) {
      if (live.ideas.length && Date.now() < live.cardUntil) live.idea = Math.min(live.ideas.length - 1, Math.max(0, live.idea + dir));
      live.cardUntil = Date.now() + CARD_MS; // first swipe brings the last one back
      o.changed();
    },
  };

  // ---------- microphone ----------
  // Pause, resume and leaving can come faster than the microphone answers: note what is wanted, then catch up.
  let want = false, mic: Listening | null = null, micWork: Promise<void> | null = null;
  let opening = false, cancelled = false; // waiting for the first sound, and no longer wanted
  let soundAt = 0;                        // last time any sound data came
  let doneMs = 0, since = 0;
  function elapsed() { return (doneMs + (since ? Date.now() - since : 0)) / 1000; }
  function endStretch() { if (since) { doneMs += Date.now() - since; since = 0; } }
  function setMic(on: boolean): Promise<void> {
    want = on;
    if (!on) endStretch();
    if (!on && opening) { cancelled = true; stopMic().catch(() => { /* already off */ }); } // don't wait for the first sound
    return micWork ??= (async () => {
      await null;
      while (want !== !!mic) {
        if (want) {
          try {
            const base = doneMs, t0 = Date.now();
            opening = true;
            cancelled = false;
            mic = await listen({ onPhrase: p => hear(p, base, t0), onEnd: ended, onLevel: () => { soundAt = Date.now(); }, maxMs: 12_000, faint: true, lostS: LOST_S });
            soundAt = Date.now();
            if (want) since = soundAt;
          } catch (e) { if (!cancelled) { want = false; live.paused = true; live.micProblem = say(e); } }
          opening = false;
        } else {
          const m = mic!;
          mic = null;
          // Never wait for ever on glasses that are gone.
          await Promise.race([m.stop().catch(() => { /* already off */ }), new Promise<void>(r => setTimeout(r, 5000))]);
        }
      }
    })().finally(() => { micWork = null; o.changed(); });
  }
  // The microphone stopped by itself: switched off on the phone, or the glasses are gone.
  function ended(problem: string) {
    mic = null;
    want = false;
    endStretch();
    if (live.over) return;
    live.paused = true;
    live.cardUntil = live.alert.until = 0;
    live.micProblem = problem;
    save();
    o.changed();
  }
  async function begin(): Promise<string> { // '' or why it could not start
    await setMic(true);
    if (live.micProblem) return live.micProblem;
    live.starting = false;
    if (live.over) return ''; // left before it began
    timer = setInterval(tick, 1000);
    adding = shelf.add(s);
    try { await adding; } catch (e) {
      if (live.over) return '';
      live.over = closed = true;
      clearInterval(timer);
      await setMic(false);
      shelf.busy.delete(s.id);
      await shelf.remove(s.id).catch(() => { /* storage is full */ });
      return say(e);
    }
    return '';
  }
  let adding: Promise<void> = Promise.resolve();
  function pause() { live.paused = true; live.cardUntil = live.alert.until = 0; setMic(false).then(() => save()); }
  function resume() { live.paused = false; live.micProblem = ''; setMic(true); }

  // ---------- waiting line ----------
  const line: Waiting[] = [];
  let bytes = 0, sending = 0, running = false, closed = false, fails = 0, lastSent = 0;
  const nap = (ms: number) => new Promise<void>(r => { wake = r; setTimeout(r, ms); }).then(() => { wake = null; });
  const alert = (head: string, body: string) => { live.alert = { head, body, until: Date.now() + CARD_MS }; };
  let wake: (() => void) | null = null, emptied: (() => void)[] = [];
  function hear(p: Phrase, base: number, t0: number) {
    if (closed || !p.pcm.length) return;
    const sec = Math.max(0, base + (p.startedAt - t0)) / 1000;
    line.push({ pcm: p.pcm, secs: p.pcm.length / BYTES_PER_S, sec: isFinite(sec) ? sec : elapsed(), who: p.speaker === 'self' ? 1 : p.speaker === 'other' ? 2 : 0 });
    bytes += p.pcm.length;
    // Too much waiting: let go of the oldest that is not being sent, and remember the hole.
    if (bytes > KEEP && !told) { told = true; alert('SOME SPEECH IS LOST', 'The server has not answered for too long. The oldest waiting speech is let go.'); }
    for (let i = sending; bytes > KEEP && i < line.length - 1; i++) drop(line[i]);
    count();
    run();
  }
  let told = false;
  function drop(w: Waiting) {
    if (!w.pcm) return;
    bytes -= w.pcm.length;
    w.pcm = null;
    s.lost += w.secs;
  }
  function count() { live.behind = line.reduce((n, w) => n + (w.pcm ? w.secs : 0), 0); o.changed(); }
  async function run() {
    if (running) return;
    running = true;
    while (line.length) {
      const first = line[0];
      if (!first.pcm) { // one mark for the whole hole
        let secs = 0;
        while (line.length && !line[0].pcm) secs += line.shift()!.secs;
        write(first.sec, 3, missing(secs));
        continue;
      }
      const calm = lastSent + CALM_MS - Date.now();
      if (calm > 0 && !live.over && live.behind < 8) { await nap(calm); continue; }
      lastSent = Date.now();
      let size = first.pcm.length;
      sending = 1;
      while (sending < line.length) {
        const w = line[sending];
        if (!w.pcm || w.who !== first.who || size + w.pcm.length > JOIN) break;
        size += w.pcm.length;
        sending++;
      }
      const batch = line.slice(0, sending);
      try {
        const r = await transcribe(ctx.settings, sending === 1 ? first.pcm : join(batch, size));
        if (closed) break;
        const text = oneLine(r?.text);
        if (text) write(first.sec, first.who, text);
        line.splice(0, sending);
        bytes -= size;
        fails = 0;
        live.problem = '';
      } catch (e) {
        if (closed) break;
        const why = say(e);
        if (usedUp(e)) {
          // Nothing more can be written down today: say so and stop listening, rather than record into nothing.
          line.forEach(drop);
          if (!live.over) pause();
          live.micProblem = why;
          live.problem = '';
        } else if (hopeless(e)) { batch.forEach(drop); ctx.debug('one phrase was refused and skipped'); }
        else {
          fails++;
          live.problem = why;
          if (fails === 1) ctx.debug('speech to text is failing, retrying');
          count();
          if (fails % 4 === 3) alert('CAPTIONS ARE LATE', `${why} Still recording; it keeps trying.`);
          await nap(Math.min(15_000, 1000 * 2 ** fails));
        }
      }
      sending = 0;
      count();
    }
    sending = 0;
    running = false;
    count();
    emptied.forEach(f => f());
    emptied = [];
  }
  function write(sec: number, who: Who, text: string) {
    addSeg(s, sec, who, text);
    dirty = true;
    if (who !== 3) fresh += text.length;
    const same = who === lastWho && live.lines.length;
    const start = same ? live.lines.pop()! + ' ' : who === 3 ? '' : speakerLabel(who, lastWho);
    live.lines.push(...wrap(start + text, CAPTION_W));
    live.lines = live.lines.slice(-CAPTION_LINES);
    lastWho = who;
  }
  let lastWho: Who = 0;

  // Stops the sound and waits until everything heard is written down (or giveUp is called).
  let ending: Promise<void> | null = null;
  function finish(): Promise<void> {
    return ending ??= (async () => {
      live.over = true;
      wake?.();
      await setMic(false);
      await adding.catch(() => { /* saved again below */ });
      s.secs = Math.round(elapsed());
      dirty = true;
      save();
      if (running || line.length) await new Promise<void>(r => { emptied.push(r); });
      closed = true;
      clearInterval(timer);
      live.behind = 0;
      await saving;
      await shelf.finish(s);
    })();
  }
  // Server not answering and the user doesn't want to wait: the rest becomes a marked hole.
  function giveUp() {
    if (!line.length || closed) return;
    closed = true;
    const sec = line[0].sec, had = line.reduce((n, w) => n + w.secs, 0);
    line.forEach(drop);
    line.length = 0;
    write(sec, 3, missing(had));
    emptied.forEach(f => f());
    emptied = [];
    wake?.();
  }

  // ---------- saving ----------
  let dirty = false, saving: Promise<void> = Promise.resolve(), isSaving = false, lastSave = Date.now(), saveGap = SAVE_MS;
  function save(): Promise<void> {
    if (!dirty || isSaving) return saving;
    dirty = false;
    isSaving = true;
    s.secs = Math.round(elapsed());
    const t0 = performance.now();
    return saving = shelf.save(s).then(() => { live.unsaved = false; }, () => { dirty = true; if (!live.unsaved) alert('COULD NOT SAVE', 'Phone storage may be full. Delete old recordings on your phone.'); live.unsaved = true; }).then(() => {
      isSaving = false;
      lastSave = Date.now();
      // If saving is slow on this phone, do it less often.
      saveGap = Math.max(SAVE_MS, 20 * (performance.now() - t0));
    });
  }

  // ---------- suggestions ----------
  const shownIdeas = new Set<string>(); // the server remembers nothing
  let fresh = 0, lastAsk = Date.now(), askGap = SUGGEST_MS, asking = false;
  async function think() {
    asking = true;
    lastAsk = Date.now();
    fresh = 0;
    try {
      const r = await suggest(ctx.settings, tail(s, 3000));
      const seen = (t: string) => shownIdeas.has(t.toLowerCase());
      const add = (Array.isArray(r?.suggestions) ? r.suggestions : []).map(t => clip(oneLine(t), 200)).filter(t => t && !seen(t)).slice(0, 3);
      add.forEach(t => shownIdeas.add(t.toLowerCase()));
      if (add.length && !live.over) {
        live.ideas = [...live.ideas, ...add].slice(-30);
        live.idea = live.ideas.length - add.length;
        live.cardUntil = Date.now() + CARD_MS;
      }
      askGap = SUGGEST_MS;
    } catch (e) { askGap = usedUp(e) ? Infinity : Math.min(askGap * 2, 6 * 60_000); } // a nicety: fail quietly
    asking = false;
    o.changed();
  }

  let timer: ReturnType<typeof setInterval> | undefined;
  function tick() {
    const now = Date.now();
    if (dirty && now - lastSave >= saveGap) save();
    if (!live.paused && !asking && !fails && fresh >= SUGGEST_CHARS && now - lastAsk >= askGap) think();
    if (elapsed() > LONGEST_S && !live.over) { o.tooLong(); return; }
    o.changed();
  }
  return live;
}

function join(batch: Waiting[], size: number): Uint8Array {
  const all = new Uint8Array(size);
  let at = 0;
  for (const w of batch) { all.set(w.pcm!, at); at += w.pcm!.length; }
  return all;
}
// Trouble with this very piece of sound: sending it again would block everything after it.
const hopeless = (e: unknown) => e instanceof ServerError && [400, 413, 415, 422].includes(e.status);
