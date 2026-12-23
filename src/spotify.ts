// Spotify, using the Web API with PKCE sign-in (no server and no secret needed).
// You create a free "app" at developer.spotify.com and paste its Client ID into NOVA.
// Controlling playback needs Spotify Premium.

const AUTH = 'https://accounts.spotify.com';
const API = 'https://api.spotify.com/v1';
const SCOPES = 'user-read-playback-state user-modify-playback-state user-read-currently-playing';
export const REDIRECT = location.origin + location.pathname;

export type NowPlaying = {
  isPlaying: boolean;
  title: string;
  artist: string;
  context: string; // playlist or album name
  progressMs: number;
  durationMs: number;
  volume: number | null;
  canSetVolume: boolean;
  device: string;
  coverUrl: string;
  upNext: string;
};

export type SpotifyAuth = { clientId: string; refreshToken: string };

let access = { token: '', expires: 0 };
let onNewRefresh: (rt: string) => void = () => {};
let auth: SpotifyAuth = { clientId: '', refreshToken: '' };
export let spotifyError = '';

export function useAuth(a: SpotifyAuth, saveRefresh: (rt: string) => void) {
  if (a.refreshToken !== auth.refreshToken || a.clientId !== auth.clientId) {
    access = { token: '', expires: 0 };
    last = { np: null, at: 0 };
    lastQueue = { id: '', next: '' };
    spotifyError = '';
  }
  auth = a;
  onNewRefresh = saveRefresh;
}

// A request that never answers must not block the ones after it.
async function get(url: string, o: RequestInit = {}, ms = 12000): Promise<Response> {
  const stop = new AbortController();
  const t = setTimeout(() => stop.abort(), ms);
  try {
    const r = await fetch(url, { ...o, signal: stop.signal });
    return new Response(r.status === 204 ? null : await r.text(), { status: r.status, headers: r.headers });
  } catch { throw new Error(NO_ANSWER); } finally { clearTimeout(t); }
}
const NO_ANSWER = 'Spotify did not answer. Check the internet on your phone.';

const b64url = (buf: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

// Step 1: send the person to Spotify to sign in.
export async function startLogin(clientId: string) {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(48)).buffer);
  const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  localStorage.setItem('nova.spotify.pkce', JSON.stringify({ verifier, clientId }));
  const q = new URLSearchParams({ client_id: clientId, response_type: 'code', redirect_uri: REDIRECT, scope: SCOPES, code_challenge_method: 'S256', code_challenge: challenge });
  location.href = `${AUTH}/authorize?${q}`;
}

// Step 2: Spotify sends them back with ?code=… ; trade it for tokens.
export async function finishLogin(): Promise<SpotifyAuth | { error: string } | null> {
  const params = new URLSearchParams(location.search);
  const code = params.get('code');
  const err = params.get('error');
  if (!code && !err) return null;
  history.replaceState(null, '', REDIRECT);
  if (err) return { error: err === 'access_denied' ? 'You tapped Cancel on Spotify.' : `Spotify said: ${err}` };
  const saved = JSON.parse(localStorage.getItem('nova.spotify.pkce') || 'null');
  localStorage.removeItem('nova.spotify.pkce');
  if (!saved) return { error: 'Sign-in started somewhere else. Tap Connect Spotify again.' };
  const r = await fetch(`${AUTH}/api/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code: code ?? '', redirect_uri: REDIRECT, client_id: saved.clientId, code_verifier: saved.verifier }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.refresh_token) return { error: `Spotify sign-in failed (${j.error_description || j.error || r.status}).` };
  access = { token: j.access_token, expires: Date.now() + (j.expires_in - 60) * 1000 };
  return { clientId: saved.clientId, refreshToken: j.refresh_token };
}

// Only one sign-in renewal at a time: Spotify replaces the renewal key each time it is used,
// so two at once would break the connection.
let renewing: Promise<string> | null = null;
function token(): Promise<string> {
  if (access.token && Date.now() < access.expires) return Promise.resolve(access.token);
  renewing ??= renew().finally(() => { renewing = null; });
  return renewing;
}

async function renew(): Promise<string> {
  const mine = auth;
  if (!auth.clientId || !auth.refreshToken) throw new Error('not connected');
  const r = await get(`${AUTH}/api/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: auth.refreshToken, client_id: auth.clientId }),
  }, 30000); // patient: giving up may lose the new renewal key
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error(j.error === 'invalid_grant' ? 'Spotify sign-in expired. On your phone, tap Connect Spotify.' : `Spotify token error (${j.error || r.status})`);
  if (auth !== mine) throw new Error('not connected'); // disconnected meanwhile
  access = { token: j.access_token, expires: Date.now() + (j.expires_in - 60) * 1000 };
  if (j.refresh_token && j.refresh_token !== auth.refreshToken) {
    auth = { ...auth, refreshToken: j.refresh_token };
    onNewRefresh(j.refresh_token);
  }
  return access.token;
}

