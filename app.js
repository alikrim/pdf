import { PDFDocument, degrees } from './lib/pdf-lib.esm.min.js';
import * as pdfjs from './lib/pdf.min.mjs';
import { gate } from './lock.js';
gate('أدوات PDF', '#b71c1c');
pdfjs.GlobalWorkerOptions.workerSrc = new URL('./lib/pdf.worker.min.mjs', import.meta.url).href;

const $ = id => document.getElementById(id);
const sources = new Map();   // id -> {name, type:'pdf'|'image', bytes, js?, lib?}
let pages = [];              // {key, src, index, rot, sel, thumb?:HTMLElement, w,h}
let nextId = 1;

/* ---------- عام ---------- */
function toast(msg, ms = 2600) {
  const t = $('toast'); t.textContent = msg; t.classList.remove('hidden');
  clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.add('hidden'), ms);
}
function busy(on, text = 'جارٍ العمل…') { $('busyText').textContent = text; $('busy').classList.toggle('hidden', !on); }
const nextFrame = () => new Promise(r => setTimeout(r, 0));
function sizeText(n) { return n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB'; }
function baseName(n) { return n.replace(/\.[^.]+$/, ''); }
function safeName(n) { return (n || 'ملف').replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'ملف'; }

function sheet(title, bodyEl, buttons) {
  $('sheetTitle').textContent = title;
  const b = $('sheetBody'); b.innerHTML = ''; if (bodyEl) b.append(bodyEl);
  const bb = $('sheetBtns'); bb.innerHTML = '';
  for (const [label, cls, fn] of buttons) {
    const btn = document.createElement('button'); btn.className = 'btn ' + (cls || ''); btn.textContent = label;
    btn.onclick = async () => { const keep = await fn?.(); if (keep !== true) closeSheet(); };
    bb.append(btn);
  }
  $('sheet').classList.remove('hidden');
}
function closeSheet() { $('sheet').classList.add('hidden'); }
$('sheet').addEventListener('click', e => { if (e.target.id === 'sheet') closeSheet(); });

/* ---------- التنقل ---------- */
const toolTitles = { merge: 'دمج ملفات', extract: 'استخراج صفحات', reorder: 'ترتيب الصفحات', images: 'صور إلى PDF' };
const titles = { home: 'أدوات PDF', split: 'تقسيم ملف', read: 'قراءة ملف', compress: 'ضغط الحجم' };
let mode = 'merge';
function show(screen, push = true) {
  for (const s of ['home', 'organize', 'split', 'read', 'compress']) $(s).classList.toggle('hidden', s !== screen);
  $('title').textContent = screen === 'organize' ? toolTitles[mode] : titles[screen];
  $('backBtn').classList.toggle('hidden', screen === 'home');
  $('tools').classList.toggle('hidden', screen !== 'organize');
  $('zoomBox').classList.toggle('hidden', screen !== 'read' || !viewDoc);
  $('pageBadge').classList.toggle('hidden', screen !== 'read' || !viewDoc);
  if (push && screen !== 'home') history.pushState({ screen }, '');
  window.scrollTo(0, 0);
}
window.addEventListener('popstate', () => show('home', false));
$('backBtn').onclick = () => history.back();

const emptyText = {
  merge: 'أضف ملفي PDF أو أكثر (ويمكن إضافة صور أيضاً)',
  extract: 'افتح ملف PDF، ثم اضغط على الصفحات التي تريدها واحفظ',
  reorder: 'افتح ملف PDF لترتيب صفحاته أو تدويرها أو حذفها',
  images: 'اختر الصور التي تريد تحويلها'
};
function resetWorkspace() { pages = []; sources.clear(); thumbCache.clear(); renderGrid(); }

document.querySelectorAll('.card').forEach(c => c.onclick = () => {
  const t = c.dataset.tool;
  if (t === 'split' || t === 'compress') { show(t); return; }
  if (t === 'read') { show('read'); if (!viewDoc) $('pickOne').click(); return; }
  mode = t; resetWorkspace();
  $('emptyHint').querySelector('p').textContent = emptyText[t];
  show('organize');
  pickerFor().click();
});
function pickerFor() { return mode === 'images' ? $('pickImages') : mode === 'merge' ? $('pickAny') : $('pickOne'); }

/* ---------- قراءة الملفات ---------- */
async function readFile(f) { return new Uint8Array(await f.arrayBuffer()); }

function isPdf(f) { return f.type === 'application/pdf' || /\.pdf$/i.test(f.name); }

async function addFiles(files) {
  if (!files.length) return;
  busy(true, 'جارٍ فتح الملفات…');
  let added = 0;
  try {
    for (const f of files) {
      try {
        if (isPdf(f)) added += await addPdf(f);
        else if (f.type.startsWith('image/') || /\.(jpe?g|png|heic|heif|webp|gif|bmp)$/i.test(f.name)) { await addImage(f); added++; }
        else toast('نوع غير مدعوم: ' + f.name);
      } catch (e) {
        console.error(e);
        toast(e?.name === 'PasswordException' ? 'الملف محمي بكلمة مرور: ' + f.name : 'تعذّر فتح: ' + f.name, 3500);
      }
    }
  } finally { busy(false); }
  if (added) toast('أُضيفت ' + added + ' صفحة');
  renderGrid();
}

async function addPdf(f) {
  const bytes = await readFile(f);
  const js = await pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false }).promise;
  const id = nextId++;
  sources.set(id, { name: f.name, type: 'pdf', bytes, js });
  for (let i = 0; i < js.numPages; i++) pages.push({ key: id + ':' + i + ':' + Math.random(), src: id, index: i, rot: 0, sel: false });
  return js.numPages;
}

