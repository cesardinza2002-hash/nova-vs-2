// The phone screen: three tabs (Today, Apps, Setup), the setup checklist, backup and Troubleshooting.
// main.ts hands over what it needs through `Core`; nothing here talks to the glasses directly.
import { DEFAULT_SETTINGS, agendaError, newId } from './data';
import type { Agenda, Settings, Weather } from './data';
import type { MusicState } from './glasses';
import * as maps from './maps';
import type { Pos } from './maps';
import { checkServer, serverReady } from './server';
import { REDIRECT, spotifyError, startLogin } from './spotify';
import { decodeBackup, encodeBackup, merge } from './backup';

export type Core = {
  settings(): Settings;                            // live object
  save(): Promise<boolean>;                        // false: not saved (NOVA shows that at the top of the phone screen)
  inApp: boolean;                                  // false in an ordinary web browser
  data(): { agenda: Agenda; weather: Weather | null };
  music(): MusicState;
  changed(...what: ('todo' | 'reminders' | 'alerts' | 'notes' | 'maps')[]): void; // redraw the glasses if they show it
  refresh(): Promise<void>;                        // weather and calendar
  position(): Promise<Pos | null>;
  setSpotify(clientId: string, refresh: string): Promise<void>;
  micChanged(): void;                              // the microphone switch was moved
  mountApps(): void;                               // fill the app-... sections
};
let core: Core;

// Where NOVA lives on the web. Spotify only signs in from there, so the installed version sends people to it.
const WEB_APP = 'https://cesardinza2002-hash.github.io/nova-vs-2/';
const onWeb = /\.github\.io$/.test(location.hostname);

