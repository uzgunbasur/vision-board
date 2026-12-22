// Panolar ve görseller bu tarayıcının IndexedDB'sinde durur; sunucu yok.
const err = (status, message) => Object.assign(new Error(message), { status });
const randomId = n => Array.from(crypto.getRandomValues(new Uint8Array(n)), b => b.toString(16).padStart(2, '0')).join('');

/* ---------- veritabanı ---------- */
const opening = new Promise((ok, no) => {
  const r = indexedDB.open('vision-board', 1);
  r.onupgradeneeded = () => {
    r.result.createObjectStore('boards', { keyPath: 'id' });
    r.result.createObjectStore('shared', { keyPath: 'id' });
    r.result.createObjectStore('images', { keyPath: 'src' });
  };
  r.onsuccess = () => ok(r.result);
  r.onerror = () => no(err(500, 'Tarayıcı kayda izin vermiyor. Gizli sekmedeysen normal sekmede aç'));
});
opening.catch(() => {});
async function tx(name, mode, work) {
  const db = await opening;
  return new Promise((ok, no) => {
    const t = db.transaction(name, mode);
    let out;
    work(t.objectStore(name), v => { out = v; }, t);
    t.oncomplete = () => ok(out);
    t.onabort = () => no(t.appError || err(500, t.error?.name === 'QuotaExceededError' ? 'Tarayıcıda yer kalmadı' : 'Kaydedilemedi'));
  });
}
const getOne = (name, k) => tx(name, 'readonly', (s, set) => { s.get(k).onsuccess = e => set(e.target.result); });
const getAll = name => tx(name, 'readonly', (s, set) => { s.getAll().onsuccess = e => set(e.target.result); });
const put = (name, v) => tx(name, 'readwrite', s => s.put(v));
const del = (name, k) => tx(name, 'readwrite', s => s.delete(k));

/* ---------- panolar ---------- */
const newest = list => list.sort((a, b) => b.updated - a.updated);
export const listBoards = async () => newest(await getAll('boards'));
export const listShared = async () => newest(await getAll('shared'));
export const deleteBoard = id => del('boards', id);
export const forgetShared = id => del('shared', id);
export const rememberShared = b => put('shared', { ...b, updated: Date.now() });
export async function getBoard(id) {
  const b = await getOne('boards', id);
  if (!b) throw err(404, 'Bu pano bu tarayıcıda yok');
  return b;
}
export async function createBoard(owner, title) {
  const b = { id: randomId(8), owner, title, items: [], rev: 1, updated: Date.now() };
  await put('boards', b);
  navigator.storage?.persist?.().catch(() => {});
  return b;
}
export const putBoard = (id, { title, items, rev }) => tx('boards', 'readwrite', (s, set, t) => {
  s.get(id).onsuccess = e => {
    const b = e.target.result;
    if (!b || b.rev !== rev) { t.appError = b ? err(409, 'Pano başka bir sekmede değişmiş') : err(404, 'Bu pano silinmiş'); t.abort(); return; }
    s.put({ ...b, title, items, rev: rev + 1, updated: Date.now() });
    set({ rev: rev + 1 });
  };
});

/* ---------- görseller ---------- */
const urls = new Map(); // src -> blob adresi
export const imageUrl = i => urls.get(i.src) || '';
export async function saveImage(blob) {
  const src = randomId(12);
  await put('images', { src, blob, at: Date.now() });
  urls.set(src, URL.createObjectURL(blob));
  return src;
}
const getBlob = async url => {
  const r = await fetch(url, { referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(20000) });
  const b = r.ok && await r.blob();
  if (!b || !b.type.startsWith('image/') || b.type.includes('svg')) throw err(502, 'Görsel alınamadı, başka birini dene');
  return b;
};
export const loadImages = items => Promise.all(items.map(async i => {
  if (i.type !== 'photo' || urls.has(i.src)) return;
  try {
    const saved = await getOne('images', i.src).catch(() => null);
    const blob = saved?.blob || (i.url && await getBlob(i.url));
    if (blob) urls.set(i.src, URL.createObjectURL(blob));
  } catch { /* boş çerçeve görünür */ }
}));
// Aramadaki görseli getir; büyük hali olmazsa küçüğünü kullan
export async function fetchHit(hit) {
  for (const url of [hit.full, hit.thumb]) {
    try { return { blob: await getBlob(url), url }; } catch { /* sıradaki */ }
  }
  throw err(502, 'Görsel alınamadı, başka birini dene');
}
// Başka siteden gelen resmin adresi paylaşım bağlantısında kullanılabilir mi?
export const sharable = url => {
  try { const u = new URL(url); return u.protocol === 'https:' && !u.username && url.length < 1000 && (!u.search || u.hostname.endsWith('.gstatic.com')); } catch { return false; }
};
export const reachable = async url => sharable(url) && getBlob(url).then(() => true, () => false);
// Hiçbir panoda kullanılmayan, bir günden eski görselleri sil
export async function cleanup() {
  const used = new Set((await getAll('boards')).flatMap(b => b.items.map(i => i.src)));
  await tx('images', 'readwrite', s => {
    s.openCursor().onsuccess = e => {
      const c = e.target.result; if (!c) return;
      if (!used.has(c.value.src) && Date.now() - c.value.at > 864e5) c.delete();
      c.continue();
    };
  });
}

