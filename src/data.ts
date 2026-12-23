// Data sources for the glasses screens.
// Phase 1: real clock, real weather (Open-Meteo, no key), to-dos you edit on the phone,
// and your Google Calendar through a small Google Apps Script you own (optional).

import type { Mode, Place } from './maps';

export type Note = { id: string; title: string; body: string; created: number };
export type Reminder = { id: string; text: string; at: string; done: boolean; shown: boolean }; // at: 'YYYY-MM-DDTHH:MM' local, or ''

export type Email = { from: string; subject: string; text: string; time: string };

export type Settings = {
  serverUrl: string;   // the user's own NOVA server
  serverToken: string; // its password
  micOff: boolean;     // blocks the microphone everywhere (for work)
  places: Place[];
  travel: Mode;
  calendarUrl: string; // Apps Script web-app URL, including ?key=...
  todos: string[];
  notes: Note[];
  reminders: Reminder[];
  spotifyClientId: string;
  spotifyRefresh: string;
};

export type AgendaItem = { time: string; title: string };
export type Agenda = { connected?: boolean; today: AgendaItem[]; tomorrow: string; unread: number | null; emails?: Email[] };
export type DayWeather = { hi: number; lo: number; label: string; rain: number };
export type Weather = { tempF: number; label: string; today?: DayWeather; tomorrow?: DayWeather };

export const DEFAULT_SETTINGS: Settings = {
  serverUrl: '',
  serverToken: '',
  micOff: false,
  places: [],
  travel: 'car',
  calendarUrl: '',
  todos: ['Add your to-dos on the phone screen'],
  notes: [],
  reminders: [],
  spotifyClientId: '',
  spotifyRefresh: '',
};

export const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

const TAMPA = { latitude: 27.95, longitude: -82.46 };

const WMO: Record<number, string> = {
  0: 'clear', 1: 'mostly clear', 2: 'partly cloudy', 3: 'cloudy', 56: 'icy drizzle', 57: 'icy drizzle', 66: 'icy rain', 67: 'icy rain',
  71: 'light snow', 73: 'snow', 75: 'heavy snow', 77: 'snow', 85: 'snow showers', 86: 'snow showers',
  45: 'fog', 48: 'fog', 51: 'drizzle', 53: 'drizzle', 55: 'drizzle',
  61: 'rain', 63: 'rain', 65: 'heavy rain', 80: 'showers', 81: 'showers', 82: 'storms',
  95: 'thunderstorm', 96: 'thunderstorm', 99: 'thunderstorm',
};

// Gives up after a while, so a bad connection cannot leave NOVA waiting for ever.
async function getText(url: string, ms: number): Promise<{ status: number; ok: boolean; text: string }> {
  const stop = new AbortController();
  const t = setTimeout(() => stop.abort(), ms);
  try {
    const r = await fetch(url, { redirect: 'follow', signal: stop.signal });
    return { status: r.status, ok: r.ok, text: await r.text() };
  } catch (e) { throw stop.signal.aborted ? new Error('no answer') : e; } finally { clearTimeout(t); }
}

export async function getWeather(coords?: { latitude: number; longitude: number }): Promise<Weather | null> {
  const { latitude, longitude } = coords ?? TAMPA;
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${latitude.toFixed(3)}&longitude=${longitude.toFixed(3)}` +
    `&current=temperature_2m,weather_code&temperature_unit=fahrenheit` +
    `&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max&forecast_days=2&timezone=auto`;
  try {
    const r = await getText(url, 15000);
    if (!r.ok) return null;
    const j = JSON.parse(r.text);
    const day = (i: number): DayWeather | undefined => j.daily?.time?.[i] ? {
      hi: Math.round(j.daily.temperature_2m_max[i]), lo: Math.round(j.daily.temperature_2m_min[i]),
      label: WMO[j.daily.weather_code[i]] ?? '', rain: Math.round(j.daily.precipitation_probability_max[i] ?? 0),
    } : undefined;
    return { tempF: Math.round(j.current.temperature_2m), label: WMO[j.current.weather_code] ?? '', today: day(0), tomorrow: day(1) };
  } catch {
    return null;
  }
}

export let agendaError = '';

export async function getAgenda(calendarUrl: string): Promise<Agenda | null> {
  agendaError = '';
  if (!calendarUrl) return null;
  try {
    const r = await getText(calendarUrl, 40000); // Google scripts can be slow, more so with email details
    if (!r.ok) { agendaError = `Google answered ${r.status}. Check the link is the /exec one.`; return null; }
    const { text } = r;
    let j: any;
    try { j = JSON.parse(text); } catch {
      agendaError = /sign ?in|accounts\.google/i.test(text)
        ? 'Google asked to sign in: set "Who has access" to Anyone and deploy again.'
        : 'Google sent a page, not calendar data. Make a new deployment as a Web app.';
      return null;
    }
    if (j?.error === 'wrong key') { agendaError = 'The calendar password does not match NOVA_CALENDAR_KEY in your Google script.'; return null; }
    if (!Array.isArray(j?.today)) { agendaError = 'The script is not the NOVA code. Paste it in, save, then New deployment.'; return null; }
    return {
      connected: true,
      today: j.today.map((e: AgendaItem) => ({ time: String(e.time), title: String(e.title) })),
      tomorrow: String(j.tomorrow ?? ''),
      unread: typeof j.unread === 'number' ? j.unread : null,
      emails: Array.isArray(j.emails) ? j.emails.map((m: any) => ({ from: String(m.from), subject: String(m.subject), text: String(m.text), time: String(m.time) })) : [],
    };
  } catch (e) {
    agendaError = 'Could not reach Google (' + (e instanceof Error ? e.message : String(e)) + ').';
    return null;
  }
}

export function sampleAgenda(): Agenda {
  return {
    today: [
      { time: '10:00', title: 'Connect your calendar' },
      { time: '', title: 'on the phone screen of' },
      { time: '', title: 'NOVA, under Setup.' },
    ],
    tomorrow: '',
    unread: null,
  };
}
