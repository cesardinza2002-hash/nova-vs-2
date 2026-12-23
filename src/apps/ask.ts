// Ask Claude by voice: tap, talk, read the answer. Follow-up questions remember the chat.
import { getTextWidth, measureTextWrap, pxTruncate } from '@evenrealities/pretext';
import { listPage } from '../app';
import type { Ctx, MakeApp, Page } from '../app';
import { DEFAULT_SETTINGS, newId } from '../data';
import { whenText } from '../glasses';
import { ask, localNow, serverReady, transcribe } from '../server';
import type { Action } from '../server';
import { listen, stopMic } from '../voice';
import type { Listening } from '../voice';

type Turn = { q: string; a: string; done: string[] }; // done: what NOVA did, like "To-do added: milk"
type View =
  | { k: 'menu' }                                     // with a chat saved: talk, read it, or start again
  | { k: 'start'; note: string }                      // no chat yet
  | { k: 'opening' } | { k: 'listening' }
  | { k: 'busy'; text: string; heard: string }
  | { k: 'chat'; top: number }                        // first line on screen
  | { k: 'problem'; text: string; heard: string; action: string; again: () => void };

const KEEP = 20;           // turns saved
const SEND = 6;            // turns sent along with a question. The server takes 20 messages, 4,000 characters each, 24,000 in all
const LINES = 9;           // lines that fit in the text box
const WIDTH = 556;
const QUIET_MS = 10_000;   // nobody talks: stop listening
const DEAD_MS = 7_000;     // no sound data at all (voice.ts gives up after 6 s)
const LONGEST_MS = 60_000;
const HEAD = { id: 64, name: 'ask-head' };
const BODY = { id: 65, name: 'ask-body' };
const NOTHING = 'I didn\'t hear anything.';

