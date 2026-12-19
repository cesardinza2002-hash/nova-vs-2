import { waitForEvenAppBridge, OsEventTypeList, AppLocationAccuracy, StartUpPageCreateResult } from '@evenrealities/even_hub_sdk';
import type { EvenAppBridge } from '@evenrealities/even_hub_sdk';
import { DEFAULT_SETTINGS, agendaError, getAgenda, getWeather, sampleAgenda } from './data';
import type { Agenda, Settings, Weather } from './data';
import { homePage, menuPage, menuInfo, placeholderPage, clockText, PAGES, ID } from './glasses';
import type { PageName } from './glasses';

type Screen = { kind: 'home' } | { kind: 'menu'; selected: number } | { kind: 'page'; name: PageName };

const state = {
  screen: { kind: 'home' } as Screen,
  started: false,
  settings: { ...DEFAULT_SETTINGS } as Settings,
  weather: null as Weather | null,
  agenda: sampleAgenda() as Agenda,
};

let bridge: EvenAppBridge | null = null;

// ---------- storage (Even app storage when available, browser storage otherwise) ----------
async function loadSettings(): Promise<Settings> {
  try {
    const raw = bridge ? await bridge.getLocalStorage('nova.settings') : localStorage.getItem('nova.settings');
    if (raw) return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
  } catch { /* first run */ }
  return { ...DEFAULT_SETTINGS };
}
async function saveSettings(s: Settings) {
  const raw = JSON.stringify(s);
  if (bridge) await bridge.setLocalStorage('nova.settings', raw);
  else localStorage.setItem('nova.settings', raw);
}

// ---------- glasses rendering ----------
async function show(screen: Screen) {
  if (!bridge) return;
  state.screen = screen;
  const page = screen.kind === 'home'
    ? homePage({ now: new Date(), weather: state.weather, agenda: state.agenda, todos: state.settings.todos })
    : screen.kind === 'menu' ? menuPage(screen.selected) : placeholderPage(screen.name);
  if (!state.started) {
    const r = await bridge.createStartUpPageContainer(page as never);
    state.started = r === StartUpPageCreateResult.success;
    log(`glasses page created: ${state.started ? 'ok' : 'failed (' + r + ')'}`);
  } else {
    await bridge.rebuildPageContainer(page as never);
  }
}

async function tickClock() {
  if (!bridge || state.screen.kind !== 'home') return;
  // The clock box moves when its width changes, so rebuild if the text length changes.
  await show(state.screen);
}

function open(index: number) {
  const name = PAGES[index] ?? 'HOME';
  show(name === 'HOME' ? { kind: 'home' } : { kind: 'page', name });
}

function onEvent(e: any) {
  const ev = e.listEvent ?? e.textEvent ?? e.sysEvent;
  if (!ev) return;
  const type: number | undefined = ev.eventType;
  const s = state.screen;

  if (type === OsEventTypeList.FOREGROUND_ENTER_EVENT) { refresh(); return; }
  if (type === OsEventTypeList.LONG_PRESS_EVENT) {
    if (s.kind !== 'menu') show({ kind: 'menu', selected: s.kind === 'page' ? PAGES.indexOf(s.name) : 0 });
    return;
  }
  if (type === OsEventTypeList.DOUBLE_CLICK_EVENT) {
    if (s.kind !== 'home') show({ kind: 'home' });
    return;
  }
  if (s.kind === 'menu' && e.listEvent) {
    const idx = e.listEvent.currentSelectItemIndex ?? 0;
    // A click arrives with eventType 0, which the bridge may leave out entirely.
    if (type === undefined || type === OsEventTypeList.CLICK_EVENT) { open(idx); return; }
    if (idx !== s.selected) {
      state.screen = { kind: 'menu', selected: idx };
      bridge?.textContainerUpgrade({ containerID: ID.menuInfo, containerName: 'menu-info', content: menuInfo(idx) } as never);
    }
  }
}

// ---------- data ----------
async function refresh() {
  let coords: { latitude: number; longitude: number } | undefined;
  try {
    const loc = bridge ? await bridge.getAppLocation({ accuracy: AppLocationAccuracy.Medium, timeoutMs: 5000 }) : null;
    if (loc) coords = { latitude: loc.latitude, longitude: loc.longitude };
  } catch { /* use Tampa */ }
  const [weather, agenda] = await Promise.all([getWeather(coords), getAgenda(state.settings.calendarUrl)]);
  if (weather) state.weather = weather;
  state.agenda = agenda ?? (state.settings.calendarUrl ? { ...sampleAgenda(), today: [{ time: '', title: 'Calendar link not working' }, { time: '', title: 'Check it on the phone.' }] } : sampleAgenda());
  setStatus(`Weather: ${weather ? clockText(new Date(), weather).split('  ').slice(2).join(' ') : 'unavailable'} · Calendar: ${agenda ? agenda.today.length + ' events' : state.settings.calendarUrl ? 'link not working. ' + agendaError : 'not connected'}`);
  if (state.screen.kind === 'home') await show(state.screen);
}

// ---------- phone screen ----------
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
function log(msg: string) { const el = $('log'); if (el) el.textContent = msg; }
function setStatus(msg: string) { const el = $('status'); if (el) el.textContent = msg; }

function renderTodos() {
  const ul = $('todos');
  ul.innerHTML = '';
  state.settings.todos.forEach((t, i) => {
    const li = document.createElement('li');
    const span = document.createElement('span');
    span.textContent = t;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = 'Done';
    btn.setAttribute('aria-label', `Mark "${t}" done`);
    btn.onclick = async () => {
      state.settings.todos.splice(i, 1);
      await saveSettings(state.settings);
      renderTodos();
      if (state.screen.kind === 'home') show(state.screen);
    };
    li.append(span, btn);
    ul.append(li);
  });
}

function wirePhoneUi() {
  renderTodos();
  const cal = $<HTMLInputElement>('calendarUrl');
  cal.value = state.settings.calendarUrl;
  $<HTMLFormElement>('todoForm').onsubmit = async ev => {
    ev.preventDefault();
    const input = $<HTMLInputElement>('todoInput');
    const v = input.value.trim();
    if (!v) return;
    state.settings.todos.push(v);
    input.value = '';
    await saveSettings(state.settings);
    renderTodos();
    if (state.screen.kind === 'home') show(state.screen);
  };
  $<HTMLFormElement>('calForm').onsubmit = async ev => {
    ev.preventDefault();
    state.settings.calendarUrl = cal.value.trim();
    await saveSettings(state.settings);
    setStatus('Saved. Checking your calendar…');
    refresh();
  };
}

async function main() {
  const timeout = setTimeout(() => log('Open this page inside the Even Realities app to use it on your glasses.'), 4000);
  try {
    bridge = await waitForEvenAppBridge();
    clearTimeout(timeout);
    log('Connected to the Even app.');
  } catch {
    log('Open this page inside the Even Realities app to use it on your glasses.');
  }
  state.settings = await loadSettings();
  wirePhoneUi();
  if (!bridge) return;
  bridge.onEvenHubEvent(onEvent);
  await show({ kind: 'home' });
  refresh();
  // Clock: update at the start of every minute. Data: every 10 minutes.
  setTimeout(() => { tickClock(); setInterval(tickClock, 60_000); }, (60 - new Date().getSeconds()) * 1000);
  setInterval(refresh, 10 * 60_000);
}

main();