function loadImg(url) {
  return new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = rej; im.src = url; });
}

async function addImage(f) {
  const url = URL.createObjectURL(f);
  try {
    const im = await loadImg(url);
    const MAX = 2500;
    const s = Math.min(1, MAX / Math.max(im.naturalWidth, im.naturalHeight));
    const w = Math.round(im.naturalWidth * s), h = Math.round(im.naturalHeight * s);
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, w, h); g.drawImage(im, 0, 0, w, h);
    const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.9));
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const t = document.createElement('canvas'); const ts = 260 / Math.max(w, h);
    t.width = Math.round(w * ts); t.height = Math.round(h * ts); t.getContext('2d').drawImage(c, 0, 0, t.width, t.height);
    const id = nextId++;
    sources.set(id, { name: f.name, type: 'image', bytes, w, h, thumbUrl: t.toDataURL('image/jpeg', 0.8) });
    pages.push({ key: id + ':0:' + Math.random(), src: id, index: 0, rot: 0, sel: false });
  } finally { URL.revokeObjectURL(url); }
}

/* ---------- المصغّرات ---------- */
const thumbCache = new Map(); // "src:index" -> canvas/img
let renderQueue = Promise.resolve();

function thumbFor(p) {
  const k = p.src + ':' + p.index;
  if (thumbCache.has(k)) return cloneThumb(thumbCache.get(k), k);
  const s = sources.get(p.src);
  if (s.type === 'image') {
    const im = new Image(); im.src = s.thumbUrl; thumbCache.set(k, im); return im.cloneNode();
  }
  const c = document.createElement('canvas'); c.width = 10; c.height = 13; thumbCache.set(k, c);
  renderQueue = renderQueue.then(async () => {
    try {
      const page = await s.js.getPage(p.index + 1);
      const v1 = page.getViewport({ scale: 1 });
      const vp = page.getViewport({ scale: 260 / Math.max(v1.width, v1.height) });
      c.width = Math.round(vp.width); c.height = Math.round(vp.height);
      await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
      document.querySelectorAll(`[data-tk="${k}"]`).forEach(el => {
        const n = cloneThumb(c, k); n.style.transform = el.style.transform; el.replaceWith(n);
      });
    } catch (e) { console.error(e); }
  });
  return cloneThumb(c, k);
}
function cloneThumb(src, k) {
  if (src instanceof HTMLImageElement) return src.cloneNode();
  const c = document.createElement('canvas'); c.width = src.width; c.height = src.height;
  if (src.width > 10) c.getContext('2d').drawImage(src, 0, 0);
  else if (k) c.dataset.tk = k;
  return c;
}