// The web bridge always says it is ready, even in Safari. Only the Even app adds this handler.
export async function insideEvenApp(ms = 3000): Promise<boolean> {
  const ready = () => typeof (window as any).flutter_inappwebview?.callHandler === 'function';
  for (const end = Date.now() + ms; !ready() && Date.now() < end;) await new Promise(r => setTimeout(r, 100));
  return ready();
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const input = (id: string) => $<HTMLInputElement>(id);
const plural = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`;

type Is = 'none' | 'wait' | 'ok' | 'warn';
// A message under a form. Screen readers read it out because the element has role="status".
function say(id: string, text: string, is: Is = 'none') {
  const el = $(id);
  el.dataset.is = is;
  el.textContent = text;
}

// ---------- Troubleshooting ----------
const debugLines: string[] = [];
// Nothing private may get in here: people send this box to others.
function clean(msg: string): string {
  if (core) {
    const s = core.settings();
    const key = splitCalendar(s.calendarUrl).key;
    for (const secret of [s.serverToken, s.spotifyRefresh, s.spotifyClientId, key, encodeURIComponent(key)]) {
      if (secret.length > 3) msg = msg.split(secret).join('[hidden]');
    }
  }
  return msg
    .replace(/\b([a-z][\w+.-]*:\/\/[^\s/?#"')]+)[^\s"')]*/gi, '$1/…')          // web addresses: only the site
    .replace(/\?[^\s"')]*=[^\s"')]*/g, '?…')
    .replace(/\b(bearer|key|token|code|password|secret)(["']?\s*[=:]\s*["']?|\s+(?=\S{12}))[^\s"',;&]+/gi, '$1 [hidden]')
    .replace(/[^\s@"'<]+@[^\s@"'>]+\.\w+/g, '[email]')
    .replace(/Unexpected (token|identifier|string|number|character).*|.*is not valid JSON.*/gi, 'unreadable data')  // browsers quote the data here
    .replace(/[\w-]{24,}/g, '[hidden]')
    .slice(0, 300);
}
export function debug(msg: string) {
  debugLines.unshift(`${new Date().toTimeString().slice(0, 8)}  ${clean(msg)}`);
  debugLines.length = Math.min(debugLines.length, 40);
  const el = document.getElementById('debugLog');
  if (el) el.textContent = debugLines.join('\n');
}
window.addEventListener('error', e => debug('error: ' + e.message));
window.addEventListener('unhandledrejection', e => debug('error: ' + String(e.reason)));

function report(): string {
  const states = items.map(i => `${i.name}: ${{ none: 'not set up', wait: 'checking', ok: 'ready', warn: 'needs attention. ' + i.text }[i.is]}`);
  const kind = !core.inApp ? 'web browser' : onWeb ? 'QR version' : 'installed version';
  return [`NOVA build ${__BUILD__} (${kind})`, navigator.userAgent, ...states.map(clean), `Microphone switch: ${core.settings().micOff ? 'off for work' : 'normal'}`, '', ...debugLines.map(clean)].join('\n');
}

// The small line at the top right.
export function setLink(is: 'on' | 'off' | 'browser') {
  const el = $('link');
  el.dataset.is = is;
  el.textContent = { on: 'On your glasses', off: 'Glasses not answering', browser: 'In a web browser' }[is];
  $('linkHelp').hidden = is !== 'off';
  $('linkHelp').textContent = 'Check in the Even app that your glasses are connected. Then close NOVA and open it again.';
}

// Shown over everything until saving works again. '' when all is well.
export function saveProblem(text: string) {
  let el = document.getElementById('saveProblem');
  if (!el) {
    if (!text) return;
    el = Object.assign(document.createElement('p'), { id: 'saveProblem' });
    el.setAttribute('role', 'alert');
    el.style.cssText = 'position:sticky;top:0;z-index:5;margin:8px 0;padding:12px;border:1px solid #ffb84d;border-radius:12px;background:#2b1d05;color:#ffd9a0';
    document.querySelector('main')!.prepend(el);
  }
  el.hidden = !text;
  el.textContent = text;
}
const NOT_SAVED = 'Not saved yet. See the message at the top.';

// ---------- tabs ----------
const TABS = ['today', 'apps', 'setup'] as const;
type Tab = typeof TABS[number];
function openTab(tab: Tab, focus = false) {
  $('undo').hidden = true;
  for (const t of TABS) {
    const on = t === tab;
    $(`p-${t}`).hidden = !on;
    $(`t-${t}`).setAttribute('aria-selected', String(on));
    $(`t-${t}`).tabIndex = on ? 0 : -1;
  }
  scrollTo(0, 0);
  if (focus) $(`t-${tab}`).focus();
}
function wireTabs() {
  TABS.forEach((t, i) => {
    $(`t-${t}`).onclick = () => openTab(t);
    $(`t-${t}`).onkeydown = e => {
      const to = ({ ArrowRight: i + 1, ArrowLeft: i + 2, Home: 0, End: 2 } as Record<string, number>)[e.key];
      if (to === undefined) return;
      e.preventDefault();
      openTab(TABS[to % 3], true);
    };
  });
  for (const b of document.querySelectorAll<HTMLElement>('[data-setup]')) b.onclick = () => openSetup(b.dataset.setup as ItemId);
}
function openSetup(id: ItemId) {
  openTab('setup');
  for (const i of items) $<HTMLDetailsElement>(`s-${i.id}`).open = i.id === id;
  const top = $(`s-${id}`).querySelector('summary')!;
  top.scrollIntoView({ block: 'start' });
  top.focus({ preventScroll: true });
}

// ---------- copy ----------
// Must run straight from a tap: phones refuse to copy after a wait.
async function copy(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* older way below */ }
  const t = document.createElement('textarea');
  t.value = text;
  t.readOnly = true;
  t.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
  const back = document.activeElement as HTMLElement | null;
  document.body.append(t);
  t.select();
  t.setSelectionRange(0, text.length);
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { /* not allowed here */ }
  t.remove();
  back?.focus?.({ preventScroll: true });
  return ok;
}
function copyButton(btn: HTMLElement, text: () => string) {
  const label = btn.textContent;
  btn.setAttribute('aria-live', 'polite');
  btn.onclick = async () => {
    btn.textContent = await copy(text()) ? 'Copied' : 'Press and hold the text to copy';
    setTimeout(() => { btn.textContent = label; }, 2500);
  };
}

// ---------- lists ----------
type Act = { text: string; label: string; run: () => void };
function listRow(text: string, sub: string, acts: Act[], due = false) {
  const li = document.createElement('li');
  const div = document.createElement('div');
  div.append(Object.assign(document.createElement('span'), { textContent: text }));
  if (sub) div.append(Object.assign(document.createElement('div'), { className: due ? 'muted due' : 'muted', textContent: sub }));
  const box = Object.assign(document.createElement('div'), { className: 'acts' });
  for (const a of acts) {
    const b = Object.assign(document.createElement('button'), { type: 'button', textContent: a.text, onclick: a.run });
    b.setAttribute('aria-label', a.label);
    box.append(b);
  }
  li.append(div, box);
  return li;
}
function fill(id: string, rows: HTMLLIElement[], empty: string) {
  $(id).replaceChildren(...rows.length ? rows : [Object.assign(document.createElement('li'), { className: 'empty', textContent: empty })]);
}

// Taking something off a list can be undone for a while, so no "are you sure?" questions.
let undoTimer: ReturnType<typeof setTimeout> | undefined;
function offerUndo(text: string, back: () => void, headingId: string) {
  const bar = $('undo');
  clearTimeout(undoTimer);
  bar.hidden = false;
  bar.querySelector('span')!.textContent = text;
  bar.querySelector('button')!.onclick = () => { bar.hidden = true; back(); $(headingId).focus({ preventScroll: true }); };
  undoTimer = setTimeout(() => { bar.hidden = true; }, 12000);
  $(headingId).focus({ preventScroll: true }); // the tapped button is gone
}
// Take one entry out of a list in the settings, with undo.
function remove<T>(list: () => T[], at: number, text: string, headingId: string, after: () => void) {
  if (at < 0) { after(); return; } // the glasses took it away meanwhile
  const [item] = list().splice(at, 1);
  for (const id of ['todoSay', 'reminderSay', 'noteSay', 'placeStatus']) say(id, ''); // 'Added …' is old news now
  core.save();
  after();
  offerUndo(text, () => { list().splice(Math.min(at, list().length), 0, item); core.save(); after(); }, headingId);
}
const short = (t: string) => t.length > 40 ? t.slice(0, 39).trimEnd() + '…' : t;

export function renderTodos() {
  const list = () => core.settings().todos;
  fill('todos', list().map((t, i) => listRow(t, '', [{
    text: 'Done', label: `Mark "${t}" done`,
    run: () => remove(list, list()[i] === t ? i : -1, `Done: ${short(t)}`, 'todo-h', () => { renderTodos(); core.changed('todo'); }),
  }])), 'Nothing to do.');
}

const when = (at: string) => new Date(at).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
export function renderReminders() {
  const list = () => core.settings().reminders;
  const open = list().filter(r => !r.done).sort((a, b) => (a.at || '9').localeCompare(b.at || '9'));
  fill('reminders', open.map(r => {
    const late = !!r.at && new Date(r.at).getTime() <= Date.now();
    return listRow(r.text, r.at ? (late ? 'Due since ' : '') + when(r.at) : 'No time, so it does not pop up', [{
      text: 'Done', label: `Mark reminder "${r.text}" done`,
      run: () => remove(list, list().indexOf(r), `Done: ${short(r.text)}`, 'rem-h', () => { renderReminders(); core.changed('reminders', 'alerts'); }),
    }], late);
  }), 'No reminders.');
}

let editing = ''; // id of the note in the form, or '' for a new one
function editNote(id: string) {
  const n = core.settings().notes.find(x => x.id === id);
  editing = n?.id ?? '';
  input('noteTitle').value = n?.title ?? '';
  $<HTMLTextAreaElement>('noteBody').value = n?.body ?? '';
  $('noteSave').textContent = n ? 'Save changes' : 'Save note';
  $('noteCancel').hidden = !n;
  if (n) { say('noteSay', 'Read or change the note, then save it.'); $('noteBody').focus(); }
}
export function renderNotes() {
  const list = () => core.settings().notes;
  fill('notes', [...list()].sort((a, b) => b.created - a.created).map(n => {
    const first = n.body.split('\n')[0];
    const name = n.title || short(first) || 'Untitled';
    return listRow(name, n.title ? first.slice(0, 80) : '', [
      { text: 'Open', label: `Open note "${name}"`, run: () => editNote(n.id) },
      { text: 'Delete', label: `Delete note "${name}"`, run: () => {
        if (editing === n.id) { editNote(''); say('noteSay', ''); }
        remove(list, list().indexOf(n), `Deleted: ${short(name)}`, 'notes-h', () => { renderNotes(); core.changed('notes'); });
      } },
    ]);
  }), 'No notes yet.');
}

function renderPlaces() {
  const list = () => core.settings().places;
  fill('places', list().map(p => listRow(p.name, p.address, [{
    text: 'Remove', label: `Remove place "${p.name}"`,
    run: () => remove(list, list().indexOf(p), `Removed: ${short(p.name)}`, 'places-h', () => { renderPlaces(); core.changed('maps'); }),
  }])), 'No places yet.');
  renderSetup();
}

function wireToday() {
  $<HTMLFormElement>('todoForm').onsubmit = async ev => {
    ev.preventDefault();
    const v = input('todoInput').value.trim();
    if (!v) { say('todoSay', 'Type something to do first.', 'warn'); return; }
    const { todos } = core.settings();
    // The example line makes room for the first real one.
    if (todos.length === 1 && todos[0] === DEFAULT_SETTINGS.todos[0]) todos.length = 0;
    todos.push(v);
    input('todoInput').value = '';
    const ok = await core.save();
    renderTodos();
    say('todoSay', ok ? `Added: ${short(v)}` : NOT_SAVED, ok ? 'ok' : 'warn');
    core.changed('todo');
  };
  $<HTMLFormElement>('reminderForm').onsubmit = async ev => {
    ev.preventDefault();
    const text = input('reminderText').value.trim();
    const at = input('reminderAt').value;
    if (!text) { say('reminderSay', 'Type what to remind you of.', 'warn'); return; }
    if (at && new Date(at).getTime() <= Date.now()) { say('reminderSay', 'That time has already passed. Choose a later one.', 'warn'); return; }
    core.settings().reminders.push({ id: newId(), text, at, done: false, shown: false });
    input('reminderText').value = input('reminderAt').value = '';
    const ok = await core.save();
    renderReminders();
    say('reminderSay', !ok ? NOT_SAVED : at ? `Added for ${when(at)}.` : 'Added without a time.', ok ? 'ok' : 'warn');
    core.changed('reminders', 'alerts');
  };
  $('noteCancel').onclick = () => { editNote(''); say('noteSay', ''); };
  $<HTMLFormElement>('noteForm').onsubmit = async ev => {
    ev.preventDefault();
    const title = input('noteTitle').value.trim();
    const body = $<HTMLTextAreaElement>('noteBody').value.trim();
    if (!title && !body) { say('noteSay', 'Write something first.', 'warn'); return; }
    const old = core.settings().notes.find(n => n.id === editing);
    if (old) Object.assign(old, { title, body });
    else core.settings().notes.push({ id: newId(), title, body, created: Date.now() });
    editNote('');
    const ok = await core.save();
    renderNotes();
    say('noteSay', ok ? 'Saved.' : NOT_SAVED, ok ? 'ok' : 'warn');
    core.changed('notes');
  };
}

function wirePlaces() {
  $('goPlaces').onclick = () => { openTab('apps'); $('placesCard').scrollIntoView({ block: 'start' }); input('placeName').focus({ preventScroll: true }); };
  let search = 0;
  $<HTMLFormElement>('placeForm').onsubmit = async ev => {
    ev.preventDefault();
    const name = input('placeName').value.trim();
    const address = input('placeAddress').value.trim();
    if (!name || !address) { say('placeStatus', 'Fill in both the name and the address.', 'warn'); return; }
    const mine = ++search;
    $('placeFound').replaceChildren();
    say('placeStatus', 'Searching…');
    try {
      const list = await maps.findPlaces(address, await core.position());
      if (mine !== search) return;
      say('placeStatus', list.length ? 'Which one is it?' : 'Nothing found. Add the city, or check the spelling.', list.length ? 'none' : 'warn');
      $('placeFound').replaceChildren(...list.map(f => listRow(f.address, '', [{
        text: 'Save', label: `Save ${f.address}`,
        run: async () => {
          core.settings().places.push({ id: newId(), name, ...f });
          const ok = await core.save();
          $('placeFound').replaceChildren();
          input('placeName').value = input('placeAddress').value = '';
          renderPlaces();
          say('placeStatus', ok ? `Saved ${short(name)}.` : NOT_SAVED, ok ? 'ok' : 'warn');
          $('places-h').focus({ preventScroll: true });
          core.changed('maps');
        },
      }])));
    } catch (err) {
      if (mine !== search) return;
      say('placeStatus', 'The address search did not answer. Try again in a minute.', 'warn');
      debug('address search: ' + String(err));
    }
  };
}

// ---------- setup checklist ----------
type ItemId = 'server' | 'calendar' | 'spotify' | 'places' | 'location';
type Item = { id: ItemId; name: string; is: Is; text: string };
const items: Item[] = [
  { id: 'server', name: 'NOVA server', is: 'none', text: '' },
  { id: 'calendar', name: 'Calendar and email', is: 'none', text: '' },
  { id: 'spotify', name: 'Spotify', is: 'none', text: '' },
  { id: 'places', name: 'Places', is: 'none', text: '' },
  { id: 'location', name: 'Location permission', is: 'none', text: '' },
];
let server = { is: 'wait' as Is, text: 'Checking…' };  // result of the last test
let located: boolean | null = null;                    // null: not tried yet
let calendarBusy = true;                               // until the first answer

function status(id: ItemId): [Is, string] {
  const s = core.settings();
  switch (id) {
    case 'server':
      if (serverReady(s)) return [server.is, server.text];
      return s.serverUrl || s.serverToken ? ['warn', s.serverUrl ? 'The NOVA password is missing.' : 'The server address is missing.'] : ['none', 'Not set up. Needed for Ask, Record and Translate.'];
    case 'calendar': {
      if (!s.calendarUrl) return ['none', 'Not set up'];
      if (calendarBusy) return ['wait', 'Checking…'];
      const { agenda } = core.data();
      if (!agenda.connected) return ['warn', calendarProblem()];
      return ['ok', `Working. ${plural(agenda.today.length, 'event')} left today${agenda.unread === null ? '' : ', ' + plural(agenda.unread, 'unread email')}.`];
    }
    case 'spotify':
      if (!s.spotifyRefresh) return ['none', 'Not set up. Optional, needs Spotify Premium.'];
      if (spotifyError && !/slow down/.test(spotifyError)) return ['warn', /expired|not connected/.test(spotifyError) ? 'The sign-in ended. Connect Spotify again.' : /fetch|load failed|network/i.test(spotifyError) ? 'Spotify did not answer. Check your internet.' : spotifyError];
      return ['ok', 'Signed in.'];
    case 'places':
      return s.places.length ? ['ok', `${plural(s.places.length, 'place')} saved.`] : ['none', 'No places saved yet. Optional.'];
    case 'location':
      if (!core.inApp) return ['none', 'Works only inside the Even app.'];
      return located === null ? ['wait', 'Checking…'] : located ? ['ok', 'Working.'] : ['warn', 'NOVA could not get your location.'];
  }
}
// When the script is not open to "Anyone", Google answers with a sign-in page that a web app may not read:
// that looks the same as no internet, so say both.
const calendarProblem = () => !/^Could not reach/.test(agendaError) ? agendaError || 'Google did not answer. Try again.'
  : navigator.onLine === false ? 'There is no internet right now.'
  : 'Google did not send your calendar. If your internet works, open Deploy, Manage deployments in your script. Check that “Who has access” is Anyone, and copy the Web app link again.';

function renderSetup() {
  for (const i of items) {
    [i.is, i.text] = status(i.id);
    const el = $(`s-${i.id}`);
    el.dataset.is = i.is;
    const st = el.querySelector('.state')!;
    const text = i.is === 'warn' ? `Needs attention. ${i.text}` : i.text;
    if (st.textContent !== text) st.textContent = text;
  }
  const s = core.settings();
  const ready = items.filter(i => i.is === 'ok').length;
  const warn = items.filter(i => i.is === 'warn').length;
  const attention = warn ? `, ${warn} ${warn === 1 ? 'needs' : 'need'} attention` : '';
  const line = `${ready} of ${items.length} ready${attention || (ready === items.length ? '. All set.' : '')}`;
  if ($('readyText').textContent !== line) $('readyText').textContent = line;
  [...$('readyBar').children].forEach((el, n) => { (el as HTMLElement).dataset.is = items[n].is; });
  $('setupDot').hidden = !warn;
  $('setupDotText').textContent = attention;
  $('needServer').hidden = serverReady(s);
  $('serverForget').hidden = !s.serverUrl && !s.serverToken;
  $('calForget').hidden = !s.calendarUrl;
  $('moveSpotifyRow').hidden = !s.spotifyRefresh;
  $('goPlaces').textContent = s.places.length ? 'See or add places' : 'Add places';
}

// New weather, calendar or location arrived.
export function dataChanged(gotLocation?: boolean) {
  if (gotLocation !== undefined) located = gotLocation;
  calendarBusy = false;
  const { agenda, weather } = core.data();
  const parts = [weather ? `${weather.tempF}°F${weather.label ? ', ' + weather.label : ''}` : 'Weather is not available right now'];
  if (agenda.connected) {
    parts.push(agenda.today.length ? `${plural(agenda.today.length, 'event')} left today` : 'nothing else on your calendar today');
    if (agenda.unread) parts.push(plural(agenda.unread, 'unread email'));
  }
  $('glance').textContent = parts.join(' · ');
  renderSetup();
}

// What the server says about itself; needs no password. null: something else answered.
type Health = { ask: boolean; transcribe: boolean };
async function serverHealth(url: string): Promise<Health | null> {
  const stop = new AbortController();
  const t = setTimeout(() => stop.abort(), 10000);
  try {
    const j = await (await fetch(url + '/health', { signal: stop.signal })).json().catch(e => { if (stop.signal.aborted) throw e; return null; });
    return j?.ok === true && typeof j.features === 'object' ? { ask: !!j.features?.ask, transcribe: !!j.features?.transcribe } : null;
  } finally { clearTimeout(t); }
}

let serverTest = 0;
const bad = (text: string) => ({ is: 'warn' as Is, text });
async function tryServer(s: Settings): Promise<typeof server> {
  let health: Health | null;
  try { health = await serverHealth(s.serverUrl.replace(/\/+$/, '')); } catch { return bad(navigator.onLine === false ? 'There is no internet right now.' : 'Could not reach the server. Check your internet, and copy the address from Cloudflare again. It ends in workers.dev.'); }
  if (!health) return bad('That address answered, but it is not a NOVA server. Copy the address of nova-server from Cloudflare again.');
  try { await checkServer(s); } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return bad(/^Wrong NOVA password/.test(msg) ? 'The server was found, but the password is wrong. It must be the same as NOVA_TOKEN in Cloudflare. Tap Show password to check it.'
      : /NOVA_TOKEN/.test(msg) ? 'The server was found, but it has no password yet. In Cloudflare, add NOVA_TOKEN with 20 or more characters.' : msg);
  }
  if (!health.ask) return bad('The password is right, but the Anthropic key is missing. In Cloudflare, add ANTHROPIC_API_KEY.');
  if (!health.transcribe) return bad('The password is right, but speech is not ready. In Cloudflare, check that Workers AI is on for this server.');
  return { is: 'ok', text: 'Connected.' };
}
async function testServer() {
  const s = core.settings();
  if (!serverReady(s)) { renderSetup(); return; }
  const mine = ++serverTest;
  server = { is: 'wait', text: 'Checking…' };
  renderSetup();
  const result = await tryServer({ ...s });
  if (mine !== serverTest) return;
  server = result;
  renderSetup();
}

// Pasting often adds spaces or line breaks; an address never has any.
const pastedLink = (id: string) => {
  const v = input(id).value.replace(/[\s\u200b-\u200d\ufeff]+/g, '').replace(/^http:/i, 'https:');
  return !v || /^[a-z]+:\/\//i.test(v) ? v : 'https://' + v;
};
const ANTHROPIC_KEY = 'That is your Anthropic key. It belongs only in Cloudflare, never in NOVA.';
const isKey = (v: string) => /^(https:\/\/)?sk-/i.test(v);

// Anything after the site is dropped. Returns '' when it cannot be a server address.
function tidyServer(v: string): string {
  try {
    const u = new URL(v);
    return u.protocol === 'https:' && u.hostname.includes('.') && !u.username ? u.origin : '';
  } catch { return ''; }
}
function addressProblem(v: string, url: string): string {
  if (isKey(v)) return `${ANTHROPIC_KEY} Here goes the address of your server, from step 6.`;
  if (/^https:\/\/([\w-]+\.)*(cloudflare\.com|github\.com|github\.io|claude\.com)$/.test(url)) return 'That is a website, not your server. In Cloudflare, open nova-server and copy the address that ends in workers.dev.';
  if (!url || /your-name/i.test(url)) return `${url ? '“your-name” is only an example.' : 'That address does not look right.'} Copy yours from Cloudflare. It is like https://nova-server.your-name.workers.dev`;
  return '';
}
function passwordProblem(p: string): string {
  if (isKey(p)) return `${ANTHROPIC_KEY} Here goes the NOVA password you made up in step 3.`;
  if (!p) return 'Type your NOVA password too. It is the one you made up in step 3.';
  if (!/^[\x21-\x7e]+$/.test(p)) return 'The NOVA password can only have plain letters, numbers and signs, without spaces.';
  return p.length < 20 ? 'The NOVA password needs 20 or more characters. Make up a longer one, put it in NOVA_TOKEN in Cloudflare, and type it here.' : '';
}
// The calendar link is kept as one address with ?key=password; people see two separate fields.
function splitCalendar(url: string): { link: string; key: string } {
  try {
    const u = new URL(url);
    return { link: u.origin + u.pathname, key: u.searchParams.get('key') ?? '' };
  } catch { return { link: url, key: '' }; }
}

