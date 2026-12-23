// Record: a class, presentation or conversation, with live captions and study material afterwards.
import { pxTruncate } from '@evenrealities/pretext';
import { listPage, swipeCatcher, textPage } from '../app';
import type { MakeApp, Page } from '../app';
import { whenText } from '../glasses';
import { serverReady } from '../server';
import { startLive, CAPTION_LINES, CAPTION_W } from './record-live';
import type { Live } from './record-live';
import { mountRecord } from './record-phone';
import { makeShelf, say } from './record-store';
import { about, clock, dayOf, hasText, timeOf, transcriptText, wrap } from './record-text';
import type { Row, Session } from './record-text';

type View =
  | { kind: 'list' } | { kind: 'consent'; at: number } | { kind: 'message'; text: string }
  | { kind: 'live' } | { kind: 'stop' } | { kind: 'finishing' }
  | { kind: 'thinking'; id: string } | { kind: 'menu'; id: string; s: Session | null }
  | { kind: 'read'; s: Session; title: string; lines: string[]; page: number }
  | { kind: 'cards'; s: Session; i: number; answer: boolean }
  | { kind: 'reminders'; s: Session };

const UPPER = 4;                         // lines above; a suggestion borrows these
const LOWER = CAPTION_LINES - UPPER;     // newest lines, never covered
const READ_W = 540, READ_LINES = 8;
const GIVE_UP_MS = 5 * 60_000;           // after leaving, how long to keep trying the server
const BOX = { head: [64, 'head'], note: [65, 'note'], upper: [66, 'upper'], lower: [67, 'lower'], page: [60, 'page'] } as const;
type Box = keyof typeof BOX;