// ---------- text for the glasses ----------
// Claude is asked for plain text; this removes what the glasses would show as gaps or stray marks.
const plain = (s: string) => s.replace(/\*\*|__|`+|^#+ +/gm, '').replace(/\p{Extended_Pictographic}|[\u200d\ufe0f✓✔☐☑]/gu, '').replace(/\t/g, ' ').replace(/ {2,}/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
const fits = (s: string) => measureTextWrap(s, WIDTH).lineCount <= 1;

// Cut into screen lines here, so every swipe can turn a full page.
function wrap(text: string): string[] {
  const out: string[] = [];
  for (const paragraph of text.split('\n')) {
    let line = '';
    for (let word of paragraph.split(' ')) {
      if (fits(line ? `${line} ${word}` : word)) { line = line ? `${line} ${word}` : word; continue; }
      if (line) out.push(line);
      while (!fits(word)) { // one very long word, like a link
        let n = word.length - 1;
        while (n > 1 && !fits(word.slice(0, n))) n--;
        out.push(word.slice(0, n));
        word = word.slice(n);
      }
      line = word;
    }
    out.push(line);
  }
  return out;
}

const asked = (q: string, lines: number) => {
  const all = wrap(`› ${plain(q)}`);
  return all.length > lines ? [...all.slice(0, lines - 1), pxTruncate(`${all[lines - 1]} ${all[lines]}`, WIDTH - 20)] : all;
};
const turnLines = (t: Turn) => [...asked(t.q, 2), '', ...(t.a ? wrap(plain(t.a)) : []), ...t.done.flatMap(d => wrap(`● ${plain(d)}`))];
// Newest first: the answer you are waiting for is always at the top.
const chatLines = (turns: Turn[]) => [...turns].reverse().slice(0, SEND).flatMap((t, i) => i ? ['─'.repeat(8), ...turnLines(t)] : turnLines(t));

const make: MakeApp = ctx => {
  let turns: Turn[] = [];
  let view: View = { k: 'start', note: '' };
  let drawn: 'list' | 'text' = 'text';   // the kind of page on the glasses now
  let run = 0;                           // goes up when a question starts, is cancelled or left: late answers see it changed
  let mic: Listening | null = null;
  let watch: ReturnType<typeof setInterval> | undefined;
  let level = 0;
  let since = 0;                         // when listening started
  let sentAt = 0;                        // last meter update
  let phoneBusy = false;
  let renderPhone = () => { /* until the phone screen exists */ };

  // ---------- history ----------
  let loading: Promise<void> | null = null;
  const loadTurns = () => loading ??= ctx.load<Turn[]>('turns', []).then(saved => {
    if (Array.isArray(saved)) turns = [...saved.filter(t => t && typeof t.q === 'string' && typeof t.a === 'string').map(t => ({ q: t.q, a: t.a, done: Array.isArray(t.done) ? t.done.map(String) : [] })), ...turns].slice(-KEEP);
    turnsChanged();
  });
  const saveTurns = () => ctx.store('turns', turns).catch(() => ctx.debug('could not save the chat'));
  // The chat was changed from the phone or loaded: refresh what is showing, but never interrupt a question.
  function turnsChanged() {
    renderPhone();
    if (view.k === 'menu' || view.k === 'start') set(resting());
    else if (view.k === 'chat') set(turns.length ? { k: 'chat', top: 0 } : resting());
  }
  const resting = (): View => turns.length ? { k: 'menu' } : { k: 'start', note: '' };

  // ---------- glasses ----------
  function set(v: View) {
    view = v;
    if (v.k === 'menu' || drawn === 'list') { ctx.redraw(); return; }
    ctx.setText(HEAD.id, HEAD.name, head());
    ctx.setText(BODY.id, BODY.name, body());
  }

  function headParts(): [string, string] {
    switch (view.k) {
      case 'listening': return ['● LISTENING', 'Tap: done   Double-tap: cancel'];
      case 'opening': case 'busy': return ['ASK', 'Double-tap: cancel'];
      case 'problem': return ['ASK', `Tap: ${view.action}   Double-tap: ${turns.length ? 'back' : 'Home'}`];
      case 'chat': {
        const more = Math.max(0, chatLines(turns).length - LINES);
        const at = (lines: number) => Math.ceil(lines / (LINES - 1)) + 1;
        return [more ? `ASK  ${at(view.top)}/${at(more)} ${view.top < more ? '↓' : '↑'}` : 'ASK', 'Tap: ask more   Double-tap: back'];
      }
      default: return ['ASK', 'Tap: talk   Double-tap: Home'];
    }
  }
  function head(): string {
    const [left, right] = headParts();
    return left + ' '.repeat(Math.max(2, Math.floor((560 - getTextWidth(left) - getTextWidth(right)) / getTextWidth(' ')))) + right;
  }

  function body(): string {
    switch (view.k) {
      case 'opening': return '\nTurning on the microphone…';
      case 'listening': return `\nGo ahead, I'm listening.\n\n${'■'.repeat(Math.round(level * 20)) || '□'}\n\nI stop by myself when you pause.`;
      case 'busy': return view.heard ? [...asked(view.heard, 7), '', view.text].join('\n') : `\n${view.text}`;
      case 'problem': return [...(view.heard ? asked(view.heard, 3) : []), '', ...wrap(view.text)].join('\n');
      case 'chat': return chatLines(turns).slice(view.top, view.top + LINES).join('\n');
      default: return `${view.k === 'start' && view.note || 'Ask Claude anything.'}\n\nEnglish or Spanish. For example:\n› What do I have today?\n› Recuérdame estudiar a las 6.\n› Take me home.`;
    }
  }

  function page(): Page {
    if (view.k === 'menu') {
      drawn = 'list';
      return listPage(['● Ask a question', '□ Read the last answer', '○ Start a new chat'], ['ASK CLAUDE', '', 'Tap: choose', 'Double-tap:', 'Home']);
    }
    drawn = 'text';
    return {
      containerTotalNum: 2,
      textObject: [
        { containerID: HEAD.id, containerName: HEAD.name, xPosition: 0, yPosition: 0, width: 576, height: 31, paddingLength: 2, content: head(), textColor: 2, isEventCapture: 0 },
        { containerID: BODY.id, containerName: BODY.name, xPosition: 0, yPosition: 31, width: 576, height: 257, borderWidth: 1, borderColor: 2, borderRadius: 6, paddingLength: 6, content: body(), isEventCapture: 1 },
      ],
    };
  }

  // ---------- a question, step by step ----------
  function micOff() {
    clearInterval(watch);
    const m = mic;
    mic = null;
    // Still opening: don't wait for the first sound to turn it off.
    (m ? m.stop() : view.k === 'opening' ? stopMic() : Promise.resolve()).catch(() => ctx.debug('microphone did not stop cleanly'));
  }
  function problem(e: unknown, action: string, again: () => void, heard = '') {
    let text = e instanceof Error && e.message ? e.message : typeof e === 'string' ? e : 'Something went wrong. Please try again.';
    if (/reach the NOVA server/i.test(text)) text = navigator.onLine === false ? 'No internet on your phone right now.' : 'Could not reach the NOVA server. Check the internet on your phone.';
    set({ k: 'problem', text, heard, action, again });
  }

  async function talk() {
    if (!serverReady(ctx.settings)) { problem('Set up the NOVA server on your phone first.', 'try again', talk); return; }
    const id = ++run;
    let got = false;
    let voiceAt = 0; // last time there was a voice
    let soundAt = 0; // last time there was any sound data
    level = 0;
    set({ k: 'opening' });
    try {
      const l = await listen({
        pauseMs: 1200, maxMs: 50_000, // the server takes 60 s
        onLevel(n) {
          soundAt = Date.now();
          if (n > 0.3) voiceAt = soundAt;
          level = Math.max(n, level * 0.6);
          if (id !== run || view.k !== 'listening' || soundAt - sentAt < 500) return;
          sentAt = soundAt;
          ctx.setText(BODY.id, BODY.name, body());
        },
        onPhrase(p) {
          if (id !== run || got) return;
          got = true;
          micOff();
          understand(id, p.pcm);
        },
      });
      if (id !== run || got) { l.stop().catch(() => { /* already off */ }); return; }
      mic = l;
    } catch (e) {
      if (id === run) problem(e, 'try again', talk);
      return;
    }
    since = voiceAt = soundAt = Date.now();
    set({ k: 'listening' });
    clearInterval(watch);
    watch = setInterval(() => {
      const now = Date.now();
      if (ctx.settings.micOff) { micOff(); problem('The microphone is switched off on your phone.', 'try again', talk); }
      else if (now - soundAt > DEAD_MS) { micOff(); if (!got) problem('The microphone stopped sending sound.', 'try again', talk); }
      else if (now - voiceAt > QUIET_MS || now - since > LONGEST_MS) finishTalking();
    }, 1000);
  }

  function finishTalking() {
    micOff(); // hands over what was said, if anything, before returning
    if (view.k === 'listening') problem(NOTHING, 'try again', talk);
  }

  async function understand(id: number, pcm: Uint8Array) {
    set({ k: 'busy', text: 'One moment…', heard: '' });
    try {
      const text = (await transcribe(ctx.settings, pcm))?.text?.trim();
      if (id !== run) return;
      if (text) think(id, text);
      else problem(NOTHING, 'try again', talk);
    } catch (e) { if (id === run) problem(e, 'send it again', () => understand(++run, pcm)); }
  }

  async function think(id: number, q: string) {
    set({ k: 'busy', text: 'Thinking…', heard: q });
    try {
      const place = await answer(q, () => id === run);
      if (id !== run) return;
      if (place) {
        set({ k: 'busy', text: `Opening Maps: ${place}…`, heard: q });
        const why = await openMaps(place, () => id === run);
        if (id !== run) return; // Maps opened, which closed this app
        if (why) noteOnLast(why);
      }
      set({ k: 'chat', top: 0 });
    } catch (e) { if (id === run) problem(e, 'send it again', () => think(++run, q), q); }
  }

  // Asks the server, does what it says, and adds it to the chat. Returns a place to navigate to, or ''.
  // Used by the glasses and the phone.
  async function answer(q: string, wanted: () => boolean): Promise<string> {
    const past = turns.slice(-SEND).flatMap(t => [
      { role: 'user' as const, content: t.q.slice(0, 2000) },
      { role: 'assistant' as const, content: (t.a || t.done.join('\n')).slice(0, 1200) || 'OK' },
    ]);
    const r = await ask(ctx.settings, [...past, { role: 'user', content: q.slice(0, 3900) }], context(ctx));
    if (!wanted()) return '';
    const { done, place } = perform(ctx, Array.isArray(r?.actions) ? r.actions : []);
    const a = typeof r?.answer === 'string' ? r.answer.trim() : '';
    if (!a && !done.length && !place) throw new Error('No answer came back. Please try again.');
    turns = [...turns, { q, a: a || (place ? `Maps: ${place}` : ''), done }].slice(-KEEP);
    if (done.length) {
      try { await ctx.save(); } catch { noteOnLast('This could not be saved on your phone.'); }
      ctx.phoneChanged();
    }
    saveTurns();
    renderPhone();
    return place;
  }
  const openMaps = (place: string, wanted?: () => boolean) => ctx.navigateTo(place, wanted).catch(() => 'Maps could not start.');
  function noteOnLast(text: string) {
    const last = turns[turns.length - 1];
    if (last) turns = [...turns.slice(0, -1), { ...last, done: [...last.done, text] }];
    saveTurns();
    renderPhone();
  }

  function clearChat() {
    turns = [];
    saveTurns();
    renderPhone();
  }

  // ---------- phone ----------
  function mountPhone(el: HTMLElement) {
    const add = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, to: HTMLElement = el) => {
      const x = document.createElement(tag);
      Object.assign(x, props as object);
      to.append(x);
      return x;
    };
    el.replaceChildren();
    el.setAttribute('aria-labelledby', 'ask-h');
    add('h2', { id: 'ask-h', textContent: 'Ask Claude' });
    add('p', { className: 'muted', textContent: 'Type here, or open Ask on your glasses and talk. It is the same chat.' });
    const list = add('ul');
    const form = add('form');
    add('label', { className: 'sr', htmlFor: 'askInput', textContent: 'Your question' }, form);
    const input = add('input', { id: 'askInput', placeholder: 'Ask anything', autocomplete: 'off', maxLength: 2000 }, form);
    const send = add('button', { type: 'submit', textContent: 'Ask' }, form);
    const status = add('p', { className: 'muted' });
    status.setAttribute('role', 'status');
    status.style.marginTop = '8px';
    const clear = add('button', { type: 'button', textContent: 'Clear chat' });
    clear.style.cssText = 'margin-top:8px;background:transparent;color:#9fe8bd;border:1px solid #2f5a43';

    renderPhone = () => {
      list.replaceChildren();
      for (const t of turns.slice(-4)) {
        const box = add('div', {}, add('li', {}, list));
        box.style.cssText = 'min-width:0;overflow-wrap:anywhere';
        add('div', { className: 'muted', textContent: t.q }, box);
        for (const text of [t.a, ...t.done.map(d => `● ${d}`)]) if (text) add('div', { textContent: text }, box).style.whiteSpace = 'pre-wrap';
      }
      clear.hidden = !turns.length;
      send.disabled = clear.disabled = phoneBusy;
    };
    clear.onclick = () => { clearChat(); status.textContent = 'Chat cleared.'; turnsChanged(); };
    form.onsubmit = async ev => {
      ev.preventDefault();
      const q = input.value.trim();
      if (!q || phoneBusy) return;
      if (!serverReady(ctx.settings)) { status.textContent = 'Set up the NOVA server first.'; return; }
      phoneBusy = true;
      status.textContent = 'Thinking…';
      renderPhone();
      try {
        await loadTurns();
        const place = await answer(q, () => true);
        input.value = '';
        status.textContent = '';
        turnsChanged();
        if (place) {
          status.textContent = `Opening Maps on your glasses: ${place}…`;
          status.textContent = await openMaps(place) || `Maps is open on your glasses: ${place}.`;
        }
      } catch (e) {
        status.textContent = e instanceof Error && !/reach the NOVA server/i.test(e.message) ? e.message : 'Could not reach the NOVA server. Check your internet.';
      }
      phoneBusy = false;
      renderPhone();
    };
    renderPhone();
    loadTurns();
  }

  return {
    page,
    mountPhone,
    open() {
      view = resting();
      loadTurns();
    },
    close() {
      run++;
      micOff();
      view = resting();
    },
    tap(index) {
      switch (view.k) {
        case 'menu':
          if (index === 1) set({ k: 'chat', top: 0 });
          else if (index === 2) { clearChat(); set({ k: 'start', note: 'New chat. Ask me anything.' }); }
          else talk();
          return;
        case 'listening': if (Date.now() - since > 700) finishTalking(); return; // ignore an impatient second tap
        case 'opening': case 'busy': return;
        case 'problem': view.again(); return;
        default: talk();
      }
    },
    swipe(dir) {
      if (view.k !== 'chat') return;
      const last = Math.max(0, chatLines(turns).length - LINES);
      // One line stays on screen, so you do not lose your place.
      const top = Math.min(last, Math.max(0, view.top + dir * (LINES - 1)));
      if (top !== view.top) set({ k: 'chat', top });
    },
    back() {
      switch (view.k) {
        case 'menu': case 'start': return false;
        case 'opening': case 'listening': case 'busy':
          run++; // first, so what the microphone hands over is ignored
          micOff();
          set(turns.length ? { k: 'menu' } : { k: 'start', note: 'Cancelled.' });
          return true;
        default:
          if (!turns.length) return false;
          set({ k: 'menu' });
          return true;
      }
    },
  };
};

