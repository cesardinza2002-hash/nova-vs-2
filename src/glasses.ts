// Builds the glasses screens (576 x 288 px, 27 px line height, green text, brightness 0-4).
import { pxTruncate, getTextWidth } from '@evenrealities/pretext';
import type { Agenda, Weather, Note, Reminder } from './data';
import type { Control, NowPlaying } from './spotify';
import { mmss } from './spotify';
import { ROWS, TILES, labelRow, labelY } from './grid';
import type { AppId } from './grid';

export const W = 576;
export const H = 288;
const PAD = 4;
const BORDER = 1;
const inner = (w: number) => w - 2 * (PAD + BORDER);

// Container ids (kept stable so text can be updated in place).
export const ID = { status: 1, input: 2, labels: 3, tiles: 10, page: 20, notesList: 30, notesInfo: 31, note: 32, reminder: 33, bigArt: 40, controls: 41, player: 42 };

export type MusicState = { connected: boolean; np: NowPlaying | null; error: string };

export const DAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const two = (n: number) => String(n).padStart(2, '0');

export function clockText(now: Date, weather: Weather | null): string {
  const time = `${two(now.getHours())}:${two(now.getMinutes())}`;
  const date = `${DAYS[now.getDay()]} ${now.getDate()} ${MONTHS[now.getMonth()]}`;
  const wx = weather ? `  ${weather.tempF}°F ${weather.label}` : '';
  return `${time}  ${date}${wx}`;
}

