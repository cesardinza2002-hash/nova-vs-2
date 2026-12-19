// Builds the glasses screens (576 x 288 px, 27 px line height, green text, brightness 0-4).
import { pxTruncate, getTextWidth } from '@evenrealities/pretext';
import type { Agenda, Weather, Note, Reminder } from './data';

export const W = 576;
export const H = 288;
const PAD = 4;
const BORDER = 1;
const inner = (w: number) => w - 2 * (PAD + BORDER);

// Container ids for the home page (kept stable so text can be updated in place).
export const ID = { statusL: 1, statusR: 2, calendar: 3, todo: 4, music: 5, menu: 10, menuInfo: 11, page: 20, notesList: 30, notesInfo: 31, note: 32, reminder: 33 };

export type HomeData = {
  now: Date;
  weather: Weather | null;
  agenda: Agenda;
  todos: string[];
  nextReminder: Reminder | null;
};

export const PAGES = ['HOME', 'ASK', 'MUSIC', 'ALERTS', 'MAPS', 'NOTES', 'RECORD'] as const;
export type PageName = (typeof PAGES)[number];

const DAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const two = (n: number) => String(n).padStart(2, '0');

export function clockText(now: Date, weather: Weather | null): string {
  const time = `${two(now.getHours())}:${two(now.getMinutes())}`;
  const date = `${DAYS[now.getDay()]} ${now.getDate()} ${MONTHS[now.getMonth()]}`;
  const wx = weather ? `  ${weather.tempF}°F ${weather.label}` : '';
  return `${time}  ${date}${wx}`;
}

// Right-align the clock by moving its container, since text is left-aligned.
function clockBox(text: string) {
  const width = Math.min(getTextWidth(text) + 2 * 2 + 14, 400);
  return { xPosition: W - width, width };
}

function statusLeft(unread: number | null) {
  return unread && unread > 0 ? `≡   ● ${unread} email` : '≡';
}

function calendarText(agenda: Agenda): string {
  const w = inner(292);
  const lines = ['CALENDAR · TODAY'];
  const items = agenda.today.length ? agenda.today : [{ time: '', title: 'Nothing else today' }];
  const room = agenda.tomorrow ? 6 : 7;
  for (const e of items.slice(0, room)) {
    lines.push(pxTruncate(e.time ? `${e.time}  ${e.title}` : `       ${e.title}`, w));
  }
  if (agenda.tomorrow) lines.push(pxTruncate(`TOMORROW  ${agenda.tomorrow}`, w));
  return lines.join('\n');
}

function todoText(todos: string[], next: Reminder | null): string {
  const w = inner(276);
  const room = next ? 2 : 3;
  const list = todos.length ? todos.slice(0, room).map(t => pxTruncate(`□ ${t}`, w)) : ['All done'];
  if (next) list.push(pxTruncate(`● ${whenText(next.at)} ${next.text}`, w));
  return [`TO-DO · ${todos.length}`, ...list].join('\n');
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

function musicText(): string {
  return ['MUSIC', '♪ Spotify connects', '   in the next build', '◀◀    ▶    ▶▶'].join('\n');
}

const box = { borderWidth: BORDER, borderColor: 2, borderRadius: 6, paddingLength: PAD };

export function homePage(d: HomeData) {
  const clock = clockText(d.now, d.weather);
  const cb = clockBox(clock);
  return {
    containerTotalNum: 5,
    textObject: [
      { containerID: ID.statusL, containerName: 'status-left', xPosition: 0, yPosition: 0, width: 200, height: 33, paddingLength: 2, content: statusLeft(d.agenda.unread), isEventCapture: 0 },
      { containerID: ID.statusR, containerName: 'status-right', xPosition: cb.xPosition, yPosition: 0, width: cb.width, height: 33, paddingLength: 2, content: clock, isEventCapture: 0 },
      { containerID: ID.calendar, containerName: 'calendar', xPosition: 0, yPosition: 36, width: 292, height: 252, ...box, content: calendarText(d.agenda), isEventCapture: 1 },
      { containerID: ID.todo, containerName: 'todo', xPosition: 300, yPosition: 36, width: 276, height: 118, ...box, content: todoText(d.todos, d.nextReminder), isEventCapture: 0 },
      { containerID: ID.music, containerName: 'music', xPosition: 300, yPosition: 160, width: 276, height: 128, ...box, content: musicText(), textColor: 3, isEventCapture: 0 },
    ],
  };
}

export function menuPage(selected: number) {
  return {
    containerTotalNum: 2,
    listObject: [{
      containerID: ID.menu, containerName: 'menu', xPosition: 0, yPosition: 0, width: 220, height: H,
      borderWidth: 1, borderColor: 4, borderRadius: 6, paddingLength: 6,
      itemContainer: { itemCount: PAGES.length, itemWidth: 200, isItemSelectBorderEn: 1, itemName: [...PAGES] },
      isEventCapture: 1,
    }],
    textObject: [{
      containerID: ID.menuInfo, containerName: 'menu-info', xPosition: 236, yPosition: 0, width: 340, height: H, paddingLength: 8,
      content: menuInfo(selected), textColor: 2, isEventCapture: 0,
    }],
  };
}

export function menuInfo(selected: number): string {
  void selected;
  return ['NOVA', '', 'Swipe: move', 'Tap: open', 'Double-tap: back to Home'].join('\n');
}

export function placeholderPage(name: PageName) {
  const text: Record<string, string> = {
    ASK: 'Chat with Claude.\nComes with the voice build.',
    MUSIC: 'Spotify player.\nComes when Spotify is connected.',
    ALERTS: 'Your notifications list.\nThe G2 still pops up new ones.',
    MAPS: 'Mini map, search and ETA.\nComes in a later build.',
    RECORD: 'Record & analyze sessions.\nComes in a later build.',
  };
  return {
    containerTotalNum: 1,
    textObject: [{
      containerID: ID.page, containerName: 'page', xPosition: 0, yPosition: 0, width: W, height: H, ...box, paddingLength: 12,
      content: `${name}\n\n${text[name] ?? ''}\n\nHold: menu   Double-tap: Home`, isEventCapture: 1,
    }],
  };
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

export function notesPage(items: NotesItem[]) {
  if (!items.length) {
    return {
      containerTotalNum: 1,
      textObject: [{
        containerID: ID.page, containerName: 'page', xPosition: 0, yPosition: 0, width: W, height: H, ...box, paddingLength: 12,
        content: 'NOTES\n\nNo notes or reminders yet.\nAdd them on your phone in the\nNOVA screen of the Even app.\n\nHold: menu   Double-tap: Home', isEventCapture: 1,
      }],
    };
  }
  const reminders = items.filter(i => i.kind === 'reminder').length;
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
      content: ['NOTES', '', `● ${reminders} reminder${reminders === 1 ? '' : 's'}`, `□ ${items.length - reminders} note${items.length - reminders === 1 ? '' : 's'}`, '', 'Tap: open', 'Double-tap: Home'].join('\n'),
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