// Spotify allows personal apps only a small number of requests. When it says "slow down"
// (error 429), stop asking until it allows us again, and wait longer each time.
let pausedUntil = Number(localStorage.getItem('nova.spotify.pausedUntil')) || 0; // survives reopening NOVA
let backoffSec = 60;
const slowMsg = () => `Spotify asked NOVA to slow down. Trying again in ${Math.max(1, Math.ceil((pausedUntil - Date.now()) / 60000))} min.`;
export const isSlowedDown = () => Date.now() < pausedUntil;

const NOT_NOW = 'Spotify does not allow that right now.';
async function api(path: string, method = 'GET', again = true): Promise<any> {
  if (isSlowedDown()) throw new Error(slowMsg());
  const r = await get(API + path, { method, headers: { Authorization: `Bearer ${await token()}` } });
  if (r.status === 429) {
    const ra = Number(r.headers.get('Retry-After'));
    const secs = ra > 0 ? ra : backoffSec;
    backoffSec = Math.min(backoffSec * 2, 30 * 60);
    pausedUntil = Date.now() + secs * 1000;
    localStorage.setItem('nova.spotify.pausedUntil', String(pausedUntil));
    throw new Error(slowMsg());
  }
  backoffSec = 60;
  if (r.status === 204) return null;
  if (r.status === 401) { // sign in afresh and try once more
    access = { token: '', expires: 0 };
    if (again) return api(path, method, false);
  }
  if (!r.ok) {
    const err = (await r.json().catch(() => null))?.error ?? {};
    const reason = `${err.reason ?? ''} ${err.message ?? ''}`;
    if (r.status === 403 && /premium/i.test(reason)) throw new Error('Spotify says this needs Premium.');
    if (r.status === 403 && /volume/i.test(reason)) throw new Error('Use the volume buttons on your phone.');
    if (r.status === 403 && /regist/i.test(reason)) throw new Error('Add your email in Spotify: User Management.');
    if (r.status === 404 && method !== 'GET') throw new Error('Open Spotify on your phone and play something first.');
    if (r.status === 403 && /restrict/i.test(reason)) throw new Error(NOT_NOW);
    if (r.status >= 500) throw new Error('Spotify has a problem right now.');
    throw new Error(`Spotify error ${r.status}${err.message ? ': ' + err.message : ''}`);
  }
  // Button presses may answer with something that isn't JSON even when they worked.
  if (method !== 'GET') return null;
  return r.json();
}

const contextNames = new Map<string, string>();
async function contextName(ctx: any, item: any): Promise<string> {
  if (!ctx?.uri) return item?.album?.name ?? '';
  if (contextNames.has(ctx.uri)) return contextNames.get(ctx.uri)!;
  let name = '';
  try {
    if (ctx.type === 'album') name = item?.album?.name ?? '';
    else if (ctx.type === 'playlist') name = (await api(`/playlists/${ctx.uri.split(':').pop()}?fields=name`))?.name ?? '';
    else if (ctx.type === 'artist') name = item?.artists?.[0]?.name ?? '';
  } catch { /* some Spotify-made playlists can't be read by personal apps */ }
  name = name || item?.album?.name || '';
  contextNames.set(ctx.uri, name);
  return name;
}

let lastQueue = { id: '', next: '' };
let last: { np: NowPlaying | null; at: number } = { np: null, at: 0 };

// The song keeps playing between checks, so move the progress bar forward on our own.
export function estimate(): NowPlaying | null {
  const np = last.np;
  if (!np) return null;
  if (!np.isPlaying) return np;
  return { ...np, progressMs: Math.min(np.durationMs, np.progressMs + (Date.now() - last.at)) };
}

