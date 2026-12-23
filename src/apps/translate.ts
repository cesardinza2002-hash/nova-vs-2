// Translate: live captions, translated as people speak. Nothing is saved: words live only in
// memory while the app is open.
import { swipeCatcher } from '../app';
import type { MakeApp } from '../app';
import { ServerError, serverReady, transcribe } from '../server';
import { listen, stopMic } from '../voice';
import type { Listening, Phrase } from '../voice';
import { pxTruncate } from '@evenrealities/pretext';
import { EXTRA, clean, firstLines, langName, lastLines, modeName, toMode, wrap } from './translate-text';
import type { Mode } from './translate-text';

type Prefs = { mode: Mode; extra: string }; // extra: one more language to swipe to, or ''
type Caption = { text: string; original: string }; // original is '' when nothing was translated
type Job = { pcm: Uint8Array | null; state: 'waiting' | 'running' | 'done'; since: number; caption?: Caption };

const AT_ONCE = 3;           // phrases being worked on together; they are still shown in order
const MAX_WAITING = 3;       // more than this waiting: we are behind, skip the oldest
const SLOW_MS = 10_000;      // a phrase this slow no longer holds up newer ones
const TEXT_GAP_MS = 600;     // Bluetooth: at most about two text changes a second
const PART_MS = 4000;        // very long captions are shown in parts, each this long
const LINE_W = 556;

const text = (containerID: number, containerName: string, y: number, height: number, more: Record<string, unknown> = {}) =>
  ({ containerID, containerName, xPosition: 0, yPosition: y, width: 576, height, paddingLength: 0, isEventCapture: 0, ...more });

