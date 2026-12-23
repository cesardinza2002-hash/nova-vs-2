// Briefing: the day at a glance, from what NOVA already knows. No server and no cost.
import { getAdvW, getTextWidth, pxTruncate } from '@evenrealities/pretext';
import { swipeCatcher } from '../app';
import type { Ctx, MakeApp } from '../app';
import { DEFAULT_SETTINGS, agendaError } from '../data';
import type { DayWeather, Weather } from '../data';
import { DAYS, whenText } from '../glasses';

const PARTS = { weather: 'Weather', events: 'Calendar', reminders: 'Reminders', todos: 'To-dos', email: 'Unread email' };
type Part = keyof typeof PARTS;
type Row = { label: string; text: string };

const LINES = 9;       // rows on one page
const LABEL_W = 112;
const TEXT_W = 440;
const EVENING = 20;    // from this hour, tomorrow comes first
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const two = (n: number) => String(n).padStart(2, '0');
const dayKey = (d: Date) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;

const greeting = (h: number) => (h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening');

// What to do about the weather (°F), or ''.
function hint(d: DayWeather | undefined, label: string, nowF: number | null): string {
  const hot = d?.hi ?? nowF ?? 70;
  const cold = nowF ?? d?.lo ?? 70; // today: how it feels now; tomorrow: the low
  const tips = [
    /storm/.test(label) ? 'Storms: take care outside' : d && d.rain >= 50 ? `Rain likely (${d.rain}%): umbrella` : /rain|drizzle|showers/.test(label) ? 'Rain: umbrella' : '',
    cold <= 32 ? 'Freezing: dress warm' : cold <= 55 ? 'Cold: take a jacket' : hot >= 92 ? 'Very hot: drink water' : '',
  ];
  return tips.filter(Boolean).join('. ');
}

// Titles may hold line breaks or emoji, which the glasses cannot draw in a row.
const tidy = (t: string) => [...t.replace(/[\r\n\t]+/g, ' ')].filter(c => getAdvW(c.codePointAt(0)!) > 0).join('').trim();
const joined = (...parts: (string | false | undefined)[]) => parts.filter(Boolean).join('  ·  ');
const range = (d: DayWeather) => `${d.hi}° / ${d.lo}°`;

function weatherRows(w: Weather | null, tomorrow: boolean): string[] {
  if (!w) return ['Not available right now'];
  if (tomorrow && w.tomorrow) return [joined(w.tomorrow.label, range(w.tomorrow)), hint(w.tomorrow, w.tomorrow.label, null)].filter(Boolean);
  return [joined(`${w.tempF}°F`, w.label, w.today && range(w.today)), hint(w.today, `${w.label} ${w.today?.label ?? ''}`, w.tempF)].filter(Boolean);
}

// The first `max` items; the last one says how many more there are.
function some(items: string[], max: number): string[] {
  const shown = items.slice(0, max);
  const more = items.length - shown.length;
  if (more) {
    const tail = `  +${more} more`;
    shown.push(pxTruncate(shown.pop()!, TEXT_W - getTextWidth(tail)) + tail);
  }
  return shown;
}

type Limits = { events: number; reminders: number; todos: number };
// Sections in reading order. Each is a label with one or more lines.
function sections(ctx: Ctx, on: Record<Part, boolean>, now: Date, max: Limits): Row[][] {
  const { agenda, weather } = ctx.data();
  const { settings } = ctx;
  const evening = now.getHours() >= EVENING;
  const out: Row[][] = [];
  const put = (label: string, lines: string[]) => {
    if (lines.length) out.push(lines.map((t, i) => ({ label: i ? '' : label, text: pxTruncate(tidy(t), TEXT_W) })));
  };

  const hhmm = `${two(now.getHours())}:${two(now.getMinutes())}`;
  // The calendar only sends events that have not ended, so an earlier start means it is going on now.
  const today = agenda.today.map(e => (e.time === 'ALL' ? `All day  ${e.title}` : e.time && e.time < hhmm ? `Now  ${e.title}` : `${e.time}  ${e.title}`));
  const noCalendar = !settings.calendarUrl ? 'Not connected. Add it on your phone.' : agendaError ? 'Link not working. Check your phone.' : 'Getting your calendar…';

  const tomorrowDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const open = settings.reminders.filter(r => !r.done && r.at).sort((a, b) => a.at.localeCompare(b.at));
  const dueToday = open.filter(r => r.at.slice(0, 10) <= dayKey(now)).map(r => `${new Date(r.at) <= now ? '● Due' : ''} ${whenText(r.at, now)}  ${r.text}`.trim());
  const dueTomorrow = open.filter(r => r.at.slice(0, 10) === dayKey(tomorrowDate)).map(r => `${r.at.slice(11, 16)}  ${r.text}`);
  const todos = settings.todos.filter(t => t.trim() && t !== DEFAULT_SETTINGS.todos[0]);

  const weatherPart = () => { if (on.weather) put(evening && weather?.tomorrow ? 'Tomorrow' : 'Weather', weatherRows(weather, evening)); };
  const todayPart = () => {
    if (!on.events) return;
    if (!agenda.connected) put('Calendar', [noCalendar]);
    else if (today.length) put(evening ? 'Tonight' : 'Today', some(today, max.events));
    else if (!evening) put('Today', ['Nothing else planned']);
  };
  const tomorrowPart = () => {
    if (on.events && agenda.connected) put(evening ? 'First' : 'Tomorrow', [agenda.tomorrow || 'Nothing planned']);
  };
  if (evening) {
    weatherPart();
    tomorrowPart();
    if (on.reminders) put('Remember', some(dueTomorrow, max.reminders));
    todayPart();
  } else {
    weatherPart();
    todayPart();
    tomorrowPart();
  }
  if (on.reminders) {
    if (dueToday.length) put('Reminders', some(dueToday, max.reminders));
    else if (!evening) put('Reminders', ['None today']);
  }
  if (on.todos) put('To-do', todos.length ? some(todos.map(t => `□ ${t}`), max.todos) : ['All done']);
  if (on.email && agenda.connected) {
    put('Email', [agenda.unread === null ? 'Not available' : agenda.unread ? `${agenda.unread} unread` : 'Nothing unread']);
  }
  return out;
}

// One page if everything fits. Otherwise a first page with shortened lists, then the full lists.
function pages(ctx: Ctx, on: Record<Part, boolean>, now: Date): Row[][] {
  const build = (events: number, reminders: number, todos: number, parts = on) => sections(ctx, parts, now, { events, reminders, todos });
  const full = build(8, 8, 8);
  if (full.flat().length <= LINES) return [full.flat()];
  const tries = [build(3, 2, 1), build(2, 2, 1), build(2, 1, 1)].map(s => s.flat());
  const out: Row[][] = [tries.find(r => r.length <= LINES) ?? tries[2].slice(0, LINES), []];
  for (const s of build(8, 8, 8, { ...on, weather: false })) { // the weather is already complete on the first page
    if (out[out.length - 1].length + s.length > LINES) out.push([]); // keep a section together
    out[out.length - 1].push(...s);
  }
  return out;
}

const make: MakeApp = ctx => {
  let on: Record<Part, boolean> = { weather: true, events: true, reminders: true, todos: true, email: true };
  let loaded: Promise<void> | null = null;
  const loadParts = () => (loaded ??= ctx.load<Partial<typeof on>>('parts', {}).then(p => { on = { ...on, ...p }; }));
  let current = 0;
  let sent: Record<string, string> = {};

  function contents(): Record<string, string> {
    const now = new Date();
    const all = pages(ctx, on, now);
    current = Math.min(current, all.length - 1);
    const rows = all[current];
    return {
      head: `${greeting(now.getHours())}  ·  ${DAYS[now.getDay()]} ${now.getDate()} ${MONTHS[now.getMonth()]}  ·  ${two(now.getHours())}:${two(now.getMinutes())}`,
      pages: all.length > 1 ? `Swipe ${current ? '↑' : ' '}${current < all.length - 1 ? '↓' : ' '} ${current + 1}/${all.length}` : ' ',
      labels: rows.map(r => r.label).join('\n') || ' ',
      rows: rows.length ? rows.map(r => r.text).join('\n') : 'Choose what to show here on your\nphone, in the NOVA screen.',
    };
  }
  const IDS: Record<string, number> = { head: 60, pages: 61, labels: 64, rows: 65 };
  // Only what changed travels to the glasses.
  function update() {
    const now = contents();
    for (const k in now) if (now[k] !== sent[k]) ctx.setText(IDS[k], k, now[k]);
    sent = now;
  }

  return {
    page() {
      const t = sent = contents();
      const box = (name: string, x: number, y: number, width: number, height: number, more = {}) =>
        ({ containerID: IDS[name], containerName: name, xPosition: x, yPosition: y, width, height, paddingLength: 0, content: t[name], isEventCapture: 0, ...more });
      return {
        containerTotalNum: 5,
        textObject: [
          box('head', 4, 0, 440, 27),
          box('pages', 448, 0, 122, 27, { textColor: 2 }),
          box('labels', 4, 36, LABEL_W, 252, { textColor: 2 }),
          box('rows', LABEL_W + 8, 36, TEXT_W + 12, 252),
          swipeCatcher,
        ],
      };
    },
    open() {
      current = 0;
      loadParts().then(update);
    },
    second: update, // the clock, and data that arrives while it is open
    swipe(dir) {
      current = Math.max(0, current + dir);
      update();
    },
    mountPhone(el) {
      const add = <K extends keyof HTMLElementTagNameMap>(parent: HTMLElement, tag: K, props: object = {}) =>
        parent.appendChild(Object.assign(document.createElement(tag), props));
      el.setAttribute('aria-labelledby', 'briefing-h');
      add(el, 'h2', { id: 'briefing-h', textContent: 'Briefing' });
      add(el, 'p', { className: 'muted', textContent: 'Your day at a glance on your glasses. After 8 pm it starts with tomorrow. Choose what it includes:' });
      loadParts().then(() => {
        for (const k of Object.keys(PARTS) as Part[]) {
          const label = add(el, 'label');
          label.style.cssText = 'display:flex;align-items:center;gap:12px;min-height:44px';
          const tick = add(label, 'input', { type: 'checkbox', checked: on[k] });
          tick.style.cssText = 'flex:none;width:22px;min-height:22px;height:22px;margin:0;accent-color:#5cf59b';
          add(label, 'span', { textContent: PARTS[k] });
          tick.onchange = () => {
            on[k] = tick.checked;
            ctx.store('parts', on).catch(() => ctx.debug('could not save the choice'));
            update();
          };
        }
      });
    },
  };
};
export default make;
