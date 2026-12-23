// "Copy my settings" / "Paste settings": moves everything between two copies of NOVA as one piece of text.
import { DEFAULT_SETTINGS } from './data';
import type { Settings } from './data';
import { MODES } from './maps';

const MARK = 'NOVA-SETTINGS-1:';

// Spotify's renewal key works for one copy only, so it goes along only when it is being moved.
export function encodeBackup(s: Settings, withSpotify: boolean): string {
  const out = {
    ...s,
    todos: s.todos.filter(t => t !== DEFAULT_SETTINGS.todos[0]),
    reminders: s.reminders.filter(r => !r.done),
    spotifyRefresh: withSpotify ? s.spotifyRefresh : '',
  };
  let bin = '';
  for (const b of new TextEncoder().encode(JSON.stringify(out))) bin += String.fromCharCode(b);
  return MARK + btoa(bin);
}

const text = (v: unknown, max = 100_000): v is string => typeof v === 'string' && v.length <= max;
const list = (v: unknown, ok: (x: any) => boolean) => Array.isArray(v) && v.length <= 5000 && v.every(x => x !== null && ok(x));
const num = (v: unknown, limit: number) => typeof v === 'number' && Math.abs(v) <= limit;
const https = (v: string, host: RegExp) => {
  if (v === '') return true;
  try { const u = new URL(v); return u.protocol === 'https:' && host.test(u.hostname); } catch { return false; }
};
// Settings added to NOVA later are checked by kind only (see decodeBackup).
const CHECK: { [K in keyof Settings]?: [string, (v: any) => boolean] } = {
  serverUrl: ['server address', v => https(v, /\./)],
  serverToken: ['server password', v => text(v, 500) && /^[\x21-\x7e]*$/.test(v) && !/^sk-/i.test(v)],
  calendarUrl: ['calendar link', v => https(v, /^script\.google\.com$/)],
  travel: ['Maps options', v => MODES.includes(v)],
  todos: ['to-dos', v => list(v, x => text(x))],
  notes: ['notes', v => list(v, n => text(n.id) && text(n.title) && text(n.body) && num(n.created, 1e14))],
  reminders: ['reminders', v => list(v, r => text(r.id) && text(r.text) && (r.at === '' || (text(r.at, 30) && !isNaN(new Date(r.at).getTime()))) && typeof r.done === 'boolean' && typeof r.shown === 'boolean')],
  places: ['places', v => list(v, p => text(p.id) && text(p.name) && text(p.address) && num(p.lat, 90) && num(p.lon, 180))],
  spotifyClientId: ['Spotify ID', v => v === '' || /^[0-9a-f]{32}$/i.test(v)],
  spotifyRefresh: ['Spotify sign-in', v => text(v, 2000) && /^\S*$/.test(v)],
};

// Returns the settings, or a sentence that says what is wrong.
export function decodeBackup(pasted: string): Partial<Settings> | string {
  if (!pasted.trim()) return 'Paste the text first.';
  const at = pasted.indexOf(MARK);
  if (at < 0) return /NOVA1\./.test(pasted) ? 'That is a Spotify connect code. Paste it under Spotify instead.' : 'That is not a copy of NOVA settings. It starts with NOVA-SETTINGS.';
  let raw: any;
  try {
    const bin = atob(pasted.slice(at + MARK.length).replace(/\s+/g, ''));
    raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(bin, c => c.charCodeAt(0))));
  } catch { return 'The text is not complete. Copy it again.'; }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'The text is damaged. Copy it again.';
  const out: Record<string, unknown> = {};
  for (const [k, normal] of Object.entries(DEFAULT_SETTINGS)) {
    if (!Object.prototype.hasOwnProperty.call(raw, k)) continue; // from an older NOVA: keep what is here
    const v = raw[k];
    const check = CHECK[k as keyof Settings];
    if (typeof v !== typeof normal || Array.isArray(v) !== Array.isArray(normal) || v === null || (check && !check[1](v))) return `Something in it is damaged (${check?.[0] ?? 'options'}). Copy it again.`;
    out[k] = v;
  }
  return Object.keys(out).length ? out as Partial<Settings> : 'There are no settings in it.';
}

export function merge(now: Settings, pasted: Partial<Settings>): Settings {
  const next = { ...now, ...pasted };
  // No sign-in came along: a sign-in that already works here stays.
  if (!pasted.spotifyRefresh && now.spotifyRefresh) { next.spotifyRefresh = now.spotifyRefresh; next.spotifyClientId = now.spotifyClientId; }
  // Pasting must never switch the microphone back on by surprise.
  next.micOff = now.micOff || !!pasted.micOff;
  return next;
}