/* ---------- الشبكة ---------- */
function renderGrid() {
  const grid = $('grid'); grid.innerHTML = '';
  const n = pages.length, nsel = pages.filter(p => p.sel).length;
  $('emptyHint').classList.toggle('hidden', n > 0);
  $('pageInfo').classList.toggle('hidden', n === 0);
  $('pageInfo').textContent = n + ' صفحة' + (nsel ? ' — محدد ' + nsel : '') + ' • اضغط على الصفحة لتحديدها';
  $('selAll').querySelector('span').textContent = nsel === n && n ? 'إلغاء التحديد' : 'تحديد الكل';
  $('rotSel').disabled = $('delSel').disabled = !nsel;
  $('saveBtn').disabled = $('selAll').disabled = !n;

  pages.forEach((p, i) => {
    const el = document.createElement('div'); el.className = 'pg' + (p.sel ? ' sel' : '');
    const th = document.createElement('div'); th.className = 'thumb';
    const t = thumbFor(p);
    if (p.rot) { t.style.transform = `rotate(${p.rot}deg)` + (p.rot % 180 ? ' scale(.75)' : ''); }
    th.append(t);
    const num = document.createElement('span'); num.className = 'num'; num.textContent = i + 1;
    const chk = document.createElement('span'); chk.className = 'chk'; chk.textContent = p.sel ? '✓' : '';
    const src = document.createElement('span'); src.className = 'src';
    const s = sources.get(p.src); src.textContent = s.type === 'pdf' ? baseName(s.name) + ' • ص' + (p.index + 1) : baseName(s.name);
    const acts = document.createElement('div'); acts.className = 'acts';
    const mk = (txt, title, fn) => { const b = document.createElement('button'); b.textContent = txt; b.title = title; b.onclick = e => { e.stopPropagation(); fn(); }; acts.append(b); };
    mk('→', 'تقديم', () => move(i, -1));
    mk('⟳', 'تدوير', () => { p.rot = (p.rot + 90) % 360; renderGrid(); });
    mk('✕', 'حذف', () => { pages.splice(i, 1); renderGrid(); });
    mk('←', 'تأخير', () => move(i, 1));
    el.append(th, num, chk, src, acts);
    el.onclick = () => { p.sel = !p.sel; renderGrid(); };
    grid.append(el);
  });
}
function move(i, d) {
  const j = i + d; if (j < 0 || j >= pages.length) return;
  [pages[i], pages[j]] = [pages[j], pages[i]]; renderGrid();
}

$('addFirst').onclick = () => pickerFor().click();
$('addMore').onclick = () => (mode === 'images' ? $('pickImages') : $('pickAny')).click();
$('pickOne').onchange = e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  if (!$('read').classList.contains('hidden')) openViewer(f); else addFiles([f]);
};
$('pickAny').onchange = e => { addFiles([...e.target.files]); e.target.value = ''; };
$('pickImages').onchange = e => { addFiles([...e.target.files]); e.target.value = ''; };
$('selAll').onclick = () => { const all = pages.every(p => p.sel); pages.forEach(p => p.sel = !all); renderGrid(); };
$('rotSel').onclick = () => { pages.forEach(p => { if (p.sel) p.rot = (p.rot + 90) % 360; }); renderGrid(); };
$('delSel').onclick = () => {
  const k = pages.filter(p => p.sel).length;
  sheet('حذف ' + k + ' صفحة؟', null, [['حذف', 'primary', () => { pages = pages.filter(p => !p.sel); renderGrid(); }], ['إلغاء']]);
};

/* ---------- إنشاء PDF ---------- */
async function libDoc(id) {
  const s = sources.get(id);
  if (!s.lib) s.lib = await PDFDocument.load(s.bytes, { ignoreEncryption: true });
  return s.lib;
}

async function buildPdf(list, imgMode) {
  const out = await PDFDocument.create();
  let i = 0;
  for (const p of list) {
    if (++i % 5 === 0) { $('busyText').textContent = `جارٍ الإنشاء… ${i} / ${list.length}`; await nextFrame(); }
    const s = sources.get(p.src);
    if (s.type === 'pdf') {
      const [cp] = await out.copyPages(await libDoc(p.src), [p.index]);
      if (p.rot) cp.setRotation(degrees((cp.getRotation().angle + p.rot) % 360));
      out.addPage(cp);
    } else {
      if (!s.emb) s.emb = new Map();
      let img = s.emb.get(out); if (!img) { img = await out.embedJpg(s.bytes); s.emb.set(out, img); }
      let pw, ph;
      if (imgMode === 'a4') {
        const land = s.w > s.h; pw = land ? 842 : 595; ph = land ? 595 : 842;
      } else { const k = 595 / Math.max(s.w, s.h) * 1.414; pw = s.w * k; ph = s.h * k; }
      const page = out.addPage([pw, ph]);
      const m = imgMode === 'a4' ? 18 : 0;
      const sc = Math.min((pw - 2 * m) / s.w, (ph - 2 * m) / s.h);
      const w = s.w * sc, h = s.h * sc;
      page.drawImage(img, { x: (pw - w) / 2, y: (ph - h) / 2, width: w, height: h });
      if (p.rot) page.setRotation(degrees(p.rot));
    }
  }
  out.setProducer('أدوات PDF'); out.setCreator('أدوات PDF');
  return await out.save();
}