// What Claude may need to know about today. The server refuses more than 8,000 characters.
function context(ctx: Ctx): string {
  const { agenda, weather } = ctx.data();
  const { todos, reminders } = ctx.settings;
  const day = (name: string, d?: { hi: number; lo: number; label: string; rain: number }) => d ? `${name}: high ${d.hi}°F, low ${d.lo}°F, ${d.label}, rain chance ${d.rain}%` : '';
  const list = (title: string, items: string[]) => `${title}: ${items.length ? '\n' + items.slice(0, 25).map(i => `- ${i.slice(0, 90)}`).join('\n') : 'none'}`;
  return [
    weather ? [`Weather now: ${weather.tempF}°F, ${weather.label}`, day('Weather today', weather.today), day('Weather tomorrow', weather.tomorrow)].filter(Boolean).join('\n') : 'Weather: not available',
    agenda.connected ? list('Calendar, today', agenda.today.map(e => `${e.time} ${e.title}`.trim())) : 'Calendar: not connected',
    agenda.connected && agenda.tomorrow ? `Calendar, tomorrow: ${agenda.tomorrow.slice(0, 300)}` : '',
    list('Open to-dos', todos.filter(t => t !== DEFAULT_SETTINGS.todos[0])),
    list('Reminders', reminders.filter(r => !r.done).map(r => `${r.at ? r.at.replace('T', ' ') : 'no time'}: ${r.text}`)),
  ].filter(Boolean).join('\n').slice(0, 7900);
}

