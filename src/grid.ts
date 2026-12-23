// Home: a 5 x 3 grid of app icons. Icons are drawn here and sent as four image tiles
// (the glasses allow four images per page); names are real text so they show instantly.
import { getTextWidth } from '@evenrealities/pretext';
import { paintIcon } from './icons';
import type { Live } from './icons';

export type AppId = 'calendar' | 'todo' | 'notes' | 'reminders' | 'music' | 'weather' | 'alerts' | 'ask' | 'maps' | 'record' | 'translate' | 'briefing';
type App = { id: AppId; label: string };

export const APPS: App[] = [
  { id: 'calendar', label: 'Calendar' },
  { id: 'todo', label: 'To-do' },
  { id: 'notes', label: 'Notes' },
  { id: 'reminders', label: 'Reminders' },
  { id: 'music', label: 'Music' },
  { id: 'weather', label: 'Weather' },
  { id: 'alerts', label: 'Alerts' },
  { id: 'ask', label: 'Ask' },
  { id: 'maps', label: 'Maps' },
  { id: 'record', label: 'Record' },
  { id: 'translate', label: 'Translate' },
  { id: 'briefing', label: 'Briefing' },
];

export const COLS = 5;
export const ROWS = 3;
const TOP = 32;
const CELL_W = 576 / COLS;
const CELL_H = 85;
const BOX = 56; // room for the selected (largest) icon

export const labelY = (row: number) => TOP + row * CELL_H + 57;

// One line of names, each centred under its icon by padding with spaces. The selected one gets brackets.
export function labelRow(row: number, selected: number): string {
  const space = Math.max(1, getTextWidth(' '));
  let line = '';
  APPS.slice(row * COLS, row * COLS + COLS).forEach((a, col) => {
    const text = row * COLS + col === selected ? `[${a.label}]` : a.label;
    const start = col * CELL_W + (CELL_W - getTextWidth(text)) / 2;
    line += ' '.repeat(Math.max(0, Math.round((start - getTextWidth(line)) / space))) + text;
  });
  return line || ' ';
}

export const TILES = [0, 1, 2, 3].map(i => ({ x: (i % 2) * 288, y: TOP + Math.floor(i / 2) * 128, w: 288, h: 128 }));

const centre = (i: number) => ({ x: Math.round((i % COLS + 0.5) * CELL_W), y: TOP + Math.floor(i / COLS) * CELL_H + BOX / 2 });

function onTile(tile: number, i: number) {
  const t = TILES[tile];
  const c = centre(i);
  return c.x + BOX / 2 > t.x && c.x - BOX / 2 < t.x + t.w && c.y + BOX / 2 > t.y && c.y - BOX / 2 < t.y + t.h;
}

export const hasSelected = (tile: number, selected: number) => selected >= 0 && onTile(tile, selected);

// Everything that changes how a tile looks: only tiles whose key changed are sent again.
export function tileKey(tile: number, selected: number, live: Live): string {
  return APPS.map((a, i) => !onTile(tile, i) ? '' : (i === selected ? '*' : '-')
    + (a.id === 'calendar' ? live.weekday + live.date : a.id === 'alerts' ? live.badge : '')).join();
}

const cache = new Map<string, number[]>();
export async function tileBytes(tile: number, selected: number, live: Live): Promise<number[]> {
  const key = `${tile}:${tileKey(tile, selected, live)}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const t = TILES[tile];
  const c = document.createElement('canvas');
  c.width = t.w;
  c.height = t.h;
  const g = c.getContext('2d')!;
  g.fillStyle = '#000';
  g.fillRect(0, 0, t.w, t.h);
  g.translate(-t.x, -t.y);
  APPS.forEach((a, i) => { if (onTile(tile, i)) { const p = centre(i); paintIcon(g, a.id, p.x, p.y, i === selected, live); } });
  const png: Blob = await new Promise((res, rej) => c.toBlob(b => (b ? res(b) : rej(new Error('icon image'))), 'image/png'));
  const bytes = Array.from(new Uint8Array(await png.arrayBuffer()));
  if (cache.size > 80) cache.clear(); // the date and the Alerts count keep making new ones
  cache.set(key, bytes);
  return bytes;
}
