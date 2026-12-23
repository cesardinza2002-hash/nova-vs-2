// App icon artwork. Each icon is painted on a 48 x 48 board in shades of grey, which the
// glasses show as 16 levels of green (black is see-through).
import type { AppId } from './grid';

type G = CanvasRenderingContext2D;
export type Live = { date: number; weekday: string; badge: number };

const grey = (v: number) => `rgb(${v},${v},${v})`;
function down(g: G, y0: number, y1: number, a: number, b: number) {
  const f = g.createLinearGradient(0, y0, 0, y1);
  f.addColorStop(0, grey(a));
  f.addColorStop(1, grey(b));
  return f;
}
function rr(g: G, x: number, y: number, w: number, h: number, r: number) {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r);
  g.closePath();
}
const box = (g: G, x: number, y: number, w: number, h: number, r: number, fill: string | CanvasGradient) => { rr(g, x, y, w, h, r); g.fillStyle = fill; g.fill(); };
const disc = (g: G, x: number, y: number, r: number, fill: string | CanvasGradient) => { g.beginPath(); g.arc(x, y, r, 0, 7); g.fillStyle = fill; g.fill(); };
function line(g: G, pts: number[], width: number, color: string) {
  g.beginPath();
  g.moveTo(pts[0], pts[1]);
  for (let i = 2; i < pts.length; i += 2) g.lineTo(pts[i], pts[i + 1]);
  g.lineWidth = width; g.strokeStyle = color; g.lineCap = 'round'; g.lineJoin = 'round';
  g.stroke();
}
const shape = (g: G, d: string, fill: string | CanvasGradient) => { g.fillStyle = fill; g.fill(new Path2D(d)); };
function text(g: G, s: string, x: number, y: number, size: number, color: string) {
  g.font = `800 ${size}px system-ui, -apple-system, sans-serif`;
  g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = color;
  g.fillText(s, x, y);
}
const back = (g: G, a: number, b: number) => { g.fillStyle = down(g, 0, 48, a, b); g.fillRect(0, 0, 48, 48); };