export async function nowPlaying(): Promise<NowPlaying | null> {
  const np = await fetchNowPlaying();
  if (np) last = { np, at: Date.now() };
  // Only a short failure: keep showing the song, for up to 5 minutes.
  else if (isSlowedDown() || (/answer|right now/.test(spotifyError) && Date.now() - last.at < 5 * 60_000)) return estimate();
  else last = { np: null, at: Date.now() };
  return np;
}

async function fetchNowPlaying(): Promise<NowPlaying | null> {
  spotifyError = '';
  try {
    const p = await api('/me/player?additional_types=episode');
    if (p?.currently_playing_type === 'ad') return { isPlaying: !!p.is_playing, title: 'Advertisement', artist: 'Your music comes back after it.', context: '', progressMs: 0, durationMs: 0, volume: p.device?.volume_percent ?? null, canSetVolume: false, device: p.device?.name ?? '', coverUrl: '', upNext: '' };
    if (!p || !p.item) return null;
    const it = p.item;
    const artist = it.artists ? it.artists.map((a: any) => a.name).join(', ') : it.show?.name ?? '';
    const images = it.album?.images ?? it.images ?? [];
    const cover = images.find((i: any) => i.width && i.width <= 320) ?? images[0];
    if (lastQueue.id !== it.id) {
      lastQueue = { id: it.id, next: '' };
      try {
        const q = await api('/me/player/queue');
        const n = q?.queue?.[0];
        if (n) lastQueue.next = `${n.name}${n.artists?.[0] ? ' · ' + n.artists[0].name : ''}`;
      } catch { /* queue is optional */ }
    }
    return {
      isPlaying: !!p.is_playing,
      title: it.name ?? '',
      artist,
      context: await contextName(p.context, it),
      progressMs: p.progress_ms ?? 0,
      durationMs: it.duration_ms ?? 0,
      volume: p.device?.volume_percent ?? null,
      canSetVolume: p.device?.supports_volume !== false && p.device?.type !== 'Smartphone',
      device: p.device?.name ?? '',
      coverUrl: cover?.url ?? '',
      upNext: lastQueue.next,
    };
  } catch (e) {
    spotifyError = e instanceof Error ? e.message : String(e);
    return null;
  }
}

export type Control = 'toggle' | 'next' | 'prev' | 'volUp' | 'volDown';
export async function control(c: Control, np: NowPlaying | null): Promise<string> {
  // What we expect now, until the next check. Without it a quick second press would do the same thing again.
  const expect = (change: Partial<NowPlaying>) => { const e = estimate(); if (e) last = { np: { ...e, ...change }, at: Date.now() }; };
  try {
    if (c === 'toggle') {
      let play = !np?.isPlaying;
      const send = () => api(play ? '/me/player/play' : '/me/player/pause', 'PUT');
      try { await send(); } catch (e) {
        // It was started or paused on the phone since the last check: do the other.
        if (!np || (e as Error).message !== NOT_NOW) throw e;
        play = !play;
        await send();
      }
      expect({ isPlaying: play });
    }
    if (c === 'next') { await api('/me/player/next', 'POST'); lastQueue.id = ''; }
    if (c === 'prev') { await api('/me/player/previous', 'POST'); lastQueue.id = ''; }
    if (c === 'volUp' || c === 'volDown') {
      const v = Math.max(0, Math.min(100, (np?.volume ?? 50) + (c === 'volUp' ? 10 : -10)));
      await api(`/me/player/volume?volume_percent=${v}`, 'PUT');
      expect({ volume: v });
    }
    return '';
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

// Turn the album cover into a small high-contrast PNG for the green display.
export async function coverBytes(url: string, size: number): Promise<number[] | null> {
  try {
    const blob = await (await fetch(url)).blob();
    const img = await createImageBitmap(blob);
    const c = document.createElement('canvas');
    c.width = size; c.height = size;
    const g = c.getContext('2d')!;
    g.filter = 'grayscale(1) contrast(1.3)';
    g.drawImage(img, 0, 0, size, size);
    const png: Blob = await new Promise((res, rej) => c.toBlob(b => (b ? res(b) : rej(new Error('png'))), 'image/png'));
    return Array.from(new Uint8Array(await png.arrayBuffer()));
  } catch {
    return null;
  }
}

export const mmss = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;
