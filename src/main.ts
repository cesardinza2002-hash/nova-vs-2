import { waitForEvenAppBridge, OsEventTypeList, AppLocationAccuracy, DeviceConnectType, StartUpPageCreateResult } from '@evenrealities/even_hub_sdk';
import type { AppLocation, EvenAppBridge } from '@evenrealities/even_hub_sdk';
import { DEFAULT_SETTINGS, newId, agendaError, getAgenda, getWeather, sampleAgenda } from './data';
import type { Agenda, Reminder, Settings, Weather } from './data';
import { homePage, statusText, calendarParts, todoPage, weatherPage, alertsPage, alertParts, alertItems, placesPage, routePage, routeText, DAYS, ID, notesItems, notesPage, noteParts, readPage, fitPage, cutBytes, reminderPopup, musicPage, playerText, controlsFor, BIG_ART } from './glasses';
import type { AlertItem, NotesItem, MusicState } from './glasses';
import { APPS, ROWS, TILES, labelRow, tileBytes, tileKey, hasSelected } from './grid';
import type { AppId } from './grid';
import type { Ctx, NovaApp } from './app';
import { connectMic, isListening, onAudio, stopMic } from './voice';
import makeAsk from './apps/ask';
import makeRecord from './apps/record';
import makeTranslate from './apps/translate';
import makeBriefing from './apps/briefing';
import { localNow } from './server';
import * as maps from './maps';
import type { Mode, Place, Pos, Route } from './maps';
import { useAuth, finishLogin, nowPlaying, estimate, isSlowedDown, control, coverBytes, spotifyError } from './spotify';
import type { Control } from './spotify';
import { dataChanged, debug, insideEvenApp, saveProblem, renderMusicStatus, renderNotes, renderReminders, renderTodos, setLink, spotifyReturned, startPhone } from './phone';

// Apps that live in their own file (see app.ts).
type ModuleId = 'ask' | 'record' | 'translate' | 'briefing';
type Screen =
  | { kind: 'home' }
  | { kind: Exclude<AppId, ModuleId>; part?: number } // part: which screen of a long text
  | { kind: 'alert'; item: AlertItem; part?: number }
  | { kind: 'route' }
  | { kind: 'app'; id: ModuleId }
  | { kind: 'note'; item: NotesItem; back: 'notes' | 'reminders'; part?: number }
  | { kind: 'popup'; id: string; back: Screen };

const state = {
  screen: { kind: 'home' } as Screen,
  started: false,
  settings: JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as Settings,
  weather: null as Weather | null,
  agenda: sampleAgenda() as Agenda,
  music: { connected: false, np: null, error: '' } as MusicState,
  selected: 0, // highlighted app on Home
  art: { url: '', big: null as number[] | null },
};

let bridge: EvenAppBridge | null = null;

// The phone may never answer a call when Bluetooth is bad. Every call gets a time limit,
// so one lost answer cannot freeze the screen.
const LIMIT_MS: Record<string, number> = { getAppLocation: 13_000, updateImageRawData: 10_000, getLocalStorage: 8000, setLocalStorage: 15_000 };
class NoAnswer extends Error {}
function patient(b: EvenAppBridge): EvenAppBridge {
  return new Proxy(b, {
    get(o, name: string) {
      const f = Reflect.get(o, name);
      if (typeof f !== 'function') return f;
      return (...args: unknown[]) => {
        const r = f.apply(o, args);
        if (typeof r?.then !== 'function') return r;
        let t: ReturnType<typeof setTimeout>;
        const late = new Promise<never>((_, no) => { t = setTimeout(() => no(new NoAnswer(`${name}: no answer`)), LIMIT_MS[name] ?? 6000); });
        return Promise.race([r, late]).finally(() => clearTimeout(t));
      };
    },
  });
}

// ---------- storage (Even app storage when available, browser storage otherwise) ----------
const fresh = (): Settings => JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
let unreadable = false; // saved data exists but could not be read: never write over it
async function loadSettings(): Promise<Settings> {
  let raw: string | null = null;
  for (let tries = 1; ; tries++) {
    try { raw = bridge ? await bridge.getLocalStorage('nova.settings') : localStorage.getItem('nova.settings'); break; } catch (err) {
      debug('reading saved data: ' + String(err));
      if (tries === 3) { unreadable = true; return fresh(); }
      await new Promise(r => setTimeout(r, 500));
    }
  }
  if (!raw) return fresh();
  try { return { ...fresh(), ...JSON.parse(raw) }; } catch {
    // Damaged: keep a copy aside before starting over.
    debug('saved data is damaged, starting over');
    await bridge?.setLocalStorage('nova.settings.damaged', raw).catch(() => { /* nothing more to do */ });
    return fresh();
  }
}
// One save at a time, each with the newest data, so a slow older save cannot land on top of a newer one.
// false: not saved. Never throws, so a full or slow storage cannot block a screen change.
let saving: Promise<boolean> = Promise.resolve(true);
let saveAgain: ReturnType<typeof setTimeout> | undefined;
const saveSettings = (s: Settings) => saving = saving.then(async () => {
  clearTimeout(saveAgain);
  const ok = await writeSettings(s);
  saveProblem(ok ? '' : unreadable ? 'NOVA could not read your saved data, so changes are not kept. Close NOVA in the Even app and open it again.'
    : 'Your last change could not be saved on this phone. NOVA keeps trying. Do not close it yet.');
  if (!ok && !unreadable) saveAgain = setTimeout(() => saveSettings(s), 10_000);
  return ok;
});
async function writeSettings(s: Settings): Promise<boolean> {
  if (unreadable) { debug('not saved: close and reopen NOVA'); return false; }
  for (let tries = 1; tries <= 2; tries++) {
    try {
      const raw = JSON.stringify(s);
      if (!bridge) { localStorage.setItem('nova.settings', raw); return true; }
      if (await bridge.setLocalStorage('nova.settings', raw)) return true;
    } catch (err) { debug('saving: ' + String(err)); }
  }
  debug('saving failed');
  return false;
}