// '2026-12-19T18:30' -> '18:30' today, 'SUN 18:30' within a week, '24 DEC 18:30' later.
export function whenText(at: string, now = new Date()): string {
  if (!at) return '';
  const d = new Date(at);
  if (isNaN(d.getTime())) return '';
  const t = `${two(d.getHours())}:${two(d.getMinutes())}`;
  const days = Math.round((new Date(d).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) / 864e5);
  if (days === 0) return t;
  if (days === 1) return `TMRW ${t}`;
  if (days > 1 && days < 7) return `${DAYS[d.getDay()]} ${t}`;
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${t}`;
}

const box = { borderWidth: BORDER, borderColor: 2, borderRadius: 6, paddingLength: PAD };

// One status line, always the same box, so it can be updated in place.
export function statusText(now: Date, weather: Weather | null, unread: number | null): string {
  return clockText(now, weather) + (unread ? `   ● ${unread} email` : '');
}

export function homePage(status: string, selected: number) {
  const text = [
    { containerID: ID.status, containerName: 'status', xPosition: 0, yPosition: 0, width: 566, height: 31, paddingLength: 2, content: status, isEventCapture: 0 },
    ...Array.from({ length: ROWS }, (_, r) => ({
      containerID: ID.labels + r, containerName: `labels${r}`, xPosition: 0, yPosition: labelY(r), width: W, height: 28, paddingLength: 0, content: labelRow(r, selected), isEventCapture: 0,
    })),
    // Invisible swipe catcher: 2 px wide so the glasses' scroll bar has nowhere to show,
    // one line tall so every swipe is reported.
    { containerID: ID.input, containerName: 'input', xPosition: 573, yPosition: 2, width: 2, height: 28, paddingLength: 0, content: ' ', isEventCapture: 1 },
  ];
  const images = TILES.map((t, i) => ({ containerID: ID.tiles + i, containerName: `tile${i}`, xPosition: t.x, yPosition: t.y, width: t.w, height: t.h }));
  return {
    containerTotalNum: text.length + images.length,
    // Names are stacked above the icon pictures.
    imageObject: images.map((c, i) => ({ ...c, zOrderIndex: i })),
    textObject: text.map((c, i) => ({ ...c, zOrderIndex: images.length + i })),
  };
}

function textPage(content: string) {
  return {
    containerTotalNum: 1,
    textObject: [{ containerID: ID.page, containerName: 'page', xPosition: 0, yPosition: 0, width: W, height: H, ...box, paddingLength: 10, content, isEventCapture: 1 }],
  };
}

export function soonPage(id: AppId) {
  const text: Partial<Record<AppId, string>> = {
    ask: 'ASK\n\nTalk to Claude and read the answer here.\nNot built yet: it needs an API key first.',
    maps: 'MAPS\n\nSpeed, distance and arrival time.\nNot built yet.',
    record: 'RECORD\n\nLive captions, summary and notes.\nNot built yet: it uses the same key as Ask.',
  };
  return textPage(`${text[id] ?? ''}\n\nDouble-tap: Home`);
}

export function weatherPage(w: Weather | null) {
  if (!w) return textPage('WEATHER\n\nCould not get the weather.\nIt tries again every 10 minutes.\n\nDouble-tap: Home');
  const day = (name: string, d?: Weather['today']) => d ? `${name}   ${d.hi}° / ${d.lo}°   ${d.label}   rain ${d.rain}%` : '';
  return textPage(['WEATHER', '', `Now   ${w.tempF}°F ${w.label}`, '', day('Today', w.today), day('Tomorrow', w.tomorrow), '', 'Double-tap: Home'].join('\n'));
}

export function alertLines(agenda: Agenda, reminders: Reminder[], now = new Date()): string[] {
  const lines = reminders
    .filter(r => !r.done && r.at && new Date(r.at) <= now)
    .sort((a, b) => a.at.localeCompare(b.at))
    .map(r => `● REMINDER DUE  ${whenText(r.at, now)}  ${r.text}`);
  const hhmm = `${two(now.getHours())}:${two(now.getMinutes())}`;
  const next = agenda.connected ? agenda.today.find(e => /^\d\d:\d\d$/.test(e.time) && e.time >= hhmm) : undefined;
  if (next) lines.push(`● NEXT EVENT  ${next.time}  ${next.title}`);
  if (agenda.unread) lines.push(`● EMAIL  ${agenda.unread} unread`);
  return lines;
}

export function alertsPage(agenda: Agenda, reminders: Reminder[]) {
  const lines = alertLines(agenda, reminders);
  if (!lines.length) lines.push('Nothing needs you right now.');
  return textPage(['ALERTS', '', ...lines.map(l => pxTruncate(l, inner(W) - 12)), '', 'Double-tap: Home'].join('\n'));
}

// ---------- Notes ----------
export type NotesItem = { kind: 'reminder'; r: Reminder } | { kind: 'note'; n: Note };

export function notesItems(reminders: Reminder[], notes: Note[]): NotesItem[] {
  const open = reminders.filter(r => !r.done).sort((a, b) => (a.at || '9').localeCompare(b.at || '9'));
  const sorted = [...notes].sort((a, b) => b.created - a.created);
  return [...open.map(r => ({ kind: 'reminder' as const, r })), ...sorted.map(n => ({ kind: 'note' as const, n }))].slice(0, 20);
}

const LIST_W = 300;
function itemLabel(it: NotesItem): string {
  const w = LIST_W - 40;
  if (it.kind === 'reminder') return pxTruncate(`● ${it.r.at ? whenText(it.r.at) + '  ' : ''}${it.r.text}`, w);
  return pxTruncate(`□ ${it.n.title || it.n.body.split('\n')[0] || 'Untitled'}`, w);
}

export function notesPage(items: NotesItem[], title: 'NOTES' | 'REMINDERS') {
  if (!items.length) {
    return {
      containerTotalNum: 1,
      textObject: [{
        containerID: ID.page, containerName: 'page', xPosition: 0, yPosition: 0, width: W, height: H, ...box, paddingLength: 12,
        content: `${title}\n\nNothing here yet.\nAdd some on your phone in the\nNOVA screen of the Even app.\n\nDouble-tap: Home`, isEventCapture: 1,
      }],
    };
  }
  return {
    containerTotalNum: 2,
    listObject: [{
      containerID: ID.notesList, containerName: 'notes-list', xPosition: 0, yPosition: 0, width: LIST_W, height: H,
      borderWidth: 1, borderColor: 4, borderRadius: 6, paddingLength: 6,
      itemContainer: { itemCount: items.length, itemWidth: LIST_W - 20, isItemSelectBorderEn: 1, itemName: items.map(itemLabel) },
      isEventCapture: 1,
    }],
    textObject: [{
      containerID: ID.notesInfo, containerName: 'notes-info', xPosition: LIST_W + 12, yPosition: 0, width: W - LIST_W - 12, height: H, paddingLength: 8,
      content: [title, '', `${items.length} ${title === 'NOTES' ? 'saved' : 'open'}`, '', 'Tap: open', 'Double-tap: Home'].join('\n'),
      textColor: 2, isEventCapture: 0,
    }],
  };
}

export function notePage(it: NotesItem) {
  const text = it.kind === 'note'
    ? `${it.n.title || 'Note'}\n${'─'.repeat(12)}\n${it.n.body}\n\nDouble-tap: back`
    : `REMINDER${it.r.at ? '  ·  ' + whenText(it.r.at) : ''}\n${'─'.repeat(12)}\n${it.r.text}\n\nTap: mark done   Double-tap: back`;
  return {
    containerTotalNum: 1,
    textObject: [{
      containerID: ID.note, containerName: 'note', xPosition: 0, yPosition: 0, width: W, height: H, ...box, paddingLength: 12,
      content: text, isEventCapture: 1,
    }],
  };
}

export function reminderPopup(r: Reminder) {
  return {
    containerTotalNum: 1,
    textObject: [{
      containerID: ID.reminder, containerName: 'reminder', xPosition: 48, yPosition: 54, width: W - 96, height: 180,
      borderWidth: 2, borderColor: 4, borderRadius: 10, paddingLength: 12,
      content: `● REMINDER  ${whenText(r.at)}\n\n${r.text}\n\nTap: done   Double-tap: snooze 10 min`, isEventCapture: 1,
    }],
  };
}

// ---------- Music ----------
export const BIG_ART = 136;
// Phones don't let other apps change Spotify's volume, so those buttons only show when they work.
export const controlsFor = (np: NowPlaying | null): [string, Control][] => [
  ['Play/Pause', 'toggle'], ['▶▶  Next', 'next'], ['◀◀  Back', 'prev'],
  ...(np?.canSetVolume ? [['VOL +', 'volUp'], ['VOL -', 'volDown']] as [string, Control][] : []),
];

function bar(np: NowPlaying, width: number): string {
  const n = Math.max(6, Math.floor(width / Math.max(1, getTextWidth('■'))) - 1);
  const filled = np.durationMs ? Math.round((np.progressMs / np.durationMs) * n) : 0;
  return '■'.repeat(filled) + '□'.repeat(n - filled);
}

export function playerText(m: MusicState): string {
  const w = inner(W - 152);
  if (!m.np) return ['MUSIC', '', m.error || 'Nothing playing.', 'Start music in Spotify on your phone,', 'then come back here.', '', 'Double-tap: Home'].map(l => pxTruncate(l, w)).join('\n');
  const np = m.np;
  const left = mmss(np.progressMs);
  const right = mmss(np.durationMs);
  return [
    pxTruncate(`${np.isPlaying ? '▶ PLAYING' : '││ PAUSED'}${np.device ? '  ·  ' + np.device : ''}`, w),
    pxTruncate(np.title, w),
    pxTruncate(np.artist, w),
    np.context ? pxTruncate(`From  ${np.context}`, w) : '',
    `${left}  ${bar(np, w - getTextWidth(`${left}    ${right}`))}  ${right}`,
    '',
    np.canSetVolume ? `VOL ${np.volume ?? 0}%` : 'VOLUME  use your phone buttons',
    m.error ? pxTruncate(`! ${m.error}`, w) : np.upNext ? pxTruncate(`UP NEXT  ${np.upNext}`, w) : '',
  ].join('\n');
}

export function musicPage(m: MusicState) {
  if (!m.connected) {
    return {
      containerTotalNum: 1,
      textObject: [{
        containerID: ID.page, containerName: 'page', xPosition: 0, yPosition: 0, width: W, height: H, ...box, paddingLength: 12,
        content: 'MUSIC\n\nSpotify is not connected yet.\nOn your phone, open NOVA in the Even app\nand tap Connect Spotify.\n\nDouble-tap: Home', isEventCapture: 1,
      }],
    };
  }
  const hasArt = !!m.np?.coverUrl;
  return {
    containerTotalNum: hasArt ? 3 : 2,
    listObject: [{
      containerID: ID.controls, containerName: 'controls', xPosition: 0, yPosition: 144, width: 148, height: H - 144,
      borderWidth: 1, borderColor: 4, borderRadius: 6, paddingLength: 4,
      itemContainer: { itemCount: controlsFor(m.np).length, itemWidth: 136, isItemSelectBorderEn: 1, itemName: controlsFor(m.np).map(c => c[0]) },
      isEventCapture: 1,
    }],
    textObject: [{
      containerID: ID.player, containerName: 'player', xPosition: 152, yPosition: 0, width: W - 152, height: H, ...box,
      content: playerText(m), isEventCapture: 0,
    }],
    ...(hasArt ? { imageObject: [{ containerID: ID.bigArt, containerName: 'big-art', xPosition: 4, yPosition: 4, width: BIG_ART, height: BIG_ART }] } : {}),
  };
}

// ---------- Calendar (full day) and To-do pages ----------
export function calendarPage(agenda: Agenda) {
  const w = inner(W);
  const items = agenda.today.length ? agenda.today : [{ time: '', title: 'Nothing else today' }];
  const lines = ['CALENDAR · TODAY', ...items.map(e => pxTruncate(e.time ? `${e.time}  ${e.title}` : `       ${e.title}`, w))];
  if (agenda.tomorrow) lines.push('', pxTruncate(`TOMORROW  ${agenda.tomorrow}`, w));
  lines.push('', 'Swipe: scroll   Double-tap: Home');
  return {
    containerTotalNum: 1,
    textObject: [{ containerID: ID.page, containerName: 'page', xPosition: 0, yPosition: 0, width: W, height: H, ...box, paddingLength: 10, content: lines.join('\n'), isEventCapture: 1 }],
  };
}

export function todoPage(todos: string[]) {
  if (!todos.length) {
    return {
      containerTotalNum: 1,
      textObject: [{ containerID: ID.page, containerName: 'page', xPosition: 0, yPosition: 0, width: W, height: H, ...box, paddingLength: 12,
        content: 'TO-DO\n\nAll done.\nAdd to-dos on your phone in the NOVA screen.\n\nDouble-tap: Home', isEventCapture: 1 }],
    };
  }
  return {
    containerTotalNum: 2,
    listObject: [{
      containerID: ID.notesList, containerName: 'todo-list', xPosition: 0, yPosition: 0, width: LIST_W, height: H,
      borderWidth: 1, borderColor: 4, borderRadius: 6, paddingLength: 6,
      itemContainer: { itemCount: Math.min(todos.length, 20), itemWidth: LIST_W - 20, isItemSelectBorderEn: 1, itemName: todos.slice(0, 20).map(t => pxTruncate(`□ ${t}`, LIST_W - 40)) },
      isEventCapture: 1,
    }],
    textObject: [{
      containerID: ID.notesInfo, containerName: 'todo-info', xPosition: LIST_W + 12, yPosition: 0, width: W - LIST_W - 12, height: H, paddingLength: 8,
      content: ['TO-DO', '', `${todos.length} left`, '', 'Tap: mark done', 'Double-tap: Home'].join('\n'), textColor: 2, isEventCapture: 0,
    }],
  };
}