$('saveBtn').onclick = () => {
  const nsel = pages.filter(p => p.sel).length;
  if (mode === 'extract' && !nsel) { toast('اضغط على الصفحات التي تريد استخراجها أولاً'); return; }
  const hasImg = pages.some(p => sources.get(p.src).type === 'image');
  const body = document.createElement('div');
  const first = sources.get(pages[0].src);
  const defName = first.type === 'pdf' ? baseName(first.name) + (sources.size > 1 ? ' مدمج' : ' معدل') : 'صور';
  body.innerHTML = `
    <label class="hint">اسم الملف</label>
    <input id="outName" class="text" style="direction:rtl" value="${defName.replace(/"/g, '')}">
    ${nsel ? `<label class="radio"><input type="radio" name="which" value="all" ${mode === 'extract' ? '' : 'checked'}> كل الصفحات (${pages.length})</label>
              <label class="radio"><input type="radio" name="which" value="sel" ${mode === 'extract' ? 'checked' : ''}> الصفحات المحددة فقط (${nsel})</label>` : ''}
    ${hasImg ? `<p class="hint" style="margin-top:14px">حجم صفحات الصور:</p>
              <label class="radio"><input type="radio" name="imgm" value="a4" checked> A4 (للطباعة)</label>
              <label class="radio"><input type="radio" name="imgm" value="fit"> بحجم الصورة</label>` : ''}`;
  sheet('حفظ ملف PDF', body, [
    ['إنشاء الملف', 'primary', async () => {
      const which = body.querySelector('input[name=which]:checked')?.value || 'all';
      const imgMode = body.querySelector('input[name=imgm]:checked')?.value || 'a4';
      const name = safeName(body.querySelector('#outName').value) + '.pdf';
      const list = which === 'sel' ? pages.filter(p => p.sel) : pages;
      closeSheet(); busy(true, 'جارٍ الإنشاء…'); await nextFrame();
      try {
        const bytes = await buildPdf(list, imgMode);
        busy(false); deliver([{ name, bytes }]);
      } catch (e) { console.error(e); busy(false); toast('حدث خطأ أثناء الإنشاء'); }
      return true;
    }],
    ['إلغاء']
  ]);
};

/* ---------- تسليم الملفات ---------- */
function deliver(files) {
  const body = document.createElement('div');
  for (const f of files) {
    const r = document.createElement('div'); r.className = 'file';
    r.innerHTML = `<span></span><span>${sizeText(f.bytes.length)}</span>`; r.firstChild.textContent = f.name; body.append(r);
  }
  const fileObjs = files.map(f => new File([f.bytes], f.name, { type: 'application/pdf' }));
  const canShare = navigator.canShare && navigator.canShare({ files: fileObjs });
  const btns = [];
  if (canShare) btns.push(['مشاركة / حفظ في الملفات', 'primary', async () => {
    try { await navigator.share({ files: fileObjs }); }
    catch (e) { if (e.name !== 'AbortError') toast('تعذّرت المشاركة، جرّب التنزيل'); return true; }
  }]);
  btns.push(['تنزيل', canShare ? '' : 'primary', async () => {
    for (const f of fileObjs) {
      const a = document.createElement('a'); a.href = URL.createObjectURL(f); a.download = f.name;
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 60000);
      await new Promise(r => setTimeout(r, 400));
    }
  }]);
  btns.push(['إغلاق']);
  sheet(files.length > 1 ? `جاهز: ${files.length} ملفات` : 'الملف جاهز ✓', body, btns);
}