function fillForms() {
  const s = core.settings();
  const cal = splitCalendar(s.calendarUrl);
  input('serverUrl').value = s.serverUrl;
  input('serverToken').value = s.serverToken;
  input('calendarUrl').value = cal.link;
  input('calendarKey').value = cal.key;
  input('spotifyClientId').value = s.spotifyClientId;
  input('micOff').checked = s.micOff;
}

function wireSetup() {
  for (const b of document.querySelectorAll<HTMLElement>('[data-copy]')) copyButton(b, () => b.dataset.copy!);
  for (const b of document.querySelectorAll<HTMLElement>('[data-reveal]')) {
    b.onclick = () => {
      const f = input(b.dataset.reveal!);
      f.type = f.type === 'password' ? 'text' : 'password';
      b.textContent = f.type === 'password' ? 'Show password' : 'Hide password';
    };
  }

  $<HTMLFormElement>('serverForm').onsubmit = async ev => {
    ev.preventDefault();
    const typed = pastedLink('serverUrl');
    const url = tidyServer(typed);
    const token = input('serverToken').value.trim();
    const wrongUrl = addressProblem(typed, url);
    const problem = wrongUrl || passwordProblem(token);
    if (problem) {
      const f = input(wrongUrl ? 'serverUrl' : 'serverToken');
      if (isKey(f.value.trim())) f.value = '';
      say('serverSay', problem, 'warn');
      f.focus();
      return;
    }
    input('serverUrl').value = url;
    Object.assign(core.settings(), { serverUrl: url, serverToken: token });
    say('serverSay', await core.save() ? 'Saved. Testing…' : 'Testing…');
    await testServer();
    say('serverSay', server.is === 'ok' ? 'Connected. To test your Anthropic key too, open Apps and type a question under Ask Claude.' : server.text, server.is);
    if (server.is === 'ok' && !/\.workers\.dev$/.test(new URL(url).hostname)) say('serverSay', 'Connected here. The installed version of NOVA only allows addresses that end in workers.dev, so use that one there.', 'warn');
  };
  $('serverForget').onclick = async () => {
    Object.assign(core.settings(), { serverUrl: '', serverToken: '' });
    serverTest++;
    await core.save();
    fillForms();
    renderSetup();
    say('serverSay', 'Removed from this phone.');
  };

  $<HTMLFormElement>('calForm').onsubmit = async ev => {
    ev.preventDefault();
    const typed = pastedLink('calendarUrl');
    const { link, key: inLink } = splitCalendar(typed);
    const password = input('calendarKey').value.trim();
    // A password just typed counts more than one inside the link.
    const key = password && password !== splitCalendar(core.settings().calendarUrl).key ? password : inLink || password;
    const wrongLink = isKey(typed) ? `${ANTHROPIC_KEY} Here goes the Web app link from Google.`
      : !/^https:\/\/script\.google\.com\/./.test(link) || !/\/s\/[^/]+\/(exec|dev)$/.test(link) ? 'That is not the Web app link. In your script, open Deploy, Manage deployments, and copy the link that ends with /exec.'
      : link.endsWith('/dev') ? 'That is the test link: it ends with /dev and does not work here. Open Deploy, Manage deployments, and copy the link that ends with /exec.' : '';
    const problem = wrongLink || (!key ? 'Type the calendar password too. It is the one you put in NOVA_CALENDAR_KEY.' : isKey(key) ? `${ANTHROPIC_KEY} Here goes the calendar password from step 3.` : '');
    if (problem) {
      const f = input(wrongLink ? 'calendarUrl' : 'calendarKey');
      if (isKey(f.value.trim())) f.value = '';
      say('calSay', problem, 'warn');
      f.focus();
      return;
    }
    core.settings().calendarUrl = `${link}?key=${encodeURIComponent(key)}`;
    input('calendarUrl').value = link;
    input('calendarKey').value = key;
    say('calSay', await core.save() ? 'Saved. Testing…' : 'Testing…');
    calendarBusy = true;
    renderSetup();
    await core.refresh();
    const [is, text] = status('calendar');
    say('calSay', is === 'ok' ? 'It works. ' + (core.data().agenda.emails?.length ? 'Email senders are on.' : 'Your calendar is on your glasses.') : text, is);
  };
  $('calForget').onclick = async () => {
    core.settings().calendarUrl = '';
    await core.save();
    fillForms();
    say('calSay', 'Removed from this phone.');
    core.refresh();
  };

  $('locationCheck').onclick = async () => {
    say('locationSay', 'Checking. This can take a few seconds…');
    located = !!await core.position();
    renderSetup();
    say('locationSay', located ? 'It works.' : 'Still no location. Follow step 2, then try again. Indoors it can also fail for a moment.', located ? 'ok' : 'warn');
    if (located) core.refresh();
  };

  input('micOff').onchange = async () => {
    core.settings().micOff = input('micOff').checked;
    core.micChanged(); // first stop listening, then save
    await core.save();
  };
}