// ---------- glasses rendering ----------
// Only one redraw at a time. Over Bluetooth a redraw takes a moment; if more requests
// arrive meanwhile, only the newest one is drawn next.
let drawing = false;
let pending: Screen | null = null;
let dirty = false; // something small changed: update Home or the route in place, without a redraw
// What the glasses really show. It follows state.screen a moment later, and stays behind when a drawing fails.
let onGlasses: Screen | null = null;
let shownPage = '';           // that page, to skip redraws that change nothing
let rows: unknown[] = [];     // what each row of the list on the glasses stands for
let misses = 0;               // full pages that failed in a row
let textMisses = 0;
let retry: ReturnType<typeof setTimeout> | undefined;
let away = false;             // NOVA was closed on the glasses
let awayAt = 0;
let hidden = false;           // something else is in front of NOVA
let hiddenTimer: ReturnType<typeof setTimeout> | undefined;
const HIDDEN_MS = 30_000;

const under = (s: Screen) => (s.kind === 'popup' ? s.back : s);
async function show(screen: Screen) {
  const was = under(state.screen), now = under(screen);
  state.screen = screen;
  if (was.kind === 'app' && !(now.kind === 'app' && now.id === was.id)) modules[was.id].close?.();
  if (nav && now.kind !== 'route') stopNav();
  pending = screen;
  await pump();
}

// Draws the whole page again later.
function drawLater(ms: number) {
  retry ??= setTimeout(() => { retry = undefined; pending ??= state.screen; pump(); }, ms);
}
function dontDrawLater() { clearTimeout(retry); retry = undefined; }

async function pump() {
  if (drawing || !bridge || away) return;
  drawing = true;
  try {
    while ((pending || dirty) && !away) {
      const next = pending;
      pending = null;
      dirty = false;
      try {
        if (next) await draw(next);
        if (pending || misses || onGlasses !== state.screen) continue; // small changes only on a page that is really there
        if (state.screen.kind === 'home') await updateHome();
        else if (state.screen.kind === 'route') await updateRoute();
        else if (state.screen.kind === 'music') await updateMusic();
        else if (state.screen.kind === 'app') await sendLateText();
      } catch (err) { debug('draw error: ' + String(err)); }
    }
  } finally {
    drawing = false;
  }
}

// Changes one text on the page. If that keeps failing, the page itself is drawn again.
async function sendText(containerID: number, containerName: string, content: string): Promise<boolean> {
  for (let tries = 1; tries <= 2 && !pending; tries++) {
    try {
      if (await bridge!.textContainerUpgrade({ containerID, containerName, content: cutBytes(content) } as never)) { textMisses = 0; return true; }
    } catch (err) { debug('text: ' + String(err)); if (err instanceof NoAnswer) break; }
  }
  if (!pending && ++textMisses <= 4) drawLater(1000 * textMisses);
  return false;
}
let imageMisses = 0;
// '' when the picture arrived, otherwise what went wrong.
async function sendImage(containerID: number, containerName: string, imageData: number[]): Promise<string> {
  let r = '';
  try { r = String(await bridge!.updateImageRawData({ containerID, containerName, imageData } as never)); } catch (err) { r = String(err); }
  if (r === 'success') { imageMisses = 0; return ''; }
  if (++imageMisses <= 6) setTimeout(touch, 1000 * imageMisses); // the caller sends it again then
  return r;
}

// Quick text changes asked for by an app: only the newest text of each box is sent.
const lateText = new Map<number, { name: string; content: string }>();
async function sendLateText() {
  for (const [containerID, { name, content }] of [...lateText]) {
    lateText.delete(containerID);
    if (pending) return;
    if (!await sendText(containerID, name, content)) return;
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
    if (!await sendText(containerID, containerName, content)) return;
    sentText[containerID] = content;
    if (pending) return;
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
    const problem = await sendImage(ID.tiles + i, `tile${i}`, imageData);
    const ms = Math.round(performance.now() - t0);
    if (first || ms > 500 || problem) debug(`icons ${i}: ${problem || 'success'} in ${ms} ms`);
    if (problem) continue;
    sentTiles[i] = want;
    if (!first && ms > 900 && !slowImages) { slowImages = true; dirty = true; debug('icons are slow: highlighting names only'); return; }
  }
}