/* ---------- التقسيم ---------- */
let splitSrc = null;
$('splitPick').onclick = () => $('pickPdf').click();
$('pickPdf').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  if (!$('compress').classList.contains('hidden')) {
    cmpSrc = { name: f.name, bytes: await readFile(f) };
    $('cmpInfo').textContent = `${f.name} — الحجم الحالي ${sizeText(cmpSrc.bytes.length)}`;
    $('cmpOpts').classList.remove('hidden');
    return;
  }
  busy(true, 'جارٍ الفتح…');
  try {
    const bytes = await readFile(f);
    const lib = await PDFDocument.load(bytes, { ignoreEncryption: true });
    splitSrc = { name: f.name, lib, n: lib.getPageCount() };
    $('splitInfo').textContent = `${f.name} — ${splitSrc.n} صفحة`;
    $('splitOpts').classList.remove('hidden');
    $('ranges').placeholder = `مثال: 1-${Math.ceil(splitSrc.n / 2)}, ${Math.ceil(splitSrc.n / 2) + 1}-${splitSrc.n}`;
  } catch (err) { console.error(err); toast('تعذّر فتح الملف'); }
  busy(false);
};

function parseRanges(txt, n) {
  const parts = txt.replace(/[،؛;]/g, ',').replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).split(',').map(s => s.trim()).filter(Boolean);
  if (!parts.length) throw 'اكتب نطاقاً واحداً على الأقل';
  return parts.map(p => {
    const m = p.match(/^(\d+)\s*[-–—]\s*(\d+)$/) || p.match(/^(\d+)$/);
    if (!m) throw 'صيغة غير صحيحة: ' + p;
    const a = +m[1], b = +(m[2] || m[1]);
    if (a < 1 || b > n || a > b) throw `النطاق ${p} خارج الصفحات (1-${n})`;
    return [a, b];
  });
}

$('splitGo').onclick = async () => {
  if (!splitSrc) return;
  const mode = document.querySelector('input[name=smode]:checked').value;
  let groups;
  try {
    if (mode === 'ranges') groups = parseRanges($('ranges').value, splitSrc.n);
    else {
      const k = mode === 'each' ? 1 : Math.max(1, parseInt($('everyN').value) || 1);
      groups = []; for (let a = 1; a <= splitSrc.n; a += k) groups.push([a, Math.min(splitSrc.n, a + k - 1)]);
    }
  } catch (msg) { toast(String(msg), 3500); return; }
  if (groups.length > 60) { toast('عدد الملفات كبير جداً (' + groups.length + ')'); return; }
  busy(true, 'جارٍ التقسيم…'); await nextFrame();
  try {
    const base = baseName(splitSrc.name), files = [];
    for (const [a, b] of groups) {
      const out = await PDFDocument.create();
      const idx = []; for (let i = a - 1; i < b; i++) idx.push(i);
      (await out.copyPages(splitSrc.lib, idx)).forEach(p => out.addPage(p));
      files.push({ name: `${safeName(base)} (${a === b ? a : a + '-' + b}).pdf`, bytes: await out.save() });
      $('busyText').textContent = `جارٍ التقسيم… ${files.length} / ${groups.length}`; await nextFrame();
    }
    busy(false); deliver(files);
  } catch (e) { console.error(e); busy(false); toast('حدث خطأ أثناء التقسيم'); }
};

/* ---------- القراءة ---------- */
let viewTask = null, viewDoc = null, viewPages = [], zoom = 1, io = null;
$('readPick').onclick = () => $('pickOne').click();

async function openViewer(f) {
  busy(true, 'جارٍ الفتح…');
  try {
    const bytes = await readFile(f);
    const task = pdfjs.getDocument({ data: bytes, isEvalSupported: false });
    const doc = await task.promise;
    viewTask?.destroy(); viewTask = task;
    viewDoc = doc; zoom = 1; viewPages = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const pg = await doc.getPage(i);
      viewPages.push({ pg, vp: pg.getViewport({ scale: 1 }), el: null, done: 0 });
    }
    $('title').textContent = baseName(f.name);
    $('readEmpty').classList.add('hidden');
    $('zoomBox').classList.remove('hidden'); $('pageBadge').classList.remove('hidden');
    layoutViewer();
  } catch (e) {
    console.error(e);
    toast(e?.name === 'PasswordException' ? 'الملف محمي بكلمة مرور' : 'تعذّر فتح الملف');
  }
  busy(false);
}

