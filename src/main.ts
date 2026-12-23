import { waitForEvenAppBridge, OsEventTypeList, AppLocationAccuracy, StartUpPageCreateResult } from '@evenrealities/even_hub_sdk';
import type { AppLocation, EvenAppBridge } from '@evenrealities/even_hub_sdk';
import { DEFAULT_SETTINGS, newId, agendaError, getAgenda, getWeather, sampleAgenda } from './data';
import type { Agenda, Reminder, Settings, Weather } from './data';
import { homePage, statusText, calendarPage, todoPage, weatherPage, alertsPage, alertPage, alertItems, placesPage, routePage, routeText, DAYS, clockText, ID, notesItems, notesPage, notePage, reminderPopup, whenText, musicPage, playerText, controlsFor, BIG_ART } from './glasses';
import type { AlertItem, NotesItem, MusicState } from './glasses';
import { APPS, ROWS, TILES, labelRow, tileBytes, tileKey, hasSelected } from './grid';
import type { AppId } from './grid';
import type { Ctx, NovaApp } from './app';
import { connectMic, onAudio, stopMic } from './voice';
import makeAsk from './apps/ask';
import makeRecord from './apps/record';
import makeTranslate from './apps/translate';
import makeBriefing from './apps/briefing';
import * as maps from './maps';
import type { Mode, Place, Pos, Route } from './maps';
import { useAuth, startLogin, finishLogin, nowPlaying, estimate, isSlowedDown, control, coverBytes, spotifyError, REDIRECT } from './spotify';
import type { Control } from './spotify';

// Apps that live in their own file (see app.ts).
type ModuleId = 'ask' | 'record' | 'translate' | 'briefing';
type Screen =
  | { kind: 'home' }
  | { kind: Exclude<AppId, ModuleId> }
  | { kind: 'alert'; item: AlertItem }
  | { kind: 'route' }
  | { kind: 'app'; id: ModuleId }
  | { kind: 'note'; item: NotesItem; back: 'notes' | 'reminders' }
  | { kind: 'popup'; id: string; back: Screen };