async function draw(screen: Screen) {
  if (screen.kind === 'home') {
    sentTiles = [null, null, null, null];
    sentText = { [ID.status]: homeStatus() };
    for (let r = 0; r < ROWS; r++) sentText[ID.labels + r] = labelRow(r, state.selected);
  }
  lateText.clear();
  if (screen.kind === 'route' && nav) { nav.sentText = navText(); nav.sentMap = ['', '']; nav.mapAt = 0; }
  if (screen.kind === 'music') { sentPlayer = playerText(state.music); sentArt = ''; pageArt = state.music.np?.coverUrl ?? ''; }
  const page = fitPage(render(screen));
  const meaning = rowsOf(screen);
  dontDrawLater();
  let ok = false, unsure = false;
  try { ok = await sendPage(page); } catch (err) {
    unsure = err instanceof NoAnswer;
    debug(`redraw ${screen.kind}: ${String(err)}`);
  }
  if (away) return;
  if (ok || unsure) { // without an answer the page may well be there: let taps work, and draw it again to be sure
    onGlasses = screen;
    rows = meaning;
    shownPage = JSON.stringify(page);
    imageMisses = 0;
  }
  if (ok) { misses = 0; setLink('on'); return; }
  if (++misses >= 3) setLink('off');
  debug(`redraw failed: ${screen.kind}`);
  drawLater(Math.min(15_000, 300 * 2 ** misses));
}

async function sendPage(page: object): Promise<boolean> {
  if (state.started) {
    if (await bridge!.rebuildPageContainer(page as never)) return true;
    if (misses < 2) return false;
    state.started = false; // refused again and again: the glasses may have dropped NOVA's page
  }
  const r = await bridge!.createStartUpPageContainer(page as never);
  // The first page can be created only once; after a reload of the phone screen it already exists.
  state.started = r === StartUpPageCreateResult.success || await bridge!.rebuildPageContainer(page as never);
  debug(`glasses page created: ${state.started ? 'ok' : 'failed'} (${r})`);
  return state.started;
}

// The things a list screen shows, in order. Kept with the page, because the data can change while you look at it.
function rowsOf(screen: Screen): unknown[] {
  const { settings } = state;
  switch (screen.kind) {
    case 'todo': return settings.todos.slice(0, 20);
    case 'maps': return settings.places.slice(0, 20);
    case 'alerts': return alertItems(state.agenda, settings.reminders);
    case 'notes': return notesItems([], settings.notes);
    case 'reminders': return notesItems(settings.reminders, []);
    case 'music': return controlsFor(state.music.np);
    default: return [];
  }
}

let sentPlayer = '';
let sentArt = '';
let pageArt = ''; // the cover this page has room for
async function updateMusic() {
  if (!state.music.connected) return;
  const content = playerText(state.music);
  if (content !== sentPlayer) {
    if (!await sendText(ID.player, 'player', content)) return;
    sentPlayer = content;
  }
  // Album cover: loaded once per song, without holding up the glasses.
  const url = state.music.np?.coverUrl ?? '';
  if (!url || url !== pageArt || sentArt === url || pending) return;
  if (state.art.url !== url) {
    state.art = { url, big: null };
    coverBytes(url, BIG_ART).then(big => { if (state.art.url === url) { state.art.big = big; if (state.screen.kind === 'music') touch(); } });
  }
  if (state.art.big && !await sendImage(ID.bigArt, 'big-art', state.art.big)) sentArt = url;
}

