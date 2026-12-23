// Home: a 5 x 3 grid of app icons. Icons are drawn here and sent as four image tiles
// (the glasses allow four images per page); names are real text so they show instantly.
import { getTextWidth } from '@evenrealities/pretext';

export type AppId = 'calendar' | 'todo' | 'notes' | 'reminders' | 'music' | 'weather' | 'alerts' | 'ask' | 'maps' | 'record';
type App = { id: AppId; label: string; soon?: boolean; draw: string; dots?: [number, number, number][] };

// Icons are strokes on a 24 x 24 board; dots are filled circles [x, y, radius].
export const APPS: App[] = [
  { id: 'calendar', label: 'Calendar', draw: 'M4 6h16v14H4z M4 10h16 M8 3v4 M16 3v4', dots: [[8.5, 14, 1.3], [12, 14, 1.3], [15.5, 14, 1.3]] },
  { id: 'todo', label: 'To-do', draw: 'M4 4h16v16H4z M8 12l3 3 5-6' },
  { id: 'notes', label: 'Notes', draw: 'M6 3h9l4 4v14H6z M9 11h7 M9 15h7' },
  { id: 'reminders', label: 'Reminders', draw: 'M12 5a8 8 0 1 0 .01 0z M12 9v4l3 2 M4 5l3-2 M20 5l-3-2' },
  { id: 'music', label: 'Music', draw: 'M9 17V5l10-2v12', dots: [[6.7, 17.5, 2.8], [16.7, 15.5, 2.8]] },
  { id: 'weather', label: 'Weather', draw: 'M7 19a4 4 0 0 1 .3-8 5.5 5.5 0 0 1 10.4 1.2A3.5 3.5 0 0 1 17.5 19z M17 3v2 M21.5 7h-2' },
  { id: 'alerts', label: 'Alerts', draw: 'M5 17h14l-2-3v-4a5 5 0 0 0-10 0v4z M10 20h4 M12 3v2' },
  { id: 'ask', label: 'Ask', soon: true, draw: 'M4 5h16v11h-9l-4 4v-4H4z', dots: [[8.5, 10.5, 1.2], [12, 10.5, 1.2], [15.5, 10.5, 1.2]] },
  { id: 'maps', label: 'Maps', soon: true, draw: 'M12 21c-4-5-6-8-6-11a6 6 0 0 1 12 0c0 3-2 6-6 11z', dots: [[12, 10, 2]] },
  { id: 'record', label: 'Record', soon: true, draw: 'M9 6a3 3 0 0 1 6 0v5a3 3 0 0 1-6 0z M5 11a7 7 0 0 0 14 0 M12 18v3' },
];

export const COLS = 5;
export const ROWS = 3;
const TOP = 32;
const CELL_W = 576 / COLS;
const CELL_H = 85;
const BOX_W = 62;
const BOX_H = 53;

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

function boxOf(i: number) {
  return { x: (i % COLS) * CELL_W + (CELL_W - BOX_W) / 2, y: TOP + Math.floor(i / COLS) * CELL_H + 2 };
}

// Which highlight (if any) a tile has to show: used to re-send only tiles that changed.
export function tileState(tile: number, selected: number): number {
  if (selected < 0) return -1;
  const t = TILES[tile];
  const b = boxOf(selected);
  const hit = b.x < t.x + t.w && b.x + BOX_W > t.x && b.y < t.y + t.h && b.y + BOX_H > t.y;
  return hit ? selected : -1;
}

const cache = new Map<string, number[]>();
export async function tileBytes(tile: number, selected: number): Promise<number[]> {
  const key = `${tile}:${tileState(tile, selected)}`;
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
  APPS.forEach((a, i) => {
    const b = boxOf(i);
    const on = i === selected;
    g.save();
    g.translate(b.x, b.y);
    const r = 14;
    g.beginPath();
    g.moveTo(r, 1); g.arcTo(BOX_W - 1, 1, BOX_W - 1, BOX_H - 1, r); g.arcTo(BOX_W - 1, BOX_H - 1, 1, BOX_H - 1, r);
    g.arcTo(1, BOX_H - 1, 1, 1, r); g.arcTo(1, 1, BOX_W - 1, 1, r); g.closePath();
    if (on) { g.fillStyle = '#fff'; g.fill(); } else { g.strokeStyle = '#555'; g.lineWidth = 2; g.stroke(); }
    const ink = on ? '#000' : a.soon ? '#777' : '#fff';
    const s = 1.65;
    g.translate((BOX_W - 24 * s) / 2, (BOX_H - 24 * s) / 2);
    g.scale(s, s);
    g.strokeStyle = ink; g.fillStyle = ink; g.lineWidth = 1.7; g.lineCap = 'round'; g.lineJoin = 'round';
    g.stroke(new Path2D(a.draw));
    for (const [x, y, rad] of a.dots ?? []) { g.beginPath(); g.arc(x, y, rad, 0, 7); g.fill(); }
    g.restore();
  });
  const png: Blob = await new Promise((res, rej) => c.toBlob(b => (b ? res(b) : rej(new Error('icon image'))), 'image/png'));
  const bytes = Array.from(new Uint8Array(await png.arrayBuffer()));
  cache.set(key, bytes);
  return bytes;
}
