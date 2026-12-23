// Record: the shape of a saved session, and turning it into text. No storage, network or screen here.
import { getTextWidth } from '@evenrealities/pretext';
import type { Analysis } from '../server';

// 0 not known, 1 the wearer, 2 someone else, 3 a stretch that could not be written down
export type Who = 0 | 1 | 2 | 3;
export type Seg = [sec: number, who: Who, text: string]; // small on purpose: a long class has hundreds
export type Study = Omit<Analysis, 'reminders'> & { reminders: { text: string; at?: string; added?: boolean }[] };
export type Session = { id: string; at: number; secs: number; lost: number; segs: Seg[]; study?: Study; noted?: boolean };
export type Row = { id: string; title: string; at: number; secs: number; state: 'open' | 'saved' | 'done'; named?: boolean };

const WHO = ['', 'You', 'Other', ''];
const two = (n: number) => String(n).padStart(2, '0');
export const clock = (secs: number) => {
  const s = Math.max(0, Math.floor(secs));
  return (s >= 3600 ? `${Math.floor(s / 3600)}:${two(Math.floor(s / 60) % 60)}` : `${Math.floor(s / 60)}`) + `:${two(s % 60)}`;
};
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
export const timeOf = (at: number) => { const d = new Date(at); return `${two(d.getHours())}:${two(d.getMinutes())}`; };
export const dayOf = (at: number) => { const d = new Date(at); return `${d.getDate()} ${MONTHS[d.getMonth()]}`; };
export const about = (secs: number) => secs < 90 ? `${Math.max(1, Math.round(secs))} s` : `${Math.round(secs / 60)} min`;
export const clip = (t: string, max: number) => t.length > max ? t.slice(0, max - 1).trimEnd() + '…' : t;
export const oneLine = (v: unknown) => typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '';

// ---------- captions ----------
export const speakerLabel = (who: Who, before: Who) => who === before ? '' : WHO[who] ? `${WHO[who]}: ` : before === 1 || before === 2 ? 'Someone: ' : '';

// Cuts text into lines that fit, so the glasses never have to wrap or scroll by themselves.
export function wrap(text: string, width: number): string[] {
  const out: string[] = [];
  const space = getTextWidth(' ');
  for (const part of text.split('\n')) {
    let line = '', w = 0;
    for (let word of part.split(/\s+/).filter(Boolean)) {
      let ww = getTextWidth(word);
      if (line && w + space + ww > width) { out.push(line); line = ''; w = 0; }
      // One word wider than the screen (a link, or a language without spaces).
      while (ww > width) {
        const chars = [...word];
        let n = 0, sum = 0;
        while (n < chars.length && sum + getTextWidth(chars[n]) <= width) sum += getTextWidth(chars[n++]);
        n = Math.max(1, n);
        out.push(chars.slice(0, n).join(''));
        word = chars.slice(n).join('');
        ww = getTextWidth(word);
      }
      if (!word) continue;
      line = line ? `${line} ${word}` : word;
      w = w ? w + space + ww : ww;
    }
    out.push(line);
  }
  return out;
}

// ---------- transcript ----------
export const missing = (secs: number) => `[About ${about(secs)} missing]`;
export const hasText = (s: Session) => s.segs.some(g => g[1] !== 3);
export function addSeg(s: Session, sec: number, who: Who, text: string) {
  const last = s.segs[s.segs.length - 1];
  // Short phrases by the same person become one paragraph.
  if (last && who !== 3 && last[1] === who && last[2].length + text.length < 400 && sec - last[0] < 60) last[2] += ' ' + text;
  else s.segs.push([Math.round(sec), who, text]);
}
const segText = (g: Seg) => (WHO[g[1]] ? `${WHO[g[1]]}: ` : '') + g[2];
export const transcriptText = (s: Session) => s.segs.map(g => `${clock(g[0])}  ${segText(g)}`).join('\n');
export function tail(s: Session, max: number): string {
  let t = '';
  for (let i = s.segs.length - 1; i >= 0 && t.length < max; i--) t = segText(s.segs[i]) + '\n' + t;
  return t.trim().slice(-max);
}
// The server reads at most 200,000 characters at once, so a very long recording goes in parts.
export function parts(s: Session, max = 190_000): string[] {
  const out = [''];
  for (const g of s.segs) {
    const t = segText(g) + '\n';
    if (out[out.length - 1] && out[out.length - 1].length + t.length > max) out.push('');
    out[out.length - 1] += t;
  }
  return out.map(t => t.trim()).filter(Boolean);
}

// ---------- study material ----------
const list = (v: unknown): any[] => Array.isArray(v) ? v : [];
export function cleanStudy(v: any): Study | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const study: Study = {
    title: clip(oneLine(v.title), 80),
    summary: typeof v.summary === 'string' ? v.summary.trim() : '',
    notes: list(v.notes).map(oneLine).filter(Boolean),
    reminders: list(v.reminders).map(r => ({ text: oneLine(r?.text), ...(isTime(r?.at) ? { at: r.at as string } : {}), ...(r?.added === true ? { added: true } : {}) })).filter(r => r.text),
    flashcards: list(v.flashcards).map(c => ({ q: oneLine(c?.q), a: oneLine(c?.a) })).filter(c => c.q && c.a),
  };
  return study.summary || study.notes.length || study.flashcards.length ? study : undefined;
}
const isTime = (v: unknown) => typeof v === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(v) && !isNaN(new Date(v).getTime());
export const joinStudies = (all: Study[]): Study => ({
  title: all[0].title,
  summary: all.map(a => a.summary).filter(Boolean).join('\n\n'),
  notes: all.flatMap(a => a.notes),
  reminders: all.flatMap(a => a.reminders),
  flashcards: all.flatMap(a => a.flashcards),
});
export const notesText = (st: Study) => [st.summary, st.notes.map(n => `• ${n}`).join('\n')].filter(Boolean).join('\n\n');
export const studyText = (title: string, st: Study) => [title, notesText(st), st.flashcards.map(c => `Q: ${c.q}\nA: ${c.a}`).join('\n\n')].filter(Boolean).join('\n\n');

// ---------- reading back what was stored (never trusted: it can be damaged or from an older version) ----------
const num = (v: unknown) => typeof v === 'number' && isFinite(v) && v >= 0 ? v : 0;
export function cleanSession(v: any, id: string): Session | null {
  if (!v || typeof v !== 'object' || !Array.isArray(v.segs)) return null;
  const segs = v.segs.filter((g: any) => Array.isArray(g) && [0, 1, 2, 3].includes(g[1]) && typeof g[2] === 'string' && g[2]).map((g: any): Seg => [num(g[0]), g[1], g[2]]);
  if (v.segs.length && !segs.length) return null;
  const study = cleanStudy(v.study);
  return { id, at: num(v.at), secs: num(v.secs), lost: num(v.lost), segs, ...(study ? { study } : {}), ...(v.noted === true ? { noted: true } : {}) };
}
export function cleanRows(v: unknown): { rows: Row[]; damaged: boolean } {
  if (!Array.isArray(v)) return { rows: [], damaged: true };
  const seen = new Set<string>();
  const rows = v.filter(r => r && typeof r.id === 'string' && r.id && !seen.has(r.id) && seen.add(r.id)).map((r): Row => ({
    id: r.id, title: clip(oneLine(r.title), 80) || 'Recording', at: num(r.at), secs: num(r.secs),
    state: r.state === 'open' || r.state === 'done' ? r.state : 'saved', ...(r.named === true ? { named: true } : {}),
  }));
  return { rows, damaged: rows.length !== v.length };
}
