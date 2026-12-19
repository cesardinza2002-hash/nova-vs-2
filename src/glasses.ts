// Builds the glasses screens (576 x 288 px, 27 px line height, green text, brightness 0-4).
import { pxTruncate, getTextWidth } from '@evenrealities/pretext';
import type { Agenda, Weather } from './data';

export const W = 576;
export const H = 288;
const PAD = 4;
const BORDER = 1;
const inner = (w: number) => w - 2 * (PAD + BORDER);

// Container ids for the home page (kept stable so text can be updated in place).
export const ID = { statusL: 1, statusR: 2, calendar: 3, todo: 4, music: 5, menu: 10, menuInfo: 11, page: 20 };

export type HomeData = {
  now: Date;
  weather: Weather | null;
  agenda: Agenda;
  todos: string[];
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

function todoText(todos: string[]): string {
  const w = inner(276);
  const list = todos.length ? todos.slice(0, 3).map(t => pxTruncate(`□ ${t}`, w)) : ['All done'];
  return [`TO-DO · ${todos.length}`, ...list].join('\n');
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
      { containerID: ID.todo, containerName: 'todo', xPosition: 300, yPosition: 36, width: 276, height: 118, ...box, content: todoText(d.todos), isEventCapture: 0 },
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
    NOTES: 'Notes and reminders.\nComes in a later build.',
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