// ---------- Spotify ----------
export function renderMusicStatus() {
  const m = core.music();
  const on = !!core.settings().spotifyRefresh;
  const text = !on ? 'Not connected.'
    : m.np ? `${m.np.isPlaying ? 'Playing' : 'Paused'}: ${m.np.title}, ${m.np.artist}${m.error ? '. ' + m.error : ''}`
    : m.error || 'Connected. Nothing is playing right now.';
  if ($('musicNow').textContent !== text) $('musicNow').textContent = text;
  $('musicSetup').textContent = on ? 'Spotify settings' : 'Connect Spotify';
  $('spotifyDisconnect').hidden = !on;
  renderSetup();
}

function wireSpotify() {
  // Signing in happens on the web page itself; the installed version gets a code from there.
  const here = !core.inApp || onWeb;
  $('redirectUri').textContent = here ? REDIRECT : WEB_APP;
  $('webApp').textContent = WEB_APP;
  copyButton($('redirectCopy'), () => $('redirectUri').textContent!);
  copyButton($('webAppCopy'), () => WEB_APP);
  copyButton($('handoffCopy'), () => $<HTMLTextAreaElement>('handoffCode').value);
  $('stepId').hidden = $('spotifyForm').hidden = !here;
  $('stepBrowser').hidden = here;
  $('codeForm').hidden = !core.inApp;
  $('codeHint').textContent = here
    ? `Only if Spotify does not bring you back to this screen: open ${WEB_APP} in Safari or Chrome, connect there, and paste the code it shows. A code works only once.`
    : 'It starts with NOVA1. A code works only once.';
  $<HTMLFormElement>('spotifyForm').onsubmit = async ev => {
    ev.preventDefault();
    const id = input('spotifyClientId').value.trim();
    if (!/^[0-9a-f]{32}$/i.test(id)) { say('musicStatus', 'That is not a Client ID. It has 32 letters and numbers. Copy it from your app at developer.spotify.com.', 'warn'); return; }
    // The sign-in that is there now belongs to the old ID, so keep that until the new sign-in is back.
    if (!core.settings().spotifyRefresh) { core.settings().spotifyClientId = id; await core.save(); }
    say('musicStatus', 'Opening Spotify…');
    startLogin(id).catch(err => { say('musicStatus', 'Spotify did not open. Try again.', 'warn'); debug('spotify: ' + String(err)); });
  };
  $('spotifyDisconnect').onclick = async () => { await core.setSpotify(core.settings().spotifyClientId, ''); say('musicStatus', 'Disconnected.'); };
  $<HTMLFormElement>('codeForm').onsubmit = async ev => {
    ev.preventDefault();
    const m = input('connectCode').value.replace(/\s+/g, '').match(/^NOVA1\.([0-9a-f]{32})\.(.{20,})$/i);
    if (!m) { say('musicStatus', 'That is not a complete connect code. It starts with NOVA1. Tap Copy code on the web page again, then paste it here.', 'warn'); return; }
    input('connectCode').value = '';
    say('musicStatus', 'Connecting…');
    await core.setSpotify(m[1], m[2]);
    signedIn();
  };
}
function signedIn() {
  input('spotifyClientId').value = core.settings().spotifyClientId;
  const [is, text] = status('spotify');
  say('musicStatus', is === 'ok' ? 'Connected. Open Music on your glasses.' : text, is);
}
// Coming back from the Spotify page. In a browser the sign-in is handed over as a code.
export async function spotifyReturned(login: { clientId: string; refreshToken: string } | { error: string }) {
  openSetup('spotify');
  if ('error' in login) { say('musicStatus', login.error, 'warn'); return; }
  if (core.inApp) { await core.setSpotify(login.clientId, login.refreshToken); signedIn(); return; }
  $('handoff').hidden = false;
  $('spotifySteps').hidden = $('spotifyForm').hidden = true;
  $<HTMLTextAreaElement>('handoffCode').value = `NOVA1.${login.clientId}.${login.refreshToken}`;
  document.querySelector('#s-spotify .state')!.textContent = 'Signed in. Copy your code.';
  $('handoff').scrollIntoView({ block: 'center' });
}

