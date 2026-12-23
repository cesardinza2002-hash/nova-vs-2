// Talks to the user's own NOVA server (folder server/), which holds the API keys.
import type { Settings } from './data';

export type Action =
  | { type: 'todo'; text: string }
  | { type: 'reminder'; text: string; at?: string }
  | { type: 'note'; title: string; body: string }
  | { type: 'navigate'; place: string };
export type Analysis = { title: string; summary: string; notes: string[]; reminders: { text: string; at?: string }[]; flashcards: { q: string; a: string }[] };

// code is the server's own word for the problem, such as 'daily_limit' (no use retrying until tomorrow).
export class ServerError extends Error {
  constructor(message: string, readonly code: string, readonly status: number) { super(message); }
}

export const serverReady = (s: Settings) => !!(s.serverUrl && s.serverToken);

async function call(s: Settings, path: string, body?: unknown, ms = 30000): Promise<any> {
  if (!serverReady(s)) throw new Error('Set up the NOVA server on your phone first.');
  const stop = new AbortController();
  const t = setTimeout(() => stop.abort(), ms);
  try {
    const raw = body instanceof Uint8Array;
    const r = await fetch(s.serverUrl.replace(/\/+$/, '') + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Authorization: `Bearer ${s.serverToken}`, ...(body === undefined ? {} : { 'Content-Type': raw ? 'application/octet-stream' : 'application/json' }) },
      body: body === undefined ? undefined : raw ? (body as Uint8Array<ArrayBuffer>) : JSON.stringify(body),
      signal: stop.signal,
    });
    const j = await r.json().catch(() => null);
    if (!r.ok) throw new ServerError(j?.error?.message ?? `The NOVA server answered ${r.status}.`, j?.error?.code ?? '', r.status);
    return j;
  } catch (e) {
    if (stop.signal.aborted) throw new Error('The NOVA server took too long.');
    if (e instanceof TypeError) throw new Error('Could not reach the NOVA server.');
    throw e;
  } finally { clearTimeout(t); }
}

const pad = (n: number) => String(n).padStart(2, '0');
export const localNow = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
const timezone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

// No password needed: tells whether the address is right and which keys the server has.
export const health = (s: Settings): Promise<{ ok: true; features: { ask: boolean; transcribe: boolean } }> => call({ ...s, serverToken: s.serverToken || '-' }, '/health', undefined, 10000);
export const checkServer = (s: Settings): Promise<{ ok: true }> => call(s, '/check', undefined, 10000);
export const transcribe = (s: Settings, pcm: Uint8Array, lang?: 'en' | 'es'): Promise<{ text: string; language?: string }> => call(s, '/transcribe' + (lang ? `?lang=${lang}` : ''), pcm);
export const ask = (s: Settings, messages: { role: 'user' | 'assistant'; content: string }[], context?: string): Promise<{ answer: string; actions: Action[] }> =>
  call(s, '/ask', { messages, context, now: localNow(), timezone: timezone() }, 60000);
export const translate = (s: Settings, text: string, to: string): Promise<{ translation: string; from?: string }> => call(s, '/translate', { text, to });
export const suggest = (s: Settings, transcript: string, about?: string): Promise<{ suggestions: string[] }> => call(s, '/suggest', { transcript, about });
export const analyze = (s: Settings, transcript: string, startedAt: string): Promise<Analysis> => call(s, '/analyze', { transcript, startedAt, timezone: timezone() }, 250000);
