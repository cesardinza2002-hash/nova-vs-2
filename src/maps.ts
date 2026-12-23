// Maps: saved places, routes, and a small line map drawn for the glasses.
// Uses free OpenStreetMap services, no account needed: Nominatim (find an address),
// routing.openstreetmap.de (routes) and Overpass (nearby streets).

export type Place = { id: string; name: string; address: string; lat: number; lon: number };
export type Pos = { lat: number; lon: number; speed: number; heading: number | null; accuracy: number };
export type Mode = 'walk' | 'bike' | 'car';
export const MODES: Mode[] = ['walk', 'bike', 'car'];
type P = [number, number]; // lon, lat
type Step = { at: number; text: string; road: string }; // at = metres from the start
export type Route = { line: P[]; along: number[]; length: number; seconds: number; steps: Step[] };

async function getJson(url: string, ms = 12000): Promise<any> {
  const stop = new AbortController();
  const t = setTimeout(() => stop.abort(), ms);
  try {
    const r = await fetch(url, { signal: stop.signal });
    if (!r.ok) throw new Error(`error ${r.status}`);
    return await r.json();
  } finally { clearTimeout(t); }
}

// ---------- finding an address ----------
export async function findPlaces(query: string, near: Pos | null): Promise<Omit<Place, 'id' | 'name'>[]> {
  const q = new URLSearchParams({ q: query, format: 'jsonv2', limit: '4' });
  if (near) q.set('viewbox', [near.lon - 0.7, near.lat + 0.7, near.lon + 0.7, near.lat - 0.7].join()); // prefer nearby
  const j = await getJson(`https://nominatim.openstreetmap.org/search?${q}`);
  return j.map((x: any) => ({ address: String(x.display_name), lat: Number(x.lat), lon: Number(x.lon) }));
}

// ---------- geometry (short distances, so flat-earth metres are fine) ----------
const M = 111320;
const flat = (p: P, o: P): P => [(p[0] - o[0]) * M * Math.cos(o[1] * Math.PI / 180), (p[1] - o[1]) * M];
export const metres = (a: P, b: P) => Math.hypot(...flat(a, b));

// Closest point on the route: how far off it we are, and how far along.
// from = how far along we were. Where the route crosses itself or comes back on the same road, the part
// near there wins; a part far away must be clearly closer (40 m).
export function locate(route: Route, pos: Pos, from: number): { off: number; along: number } {
  const here: P = [pos.lon, pos.lat];
  let best = { off: Infinity, along: 0 }, least = Infinity;
  for (let i = 0; i + 1 < route.line.length; i++) {
    const a = flat(route.line[i], here);
    const b = flat(route.line[i + 1], here);
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const len2 = dx * dx + dy * dy;
    const t = len2 ? Math.max(0, Math.min(1, -(a[0] * dx + a[1] * dy) / len2)) : 0;
    const off = Math.hypot(a[0] + t * dx, a[1] + t * dy);
    if (off >= least) continue;
    const along = route.along[i] + t * (route.along[i + 1] - route.along[i]);
    const cost = off + Math.min(40, Math.max(0, Math.abs(along - from) - 30) * 0.1);
    if (cost < least) { least = cost; best = { off, along }; }
  }
  return best;
}

// ---------- routes ----------
const SERVER: Record<Mode, string> = { walk: 'routed-foot', bike: 'routed-bike', car: 'routed-car' };
export async function getRoute(from: Pos, to: Place, mode: Mode): Promise<Route> {
  const j = await getJson(`https://routing.openstreetmap.de/${SERVER[mode]}/route/v1/driving/` +
    `${from.lon.toFixed(5)},${from.lat.toFixed(5)};${to.lon.toFixed(5)},${to.lat.toFixed(5)}?overview=full&geometries=geojson&steps=true`);
  const r = j.routes?.[0];
  if (!r) throw new Error('no route found');
  const line: P[] = r.geometry.coordinates;
  const along = [0];
  for (let i = 1; i < line.length; i++) along.push(along[i - 1] + metres(line[i - 1], line[i]));
  const length = along[along.length - 1] || 1;
  let at = 0;
  const raw: Step[] = [];
  for (const s of r.legs[0].steps) {
    raw.push({ at, text: turnText(s.maneuver), road: String(s.name || s.ref || '') });
    at += s.distance;
  }
  const scale = at ? length / at : 1; // the two distances differ slightly
  return { line, along, length, seconds: r.duration, steps: raw.map(s => ({ ...s, at: s.at * scale })) };
}

