// Vision Board sunucusu. Bağımlılık yok: `node server.js`
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import dns from 'node:dns';
import net from 'node:net';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(ROOT, 'public');
const DATA = process.env.DATA_DIR || path.join(ROOT, 'veri');
const BOARDS = path.join(DATA, 'panolar');
const IMAGES = path.join(DATA, 'gorseller');
const PORT = Number(process.env.PORT) || 4870;
const HOST = process.env.HOST || '127.0.0.1';
const MAX_IMAGE = 15 * 1024 * 1024;
const UA = 'VisionBoard/1.0';

fs.mkdirSync(BOARDS, { recursive: true });
fs.mkdirSync(IMAGES, { recursive: true });

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

/* ---------- panolar ---------- */

const boards = new Map();
for (const f of fs.readdirSync(BOARDS)) {
  if (!f.endsWith('.json')) continue;
  try {
    const b = JSON.parse(fs.readFileSync(path.join(BOARDS, f), 'utf8'));
    boards.set(b.id, b);
  } catch (e) { console.error('Pano okunamadı:', f, e.message); }
}

function saveBoard(b) {
  const file = path.join(BOARDS, b.id + '.json');
  fs.writeFileSync(file + '.tmp', JSON.stringify(b));
  fs.renameSync(file + '.tmp', file);
}

// Hiçbir panoda kullanılmayan, bir günden eski görselleri temizle
{
  const used = new Set([...boards.values()].flatMap(b => b.items.map(i => i.src)));
  for (const f of fs.readdirSync(IMAGES)) {
    const p = path.join(IMAGES, f);
    if (!used.has(f) && Date.now() - fs.statSync(p).mtimeMs > 864e5) fs.unlinkSync(p);
  }
}

const publicBoard = ({ key, ...rest }) => rest;
const str = (v, max) => (typeof v === 'string' ? v : '').slice(0, max);
const num = (v, min, max, def) => (Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : def);
const id = n => crypto.randomBytes(n).toString('base64url');

function cleanItem(i) {
  if (!i || typeof i !== 'object') return null;
  const base = {
    id: str(i.id, 24), x: num(i.x, -2000, 3000, 100), y: num(i.y, -2000, 3000, 100),
    w: num(i.w, 60, 1600, 240), r: num(i.r, -180, 180, 0),
  };
  if (!base.id) return null;
  if (i.type === 'photo') {
    if (!/^[a-f0-9]{24}\.(webp|jpg|png)$/.test(i.src)) return null;
    return { ...base, type: 'photo', src: i.src, ar: num(i.ar, 0.1, 10, 1), cap: str(i.cap, 200), pin: num(i.pin, 0, 5, 0) | 0 };
  }
  if (i.type === 'note') {
    return { ...base, type: 'note', h: num(i.h, 60, 1100, 200), text: str(i.text, 1000), color: num(i.color, 0, 5, 0) | 0 };
  }
  return null;
}

function ownBoard(req, boardId) {
  const b = boards.get(boardId);
  if (!b) throw new HttpError(404, 'Pano bulunamadı');
  const a = crypto.createHash('sha256').update(String(req.headers['x-key'] || '')).digest();
  const k = crypto.createHash('sha256').update(b.key).digest();
  if (!crypto.timingSafeEqual(a, k)) throw new HttpError(403, 'Bu panoyu sadece sahibi düzenleyebilir');
  return b;
}

/* ---------- görsel arama ---------- */

// Resmi API'ler. Openverse ve Wikimedia anahtarsız çalışır; Pexels ve Brave için anahtarlar.json doldurulur.
let keys = {};
try { keys = JSON.parse(fs.readFileSync(path.join(ROOT, 'anahtarlar.json'), 'utf8')); }
catch (e) { if (e.code !== 'ENOENT') console.error('anahtarlar.json okunamadı:', e.message); }
const PEXELS = process.env.PEXELS_KEY || keys.pexels, BRAVE = process.env.BRAVE_KEY || keys.brave;

async function getJson(url, params, headers = {}) {
  const r = await fetch(url + '?' + new URLSearchParams(params), { headers: { 'user-agent': UA, ...headers }, signal: AbortSignal.timeout(12000) });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}

