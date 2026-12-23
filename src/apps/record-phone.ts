// Record on the phone: the list of recordings, and one of them opened for reading.
import type { Ctx } from '../app';
import { whenText } from '../glasses';
import { serverReady } from '../server';
import { about, clock, dayOf, hasText, oneLine, studyText, timeOf, transcriptText } from './record-text';
import { say } from './record-store';
import type { Shelf } from './record-store';
import type { Row } from './record-text';

function make<K extends keyof HTMLElementTagNameMap>(tag: K, text = '', className = ''): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (text) el.textContent = text;
  if (className) el.className = className;
  return el;
}
function button(text: string, onClick: () => unknown, label = '') {
  const b = make('button', text);
  b.type = 'button';
  if (label) b.setAttribute('aria-label', label);
  b.onclick = onClick;
  return b;
}
async function copy(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* older phones: the old way */ }
  const t = make('textarea');
  t.value = text;
  t.className = 'sr';
  document.body.append(t);
  t.select();
  const ok = document.execCommand('copy');
  t.remove();
  return ok;
}

export function mountRecord(el: HTMLElement, ctx: Ctx, shelf: Shelf, stopNow: () => void) {
  let open = '', shown = '';
  const list = make('ul');
  const detail = make('div');
  const status = make('p', '', 'muted');
  status.setAttribute('role', 'status');
  detail.style.cssText = 'display:flex;flex-direction:column;gap:12px;margin-top:16px';
  const h = make('h2', 'Record');
  h.id = 'record-h';
  el.setAttribute('aria-labelledby', h.id);
  el.replaceChildren(h, make('p', 'Start a recording from Record on your glasses. Everyone present must agree first, and never use it at the hospital. Speech goes to your NOVA server to be written down; only the text is kept, never the sound.', 'muted'), list, status, detail);
  const tell = (msg: string) => { status.textContent = msg; };
  // Runs something the user asked for and says plainly if it failed.
  const run = async (f: () => Promise<unknown>, ok = '') => { try { await f(); if (ok) tell(ok); } catch (e) { tell(say(e)); } };

  function item(r: Row) {
    const li = make('li');
    const text = make('div');
    const live = shelf.busy.has(r.id), job = shelf.jobs.get(r.id);
    const state = live ? 'Recording or finishing now' : job?.since ? 'Making your notes…' : job?.error || r.state !== 'done' ? 'Not analyzed yet' : '';
    text.append(make('span', r.title), make('div', [`${dayOf(r.at)} ${timeOf(r.at)}`, r.secs ? clock(r.secs) : '', state].filter(Boolean).join(' · '), 'muted'));
    li.append(text, live ? button('Stop', stopNow, 'Stop and save the recording')
      : button(open === r.id ? 'Close' : 'View', () => { open = open === r.id ? '' : r.id; tell(''); draw(); }, `${open === r.id ? 'Close' : 'View'} ${r.title}`));
    return li;
  }

  async function draw() {
    if (!shelf.row(open)) open = '';
    list.replaceChildren(...(shelf.rows.length ? shelf.rows.map(item) : [make('p', 'No recordings yet.', 'muted')]));
    // Only rebuild the opened one when it really changed, so typing and scrolling are left alone.
    const job = shelf.jobs.get(open);
    const s = open ? await shelf.get(open) : null;
    const key = JSON.stringify([open, shelf.row(open)?.title, !!job?.since, job?.parts, job?.error, !!s, s?.noted, s?.study?.reminders.map(r => !!r.added), !!s?.study]);
    if (key === shown) return;
    const wasOpen = shown && JSON.parse(shown)[0] === open;
    shown = key;
    detail.replaceChildren();
    const row = shelf.row(open);
    if (!row) return;
    const title = make('h2', row.title);
    title.tabIndex = -1;
    title.style.margin = '0';
    detail.append(title);
    const id = row.id;
    const remove = button('Delete', async () => {
      if (!confirm(`Delete "${row.title}"? This cannot be undone.`)) return;
      await run(() => shelf.remove(id), 'Deleted.');
    });
    if (!s) {
      detail.append(make('p', 'This recording could not be read. It may have been damaged.', 'muted'), remove);
    } else {
      const st = s.study;
      if (s.lost >= 1) detail.append(make('p', `About ${about(s.lost)} of speech could not be written down.`, 'muted'));
      const form = make('form');
      const label = make('label', 'New name', 'sr');
      const input = make('input');
      input.id = 'record-name';
      input.value = row.title;
      input.maxLength = 80;
      label.htmlFor = input.id;
      const save = make('button', 'Rename');
      form.append(label, input, save);
      form.onsubmit = ev => { ev.preventDefault(); const v = oneLine(input.value); if (v) run(() => shelf.rename(id, v), 'Renamed.'); };
      detail.append(form);

      if (job?.since) detail.append(make('p', `Making your notes. This can take a few minutes; keep NOVA open.${job.parts ? ` This recording is very long, so it is read in ${job.parts} parts and the notes are joined.` : ''}`, 'muted'));
      else if (!st && hasText(s)) {
        if (job?.error) detail.append(make('p', job.error, 'muted'));
        detail.append(button(job?.error ? 'Try the analysis again' : 'Make summary, notes and flashcards', () => { if (serverReady(ctx.settings)) shelf.study(id); else tell('Set up the NOVA server first.'); }));
      }
      if (st) {
        const part = (name: string, ...body: Node[]) => { const h3 = make('h3', name); h3.style.margin = '0'; detail.append(h3, ...body); };
        const para = (t: string) => { const p = make('p', t); p.style.whiteSpace = 'pre-line'; return p; };
        if (st.summary) part('Summary', para(st.summary));
        if (st.notes.length) { const ul = make('ul'); ul.style.margin = '0'; ul.append(...st.notes.map(n => make('li', n))); part('Notes', ul); }
        if (st.reminders.length) {
          const ul = make('ul');
          ul.style.margin = '0';
          st.reminders.forEach((r, i) => {
            const li = make('li'), t = make('div');
            t.append(make('span', r.text));
            if (r.at) t.append(make('div', whenText(r.at), 'muted'));
            li.append(t, r.added ? make('span', 'Added', 'muted') : button('Add', () => run(() => shelf.addReminder(s, i), 'Reminder added.'), `Add reminder: ${r.text}`));
            ul.append(li);
          });
          part('Suggested reminders', ul);
        }
        if (st.flashcards.length) {
          const cards = st.flashcards.map(c => { const d = make('details'); const q = make('summary', c.q); q.style.cssText = 'min-height:44px;display:flex;align-items:center;cursor:pointer'; d.append(q, para(c.a)); return d; });
          part('Flashcards', make('p', 'Tap a question to see the answer.', 'muted'), ...cards);
        }
      }
      const full = make('details');
      const what = make('summary', `Transcript · ${clock(s.secs)}`);
      what.style.cssText = 'min-height:44px;cursor:pointer';
      full.append(what);
      // Long text is only put on the page when asked for.
      full.ontoggle = () => { if (full.open && full.childElementCount === 1) { const p = make('p', transcriptText(s)); p.style.cssText = 'white-space:pre-wrap;overflow-wrap:anywhere;font-size:14px'; full.append(p); } };
      detail.append(full);

      const row2 = make('div');
      row2.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px';
      const copier = (name: string, text: () => string) => button(name, async () => tell(await copy(text()) ? 'Copied.' : 'Copying did not work on this phone.'));
      if (st) {
        const note = button(s.noted ? 'Saved in Notes' : 'Save as note', () => run(() => shelf.addNote(s), 'Saved in Notes.'));
        note.disabled = !!s.noted;
        row2.append(note, copier('Copy notes', () => studyText(shelf.row(id)?.title ?? '', st)));
      }
      row2.append(copier('Copy transcript', () => transcriptText(s)), remove);
      detail.append(row2);
    }
    if (!wasOpen) title.focus();
  }

  shelf.watch(draw);
  shelf.start().then(draw);
}
