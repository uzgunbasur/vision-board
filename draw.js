import { imageUrl } from './store.js';
// Pano ölçüleri, metin yerleşimi ve canvas çizimi. Ekran ve dışa aktarma aynı hesapları kullanır.
export const W = 1600, H = 1090, FRAME = 28;
export const PAD = 11;
export const NOTE_PAD = 20;
export const PINS = ['#c62f26', '#e2a91c', '#2f6fc4', '#3b8f4e', '#f1efe9', '#2b2b2e'];
export const NOTES = ['#fbe58a', '#f8c3cf', '#b9dcf2', '#c9e5b3', '#fdfcf7', '#d9b88c'];
export const GRID_NOTE = 4; // kareli kağıt
export const CAP_FONT = '"Playpen Sans", "Segoe Print", cursive';
export const NOTE_FONT = '"Caveat", "Segoe Print", cursive';
const INK = '#22262b';

const mctx = document.createElement('canvas').getContext('2d');

export function wrap(text, font, maxW) {
  mctx.font = font;
  const fits = s => mctx.measureText(s).width <= maxW;
  const out = [];
  for (const para of text.split('\n')) {
    let line = '';
    for (let word of para.split(/ +/)) {
      if (fits(line ? line + ' ' + word : word)) { line = line ? line + ' ' + word : word; continue; }
      if (line) { out.push(line); line = ''; }
      while (word && !fits(word)) {
        let n = 1;
        while (n < word.length && fits(word.slice(0, n + 1))) n++;
        if (n >= word.length) break;
        out.push(word.slice(0, n)); word = word.slice(n);
      }
      line = word;
    }
    out.push(line);
  }
  return out;
}

export function photoLayout(i) {
  const size = Math.max(15, Math.min(34, i.w * 0.085));
  const lh = Math.round(size * 1.25);
  const iw = i.w - PAD * 2, ih = iw / i.ar;
  const lines = wrap(i.cap || '', `500 ${size}px ${CAP_FONT}`, iw - 8);
  return { size, lh, iw, ih, lines, h: PAD + ih + 8 + lines.length * lh + 12 };
}

export function noteLayout(i) {
  const mw = i.w - NOTE_PAD * 2, mh = i.h - NOTE_PAD * 2;
  let size = 58, lines, lh;
  for (; ; size -= 2) {
    lh = Math.round(size * 1.05);
    lines = wrap(i.text || '', `600 ${size}px ${NOTE_FONT}`, mw);
    const broken = lines.length > 1 && (i.text.split(/\s+/).some(w => mctx.measureText(w).width > mw));
    if (size <= 16 || (lines.length * lh <= mh && !broken)) break;
  }
  return { size, lh, lines, h: i.h };
}

export const layout = i => (i.type === 'photo' ? photoLayout(i) : noteLayout(i));

/* ---------- mantar ve çerçeve ---------- */

function rng(seed) {
  return () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

const backs = new Map();
export function background(scale) {
  if (backs.has(scale)) return backs.get(scale);
  const c = document.createElement('canvas');
  c.width = Math.round(W * scale); c.height = Math.round(H * scale);
  const g = c.getContext('2d'), rand = rng(2027);
  g.scale(scale, scale);
  g.fillStyle = '#c4924f'; g.fillRect(0, 0, W, H);
  const tones = ['#d3a463', '#c99654', '#dcb274', '#b98443', '#cf9d5a', '#e3bd83', '#c08c49', '#a87338'];
  for (let n = 0; n < 11000; n++) {
    const x = rand() * W, y = rand() * H, r = 4 + rand() * 9, k = 5 + (rand() * 3 | 0), a0 = rand() * 6.28;
    g.fillStyle = tones[Math.min(7, rand() * 8.0 | 0)];
    g.beginPath();
    for (let j = 0; j < k; j++) {
      const a = a0 + j / k * 6.283, rr = r * (0.55 + rand() * 0.6);
      g.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr);
    }
    g.fill();
  }
  g.fillStyle = 'rgba(96,58,20,.55)';
  for (let n = 0; n < 1500; n++) g.fillRect(rand() * W, rand() * H, 1 + rand() * 2.2, 1 + rand() * 1.6);

  // çerçevenin mantara düşen gölgesi
  for (const [x0, y0, x1, y1, rect] of [
    [0, FRAME, 0, FRAME + 22, [0, FRAME, W, 22]], [FRAME, 0, FRAME + 16, 0, [FRAME, 0, 16, H]],
    [W - FRAME, 0, W - FRAME - 8, 0, [W - FRAME - 8, 0, 8, H]], [0, H - FRAME, 0, H - FRAME - 6, [0, H - FRAME - 6, W, 6]],
  ]) {
    const s = g.createLinearGradient(x0, y0, x1, y1);
    s.addColorStop(0, 'rgba(60,32,8,.5)'); s.addColorStop(1, 'rgba(60,32,8,0)');
    g.fillStyle = s; g.fillRect(...rect);
  }
  const F = FRAME, sides = [
    [[0, 0], [W, 0], [W - F, F], [F, F], '#dba765', 0], [[0, H], [W, H], [W - F, H - F], [F, H - F], '#bb8240', 0],
    [[0, 0], [F, F], [F, H - F], [0, H], '#cf9852', 1], [[W, 0], [W - F, F], [W - F, H - F], [W, H], '#c58d49', 1],
  ];
  for (const [a, b, d, e, col, vertical] of sides) {
    g.save();
    g.beginPath(); for (const p of [a, b, d, e]) g.lineTo(...p); g.closePath();
    g.fillStyle = col; g.fill(); g.clip();
    for (let n = 0; n < 60; n++) {
      g.strokeStyle = rand() < .5 ? 'rgba(110,66,22,.16)' : 'rgba(255,226,176,.2)';
      g.lineWidth = .6 + rand();
      const o = rand() * F, far = rand() < .5, s = rand() * (vertical ? H : W), len = 120 + rand() * 500, wob = rand() * 3 - 1.5;
      g.beginPath();
      if (vertical) { const x = far ? W - o : o; g.moveTo(x, s); g.quadraticCurveTo(x + wob, s + len / 2, x, s + len); }
      else { const y = far ? H - o : o; g.moveTo(s, y); g.quadraticCurveTo(s + len / 2, y + wob, s + len, y); }
      g.stroke();
    }
    g.restore();
  }
  g.strokeStyle = 'rgba(80,44,12,.55)'; g.lineWidth = 1.5;
  g.strokeRect(F, F, W - 2 * F, H - 2 * F); g.strokeRect(.75, .75, W - 1.5, H - 1.5);
  g.beginPath();
  for (const [x, y, dx, dy] of [[0, 0, F, F], [W, 0, -F, F], [0, H, F, -F], [W, H, -F, -F]]) { g.moveTo(x, y); g.lineTo(x + dx, y + dy); }
  g.stroke();
  backs.set(scale, c);
  return c;
}