// ---------- backup ----------
function wireBackup() {
  $('backupCopy').onclick = async () => {
    const move = !$('moveSpotifyRow').hidden && input('moveSpotify').checked;
    const text = encodeBackup(core.settings(), move);
    const box = $<HTMLTextAreaElement>('backupText');
    const ok = await copy(text);
    box.hidden = ok;
    box.value = ok ? '' : text;
    // Spotify changes its renewal key at every use: two copies with the same one would sign each other out.
    if (move) { await core.setSpotify(core.settings().spotifyClientId, ''); input('moveSpotify').checked = false; }
    say('backupSay', (ok ? 'Copied. Open the other NOVA, go to Setup and paste it there. Afterwards, copy something else so your passwords do not stay in the clipboard.'
      : 'Your phone did not allow copying. Press and hold the text below, choose Select all, then Copy.') + (move ? ' This copy is now signed out of Spotify.' : ''), ok ? 'ok' : 'warn');
  };

  // The copied settings hold passwords. Pasted anywhere else (a note, Ask, a password box) they would be shown or sent.
  document.addEventListener('paste', e => {
    const text = e.clipboardData?.getData('text') ?? '';
    if (!/NOVA-SETTINGS-\d/.test(text) || document.body.dataset.in === 'browser' || (e.target as HTMLElement).id === 'restoreText') return;
    e.preventDefault();
    openTab('setup');
    done();
    input('restoreText').value = text;
    say('restoreSay', 'That was a copy of your NOVA settings, so it was put here. Tap Check what I pasted.');
    input('restoreText').focus();
  });

  let found: Partial<Settings> | null = null;
  const done = () => { found = null; $('restoreAsk').hidden = true; $('restoreForm').hidden = false; input('restoreText').value = ''; };
  $<HTMLFormElement>('restoreForm').onsubmit = ev => {
    ev.preventDefault();
    const r = decodeBackup(input('restoreText').value);
    if (typeof r === 'string') { say('restoreSay', r + ' Nothing was changed.', 'warn'); return; }
    found = r;
    say('restoreSay', '');
    const now = core.settings();
    const has = [r.serverUrl && 'NOVA server', r.calendarUrl && 'calendar', r.spotifyRefresh && 'Spotify sign-in',
      r.places?.length && plural(r.places.length, 'place'), r.todos?.length && plural(r.todos.length, 'to-do'),
      r.reminders?.length && plural(r.reminders.length, 'reminder'), r.notes?.length && plural(r.notes.length, 'note')].filter(Boolean);
    $('restoreFound').textContent = `Found: ${has.join(', ') || 'only empty settings'}. This replaces what is in this copy of NOVA now` +
      ` (${plural(now.todos.length, 'to-do')}, ${plural(now.reminders.filter(x => !x.done).length, 'reminder')}, ${plural(now.notes.length, 'note')}, ${plural(now.places.length, 'place')}) and cannot be undone.` +
      (r.spotifyRefresh ? '' : now.spotifyRefresh ? ' Your Spotify sign-in here stays.' : ' Spotify is not included: connect it here afterwards.');
    $('restoreAsk').hidden = false;
    $('restoreForm').hidden = true;
    $('restoreYes').focus();
  };
  $('restoreNo').onclick = () => { done(); say('restoreSay', 'Cancelled. Nothing was changed.'); };
  $('restoreYes').onclick = async () => {
    if (!found) return;
    const spotify = found.spotifyRefresh;
    Object.assign(core.settings(), merge(core.settings(), found)); // same object: the apps hold on to it
    done();
    $('undo').hidden = true; // it belonged to the old lists
    const ok = await core.save();
    core.micChanged();
    if (spotify) await core.setSpotify(core.settings().spotifyClientId, spotify);
    renderAll();
    core.mountApps();
    say('restoreSay', ok ? 'Done. Your settings are here now.' : NOT_SAVED, ok ? 'ok' : 'warn');
    core.changed('todo', 'reminders', 'alerts', 'notes', 'maps');
    calendarBusy = true;
    renderSetup();
    testServer();
    core.refresh();
  };
}

// ---------- start ----------
function renderAll() {
  editNote('');
  fillForms();
  renderTodos();
  renderReminders();
  renderNotes();
  renderPlaces();
  renderMusicStatus();
}
export function startPhone(c: Core) {
  core = c;
  const s = core.settings();
  document.body.dataset.in = core.inApp ? 'app' : 'browser';
  if (!core.inApp) setLink('browser');
  $('build').textContent = `NOVA build ${__BUILD__}`;
  $('lookAround').onclick = () => { document.body.dataset.in = 'look'; openTab('today'); testServer(); core.refresh(); };
  copyButton($('debugCopy'), report);
  wireTabs();
  wireToday();
  wirePlaces();
  wireSetup();
  wireSpotify();
  wireBackup();
  renderAll();
  // Setup comes first until the server and the calendar are in. The other three are optional or automatic.
  if (!core.inApp) { openTab('setup'); $<HTMLDetailsElement>('s-spotify').open = true; }
  else if (serverReady(s) && s.calendarUrl) openTab('today');
  else { openTab('setup'); $<HTMLDetailsElement>(serverReady(s) ? 's-calendar' : 's-server').open = true; }
  if (core.inApp) testServer();
}