// Does what the answer asked for. Nothing from the server is trusted to have the right shape.
function perform(ctx: Ctx, actions: Action[]): { done: string[]; place: string } {
  const done: string[] = [];
  let place = '';
  const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
  for (const a of actions.slice(0, 5)) {
    if (!a) continue;
    if (a.type === 'todo') {
      const text = str(a.text, 200);
      if (!text) continue;
      ctx.settings.todos.push(text);
      done.push(`To-do added: ${text}`);
    } else if (a.type === 'reminder') {
      const text = str(a.text, 200);
      if (!text) continue;
      const at = localTime(str(a.at, 40));
      ctx.settings.reminders.push({ id: newId(), text, at, done: false, shown: false });
      done.push(`Reminder ${at ? whenText(at) : 'with no time'}: ${text}`);
    } else if (a.type === 'note') {
      const title = str(a.title, 120);
      const body = str(a.body, 4000);
      if (!title && !body) continue;
      ctx.settings.notes.push({ id: newId(), title, body, created: Date.now() });
      done.push(`Note saved: ${title || body.split('\n')[0].slice(0, 60)}`);
    } else if (a.type === 'navigate') place ||= str(a.place, 200);
  }
  return { done, place };
}

// '2026-12-24T18:00' as is; with seconds or a time zone, changed to this phone's time; anything else: no time.
function localTime(at: string): string {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(at) || isNaN(+new Date(at))) return '';
  return at.length === 16 ? at : localNow(new Date(at));
}

export default make;