/* ---------- pano çizimi ---------- */

const imgs = new Map();
function loadImage(i) {
  const url = imageUrl(i);
  if (!url) return null;
  if (!imgs.has(url)) {
    imgs.set(url, new Promise((ok, no) => {
      const im = new Image();
      im.onload = () => ok(im); im.onerror = () => { imgs.delete(url); no(new Error('Görsel yüklenemedi')); };
      im.src = url;
    }));
  }
  return imgs.get(url);
}

export async function fontsReady() {
  const tr = 'aAğĞşŞıİçÇöÖüÜ';
  await Promise.race([
    Promise.allSettled([document.fonts.load('500 20px "Playpen Sans"', tr), document.fonts.load('600 20px "Caveat"', tr)]),
    new Promise(r => setTimeout(r, 4000)),
  ]);
}

export async function drawBoard(canvas, items, scale) {
  const loaded = await Promise.all(items.map(i => (i.type === 'photo' ? loadImage(i)?.catch(() => null) : null)));
  const back = background(scale);
  canvas.width = back.width; canvas.height = back.height;
  const g = canvas.getContext('2d');
  g.imageSmoothingQuality = 'high';
  g.drawImage(back, 0, 0);
  const shadow = (color, blur, y) => { g.shadowColor = color; g.shadowBlur = blur * scale; g.shadowOffsetY = y * scale; };
  items.forEach((i, n) => {
    const L = layout(i);
    g.setTransform(scale, 0, 0, scale, 0, 0);
    // dönme noktası raptiyenin olduğu üst orta
    g.translate(i.x + i.w / 2, i.y + 10); g.rotate(i.r * Math.PI / 180); g.translate(-i.w / 2, -10);
    shadow('rgba(50,28,8,.45)', 12, 5);
    g.fillStyle = i.type === 'photo' ? '#fdfdfb' : NOTES[i.color];
    g.fillRect(0, 0, i.w, L.h);
    shadow('transparent', 0, 0);
    g.textBaseline = 'middle'; g.textAlign = 'center'; g.fillStyle = INK;
    if (i.type === 'photo') {
      if (loaded[n]) g.drawImage(loaded[n], PAD, PAD, L.iw, L.ih);
      else { g.fillStyle = '#dfe3e4'; g.fillRect(PAD, PAD, L.iw, L.ih); g.fillStyle = INK; }
      g.font = `500 ${L.size}px ${CAP_FONT}`;
      L.lines.forEach((t, k) => g.fillText(t, i.w / 2, PAD + L.ih + 8 + (k + .5) * L.lh));
      // raptiye
      const p = g.createRadialGradient(i.w / 2 - 4, 1, 1, i.w / 2, 5, 12);
      p.addColorStop(0, '#fff'); p.addColorStop(.28, PINS[i.pin]); p.addColorStop(1, PINS[i.pin]);
      shadow('rgba(30,15,0,.55)', 5, 4);
      g.fillStyle = p; g.beginPath(); g.arc(i.w / 2, 5, 11, 0, 7); g.fill();
      shadow('transparent', 0, 0);
    } else {
      if (i.color === GRID_NOTE) {
        g.fillStyle = 'rgba(70,120,170,.2)';
        for (let x = 22; x < i.w; x += 22) g.fillRect(x, 0, 1, L.h);
        for (let y = 22; y < L.h; y += 22) g.fillRect(0, y, i.w, 1);
        g.fillStyle = INK;
      }
      g.save();
      g.beginPath(); g.rect(0, 0, i.w, L.h); g.clip();
      g.font = `600 ${L.size}px ${NOTE_FONT}`;
      const top = Math.max(NOTE_PAD, (L.h - L.lines.length * L.lh) / 2);
      L.lines.forEach((t, k) => g.fillText(t, i.w / 2, top + (k + .5) * L.lh));
      g.restore();
      g.fillStyle = 'rgba(245,240,222,.72)';
      g.fillRect(i.w / 2 - 42, -13, 84, 26);
    }
  });
  g.setTransform(1, 0, 0, 1, 0, 0);
}