function layoutViewer() {
  const v = $('viewer'); v.innerHTML = '';
  io?.disconnect();
  const baseW = Math.min(v.clientWidth || window.innerWidth - 28, 900) * zoom;
  io = new IntersectionObserver(ents => {
    for (const en of ents) {
      const p = viewPages[+en.target.dataset.i];
      if (en.isIntersecting) renderViewPage(p); else if (p.done) { en.target.innerHTML = ''; p.done = 0; }
    }
  }, { rootMargin: '900px 0px' });
  viewPages.forEach((p, i) => {
    const el = document.createElement('div'); el.className = 'vpage'; el.dataset.i = i;
    const w = baseW, h = baseW * p.vp.height / p.vp.width;
    el.style.width = w + 'px'; el.style.height = h + 'px';
    p.el = el; p.done = 0; v.append(el); io.observe(el);
  });
  updateBadge();
}

async function renderViewPage(p) {
  if (p.done) return; p.done = 1;
  const w = parseFloat(p.el.style.width);
  const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
  const vp = p.pg.getViewport({ scale: w * dpr / p.vp.width });
  const c = document.createElement('canvas'); c.width = Math.round(vp.width); c.height = Math.round(vp.height);
  try { await p.pg.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise; } catch (e) { p.done = 0; return; }
  if (p.done) { p.el.innerHTML = ''; p.el.append(c); }
}

function updateBadge() {
  if (!viewDoc) return;
  let cur = 1;
  viewPages.forEach((p, i) => { if (p.el && p.el.getBoundingClientRect().top < window.innerHeight / 2) cur = i + 1; });
  $('pageBadge').textContent = cur + ' / ' + viewPages.length;
}
window.addEventListener('scroll', () => { if (!$('read').classList.contains('hidden')) updateBadge(); }, { passive: true });

function setZoom(z) {
  const top = window.scrollY / document.body.scrollHeight;
  zoom = Math.min(3, Math.max(0.5, z)); layoutViewer();
  window.scrollTo(0, top * document.body.scrollHeight);
  toast(Math.round(zoom * 100) + '%', 800);
}
$('zoomIn').onclick = () => setZoom(zoom + 0.25);
$('zoomOut').onclick = () => setZoom(zoom - 0.25);

/* ---------- الضغط ---------- */
let cmpSrc = null;
$('cmpPick').onclick = () => $('pickPdf').click();
const levels = { low: [150, 0.8], mid: [110, 0.65], high: [80, 0.5] };

$('cmpGo').onclick = async () => {
  if (!cmpSrc) return;
  const [dpi, q] = levels[document.querySelector('input[name=clevel]:checked').value];
  busy(true, 'جارٍ الضغط…'); await nextFrame();
  try {
    const task = pdfjs.getDocument({ data: cmpSrc.bytes.slice(), isEvalSupported: false });
    const doc = await task.promise;
    const out = await PDFDocument.create();
    const c = document.createElement('canvas'), g = c.getContext('2d');
    for (let i = 1; i <= doc.numPages; i++) {
      const pg = await doc.getPage(i);
      const v1 = pg.getViewport({ scale: 1 }), vp = pg.getViewport({ scale: dpi / 72 });
      c.width = Math.round(vp.width); c.height = Math.round(vp.height);
      g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
      await pg.render({ canvasContext: g, viewport: vp }).promise;
      const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', q));
      const img = await out.embedJpg(new Uint8Array(await blob.arrayBuffer()));
      out.addPage([v1.width, v1.height]).drawImage(img, { x: 0, y: 0, width: v1.width, height: v1.height });
      $('busyText').textContent = `جارٍ الضغط… ${i} / ${doc.numPages}`; await nextFrame();
      pg.cleanup();
    }
    task.destroy();
    const bytes = await out.save();
    busy(false);
    const before = cmpSrc.bytes.length, after = bytes.length;
    if (after >= before * 0.95) {
      toast('الملف صغير أصلاً ولا يمكن ضغطه أكثر بهذا المستوى. جرّب "ضغط قوي".', 4500);
      if (after >= before) return;
    }
    $('cmpInfo').textContent = `${cmpSrc.name}: ${sizeText(before)} ← ${sizeText(after)} (أصغر بـ ${Math.round((1 - after / before) * 100)}%)`;
    deliver([{ name: safeName(baseName(cmpSrc.name)) + ' مضغوط.pdf', bytes }]);
  } catch (e) { console.error(e); busy(false); toast('حدث خطأ أثناء الضغط'); }
};

/* ---------- العمل بدون إنترنت ---------- */
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').catch(e => console.warn('SW', e));
}

window.__test = { addFiles, pages: () => pages, buildPdf };