async function searchBrave(q, page) {
  if (page) return []; // tek sayfa verir
  const j = await getJson('https://api.search.brave.com/res/v1/images/search', { q, count: 100, country: 'TR', search_lang: 'tr', safesearch: 'strict' }, { 'x-subscription-token': BRAVE });
  return j.results.map(x => ({ full: x.properties?.url, thumb: x.thumbnail?.src, w: x.properties?.width, h: x.properties?.height, title: x.title }));
}

async function searchPexels(q, page) {
  const j = await getJson('https://api.pexels.com/v1/search', { query: q, per_page: 40, page: page + 1, locale: 'tr-TR' }, { authorization: PEXELS });
  return j.photos.map(x => ({ full: x.src.large2x, thumb: x.src.medium, w: x.width, h: x.height, title: x.alt }));
}

async function searchOpenverse(q, page) {
  const j = await getJson('https://api.openverse.org/v1/images/', { q, page_size: 20, page: page + 1 });
  return j.results.map(x => ({ full: x.url, thumb: x.thumbnail, w: x.width, h: x.height, title: x.title }));
}

async function searchWikimedia(q, page, again = true) {
  const j = await getJson('https://commons.wikimedia.org/w/api.php', {
    action: 'query', format: 'json', formatversion: 2, generator: 'search', gsrsearch: q + ' filetype:bitmap', gsrnamespace: 6,
    gsrlimit: 30, gsroffset: page * 30, prop: 'imageinfo', iiprop: 'url|size|mime', iiurlwidth: 330,
  });
  if (j.error) { // sunucu yoğunsa bir kez daha dene
    if (!again) throw new Error(j.error.code);
    await new Promise(ok => setTimeout(ok, 1200));
    return searchWikimedia(q, page, false);
  }
  return (j.query?.pages || []).sort((a, b) => a.index - b.index).filter(p => /jpeg|png|webp/.test(p.imageinfo?.[0]?.mime)).map(p => {
    const i = p.imageinfo[0];
    return { full: i.width > 1280 ? i.thumburl.replace('/330px-', '/1280px-') : i.url, thumb: i.thumburl, w: i.width, h: i.height, title: p.title.replace(/^File:|\.\w+$/g, '') };
  });
}

const searchCache = new Map(); // sorgu -> sonuçlar
const picks = new Map();       // sonuç kimliği -> adresler (istemci sunucuya serbest URL indirtemesin diye)
const remember = (map, k, v, max) => { map.set(k, v); if (map.size > max) map.delete(map.keys().next().value); };

async function search(q, page) {
  const ck = page + '|' + q.toLocaleLowerCase('tr');
  const hit = searchCache.get(ck);
  if (hit && Date.now() - hit.at < 864e5) return hit.results;
  const sources = [BRAVE && searchBrave, PEXELS && searchPexels, searchWikimedia, searchOpenverse].filter(Boolean);
  const settled = await Promise.allSettled(sources.map(f => f(q, page)));
  settled.forEach((r, n) => r.status === 'rejected' && console.error(sources[n].name, r.reason.message));
  if (settled.every(r => r.status === 'rejected')) throw new HttpError(502, 'Arama sınırı doldu. Bir iki dakika sonra dene, ya da görseli kendin yapıştır');
  const lists = settled.map(r => (r.value || []).filter(x => /^https?:/.test(x.full) && /^https:/.test(x.thumb)));
  const found = [], seen = new Set();
  // kaynakları sırayla harmanla; Brave varsa onun sonuçları önce gelsin
  if (BRAVE) found.push(...lists.shift());
  for (let n = 0; lists.some(l => n < l.length); n++) for (const l of lists) if (l[n]) found.push(l[n]);
  const results = found.filter(x => !seen.has(x.full) && seen.add(x.full)).map(x => {
    const pid = id(9);
    remember(picks, pid, { full: x.full, thumb: x.thumb }, 20000);
    return { id: pid, thumb: x.thumb, ar: x.w > 0 && x.h > 0 ? x.w / x.h : null, title: str(x.title, 120) };
  });
  if (settled.every(r => r.status === 'fulfilled')) remember(searchCache, ck, { at: Date.now(), results }, 500);
  return results;
}