function turnText(m: any): string {
  const dir = String(m.modifier ?? '');
  const arrow = /left/.test(dir) ? '←' : /right/.test(dir) ? '→' : /uturn/.test(dir) ? '↓' : '↑';
  switch (m.type) {
    case 'depart': return '↑ Start';
    case 'arrive': return '● Arrive';
    case 'roundabout': case 'rotary': return `○ Roundabout${m.exit ? ', exit ' + m.exit : ''}`;
    case 'merge': return `${arrow} Merge`;
    case 'on ramp': return `${arrow} Take the ramp`;
    case 'off ramp': return `${arrow} Take the exit`;
    case 'fork': return `${arrow} Keep ${/left/.test(dir) ? 'left' : /right/.test(dir) ? 'right' : 'straight'}`;
    case 'exit roundabout': case 'exit rotary': return '↑ Leave the roundabout';
  }
  if (dir === 'uturn') return '↓ U-turn';
  if (!dir || dir === 'straight') return '↑ Continue';
  return `${arrow} ${/slight/.test(dir) ? 'Slight' : /sharp/.test(dir) ? 'Sharp' : 'Turn'} ${/left/.test(dir) ? 'left' : 'right'}`;
}

export const nextStep = (route: Route, along: number) => route.steps.find(s => s.at > along + 8) ?? route.steps[route.steps.length - 1];

// Speed to way of moving; null when standing still or too slow to tell.
export const modeFromSpeed = (mps: number): Mode | null => mps > 9 ? 'car' : mps > 3.2 ? 'bike' : mps > 0.7 ? 'walk' : null;

export const miles = (m: number) => m < 160 ? `${Math.max(0, Math.round(m * 3.281 / 10) * 10)} ft` : `${(m / 1609.34).toFixed(m < 16000 ? 1 : 0)} mi`;
export const mph = (mps: number) => Math.round(Math.max(0, mps) * 2.237);

// ---------- nearby streets, for the picture ----------
type Street = { pts: P[]; big: boolean };
let area: { at: P; wide: boolean; streets: Street[] } | null = null;
let areaWait = 0;
// Loads streets around us when we near the edge of what we have. The map works without them.
export async function loadStreets(pos: Pos, mode: Mode): Promise<boolean> {
  const at: P = [pos.lon, pos.lat];
  const wide = mode === 'car';
  const reach = wide ? 2500 : 700;
  if (area && area.wide === wide && metres(area.at, at) < reach / 2) return false;
  if (Date.now() < areaWait) return false;
  areaWait = Date.now() + 20000; // be gentle with the free service
  const dLat = reach / M, dLon = dLat / Math.cos(pos.lat * Math.PI / 180);
  const kinds = 'motorway|trunk|primary|secondary|tertiary' + (wide ? '' : '|residential|unclassified|living_street|pedestrian|footway|cycleway|path|service');
  const q = `[out:json][timeout:10];way[highway~"^(${kinds})(_link)?$"](${[pos.lat - dLat, pos.lon - dLon, pos.lat + dLat, pos.lon + dLon].map(n => n.toFixed(4)).join()});out geom 1500;`;
  const j = await getJson('https://overpass-api.de/api/interpreter?data=' + encodeURIComponent(q));
  area = { at, wide, streets: (j.elements ?? []).filter((w: any) => w.geometry).map((w: any) => ({
    pts: w.geometry.map((g: any) => [g.lon, g.lat] as P),
    big: /^(motorway|trunk|primary|secondary)/.test(w.tags?.highway ?? ''),
  })) };
  return true;
}

