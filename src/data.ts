// Data sources for the glasses screens.
// Phase 1: real clock, real weather (Open-Meteo, no key), to-dos you edit on the phone,
// and your Google Calendar through a small Google Apps Script you own (optional).

export type Settings = {
  calendarUrl: string; // Apps Script web-app URL, including ?key=...
  todos: string[];
};

export type AgendaItem = { time: string; title: string };
export type Agenda = { today: AgendaItem[]; tomorrow: string; unread: number | null };
export type Weather = { tempF: number; label: string };

export const DEFAULT_SETTINGS: Settings = {
  calendarUrl: '',
  todos: ['Add your to-dos on the phone screen'],
};

const TAMPA = { latitude: 27.95, longitude: -82.46 };

const WMO: Record<number, string> = {
  0: 'clear', 1: 'mostly clear', 2: 'partly cloudy', 3: 'cloudy',
  45: 'fog', 48: 'fog', 51: 'drizzle', 53: 'drizzle', 55: 'drizzle',
  61: 'rain', 63: 'rain', 65: 'heavy rain', 80: 'showers', 81: 'showers', 82: 'storms',
  95: 'thunderstorm', 96: 'thunderstorm', 99: 'thunderstorm',
};

export async function getWeather(coords?: { latitude: number; longitude: number }): Promise<Weather | null> {
  const { latitude, longitude } = coords ?? TAMPA;
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${latitude.toFixed(3)}&longitude=${longitude.toFixed(3)}` +
    `&current=temperature_2m,weather_code&temperature_unit=fahrenheit`;
  try {
    const r = await fetch(url);
    if (!r.ok) return null;
    const j = await r.json();
    return { tempF: Math.round(j.current.temperature_2m), label: WMO[j.current.weather_code] ?? '' };
  } catch {
    return null;
  }
}

export async function getAgenda(calendarUrl: string): Promise<Agenda | null> {
  if (!calendarUrl) return null;
  try {
    const r = await fetch(calendarUrl, { redirect: 'follow' });
    if (!r.ok) return null;
    const j = await r.json();
    if (!Array.isArray(j.today)) return null;
    return {
      today: j.today.map((e: AgendaItem) => ({ time: String(e.time), title: String(e.title) })),
      tomorrow: String(j.tomorrow ?? ''),
      unread: typeof j.unread === 'number' ? j.unread : null,
    };
  } catch {
    return null;
  }
}

export function sampleAgenda(): Agenda {
  return {
    today: [
      { time: '10:00', title: 'Connect your calendar' },
      { time: '', title: 'on the phone screen of' },
      { time: '', title: 'this app (Settings).' },
    ],
    tomorrow: '',
    unread: null,
  };
}
