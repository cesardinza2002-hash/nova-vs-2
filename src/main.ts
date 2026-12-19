import { waitForEvenAppBridge, OsEventTypeList, AppLocationAccuracy, StartUpPageCreateResult } from '@evenrealities/even_hub_sdk';
import type { EvenAppBridge } from '@evenrealities/even_hub_sdk';
import { DEFAULT_SETTINGS, newId, agendaError, getAgenda, getWeather, sampleAgenda } from './data';
import type { Agenda, Reminder, Settings, Weather } from './data';
import { homePage, menuPage, menuInfo, placeholderPage, clockText, PAGES, ID, notesItems, notesPage, notePage, reminderPopup, whenText } from './glasses';
import type { PageName, NotesItem } from './glasses';

type Screen =
  | { kind: 'home' }
  | { kind: 'menu'; selected: number }
  | { kind: 'page'; name: PageName }
  | { kind: 'notes' }
  | { kind: 'note'; item: NotesItem }
  | { kind: 'reminder'; id: string; back: Screen };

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
  const page = render(screen);
  if (!state.started) {
    const r = await bridge.createStartUpPageContainer(page as never);
    state.started = r === StartUpPageCreateResult.success;
    log(`glasses page created: ${state.started ? 'ok' : 'failed (' + r + ')'}`);
  } else {
    await bridge.rebuildPageContainer(page as never);
  }
}

function nextReminder(): Reminder | null {
  const now = Date.now();
  return state.settings.reminders
    .filter(r => !r.done && r.at && new Date(r.at).getTime() >= now - 60_000)
    .sort((a, b) => a.at.localeCompare(b.at))[0] ?? null;
}

function render(screen: Screen): object {
  switch (screen.kind) {
    case 'home': return homePage({ now: new Date(), weather: state.weather, agenda: state.agenda, todos: state.settings.todos, nextReminder: nextReminder() });
    case 'menu': return menuPage(screen.selected);
    case 'notes': return notesPage(notesItems(state.settings.reminders, state.settings.notes));
    case 'note': return notePage(screen.item);
    case 'reminder': {
      const r = state.settings.reminders.find(x => x.id === screen.id);
      return r ? reminderPopup(r) : render(screen.back);
    }
    default: return placeholderPage(screen.name);
  }
}

// Re-draw whatever is on the glasses after the phone changed data.
function redrawIfShowing(...kinds: Screen['kind'][]) {
  if (kinds.includes(state.screen.kind)) show(state.screen);
}

// Pop up reminders that are due (only while NOVA is open in the Even app).
async function checkReminders() {
  if (state.screen.kind === 'reminder') return;
  const now = Date.now();
  const due = state.settings.reminders.find(r => !r.done && !r.shown && r.at && new Date(r.at).getTime() <= now);
  if (!due) return;
  due.shown = true;
  await saveSettings(state.settings);
  renderReminders();
  await show({ kind: 'reminder', id: due.id, back: state.screen });
}

async function finishReminder(id: string, snooze: boolean) {
  const r = state.settings.reminders.find(x => x.id === id);
  if (r) {
    if (snooze) {
      const d = new Date(Date.now() + 10 * 60_000);
      r.at = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}T${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
      r.shown = false;
    } else r.done = true;
    await saveSettings(state.settings);
    renderReminders();
  }
}

async function tickClock() {
  await checkReminders();
  if (!bridge || state.screen.kind !== 'home') return;
  // The clock box moves when its width changes, so rebuild if the text length changes.
  await show(state.screen);
}

function open(index: number) {
  const name = PAGES[index] ?? 'HOME';
  show(name === 'HOME' ? { kind: 'home' } : name === 'NOTES' ? { kind: 'notes' } : { kind: 'page', name });
}

// A tap arrives with eventType 0, which the bridge may leave out entirely.
const isTap = (type: number | undefined) => type === undefined || type === OsEventTypeList.CLICK_EVENT;