// ---------- drawing ----------
export const MAP = 288; // two pictures of 288 x 144, one above the other
export async function drawMap(pos: Pos, route: Route | null, dest: Place, whole: boolean, mode: Mode): Promise<number[][]> {
  const c = document.createElement('canvas');
  c.width = c.height = MAP;
  const g = c.getContext('2d')!;
  g.fillStyle = '#000';
  g.fillRect(0, 0, MAP, MAP);
  const here: P = [pos.lon, pos.lat];
  // Follow: we stay in the middle. Whole route: fit everything.
  let mid: P = [0, 0];
  let scale = MAP / (mode === 'car' ? 1600 : mode === 'bike' ? 800 : 450); // pixels per metre
  if (whole) {
    const all = [...(route?.line ?? []), here, [dest.lon, dest.lat] as P].map(p => flat(p, here));
    const xs = all.map(p => p[0]), ys = all.map(p => p[1]);
    const range = (v: number[]) => v.reduce(([lo, hi], n) => [Math.min(lo, n), Math.max(hi, n)], [Infinity, -Infinity]);
    const [x0, x1] = range(xs), [y0, y1] = range(ys);
    mid = [(x0 + x1) / 2, (y0 + y1) / 2];
    scale = (MAP - 44) / Math.max(x1 - x0, y1 - y0, 100);
  }
  const put = (p: P): P => { const [x, y] = flat(p, here); return [MAP / 2 + (x - mid[0]) * scale, MAP / 2 - (y - mid[1]) * scale]; };
  const path = (pts: P[], width: number, color: string) => {
    g.beginPath();
    pts.forEach((p, i) => { const [x, y] = put(p); i ? g.lineTo(x, y) : g.moveTo(x, y); });
    g.lineWidth = width; g.strokeStyle = color; g.lineJoin = g.lineCap = 'round';
    g.stroke();
  };
  for (const s of area?.streets ?? []) if (!s.big && !whole) path(s.pts, 1.5, '#555');
  for (const s of area?.streets ?? []) if (s.big) path(s.pts, whole ? 1.5 : 3.5, '#777');
  if (route) { path(route.line, 9, '#000'); path(route.line, 5, '#fff'); }
  const dot = (x: number, y: number, r: number, color: string) => { g.beginPath(); g.arc(x, y, r, 0, 7); g.fillStyle = color; g.fill(); };
  const [dx, dy] = put([dest.lon, dest.lat]);
  dot(dx, dy, 11, '#000'); dot(dx, dy, 8.5, '#fff'); dot(dx, dy, 3.5, '#000');
  // Us: an arrow when we know the direction, a ring otherwise.
  const [hx, hy] = put(here);
  g.save();
  g.translate(hx, hy);
  if (pos.heading !== null) {
    g.rotate(pos.heading * Math.PI / 180);
    const arrow = new Path2D('M0-13L10 11L0 5L-10 11z');
    g.lineWidth = 6; g.strokeStyle = '#000'; g.lineJoin = 'round'; g.stroke(arrow);
    g.fillStyle = '#fff'; g.fill(arrow);
  } else { dot(0, 0, 11, '#000'); dot(0, 0, 9, '#fff'); dot(0, 0, 6, '#000'); dot(0, 0, 4, '#fff'); }
  g.restore();
  g.lineWidth = 2; g.strokeStyle = '#444'; g.strokeRect(1, 1, MAP - 2, MAP - 2);
  const halves: number[][] = [];
  for (const y of [0, MAP / 2]) {
    const h = document.createElement('canvas');
    h.width = MAP; h.height = MAP / 2;
    h.getContext('2d')!.drawImage(c, 0, -y);
    const png: Blob = await new Promise((res, rej) => h.toBlob(b => (b ? res(b) : rej(new Error('map image'))), 'image/png'));
    halves.push(Array.from(new Uint8Array(await png.arrayBuffer())));
  }
  return halves;
}