/* ---------- arama ---------- */
const wait = ms => new Promise(r => setTimeout(r, ms));
const resting = new Map(); // sınır koyan site -> tekrar sorulabilecek an
async function api(url, params) {
  const host = new URL(url).host;
  if (Date.now() < (resting.get(host) || 0)) throw err(429, 'Sınır doldu');
  const r = await fetch(url + '?' + new URLSearchParams(params), { signal: AbortSignal.timeout(12000) });
  if (r.status === 429) resting.set(host, Date.now() + Math.max(60, Number(r.headers.get('retry-after')) || 0) * 1000);
  if (!r.ok) throw err(r.status, 'HTTP ' + r.status);
  return r.json();
}
async function commons(q, page, tries = 2) {
  const j = await api('https://commons.wikimedia.org/w/api.php', {
    origin: '*', action: 'query', format: 'json', formatversion: 2, generator: 'search', gsrsearch: q + ' filetype:bitmap',
    gsrnamespace: 6, gsrlimit: 40, gsroffset: page * 40, prop: 'imageinfo', iiprop: 'url|size|mime', iiurlwidth: 330,
  });
  if (j.error) { // sunucu yoğun
    if (tries <= 1) throw err(503, j.error.code);
    await wait(2000);
    return commons(q, page, tries - 1);
  }
  return (j.query?.pages || []).sort((a, b) => a.index - b.index).filter(p => /jpeg|png|webp/.test(p.imageinfo?.[0]?.mime) && p.imageinfo[0].thumburl).map(p => {
    const i = p.imageinfo[0];
    return { full: i.width > 1280 ? i.thumburl.replace('/330px-', '/1280px-') : i.url, thumb: i.thumburl, ar: i.width / i.height, title: p.title.replace(/^File:|\.\w+$/g, '') };
  });
}
async function openverse(q) { // anonim kullanım günde 10 arama, o yüzden yedek
  const j = await api('https://api.openverse.org/v1/images/', { q, page_size: 20 });
  return j.results.map(x => ({ full: x.url, thumb: x.thumbnail, ar: x.width && x.height ? x.width / x.height : null, title: x.title }));
}
// Türkçe kelimenin İngilizcesini Vikipedi'den bul: köpek -> dog
async function english(q) {
  try {
    const j = await api('https://tr.wikipedia.org/w/api.php', { origin: '*', action: 'query', format: 'json', formatversion: 2, titles: q, redirects: 1, prop: 'langlinks', lllang: 'en' });
    const t = j.query?.pages?.[0]?.langlinks?.[0]?.title?.replace(/ \(.*\)$/, '');
    return t && t.toLowerCase() !== q.toLowerCase() ? t : null;
  } catch { return null; }
}
const cache = new Map();
export async function search(q, page) {
  const k = page + '|' + q.toLocaleLowerCase('tr');
  if (cache.has(k)) return cache.get(k);
  // tek istekle başla, az sonuç çıkarsa İngilizcesini, o da olmazsa yedek kaynağı dene
  let failed = false, en = null;
  const safe = p => p.catch(() => { failed = true; return []; });
  let found = await safe(commons(q, page));
  if (found.length < 15 && !failed && (en = await english(q))) found.push(...await safe(commons(en, page)));
  if (!found.length && !page) found = await openverse(en || q).catch(() => []);
  if (!found.length && failed) throw err(503, 'Ücretsiz arama sınırı doldu. Birkaç dakika sonra dene ya da Pinterest’e bak');
  const seen = new Set();
  found = found.filter(x => /^https:/.test(x.full) && /^https:/.test(x.thumb) && !seen.has(x.full) && seen.add(x.full));
  if (!failed) cache.set(k, found);
  return found;
}

/* ---------- paylaşım bağlantısı: pano adresin içinde taşınır ---------- */
const pipe = (bytes, stream) => new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer();
const round = (v, k) => Math.round(v * k) / k;
export async function encodeBoard(b) {
  const items = b.items.filter(i => i.type === 'note' || i.url).map(({ src, id, ...i }) => ({
    ...i, x: round(i.x, 1), y: round(i.y, 1), w: round(i.w, 1), r: round(i.r, 10), ...(i.ar && { ar: round(i.ar, 1000) }),
  }));
  const text = JSON.stringify({ id: b.id, owner: b.owner, title: b.title, items });
  const bytes = new Uint8Array(await pipe(new TextEncoder().encode(text), new CompressionStream('deflate-raw')));
  let s = '';
  for (const c of bytes) s += String.fromCharCode(c);
  return btoa(s).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}
const str = (v, max) => (typeof v === 'string' ? v : '').slice(0, max);
const num = (v, min, max, d) => (Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : d);
export async function decodeBoard(data) {
  try {
    const bytes = Uint8Array.from(atob(data.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0));
    const j = JSON.parse(new TextDecoder().decode(await pipe(bytes, new DecompressionStream('deflate-raw'))));
    // bağlantı dışarıdan gelir, her alan denetlenir
    const items = j.items.slice(0, 200).map((i, n) => {
      const base = { id: 's' + n, x: num(i.x, -2000, 3000, 100), y: num(i.y, -2000, 3000, 100), w: num(i.w, 60, 1600, 240), r: num(i.r, -180, 180, 0) };
      if (i.type === 'note') return { ...base, type: 'note', h: num(i.h, 60, 1100, 200), text: str(i.text, 1000), color: num(i.color, 0, 5, 0) | 0 };
      if (i.type === 'photo' && /^https:\/\//.test(i.url)) {
        const url = str(i.url, 2000);
        return { ...base, type: 'photo', src: 'url:' + url, url, ar: num(i.ar, 0.1, 10, 1), cap: str(i.cap, 200), pin: num(i.pin, 0, 5, 0) | 0 };
      }
      return null;
    }).filter(Boolean);
    return { id: str(j.id, 40) || 'x', owner: str(j.owner, 30), title: str(j.title, 60), items, rev: 0 };
  } catch { throw err(400, 'Bu bağlantı bozuk ya da eksik kopyalanmış'); }
}