/* ---------- dışarıdan görsel indirme (iç ağ adresleri engelli) ---------- */

const blocked = new net.BlockList();
for (const [a, p] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]]) blocked.addSubnet(a, p, 'ipv4');
for (const [a, p] of [['::', 127], ['64:ff9b::', 96], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]]) blocked.addSubnet(a, p, 'ipv6');
const isBlocked = (addr, fam) => (fam === 6 && /^::ffff:/i.test(addr)) || blocked.check(addr, fam === 6 ? 'ipv6' : 'ipv4');

function safeLookup(host, opts, cb) {
  dns.lookup(host, { ...opts, all: true }, (err, list) => {
    if (err) return cb(err);
    if (!list.length || list.some(a => isBlocked(a.address, a.family))) return cb(new Error('Engelli adres'));
    opts.all ? cb(null, list) : cb(null, list[0].address, list[0].family);
  });
}

function download(url, hops = 0) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    if (!/^https?:$/.test(u.protocol)) return reject(new Error('Geçersiz adres'));
    const ip = u.hostname.replace(/^\[|\]$/g, '');
    if (net.isIP(ip) && isBlocked(ip, net.isIP(ip))) return reject(new Error('Engelli adres'));
    const req = (u.protocol === 'https:' ? https : http).get(u, {
      lookup: safeLookup, signal: AbortSignal.timeout(12000),
      headers: { 'user-agent': UA, accept: 'image/avif,image/webp,image/*;q=0.8' },
    }, res => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        if (hops >= 4) return reject(new Error('Çok fazla yönlendirme'));
        return resolve(new Promise(ok => ok(download(new URL(res.headers.location, u).href, hops + 1))));
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error('HTTP ' + res.statusCode)); }
      const chunks = []; let size = 0;
      res.on('data', c => {
        size += c.length;
        if (size > MAX_IMAGE) return req.destroy(new Error('Görsel çok büyük'));
        chunks.push(c);
      });
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        const type = sniff(buf);
        type ? resolve({ buf, type }) : reject(new Error('Görsel değil'));
      });
      res.on('error', reject);
    });
    req.on('error', reject);
  });
}

