// Record: saved sessions. One stored value per session, plus a small list of them kept twice,
// because without that list the sessions could not be found again.
import type { Ctx } from '../app';
import { newId } from '../data';
import { analyze, localNow } from '../server';
import { cleanRows, cleanSession, cleanStudy, clip, hasText, joinStudies, notesText, parts } from './record-text';
import type { Row, Session, Study } from './record-text';

export type Job = { since: number; error: string; parts?: number }; // since 0: not running
export type Shelf = ReturnType<typeof makeShelf>;
const LISTS = ['index', 'index2'];
const FULL = 'Could not save. Your phone storage may be full: delete old recordings.';
// The server's allowance for today is used up: trying again before it resets is pointless.
export const usedUp = (e: unknown) => (e as { status?: unknown })?.status === 429 || /daily|limit reached|resets overnight/i.test(say(e));
export const say = (e: unknown) => e instanceof Error && e.message ? e.message : 'Something went wrong. Try again.';

export function makeShelf(ctx: Ctx) {
  const opened = new Map<string, Session>(); // one copy of each session in memory, shared by glasses and phone
  const busy = new Set<string>();            // being recorded or still being written down
  const jobs = new Map<string, Job>();
  const watchers: (() => void)[] = [];
  const changed = () => watchers.forEach(f => f());
  let writing: Promise<unknown> = Promise.resolve();
  const shelf = {
    rows: [] as Row[],
    busy, jobs, changed,
    watch(f: () => void) { watchers.push(f); },
    ready: null as Promise<void> | null,
    // Called when the app or the phone page first needs the list; core's storage is not there earlier.
    start: () => shelf.ready ??= load(),
    row: (id: string) => shelf.rows.find(r => r.id === id),

    async get(id: string): Promise<Session | null> {
      const had = opened.get(id);
      if (had) return had;
      const s = cleanSession(await ctx.load<unknown>('s.' + id, null), id);
      // Someone else may have opened it meanwhile: keep a single copy.
      if (s && !opened.has(id)) opened.set(id, s);
      return opened.get(id) ?? null;
    },
    async save(s: Session, check = false) {
      try {
        await ctx.store('s.' + s.id, s);
        if (!check) return;
      } catch { throw new Error(FULL); }
      const back = await ctx.load<Session | null>('s.' + s.id, null);
      if (back?.segs?.length === undefined || back.segs.length < s.segs.length && !busy.has(s.id)) throw new Error(FULL);
    },
    saveRows(): Promise<void> {
      const p = writing.then(async () => { for (const k of LISTS) await ctx.store(k, shelf.rows); });
      writing = p.catch(() => { /* told to the caller */ });
      changed();
      return p.catch(() => { throw new Error(FULL); });
    },
    async add(s: Session) {
      await shelf.start();
      opened.set(s.id, s);
      busy.add(s.id);
      shelf.rows.unshift({ id: s.id, title: 'Recording', at: s.at, secs: 0, state: 'open' });
      await shelf.save(s, true);
      await shelf.saveRows();
    },
    // The recording is over and all of it is written down.
    async finish(s: Session) {
      busy.delete(s.id);
      if (!hasText(s)) { await shelf.remove(s.id); return; }
      const row = shelf.row(s.id);
      if (row) settle(row, s);
      try { await shelf.save(s, true); } finally { await shelf.saveRows(); }
    },
    async remove(id: string) {
      shelf.rows = shelf.rows.filter(r => r.id !== id);
      opened.delete(id);
      jobs.delete(id);
      await ctx.store('s.' + id, undefined).catch(() => { /* the list matters more */ });
      await shelf.saveRows();
    },
    async rename(id: string, title: string) {
      const row = shelf.row(id);
      if (!row) return;
      row.title = clip(title, 80);
      row.named = true;
      await shelf.saveRows();
    },

    // Turns the transcript into study material. Goes on when the app is left; the transcript is never touched.
    async study(id: string) {
      if (jobs.get(id)?.since || busy.has(id)) return;
      jobs.set(id, { since: Date.now(), error: '' });
      changed();
      try {
        const s = await shelf.get(id);
        if (!s) throw new Error('This recording could not be read.');
        const done: Study[] = [];
        const texts = parts(s);
        if (texts.length > 1) jobs.set(id, { since: Date.now(), error: '', parts: texts.length });
        for (const text of texts) {
          const st = cleanStudy(await analyze(ctx.settings, text, localNow(new Date(s.at))));
          if (!st) throw new Error('The notes came back empty. Try again.');
          done.push(st);
        }
        if (!done.length) throw new Error('There is no text to read.');
        const row = shelf.row(id);
        if (!row) return; // deleted meanwhile
        s.study = joinStudies(done);
        row.state = 'done';
        if (!row.named && s.study.title) row.title = s.study.title;
        jobs.set(id, { since: 0, error: '' });
        await shelf.save(s);
        await shelf.saveRows();
      } catch (e) {
        if (shelf.row(id)) jobs.set(id, { since: 0, error: say(e) });
      }
      changed();
    },

    // Only ever called when the user picks one.
    async addReminder(s: Session, i: number) {
      const r = s.study?.reminders[i];
      if (!r || r.added) return;
      r.added = true;
      const at = r.at ?? '';
      // A time already gone by goes to Alerts quietly instead of popping up at once.
      ctx.settings.reminders.push({ id: newId(), text: r.text, at, done: false, shown: !!at && new Date(at).getTime() <= Date.now() });
      await ctx.save();
      ctx.phoneChanged();
      await shelf.save(s);
      changed();
    },
    async addNote(s: Session) {
      if (!s.study || s.noted) return;
      s.noted = true;
      ctx.settings.notes.push({ id: newId(), title: shelf.row(s.id)?.title ?? s.study.title, body: notesText(s.study), created: Date.now() });
      await ctx.save();
      ctx.phoneChanged();
      await shelf.save(s);
      changed();
    },
  };

  function settle(row: Row, s: Session) {
    row.secs = s.secs;
    row.state = s.study ? 'done' : 'saved';
    if (!row.named && row.title === 'Recording') row.title = clip(s.segs.find(g => g[1] !== 3)?.[2] ?? 'Recording', 48);
  }

  async function load() {
    const read = () => Promise.all(LISTS.map(async k => cleanRows(await ctx.load<unknown>(k, null))));
    let [a, b] = await read();
    // Nothing at all is either a first run or a hiccup: ask again, because starting from an empty list would lose everything.
    if (a.damaged && b.damaged && !a.rows.length && !b.rows.length) { await new Promise(r => setTimeout(r, 600)); [a, b] = await read(); }
    const rows = a.rows;
    if (a.damaged) for (const r of b.rows) if (!rows.some(x => x.id === r.id)) rows.push(r);
    rows.sort((x, y) => y.at - x.at);
    shelf.rows = rows;
    // Recordings that were cut off (app closed, phone off): keep what was saved.
    let fixed = a.damaged && rows.length > 0;
    for (const row of rows.filter(r => r.state === 'open')) {
      fixed = true;
      const s = await shelf.get(row.id);
      if (s && !hasText(s)) { shelf.rows = shelf.rows.filter(r => r !== row); opened.delete(row.id); await ctx.store('s.' + row.id, undefined).catch(() => {}); }
      else if (s) settle(row, s);
      else row.state = 'saved';
    }
    if (fixed) await shelf.saveRows().catch(e => ctx.debug(say(e)));
  }
  return shelf;
}