const state = {
  screen: { kind: 'home' } as Screen,
  started: false,
  settings: { ...DEFAULT_SETTINGS } as Settings,
  weather: null as Weather | null,
  agenda: sampleAgenda() as Agenda,
  music: { connected: false, np: null, error: '' } as MusicState,
  selected: 0, // highlighted app on Home
  art: { url: '', big: null as number[] | null },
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
// Only one redraw at a time. Over Bluetooth a redraw takes a moment; if more requests
// arrive meanwhile, only the newest one is drawn next.
let drawing = false;
let pending: Screen | null = null;
let dirty = false; // something small changed: update Home or the route in place, without a redraw
async function show(screen: Screen) {
  const old = state.screen;
  state.screen = screen;
  if (old.kind === 'app' && screen.kind !== 'popup' && !(screen.kind === 'app' && screen.id === old.id)) modules[old.id].close?.();
  // Leaving through a reminder pop-up: close the app underneath too.
  if (old.kind === 'popup' && old.back.kind === 'app' && !(screen.kind === 'app' && screen.id === old.back.id)) modules[old.back.id].close?.();
  if (nav && screen.kind !== 'route' && screen.kind !== 'popup') stopNav();
  pending = screen;
  await pump();
}

async function pump() {
  if (drawing || !bridge) return;
  drawing = true;
  try {
    while (pending || dirty) {
      const next = pending;
      pending = null;
      dirty = false;
      try {
        if (next) await draw(next);
        if (state.screen.kind === 'home' && !pending) await updateHome();
        if (state.screen.kind === 'route' && !pending) await updateRoute();
        if (state.screen.kind === 'app' && !pending) await sendLateText();
      } catch (err) { debug('draw error: ' + String(err)); }
    }
  } finally {
    drawing = false;
  }
}

// Quick text changes asked for by an app: only the newest text of each box is sent.
const lateText = new Map<number, { name: string; content: string }>();
async function sendLateText() {
  for (const [containerID, { name, content }] of [...lateText]) {
    lateText.delete(containerID);
    if (pending) return;
    await bridge?.textContainerUpgrade({ containerID, containerName: name, content } as never);
  }
}

// What the glasses currently show on Home, so only the parts that changed are sent.
let sentText: Record<number, string> = {};
let sentTiles: (string | null)[] = [null, null, null, null];
let slowImages = false; // set when pictures take too long: then only the [name] marks the highlight

// Calendar shows today's date and Alerts its count, right on the icons.
const liveIcons = () => ({ date: new Date().getDate(), weekday: DAYS[new Date().getDay()], badge: alertItems(state.agenda, state.settings.reminders).length });

const homeStatus = () => statusText(new Date(), state.weather, state.agenda.unread);

async function updateHome() {
  if (!bridge) return;
  const texts: [number, string, string][] = [
    ...Array.from({ length: ROWS }, (_, r) => [ID.labels + r, `labels${r}`, labelRow(r, state.selected)] as [number, string, string]),
    [ID.status, 'status', homeStatus()],
  ];
  for (const [containerID, containerName, content] of texts) {
    if (sentText[containerID] === content) continue;
    sentText[containerID] = content;
    await bridge.textContainerUpgrade({ containerID, containerName, content } as never);
  }
  const sel = slowImages ? -1 : state.selected;
  // The tile that gets the new highlight goes first.
  const live = liveIcons();
  const order = TILES.map((_, i) => i).sort((a, b) => +hasSelected(b, sel) - +hasSelected(a, sel));
  for (const i of order) {
    const want = tileKey(i, sel, live);
    if (sentTiles[i] === want) continue;
    if (pending || dirty) return; // something newer to show first; the rest follows
    const first = sentTiles[i] === null;
    const imageData = await tileBytes(i, sel, live);
    const t0 = performance.now();
    const r = await bridge.updateImageRawData({ containerID: ID.tiles + i, containerName: `tile${i}`, imageData } as never);
    const ms = Math.round(performance.now() - t0);
    sentTiles[i] = want;
    if (first || ms > 500 || r !== 'success') debug(`icons ${i}: ${r} in ${ms} ms`);
    if (!first && ms > 900 && !slowImages) { slowImages = true; dirty = true; debug('icons are slow: highlighting names only'); return; }
  }
}

async function draw(screen: Screen) {
  if (!bridge) return;
  if (screen.kind === 'home') {
    sentTiles = [null, null, null, null];
    sentText = { [ID.status]: homeStatus() };
    for (let r = 0; r < ROWS; r++) sentText[ID.labels + r] = labelRow(r, state.selected);
  }
  lateText.clear();
  if (screen.kind === 'route' && nav) { nav.sentText = navText(); nav.sentMap = ['', '']; }
  const page = render(screen);
  if (!state.started) {
    const r = await bridge.createStartUpPageContainer(page as never);
    state.started = r === StartUpPageCreateResult.success;
    log(`glasses page created: ${state.started ? 'ok' : 'failed (' + r + ')'}`);
  } else {
    const ok = await bridge.rebuildPageContainer(page as never);
    if (!ok) debug(`redraw failed: ${screen.kind}`);
  }
  await sendArt(screen);
}

// Album cover: converted once per song, sent after each page build.
async function sendArt(screen: Screen) {
  const url = state.music.np?.coverUrl;
  if (!bridge || !url || screen.kind !== 'music') return;
  if (state.art.url !== url) {
    state.art = { url, big: await coverBytes(url, BIG_ART) };
  }
  const data = state.art.big;
  if (!data || pending || state.screen !== screen) return;
  await bridge.updateImageRawData({ containerID: ID.bigArt, containerName: 'big-art', imageData: data } as never);
}

// ---------- apps in their own file ----------
const showing = (id: ModuleId) => state.screen.kind === 'app' && state.screen.id === id;
function ctxFor(id: ModuleId): Ctx {
  const key = (k: string) => `nova.${id}.${k}`;
  return {
    get settings() { return state.settings; },
    save: () => saveSettings(state.settings),
    async load(k, fallback) {
      try {
        const raw = bridge ? await bridge.getLocalStorage(key(k)) : localStorage.getItem(key(k));
        return raw ? JSON.parse(raw) : fallback;
      } catch { return fallback; }
    },
    async store(k, value) {
      const raw = value === undefined ? '' : JSON.stringify(value);
      if (bridge) await bridge.setLocalStorage(key(k), raw);
      else localStorage.setItem(key(k), raw);
    },
    data: () => ({ agenda: state.agenda, weather: state.weather }),
    redraw() { if (showing(id)) show(state.screen); },
    setText(cid, name, content) {
      if (!showing(id)) return;
      lateText.set(cid, { name, content });
      touch();
    },
    async navigateTo(query, wanted = () => true) {
      // Home and Work can be said in Spanish too, whichever way they were saved.
      const same: Record<string, string> = { casa: 'home', 'mi casa': 'home', trabajo: 'work', 'el trabajo': 'work', escuela: 'school', universidad: 'school' };
      const plain = (t: string) => { const k = t.trim().toLowerCase(); return same[k] ?? k; };
      const saved = state.settings.places.find(p => plain(p.name) === plain(query));
      if (saved) { startNav(saved); return ''; }
      try {
        const l = bridge ? await bridge.getAppLocation({ accuracy: AppLocationAccuracy.Low, timeoutMs: 4000 }).catch(() => null) : null;
        const [f] = await maps.findPlaces(query, l ? toPos(l) : null);
        if (!f) return `I could not find ${query}.`;
        if (!wanted()) return '';
        startNav({ id: newId(), name: query, ...f });
        return '';
      } catch { return 'The address search did not answer.'; }
    },
    phoneChanged() { renderTodos(); renderReminders(); renderNotes(); },
    debug: msg => debug(`${id}: ${msg}`),
  };
}
const modules: Record<ModuleId, NovaApp> = {
  ask: makeAsk(ctxFor('ask')),
  record: makeRecord(ctxFor('record')),
  translate: makeTranslate(ctxFor('translate')),
  briefing: makeBriefing(ctxFor('briefing')),
};

// ---------- navigation ----------
type Nav = {
  place: Place; mode: Mode; whole: boolean; pos: Pos | null; route: Route | null; problem: string;
  asking: boolean; askedAt: number; offCount: number; fast: number; off: (() => void) | null;
  sentText: string; sentMap: string[]; mapAt: number;
};
let nav: Nav | null = null;

function toPos(l: AppLocation): Pos {
  const speed = l.speed && l.speed > 0 ? l.speed : 0;
  // Direction is only trustworthy while moving.
  const heading = speed > 0.7 && l.heading !== undefined && l.heading >= 0 ? l.heading : nav?.pos?.heading ?? null;
  return { lat: l.latitude, lon: l.longitude, speed, heading, accuracy: l.accuracy ?? 20 };
}

async function startNav(place: Place) {
  const n: Nav = { place, mode: state.settings.travel, whole: false, pos: null, route: null, problem: '', asking: false, askedAt: 0, offCount: 0, fast: 0, off: null, sentText: '', sentMap: ['', ''], mapAt: 0 };
  nav = n;
  show({ kind: 'route' });
  if (!bridge) return;
  n.off = bridge.onAppLocationChanged(l => { if (nav === n) onMove(n, toPos(l)); });
  try {
    await bridge.startAppLocationUpdates({ accuracy: AppLocationAccuracy.High, distanceFilter: 3, intervalMs: 2000 });
    const l = await bridge.getAppLocation({ accuracy: AppLocationAccuracy.High, timeoutMs: 10000 });
    if (nav !== n) { if (!nav) bridge.stopAppLocationUpdates(); return; }
    if (l) {
      const pos = toPos(l);
      n.mode = maps.modeFromSpeed(pos.speed) ?? n.mode;
      onMove(n, pos);
    } else if (!n.pos) n.problem = 'No location. Allow it for Even.';
  } catch (err) { n.problem = 'Location is not available.'; debug('location: ' + String(err)); }
  touch();
}

function stopNav() {
  nav?.off?.();
  nav = null;
  bridge?.stopAppLocationUpdates().catch(() => { /* already stopped */ });
}

const touch = () => { dirty = true; pump(); };

function onMove(n: Nav, pos: Pos) {
  n.pos = pos;
  // Clearly driving while set to walk or bike: switch by itself.
  n.fast = maps.modeFromSpeed(pos.speed) === 'car' ? n.fast + 1 : 0;
  if (n.mode !== 'car' && n.fast >= 4) { n.mode = 'car'; n.route = null; }
  if (n.route) {
    const { off } = maps.locate(n.route, pos);
    n.offCount = off > 50 + pos.accuracy ? n.offCount + 1 : 0;
  }
  if (!n.route || n.offCount >= 3) findRoute(n);
  maps.loadStreets(pos, n.mode).then(fresh => { if (fresh && nav === n) { n.mapAt = 0; touch(); } }, err => debug('streets: ' + String(err)));
  touch();
}

async function findRoute(n: Nav, now = false) {
  if (!n.pos || n.asking || (!now && Date.now() - n.askedAt < 15000)) return;
  n.asking = true;
  n.askedAt = Date.now();
  const mode = n.mode;
  try {
    const route = await maps.getRoute(n.pos, n.place, mode);
    if (n.mode === mode) { n.route = route; n.offCount = 0; n.problem = ''; }
  } catch (err) {
    n.problem = 'No route yet. Retrying…';
    debug('route: ' + String(err));
  }
  n.asking = false;
  if (nav !== n) return;
  if (n.mode !== mode) { findRoute(n, true); return; }
  n.mapAt = 0;
  touch();
}

function navText(): string {
  if (!nav) return '';
  const { place, mode, whole, pos, route, problem } = nav;
  const base = { place: place.name, mode, whole, speedMph: maps.mph(pos?.speed ?? 0), problem, arrived: false };
  if (!pos || !route) return routeText({ ...base, problem: problem || (pos ? '' : 'Finding where you are…') });
  const { along } = maps.locate(route, pos);
  const left = route.length - along;
  if (left < 30) return routeText({ ...base, arrived: true });
  const seconds = route.seconds * left / route.length;
  const step = maps.nextStep(route, along);
  return routeText({
    ...base, turn: { text: step.text, road: step.road, distance: maps.miles(step.at - along) },
    left: maps.miles(left), minutes: Math.max(1, Math.round(seconds / 60)), arrive: new Date(Date.now() + seconds * 1000),
  });
}

async function updateRoute() {
  const n = nav;
  if (!bridge || !n) return;
  const content = navText();
  if (content !== n.sentText) {
    n.sentText = content;
    await bridge.textContainerUpgrade({ containerID: ID.routeText, containerName: 'route', content } as never);
  }
  // The picture is heavier than text: at most every 3 seconds.
  if (!n.pos || Date.now() - n.mapAt < 3000) return;
  n.mapAt = Date.now();
  const halves = await maps.drawMap(n.pos, n.route, n.place, n.whole, n.mode);
  for (let i = 0; i < 2; i++) {
    const key = halves[i].join();
    if (n.sentMap[i] === key) continue;
    if (pending || nav !== n) return;
    const t0 = performance.now();
    const r = await bridge.updateImageRawData({ containerID: ID.mapTop + i, containerName: `map${i}`, imageData: halves[i] } as never);
    const ms = Math.round(performance.now() - t0);
    if (!n.sentMap[i] || ms > 900 || r !== 'success') debug(`map ${i}: ${r} in ${ms} ms`);
    n.sentMap[i] = key;
  }
}

// ---------- music ----------
let musicBusy = false;
let controlError = { msg: '', until: 0 };
async function pollMusic(force = false) {
  if (!state.music.connected || musicBusy) return;
  if (!force && state.screen.kind !== 'music') return;
  musicBusy = true;
  try {
    const before = state.music.np;
    const np = await nowPlaying();
    state.music = { connected: true, np, error: spotifyError || (Date.now() < controlError.until ? controlError.msg : '') };
    renderMusicStatus();
    const layoutChanged = !!before !== !!np || before?.coverUrl !== np?.coverUrl || before?.canSetVolume !== np?.canSetVolume;
    if (!bridge) return;
    if (state.screen.kind === 'music') {
      if (layoutChanged) await show(state.screen);
      else await upgrade(ID.player, 'player', playerText(state.music));
    }
  } finally {
    musicBusy = false;
  }
}

// Between Spotify checks, move the progress forward locally (no request to Spotify).
async function localMusicTick() {
  if (!bridge || !state.music.np) return;
  const np = estimate();
  if (!np) return;
  state.music = { ...state.music, np };
  if (np.isPlaying && np.progressMs >= np.durationMs && !isSlowedDown()) { pollMusic(true); return; }
  if (state.screen.kind === 'music') await upgrade(ID.player, 'player', playerText(state.music));
}

async function runControl(c: Control) {
  const err = await control(c, state.music.np);
  if (err) {
    controlError = { msg: err, until: Date.now() + 8000 };
    state.music.error = err;
    upgrade(ID.player, 'player', playerText(state.music));
    return;
  }
  setTimeout(() => pollMusic(true), 350);
}

function render(screen: Screen): object {
  const { settings } = state;
  switch (screen.kind) {
    case 'home': return homePage(sentText[ID.status], state.selected);
    case 'calendar': return calendarPage(state.agenda);
    case 'todo': return todoPage(settings.todos);
    case 'music': return musicPage(state.music);
    case 'weather': return weatherPage(state.weather);
    case 'alerts': return alertsPage(alertItems(state.agenda, settings.reminders));
    case 'alert': return alertPage(screen.item);
    case 'maps': return placesPage(settings.places);
    case 'route': return routePage(navText());
    case 'notes': return notesPage(notesItems([], settings.notes), 'NOTES');
    case 'reminders': return notesPage(notesItems(settings.reminders, []), 'REMINDERS');
    case 'note': return notePage(screen.item);
    case 'app': return modules[screen.id].page();
    case 'popup': {
      const r = settings.reminders.find(x => x.id === screen.id);
      return r ? reminderPopup(r) : render(screen.back);
    }
  }
}

// Re-draw whatever is on the glasses after the phone changed data.
function redrawIfShowing(...kinds: Screen['kind'][]) {
  if (kinds.includes(state.screen.kind)) show(state.screen);
}

// Pop up reminders that are due (only while NOVA is open in the Even app).
async function checkReminders() {
  if (state.screen.kind === 'popup') return;
  const now = Date.now();
  const due = state.settings.reminders.find(r => !r.done && !r.shown && r.at && new Date(r.at).getTime() <= now);
  if (!due) return;
  due.shown = true;
  await saveSettings(state.settings);
  renderReminders();
  await show({ kind: 'popup', id: due.id, back: state.screen });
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

async function upgrade(containerID: number, containerName: string, content: string) {
  if (!bridge || drawing) return;
  try { await bridge.textContainerUpgrade({ containerID, containerName, content } as never); } catch (err) { debug('update error: ' + String(err)); }
}

async function tickClock() {
  await checkReminders();
  if (state.screen.kind === 'home') { dirty = true; await pump(); }
}

function openApp(i: number) {
  const app = APPS[i];
  if (app.id in modules) { const id = app.id as ModuleId; modules[id].open?.(); show({ kind: 'app', id }); return; }
  show({ kind: app.id as Exclude<AppId, ModuleId> });
  if (app.id === 'music') pollMusic(true);
}

// A tap arrives with eventType 0, which the bridge may leave out entirely.
const isTap = (type: number | undefined) => type === undefined || type === OsEventTypeList.CLICK_EVENT;

const SWIPE_GAP_MS = 400;
let lastSwipe = 0;

function onEvent(e: any) {
  if (e.audioEvent) { onAudio(e.audioEvent); return; }
  const ev = e.listEvent ?? e.textEvent ?? e.sysEvent;
  if (!ev) return;
  const t: number | undefined = ev.eventType;
  if (t !== 8) debug(`glasses: ${EVENT_NAMES[t ?? 0] ?? 'event ' + t} (${e.listEvent ? 'list ' + (ev.currentSelectItemIndex ?? 0) : e.textEvent ? 'text' : 'system'}) on ${state.screen.kind}${state.screen.kind === 'home' ? ' [' + APPS[state.selected].label + ']' : ''}`);
  // A tap waits a moment: if a hold or double-tap follows (hold goes to Home),
  // the tap is cancelled so it doesn't also open or tick something.
  if (pendingTap) { clearTimeout(pendingTap); pendingTap = null; }
  const run = () => { try { handleEvent(e, ev, t); } catch (err) { debug('event error: ' + String(err)); } };
  if (isTap(t)) {
    pendingTap = setTimeout(() => { pendingTap = null; run(); }, TAP_WAIT_MS);
    return;
  }
  run();
}
const TAP_WAIT_MS = 350;
let pendingTap: ReturnType<typeof setTimeout> | null = null;

function handleEvent(e: any, ev: any, type: number | undefined) {
  const s = state.screen;

  if (type === OsEventTypeList.FOREGROUND_ENTER_EVENT) { refresh(); return; }
  if (type === OsEventTypeList.ABNORMAL_EXIT_EVENT || type === OsEventTypeList.SYSTEM_EXIT_EVENT) {
    const open = s.kind === 'popup' ? s.back : s;
    if (open.kind === 'app') modules[open.id].close?.();
    if (nav) stopNav();
    stopMic().catch(() => { /* already off */ });
    return;
  }
  if (s.kind === 'popup') {
    if (type === OsEventTypeList.DOUBLE_CLICK_EVENT) { finishReminder(s.id, true).then(() => show(s.back)); return; }
    if (isTap(type) && !e.listEvent) { finishReminder(s.id, false).then(() => show(s.back)); return; }
    return;
  }
  // Hold goes to Home from anywhere.
  if (type === OsEventTypeList.LONG_PRESS_EVENT) {
    if (s.kind !== 'home') show({ kind: 'home' });
    return;
  }
  if (s.kind === 'home') {
    // Swipe moves the highlight one app at a time, left to right, then the next row.
    if (type === OsEventTypeList.SCROLL_BOTTOM_EVENT || type === OsEventTypeList.SCROLL_TOP_EVENT) {
      const now = Date.now();
      if (now - lastSwipe < SWIPE_GAP_MS) return; // one swipe can send several signals
      lastSwipe = now;
      const step = type === OsEventTypeList.SCROLL_BOTTOM_EVENT ? 1 : -1;
      state.selected = (state.selected + step + APPS.length) % APPS.length;
      dirty = true;
      pump();
      return;
    }
    // Double-tap on Home asks the glasses to leave NOVA (they show their own question first).
    if (type === OsEventTypeList.DOUBLE_CLICK_EVENT) { bridge?.shutDownPageContainer(1); return; }
    if (isTap(type)) openApp(state.selected);
    return;
  }
  if (s.kind === 'app') {
    const app = modules[s.id];
    if (type === OsEventTypeList.DOUBLE_CLICK_EVENT) { if (!app.back?.()) show({ kind: 'home' }); return; }
    if (isTap(type)) { app.tap?.(e.listEvent ? e.listEvent.currentSelectItemIndex ?? 0 : null); return; }
    if (!e.listEvent && (type === OsEventTypeList.SCROLL_BOTTOM_EVENT || type === OsEventTypeList.SCROLL_TOP_EVENT)) {
      const now = Date.now();
      if (now - lastSwipe < SWIPE_GAP_MS) return;
      lastSwipe = now;
      app.swipe?.(type === OsEventTypeList.SCROLL_BOTTOM_EVENT ? 1 : -1);
    }
    return;
  }
  if (type === OsEventTypeList.DOUBLE_CLICK_EVENT) {
    show(s.kind === 'note' ? { kind: s.back } : s.kind === 'alert' ? { kind: 'alerts' } : s.kind === 'route' ? { kind: 'maps' } : { kind: 'home' });
    return;
  }
  if (s.kind === 'route' && nav) {
    if (isTap(type)) { nav.whole = !nav.whole; nav.mapAt = 0; touch(); return; }
    if (type === OsEventTypeList.SCROLL_BOTTOM_EVENT || type === OsEventTypeList.SCROLL_TOP_EVENT) {
      const now = Date.now();
      if (now - lastSwipe < SWIPE_GAP_MS) return;
      lastSwipe = now;
      const step = type === OsEventTypeList.SCROLL_BOTTOM_EVENT ? 1 : -1;
      nav.mode = maps.MODES[(maps.MODES.indexOf(nav.mode) + step + 3) % 3];
      nav.route = null;
      nav.problem = '';
      nav.mapAt = 0;
      state.settings.travel = nav.mode;
      saveSettings(state.settings);
      findRoute(nav, true);
      touch();
    }
    return;
  }
  if (s.kind === 'maps' && e.listEvent && isTap(type)) {
    const p = state.settings.places[e.listEvent.currentSelectItemIndex ?? 0];
    if (p) startNav(p);
    return;
  }
  if (s.kind === 'alerts' && e.listEvent && isTap(type)) {
    const it = alertItems(state.agenda, state.settings.reminders)[e.listEvent.currentSelectItemIndex ?? 0];
    if (it) show({ kind: 'alert', item: it });
    return;
  }
  if (s.kind === 'alert' && s.item.reminderId && !e.listEvent && isTap(type)) {
    finishReminder(s.item.reminderId, false).then(() => show({ kind: 'alerts' }));
    return;
  }
  if (s.kind === 'todo' && e.listEvent && isTap(type)) {
    const i = e.listEvent.currentSelectItemIndex ?? 0;
    if (state.settings.todos[i] !== undefined) {
      state.settings.todos.splice(i, 1);
      saveSettings(state.settings).then(() => { renderTodos(); show({ kind: 'todo' }); });
    }
    return;
  }
  if (s.kind === 'music' && e.listEvent && isTap(type)) {
    const c = controlsFor(state.music.np)[e.listEvent.currentSelectItemIndex ?? 0];
    if (c) runControl(c[1]);
    return;
  }
  if ((s.kind === 'notes' || s.kind === 'reminders') && e.listEvent && isTap(type)) {
    const items = s.kind === 'notes' ? notesItems([], state.settings.notes) : notesItems(state.settings.reminders, []);
    const it = items[e.listEvent.currentSelectItemIndex ?? 0];
    if (it) show({ kind: 'note', item: it, back: s.kind });
    return;
  }
  if (s.kind === 'note' && s.item.kind === 'reminder' && !e.listEvent && isTap(type)) {
    finishReminder(s.item.r.id, false).then(() => show({ kind: s.back }));
    return;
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
  if (state.screen.kind === 'home') { dirty = true; await pump(); }
  else redrawIfShowing('calendar', 'weather', 'alerts');
}

// ---------- phone screen ----------
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
function log(msg: string) { const el = $('log'); if (el) el.textContent = msg; debug(msg); }
const debugLines: string[] = [];
function debug(msg: string) {
  const t = new Date();
  debugLines.unshift(`${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}:${String(t.getSeconds()).padStart(2, '0')}  ${msg}`);
  debugLines.length = Math.min(debugLines.length, 25);
  const el = document.getElementById('debugLog');
  if (el) el.textContent = debugLines.join('\n');
}
window.addEventListener('error', e => debug('error: ' + e.message));
window.addEventListener('unhandledrejection', e => debug('error: ' + String(e.reason)));
const EVENT_NAMES: Record<number, string> = { 0: 'tap', 1: 'swipe up', 2: 'swipe down', 3: 'double-tap', 4: 'app opened', 5: 'app closed', 9: 'hold', 10: 'hold released' };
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
      redrawIfShowing('todo');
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
      redrawIfShowing('reminders', 'alerts');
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

function renderPlaces() {
  const ul = $('places');
  ul.innerHTML = '';
  if (!state.settings.places.length) ul.append(Object.assign(document.createElement('p'), { className: 'muted', textContent: 'No places yet.' }));
  for (const p of state.settings.places) {
    ul.append(listRow(p.name, p.address, 'Remove', `Remove place "${p.name}"`, async () => {
      state.settings.places = state.settings.places.filter(x => x.id !== p.id);
      await saveSettings(state.settings);
      renderPlaces();
      redrawIfShowing('maps');
    }));
  }
}

function wirePlaces() {
  renderPlaces();
  $<HTMLFormElement>('placeForm').onsubmit = async ev => {
    ev.preventDefault();
    const name = $<HTMLInputElement>('placeName');
    const address = $<HTMLInputElement>('placeAddress');
    const found = $('placeFound');
    const status = $('placeStatus');
    if (!name.value.trim() || !address.value.trim()) { status.textContent = 'Fill in both the name and the address.'; return; }
    found.innerHTML = '';
    status.textContent = 'Searching…';
    try {
      const l = bridge ? await bridge.getAppLocation({ accuracy: AppLocationAccuracy.Low, timeoutMs: 4000 }).catch(() => null) : null;
      const list = await maps.findPlaces(address.value.trim(), l ? toPos(l) : null);
      status.textContent = list.length ? 'Which one is it?' : 'Nothing found. Add the city, or check the spelling.';
      for (const f of list) {
        found.append(listRow(f.address, '', 'Save', `Save ${f.address}`, async () => {
          state.settings.places.push({ id: newId(), name: name.value.trim(), ...f });
          await saveSettings(state.settings);
          name.value = address.value = status.textContent = found.innerHTML = '';
          renderPlaces();
          redrawIfShowing('maps');
        }));
      }
    } catch (err) {
      status.textContent = 'The address search did not answer. Try again in a minute.';
      debug('address search: ' + String(err));
    }
  };
}

function renderMusicStatus() {
  const el = $('musicStatus');
  if (!el) return;
  const m = state.music;
  el.textContent = !state.settings.spotifyRefresh ? 'Not connected.'
    : m.np ? `Connected · ${m.np.isPlaying ? 'Playing' : 'Paused'}: ${m.np.title} — ${m.np.artist}${m.error ? ' · ' + m.error : ''}`
    : `Connected · ${m.error || 'nothing playing right now'}`;
  $('spotifyDisconnect').hidden = !state.settings.spotifyRefresh;
}

async function setSpotify(clientId: string, refresh: string) {
  state.settings.spotifyClientId = clientId;
  state.settings.spotifyRefresh = refresh;
  await saveSettings(state.settings);
  useAuth({ clientId, refreshToken: refresh }, async rt => { state.settings.spotifyRefresh = rt; await saveSettings(state.settings); });
  state.music = { connected: !!refresh, np: null, error: '' };
  renderMusicStatus();
  if (refresh) await pollMusic(true);
  else redrawIfShowing('music');
}

function wirePhoneUi() {
  for (const id of Object.keys(modules) as ModuleId[]) { const el = document.getElementById(`app-${id}`); if (el) modules[id].mountPhone?.(el); }
  wirePlaces();
  renderTodos();
  renderMusicStatus();
  $('redirectUri').textContent = REDIRECT;
  const cid = $<HTMLInputElement>('spotifyClientId');
  cid.value = state.settings.spotifyClientId;
  $<HTMLFormElement>('spotifyForm').onsubmit = async ev => {
    ev.preventDefault();
    const id = cid.value.trim();
    if (!/^[0-9a-f]{32}$/i.test(id)) { $('musicStatus').textContent = 'That Client ID looks wrong: it should be 32 letters and numbers.'; return; }
    state.settings.spotifyClientId = id;
    await saveSettings(state.settings);
    $('musicStatus').textContent = 'Opening Spotify…';
    startLogin(id);
  };
  $('spotifyDisconnect').onclick = () => setSpotify(state.settings.spotifyClientId, '');
  $<HTMLFormElement>('codeForm').onsubmit = async ev => {
    ev.preventDefault();
    const v = $<HTMLInputElement>('connectCode').value.trim();
    const m = v.match(/^NOVA1\.([0-9a-f]{32})\.(.+)$/i);
    if (!m) { $('musicStatus').textContent = 'That connect code is not complete. Copy it again.'; return; }
    $<HTMLInputElement>('connectCode').value = '';
    await setSpotify(m[1], m[2]);
  };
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
    redrawIfShowing('reminders', 'alerts');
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
    redrawIfShowing('todo');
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
    debug('NOVA build ' + __BUILD__);
    clearTimeout(timeout);
    log('Connected to the Even app.');
  } catch {
    log('Open this page inside the Even Realities app to use it on your glasses.');
  }
  state.settings = await loadSettings();
  const login = await finishLogin().catch(e => ({ error: String(e) }));
  wirePhoneUi();
  if (login && 'error' in login) $('musicStatus').textContent = login.error;
  else if (login) {
    if (bridge) await setSpotify(login.clientId, login.refreshToken);
    else {
      // Signed in from a normal browser: hand the sign-in over to the Even app with a code.
      const code = `NOVA1.${login.clientId}.${login.refreshToken}`;
      $('handoff').hidden = false;
      $<HTMLTextAreaElement>('handoffCode').value = code;
      $('musicStatus').textContent = 'Signed in. Copy the code below into NOVA in the Even app.';
    }
  }
  if (state.settings.spotifyRefresh) {
    useAuth({ clientId: state.settings.spotifyClientId, refreshToken: state.settings.spotifyRefresh }, async rt => { state.settings.spotifyRefresh = rt; await saveSettings(state.settings); });
    state.music.connected = true;
  }
  if (!bridge) return;
  connectMic({ audioControl: on => bridge!.audioControl(on), blocked: () => state.settings.micOff });
  stopMic().catch(() => { /* was not on */ });
  bridge.onEvenHubEvent(onEvent);
  setInterval(() => { if (state.screen.kind === 'app') modules[state.screen.id].second?.(); }, 1000);
  await show({ kind: 'home' });
  refresh();
  checkReminders();
  pollMusic(true);
  // Music: only while the Music app is open. Ask Spotify every 10 s (it allows personal apps
  // few requests) and move the progress bar on our own in between.
  let n = 0;
  setInterval(() => {
    if (nav && state.screen.kind === 'route') { if (!nav.route) findRoute(nav); touch(); }
    if (state.screen.kind !== 'music') return;
    if (++n % 5 === 0) pollMusic();
    else localMusicTick();
  }, 2000);
  // Clock: update at the start of every minute. Data: every 10 minutes.
  setTimeout(() => { tickClock(); setInterval(tickClock, 60_000); }, (60 - new Date().getSeconds()) * 1000);
  setInterval(refresh, 10 * 60_000);
}

main();
