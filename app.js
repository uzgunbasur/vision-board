import { W, H, FRAME, PINS, NOTES, GRID_NOTE, layout, background, drawBoard, fontsReady } from './draw.js';
import * as db from './store.js';

const $ = s => document.querySelector(s);
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const store = {
  get: (k, d) => { try { return JSON.parse(localStorage.getItem('vb:' + k)) ?? d; } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem('vb:' + k, JSON.stringify(v)); } catch { /* gizli sekme */ } },
};
const nextYear = (d => d.getFullYear() + (d.getMonth() >= 5 ? 1 : 0))(new Date());

let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  if (t.matches(':popover-open')) t.hidePopover();
  t.showPopover();
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.hidePopover(), 3800);
}

for (const y of document.querySelectorAll('.year')) y.append(...String(nextYear).split('').map(c => el('span', { textContent: c })));
for (const d of document.querySelectorAll('dialog')) d.addEventListener('click', e => { if (e.target === d || e.target.closest('[data-close]')) d.close(); });

const [, kind, arg] = location.hash.match(/^#\/([pg])\/([\w-]+)$/) || [];
let beforeLeave = async () => {};
addEventListener('hashchange', async () => { await beforeLeave(); location.reload(); });
(kind ? openEditor(kind, arg) : openHome()).catch(e => {
  $('#editor').hidden = true;
  $('#home').hidden = false;
  if (kind) openHome().catch(() => {});
  toast(e.message);
});

/* ================= ana sayfa ================= */

async function openHome() {
  $('#home').hidden = false;
  $('#owner').value = store.get('owner', '');
  $('#create').onsubmit = async e => {
    e.preventDefault();
    const owner = $('#owner').value.trim();
    if (!owner) return;
    try {
      const b = await db.createBoard(owner, `${nextYear} panom`);
      store.set('owner', owner);
      location.hash = '#/p/' + b.id;
    } catch (err) { toast(err.message); }
  };
  await db.cleanup().catch(() => {});
  const [mine, shared] = await Promise.all([db.listBoards(), db.listShared(), fontsReady()]);
  const fill = (sel, boards, href, button, remove) => {
    $(sel).hidden = !boards.length;
    $(sel + ' .boards').replaceChildren(...boards.map(b => {
      const canvas = el('canvas');
      db.loadImages(b.items).then(() => drawBoard(canvas, b.items, 0.45));
      const card = el('div', { className: 'card' }, el('a', { href: href(b) }, canvas,
        el('strong', { textContent: b.title || 'Başlıksız pano' }), el('small', { textContent: b.owner })));
      card.append(el('button', { textContent: button, ariaLabel: `${b.title}: ${button}`, onclick: () => remove(b, async del => {
        try { await del(b.id); card.remove(); $(sel).hidden = !$(sel + ' .boards').children.length; } catch (err) { toast(err.message); }
      }) }));
      return card;
    }));
  };
  fill('#mine', mine, b => '#/p/' + b.id, 'Sil', (b, go) => {
    $('#delete-yes').onclick = () => { $('#delete-dialog').close(); go(db.deleteBoard); };
    $('#delete-dialog').showModal();
  });
  fill('#others', shared, b => '#/g/' + b.data, 'Kaldır', (b, go) => go(db.forgetShared));
}

/* ================= düzenleyici ================= */

async function openEditor(kind, arg) {
  const editable = kind === 'p', id = arg;
  const first = editable ? await db.getBoard(arg) : await db.decodeBoard(arg);
  $('#editor').hidden = false;
  $('#editor').classList.toggle('view', !editable);
  if (!editable && !await db.getBoard(first.id).catch(() => null)) db.rememberShared({ ...first, data: arg }).catch(() => {});
  await Promise.all([fontsReady(), editable && db.loadImages(first.items)]);
  let board = first, items = first.items;
  const els = new Map();      // parça kimliği -> DOM
  const uploading = new Map(); // parça kimliği -> geçici küçük resim
  let sel = null, editing = null, scale = 1;

  const layer = $('#layer'), stage = $('#stage'), boardEl = $('#board'), tools = $('#tools'), titleEl = $('#title');
  const find = i => items.find(x => x.id === i);

  function setTitle() {
    if (document.activeElement !== titleEl) titleEl.value = editable ? board.title : `${board.title || 'Pano'} (${board.owner})`;
    document.title = `${board.title || 'Vision Board'} · ${board.owner}`;
  }
  titleEl.readOnly = !editable;

  /* ---------- ölçek ---------- */
  function resize() {
    const small = matchMedia('(max-width: 820px)').matches;
    const fit = Math.min(stage.clientWidth / W, stage.clientHeight / H);
    scale = small ? Math.max(fit, Math.min(stage.clientHeight / H, 0.62)) : Math.max(fit, 0.3);
    boardEl.style.width = W * scale + 'px'; boardEl.style.height = H * scale + 'px';
    layer.style.transform = `scale(${scale})`;
    layer.style.setProperty('--inv', 1 / scale);
    placeTools();
  }
  const back = background(1);
  const cork = $('#cork'); cork.width = back.width; cork.height = back.height; cork.getContext('2d').drawImage(back, 0, 0);
  new ResizeObserver(resize).observe(stage);

  /* ---------- çizim ---------- */
  function build(i) {
    const e = el('div', { className: 'item ' + i.type });
    e.dataset.id = i.id;
    const txt = el('div', { className: 'txt' });
    txt.dataset.hint = i.type === 'photo' ? 'yazı ekle' : 'bir şey yaz';
    if (i.type === 'photo') e.append(el('img', { alt: '', draggable: false }), txt, el('div', { className: 'pin' }));
    else e.append(txt, el('div', { className: 'tape' }));
    if (editable) {
      e.tabIndex = 0;
      e.append(el('div', { className: 'handle size', title: 'Boyutlandır' }), el('div', { className: 'handle turn', title: 'Döndür' }));
      e.addEventListener('focus', () => { if (e.matches(':focus-visible')) select(i.id); });
    }
    layer.append(e);
    els.set(i.id, e);
    return e;
  }
  function paint(i) {
    const e = els.get(i.id) || build(i), L = layout(i), txt = e.querySelector('.txt');
    e.style.width = i.w + 'px'; e.style.height = L.h + 'px';
    e.style.transformOrigin = '50% 10px';
    e.style.transform = `translate(${i.x}px, ${i.y}px) rotate(${i.r}deg)`;
    e.style.zIndex = items.indexOf(i);
    txt.style.fontSize = L.size + 'px'; txt.style.lineHeight = L.lh + 'px';
    const value = i.type === 'photo' ? i.cap : i.text;
    if (editing !== i.id) txt.textContent = L.lines.join('\n');
    txt.classList.toggle('hint', !value);
    if (i.type === 'photo') {
      const img = e.querySelector('img'), src = uploading.get(i.id) || db.imageUrl(i);
      if (src && img.getAttribute('src') !== src) img.src = src;
      img.style.width = L.iw + 'px'; img.style.height = L.ih + 'px';
      txt.style.top = 11 + L.ih + 8 + 'px'; txt.style.minHeight = L.lh + 'px';
      e.classList.toggle('loading', uploading.has(i.id));
      e.querySelector('.pin').style.setProperty('--p', PINS[i.pin]);
    } else {
      e.style.backgroundColor = NOTES[i.color];
      e.classList.toggle('grid', i.color === GRID_NOTE);
    }
    e.setAttribute('aria-label', (i.type === 'photo' ? 'Fotoğraf: ' : 'Not: ') + (value || 'yazısız'));
    e.classList.toggle('sel', sel === i.id);
  }
  function render() {
    const alive = new Set(items.map(i => i.id));
    for (const [k, e] of els) if (!alive.has(k)) { e.remove(); els.delete(k); }
    if (sel && !alive.has(sel)) sel = null;
    items.forEach(paint);
    $('#empty').hidden = items.length > 0;
    $('#empty').textContent = editable ? 'Pano bomboş. İstediğin bir şeyi ara, beğendiğin resme tıkla.' : 'Bu pano henüz boş.';
    placeTools();
  }

  /* ---------- kayıt ---------- */
  let dirty = false, saving = false, saveTimer;
  const status = t => { $('#status').textContent = t; };
  function changed() {
    dirty = true; status('Kaydediliyor');
    clearTimeout(saveTimer); saveTimer = setTimeout(save, 500);
  }
  async function save() {
    if (saving || !dirty) return;
    saving = true; dirty = false;
    let retry = 0;
    try {
      const r = await db.putBoard(id, { title: board.title, items: items.filter(i => !uploading.has(i.id)), rev: board.rev });
      board.rev = r.rev;
      if (!dirty) status('Kaydedildi');
    } catch (e) {
      if (e.status === 409) {
        await reload().catch(() => {});
        toast('Pano başka bir sekmede değişmiş, son hali yüklendi');
      } else if (e.status === 0 || e.status >= 500) {
        dirty = true; retry = 4000; status(e.message);
      } else { status('Kaydedilemedi'); toast(e.message); }
    }
    saving = false;
    if (dirty) { clearTimeout(saveTimer); saveTimer = setTimeout(save, retry); }
  }
  beforeLeave = async () => {
    finishEdit();
    if (editable) { while (saving) await new Promise(r => setTimeout(r, 30)); await save(); }
  };
  async function reload() {
    const b = await db.getBoard(id);
    await db.loadImages(b.items);
    if (dirty && b.rev === board.rev) return;
    const pending = items.filter(i => uploading.has(i.id));
    finishEdit(false);
    board = b; items = [...b.items, ...pending]; dirty = false;
    past.length = future.length = 0; histButtons();
    setTitle(); render(); status('');
  }
  async function refresh() {
    if (!editable || document.hidden || dirty || saving || editing || drag) return;
    try {
      const b = await db.getBoard(id);
      if (b.rev > board.rev && !dirty && !saving && !editing && !drag) await reload();
    } catch { /* bir sonraki denemede */ }
  }
  addEventListener('focus', refresh);
  addEventListener('beforeunload', e => { if (dirty || saving || uploading.size) e.preventDefault(); });

  /* ---------- geri al ---------- */
  const past = [], future = [];
  const snap = () => JSON.stringify(items);
  function histButtons() { $('#undo').disabled = !past.length; $('#redo').disabled = !future.length; }
  function remember(s = snap()) { past.push(s); if (past.length > 80) past.shift(); future.length = 0; histButtons(); }
  function travel(from, to) {
    finishEdit();
    if (!from.length) return;
    to.push(snap());
    const done = new Map(items.filter(i => i.src).map(i => [i.id, i.src]));
    // yükleme sürerken alınmış kayıtlarda src boş kalmış olabilir
    items = JSON.parse(from.pop()).map(i => (i.type === 'photo' && !i.src && done.has(i.id) ? { ...i, src: done.get(i.id) } : i))
      .filter(i => i.type !== 'photo' || i.src || uploading.has(i.id));
    histButtons(); render(); changed();
  }
  const undo = () => travel(past, future), redo = () => travel(future, past);

  /* ---------- seçim ve araç çubuğu ---------- */
  function select(i) {
    if (sel === i) return;
    if (editing && editing !== i) finishEdit();
    const old = sel; sel = i;
    for (const k of [old, i]) if (k && find(k)) paint(find(k));
    placeTools(true);
  }
  function placeTools(rebuild) {
    const i = sel && find(sel);
    tools.hidden = !i || !!drag || editing === sel;
    if (tools.hidden) return;
    if (rebuild || tools.dataset.for !== sel) {
      tools.dataset.for = sel;
      const prop = i.type === 'photo' ? 'pin' : 'color', colors = i.type === 'photo' ? PINS : NOTES;
      const names = i.type === 'photo' ? ['Kırmızı', 'Sarı', 'Mavi', 'Yeşil', 'Beyaz', 'Siyah'] : ['Sarı', 'Pembe', 'Mavi', 'Yeşil', 'Kareli', 'Kraft'];
      tools.replaceChildren(...colors.map((c, n) => {
        const b = el('button', { className: 'sw', title: names[n], ariaLabel: `${names[n]} ${i.type === 'photo' ? 'raptiye' : 'kağıt'}`, onclick: () => { const cur = find(sel); if (!cur) return; remember(); cur[prop] = n; paint(cur); changed(); placeTools(true); } });
        b.style.setProperty('--c', c);
        b.ariaPressed = String(i[prop] === n);
        return b;
      }), el('button', { textContent: 'Alta al', onclick: () => restack(sel, false) }),
      el('button', { textContent: 'Kopya', onclick: () => duplicate(sel) }),
      el('button', { textContent: 'Sil', onclick: () => remove(sel) }));
    }
    const box = els.get(i.id).getBoundingClientRect(), bb = boardEl.getBoundingClientRect(), st = stage.getBoundingClientRect();
    const tw = tools.offsetWidth, th = tools.offsetHeight;
    const minX = Math.max(0, st.left - bb.left) + 6, maxX = Math.min(bb.width, st.right - bb.left) - tw - 6;
    let y = box.top - bb.top - th - 16;
    if (y < 6) y = box.bottom - bb.top + 20;
    if (y + th > bb.height - 6) y = 6;
    tools.style.left = clamp(box.left - bb.left + box.width / 2 - tw / 2, minX, Math.max(minX, maxX)) + 'px';
    tools.style.top = y + 'px';
  }
  stage.addEventListener('scroll', () => placeTools());

  function restack(i, top) {
    const it = find(i); if (!it) return;
    remember();
    items = items.filter(x => x !== it);
    top ? items.push(it) : items.unshift(it);
    render(); changed();
  }
  function remove(i) {
    if (!find(i)) return;
    if (editing === i) finishEdit();
    remember();
    items = items.filter(x => x.id !== i);
    render(); changed();
  }
  function duplicate(i) {
    const it = find(i); if (!it || uploading.has(i)) return;
    remember();
    const c = { ...it, id: newId(), x: it.x + 34, y: it.y + 34 };
    items.push(c); render(); select(c.id); changed();
  }

  /* ---------- yazı düzenleme ---------- */
  let editBefore = null;
  function startEdit(i) {
    const it = find(i); if (!it || editing === i) return;
    finishEdit(); select(i);
    editing = i; editBefore = snap();
    const txt = els.get(i).querySelector('.txt');
    txt.textContent = it.type === 'photo' ? it.cap : it.text;
    txt.contentEditable = 'plaintext-only';
    if (txt.contentEditable !== 'plaintext-only') txt.contentEditable = 'true';
    txt.classList.add('editing');
    txt.focus();
    const range = document.createRange(); range.selectNodeContents(txt); range.collapse(false);
    getSelection().removeAllRanges(); getSelection().addRange(range);
    txt.oninput = () => {
      const v = txt.innerText.replace(/\n$/, '');
      if (it.type === 'photo') it.cap = v.slice(0, 200); else it.text = v.slice(0, 1000);
      paint(it); changed();
    };
    txt.onblur = () => finishEdit();
    placeTools();
  }
  function finishEdit(keep = true) {
    if (!editing) return;
    const it = find(editing), txt = els.get(editing)?.querySelector('.txt');
    editing = null;
    if (txt) {
      txt.oninput = txt.onblur = null;
      txt.contentEditable = 'false'; txt.classList.remove('editing'); txt.blur();
    }
    if (keep && editBefore !== snap()) remember(editBefore);
    if (it) paint(it);
    placeTools();
  }

  /* ---------- sürükle, boyutlandır, döndür ---------- */
  let drag = null;
  const world = e => { const b = boardEl.getBoundingClientRect(); return { x: (e.clientX - b.left) / scale, y: (e.clientY - b.top) / scale }; };
  function keepInside(i) {
    i.x = clamp(i.x, FRAME - i.w * 0.5, W - FRAME - i.w * 0.5);
    i.y = clamp(i.y, 8, H - FRAME - 60);
  }
  if (editable) {
    boardEl.addEventListener('pointerdown', e => {
      if (e.button || e.target.closest('#tools')) return;
      const node = e.target.closest('.item');
      if (!node) { finishEdit(); select(null); return; }
      const i = node.dataset.id;
      if (editing === i && e.target.closest('.txt')) return;
      const it = find(i);
      const mode = e.target.matches('.size') ? 'size' : e.target.matches('.turn') ? 'turn' : 'move';
      // dokunmatikte seçili olmayan parça panoyu kaydırır, dokununca seçilir
      const passive = e.pointerType === 'touch' && sel !== i;
      if (!passive) { e.preventDefault(); node.setPointerCapture(e.pointerId); finishEdit(); node.focus({ preventScroll: true }); select(i); }
      const p = world(e);
      drag = { id: i, node, mode, passive, pid: e.pointerId, start: p, sx: e.clientX, sy: e.clientY, orig: { ...it }, before: snap(), moved: false, onText: !!e.target.closest('.txt') };
    });
    boardEl.addEventListener('pointermove', e => {
      if (!drag || e.pointerId !== drag.pid) return;
      if (!drag.moved) {
        if (Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) < 5) return;
        drag.moved = true;
        if (!drag.passive) {
          drag.node.classList.add('moving'); tools.hidden = true;
        }
      }
      if (drag.passive) return;
      const it = find(drag.id), o = drag.orig, p = world(e);
      if (!it) return;
      const dx = p.x - drag.start.x, dy = p.y - drag.start.y;
      if (drag.mode === 'move') {
        it.x = o.x + dx; it.y = o.y + dy; keepInside(it);
      } else if (drag.mode === 'size') {
        const a = -o.r * Math.PI / 180, lx = dx * Math.cos(a) - dy * Math.sin(a), ly = dx * Math.sin(a) + dy * Math.cos(a);
        it.w = clamp(o.w + lx * 2, 100, 1000); it.x = o.x + (o.w - it.w) / 2;
        if (it.type === 'note') it.h = clamp(o.h + ly, 80, 900);
      } else {
        const cx = o.x + o.w / 2, cy = o.y + 10;
        let r = o.r + (Math.atan2(p.y - cy, p.x - cx) - Math.atan2(drag.start.y - cy, drag.start.x - cx)) * 180 / Math.PI;
        r = ((r + 540) % 360) - 180;
        it.r = Math.abs(r) < 1.5 ? 0 : r;
      }
      paint(it);
    });
    const end = e => {
      if (!drag || e.pointerId !== drag.pid) return;
      const d = drag; drag = null;
      d.node.classList.remove('moving');
      if (d.passive) { if (!d.moved && e.type === 'pointerup') select(d.id); return; }
      if (d.moved) {
        remember(d.before);
        if (d.mode === 'move') { const it = find(d.id); if (it) { items = [...items.filter(x => x !== it), it]; } }
        render(); changed();
      } else if (d.mode === 'move' && d.onText && e.type === 'pointerup') startEdit(d.id);
      placeTools();
    };
    boardEl.addEventListener('pointerup', end);
    boardEl.addEventListener('pointercancel', end);
    boardEl.addEventListener('dblclick', e => { const n = e.target.closest('.item'); if (n && !e.target.closest('.handle')) startEdit(n.dataset.id); });

    addEventListener('keydown', e => {
      if (document.querySelector('dialog[open]')) return;
      const typing = e.target.closest?.('input, [contenteditable=true], [contenteditable=plaintext-only]');
      if (e.key === 'Escape') { if (editing) finishEdit(); else select(null); return; }
      if (typing) return;
      const mod = e.ctrlKey || e.metaKey, k = e.key.toLowerCase();
      if (mod && k === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
      if (mod && k === 'y') { e.preventDefault(); redo(); return; }
      const it = sel && find(sel);
      if (!it) return;
      if (mod && k === 'd') { e.preventDefault(); duplicate(sel); return; }
      if (mod) return;
      if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); remove(sel); return; }
      if (e.target.closest?.('button, a')) return;
      if (e.key === 'Enter') { e.preventDefault(); startEdit(sel); return; }
      if (e.key.length === 1 && !e.altKey && !e.isComposing) { startEdit(sel); return; } // yazmaya başlayınca harf alana düşer
      const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
      if (step) {
        e.preventDefault();
        if (!e.repeat) remember();
        const n = e.shiftKey ? 30 : 6;
        it.x += step[0] * n; it.y += step[1] * n; keepInside(it); paint(it); placeTools(); changed();
      }
    });
  }

  /* ---------- ekleme ---------- */
  const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), b => b.toString(16).padStart(2, '0')).join('');
  const tilt = () => Math.round((Math.random() * 7 - 3.5) * 10) / 10;

  // En az üst üste binen yeri seç
  function place(i, at) {
    const h = layout(i).h;
    if (at) { i.x = at.x - i.w / 2; i.y = at.y - h / 2; keepInside(i); return; }
    const boxes = items.map(o => ({ x: o.x, y: o.y, w: o.w, h: layout(o).h }));
    let best = Infinity;
    const x0 = FRAME + 16, y0 = FRAME + 14, xr = Math.max(0, W - 2 * x0 - i.w), yr = Math.max(0, H - 2 * y0 - h);
    for (let n = 0; n < 240; n++) {
      const x = x0 + Math.random() * xr, y = y0 + Math.random() * yr;
      let cost = Math.hypot(x + i.w / 2 - W / 2, y + h / 2 - H / 2) * 6;
      for (const b of boxes) {
        const ox = Math.min(x + i.w, b.x + b.w) - Math.max(x, b.x) + 14, oy = Math.min(y + h, b.y + b.h) - Math.max(y, b.y) + 14;
        if (ox > 0 && oy > 0) cost += ox * oy;
      }
      if (cost < best) { best = cost; i.x = x; i.y = y; }
    }
  }
  function reveal(i) {
    const p = (i.x + i.w / 2) * scale - stage.clientWidth / 2;
    if (stage.scrollWidth > stage.clientWidth) stage.scrollTo({ left: p, behavior: 'smooth' });
  }
  const full = () => { if (items.length < 200) return false; toast('Panoda en fazla 200 parça olabilir'); return true; };

  function addNote(text = '', at) {
    if (full()) return;
    finishEdit(); remember();
    const i = { id: newId(), type: 'note', x: 0, y: 0, w: 230, h: 210, r: tilt(), color: items.filter(x => x.type === 'note').length % NOTES.length, text };
    place(i, at); items.push(i); render(); select(i.id); reveal(i); changed();
    if (!text) startEdit(i.id);
  }

  const decode = blob => new Promise((ok, no) => {
    const url = URL.createObjectURL(blob), im = new Image();
    im.onload = () => ok({ im, url });
    im.onerror = () => { URL.revokeObjectURL(url); no(new Error('Bu görsel açılamadı')); };
    im.src = url;
  });
  async function shrink(im) {
    const k = Math.min(1, 1500 / Math.max(im.naturalWidth, im.naturalHeight));
    const c = el('canvas', { width: Math.max(1, Math.round(im.naturalWidth * k)), height: Math.max(1, Math.round(im.naturalHeight * k)) });
    const g = c.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(im, 0, 0, c.width, c.height);
    return new Promise((ok, no) => c.toBlob(b => (b ? ok(b) : no(new Error('Görsel hazırlanamadı'))), 'image/webp', 0.88));
  }

  // getBlob: görseli ve varsa internet adresini getirir; thumb: o gelene kadar gösterilecek resim
  async function addPhoto(getBlob, { thumb, ar, at } = {}) {
    if (full()) return;
    let tempUrl;
    if (!thumb) {
      try { const got = await getBlob(); const d = await decode(got.blob); tempUrl = thumb = d.url; ar = d.im.naturalWidth / d.im.naturalHeight; getBlob = async () => got; }
      catch (e) { toast(e.message); return; }
    }
    ar = clamp(ar || 1, 0.1, 10);
    finishEdit(); remember();
    const i = { id: newId(), type: 'photo', src: '', x: 0, y: 0, w: Math.round(clamp(Math.sqrt(72000 * ar), 190, 400)), r: tilt(), ar, cap: '', pin: Math.floor(Math.random() * 4) };
    uploading.set(i.id, thumb);
    place(i, at); items.push(i); render(); select(i.id); reveal(i);
    els.get(i.id).focus({ preventScroll: true });
    try {
      const got = await getBlob(), { im, url } = await decode(got.blob);
      const src = await db.saveImage(await shrink(im));
      URL.revokeObjectURL(url);
      const from = await got.url, extra = { src, ...(from && { url: from }) };
      const now = find(i.id);
      Object.assign(i, extra); i.ar = clamp(im.naturalWidth / im.naturalHeight, 0.1, 10);
      uploading.delete(i.id);
      // geri al/yinele kayıtlarında da kaynağı doldur
      const patch = s => JSON.stringify(JSON.parse(s).map(x => (x.id === i.id ? { ...x, ...extra, ar: i.ar } : x)));
      for (const h of [past, future]) h.forEach((s, n) => { h[n] = patch(s); });
      if (drag) drag.before = patch(drag.before);
      if (editing) editBefore = patch(editBefore);
      if (now) { Object.assign(now, extra); now.ar = i.ar; paint(now); placeTools(); changed(); }
    } catch (e) {
      uploading.delete(i.id);
      items = items.filter(x => x.id !== i.id);
      render(); toast(e.message);
    }
    if (tempUrl) URL.revokeObjectURL(tempUrl);
  }
  const addFiles = (files, at) => {
    const pics = [...files].filter(f => f.type.startsWith('image/'));
    if (files.length && !pics.length) toast('Sadece resim dosyası ekleyebilirsin');
    pics.forEach((f, n) => addPhoto(async () => ({ blob: f }), { at: at && { x: at.x + n * 40, y: at.y + n * 40 } }));
  };
  const addHit = (hit, ar, at) => addPhoto(() => db.fetchHit(hit), { thumb: hit.thumb, ar, at });

  // Başka siteden kopyalanan ya da sürüklenen resmin internet adresi
  const imgSrc = html => { const s = html && new DOMParser().parseFromString(html, 'text/html').querySelector('img')?.getAttribute('src'); return /^https:/.test(s) ? s : ''; };
  const withUrl = (blob, src) => addPhoto(async () => ({ blob, url: src && db.reachable(src).then(ok => (ok ? src : '')) }));
  const addLink = (src, at) => addPhoto(async () => {
    try { const got = await db.fetchHit({ full: src, thumb: src }); return db.sharable(src) ? got : { blob: got.blob }; }
    catch { throw new Error('Bu site resmi sürüklemeye izin vermiyor. Resmi kopyala, burada Ctrl+V yap'); }
  }, { at });

  /* ---------- arama paneli ---------- */
  const results = $('#results');
  let searchNo = 0, dragHit = null;
  function ideas() {
    const list = [['Hayalindeki ev', 'modern villa'], ['Spor araba', 'sports car'], ['Fit vücut', 'gym workout'], ['Japonya gezisi', 'Kyoto Japan'], ['Oyun odası', 'gaming setup'], ['Köpek', 'golden retriever puppy'], ['Tatil', 'tropical beach'], ['Mezuniyet', 'graduation cap']];
    results.replaceChildren(el('p', { textContent: 'Fikir lazımsa:' }), el('div', { className: 'ideas' },
      ...list.map(([label, q]) => el('button', { textContent: label, onclick: () => { $('#q').value = q; runSearch(q); } }))));
  }
  const outside = q => {
    const link = (name, url) => el('a', { className: 'btn', textContent: name, target: '_blank', rel: 'noopener noreferrer', href: url + encodeURIComponent(q) });
    return el('div', { className: 'outside' },
      el('div', { className: 'row' }, link('Pinterest’te ara', 'https://www.pinterest.com/search/pins/?q='), link('Google’da ara', 'https://www.google.com/search?udm=2&q=')),
      el('p', { textContent: 'Beğendiğin resmi panoya sürükle ya da kopyalayıp burada yapıştır.' }));
  };
  async function runSearch(q) {
    const no = ++searchNo;
    let page = 0, pool = [], shown = 0;
    results.replaceChildren(outside(q), el('p', { textContent: 'Aranıyor' }));
    const n = innerWidth <= 820 ? 3 : 2;
    const cols = Array.from({ length: n }, () => ({ e: el('div'), h: 0 }));
    const more = el('button', { className: 'more', textContent: 'Daha fazla göster', onclick: () => show() });
    async function show() {
      more.disabled = true;
      try {
        if (shown >= pool.length) {
          const next = await db.search(q, page++);
          if (no !== searchNo) return;
          pool.push(...next);
        }
      } catch (e) {
        if (no !== searchNo) return;
        if (!shown) results.replaceChildren(outside(q), el('p', { textContent: e.message }));
        else toast(e.message);
        page = Math.max(0, page - 1); more.disabled = false;
        return;
      }
      if (!pool.length) { results.replaceChildren(outside(q), el('p', { textContent: `“${q}” için bir şey çıkmadı. İngilizcesini dene.` })); return; }
      if (!shown) { results.replaceChildren(outside(q), el('div', { className: 'cols' }, ...cols.map(c => c.e)), more); results.scrollTop = 0; }
      const batch = pool.slice(shown, shown + 30);
      shown += batch.length;
      for (const hit of batch) {
        const ar = clamp(hit.ar || 1, 0.5, 2.4), col = cols.reduce((a, b) => (b.h < a.h ? b : a));
        const img = el('img', { src: hit.thumb, alt: hit.title || q, loading: 'lazy', draggable: false, referrerPolicy: 'no-referrer' });
        const real = () => hit.ar || (img.naturalWidth ? img.naturalWidth / img.naturalHeight : 1);
        const b = el('button', { className: 'hit', title: 'Panoya as', draggable: true, onclick: () => addHit(hit, real()) }, img);
        b.style.aspectRatio = ar;
        img.onerror = () => b.remove();
        b.ondragstart = e => { dragHit = { hit, ar: real() }; e.dataTransfer.setData('text/plain', hit.title || q); e.dataTransfer.effectAllowed = 'copy'; e.dataTransfer.setDragImage(img, 40, 40); };
        b.ondragend = () => { dragHit = null; boardEl.classList.remove('drop'); };
        col.e.append(b); col.h += 1 / ar;
      }
      more.disabled = false;
      more.hidden = !batch.length || (shown >= pool.length && page > 5);
    }
    await show();
  }

  if (editable) {
    ideas();
    $('#search').onsubmit = e => { e.preventDefault(); const q = $('#q').value.trim(); q ? runSearch(q) : (searchNo++, ideas()); };
    $('#add-note').onclick = () => addNote();
    $('#upload').onclick = () => $('#file').click();
    $('#file').onchange = e => { addFiles(e.target.files); e.target.value = ''; };
    $('#undo').onclick = undo; $('#redo').onclick = redo;
    titleEl.oninput = () => { board.title = titleEl.value; document.title = `${board.title || 'Vision Board'} · ${board.owner}`; changed(); };
    titleEl.onkeydown = e => { if (e.key === 'Enter') titleEl.blur(); };

    $('#paste').onclick = async () => {
      try {
        for (const c of await navigator.clipboard.read()) {
          const type = c.types.find(t => t.startsWith('image/'));
          if (type) return withUrl(await c.getType(type), c.types.includes('text/html') ? imgSrc(await (await c.getType('text/html')).text()) : '');
        }
        toast('Panoya kopyalanmış bir görsel yok');
      } catch { toast('Görseli kopyala, sonra burada Ctrl+V yap'); }
    };
    addEventListener('paste', e => {
      if (e.target.closest?.('input, [contenteditable=true], [contenteditable=plaintext-only]')) return;
      const files = [...e.clipboardData.files], text = e.clipboardData.getData('text/plain').trim();
      const src = imgSrc(e.clipboardData.getData('text/html'));
      if (files.length === 1 && files[0].type.startsWith('image/')) { e.preventDefault(); withUrl(files[0], src); }
      else if (files.length) { e.preventDefault(); addFiles(files); }
      else if (/^https:\/\/\S+\.(jpe?g|png|webp)$/i.test(text)) { e.preventDefault(); addLink(text); }
      else if (text) { e.preventDefault(); addNote(text.slice(0, 1000)); }
    });
    addEventListener('dragover', e => {
      const ok = dragHit || e.dataTransfer.types.includes('Files') || e.dataTransfer.types.includes('text/html');
      if (!ok) return;
      e.preventDefault(); e.dataTransfer.dropEffect = 'copy';
      boardEl.classList.toggle('drop', !!e.target.closest?.('#board'));
    });
    addEventListener('dragleave', e => { if (!e.relatedTarget) boardEl.classList.remove('drop'); });
    addEventListener('drop', e => {
      const src = dragHit ? '' : imgSrc(e.dataTransfer.getData('text/html'));
      if (!dragHit && !src && !e.dataTransfer.files.length) return;
      e.preventDefault(); boardEl.classList.remove('drop');
      if (!e.target.closest?.('#board')) return;
      const at = world(e);
      if (dragHit) addHit(dragHit.hit, dragHit.ar, at);
      else if (e.dataTransfer.files.length) addFiles(e.dataTransfer.files, at);
      else addLink(src, at);
      dragHit = null;
    });
  }

  /* ---------- dışa aktar ---------- */
  let exportUrl, exportBlob;
  $('#export').onclick = async () => {
    finishEdit();
    if (uploading.size) { toast('Bir görsel hâlâ yükleniyor, birazdan tekrar dene'); return; }
    const btn = $('#export'); btn.disabled = true;
    try {
      const c = el('canvas');
      await drawBoard(c, items, 2);
      exportBlob = await new Promise(r => c.toBlob(r, 'image/png'));
      if (!exportBlob) throw new Error('Resim oluşturulamadı');
      if (exportUrl) URL.revokeObjectURL(exportUrl);
      exportUrl = URL.createObjectURL(exportBlob);
      const slug = `${board.owner} ${board.title}`.toLocaleLowerCase('tr').replace(/[<>:"/\\|?*.\s]+/g, '-').replace(/^-|-$/g, '');
      const name = (slug || 'vision-board') + '.png';
      $('#preview').src = exportUrl;
      Object.assign($('#download'), { href: exportUrl, download: name });
      const file = new File([exportBlob], name, { type: 'image/png' });
      $('#send-image').hidden = !navigator.canShare?.({ files: [file] });
      $('#send-image').onclick = () => navigator.share({ files: [file] }).catch(() => {});
      $('#copy-image').hidden = !window.ClipboardItem || !navigator.clipboard;
      $('#export-dialog').showModal();
    } catch (e) { toast(e.message); }
    btn.disabled = false;
  };
  $('#copy-image').onclick = async e => {
    const b = e.currentTarget;
    try { await navigator.clipboard.write([new ClipboardItem({ 'image/png': exportBlob })]); b.textContent = 'Kopyalandı'; }
    catch { b.textContent = 'Kopyalanamadı'; }
    setTimeout(() => { b.textContent = 'Resmi kopyala'; }, 2000);
  };

  /* ---------- paylaş ---------- */
  $('#share').onclick = async () => {
    finishEdit();
    if (uploading.size) { toast('Bir görsel hâlâ yükleniyor, birazdan tekrar dene'); return; }
    const missing = items.filter(i => i.type === 'photo' && !i.url).length;
    $('#view-link').value = location.href.split('#')[0] + '#/g/' + (editable ? await db.encodeBoard({ ...board, items }) : arg);
    $('#share-note').hidden = !missing;
    $('#share-note').textContent = `Kendi eklediğin fotoğraflardan ${missing} tanesi bağlantıda görünmez. Panonun tamamını göndermek için Dışa aktar’ı kullan.`;
    $('#share-dialog').showModal();
  };
  for (const b of document.querySelectorAll('[data-copy]')) b.onclick = async () => {
    const inp = $('#' + b.dataset.copy);
    inp.select();
    try { await navigator.clipboard.writeText(inp.value); } catch { document.execCommand('copy'); }
    b.textContent = 'Kopyalandı';
    setTimeout(() => { b.textContent = 'Kopyala'; }, 2000);
  };

  setTitle(); resize(); render();
  if (!editable) { await db.loadImages(items); render(); }
}