const make: MakeApp = ctx => {
  let prefs: Prefs = { mode: 'both', extra: '' };
  let loaded: Promise<void> | null = null;
  let showPrefs = () => { /* phone screen not there */ };

  let visit = 0;             // goes up when the app opens or closes: late answers from before are ignored
  let isOpen = false;
  let want = false;          // the user wants the microphone on
  let mic: { l: Listening; visit: number } | null = null;
  let switching = false;
  let starting = false;      // waiting for the first sound
  let cancelled = false;     // ...and no longer wanted
  let level = 0;
  let soundAt = 0;           // last time any sound data came
  let jobs: Job[] = [];
  let running = 0;
  let captions: Caption[] = []; // newest last
  let part = 0;              // which part of a very long caption is showing
  let partAt = 0;
  let fails = 0;
  let problem = '';          // why it stopped
  let notice = '';           // short message at the bottom
  let noticeUntil = 0;

  const modes = () => ['en', 'es', 'both', ...(prefs.extra ? [prefs.extra] : [])];
  const loadPrefs = () => (loaded ??= ctx.load<Partial<Prefs>>('prefs', {}).then(p => {
    prefs = { ...prefs, ...p };
    if (!EXTRA.some(([c]) => c === prefs.extra)) prefs.extra = '';
    if (!modes().includes(prefs.mode)) prefs.mode = 'both';
  }));
  function setPrefs(p: Partial<Prefs>) {
    prefs = { ...prefs, ...p };
    if (!modes().includes(prefs.mode)) prefs.mode = 'both';
    ctx.store('prefs', prefs).catch(() => ctx.debug('could not save the choice'));
    showPrefs();
    update();
  }

  // ---------- microphone ----------
  // One place turns it on and off, one step at a time, until it matches what the user wants.
  async function syncMic() {
    if (switching) return;
    switching = true;
    while (true) {
      if (mic && (!want || mic.visit !== visit)) {
        const { l } = mic;
        mic = null;
        await l.stop().catch(() => ctx.debug('microphone did not stop cleanly'));
      } else if (!mic && want) {
        const v = visit;
        starting = true;
        cancelled = false;
        try {
          mic = { visit: v, l: await listen({
            onPhrase: p => { if (v === visit) add(p); },
            onEnd: why => { if (v === visit && want) stopWith(why); }, // switched off or lost
            onLevel: n => { level = n; soundAt = Date.now(); update(); },
            pauseMs: 700, maxMs: 10_000, faint: true, lostS: 120, // a conversation has quiet stretches
          }) };
          soundAt = Date.now();
        }
        catch (e) { if (!cancelled) stopWith(message(e)); }
        starting = false;
      } else break;
    }
    switching = false;
    level = 0;
    update();
  }
  function micOff() {
    want = false;
    if (starting) { cancelled = true; stopMic().catch(() => ctx.debug('microphone did not stop cleanly')); } // don't wait for the first sound
    syncMic();
  }
  function stopWith(why: string) {
    problem = why;
    micOff();
    update();
  }
  function say(msg: string) { notice = msg; noticeUntil = Date.now() + 8000; }
  function message(e: unknown): string {
    const m = e instanceof Error && e.message ? e.message : 'Something went wrong. Try again.';
    return /could not reach the nova server/i.test(m) && navigator.onLine === false ? 'No internet connection.' : m;
  }

  // ---------- phrases ----------
  function add(p: Phrase) {
    jobs.push({ pcm: p.pcm, state: 'waiting', since: Date.now() });
    const waiting = jobs.filter(j => j.state === 'waiting');
    if (waiting.length > MAX_WAITING) skip(waiting[0]);
    work();
  }
  function skip(j: Job) {
    jobs = jobs.filter(x => x !== j);
    say('Falling behind: skipped to the newest.');
  }
  function work() {
    for (const j of jobs) if (running < AT_ONCE && j.state === 'waiting') run(j, visit);
    update();
  }
  async function run(j: Job, v: number) {
    j.state = 'running';
    j.since = Date.now();
    running++;
    try {
      const heard = await transcribe(ctx.settings, j.pcm!);
      j.pcm = null;
      const said = heard.text.trim().slice(0, 2000); // the server's limit
      // Skipped or closed meanwhile: don't pay for a translation nobody sees.
      if (said && v === visit && jobs.includes(j)) {
        const r = await toMode(ctx.settings, said, prefs.mode, heard.language);
        const shown = clean(r.text);
        if (shown) j.caption = { text: shown, original: r.translated ? clean(said) : '' };
      }
      if (v === visit) fails = 0;
    } catch (e) {
      if (v === visit) {
        say(message(e));
        // Trouble that doesn't go away: stop listening instead of losing every phrase.
        // A used-up daily limit or a wrong password won't clear by itself, so those stop at once.
        const lasting = e instanceof ServerError && (e.status === 401 || ['daily_limit', 'speech_free_limit'].includes(e.code));
        if (++fails >= 3 || lasting) {
          jobs = jobs.filter(x => x.state !== 'waiting');
          stopWith(notice);
        }
      }
    }
    j.pcm = null;
    j.state = 'done';
    if (v !== visit) return; // the counters belong to a newer visit
    running--;
    deliver();
    work();
  }
  // Shows finished phrases in the order they were spoken.
  function deliver() {
    while (jobs.length) {
      const j = jobs[0];
      if (j.state !== 'done') {
        if (j.state !== 'running' || Date.now() - j.since < SLOW_MS || !jobs.some(x => x.state === 'done')) return;
        skip(j);
        continue;
      }
      jobs.shift();
      if (!j.caption) continue;
      captions = [...captions.slice(-3), j.caption];
      part = 0;
      partAt = Date.now();
    }
  }

  // ---------- screen ----------
  const newest = (): Caption | undefined => captions[captions.length - 1];
  const newestLines = () => { const c = newest(); return c ? wrap(c.text, LINE_W) : []; };
  const isLong = (lines = newestLines()) => lines.length > 4;
  // Long captions take the room of the earlier ones; beyond 6 lines they are shown in parts.
  const parts = (lines: string[]) => Math.max(1, Math.ceil(lines.length / 6));

  function contents(): Record<string, string> {
    const c = newest();
    const lines = newestLines();
    const target = prefs.mode === 'both' ? 'English and Spanish' : langName(prefs.mode);
    const busy = jobs.length > 0;
    const bars = Math.min(4, Math.ceil(level * 4));
    const state = switching && want ? 'Starting…'
      : mic && want ? (busy ? '● Translating…' : Date.now() - soundAt > 15_000 ? '● No sound…' : `● Listening ${'■'.repeat(bars)}${'□'.repeat(4 - bars)}`)
      : busy ? 'Finishing…' : '││ Paused';
    const hint = `Tap: ${want ? 'pause' : 'start'}   Swipe: languages   Double-tap: Home`;
    const foot = Date.now() < noticeUntil ? notice : problem && c ? problem : hint;
    const n = parts(lines);
    return {
      mode: modeName(prefs.mode),
      state: n > 1 ? `${part + 1}/${n}  ${mic && want ? '●' : '││'}` : state,
      earlier: lastLines(captions.slice(0, -1).flatMap(x => wrap(x.text, LINE_W)), 2, LINE_W).join('\n') || ' ',
      newest: c ? lines.slice(part * 6, part * 6 + 6).join('\n')
        : problem ? wrap(problem, LINE_W).join('\n') + (/tap to|try again/i.test(problem) ? '' : '\n\nTap to try again.')
        : want ? `Listening. Speech will appear here\nin ${target}.` : `Tap to start.\nSpeech will appear here in ${target}.`,
      original: c ? firstLines(wrap(c.original, LINE_W), 2, LINE_W).join('\n') || ' '
        : 'Nothing is saved. The words disappear when you close this.',
      foot: pxTruncate(foot, 566),
    };
  }

  const IDS: Record<string, number> = { mode: 60, state: 61, earlier: 64, newest: 65, original: 66, foot: 67 };
  let sent: Record<string, string> = {};
  let sentLong = false;
  let sentAt = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  // Sends only what changed, a short moment later, so quick changes travel together.
  function update() {
    if (!isOpen || timer) return;
    timer = setTimeout(flush, Math.max(50, sentAt + TEXT_GAP_MS - Date.now()));
  }
  function flush() {
    timer = null;
    if (!isOpen) return;
    sentAt = Date.now();
    if (isLong() !== sentLong) { ctx.redraw(); return; }
    const now = contents();
    for (const k in now) if (now[k] !== sent[k]) ctx.setText(IDS[k], k, now[k]);
    sent = now;
  }

  function page() {
    const t = sent = contents();
    const long = sentLong = isLong();
    const dim = { textColor: 2 };
    const boxes = [
      text(IDS.mode, 'mode', 0, 27, { width: 330, xPosition: 4, content: t.mode, ...dim }),
      text(IDS.state, 'state', 0, 27, { width: 226, xPosition: 346, content: t.state }),
      ...(long ? [] : [text(IDS.earlier, 'earlier', 30, 54, { xPosition: 10, width: 562, content: t.earlier, ...dim })]),
      text(IDS.newest, 'newest', long ? 28 : 86, long ? 174 : 118, { borderWidth: 1, borderColor: 3, borderRadius: 6, paddingLength: 4, content: t.newest }),
      text(IDS.original, 'original', 205, 54, { xPosition: 10, width: 562, content: t.original, ...dim }),
      text(IDS.foot, 'foot', 261, 27, { xPosition: 4, width: 568, content: t.foot, ...dim }),
      swipeCatcher,
    ];
    return { containerTotalNum: boxes.length, textObject: boxes };
  }

  function forget() {
    visit++;
    want = false;
    jobs = [];
    captions = [];
    running = fails = part = level = noticeUntil = 0;
    problem = notice = '';
  }

  return {
    page,
    open() {
      forget();
      isOpen = true;
      loadPrefs().then(update);
    },
    close() {
      isOpen = false;
      forget();
      if (timer) { clearTimeout(timer); timer = null; }
      micOff();
    },
    tap() {
      if (want) micOff(); // the last words are still translated
      else {
        problem = '';
        fails = noticeUntil = 0;
        if (serverReady(ctx.settings)) want = true;
        else problem = 'Set up the NOVA server on your phone first.';
        syncMic();
      }
      update();
    },
    swipe(dir) {
      const m = modes();
      setPrefs({ mode: m[(m.indexOf(prefs.mode) + dir + m.length) % m.length] });
    },
    second() {
      if (part + 1 < parts(newestLines()) && Date.now() - partAt >= PART_MS) { part++; partAt = Date.now(); }
      deliver(); // lets newer phrases pass one that is stuck
      update();
    },
    mountPhone(el) {
      const add = <K extends keyof HTMLElementTagNameMap>(parent: HTMLElement, tag: K, props: object = {}) =>
        parent.appendChild(Object.assign(document.createElement(tag), props));
      el.replaceChildren(); // may be called again
      const choice = (parent: HTMLElement, id: string, label: string, options: [string, string][]) => {
        add(parent, 'label', { htmlFor: id, textContent: label });
        const s = add(parent, 'select', { id });
        for (const [value, textContent] of options) add(s, 'option', { value, textContent });
        return s;
      };
      el.setAttribute('aria-labelledby', 'translate-h');
      add(el, 'h2', { id: 'translate-h', textContent: 'Translate' });
      add(el, 'p', { className: 'muted', textContent: 'Live captions on your glasses. Tap to start or pause, swipe to change languages. The speech goes to your NOVA server to be translated; NOVA does not save it.' });

      const setup = add(el, 'form', { className: 'stack', onsubmit: (e: Event) => e.preventDefault() });
      const mode = choice(setup, 'translateMode', 'Languages on the glasses', []);
      const extra = choice(setup, 'translateExtra', 'One more language to swipe to', [['', 'None'], ...EXTRA]);
      mode.onchange = () => setPrefs({ mode: mode.value });
      extra.onchange = () => setPrefs({ extra: extra.value, ...(extra.value ? { mode: extra.value } : {}) });
      showPrefs = () => {
        mode.replaceChildren();
        for (const m of modes()) add(mode, 'option', { value: m, textContent: modeName(m) });
        mode.value = prefs.mode;
        extra.value = prefs.extra;
      };
      showPrefs();
      loadPrefs().then(showPrefs);

      const form = add(el, 'form', { className: 'stack' });
      add(form, 'label', { htmlFor: 'translateText', textContent: 'Translate something typed' });
      const typed = add(form, 'textarea', { id: 'translateText', placeholder: 'Type in any language', maxLength: 2000 });
      const to = choice(form, 'translateTo', 'Into', [['both', 'English ↔ Spanish'], ['en', 'English'], ['es', 'Spanish'], ...EXTRA]);
      const button = add(form, 'button', { type: 'submit', textContent: 'Translate' });
      const result = add(el, 'p', { className: 'say' });
      result.setAttribute('role', 'status');
      result.style.cssText = 'white-space:pre-wrap';
      form.onsubmit = async e => {
        e.preventDefault();
        const v = typed.value.trim();
        if (!v) { result.textContent = 'Type something first.'; return; }
        button.disabled = true;
        result.textContent = 'Translating…';
        try {
          const r = await toMode(ctx.settings, v, to.value);
          result.textContent = r.translated ? r.text : `Already in ${to.value === 'both' ? 'that language' : langName(to.value)}.`;
        } catch (err) { result.textContent = message(err); }
        button.disabled = false;
      };
    },
  };
};
export default make;