const make: MakeApp = ctx => {
  const shelf = makeShelf(ctx);
  let view: View = { kind: 'list' };
  let live: Live | null = null;
  let choices: (() => void)[] = [];      // what each row of the list on the glasses does
  let sent: Partial<Record<Box, string>> = {};
  let shownRows = '', shownMenu = '';
  let unmount = () => {}; // the phone screen can be built again

  const go = (v: View) => { view = v; ctx.redraw(); };
  const put = (box: Box, content: string) => { if (sent[box] !== content) { sent[box] = content; ctx.setText(BOX[box][0], BOX[box][1], content); } };

  // ---------- recording ----------
  async function start() {
    if (!serverReady(ctx.settings)) { go({ kind: 'message', text: 'The NOVA server is not set up yet.\nIt writes down what is said. Set it up on\nyour phone, in the NOVA screen.' }); return; }
    if (ctx.settings.micOff) { go({ kind: 'message', text: 'The microphone is switched off on your\nphone. Turn it on there first.' }); return; }
    const l = live = startLive(ctx, shelf, { changed: paint, tooLong: stopAndStudy });
    go({ kind: 'live' });
    const problem = await l.begin();
    if (live !== l) return;
    if (problem) { live = null; go({ kind: 'message', text: wrap(problem, READ_W).join('\n') }); return; }
    paint();
  }
  // Leaving: the microphone stops now; the last phrases are still written down in the background.
  function leave() {
    const l = live;
    if (!l) return;
    live = null;
    l.finish().catch(e => ctx.debug(say(e)));
    setTimeout(l.giveUp, GIVE_UP_MS);
  }
  async function stopAndStudy() {
    const l = live;
    if (!l || l.over) return;
    go({ kind: 'finishing' });
    let problem = '';
    try { await l.finish(); } catch (e) { problem = say(e); }
    const looking = live === l; // false when the user left meanwhile; the notes are made anyway
    if (looking) live = null;
    if (!hasText(l.s)) {
      if (looking) go({ kind: 'message', text: l.s.lost ? 'The speech could not be written down,\nso there is nothing to save.' : 'Nothing was heard, so nothing was saved.' });
      return;
    }
    if (problem) { if (looking) go({ kind: 'message', text: wrap(problem + '\n\nThis recording stays here only until NOVA closes. Copy it on your phone now.', READ_W).join('\n') }); return; }
    study(l.s.id, looking);
  }
  async function study(id: string, looking: boolean) {
    if (looking) go({ kind: 'thinking', id });
    await shelf.study(id);
    if (view.kind === 'thinking' && view.id === id) openSession(id);
  }

  // ---------- what the live screen says ----------
  const headText = (l: Live) => `${l.paused ? '││ PAUSED' : l.hearing() ? '● REC' : '○ STARTING'}  ${clock(l.elapsed())}`;
  function noteText(l: Live): string {
    const lost = l.s.lost >= 1 ? `${about(l.s.lost)} lost` : '';
    const late = l.behind >= 20 || l.problem ? `catching up, ${about(l.behind)} behind` : '';
    const quiet = l.noSound() >= 15 ? `no sound for ${about(l.noSound())}` : '';
    return pxTruncate([l.unsaved ? '! not saved' : '', quiet, late, lost].filter(Boolean).join(' · ') || ' ', 376);
  }
  function upperText(l: Live): string {
    const card = (head: string, body: string) => [head, ...wrap(body, CAPTION_W - 34)].slice(0, UPPER).map(t => `│ ${t}`).join('\n');
    if (Date.now() < l.alert.until) return card(l.alert.head, l.alert.body);
    if (Date.now() < l.cardUntil) {
      return l.ideas.length ? card(`SUGGESTION ${l.idea + 1} of ${l.ideas.length}`, l.ideas[l.idea]) : card('SUGGESTIONS', 'None yet. They come as people talk.');
    }
    if (l.paused) return card('PAUSED', (l.micProblem || 'Nothing is being recorded.') + '\nTap: go on · Double-tap: finish');
    if (!l.lines.length) return card(l.starting ? 'Starting the microphone…' : 'LISTENING', 'Tap: pause · Swipe: suggestions\nDouble-tap: finish');
    const old = l.lines.slice(0, -LOWER).slice(-UPPER);
    return [...Array(UPPER - old.length).fill(' '), ...old].join('\n');
  }
  const lowerText = (l: Live) => l.lines.slice(-LOWER).join('\n') || ' ';
  const stopText = (l: Live) => `Finish this recording?\n\n${headText(l)}${l.paused ? '' : '   (still recording)'}\n\nTap: stop and analyze\nDouble-tap: keep recording`;
  function finishText(l: Live) {
    const wait = l.behind >= 1 ? `Writing down the last ${about(l.behind)}…` : 'Saving…';
    return ['● FINISHING', '', wait, 'The microphone is off.', l.problem ? pxTruncate(`! ${l.problem}`, READ_W) : '', '', l.behind >= 1 ? 'Tap: skip what is still waiting' : '', 'Double-tap: list'].join('\n');
  }
  function thinkText(id: string) {
    const job = shelf.jobs.get(id), since = job?.since;
    return `● MAKING YOUR NOTES   ${since ? clock((Date.now() - since) / 1000) : ''}\n\nSummary, notes and flashcards.\n${job?.parts ? `Very long: it is read in ${job.parts} parts.` : 'This can take a few minutes.'}\n\nYour transcript is already saved.\nYou can leave; keep NOVA open.\n\nDouble-tap: list`;
  }

  // Small changes only, at most twice a second. Under a pop-up core ignores these and draws page() afterwards.
  let lastPaint = 0, later: ReturnType<typeof setTimeout> | null = null;
  function paint() {
    if (later) return;
    const wait = 500 - (Date.now() - lastPaint);
    if (wait > 0) { later = setTimeout(() => { later = null; paint(); }, wait); return; }
    lastPaint = Date.now();
    if (view.kind === 'thinking') put('page', thinkText(view.id));
    if (!live) return;
    if (view.kind === 'live') { put('head', headText(live)); put('note', noteText(live)); put('upper', upperText(live)); put('lower', lowerText(live)); }
    if (view.kind === 'stop') put('page', stopText(live));
    if (view.kind === 'finishing') put('page', finishText(live));
  }

  // ---------- pages ----------
  function livePage(l: Live): Page {
    sent = { head: headText(l), note: noteText(l), upper: upperText(l), lower: lowerText(l) };
    const box = (b: Box, x: number, y: number, width: number, height: number) => ({ containerID: BOX[b][0], containerName: BOX[b][1], xPosition: x, yPosition: y, width, height, paddingLength: 0, content: sent[b], isEventCapture: 0 });
    return { containerTotalNum: 5, textObject: [box('head', 4, 2, 180, 28), box('note', 188, 2, 380, 28), box('upper', 4, 36, 566, 108), box('lower', 4, 144, 566, 138), swipeCatcher] };
  }
  // One framed box whose text always fits, so it never scrolls by itself and every swipe reaches us.
  function still(content: string): Page {
    sent = { page: content };
    const p = textPage(content);
    return { containerTotalNum: 2, textObject: [{ ...p.textObject![0], isEventCapture: 0 }, swipeCatcher] };
  }
  function rowsPage(rows: [string, () => void][], info: string[]): Page {
    choices = rows.map(r => r[1]);
    return listPage(rows.map(r => pxTruncate(r[0], 330)), info);
  }
  const rowTitle = (r: Row) => {
    const today = new Date(r.at).toDateString() === new Date().toDateString();
    return `${today ? timeOf(r.at) : dayOf(r.at)}  ${shelf.busy.has(r.id) ? 'Saving… ' : ''}${r.title}`;
  };
  // The glasses show 20 rows at most.
  const homeRows = () => shelf.rows.length > 19 ? shelf.rows.slice(0, 18) : shelf.rows;

  function openSession(id: string) {
    shelf.get(id).then(s => go({ kind: 'menu', id, s }));
  }
  const read = (s: Session, title: string, text: string) => go({ kind: 'read', s, title, lines: wrap(text, READ_W), page: 0 });

  const menuKey = (id: string) => { const r = shelf.row(id), j = shelf.jobs.get(id); return [r?.title, r?.state, !!j?.since, j?.error, shelf.busy.has(id)].join('|'); };
  function menuPage(id: string, s: Session | null): Page {
    shownMenu = menuKey(id);
    const row = shelf.row(id);
    if (!s || !row) return still('This recording could not be read.\nYou can delete it on your phone.\n\nDouble-tap: back');
    const job = shelf.jobs.get(id), st = s.study;
    const rows: [string, () => void][] = [];
    if (st) {
      rows.push(['Summary', () => read(s, 'SUMMARY', st.summary || 'No summary.')], [`Notes (${st.notes.length})`, () => read(s, 'NOTES', st.notes.map(n => `• ${n}`).join('\n') || 'No notes.')]);
      rows.push([`Flashcards (${st.flashcards.length})`, () => st.flashcards.length ? go({ kind: 'cards', s, i: 0, answer: false }) : read(s, 'FLASHCARDS', 'Nothing here to memorize.')]);
      if (st.reminders.length) rows.push([`Suggested reminders (${st.reminders.length})`, () => go({ kind: 'reminders', s })]);
    } else if (!shelf.busy.has(id) && hasText(s)) rows.push([job?.since ? '● Making your notes…' : job?.error ? '● Try the analysis again' : '● Analyze', () => study(id, true)]);
    rows.push(['Transcript', () => read(s, 'TRANSCRIPT', transcriptText(s))]);
    const w = 176;
    return rowsPage(rows, [
      ...wrap(row.title, w).slice(0, 3), `${dayOf(row.at)} ${timeOf(row.at)}`, clock(s.secs),
      ...(job?.error && !st ? wrap(`! ${job.error}`, w).slice(0, 4) : s.lost >= 1 ? ['', `${about(s.lost)} missing`] : []), 'Double-tap: back',
    ]);
  }
  const pagesOf = (v: { lines: string[] }) => Math.max(1, Math.ceil(v.lines.length / READ_LINES));
  function readText(v: Extract<View, { kind: 'read' }>) {
    const n = pagesOf(v), at = v.page * READ_LINES;
    const head = `${v.title}   ${v.page + 1} of ${n}${n > 1 ? '   ·   Swipe: turn' : ''}${n > 10 ? '   Tap: skip 10' : ''}`;
    return [head, ...v.lines.slice(at, at + READ_LINES)].join('\n');
  }
  function cardText(v: Extract<View, { kind: 'cards' }>) {
    const cards = v.s.study!.flashcards, c = cards[v.i];
    const q = wrap(c.q, READ_W), a = wrap(c.a, READ_W);
    const short = q.length > 2 ? [q[0], pxTruncate(q.slice(1).join(' '), READ_W)] : q;
    return [`CARD ${v.i + 1} of ${cards.length}   ·   Swipe: next`, ...(v.answer ? [...short, '─'.repeat(8), ...a.slice(0, 5)] : ['', ...q.slice(0, 5), '', 'Tap: answer'])].join('\n');
  }

  function page(): Page {
    const v = view;
    switch (v.kind) {
      case 'consent': v.at = Date.now(); return still('NEW RECORDING\n\nFlorida law: everyone must agree to be\nrecorded. Ask out loud first.\nNever record at the hospital.\n\nTap: everyone agreed, start now\nDouble-tap: cancel');
      case 'message': return still(`RECORD\n\n${v.text}\n\nDouble-tap: back`);
      case 'live': if (live) return livePage(live); break;
      case 'stop': if (live) return still(stopText(live)); break;
      case 'finishing': if (live) return still(finishText(live)); break;
      case 'thinking': return still(thinkText(v.id));
      case 'menu': return menuPage(v.id, v.s);
      case 'read': return still(readText(v));
      case 'cards': return still(cardText(v));
      case 'reminders': return rowsPage(
        v.s.study!.reminders.slice(0, 20).map((r, i) => [`${r.added ? '●' : '○'} ${r.at ? whenText(r.at) + '  ' : ''}${r.text}`, () => { shelf.addReminder(v.s, i).catch(e => ctx.debug(say(e))).then(() => { if (view === v) ctx.redraw(); }); }]),
        ['REMINDERS', '', 'Tap: add it', '', '○ not added', '● added', '', 'Double-tap:', 'back']);
    }
    const rows = homeRows();
    shownRows = rows.map(rowTitle).join('\n');
    return rowsPage([
      ['● New recording', () => go({ kind: 'consent', at: Date.now() })],
      ...rows.map((r): [string, () => void] => [rowTitle(r), () => shelf.jobs.get(r.id)?.since ? go({ kind: 'thinking', id: r.id }) : openSession(r.id)]),
      ...(shelf.rows.length > rows.length ? [['Older ones: on your phone', () => {}] as [string, () => void]] : []),
    ], ['RECORD', '', `${shelf.rows.length} saved`, '', 'Tap: open', 'Double-tap:', 'Home']);
  }

  shelf.watch(() => {
    if (view.kind === 'list' && homeRows().map(rowTitle).join('\n') !== shownRows) ctx.redraw();
    if (view.kind === 'menu' && menuKey(view.id) !== shownMenu) ctx.redraw(); // analyzed, renamed or deleted on the phone
  });
  // The phone may put NOVA to sleep without warning: save what there is.
  document.addEventListener('visibilitychange', () => { if (document.hidden) live?.save(); });

  return {
    page,
    open() { view = { kind: 'list' }; shelf.start().catch(e => ctx.debug(say(e))).then(() => shelf.changed()); },
    close() { leave(); view = { kind: 'list' }; },
    second: paint,
    tap(index) {
      const v = view;
      if (index !== null) { if (v.kind === 'list' || v.kind === 'menu' || v.kind === 'reminders') choices[index]?.(); return; }
      switch (v.kind) {
        case 'consent': if (Date.now() - v.at > 800) start(); break; // not by the same tap that opened it
        case 'live': if (live && !live.starting) { if (live.paused) live.resume(); else live.pause(); paint(); } break;
        case 'stop': stopAndStudy(); break;
        case 'finishing': live?.giveUp(); break;
        case 'cards': v.answer = !v.answer; put('page', cardText(v)); break;
        case 'read': if (pagesOf(v) > 10) { v.page = v.page === pagesOf(v) - 1 ? 0 : Math.min(pagesOf(v) - 1, v.page + 10); put('page', readText(v)); } break;
      }
    },
    swipe(dir) {
      const v = view;
      if (v.kind === 'live') { live?.turnIdea(dir); paint(); }
      if (v.kind === 'read') { v.page = Math.min(pagesOf(v) - 1, Math.max(0, v.page + dir)); put('page', readText(v)); }
      if (v.kind === 'cards') { const n = v.s.study!.flashcards.length; v.i = (v.i + dir + n) % n; v.answer = false; put('page', cardText(v)); }
    },
    back() {
      const v = view;
      switch (v.kind) {
        case 'list': return false;
        case 'live': if (live?.starting) { leave(); go({ kind: 'list' }); } else go({ kind: 'stop' }); return true;
        case 'stop': go({ kind: 'live' }); return true;
        case 'finishing': if (live) setTimeout(live.giveUp, GIVE_UP_MS); live = null; go({ kind: 'list' }); return true;
        case 'read': case 'cards': case 'reminders': openSession(v.s.id); return true;
        default: go({ kind: 'list' }); return true;
      }
    },
    mountPhone(el) { unmount(); unmount = mountRecord(el, ctx, shelf, () => { if (live) { leave(); go({ kind: 'list' }); } }); },
  };
};
export default make;
