// Helpers for Translate: languages, deciding the direction, and fitting captions on the glasses.
import { getAdvW, getTextWidth } from '@evenrealities/pretext';
import type { Settings } from '../data';
import { translate } from '../server';

// 'both' = English and Spanish, each into the other. Anything else is the language to translate into.
export type Mode = string;

// Only languages the glasses' font can draw (checked letter by letter with getAdvW).
export const EXTRA: [code: string, name: string][] = [
  ['fr', 'French'], ['ht', 'Haitian Creole'], ['pt', 'Portuguese'], ['it', 'Italian'], ['de', 'German'], ['fil', 'Filipino'],
  ['vi', 'Vietnamese'], ['ru', 'Russian'], ['zh', 'Chinese'], ['ja', 'Japanese'], ['ko', 'Korean'],
];
const NAMES: Record<string, string> = { en: 'English', es: 'Spanish', ...Object.fromEntries(EXTRA) };
export const langName = (code: string) => NAMES[code] ?? code;
export const modeName = (m: Mode) => (m === 'both' ? 'English ↔ Spanish' : `Everything → ${langName(m)}`);

// 'es-419', 'ES', 'spa' and 'Spanish' all mean 'es'. '' when it is not one clear language.
export function langCode(raw?: string): string {
  const s = (raw ?? '').trim().toLowerCase();
  if (/^(en|eng|english)(-|$)/.test(s)) return 'en';
  if (/^(es|spa|spanish)(-|$)/.test(s)) return 'es';
  return /^[a-z]{2,3}(-|$)/.test(s) && !/^(mul|und)/.test(s) ? s.split('-')[0] : '';
}

// For when the server does not say the language. '' unless it is clear from common words.
const ES = new Set('el los las un una unos que es está están estoy por con para pero muy más yo tú usted ustedes nosotros mi su gracias hola cómo qué dónde cuándo porque sí tiene tengo hay del al se le buenos buenas señor señora'.split(' '));
const EN = new Set('the is are was were you i and to of what how this that with for but very my your we they it thanks thank hello yes where when because have has there do does not good please'.split(' '));
export function guessLang(text: string): '' | 'en' | 'es' {
  let score = /[ñ¿¡]/i.test(text) ? 2 : 0; // above zero: Spanish
  for (const w of text.toLowerCase().match(/[\p{L}]+/gu) ?? []) score += ES.has(w) ? 1 : EN.has(w) ? -1 : 0;
  return score >= 2 ? 'es' : score <= -2 ? 'en' : '';
}

// Returns the text to show, and whether it had to be translated at all.
export async function toMode(s: Settings, text: string, mode: Mode, heard?: string): Promise<{ text: string; translated: boolean }> {
  const guess = guessLang(text);
  const from = langCode(heard) || guess;
  let to = mode === 'both' ? (from === 'en' ? 'es' : 'en') : mode;
  // Already right. If the words clearly say otherwise (mixed languages), let the server look.
  if (from === to && (!guess || guess === to)) return { text, translated: false };
  let r = await translate(s, text, to);
  // Two-way with the language missing or wrong: it was English after all, so turn it around.
  if (mode === 'both' && to === 'en' && langCode(r.from) === 'en') r = await translate(s, text, to = 'es');
  const same = langCode(r.from) === to || r.translation.trim() === text.trim();
  return same ? { text, translated: false } : { text: r.translation, translated: true };
}

// One line of text with only characters the glasses can draw (no emoji, no odd spaces).
export const clean = (text: string) => [...text.replace(/\s+/g, ' ')].filter(c => getAdvW(c.codePointAt(0)!) > 0).join('').trim();

const NO_SPACES = /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]/; // Chinese and Japanese may break anywhere
const NOT_FIRST = /^[,.!?;:)\u3001\u3002\uff0c\uff01\uff1f]/;
// Breaks text into lines ourselves, so we know how many there are and can keep the first or last ones.
export function wrap(text: string, width: number): string[] {
  const parts = text.split(/( )/).flatMap(w => (NO_SPACES.test(w) ? [...w] : [w]));
  const lines: string[] = [];
  let line = '';
  for (let p of parts) {
    if (getTextWidth(line + p) <= width || (p === ' ')) { if (line || p !== ' ') line += p; continue; }
    // Punctuation never starts a line: take the character before it along.
    let carry = '';
    if (NOT_FIRST.test(p) && line.length > 1) { carry = line.slice(-1); line = line.slice(0, -1); }
    if (line.trim()) lines.push(line.trim());
    p = carry + p;
    while (getTextWidth(p) > width) { // one endless word
      let n = p.length;
      while (n > 1 && getTextWidth(p.slice(0, n)) > width) n--;
      lines.push(p.slice(0, n));
      p = p.slice(n);
    }
    line = p;
  }
  if (line.trim()) lines.push(line.trim());
  return lines;
}

// The first or last lines of a longer text, with … where something is missing.
export function firstLines(lines: string[], max: number, width: number): string[] {
  if (lines.length <= max) return lines;
  let last = lines[max - 1];
  while (last && getTextWidth(last + '…') > width) last = last.slice(0, -1);
  return [...lines.slice(0, max - 1), last.trimEnd() + '…'];
}
export function lastLines(lines: string[], max: number, width: number): string[] {
  if (lines.length <= max) return lines;
  let first = lines[lines.length - max];
  while (first && getTextWidth('…' + first) > width) first = first.slice(1);
  return ['…' + first.trimStart(), ...lines.slice(lines.length - max + 1)];
}