const ART: Record<AppId, (g: G, live: Live) => void> = {
  // A tear-off page with today's real date.
  calendar(g, live) {
    back(g, 255, 215);
    g.fillStyle = grey(45); g.fillRect(0, 0, 48, 15);
    text(g, live.weekday, 24, 8.5, 10, '#fff');
    text(g, String(live.date), 24, 32, 27, '#000');
  },
  // Checklist: two done, one to go.
  todo(g) {
    back(g, 105, 50);
    [10.5, 24, 37.5].forEach((y, i) => {
      if (i < 2) { disc(g, 11, y, 5.2, '#fff'); line(g, [8.6, y, 10.4, y + 2, 13.6, y - 2.2], 1.8, '#000'); }
      else { g.beginPath(); g.arc(11, y, 4.4, 0, 7); g.lineWidth = 1.8; g.strokeStyle = '#fff'; g.stroke(); }
      box(g, 21, y - 2, i === 1 ? 15 : 20, 4, 2, grey(i < 2 ? 150 : 255));
    });
  },
  // Lined paper with a pencil across it.
  notes(g) {
    back(g, 110, 60);
    box(g, 8, 6, 28, 37, 3, down(g, 6, 43, 255, 205));
    box(g, 8, 6, 28, 7, 3, grey(150));
    for (const y of [19, 25, 31, 37]) line(g, [12.5, y, y > 30 ? 21 : 31, y], 1.5, grey(110));
    g.save(); g.translate(31, 30); g.rotate(Math.PI / 4);
    box(g, -4.6, -18, 9.2, 28, 1.5, '#000');
    box(g, -3.2, -16.5, 6.4, 4, 1.5, grey(150));
    g.fillStyle = '#fff'; g.fillRect(-3.2, -11.5, 6.4, 17);
    g.fillStyle = grey(170); g.fillRect(0.6, -11.5, 2.6, 17);
    shape(g, 'M-3.2 5.5h6.4L0 13z', grey(225));
    g.restore();
  },
  // Alarm clock with bells and feet.
  reminders(g) {
    back(g, 85, 35);
    line(g, [14, 39, 10.5, 43], 3.4, '#fff'); line(g, [34, 39, 37.5, 43], 3.4, '#fff');
    for (const s of [-1, 1]) { g.save(); g.translate(24 + s * 12, 10.5); g.rotate(s * 0.72); shape(g, 'M-7 3a7 6.5 0 0 1 14 0z', '#fff'); g.restore(); }
    disc(g, 24, 26.5, 17, '#000');
    disc(g, 24, 26.5, 15.6, down(g, 11, 42, 255, 190));
    disc(g, 24, 26.5, 12, '#000');
    for (let i = 0; i < 12; i++) { const a = i * Math.PI / 6; disc(g, 24 + 9.8 * Math.sin(a), 26.5 - 9.8 * Math.cos(a), i % 3 ? 0.6 : 1.2, '#fff'); }
    line(g, [24, 19.5, 24, 26.5, 29, 29.5], 2.3, '#fff');
  },
  // Vinyl record with a shine, and a note on top.
  music(g) {
    back(g, 70, 25);
    disc(g, 21, 26, 19, grey(150));
    disc(g, 21, 26, 18, '#000');
    for (const r of [16, 13.5, 11]) { g.beginPath(); g.arc(21, 26, r, 0, 7); g.lineWidth = 0.9; g.strokeStyle = grey(95); g.stroke(); }
    for (const a of [-2.5, 0.64]) { g.beginPath(); g.moveTo(21, 26); g.arc(21, 26, 17.5, a, a + 0.5); g.closePath(); g.fillStyle = grey(130); g.fill(); }
    disc(g, 21, 26, 7, '#fff'); disc(g, 21, 26, 1.8, '#000');
    for (const [w, c] of [[6, '#000'], [2.8, '#fff']] as const) {
      line(g, [31, 31, 31, 10, 42, 7, 42, 28], w, c);
      disc(g, 28, 31.5, w === 6 ? 5.8 : 4.2, c); disc(g, 39, 28.5, w === 6 ? 5.8 : 4.2, c);
    }
    shape(g, 'M29.6 9.5L43.4 5.8v5.4L29.6 15z', '#fff');
  },
  // Sun behind a shaded cloud, with rain.
  weather(g) {
    back(g, 115, 40);
    for (let i = 0; i < 12; i++) { const a = i * Math.PI / 6; line(g, [31 + 11.5 * Math.cos(a), 15 + 11.5 * Math.sin(a), 31 + 14 * Math.cos(a), 15 + 14 * Math.sin(a)], 2, '#fff'); }
    disc(g, 31, 15, 8.6, '#fff');
    const cloud = 'M13 36a8 8 0 0 1-.6-16 11 11 0 0 1 20.8 2.2A7 7 0 0 1 33 36z';
    g.lineWidth = 3.4; g.strokeStyle = '#000'; g.lineJoin = 'round'; g.stroke(new Path2D(cloud));
    shape(g, cloud, down(g, 14, 36, 255, 135));
    for (const x of [14, 23, 32]) line(g, [x, 40, x - 1.6, 44], 2, '#fff');
  },
  // Bell with a shine, and a badge with the real count.
  alerts(g, live) {
    back(g, 95, 40);
    disc(g, 23, 39, 4.6, grey(190));
    shape(g, 'M23 6a2.6 2.6 0 0 1 2.6 2.8C31 10 34.5 14.6 34.5 21c0 7 1.6 9.4 4.2 12.2.8 1 .3 3-1.6 3H8.900c-1.900 0-2.400-2-1.600-3C9.900 30.400 11.500 28 11.500 21c0-6.400 3.500-11 8.900-12.200A2.600 2.600 0 0 1 23 6z', down(g, 6, 36, 255, 165));
    g.beginPath(); g.arc(24, 21.5, 8.6, Math.PI * 0.92, Math.PI * 1.35); g.lineWidth = 2.4; g.strokeStyle = grey(120); g.lineCap = 'round'; g.stroke();
    if (live.badge > 0) {
      disc(g, 35.5, 12.5, 10.2, '#000'); disc(g, 35.5, 12.5, 8.6, '#fff');
      text(g, live.badge > 9 ? '9+' : String(live.badge), 35.5, 13, live.badge > 9 ? 9.5 : 12.5, '#000');
    }
  },
  // Speech bubble with a four-point spark.
  ask(g) {
    back(g, 80, 30);
    const bubble = 'M12 7h24a7 7 0 0 1 7 7v13a7 7 0 0 1-7 7H23l-9 8v-8h-2a7 7 0 0 1-7-7V14a7 7 0 0 1 7-7z';
    shape(g, bubble, down(g, 7, 42, 255, 175));
    shape(g, 'M21 10.500c1.200 6.500 3.500 8.800 10 10-6.500 1.200-8.800 3.500-10 10-1.200-6.500-3.500-8.800-10-10 6.500-1.200 8.800-3.500 10-10z', '#000');
    shape(g, 'M34 10.500c.6 3 1.500 3.900 4.500 4.500-3 .6-3.900 1.500-4.500 4.500-.6-3-1.500-3.900-4.500-4.500 3-.6 3.900-1.500 4.500-4.500z', '#000');
  },
  // City map with a river, a route and a pin.
  maps(g) {
    back(g, 85, 85);
    for (const [x, y, w, h] of [[0, 0, 13, 15], [17, 0, 31, 9], [0, 19, 13, 29], [17, 34, 13, 14], [34, 29, 14, 19]]) { g.fillStyle = grey(45); g.fillRect(x, y, w, h); }
    line(g, [-2, 45, 15, 32, 15, 17, 50, 7], 2.2, grey(150));
    g.setLineDash([0.1, 5]); line(g, [8, 40, 15, 34, 32, 34, 32, 30], 3.2, '#fff'); g.setLineDash([]);
    const pin = 'M29 36C21 26.500 18 21.500 18 16.500a11 11 0 0 1 22 0c0 5-3 10-11 19.500z';
    g.lineWidth = 3.4; g.strokeStyle = '#000'; g.stroke(new Path2D(pin));
    shape(g, pin, down(g, 5, 36, 255, 170));
    disc(g, 29, 16.5, 4.4, '#000');
  },
  // Studio microphone in front of a sound wave.
  record(g) {
    back(g, 60, 20);
    [7, 13, 9].forEach((h, i) => { for (const s of [-1, 1]) line(g, [24 + s * (21 - i * 3.6), 21 - h / 2, 24 + s * (21 - i * 3.6), 21 + h / 2], 1.9, grey(150)); });
    g.beginPath(); g.arc(24, 22, 12, 0.15, Math.PI - 0.15); g.lineWidth = 2.6; g.strokeStyle = '#fff'; g.lineCap = 'round'; g.stroke();
    line(g, [24, 34, 24, 41], 2.6, '#fff'); line(g, [17, 42, 31, 42], 3, '#fff');
    box(g, 16, 4, 16, 27, 8, '#000');
    box(g, 17, 5, 14, 25, 7, down(g, 5, 30, 255, 170));
    for (const y of [10, 13.5, 17]) line(g, [20.5, y, 27.500, y], 1.4, grey(70));
    g.fillStyle = grey(70); g.fillRect(17, 21, 14, 1.6);
  },
  // Two overlapping cards: A and ñ.
  translate(g) {
    back(g, 90, 35);
    box(g, 21, 18, 23, 24, 5, grey(135));
    text(g, 'ñ', 34, 30, 19, '#000');
    box(g, 3, 4, 27, 27, 6, '#000');
    box(g, 4.5, 5.5, 24, 24, 5, down(g, 5, 30, 255, 200));
    text(g, 'A', 16.5, 18.5, 19, '#000');
  },
  // Sun rising over a short list.
  briefing(g) {
    back(g, 120, 45);
    for (let i = 1; i < 8; i++) { const a = Math.PI + i * Math.PI / 8; line(g, [24 + 15 * Math.cos(a), 23 + 15 * Math.sin(a), 24 + 18.5 * Math.cos(a), 23 + 18.5 * Math.sin(a)], 2.2, '#fff'); }
    g.beginPath(); g.arc(24, 23, 11, Math.PI, 0); g.closePath(); g.fillStyle = '#fff'; g.fill();
    box(g, 4, 25, 40, 19, 4, '#000');
    box(g, 5.5, 26.5, 37, 16.5, 3, down(g, 26, 43, 255, 190));
    for (const [y, w] of [[31, 27], [35, 21], [39, 25]]) line(g, [10, y, 10 + w, y], 1.6, '#000');
  },
};

// Paint one icon centred at (cx, cy). The selected one is bigger, full brightness, with a bright rim.
export function paintIcon(g: G, id: AppId, cx: number, cy: number, selected: boolean, live: Live) {
  const size = selected ? 56 : 46;
  g.save();
  g.translate(cx - size / 2, cy - size / 2);
  rr(g, 0, 0, size, size, size * 0.25);
  g.clip();
  g.save();
  g.scale(size / 48, size / 48);
  ART[id](g, live);
  g.restore();
  if (!selected) { g.fillStyle = 'rgba(0,0,0,0.32)'; g.fillRect(0, 0, size, size); }
  g.restore();
  if (selected) {
    g.save();
    // black gap, then the rim, so it reads even around a bright icon
    rr(g, cx - size / 2 + 2.5, cy - size / 2 + 2.5, size - 5, size - 5, size * 0.21); g.lineWidth = 2; g.strokeStyle = '#000'; g.stroke();
    rr(g, cx - size / 2 + 1, cy - size / 2 + 1, size - 2, size - 2, size * 0.24); g.lineWidth = 2; g.strokeStyle = '#fff'; g.stroke();
    g.restore();
  }
}