function sniff(b) {
  if (b.length < 16) return null;
  if (b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg';
  if (b.readUInt32BE(0) === 0x89504e47) return 'image/png';
  const s = b.toString('latin1', 0, 12);
  if (s.startsWith('RIFF') && s.endsWith('WEBP')) return 'image/webp';
  if (s.startsWith('GIF8')) return 'image/gif';
  if (/ftypavi[fs]/.test(s)) return 'image/avif';
  return null;
}

/* ---------- http ---------- */

function readBody(req, max) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', c => {
      size += c.length;
      if (size > max) { reject(new HttpError(413, 'Dosya çok büyük')); req.resume(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
async function readJson(req) {
  try { return JSON.parse(await readBody(req, 1024 * 1024)) || {}; }
  catch (e) { throw e instanceof HttpError ? e : new HttpError(400, 'Geçersiz istek'); }
}
function send(res, status, body, type = 'application/json; charset=utf-8', extra = {}) {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', ...extra });
  res.end(type.startsWith('application/json') ? JSON.stringify(body) : body);
}

async function api(req, res, url) {
  const [, , name, arg] = url.pathname.split('/');
  const route = `${req.method} ${name}${arg ? '/:id' : ''}`;
  switch (route) {
    case 'GET info': {
      const lan = HOST === '0.0.0.0'
        ? Object.values(os.networkInterfaces()).flat().filter(a => a.family === 'IPv4' && !a.internal && /^(192\.168|10|172\.(1[6-9]|2\d|3[01]))\./.test(a.address))
          .sort((a, b) => b.address.startsWith('192.168.') - a.address.startsWith('192.168.'))[0]?.address : null;
      return send(res, 200, { lan: lan ? `http://${lan}:${PORT}` : null });
    }
    case 'GET search': {
      const q = str(url.searchParams.get('q'), 100).trim();
      if (!q) throw new HttpError(400, 'Aranacak bir şey yaz');
      return send(res, 200, await search(q, num(Number(url.searchParams.get('p')), 0, 5, 0) | 0));
    }
    case 'GET pick/:id': {
      const p = picks.get(arg);
      if (!p) throw new HttpError(404, 'Arama eskimiş, tekrar ara');
      let img;
      try { img = await download(p.full); }
      catch { img = await download(p.thumb).catch(() => { throw new HttpError(502, 'Görsel indirilemedi, başka birini dene'); }); }
      return send(res, 200, img.buf, img.type);
    }
    case 'POST upload': {
      const buf = await readBody(req, MAX_IMAGE);
      const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }[sniff(buf)];
      if (!ext) throw new HttpError(415, 'Bu dosya türü desteklenmiyor');
      const file = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 24) + '.' + ext;
      fs.writeFileSync(path.join(IMAGES, file), buf);
      return send(res, 200, { src: file });
    }
    case 'GET boards':
      return send(res, 200, [...boards.values()].sort((a, b) => b.updated - a.updated).map(publicBoard));
    case 'POST boards': {
      const body = await readJson(req);
      const owner = str(body.owner, 30).trim();
      if (!owner) throw new HttpError(400, 'Adını yaz');
      const b = { id: id(8), key: id(18), owner, title: str(body.title, 60), items: [], rev: 1, updated: Date.now() };
      saveBoard(b); boards.set(b.id, b);
      return send(res, 201, { id: b.id, key: b.key });
    }
    case 'GET boards/:id': {
      const b = boards.get(arg);
      if (!b) throw new HttpError(404, 'Pano bulunamadı');
      return send(res, 200, publicBoard(b));
    }
    case 'PUT boards/:id': {
      const b = ownBoard(req, arg);
      const body = await readJson(req);
      if (body.rev !== b.rev) throw new HttpError(409, 'Pano başka bir cihazda değişmiş');
      if (!Array.isArray(body.items)) throw new HttpError(400, 'Geçersiz pano');
      const next = { ...b, title: str(body.title, 60), items: body.items.slice(0, 200).map(cleanItem).filter(Boolean), rev: b.rev + 1, updated: Date.now() };
      saveBoard(next); boards.set(b.id, next);
      return send(res, 200, { rev: next.rev });
    }
    case 'DELETE boards/:id': {
      const b = ownBoard(req, arg);
      fs.unlinkSync(path.join(BOARDS, b.id + '.json'));
      boards.delete(b.id);
      return send(res, 200, {});
    }
  }
  throw new HttpError(404, 'Bulunamadı');
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.png': 'image/png' };

http.createServer(async (req, res) => {
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('referrer-policy', 'no-referrer');
  res.setHeader('content-security-policy', "default-src 'self'; img-src 'self' blob: data: https://api.openverse.org https://*.wikimedia.org https://images.pexels.com https://imgs.search.brave.com; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; frame-ancestors 'none'; base-uri 'none'");
  try {
    const url = new URL(req.url, 'http://x');
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    if (req.method !== 'GET') throw new HttpError(405, 'Olmaz');
    const img = url.pathname.match(/^\/g\/([a-f0-9]{24}\.(?:webp|jpg|png))$/);
    let file;
    if (img) file = path.join(IMAGES, img[1]);
    else if (/^\/[\w-]+\.(js|css|svg)$/.test(url.pathname)) file = path.join(PUBLIC, url.pathname);
    else if (url.pathname === '/' || /^\/p\/[\w-]+$/.test(url.pathname)) file = path.join(PUBLIC, 'index.html');
    if (!file || !fs.existsSync(file)) throw new HttpError(404, 'Bulunamadı');
    send(res, 200, fs.readFileSync(file), TYPES[path.extname(file)], img ? { 'cache-control': 'public, max-age=31536000, immutable' } : { 'cache-control': 'no-cache' });
  } catch (e) {
    if (!(e instanceof HttpError)) console.error(e);
    if (!res.headersSent) send(res, e.status || 500, { error: e instanceof HttpError ? e.message : 'Bir şeyler ters gitti' });
    else res.end();
  }
}).listen(PORT, HOST, () => console.log(`Vision Board hazır: http://localhost:${PORT}`));