function onEvent(e: any) {
  const ev = e.listEvent ?? e.textEvent ?? e.sysEvent;
  if (!ev) return;
  const type: number | undefined = ev.eventType;
  const s = state.screen;

  if (type === OsEventTypeList.FOREGROUND_ENTER_EVENT) { refresh(); return; }
  if (s.kind === 'reminder') {
    if (type === OsEventTypeList.DOUBLE_CLICK_EVENT) { finishReminder(s.id, true).then(() => show(s.back)); return; }
    if (isTap(type) && !e.listEvent) { finishReminder(s.id, false).then(() => show(s.back)); return; }
    return;
  }
  if (type === OsEventTypeList.LONG_PRESS_EVENT) {
    if (s.kind !== 'menu') {
      const current = s.kind === 'page' ? PAGES.indexOf(s.name) : s.kind === 'notes' || s.kind === 'note' ? PAGES.indexOf('NOTES') : 0;
      show({ kind: 'menu', selected: current });
    }
    return;
  }
  if (type === OsEventTypeList.DOUBLE_CLICK_EVENT) {
    if (s.kind === 'note') show({ kind: 'notes' });
    else if (s.kind !== 'home') show({ kind: 'home' });
    return;
  }
  if (s.kind === 'notes' && e.listEvent && isTap(type)) {
    const items = notesItems(state.settings.reminders, state.settings.notes);
    const it = items[e.listEvent.currentSelectItemIndex ?? 0];
    if (it) show({ kind: 'note', item: it });
    return;
  }
  if (s.kind === 'note' && s.item.kind === 'reminder' && !e.listEvent && isTap(type)) {
    finishReminder(s.item.r.id, false).then(() => show({ kind: 'notes' }));
    return;
  }
  if (s.kind === 'menu' && e.listEvent) {
    const idx = e.listEvent.currentSelectItemIndex ?? 0;
    if (isTap(type)) { open(idx); return; }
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
      redrawIfShowing('home');
    };
    li.append(span, btn);
    ul.append(li);
  });
}

function listRow(text: string, sub: string, button: string, label: string, onClick: () => void) {
  const li = document.createElement('li');
  const div = document.createElement('div');
  const strong = document.createElement('span');
  strong.textContent = text;
  div.append(strong);
  if (sub) {
    const small = document.createElement('div');
    small.className = 'muted';
    small.textContent = sub;
    div.append(small);
  }
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.textContent = button;
  btn.setAttribute('aria-label', label);
  btn.onclick = onClick;
  li.append(div, btn);
  return li;
}

function renderReminders() {
  const ul = $('reminders');
  if (!ul) return;
  ul.innerHTML = '';
  const open = state.settings.reminders.filter(r => !r.done).sort((a, b) => (a.at || '9').localeCompare(b.at || '9'));
  if (!open.length) ul.append(Object.assign(document.createElement('p'), { className: 'muted', textContent: 'No reminders.' }));
  for (const r of open) {
    ul.append(listRow(r.text, r.at ? whenText(r.at) : 'No time', 'Done', `Mark reminder "${r.text}" done`, async () => {
      r.done = true;
      state.settings.reminders = state.settings.reminders.filter(x => !x.done);
      await saveSettings(state.settings);
      renderReminders();
      redrawIfShowing('home', 'notes');
    }));
  }
}

function renderNotes() {
  const ul = $('notes');
  if (!ul) return;
  ul.innerHTML = '';
  const sorted = [...state.settings.notes].sort((a, b) => b.created - a.created);
  if (!sorted.length) ul.append(Object.assign(document.createElement('p'), { className: 'muted', textContent: 'No notes yet.' }));
  for (const n of sorted) {
    const preview = n.body.split('\n')[0].slice(0, 60);
    ul.append(listRow(n.title || 'Untitled', preview, 'Delete', `Delete note "${n.title}"`, async () => {
      if (!confirm(`Delete "${n.title || 'Untitled'}"?`)) return;
      state.settings.notes = state.settings.notes.filter(x => x.id !== n.id);
      await saveSettings(state.settings);
      renderNotes();
      redrawIfShowing('notes');
    }));
  }
}

function wirePhoneUi() {
  renderTodos();
  renderReminders();
  renderNotes();
  $<HTMLFormElement>('reminderForm').onsubmit = async ev => {
    ev.preventDefault();
    const text = $<HTMLInputElement>('reminderText');
    const at = $<HTMLInputElement>('reminderAt');
    const v = text.value.trim();
    if (!v) return;
    state.settings.reminders.push({ id: newId(), text: v, at: at.value, done: false, shown: false });
    text.value = '';
    at.value = '';
    await saveSettings(state.settings);
    renderReminders();
    redrawIfShowing('home', 'notes');
  };
  $<HTMLFormElement>('noteForm').onsubmit = async ev => {
    ev.preventDefault();
    const title = $<HTMLInputElement>('noteTitle');
    const body = $<HTMLTextAreaElement>('noteBody');
    if (!title.value.trim() && !body.value.trim()) return;
    state.settings.notes.push({ id: newId(), title: title.value.trim(), body: body.value.trim(), created: Date.now() });
    title.value = '';
    body.value = '';
    await saveSettings(state.settings);
    renderNotes();
    redrawIfShowing('notes');
  };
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
    redrawIfShowing('home');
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
  checkReminders();
  // Clock: update at the start of every minute. Data: every 10 minutes.
  setTimeout(() => { tickClock(); setInterval(tickClock, 60_000); }, (60 - new Date().getSeconds()) * 1000);
  setInterval(refresh, 10 * 60_000);
}

main();