// ---------- apps in their own file ----------
const showing = (id: ModuleId) => state.screen.kind === 'app' && state.screen.id === id;
const unread = new Set<string>(); // saved, but could not be read: never write over these
function ctxFor(id: ModuleId): Ctx {
  const key = (k: string) => `nova.${id}.${k}`;
  return {
    get settings() { return state.settings; },
    async save() { if (!await saveSettings(state.settings)) throw new Error('not saved'); },
    async load(k, fallback) {
      for (let tries = 1; ; tries++) {
        try {
          const raw = bridge ? await bridge.getLocalStorage(key(k)) : localStorage.getItem(key(k));
          unread.delete(key(k));
          try { return raw ? JSON.parse(raw) : fallback; } catch { return fallback; } // damaged
        } catch (err) {
          if (tries === 3) { debug(`${id}: could not read ${k}: ${String(err)}`); unread.add(key(k)); return fallback; }
          await new Promise(r => setTimeout(r, 400));
        }
      }
    },
    async store(k, value) {
      if (unread.has(key(k))) throw new Error('not saved: the old data could not be read');
      const raw = value === undefined ? '' : JSON.stringify(value);
      if (!bridge) localStorage.setItem(key(k), raw);
      else if (!await bridge.setLocalStorage(key(k), raw)) throw new Error('not saved');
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
  along: number; arrived: boolean;
  asking: boolean; askedAt: number; offCount: number; fast: number; off: (() => void) | null;
  sentText: string; sentMap: string[]; mapAt: number;
  live: boolean; asks: boolean; // the phone sends updates; waiting for an answer about the position
};
let nav: Nav | null = null;

function toPos(l: AppLocation): Pos {
  const speed = l.speed && l.speed > 0 ? l.speed : 0;
  // Direction is only trustworthy while moving.
  const heading = speed > 0.7 && l.heading !== undefined && l.heading >= 0 ? l.heading : nav?.pos?.heading ?? null;
  return { lat: l.latitude, lon: l.longitude, speed, heading, accuracy: l.accuracy ?? 20 };
}

async function startNav(place: Place) {
  const n: Nav = { place, mode: state.settings.travel, whole: false, pos: null, route: null, problem: '', along: 0, arrived: false, asking: false, askedAt: 0, offCount: 0, fast: 0, off: null, sentText: '', sentMap: ['', ''], mapAt: 0, live: false, asks: false };
  nav = n;
  // A reminder that is on screen stays there; Maps opens when it is answered.
  show(state.screen.kind === 'popup' ? { ...state.screen, back: { kind: 'route' } } : { kind: 'route' });
  if (!bridge) return;
  n.off = bridge.onAppLocationChanged(l => { if (nav === n) onMove(n, toPos(l)); });
  try {
    if (!await bridge.startAppLocationUpdates({ accuracy: AppLocationAccuracy.High, distanceFilter: 3, intervalMs: 2000 })) throw new Error('refused');
    n.live = true;
  } catch (err) { debug('location updates: ' + String(err)); }
  if (!nav) { stopLocation(); return; } // left while the phone was still starting it
  await askPosition(n);
}

// Asks for the position once: at the start, and now and then if the phone does not send updates by itself.
async function askPosition(n: Nav) {
  if (nav !== n || n.asks) return;
  n.asks = true;
  const l = await bridge!.getAppLocation({ accuracy: AppLocationAccuracy.High, timeoutMs: 10000 }).catch(err => { debug('location: ' + String(err)); return null; });
  n.asks = false;
  if (nav !== n) return;
  if (l) {
    const pos = toPos(l);
    if (!n.pos && maps.modeFromSpeed(pos.speed) === 'car') n.mode = 'car';
    onMove(n, pos);
  } else if (!n.pos) n.problem = 'No location. Allow it for Even.';
  touch();
}

function stopNav() {
  nav?.off?.();
  nav = null;
  stopLocation();
}
async function stopLocation() {
  for (let tries = 1; tries <= 6 && !nav; tries++) {
    if (await bridge?.stopAppLocationUpdates().catch(() => false)) return;
    await new Promise(r => setTimeout(r, 1000 * tries));
  }
}

const touch = () => { dirty = true; pump(); };

function onMove(n: Nav, pos: Pos) {
  n.pos = pos;
  // Clearly driving while set to walk or bike: switch by itself.
  n.fast = maps.modeFromSpeed(pos.speed) === 'car' ? n.fast + 1 : 0;
  if (n.mode !== 'car' && n.fast >= 4) { n.mode = 'car'; n.route = null; }
  if (n.route) follow(n, pos);
  if (!n.route || (n.offCount >= 3 && !n.arrived)) findRoute(n);
  maps.loadStreets(pos, n.mode).then(fresh => { if (fresh && nav === n) { n.mapAt = 0; touch(); } }, err => debug('streets: ' + String(err)));
  touch();
}

function follow(n: Nav, pos: Pos) {
  const { off, along } = maps.locate(n.route!, pos, n.along);
  n.along = along;
  n.offCount = off > 50 + pos.accuracy ? n.offCount + 1 : 0;
  // Once there, stay there: the position jumps around while standing still.
  n.arrived = off < 50 + pos.accuracy && n.route!.length - along < 30 || n.arrived && maps.metres([pos.lon, pos.lat], [n.place.lon, n.place.lat]) < 200;
}

async function findRoute(n: Nav, now = false) {
  if (!n.pos || n.asking || (!now && Date.now() - n.askedAt < 15000)) return;
  n.asking = true;
  n.askedAt = Date.now();
  const mode = n.mode;
  try {
    const route = await maps.getRoute(n.pos, n.place, mode);
    if (n.mode === mode) { n.route = route; n.along = 0; n.arrived = false; n.problem = ''; follow(n, n.pos); n.offCount = 0; }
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
  const { place, mode, whole, pos, route, problem, along, arrived } = nav;
  const base = { place: place.name, mode, whole, speedMph: maps.mph(pos?.speed ?? 0), problem, arrived: false };
  if (!pos || !route) return routeText({ ...base, problem: problem || (pos ? '' : 'Finding where you are…') });
  const left = route.length - along;
  if (arrived) return routeText({ ...base, arrived: true });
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
    if (!await sendText(ID.routeText, 'route', content)) return;
    n.sentText = content;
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
    const problem = await sendImage(ID.mapTop + i, `map${i}`, halves[i]);
    const ms = Math.round(performance.now() - t0);
    if (!n.sentMap[i] || ms > 900 || problem) debug(`map ${i}: ${problem || 'success'} in ${ms} ms`);
    if (problem) return; // sent again in a moment
    n.sentMap[i] = key;
  }
}

// ---------- music ----------
let musicBusy = false;
let musicAgain = false;
let controlError = { msg: '', until: 0 };
async function pollMusic(force = false) {
  if (!state.music.connected || away || (!force && state.screen.kind !== 'music')) return;
  if (musicBusy) { musicAgain ||= force; return; }
  musicBusy = true;
  const np = await nowPlaying();
  musicBusy = false;
  if (state.music.connected) { // not disconnected meanwhile
    state.music = { connected: true, np, error: spotifyError || (Date.now() < controlError.until ? controlError.msg : '') };
    renderMusicStatus();
    musicChanged();
  }
  if (musicAgain) { musicAgain = false; pollMusic(true); }
}
// A new cover or other buttons need a new page; anything else is only text.
let musicLayout = '';
function musicChanged() {
  const { np, connected } = state.music;
  const layout = [connected, !!np, np?.coverUrl, np?.canSetVolume].join();
  const same = layout === musicLayout;
  musicLayout = layout;
  if (state.screen.kind !== 'music') return;
  if (same) touch(); else show(state.screen);
}

// Between Spotify checks, move the progress forward locally (no request to Spotify).
let endedAt = 0;
function localMusicTick() {
  const np = state.music.connected && state.music.np && estimate();
  if (!np) return;
  state.music = { ...state.music, np };
  // The song should be over: look for the next one, but not over and over if Spotify is behind.
  if (np.isPlaying && np.durationMs && np.progressMs >= np.durationMs && !isSlowedDown() && Date.now() - endedAt > 8000) { endedAt = Date.now(); pollMusic(true); }
  touch();
}

// One button at a time, so quick presses all count and see each other's result.
let pressing: Promise<void> = Promise.resolve();
function runControl(c: Control) {
  pressing = pressing.then(async () => {
    const err = await control(c, state.music.np);
    if (!state.music.connected) return;
    controlError = { msg: err, until: err ? Date.now() + 8000 : 0 };
    state.music = { ...state.music, np: state.music.np && estimate(), error: err };
    if (state.screen.kind === 'music') touch();
    if (!err) setTimeout(() => pollMusic(true), 800); // Spotify needs a moment to notice
  });
}

// Long texts, cut into screens. null for every other screen.
function partsOf(screen: Screen): string[] | null {
  if (screen.kind === 'calendar') return calendarParts(state.agenda);
  if (screen.kind === 'alert') return alertParts(screen.item);
  if (screen.kind !== 'note') return null;
  const it = screen.item; // the newest version, if it was changed on the phone
  return noteParts(it.kind === 'note' ? { kind: 'note', n: state.settings.notes.find(n => n.id === it.n.id) ?? it.n } : { kind: 'reminder', r: state.settings.reminders.find(r => r.id === it.r.id) ?? it.r });
}

function render(screen: Screen): object {
  const { settings } = state;
  switch (screen.kind) {
    case 'home': return homePage(sentText[ID.status], state.selected);
    case 'calendar': case 'note': case 'alert': return readPage(partsOf(screen)!, screen.part);
    case 'todo': return todoPage(settings.todos);
    case 'music': return musicPage(state.music);
    case 'weather': return weatherPage(state.weather);
    case 'alerts': return alertsPage(alertItems(state.agenda, settings.reminders));
    case 'maps': return placesPage(settings.places);
    case 'route': return routePage(navText());
    case 'notes': return notesPage(notesItems([], settings.notes), 'NOTES');
    case 'reminders': return notesPage(notesItems(settings.reminders, []), 'REMINDERS');
    case 'app': return modules[screen.id].page();
    case 'popup': {
      const r = settings.reminders.find(x => x.id === screen.id);
      return r ? reminderPopup(r, isListening()) : render(screen.back);
    }
  }
}

// Draw again after data changed, if it changes what is on the glasses (a redraw moves a list back to its start).
function redrawIfShowing(...kinds: Screen['kind'][]) {
  if (kinds.includes('notes') || kinds.includes('reminders')) kinds.push('note');
  const s = state.screen;
  if (s.kind === 'popup') { // the reminder on screen was finished or deleted on the phone
    const r = state.settings.reminders.find(x => x.id === s.id);
    if (kinds.includes('reminders') && (!r || r.done)) leavePopup(s.back);
    return;
  }
  if (kinds.includes(s.kind) && !(onGlasses === s && !pending && JSON.stringify(fitPage(render(s))) === shownPage)) show(s);
}

// Pop up reminders that are due (only while NOVA is open in the Even app).
function checkReminders(back: Screen = state.screen): boolean {
  if (back.kind === 'popup' || away) return false;
  const now = Date.now();
  const due = state.settings.reminders.find(r => !r.done && !r.shown && r.at && new Date(r.at).getTime() <= now);
  if (!due) return false;
  due.shown = true;
  show({ kind: 'popup', id: due.id, back });
  saveSettings(state.settings);
  renderReminders();
  return true;
}
// Another reminder may be due as well: then that one comes first.
const leavePopup = (to: Screen) => { if (!checkReminders(to)) show(to); };

function finishReminder(id: string, snooze: boolean) {
  const r = state.settings.reminders.find(x => x.id === id);
  if (!r) return;
  if (snooze) {
    r.at = localNow(new Date(Date.now() + 10 * 60_000));
    r.shown = false;
  } else r.done = true;
  saveSettings(state.settings);
  renderReminders();
}

let today = new Date().toDateString();
function tickClock() {
  checkReminders();
  if (today !== new Date().toDateString()) { today = new Date().toDateString(); refresh(); } // the calendar's "today" is over
  if (state.screen.kind === 'home') touch();
  else redrawIfShowing('alerts', 'reminders'); // something became due, or the next event started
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
  const gesture = isTap(t) || t === OsEventTypeList.SCROLL_TOP_EVENT || t === OsEventTypeList.SCROLL_BOTTOM_EVENT || t === OsEventTypeList.DOUBLE_CLICK_EVENT || t === OsEventTypeList.LONG_PRESS_EVENT;
  if (t !== 8) debug(`glasses: ${EVENT_NAMES[t ?? 0] ?? 'event ' + t} (${e.listEvent ? 'list ' + (ev.currentSelectItemIndex ?? 0) : e.textEvent ? 'text' : 'system'}) on ${state.screen.kind}${state.screen.kind === 'home' ? ' [' + APPS[state.selected].label + ']' : ''}`);
  // A tap waits a moment: if a hold or double-tap follows (hold goes to Home),
  // the tap is cancelled so it doesn't also open or tick something.
  if (pendingTap) { clearTimeout(pendingTap); pendingTap = null; }
  if (gesture) clearTimeout(hiddenTimer);
  if (away && gesture) { // NOVA is in front again without having been told
    if (Date.now() - awayAt > 3000) comeBack();
    return;
  }
  // You act on what you see: while the next page is still on its way, a tap or swipe was meant for the one before.
  // A double-tap may still go back, except where it would snooze an unseen reminder or leave NOVA.
  const s = state.screen;
  const seen = () => state.screen === s && onGlasses === s;
  if (gesture && t !== OsEventTypeList.LONG_PRESS_EVENT && !seen() && (t !== OsEventTypeList.DOUBLE_CLICK_EVENT || s.kind === 'home' || s.kind === 'popup')) return;
  const run = () => { try { handleEvent(e, ev, t); } catch (err) { debug('event error: ' + String(err)); } };
  if (isTap(t)) {
    pendingTap = setTimeout(() => { pendingTap = null; if (seen()) run(); }, TAP_WAIT_MS);
    return;
  }
  run();
}
const TAP_WAIT_MS = 350;
let pendingTap: ReturnType<typeof setTimeout> | null = null;

// One swipe can send several signals. 1: down, -1: up, 0: not a new swipe.
function swiped(type: number | undefined): 1 | -1 | 0 {
  if (type !== OsEventTypeList.SCROLL_BOTTOM_EVENT && type !== OsEventTypeList.SCROLL_TOP_EVENT) return 0;
  const now = Date.now();
  if (Math.abs(now - lastSwipe) < SWIPE_GAP_MS) return 0;
  lastSwipe = now;
  return type === OsEventTypeList.SCROLL_BOTTOM_EVENT ? 1 : -1;
}

// NOVA was closed on the glasses: everything off, and start at Home next time.
function goAway() {
  if (away) return;
  const s = state.screen;
  if (s.kind === 'popup') { // not answered: show it again next time
    const r = state.settings.reminders.find(x => x.id === s.id);
    if (r) { r.shown = false; saveSettings(state.settings); }
  }
  away = true;
  awayAt = Date.now();
  show({ kind: 'home' }); // closes the app and Maps; drawn when NOVA is back
  dontDrawLater();
  clearTimeout(hiddenTimer);
  onGlasses = null;
  misses = textMisses = 0;
  state.started = false;
  stopMic().catch(() => { /* already off */ });
}
function comeBack() {
  away = hidden = false;
  onGlasses = null;
  show(state.screen);
  tickClock();
}

function handleEvent(e: any, ev: any, type: number | undefined) {
  const s = state.screen;

  if (type === OsEventTypeList.FOREGROUND_EXIT_EVENT) {
    hidden = true;
    // Still covered after a while: go Home, so the microphone and location do not stay on unseen.
    clearTimeout(hiddenTimer);
    hiddenTimer = setTimeout(() => {
      const c = state.screen;
      if (under(c).kind !== 'home') show(c.kind === 'popup' ? { ...c, back: { kind: 'home' } } : { kind: 'home' });
    }, HIDDEN_MS);
    return;
  }
  if (type === OsEventTypeList.FOREGROUND_ENTER_EVENT) {
    clearTimeout(hiddenTimer);
    if (away || hidden) comeBack(); // the glasses may have dropped the page
    refresh();
    return;
  }
  if (type === OsEventTypeList.ABNORMAL_EXIT_EVENT || type === OsEventTypeList.SYSTEM_EXIT_EVENT) { goAway(); return; }
  if (s.kind === 'popup') {
    const snooze = type === OsEventTypeList.DOUBLE_CLICK_EVENT || type === OsEventTypeList.LONG_PRESS_EVENT;
    if (!snooze && (!isTap(type) || e.listEvent)) return;
    finishReminder(s.id, snooze);
    leavePopup(type === OsEventTypeList.LONG_PRESS_EVENT ? { kind: 'home' } : s.back);
    return;
  }
  // Hold goes to Home from anywhere.
  if (type === OsEventTypeList.LONG_PRESS_EVENT) {
    if (s.kind !== 'home') show({ kind: 'home' });
    return;
  }
  if (s.kind === 'home') {
    // Swipe moves the highlight one app at a time, left to right, then the next row.
    const step = swiped(type);
    if (step) {
      state.selected = (state.selected + step + APPS.length) % APPS.length;
      touch();
      return;
    }
    // Double-tap on Home asks the glasses to leave NOVA (they show their own question first).
    if (type === OsEventTypeList.DOUBLE_CLICK_EVENT) { bridge?.shutDownPageContainer(1).catch(err => debug('leaving: ' + String(err))); return; }
    if (isTap(type)) openApp(state.selected);
    return;
  }
  if (s.kind === 'app') {
    const app = modules[s.id];
    if (type === OsEventTypeList.DOUBLE_CLICK_EVENT) { if (!app.back?.()) show({ kind: 'home' }); return; }
    if (isTap(type)) { app.tap?.(e.listEvent ? e.listEvent.currentSelectItemIndex ?? 0 : null); return; }
    const dir = e.listEvent ? 0 : swiped(type);
    if (dir) app.swipe?.(dir);
    return;
  }
  if (type === OsEventTypeList.DOUBLE_CLICK_EVENT) {
    show(s.kind === 'note' ? { kind: s.back } : s.kind === 'alert' ? { kind: 'alerts' } : s.kind === 'route' ? { kind: 'maps' } : { kind: 'home' });
    return;
  }
  if (s.kind === 'route' && nav) {
    if (isTap(type)) { nav.whole = !nav.whole; nav.mapAt = 0; touch(); return; }
    const step = swiped(type);
    if (step) {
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
  const parts = partsOf(s);
  const turn = parts && parts.length > 1 ? swiped(type) : 0;
  if (parts && turn) {
    const now = Math.min((s as { part?: number }).part ?? 0, parts.length - 1);
    const part = Math.max(0, Math.min(parts.length - 1, now + turn));
    if (part !== now) show({ ...s, part } as Screen);
    return;
  }
  if (!isTap(type)) return;
  if (!e.listEvent) {
    const id = s.kind === 'alert' ? s.item.reminderId : s.kind === 'note' && s.item.kind === 'reminder' ? s.item.r.id : undefined;
    if (!id) return;
    finishReminder(id, false);
    show({ kind: s.kind === 'note' ? s.back : 'alerts' });
    return;
  }
  const at = e.listEvent.currentSelectItemIndex ?? 0;
  const row = rows[at];
  if (row === undefined) return;
  switch (s.kind) {
    case 'maps': startNav(row as Place); return;
    case 'alerts': show({ kind: 'alert', item: row as AlertItem }); return;
    case 'notes': case 'reminders': show({ kind: 'note', item: row as NotesItem, back: s.kind }); return;
    case 'music': runControl((row as [string, Control])[1]); return;
    case 'todo': {
      const { todos } = state.settings;
      const i = todos[at] === row ? at : todos.indexOf(row as string);
      if (i < 0) return; // already gone
      todos.splice(i, 1);
      show(s);
      saveSettings(state.settings);
      renderTodos();
    }
  }
}

// ---------- data ----------
let asked = 0;
let agendaFor = ''; // link and day of the calendar data we have
async function refresh() {
  const mine = ++asked;
  let coords: { latitude: number; longitude: number } | undefined;
  try {
    const loc = bridge ? await bridge.getAppLocation({ accuracy: AppLocationAccuracy.Medium, timeoutMs: 5000 }) : null;
    if (loc) coords = { latitude: loc.latitude, longitude: loc.longitude };
  } catch { /* use Tampa */ }
  const link = state.settings.calendarUrl;
  const key = `${link} ${new Date().toDateString()}`;
  const [weather, agenda] = await Promise.all([getWeather(coords), getAgenda(link)]);
  if (mine !== asked) return; // a newer request is on its way
  if (weather) state.weather = weather;
  if (agenda) { state.agenda = agenda; agendaFor = key; }
  else if (agendaFor !== key) { // otherwise a short failure: today's data is still good
    agendaFor = '';
    const what = /^Could not reach/.test(agendaError) ? ['No answer from your calendar', 'It tries again by itself.'] : ['Calendar link not working', 'Check it on the phone.'];
    state.agenda = link ? { ...sampleAgenda(), today: what.map(title => ({ time: '', title })) } : sampleAgenda();
  }
  dataChanged(bridge ? !!coords : undefined);
  if (state.screen.kind === 'home') touch();
  else redrawIfShowing('calendar', 'weather', 'alerts');
}

// ---------- phone screen (phone.ts) ----------
const EVENT_NAMES: Record<number, string> = { 0: 'tap', 1: 'swipe up', 2: 'swipe down', 3: 'double-tap', 4: 'app opened', 5: 'app closed', 9: 'hold', 10: 'hold released' };

async function setSpotify(clientId: string, refresh: string) {
  state.settings.spotifyClientId = clientId;
  state.settings.spotifyRefresh = refresh;
  await saveSettings(state.settings);
  useAuth({ clientId, refreshToken: refresh }, async rt => { state.settings.spotifyRefresh = rt; await saveSettings(state.settings); });
  state.music = { connected: !!refresh, np: null, error: '' };
  musicChanged();
  renderMusicStatus();
  if (refresh) await pollMusic(true);
}

function mountApps() {
  for (const id of Object.keys(modules) as ModuleId[]) {
    const el = document.getElementById(`app-${id}`);
    if (el) { el.replaceChildren(); modules[id].mountPhone?.(el); }
  }
}

// The "microphone off" switch: stop listening at once, and leave an app that was using it.
function micChanged() {
  if (!state.settings.micOff) return;
  stopMic().catch(() => { /* already off */ });
  const s = state.screen.kind === 'popup' ? state.screen.back : state.screen;
  if (s.kind === 'app' && s.id !== 'briefing') show({ kind: 'home' });
}

const openPhone = () => startPhone({
  settings: () => state.settings,
  save: () => saveSettings(state.settings),
  inApp: !!bridge,
  data: () => ({ agenda: state.agenda, weather: state.weather }),
  music: () => state.music,
  changed: (...what) => redrawIfShowing(...what),
  refresh,
  position: async () => {
    const l = await bridge?.getAppLocation({ accuracy: AppLocationAccuracy.Low, timeoutMs: 4000 }).catch(() => null);
    return l ? toPos(l) : null;
  },
  setSpotify, micChanged, mountApps,
});

async function main() {
  const even = await waitForEvenAppBridge();
  if (await insideEvenApp()) bridge = patient(even);
  debug(`NOVA build ${__BUILD__}, ${bridge ? 'in the Even app' : 'in a web browser'}`);
  state.settings = await loadSettings();
  const login = await finishLogin().catch(e => ({ error: String(e) }));
  openPhone();
  mountApps();
  if (login) await spotifyReturned(login);
  if (state.settings.spotifyRefresh) {
    useAuth({ clientId: state.settings.spotifyClientId, refreshToken: state.settings.spotifyRefresh }, async rt => { state.settings.spotifyRefresh = rt; await saveSettings(state.settings); });
    state.music.connected = true;
  }
  if (!bridge) { insideEvenApp(Infinity).then(() => location.reload()); return; } // the Even app was very slow to answer
  connectMic({ audioControl: on => bridge!.audioControl(on), blocked: () => state.settings.micOff });
  stopMic().catch(() => { /* was not on */ });
  bridge.onEvenHubEvent(onEvent);
  setInterval(() => { if (state.screen.kind === 'app') modules[state.screen.id].second?.(); }, 1000);
  // Glasses that were out of reach are back: draw the page again.
  let linked = true;
  bridge.onDeviceStatusChanged(d => {
    const now = d.connectType === DeviceConnectType.Connected;
    if (now && !linked && !away) show(state.screen);
    if (now || d.connectType === DeviceConnectType.Disconnected) linked = now;
  });
  await show({ kind: 'home' });
  refresh();
  checkReminders();
  pollMusic(true);
  // Music: only while the Music app is open. Ask Spotify every 10 s (it allows personal apps
  // few requests) and move the progress bar on our own in between.
  let n = 0, noUpdates = 0;
  setInterval(() => {
    if (nav && state.screen.kind === 'route') { if (!nav.route) findRoute(nav); if (!nav.live && ++noUpdates % 4 === 0) askPosition(nav); touch(); }
    if (state.screen.kind !== 'music') return;
    if (++n % 5 === 0) pollMusic();
    else localMusicTick();
  }, 2000);
  // Clock: update at the start of every minute. Data: every 10 minutes.
  // Set anew each time: after the phone was asleep a fixed minute timer would run late.
  const nextMinute = () => { setTimeout(() => { nextMinute(); tickClock(); }, 60_050 - Date.now() % 60_000); };
  nextMinute();
  document.addEventListener('visibilitychange', () => { if (!document.hidden) tickClock(); });
  setInterval(refresh, 10 * 60_000);
}

main();
