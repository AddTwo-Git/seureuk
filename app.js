'use strict';
const $ = id => document.getElementById(id);
const el = (tag, cls, props) => Object.assign(document.createElement(tag), cls ? { className: cls } : {}, props);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const COLORS = { yellow: ['노랑', '#ffe45c'], green: ['초록', '#a6ec8c'], pink: ['분홍', '#ffb3cf'], blue: ['파랑', '#a3d8ff'] };
// 손가락으로 쓰는 기기. 터치 화면이 달린 윈도우 PC와 스륵.exe는 지금까지처럼 마우스 방식으로 쓴다. 손동작은 touch.js, 모양은 touch.css
const narrow = location.protocol.startsWith('http') && innerWidth < 700; // 웹 주소로 연 좁은 창은 마우스를 써도 휴대폰 모양으로 보여 준다
const touch = !window.chrome?.webview && (narrow || window.name === 'touch-preview' || matchMedia('(hover:none) and (pointer:coarse)').matches); // touch-preview: mockup/iphone18pro.html
document.documentElement.classList.toggle('touch', touch);
let single = false;   // 세로 화면에서는 한 쪽씩 편다
let pinching = false; // 두 손가락으로 확대하는 중
let guard = false;    // 누르기 전에 메뉴 같은 것이 떠 있었으면, 그 누름은 닫는 데만 쓴다
if (touch) addEventListener('pointerdown', () => {
  guard = !!pmenu || ['pop', 'menu', 'type'].some(id => !$(id).hidden) || !!document.activeElement?.closest('.note,#pageInput') || !getSelection().isCollapsed;
}, true);
const css = c => (COLORS[c] || COLORS.yellow)[1];
const TRASH = '<svg viewBox="0 0 20 20"><path d="M4 6h12M8 6V4h4v2M6 6l1 11h6l1-11"/></svg>';
const X_ICON = '<svg viewBox="0 0 20 20"><path d="M5 5l10 10M15 5L5 15"/></svg>';

/* ───────── 저장소 (IndexedDB) ───────── */
let dbLink = null; // 열어 둔 연결. 아이폰은 앱이 뒤에 오래 있으면 연결을 끊으므로, 끊기면 다시 연다
const openDb = () => dbLink ||= new Promise((ok, no) => {
  const r = indexedDB.open('pdf-book', 1);
  r.onupgradeneeded = () => { r.result.createObjectStore('books', { keyPath: 'id' }); r.result.createObjectStore('files'); };
  r.onsuccess = () => { const d = r.result; d.onclose = () => { dbLink = null; }; ok(d); };
  r.onerror = () => { dbLink = null; no(r.error); };
});
async function db(store, mode, fn, again) {
  const d = await openDb();
  try {
    return await new Promise((ok, no) => {
      const t = d.transaction(store, mode), q = fn(t.objectStore(store));
      t.oncomplete = () => ok(q.result);
      t.onerror = t.onabort = () => no(t.error || q.error || new Error('저장소 작업이 중단됨'));
    });
  } catch (e) {
    if (again || !(e.name === 'InvalidStateError' || e.name === 'UnknownError' || /connection/i.test(e.message))) throw e;
    dbLink = null; return db(store, mode, fn, true);
  }
}
const save = b => db('books', 'readwrite', s => s.put(b))
  .catch(e => { console.error(e); toast('저장하지 못했습니다. 디스크 공간을 확인해 주세요.'); });

/* ───────── pdf.js ───────── */
const bytes = b64 => Uint8Array.from(atob(b64), c => c.charCodeAt(0));
const workerUrl = URL.createObjectURL(new Blob([PDF_ASSETS.worker], { type: 'text/javascript' }));
class CMaps { async fetch({ name }) { return { cMapData: bytes(PDF_ASSETS.cmaps[name + '.bcmap']), compressionType: 1 }; } }
class Fonts { async fetch({ filename }) { return bytes(PDF_ASSETS.fonts[filename]); } }

async function loadPdf(data) {
  const port = new Worker(workerUrl);
  const worker = new pdfjsLib.PDFWorker({ port });
  const task = pdfjsLib.getDocument({
    data, worker, isEvalSupported: false, useWorkerFetch: false,
    CMapReaderFactory: CMaps, cMapUrl: '-', cMapPacked: true,
    StandardFontDataFactory: Fonts, standardFontDataUrl: '-',
  });
  const close = async () => { try { await task.destroy(); } catch {} port.terminate(); };
  task.onPassword = async (cb, why) => {
    const p = await ask({ title: '비밀번호', text: why === 2 ? '비밀번호가 맞지 않습니다. 다시 입력해 주세요.' : '이 PDF는 비밀번호가 필요합니다.', input: 'password', ok: '열기' });
    if (p === null) cb(new Error('cancel')); else cb(p);
  };
  try { return { doc: await task.promise, close }; } catch (e) { close(); throw e; }
}

/* ───────── 표지에서 뽑는 색 ───────── */
function oklch(r, g, b) {
  const f = v => (v /= 255) <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4;
  [r, g, b] = [f(r), f(g), f(b)];
  const l = Math.cbrt(.4122 * r + .5363 * g + .0515 * b), m = Math.cbrt(.2119 * r + .6807 * g + .1074 * b), n = Math.cbrt(.0883 * r + .2817 * g + .63 * b);
  return [.2105 * l + .7936 * m - .0041 * n, 1.978 * l - 2.4286 * m + .4506 * n, .0259 * l + .7828 * m - .8087 * n]; // L, a, b
}
const tones = new Map(); // 책 id → {l, c, h}
async function toneOf(b) {
  if (b.cloth) { const [l, p, q] = oklch(...[1, 3, 5].map(i => parseInt(b.cloth.slice(i, i + 2), 16))); return { l, c: Math.hypot(p, q), h: (Math.atan2(q, p) * 180 / Math.PI + 360) % 360 }; } // 글자 문서는 표지 색을 안다
  if (tones.has(b.id)) return tones.get(b.id);
  // 색이 거의 없는 표지(흰 문서 등)는 책마다 정해진 색을 준다
  let t = { l: .45, c: .1, h: [282, 165, 250, 25, 75, 345, 205, 130][parseInt(b.id.slice(0, 6), 16) % 8] };
  try {
    const im = new Image(); im.src = b.cover; await im.decode();
    const N = 40, x = el('canvas', '', { width: N, height: N }).getContext('2d'); x.drawImage(im, 0, 0, N, N);
    const d = x.getImageData(0, 0, N, N).data, bins = Array.from({ length: 18 }, () => [0, 0, 0, 0]);
    for (let i = 0; i < d.length; i += 4) {
      const [l, p, q] = oklch(d[i], d[i + 1], d[i + 2]); if (Math.hypot(p, q) < .045) continue;
      const k = bins[Math.floor((Math.atan2(q, p) / Math.PI + 1) * 9) % 18]; k[0]++; k[1] += l; k[2] += p; k[3] += q;
    }
    const [n, l, p, q] = bins.sort((u, v) => v[0] - u[0])[0];
    if (n > N * N * .06) t = { l: l / n, c: Math.hypot(p, q) / n, h: (Math.atan2(q, p) * 180 / Math.PI + 360) % 360 };
  } catch (e) { console.error(e); }
  tones.set(b.id, t);
  return t;
}
function paint(node, { l, c, h }) { // 책을 감싼 표지 테두리만 책 색을 따른다. 앱 색은 style.css에 고정
  node.style.setProperty('--board', `oklch(${clamp(l, .38, .82).toFixed(3)} ${Math.min(c, .17).toFixed(3)} ${h.toFixed(1)})`);
}

/* ───────── 메뉴와 묻는 창 ───────── */
const CHECK = '<svg viewBox="0 0 20 20"><path d="M4 10.500l4 4 8-9"/></svg>';
let pmenu = null; // 떠 있는 메뉴
function closePop(refocus) {
  if (!pmenu) return;
  const { box, from } = pmenu; pmenu = null; box.remove();
  if (from?.isConnected) { from.setAttribute('aria-expanded', false); if (refocus) from.focus({ preventScroll: true }); }
}
// items: '-'(줄) | { head } | { node } | { label, icon, dot, checked, danger, run, keep }  at: 단추 또는 { x, y }
function openPop(items, at) {
  const again = pmenu && pmenu.from === at; closePop(); if (again) return;
  const box = el('div', 'menu'), from = at instanceof Element ? at : null, pick = items.some(i => i.checked !== undefined);
  box.setAttribute('role', 'menu');
  for (const i of items) {
    if (i === '-') { box.append(el('hr')); continue; }
    if (i.head) { box.append(el('p', '', { textContent: i.head })); continue; }
    if (i.node) { box.append(i.node); continue; }
    const b = el('button', i.danger ? 'danger' : ''), radio = i.checked !== undefined;
    b.setAttribute('role', radio ? 'menuitemcheckbox' : 'menuitem');
    if (i.dot) b.append(dotEl(i.dot)); else if (i.icon) b.innerHTML = i.icon;
    b.append(el('span', '', { textContent: i.label }));
    if (pick && radio) { b.insertAdjacentHTML('beforeend', CHECK.replace('<svg', '<svg class="ck"')); b.setAttribute('aria-checked', i.checked); }
    b.onclick = () => { if (i.keep) b.setAttribute('aria-checked', b.getAttribute('aria-checked') !== 'true'); else closePop(true); i.run(); };
    box.append(b);
  }
  document.body.append(box); pmenu = { box, from };
  const w = box.offsetWidth, h = box.offsetHeight, a = from?.getBoundingClientRect();
  const x = a ? a.right - w : at.x, y = a ? a.bottom + 4 : at.y;
  box.style.left = clamp(x, 8, Math.max(8, innerWidth - w - 8)) + 'px'; box.style.top = clamp(y, 8, Math.max(8, innerHeight - h - 8)) + 'px';
  from?.setAttribute('aria-expanded', true);
  (box.querySelector('[role][aria-checked=true]') || box.querySelector('button')).focus({ preventScroll: true });
  box.onkeydown = e => {
    e.stopPropagation();
    const all = [...box.querySelectorAll('button')], k = all.indexOf(document.activeElement), n = { ArrowDown: k + 1, ArrowRight: k + 1, ArrowUp: k - 1, ArrowLeft: k - 1, Home: 0, End: all.length - 1 }[e.key];
    if (n !== undefined) { e.preventDefault(); all.at(n % all.length).focus(); }
    if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); closePop(true); }
  };
}
addEventListener('pointerdown', e => { if (pmenu && !pmenu.box.contains(e.target) && !pmenu.from?.contains(e.target)) closePop(); }, true);
addEventListener('resize', () => closePop()); addEventListener('blur', () => closePop());
addEventListener('scroll', e => { if (pmenu && !pmenu.box.contains(e.target)) closePop(); }, true);
addEventListener('contextmenu', e => { // 브라우저 기본 메뉴 대신: 글자를 다루는 곳에서만 남긴다
  if (!e.target.closest('input,[contenteditable]') && !String(getSelection())) e.preventDefault();
});
function ask({ title, text = '', input, value = '', ok, danger }) { // 확인이면 true(입력이 있으면 그 글), 그만두면 null
  const d = $('ask'), f = d.querySelector('form'), inp = d.querySelector('input'), yes = d.querySelector('.primary'), no = d.querySelector('.no');
  d.querySelector('h2').textContent = title; d.querySelector('p').textContent = text; d.querySelector('p').hidden = !text;
  inp.hidden = !input; inp.type = input || 'text'; inp.value = value; inp.setAttribute('aria-label', title);
  yes.textContent = ok; yes.classList.toggle('danger', !!danger); d.returnValue = '';
  let answer = null;
  return new Promise(done => {
    f.onsubmit = () => { answer = input ? inp.value : true; };
    no.onclick = () => d.close(); d.onclose = () => { inp.value = ''; done(answer); };
    d.showModal(); (input ? inp : danger ? no : yes).focus(); if (input) inp.select();
  });
}
for (const d of [$('settings'), $('ask')]) d.onpointerdown = e => { // 바깥을 누르면 닫고, 그 자리가 창 단추면 바로 눌러 준다
  if (e.target !== d) return;
  const r = d.getBoundingClientRect();
  if (e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) return;
  e.preventDefault(); d.close(); document.elementFromPoint(e.clientX, e.clientY)?.closest('.win button')?.click();
};

/* ───────── 태그 ───────── */
const TAG_COLORS = { 빨강: '#e5534b', 주황: '#e8973a', 노랑: '#d8b62c', 초록: '#4caf7a', 파랑: '#3f8fd6', 보라: '#8e63ce', 회색: '#8a8f86' };
let tags = []; // { id, name, color }
try { tags = JSON.parse(localStorage.tags || '[]'); } catch {}
const saveTags = () => { try { localStorage.tags = JSON.stringify(tags); } catch (e) { console.error(e); toast('태그를 저장하지 못했습니다.'); } };
const tagsOf = b => tags.filter(t => b.tags?.includes(t.id));
function dotEl(c, name) { const i = el('i', 'dt'); i.style.setProperty('--c', c); if (name) { i.title = name; i.setAttribute('role', 'img'); i.setAttribute('aria-label', '태그 ' + name); } return i; }
const redraw = () => { drawViews(); drawShelf(); };
function toggleTag(b, id, on = !b.tags?.includes(id)) { b.tags = (b.tags || []).filter(x => x !== id); if (on) b.tags.push(id); save(b); redraw(); }
const freeColor = () => Object.values(TAG_COLORS).find(c => !tags.some(t => t.color === c)) || Object.values(TAG_COLORS)[tags.length % 7];
async function nameTag(t, b) { // t가 없으면 새 태그. b가 있으면 만들자마자 그 책에 붙인다
  const color = t?.color || freeColor();
  const done = v => {
    const name = (v || '').trim().normalize('NFC');
    if (name && name !== t?.name) {
      if (tags.some(x => x !== t && x.name === name)) toast(`‘${name}’ 태그가 이미 있습니다.`);
      else {
        if (t) t.name = name; else tags.push(t = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name, color });
        saveTags(); if (b) return toggleTag(b, t.id, true);
      }
    }
    redraw();
  };
  if (innerWidth <= 900) return done(await ask({ title: t ? '태그 이름 바꾸기' : '새 태그', input: 'text', value: t?.name || '', ok: t ? '바꾸기' : '만들기' }));
  const row = el('div', 'edit'), inp = el('input', '', { value: t?.name || '', placeholder: '태그 이름', maxLength: 20 }); let over = false;
  inp.setAttribute('aria-label', '태그 이름'); row.append(dotEl(color), inp);
  const end = v => { if (over) return; over = true; done(v); };
  inp.onkeydown = e => { e.stopPropagation(); if (e.isComposing) return; if (e.key === 'Enter') end(inp.value); if (e.key === 'Escape') end(null); };
  inp.onblur = () => end(inp.value);
  const old = t && $('tags').querySelector(`[data-view="tag:${t.id}"]`); if (old) old.replaceWith(row); else $('tags').append(row);
  row.scrollIntoView({ block: 'nearest' }); inp.focus(); inp.select();
}
function dropTag(t) {
  const at = tags.indexOf(t), had = books.filter(b => b.tags?.includes(t.id)), cut = b => { b.tags = b.tags.filter(x => x !== t.id); return save(b); };
  tags.splice(at, 1); saveTags(); had.forEach(cut); if (view === 'tag:' + t.id) view = 'all'; redraw();
  toast(`‘${t.name}’ 태그를 지웠습니다.`, ['되돌리기', () => {
    tags.splice(at, 0, t); saveTags(); for (const o of had) { const b = books.find(x => x.id === o.id); if (b) { b.tags = [...(b.tags || []), t.id]; save(b); } } redraw();
  }]);
}
function tagMenu(t, at) {
  const row = el('div', 'colors');
  for (const [n, c] of Object.entries(TAG_COLORS)) {
    const b = el('button', '', { title: n }); b.append(dotEl(c)); b.setAttribute('aria-label', n); b.setAttribute('aria-pressed', t.color === c);
    b.onclick = () => { closePop(); t.color = c; saveTags(); redraw(); };
    row.append(b);
  }
  openPop([{ label: '이름 바꾸기', run: () => nameTag(t) }, { head: '색' }, { node: row }, '-', { label: '태그 지우기', danger: true, run: () => dropTag(t) }], at);
}
function bookMenu(b, at) {
  openPop([{ label: '펼치기', run: () => openBook(b.id) }, '-', { head: '태그' },
    ...tags.map(t => ({ label: t.name, dot: t.color, checked: !!b.tags?.includes(t.id), keep: true, run: () => toggleTag(b, t.id) })),
    { label: '새 태그…', icon: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>', run: () => nameTag(null, b) }, '-',
    { label: '파일로 저장', run: () => saveCopy(b) },
    { label: '책장에서 빼기', danger: true, run: () => dropBook(b) }], at);
}

/* ───────── 책장 ───────── */
let books = [], view = 'all';
const isDone = b => b.pages > 1 ? b.last >= b.pages - 1 && b.last > 1 : !!b.seen;
const isReading = b => !isDone(b) && (b.last > 1 || !!b.seen);
const progress = b => isDone(b) ? 1 : b.last > 1 ? b.last / b.pages : 0;
const notesOf = (b, kind) => kind === 'marks' ? b.marks.map(n => ({ page: n, text: '책갈피', c: 'var(--red)', at: b.markAt?.[b.marks.indexOf(n)] }))
  : b.annots.filter(a => a.type === kind && (kind === 'hl' || a.text.trim())).sort((x, y) => x.page - y.page).map(a => ({ page: a.page, text: a.text || '형광펜으로 칠한 곳', c: css(a.color), id: a.id }));

async function drawLibrary() {
  const all = (await db('books', 'readonly', s => s.getAll())).sort((a, b) => b.opened - a.opened);
  books = all;
  drawViews(); drawShelf();
}
function drawViews() {
  const n = { all: books.length, reading: books.filter(isReading).length, done: books.filter(isDone).length };
  for (const k of ['marks', 'hl', 'note']) n[k] = books.reduce((t, b) => t + notesOf(b, k).length, 0);
  $('tags').replaceChildren(...tags.map(t => {
    const b = el('button', '', { title: t.name }); b.dataset.view = 'tag:' + t.id;
    n['tag:' + t.id] = books.filter(x => x.tags?.includes(t.id)).length;
    b.append(dotEl(t.color), el('span', '', { textContent: t.name }), el('em'));
    b.onclick = e => { if (touch && view === b.dataset.view) return tagMenu(t, b); if (e.detail === 2) return nameTag(t); view = b.dataset.view; redraw(); };
    b.oncontextmenu = e => { e.preventDefault(); tagMenu(t, spot(e, b)); };
    return b;
  }));
  for (const b of $('views').querySelectorAll('[data-view]')) {
    b.querySelector('em').textContent = n[b.dataset.view]; b.setAttribute('aria-current', b.dataset.view === view);
    if (b.dataset.view === view) $('viewName').textContent = b.title;
  }
}
function coverEl(b) { const c = el('span', 'cover'); c.append(el('img', '', { src: b.cover, alt: '' })); return c; }
function meterEl(b) { const m = el('span', 'meter'), i = el('i'); i.style.width = progress(b) * 100 + '%'; m.append(i); return m; }
const spot = (e, node) => { // 오른쪽 클릭한 자리. 키보드 메뉴 키면 그 단추 아래
  if (e.clientX || e.clientY) return { x: e.clientX, y: e.clientY };
  const r = node.getBoundingClientRect(); return { x: r.left + 12, y: Math.min(r.bottom, r.top + 60) };
};
async function shareCopy(b, data) { // 휴대폰에서는 공유 창을 띄운다. 거기서 ‘파일에 저장’을 고를 수 있다
  const f = new File([data], `${b.name}.${b.kind || 'pdf'}`, { type: b.kind ? 'text/plain' : 'application/pdf' });
  if (!navigator.canShare?.({ files: [f] })) return false;
  try { await navigator.share({ files: [f] }); } catch (e) { if (e.name !== 'AbortError') { console.error(e); return false; } }
  return true;
}
async function saveCopy(b) { // 보관해 둔 파일을 넣을 때 그대로 꺼낸다. 저장할 곳은 스륵.exe가 묻는다
  const data = await db('files', 'readonly', s => s.get(b.id)); if (!data) return toast('보관된 파일을 찾지 못했습니다.');
  if (touch && await shareCopy(b, data)) return;
  const pics = b.kind === 'md' && await db('files', 'readonly', s => s.get(b.id + '/pics'));
  savedNote = pics ? ' 그림은 함께 저장되지 않습니다.' : '';
  const url = URL.createObjectURL(new Blob([data], { type: 'application/octet-stream' })), a = el('a', '', { href: url, download: `${b.name}.${b.kind || 'pdf'}` });
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 600000); // 저장 창을 오래 띄워 두어도 끊기지 않게
}
let savedNote = '';
async function dropBook(b) {
  if (!await ask({ title: '책장에서 뺄까요?', text: `"${b.name}"의 책갈피, 형광펜, 메모도 함께 지워집니다. 원본 파일이 이미 없다면 먼저 ‘파일로 저장’을 해 두세요.`, ok: '빼기', danger: true })) return;
  await db('books', 'readwrite', s => s.delete(b.id));
  await db('files', 'readwrite', s => { s.delete(b.id + '/pics'); return s.delete(b.id); });
  drawLibrary();
}
function moreButton(b, box) { // 책 위에 마우스를 올리면 나오는 메뉴 단추. 오른쪽 클릭도 같은 메뉴
  const m = el('button', 'more', { innerHTML: '<svg viewBox="0 0 24 24"><path d="M5 12h.010M12 12h.010M19 12h.010" stroke-width="3"/></svg>', title: '태그, 저장, 빼기' });
  m.setAttribute('aria-label', `${b.name} 메뉴`); m.setAttribute('aria-haspopup', 'menu');
  m.onclick = () => bookMenu(b, m);
  box.oncontextmenu = e => { e.preventDefault(); bookMenu(b, spot(e, box)); };
  return m;
}
const nameEl = b => { const t = el('b', '', { title: b.name }); t.append(...tagsOf(b).map(x => dotEl(x.color, x.name)), b.name); return t; };
function heroEl(b) { // 마지막으로 읽던 책
  const box = el('div', 'hero'), open = el('button', 'open'), txt = el('span', 'txt');
  const left = b.pages - b.last;
  txt.append(nameEl(b), meterEl(b), el('small', '', { textContent:
    isDone(b) ? `완독한 책입니다. 전체 ${b.pages}쪽` : b.last > 1 ? `${b.last}쪽까지 읽었고 ${left}쪽 남았습니다` : `전체 ${b.pages}쪽` }));
  open.append(coverEl(b), txt, el('span', 'primary', { textContent: isDone(b) ? '다시 펴기' : b.last > 1 ? '이어 읽기' : '읽기 시작' }));
  open.onclick = () => openBook(b.id);
  box.append(open, moreButton(b, box));
  return box;
}
function cardEl(b) {
  const box = el('div', 'book-card'), open = el('button', 'open'), slot = el('span', 'slot'), small = el('small');
  slot.append(coverEl(b));
  if (isReading(b)) small.append(meterEl(b));
  small.append(isDone(b) ? '완독' : isReading(b) ? Math.max(1, Math.round(progress(b) * 100)) + '%' : '새 책');
  open.append(slot, nameEl(b), small);
  open.onclick = () => openBook(b.id);
  box.append(open, moreButton(b, box));
  return box;
}
function drawShelf() {
  const q = $('search').value.trim().normalize('NFC').toLowerCase(), notes = ['marks', 'hl', 'note'].includes(view);
  $('empty').hidden = books.length > 0;
  $('sort').hidden = notes;
  $('hero').replaceChildren(); $('allNotes').replaceChildren(); $('shelf').replaceChildren(); $('found').hidden = true;
  const say = t => { $('found').textContent = t; $('found').hidden = false; };
  if (!books.length) return;
  let list = books.filter(b => b.name.normalize('NFC').toLowerCase().includes(q));
  if (notes) {
    for (const b of list) {
      const items = notesOf(b, view); if (!items.length) continue;
      $('allNotes').append(el('h3', '', { textContent: b.name }), ...items.map(i => rowEl(i, () => openBook(b.id, i.page, i.id, i.at))));
    }
    if (!$('allNotes').children.length) say(q ? '이 이름의 책에는 남긴 것이 없습니다.' : { marks: '꽂아 둔 책갈피가 없습니다.', hl: '형광펜으로 칠한 곳이 없습니다.', note: '남긴 메모가 없습니다.' }[view]);
    return;
  }
  if (view === 'reading') list = list.filter(isReading); else if (view === 'done') list = list.filter(isDone);
  else if (view.startsWith('tag:')) list = list.filter(b => b.tags?.includes(view.slice(4)));
  if (view === 'all' && !q) { $('hero').append(heroEl(books[0])); list = list.filter(b => b !== books[0]); }
  if ($('sort').value === 'name') list.sort((a, b) => a.name.localeCompare(b.name, 'ko', { numeric: true }));
  if ($('sort').value === 'progress') list.sort((a, b) => progress(b) - progress(a));
  if (q) say(list.length ? `‘${$('search').value.trim()}’ 검색 결과 ${list.length}권` : '찾는 이름의 책이 없습니다.');
  else if (!list.length && view !== 'all') say(view === 'reading' ? '읽고 있는 책이 없습니다.' : view === 'done' ? '아직 완독한 책이 없습니다.' : '이 태그를 붙인 책이 없습니다. ' + (touch ? '책 위의 점 세 개 단추로' : '책을 오른쪽 클릭해서') + ' 태그를 붙여 보세요.');
  $('shelf').append(...list.map(cardEl));
}
function rowEl(i, go) { // 목록 한 줄: 색 띠, 내용, 쪽 번호
  const row = el('div', 'it'), b = el('button', 'go'), sp = el('span', '', { textContent: i.text });
  row.style.setProperty('--c', i.c); sp.style.flex = 1;
  b.append(sp, el('em', '', { textContent: i.page + '쪽' })); b.onclick = go;
  row.append(b);
  return row;
}

/* md의 그림: 함께 놓은 파일에서 찾고, 없으면 스륵.exe가 md 파일이 있는 폴더에서 읽어 준다 */
const picWait = new Map(); let picAsk = 0;
async function gatherPics(file, srcs, near) {
  const got = {}, rest = [];
  for (const s of srcs) {
    if (/^([a-z][a-z\d+.-]+:|\/\/)/i.test(s) || !picType(s)) continue;
    const base = s.split('/').pop().normalize('NFC').toLowerCase(), f = near.find(f => f.name.normalize('NFC').toLowerCase() === base);
    if (f) got[s] = new Blob([await f.arrayBuffer()], { type: picType(s) }); else rest.push(s);
  }
  if (!rest.length || !host?.postMessageWithAdditionalObjects) return got;
  const id = String(++picAsk);
  await new Promise(ok => {
    let t; const done = () => { clearTimeout(t); picWait.delete(id); ok(); }, wait = () => { clearTimeout(t); t = setTimeout(done, 8000); };
    picWait.set(id, (i, data) => { if (i === undefined) return done(); wait(); if (data) got[rest[i]] = new Blob([bytes(data)], { type: picType(rest[i]) }); });
    wait(); host.postMessageWithAdditionalObjects(['pics', id, ...rest].join('\n'), [file]);
  });
  return got;
}

async function addFiles(files) {
  const kindOf = f => /\.pdf$/i.test(f.name) || f.type === 'application/pdf' ? 'pdf' : /\.(md|markdown)$/i.test(f.name) ? 'md' : /\.(txt|text|log)$/i.test(f.name) || f.type === 'text/plain' ? 'txt' : null;
  const docs = [...files].filter(kindOf), near = [...files].filter(f => picType(f.name)); // near: md와 함께 끌어다 놓은 그림
  if (!docs.length) return toast('PDF, txt, md 파일을 열 수 있습니다.');
  let last;
  for (const f of docs) {
    toast(`"${f.name}" 여는 중…`, null, 60000);
    try {
      const buf = await f.arrayBuffer(), kind = kindOf(f);
      const id = (kind === 'pdf' ? '' : kind + '-') + [...new Uint8Array(await crypto.subtle.digest('SHA-256', buf))].map(x => x.toString(16).padStart(2, '0')).join('');
      const doc = kind === 'pdf' ? null : openText(buf, kind); if (doc && !doc.text.trim()) throw new Error('빈 파일');
      if (kind === 'md') { // 같은 파일을 다시 넣으면 그림도 다시 찾는다
        const got = await gatherPics(f, doc.srcs(), near), old = await db('files', 'readonly', s => s.get(id + '/pics'));
        if (Object.keys(got).length) await db('files', 'readwrite', s => s.put({ ...old, ...got }, id + '/pics'));
      }
      if (!await db('books', 'readonly', s => s.get(id)) && doc) {
        const free = await loadPics(doc, await db('files', 'readonly', s => s.get(id + '/pics'))); doc.layout(typeOf(kind)); free();
        const name = f.name.replace(/\.[^.]+$/, '').normalize('NFC'), cloth = CLOTH[parseInt(id.slice(kind.length + 1, kind.length + 7), 16) % CLOTH.length];
        await db('files', 'readwrite', s => s.put(buf, id));
        await db('books', 'readwrite', s => s.put({
          id, kind, name, pages: doc.numPages, cloth, cover: textCover(name, kind, cloth),
          last: 1, lastAt: 0, opened: Date.now(), coverAlone: false, marks: [], markAt: [], annots: [],
        }));
      } else if (kind === 'pdf' && !await db('books', 'readonly', s => s.get(id))) {
        const pdf = await loadPdf(buf.slice(0));
        try {
          const page = await pdf.doc.getPage(1), v = page.getViewport({ scale: 1 });
          const view = page.getViewport({ scale: 360 / Math.max(v.width, v.height) });
          const c = el('canvas', '', { width: view.width, height: view.height });
          await page.render({ canvasContext: c.getContext('2d'), viewport: view }).promise;
          await db('files', 'readwrite', s => s.put(buf, id));
          await db('books', 'readwrite', s => s.put({
            id, name: f.name.replace(/\.pdf$/i, ''), pages: pdf.doc.numPages, cover: c.toDataURL('image/jpeg', .85),
            last: 1, opened: Date.now(), coverAlone: coverDefault(), marks: [], annots: [],
          }));
        } finally { pdf.close(); }
      }
      last = id;
      hideToast();
    } catch (e) {
      console.error(e);
      toast(e.name === 'QuotaExceededError' ? '저장 공간이 부족해 책을 넣지 못했습니다.' : e.message === '빈 파일' ? `"${f.name}"에 글이 없습니다.` : e.message === '글자 문서가 아님' ? `"${f.name}"은(는) 글자 문서가 아닙니다.` : `"${f.name}"을(를) 열지 못했습니다. 파일이 손상됐거나 비밀번호가 맞지 않습니다.`);
    }
  }
  if (last && docs.length === 1) openBook(last); else if ($('reader').hidden) drawLibrary();
}

/* ───────── 읽기 상태 ───────── */
let book = null, pdf = null;      // 저장되는 책 정보 / 열린 문서
const phone = touch && (narrow || window.name === 'touch-preview' || Math.min(screen.width, screen.height) < 600); // 휴대폰은 늘 화면을 꽉 채운 한 쪽만 보여 준다. 책 모양과 두 쪽 보기는 없다
document.documentElement.classList.toggle('phone', phone);
let fill = phone; try { fill ||= localStorage.look === 'fill'; } catch {} // 꽉 차게 보기
let ratio = .7, W = 0, H = 0;     // 한 쪽의 가로세로비와 화면 크기
let zoom = 1, cur = 0, want = 0;  // 배율, 보이는 펼침, 가려는 펼침
let gen = 0, nav = 0;             // 크기 변경 세대, 이동 요청 번호
let flip = null;                  // 진행 중인 책장 넘김
let tool = null, color = 'yellow';
let undo = [];
const cache = new Map();          // 쪽 → {canvas, gen, p}

/* 여백 줄이기: 휴대폰에서 꽉 차게 볼 때 PDF의 흰 여백을 화면 밖으로 밀어 글자를 키운다. 쪽 안의 좌표는 그대로라 형광펜과 메모 자리가 맞는다 */
let trimOn = true; try { trimOn = localStorage.trim !== 'off'; } catch {}
let snug = false, tall = false, lift = 0; // snug: 여백을 줄인 상태, tall: 눕힌 휴대폰에서 한 쪽을 크게 펴고 위아래로 미는 상태, lift: 위아래로 옮긴 거리
const bounds = new Map(); // 쪽 → 내용이 있는 곳 [왼쪽, 위, 오른쪽, 아래] (쪽 크기에 대한 비율)
function boundsOf(c) {
  const w = 480, h = Math.max(1, Math.round(w * c.height / c.width)), x = el('canvas', '', { width: w, height: h }).getContext('2d', { willReadFrequently: true });
  x.imageSmoothingQuality = 'high'; x.drawImage(c, 0, 0, w, h);
  const d = x.getImageData(0, 0, w, h).data, lum = i => d[i * 4] * .3 + d[i * 4 + 1] * .59 + d[i * 4 + 2] * .11;
  const mx = Math.ceil(w * .045), my = Math.ceil(h * .035); // 스캔할 때 생긴 가장자리 줄은 보지 않는다. 그림이 가장자리까지 찼으면 이 안쪽에서도 드러난다
  const corner = [[mx, my], [w - 1 - mx, my], [mx, h - 1 - my], [w - 1 - mx, h - 1 - my]].map(([i, j]) => lum(j * w + i)), bg = Math.max(...corner);
  if (Math.min(...corner) < 205 || bg - Math.min(...corner) > 30) return [0, 0, 1, 1]; // 바탕에 색이나 그림이 깔린 쪽
  const cols = new Uint16Array(w), rows = new Uint16Array(h);
  for (let j = my; j < h - my; j++) for (let i = mx; i < w - mx; i++) if (bg - lum(j * w + i) > 30) { cols[i]++; rows[j]++; }
  const runs = []; // 글이 있는 세로 띠. 본문과 떨어진 가는 띠(쪽 옆의 장 표시, 먼지)는 본문으로 세지 않는다
  for (let i = 0; i < w; i++) if (cols[i] > 2) { const r = runs.at(-1); if (r && i - r[1] < w * .03) r[1] = i; else runs.push([i, i]); }
  const thin = r => r[1] - r[0] < w * .04;
  while (runs.length > 1 && thin(runs[0])) runs.shift();
  while (runs.length > 1 && thin(runs.at(-1))) runs.pop();
  const a = runs[0]?.[0] ?? -1, z = runs.at(-1)?.[1], t = rows.findIndex(v => v > 1), b = rows.findLastIndex(v => v > 1);
  return a < 0 || t < 0 ? null : [a / w, t / h, (z + 1) / w, (b + 1) / h]; // 빈 쪽은 null
}
async function measureTrim(doc, ratio) { // 책 전체에서 고르게 뽑은 쪽으로 글이 놓이는 자리를 잰다. 왼쪽 면과 오른쪽 면은 따로 본다
  const N = doc.numPages, got = [], w = 480, h = Math.round(w / ratio);
  for (const n of new Set(Array.from({ length: 8 }, (_, i) => clamp(Math.round(N * (.1 + i * .11)) + i % 2, 1, N)))) {
    const page = await doc.getPage(n), v = page.getViewport({ scale: 1 }), s = Math.min(w / v.width, h / v.height), c = el('canvas', '', { width: w, height: h });
    await page.render({ canvasContext: c.getContext('2d'), viewport: page.getViewport({ scale: s, offsetX: (w - v.width * s) / 2, offsetY: (h - v.height * s) / 2 }) }).promise;
    const b = boundsOf(c); if (b && b[2] - b[0] < .93) got.push({ n, b });
  }
  if (got.length < 3) return { cw: 1, v: 3 };
  const mid = a => a.sort((x, y) => x - y)[a.length >> 1], wide = got.map(g => g.b[2] - g.b[0]).sort((x, y) => x - y), cw = wide[Math.floor((wide.length - 1) * .8)];
  const side = k => { const a = got.filter(g => g.n % 2 === k && g.b[2] - g.b[0] > cw * .85).map(g => g.b[0] + cw / 2); return a.length ? mid(a) : null; }, e = side(0), o = side(1);
  return { v: 3, cw, ls: got.filter(g => g.b[2] - g.b[0] > cw * .85).map(g => g.b[0]), cx: [e ?? o ?? .5, o ?? e ?? .5], top: Math.min(...got.map(g => g.b[1])), end: Math.max(...got.map(g => g.b[3])) };
}
function midOf(n) { // 글 덩어리의 가운데. 스캔이 조금씩 밀린 쪽도 글의 왼쪽 선이 같은 자리에 오게 쪽마다 잰 값을 쓴다
  const t = book.trim, b = bounds.get(n), w = b && b[2] - b[0];
  // 글이 폭을 거의 채운 쪽은 잰 값을 그대로 믿고, 짧은 글이나 넓은 그림은 다른 쪽에서 본 자리와 맞을 때만 믿는다
  return b && (w > t.cw * .85 && w < t.cw * 1.08 || t.ls.some(x => Math.abs(x - b[0]) < .02)) ? b[0] + t.cw / 2 : t.cx[n % 2];
}
const canTrim = () => touch && single && fill && trimOn && !book.kind && book.trim?.cw < .93;
let whole = 0; // 두 번 눌러 통째로 보고 있는 쪽. 다른 쪽으로 넘기면 풀린다
function unWhole() { if (whole) { whole = 0; layout(); } }
function spills(n) { // 그림이 여백까지 차서 양옆이 화면 밖으로 나가는 쪽인지
  const b = bounds.get(n), t = book.trim; if (!b) return false;
  const [aw, ah] = touchRoom(), h = snugH(aw, ah), x = aw / (h * ratio) / 2, y = ah / h / 2, m = midOf(n), v = (t.top + t.end) / 2; // 화면에 들어오는 범위의 절반
  return b[0] < m - x || b[2] > m + x || (!tall && (b[1] < v - y || b[3] > v + y));
}
function snugH(aw, ah) { // 여백을 줄였을 때 쪽의 높이
  const t = book.trim, w = tall ? Math.min(aw, 640) : aw, h = w / Math.min(1, t.cw + 36 / w) / ratio;
  return tall ? h : Math.max(Math.min(ah, aw / ratio), Math.min(h, (ah - 16) / (t.end - t.top)));
}
const wantSnug = () => canTrim() && whole !== visible()[0]; // 넘길 때마다 크기가 달라지지 않게 모든 쪽을 같은 크기로 편다

const spreadCount = () => single ? book.pages : book.coverAlone ? Math.floor(book.pages / 2) + 1 : Math.ceil(book.pages / 2);
const spreadOf = p => single ? p - 1 : book.coverAlone ? Math.floor(p / 2) : Math.floor((p - 1) / 2);
function pagesOf(s) {
  if (single) return [null, s >= 0 && s < book.pages ? s + 1 : null]; // 오른쪽 자리에만 쪽이 놓인다
  const l = book.coverAlone ? s * 2 : s * 2 + 1, ok = p => p >= 1 && p <= book.pages ? p : null;
  return [ok(l), ok(l + 1)];
}
const visible = () => pagesOf(cur).filter(Boolean);

/* 글자 문서: 기록은 글 속 위치로 남기고, 쪽 번호와 형광펜 상자는 쪽을 나눌 때마다 다시 구한다 */
const TYPE0 = { txt: { font: 'serif', size: 17, gap: 1, edge: 1 }, md: { font: 'sans', size: 15, gap: 1, edge: 1 } };
function typeOf(kind) {
  let t = {}; try { t = JSON.parse(localStorage['type-' + kind] || '{}'); } catch {}
  const d = TYPE0[kind], pick = (v, list, or) => list.includes(v) ? v : or;
  return { font: pick(t.font, ['serif', 'sans'], d.font), size: clamp(Math.round(t.size) || d.size, 11, 36), gap: pick(t.gap, [0, 1, 2], d.gap), edge: pick(t.edge, [0, 1, 2], d.edge) };
}
function placeAll() {
  if (!book?.kind) return;
  const doc = pdf.doc;
  book.pages = doc.numPages; book.last = doc.pageAt(book.lastAt || 0);
  book.markAt = [...new Map(book.markAt.map(at => [doc.pageAt(at), at])).values()].sort((x, y) => x - y); book.marks = book.markAt.map(at => doc.pageAt(at));
  book.annots.forEach(placeOne);
}
function placeOne(a) {
  const doc = pdf.doc;
  if (a.type === 'hl' && a.text && doc.text.slice(a.from, a.to).trim().replace(/\s+/g, ' ') !== a.text && a.text.length < 2000) { // 읽는 방식이 바뀌어 위치가 어긋났으면 가장 가까운 같은 글로 옮긴다
    const all = [...doc.text.matchAll(new RegExp(a.text.split(' ').map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+'), 'g'))].sort((x, y) => Math.abs(x.index - a.from) - Math.abs(y.index - a.from));
    if (all[0]) { a.from = all[0].index; a.to = a.from + all[0][0].length; }
  }
  if (a.type === 'hl') { a.page = doc.pageAt(a.from); a.rects = doc.rects(a.from, a.to, a.page); if (!a.rects.length) a.rects = [[0, doc.yOf(a.from), 0, 0]]; }
  else { a.page = doc.pageAt(a.at); a.y = clamp(doc.yOf(a.at) + a.dy, 0, .96); }
}
function anchorNote(a) { if (book.kind) { a.at = pdf.doc.near(a.page, a.y); a.dy = a.y - pdf.doc.yOf(a.at); } } // 메모는 바로 위 줄에 매어 둔다
const rectsOn = (a, n) => !book.kind ? a.page === n ? a.rects : [] : a.page > n ? [] : pdf.doc.rects(a.from, a.to, n);
function showTotal() { $('total').textContent = book.pages; document.querySelector('.pg').style.setProperty('--d', String(book.pages).length); } // 가장 긴 쪽수만큼 자리를 잡아 제목이 움직이지 않는다

async function openBook(id, page, mark, at) { // page: 읽던 곳 대신 펼 쪽, mark: 거기서 반짝여 보여 줄 표시, at: 글 속 위치
  if (book) await closeBook();
  let b, data, p;
  try { b = await db('books', 'readonly', s => s.get(id)); data = await db('files', 'readonly', s => s.get(id)); } catch (e) { console.error(e); return toast('책을 꺼내지 못했습니다. 앱을 닫았다가 다시 열어 주세요.'); }
  if (!b || !data) { toast('보관된 책을 찾지 못했습니다. 파일을 다시 넣어 주세요.'); $('reader').hidden = true; $('library').hidden = false; return drawLibrary(); }
  try { if (b.kind) { const doc = openText(data, b.kind), free = await loadPics(doc, await db('files', 'readonly', s => s.get(id + '/pics'))); doc.layout(typeOf(b.kind)); p = { doc, close: free }; } else p = await loadPdf(data); } catch (e) { console.error(e); return toast('이 책을 열지 못했습니다.'); }
  // 앞쪽 몇 장에서 가장 흔한 비율을 책 크기로 쓴다
  const seen = {};
  for (let i = 1; i <= Math.min(6, p.doc.numPages); i++) {
    const v = (await p.doc.getPage(i)).getViewport({ scale: 1 }), k = (v.width / v.height).toFixed(3);
    seen[k] = (seen[k] || 0) + 1;
  }
  ratio = b.kind ? PW / PH : +Object.entries(seen).sort((x, y) => y[1] - x[1])[0][0];
  book = b; pdf = p; zoom = 1; undo = []; cache.clear();
  book.opened = Date.now(); book.seen = true;
  if (book.kind) {
    const to = at ?? (mark ? (m => m?.from ?? m?.at)(book.annots.find(m => m.id === mark)) : undefined); if (to !== undefined) book.lastAt = to;
    placeAll();
  } else if (page) book.last = page;
  bounds.clear(); whole = 0;
  if (touch && !b.kind && b.trim?.v !== 3) try { toast('화면에 맞게 여백을 재는 중…', null, 60000); b.trim = await measureTrim(p.doc, ratio); } catch (e) { console.error(e); b.trim = { cw: 1, v: 3 }; } finally { hideToast(); }
  paint($('reader'), await toneOf(b));
  cur = want = spreadOf(clamp(book.last, 1, book.pages));
  $('library').hidden = true; $('reader').hidden = false;
  $('title').textContent = document.title = book.name;
  showTotal(); $('reader').classList.toggle('text', !!book.kind); closeType();
  $('btnCover').setAttribute('aria-checked', book.coverAlone);
  setTool(null); setFree(false);
  layout(); save(book); drawList(); flashBars();
  if (mark) flash(mark);
  if (!page && book.last > 1) toast(`읽던 곳(${book.last}쪽)을 펼쳤습니다.`);
}

async function closeBook() {
  document.activeElement?.blur();
  settle(); clearTimeout(saveTimer);
  hidePop(); closeMenu(); closeType(); clearThumbs(); gen++; paused = [];
  for (const e of cache.values()) if (!e.done) e.task?.cancel();
  await save(book);
  const p = pdf; book = pdf = null; cache.clear(); $('book').replaceChildren();
  p.close();
}
async function toLibrary() {
  await closeBook();
  if (document.fullscreenElement) document.exitFullscreen();
  $('reader').hidden = true; $('library').hidden = false; document.title = '스륵';
  drawLibrary();
}

/* ───────── 쪽 그리기 ───────── */
const snap = v => Math.round(v * devicePixelRatio) / devicePixelRatio;
let laid = ''; // 마지막으로 맞춘 화면 크기
function layout(anchor, wait = 0) { // anchor: 확대할 때 제자리에 머물 화면 위치
  if (!book) return;
  if (flip) flip.finishNow();
  hidePop();
  if (touch) fitTouch();
  const st = $('stage'), sb = st.getBoundingClientRect(), old = $('book').getBoundingClientRect();
  const ax = anchor?.x ?? sb.left + sb.width / 2, ay = anchor?.y ?? sb.top + sb.height / 2;
  const fx = old.width ? clamp((ax - old.left) / old.width, 0, 1) : .5, fy = old.height ? clamp((ay - old.top) / old.height, 0, 1) : .5;
  const wrap = st.parentElement, [aw, ah] = touch ? touchRoom() : [wrap.clientWidth - (fill ? 0 : 150), wrap.clientHeight - (fill ? 0 : 132)];
  $('reader').classList.toggle('fill', fill); $('reader').style.setProperty('--sheet', book.kind ? PAPER : '#fff');
  laid = wrap.clientWidth + 'x' + wrap.clientHeight;
  let base = Math.min(ah, aw / (single ? 1 : 2) / ratio);
  snug = wantSnug(); if (tall) base = Math.min(aw, 640) / ratio;
  if (snug) base = snugH(aw, ah);
  const h = Math.max(120, base) * zoom;
  H = Math.round(h); W = Math.round(h * ratio);
  if (book.kind) { H = snap(h); W = snap(h * ratio); } // 글자가 흐려지지 않게 화면 픽셀에 맞춘다
  Object.assign($('book').style, { width: W * 2 + 'px', height: H + 'px' }); $('book').style.setProperty('--w', W + 'px');
  st.classList.toggle('zoomed', zoom > 1); st.classList.toggle('snug', snug && zoom === 1); st.classList.toggle('tall', tall && zoom === 1);
  lift = snug && !tall && zoom === 1 && H > ah ? (.5 - (book.trim.top + book.trim.end) / 2) * H : 0;
  $('book').style.setProperty('--h', H + 'px'); $('book').style.setProperty('--cut', (snug && zoom === 1 ? Math.max(0, (W - st.clientWidth) / 2) : 0) + 'px');
  // 표지는 종이 묶음보다 조금 크게, 견출지는 남는 여백만큼만 내민다
  const out = Math.round(maxPile() + (touch ? 4 : 8)), room = zoom > 1 ? 84 : clamp((wrap.clientWidth - W * 2) / 2 - out - 4, 14, 84);
  $('book').style.setProperty('--ox', out + 'px'); $('book').style.setProperty('--tw', room + 'px'); $('book').classList.toggle('slim', room < 40);
  $('btnZoom').textContent = book.kind ? pdf.doc.type.size : Math.round(zoom * 100) + '%';
  for (const [id, pdfTip, txtTip] of [['btnOut', '축소 (−)', '글자 작게 (−)'], ['btnIn', '확대 (+)', '글자 크게 (+)'], ['btnZoom', '화면에 맞추기 (0)', '처음 크기로 (0)']]) { $(id).title = book.kind ? txtTip : pdfTip; if (id !== 'btnZoom') $(id).setAttribute('aria-label', $(id).title.slice(0, -4)); }
  gen++;
  showSpread(wait);
  Object.assign($('book').style, { left: '', top: '' });
  if (book.kind || touch) { const r = $('book').getBoundingClientRect(); Object.assign($('book').style, { left: snap(r.left) - r.left + 'px', top: snap(r.top) - r.top + 'px' }); }
  if (zoom > 1 || st.classList.contains('free')) {
    const now = $('book').getBoundingClientRect();
    st.scrollLeft += now.left + fx * now.width - ax; st.scrollTop += now.top + fy * now.height - ay;
  }
}

/* 터치 기기: 화면 방향에 따라 한 쪽 또는 두 쪽을 펴고, 글자 문서는 화면 모양대로 쪽을 다시 나눈다 */
function touchRoom() { const st = $('stage'); return [st.clientWidth - (fill ? 0 : single ? 24 : 48), st.clientHeight - (fill ? 0 : 30)]; }
function fitTouch() {
  const wrap = $('stage').parentElement, was = single, old = fill;
  fill = wantFill || wrap.clientHeight < 480; // 눕힌 휴대폰은 높이가 낮아 늘 꽉 차게 보인다
  $('btnLook').hidden = phone || wrap.clientHeight < 480;
  single = phone || wrap.clientHeight >= wrap.clientWidth && (fill || wrap.clientWidth < 700); // 태블릿은 세워 들어도 책처럼 볼 때 양쪽을 다 편다
  tall = wrap.clientHeight < 480 && wrap.clientWidth > wrap.clientHeight && !book.kind; if (tall) single = true; // 눕힌 휴대폰에 두 쪽을 넣으면 글자가 너무 작다
  $('btnTrim').hidden = !(single && fill && book.trim?.cw < .93); $('btnTrim').setAttribute('aria-checked', trimOn);
  $('reader').classList.toggle('fill', fill); $('reader').classList.toggle('single', single);
  if (fill !== old) { drawLook(); syncBars(); }
  let moved = was !== single;
  if (book.kind) {
    const [aw, ah] = touchRoom(), pw = aw / (single ? 1 : 2), k = Math.min(1, (phone && aw > ah ? 800 : 520) / pw), w = Math.round(pw * k), h = Math.max(200, Math.round(Math.min(ah * k, fill || single ? Infinity : w * 1.45))); // 펼친 책이 길쭉해지지 않게 한다
    if (Math.abs(w - PW) > 1 || Math.abs(h - PH) > 1) { setPaper(w, h); pdf.doc.layout(pdf.doc.type); placeAll(); cache.clear(); showTotal(); moved = true; }
    ratio = PW / PH;
  }
  if (moved) { cur = want = spreadOf(clamp(book.last, 1, book.pages)); clearThumbs(); drawList(); }
}

// 쪽을 W×H 상자 가운데에 맞춘 뷰포트
function fit(page, k) {
  const v = page.getViewport({ scale: 1 }), s = Math.min(W / v.width, H / v.height);
  const ox = (W - v.width * s) / 2, oy = (H - v.height * s) / 2;
  return { s, ox, oy, view: page.getViewport({ scale: s * k, offsetX: ox * k, offsetY: oy * k }) };
}

/* 스캔한 쪽을 또렷하게: 옅은 글자색을 진하게, 누런 종이는 희게 하고 획의 가장자리를 세운다. 쪽마다 느낌이 달라지지 않게 늘 같은 값을 쓴다 */
function watchScan(c) { // 쪽을 거의 다 덮는 그림이 그려지는지 지켜본다
  const x = c.getContext('2d'), draw = x.drawImage;
  x.drawImage = function (...a) { const m = this.getTransform(), [w, h] = a.length > 5 ? a.slice(7) : a.slice(3); if (Math.abs((m.a * m.d - m.b * m.c) * w * h) > c.width * c.height * .8) c.scan = true; return draw.apply(this, a); };
  return x;
}
function crisp(c) {
  const lo = 60, hi = 238, low = devicePixelRatio < 1.5;
  let w = c.width, h = c.height;
  if (low && w > W * devicePixelRatio) { // 화면 픽셀에 꼭 맞춰 줄여야 한 번 더 번지지 않는다
    const s = el('canvas', '', { width: Math.round(W * devicePixelRatio), height: Math.round(H * devicePixelRatio) }), x = s.getContext('2d');
    x.imageSmoothingQuality = 'high'; x.drawImage(c, 0, 0, s.width, s.height); c = s; w = c.width; h = c.height;
  }
  const x = c.getContext('2d'), s = x.getImageData(0, 0, w, h).data, out = new ImageData(w, h), d = out.data, am = (low ? .9 : .5) / 4, g = 255 / (hi - lo);
  let lit = 0, all = 0; for (let i = 1; i < s.length; i += 404) { all++; if (s[i] > 215) lit++; }
  if (lit < all / 2) return c; // 바탕이 어두운 쪽이나 사진은 그대로 둔다
  const lit1 = new Float32Array(w), gain = new Float32Array(w), step = Math.max(1, Math.floor(h / 120)), rad = Math.ceil(w * .008); // 세로줄마다 종이 밝기를 재서 책이 접힌 곳의 그림자를 편다
  for (let i = 0; i < w; i++) { const v = []; for (let j = 0; j < h; j += step) v.push(s[(j * w + i) * 4 + 1]); v.sort((a, b) => a - b); const m = v[Math.floor(v.length * .85)]; lit1[i] = m < 150 ? 255 : m; }
  for (let i = 0; i < w; i++) { let m = 0, n = 0; for (let j = Math.max(0, i - rad); j <= Math.min(w - 1, i + rad); j++) { m += lit1[j]; n++; } gain[i] = 255 * n / m; }
  for (let i = 0, p = 0; i < s.length; i += 4, p++) { const f = gain[p % w]; if (f > 1.004) { s[i] *= f; s[i + 1] *= f; s[i + 2] *= f; } }
  const L = new Uint8Array(w * h); for (let i = 0, p = 0; i < s.length; i += 4) L[p++] = (s[i] * 77 + s[i + 1] * 150 + s[i + 2] * 29) >> 8;
  for (let i = 0, p = 0; i < s.length; i += 4, p++) {
    const v = L[p], r = s[i], gr = s[i + 1], bl = s[i + 2], e = p >= w && p < L.length - w ? (v * 4 - L[p - 1] - L[p + 1] - L[p - w] - L[p + w]) * am : 0;
    let k = (v + e - lo) * g - v; // 밝기만 옮겨 색조를 지킨다
    if (k > 0) k *= clamp(1.5 - (Math.max(r, gr, bl) - Math.min(r, gr, bl)) / 12, 0, 1); // 색 글자는 옅어지지 않게 밝히지 않는다
    d[i] = r + k; d[i + 1] = gr + k; d[i + 2] = bl + k; d[i + 3] = 255;
  }
  x.putImageData(out, 0, 0);
  x.fillStyle = '#fff'; const mx = Math.ceil(w * .018), my = Math.ceil(h * .018); // 스캔할 때 종이 끝에 생긴 줄을 지운다
  x.fillRect(0, 0, w, my); x.fillRect(0, h - my, w, my); x.fillRect(0, 0, mx, h); x.fillRect(w - mx, 0, mx, h);
  return c;
}

let paused = []; // 책장이 움직이는 동안 미뤄 둔 그리기 작업
function resumeRender() { const q = paused; paused = []; q.forEach(f => f()); }
function dropStale() { // 지나쳐 버린 쪽은 그리다 말고 버린다
  for (const [n, e] of cache) if (!e.done && Math.min(Math.abs(spreadOf(n) - want), Math.abs(spreadOf(n) - cur)) > 2) { cache.delete(n); e.task?.cancel(); }
}
function ensure(n) {
  if (!n || !pdf) return Promise.resolve();
  const old = cache.get(n);
  if (old && old.gen === gen) return old.p;
  const ent = { gen, canvas: old?.canvas };
  cache.set(n, ent);
  if (old && !old.done) old.task?.cancel();
  const doc = pdf.doc;
  ent.p = (async () => {
    const page = await doc.getPage(n);
    if (cache.get(n) !== ent) return;
    const k = Math.min(book.kind ? devicePixelRatio : Math.max(devicePixelRatio, 1.5), Math.sqrt((!touch ? 16e6 : zoom > 1 ? 12e6 : 7e6) / (W * H)));
    let c = el('canvas', '', { width: Math.round(W * k), height: Math.round(H * k) });
    ent.task = page.render({ canvasContext: touch && !book.kind ? watchScan(c) : c.getContext('2d'), viewport: fit(page, k).view });
    ent.task.onContinue = go => { if (flip) paused.push(go); else go(); };
    await ent.task.promise;
    ent.done = true;
    if (cache.get(n) !== ent) return;
    if (canTrim() && !bounds.has(n)) bounds.set(n, boundsOf(c));
    if (c.scan) { if (flip) await new Promise(ok => paused.push(ok)); if (cache.get(n) !== ent) return; c = crisp(c); }
    ent.canvas = c;
    const pe = pageEl(n);
    if (pe) { pe.querySelector(':scope>canvas')?.remove(); pe.prepend(c); }
  })().catch(e => {
    ent.done = true;
    if (cache.get(n) === ent) { cache.delete(n); if (e.name !== 'RenderingCancelledException') console.error(e); }
  });
  return ent.p;
}
const pageEl = n => $('book').querySelector(`.page[data-n="${n}"]`);

function drawHls(layer, n) {
  layer.replaceChildren(...book.annots.filter(a => a.type === 'hl').flatMap(a => rectsOn(a, n).map(r => {
    const i = el('i'); i.dataset.id = a.id;
    i.style.cssText = `left:${r[0] * 100}%;top:${r[1] * 100}%;width:${r[2] * 100}%;height:${r[3] * 100}%;--c:${css(a.color)}`;
    return i;
  })));
}

function overlay(n) { // 형광펜과 메모
  const hls = el('div', 'hls'), notes = el('div', 'notes');
  drawHls(hls, n);
  notes.append(...book.annots.filter(a => a.page === n && a.type === 'note').map(noteEl));
  return [hls, notes];
}

function makePage(n, side) {
  if (!n) return null;
  const p = el('div', 'page ' + side); p.dataset.n = n;
  const ent = cache.get(n);
  if (ent?.canvas) p.append(ent.canvas);
  const [hls, notes] = overlay(n), rib = el('button', 'ribbon');
  rib.classList.toggle('on', book.marks.includes(n));
  rib.title = '책갈피 (B)'; rib.setAttribute('aria-label', `${n}쪽 책갈피`);
  rib.onclick = () => toggleMark(n);
  p.append(hls, notes, rib);
  return p;
}

async function addText(p, n) {
  if (book.kind) { const t = el('div', 'textLayer'); t.style.inset = 0; p.querySelector('.hls').after(t); pdf.doc.layer(t, n, W / PW); return; }
  const g = gen, doc = pdf.doc, page = await doc.getPage(n);
  const src = await page.getTextContent();
  if (g !== gen || !p.isConnected || !src.items.length) return;
  const { s, ox, oy } = fit(page, 1), t = el('div', 'textLayer');
  t.style.cssText = `left:${ox}px;top:${oy}px`;
  t.style.setProperty('--scale-factor', s);
  await pdfjsLib.renderTextLayer({ textContentSource: src, container: t, viewport: page.getViewport({ scale: s }) }).promise;
  if (g === gen && p.isConnected) p.querySelector('.hls').after(t);
}

function shiftOf(s) { const [l, r] = pagesOf(s); const h = book.kind || touch ? snap(W / 2) : W / 2; return !l ? -h + (snug && zoom === 1 && r ? snap((.5 - midOf(r)) * W) : 0) : !r ? h : 0; }
const setShift = x => { $('book').style.transform = x || lift ? `translate(${x}px,${lift}px)` : ''; };

const maxPile = () => fill ? 0 : Math.min(single ? 3 : touch ? 5 : 22, 3 + book.pages / 14);
function piles(s) { // 펼침 s에서 왼쪽·오른쪽에 쌓인 종이의 두께(px)
  const f = spreadCount() > 1 ? s / (spreadCount() - 1) : 0, max = maxPile();
  if (single) return [0, (1 - f) * max];
  return [f * max, (1 - f) * max];
}
function stackEls(s) { // 책 아래로 삐져나와 보이는 종이 묶음
  const els = ['L', 'R'].map(c => { const d = el('div', 'stack ' + c); d.style.width = W + 'px'; return d; });
  setPiles(els, piles(s));
  return els;
}
function setPiles([l, r], [a, b]) {
  l.style.transform = `scaleX(${1 + a / W})`; r.style.transform = `scaleX(${1 + b / W})`; // 책등에 붙은 채 바깥으로만 늘어난다
  l.hidden = a < .5; r.hidden = b < .5;
}

function boards(s) { // 책을 받치는 표지. 한 장만 보일 때는 그쪽만 있다
  return pagesOf(s).map((n, i) => { const d = el('div', 'board ' + 'LR'[i]); d.style.opacity = n ? 1 : 0; return d; });
}
function tagEls() { // 견출지: 지금 쪽의 표시는 그 높이에, 다른 쪽의 책갈피는 앞뒤 방향에 붙는다
  if (touch) return []; // 좁은 화면에는 붙일 여백이 없다
  const [l, r] = pagesOf(cur), sides = { L: [], R: [] };
  for (const n of book.marks) if (n !== l && n !== r) {
    const before = spreadOf(n) < cur;
    sides[before ? 'L' : 'R'].push({ far: Math.abs(spreadOf(n) - cur), y: 0, c: '#ff8f9a', text: n + '쪽', tip: n + '쪽 책갈피로 가기', go: () => goPage(n) });
  }
  for (const k of 'LR') sides[k] = sides[k].sort((a, b) => a.far - b.far).slice(0, 4); // 가까운 책갈피만
  for (const a of book.annots) {
    const k = a.page === l ? 'L' : a.page === r ? 'R' : null; if (!k || (a.type === 'note' && !a.text.trim())) continue;
    sides[k].push({ y: (a.y ?? a.rects[0][1]) * H, c: css(a.color), text: a.text.trim() || '영역', tip: a.text.trim() || '형광펜으로 칠한 곳', go: () => flash(a.id) });
  }
  return Object.entries(sides).flatMap(([k, list]) => {
    const end = H - 40, ys = [];
    let y = 30;
    list = list.sort((a, b) => a.y - b.y).slice(0, Math.max(0, Math.floor((end - 30) / 38) + 1)); // 자리가 모자라면 나머지는 옆 패널에서 본다
    for (const t of list) { ys.push(y = Math.max(y, t.y)); y += 38; }
    for (let i = ys.length - 1, max = end; i >= 0; i--, max -= 38) ys[i] = max = Math.min(ys[i], max); // 아래로 넘친 만큼 위로 당긴다
    return list.map((t, i) => {
      const b = el('button', 'tag ' + k, { textContent: t.text, title: t.tip, onclick: t.go }); b.style.top = ys[i] + 'px'; b.style.setProperty('--c', t.c);
      return b;
    });
  });
}
function drawTags() {
  if (!book || flip) return;
  $('book').querySelectorAll('.tag').forEach(t => t.remove()); $('book').append(...tagEls());
}
function flash(id) {
  document.querySelectorAll(`#book .page [data-id="${id}"]`).forEach(e => { e.classList.add('flash'); setTimeout(() => e.classList.remove('flash'), 1600); });
}

const settled = (g, c) => g === gen && c === cur && c === want && book && !flip;
function showSpread(wait = 0) {
  const [l, r] = pagesOf(cur), kids = [...boards(cur), ...stackEls(cur)], pages = [makePage(l, 'L'), makePage(r, 'R')].filter(Boolean);
  kids.push(...pages);
  for (const [side, dir, ok] of [['L', -1, cur > 0], ['R', 1, cur < spreadCount() - 1]]) if (ok && !touch) {
    const e = el('div', 'edge ' + side); e.style.setProperty('--d', side === 'L' ? 'left' : 'right');
    e.onpointerdown = ev => dragFlip(ev, dir);
    kids.push(e);
  }
  $('book').replaceChildren(...kids, ...tagEls());
  setShift(shiftOf(cur));
  updateChrome();
  const g = gen, c = cur;
  (async () => {
    // 연달아 확대하는 동안에는 기존 그림을 늘려 보여 주고, 멈춘 뒤 선명하게 다시 그린다
    if (wait) { await new Promise(ok => setTimeout(ok, wait)); if (!settled(g, c)) return; }
    await Promise.all([ensure(l), ensure(r)]);
    if (!settled(g, c)) return;
    if (canTrim() && wantSnug() !== snug) return layout();
    if (snug && !flip) setShift(shiftOf(cur)); // 방금 잰 자리로 맞춘다
    if (snug && zoom === 1 && !localStorage.wholeTip && spills(r)) { localStorage.wholeTip = 1; toast('양옆이 조금 잘린 쪽입니다. 가운데를 두 번 누르면 전체가 보입니다.'); }
    for (const p of pages) addText(p, +p.dataset.n).catch(console.error);
    // 앞뒤 장을 미리 그려 두어 넘길 때 끊기지 않게 한다
    for (const s of touch && zoom > 1.5 ? [] : [c + 1, c - 1, c + 2]) for (const n of s >= 0 && s < spreadCount() ? pagesOf(s) : []) {
      if (!settled(g, c)) return;
      await ensure(n); if (!book) return; // 그리는 사이에 책을 닫았으면 그만둔다
    }
    for (const n of cache.keys()) if (book && Math.abs(spreadOf(n) - cur) > 3 && spreadOf(n) !== want) cache.delete(n);
  })();
}

const fillSlider = () => $('slider').style.setProperty('--p', $('slider').value / Math.max(1, $('slider').max) * 100 + '%');
function updateChrome() {
  const v = visible();
  $('slider').max = spreadCount() - 1; $('slider').value = cur; fillSlider(); markThumb();
  if (document.activeElement !== $('pageInput')) $('pageInput').value = v.join('–');
  $('navPrev').disabled = cur <= 0; $('navNext').disabled = cur >= spreadCount() - 1;
  $('btnMark').setAttribute('aria-pressed', v.some(n => book.marks.includes(n)));
  const max = Math.max(1, spreadCount() - 1);
  $('ticks').replaceChildren(...book.marks.map(n => {
    const i = el('i'), f = spreadOf(n) / max; i.style.left = `calc(${f * 100}% + ${9 - f * 18}px)`; return i;
  }));
}

/* ───────── 책장 넘기기 ───────── */
const STRIPS = 14;
const slices = []; // 종이 조각 캔버스는 만들어 둔 것을 다시 쓴다
const smooth = x => { x = clamp(x, 0, 1); return x * x * (3 - 2 * x); };

// 끝에서 늘어지지 않고 탁 내려앉도록 직선을 섞는다
const turnEase = x => smooth(x) * .7 + clamp(x, 0, 1) * .3;

/* 휴대폰의 책장: 조각내지 않고 접히는 선 하나로 만다. 선의 왼쪽은 쪽을 그대로 두고, 오른쪽은 선을 따라 뒤집어 뒷면을 보여 준다. 글줄이 어긋날 이음새가 없다 */
function curlLeaf(n, leaf, move) { // n: 넘기는 쪽, move: 지금 놓인 자리에서 그 쪽의 자리까지의 거리
  const open = !tall && zoom === 1, sb = (open ? $('stage').parentElement : $('stage')).getBoundingClientRect(), left = $('book').getBoundingClientRect().left + W + move, top = $('book').getBoundingClientRect().top;
  const L = clamp(sb.left - left, 0, W), S = clamp(sb.right - left, L + 1, W) - L; // 화면에 보이는 만큼을 종이 한 장으로 본다
  const T = Math.min(0, sb.top - top), V = Math.max(H, sb.bottom - top) - T; // 쪽이 화면보다 짧아도 종이는 화면 위아래 끝까지 이어진다
  $('stage').classList.toggle('curling', open);
  const mid = (sb.top + sb.bottom) / 2 - top - T, K = 2 * (W + V), at = (x, y) => new DOMMatrix().translate(x, y);
  const box = (cls, ...kids) => { const e = el('div', cls); e.append(...kids); return e; };
  const page = makePage(n, 'R'), c = cache.get(n)?.canvas, back = el('canvas');
  if (c) { back.width = Math.round(W); back.height = Math.round(H); const x = back.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(c, 0, 0, back.width, back.height); }
  Object.assign(back.style, { left: -L + 'px', top: -T + 'px', width: W + 'px', height: H + 'px' }); page.style.cssText = `left:${-L}px;top:${-T}px;width:${W}px;height:${H}px`;
  const shade = box('cr-shade'), sheet = box('cr-back', back, shade), inB = box('cr-in', sheet), front = box('cr-clip', page), flap = box('cr-half', inB), dim = box('cr-dim'), under = box('cr-clip', dim);
  flap.style.width = flap.style.height = K + 'px';
  for (const e of [sheet, under, front]) Object.assign(e.style, { width: S + 'px', height: V + 'px' });
  for (const e of [shade, dim]) e.style.height = K + 'px';
  const all = box('cr', under, front, flap); all.style.left = L + 'px'; all.style.top = T + 'px'; front.classList.add('cr-front'); leaf.append(all);
  return {
    range: S * 1.5,
    set(t) {
      const deg = 9 * Math.sin(Math.PI * t) * Math.min(1, S / 500), fx = S + 6 - t * (S + 76); // 아래쪽 귀퉁이가 먼저 들린다
      const line = at(fx, mid).rotate(deg), A = line.translate(-K, -K / 2), inv = A.inverse(), flipX = line.multiply(new DOMMatrix([-1, 0, 0, 1, 0, 0])).multiply(line.inverse()), M = inv.multiply(flipX);
      const lean = Math.tan(deg * Math.PI / 180), x0 = fx + lean * mid, x1 = fx - lean * (V - mid); // 남은 쪽은 돌리지 않고 잘라 내기만 해야 글자가 그대로다
      front.style.clipPath = `polygon(-9px 0, ${x0}px 0, ${x1}px 100%, -9px 100%)`;
      flap.style.transform = A; inB.style.transform = M;
      const w = clamp((S - fx) * .9, 1, 150); // 말린 폭
      shade.style.transform = M.inverse().translate(K - w, 0).scale(w / 100, 1); dim.style.transform = line.translate(0, -K / 2).scale(clamp((S - fx) / 100, .05, .9), 1);
      dim.style.opacity = Math.min(1, (1 - t) * 6);
    },
  };
}
function startFlip(from, to) {
  document.activeElement?.closest?.('.note')?.querySelector('.tx').blur();
  getSelection().removeAllRanges(); hidePop();
  const a = Math.min(from, to), b = Math.max(from, to), fwd = to > from;
  const [al, ar] = pagesOf(a), [bl, br] = pagesOf(b);
  const castL = el('div', 'cast L'), castR = el('div', 'cast R'), leaf = el('div', 'leaf');
  const strips = [], w = W / STRIPS;
  let used = 0;
  // 여러 장을 한꺼번에 넘기면 장수만큼 두꺼운 묶음이 된다. 장수가 아주 많아도 44px(기본 크기 기준)을 넘지 않는다
  const T = fill ? 0 : 44 * (1 - Math.exp(-(b - a - 1) / 28)) * W / 560, LAG = .38 - .28 * Math.min(1, T / 12); // 두꺼울수록 덜 휜다
  const src = n => { const o = el('div', 'ov'); o.style.width = W + 'px'; o.append(...overlay(n)); o.querySelectorAll('.nb,.rs').forEach(x => x.remove());
    if (book.marks.includes(n)) o.append(el('div', 'ribbon on')); return o; };
  const ovF = phone ? null : src(ar), ovB = phone ? null : src(bl);
  const face = (n, ov, x, back, lap) => { // lap: 이음새가 벌어지지 않게 옆 조각과 겹치는 폭
    const f = el('div', 'face' + (back ? ' back' : '')), c = cache.get(n)?.canvas, fw = w + lap;
    f.style.width = fw + 'px';
    if (T) f.style.transform = `${back ? 'rotateY(180deg) ' : ''}translateZ(${T / 2}px)`;
    if (c) {
      // 움직이는 동안에는 화면 해상도면 충분하다
      const k = c.width / W, q = Math.min(k, devicePixelRatio, Math.sqrt(3e6 / (W * H))), cw = Math.ceil(fw * q), ch = Math.round(H * q);
      const s = slices[used] ||= el('canvas'); used++;
      if (s.width !== cw || s.height !== ch) { s.width = cw; s.height = ch; }
      s.getContext('2d', { alpha: false }).drawImage(c, x * k, 0, fw * k, c.height, 0, 0, cw, ch);
      f.append(s);
    }
    const o = ov.cloneNode(true); o.className = `ov ${back ? 'L' : 'R'}`; o.style.left = -x + 'px';
    const sh = [el('div', 'sh a'), el('div', 'sh b')]; f.append(o, ...sh);
    return [f, sh];
  };
  let parent = leaf;
  const s0 = shiftOf(a), s1 = shiftOf(b), curl = phone ? curlLeaf(ar, leaf, s0 - shiftOf(cur)) : null;
  if (phone) leaf.classList.add('flat');
  else for (let i = 0; i < STRIPS; i++) {
    const s = el('div', 'strip'); s.style.width = w + 'px'; s.style.left = i ? w + 'px' : 0;
    const lap = i < STRIPS - 1 ? 1 + T * .07 : 0;
    const [f, fs] = face(ar, ovF, i * w, false, lap), [k, ks] = face(bl, ovB, W - (i + 1) * w - lap, true, lap);
    s.append(f, k); parent.append(s); parent = s;
    strips.push({ s, fs, ks });
  }
  if (T) { // 묶음의 바깥 단면
    const d = el('div', 'block');
    d.style.cssText = `width:${T}px;left:${w - T / 2}px;transform:rotateY(90deg)`;
    parent.append(d);
  }
  const bds = boards(a), under = stackEls(from), pa = piles(a), pb = piles(b);
  $('book').replaceChildren(...[...bds, ...under, makePage(al, 'L'), makePage(br, 'R'), castL, castR, leaf].filter(Boolean));

  let t = fwd ? 0 : 1, raf = 0, done;
  const finished = new Promise(r => done = r);
  const me = {
    fwd, finished, range: curl?.range,
    set(v) { // 바깥쪽 가장자리가 먼저 들리고 안쪽이 뒤따라 휜다
      t = clamp(v, 0, 1);
      if (phone) {
        const x = shiftOf(b); setShift(x);
        leaf.style.transform = `translateX(${snap(shiftOf(a) - x)}px)`; curl.set(t);
        return;
      }
      let prev = 0;
      if (T) leaf.style.transform = `translateZ(${-T / 2 * Math.cos(Math.PI * t) ** 2}px)`; // 시작과 끝에서 바닥 쪽과 높이를 맞춘다
      const angle = i => 180 * turnEase(t * (1 + LAG) - LAG * (1 - i / (STRIPS - 1))), bend = i => Math.sin(angle(clamp(i, 0, STRIPS - 1)) * Math.PI / 180);
      strips.forEach(({ s, fs, ks }, i) => {
        const ang = angle(i);
        s.style.transform = `rotateY(${-(ang - prev)}deg)`; prev = ang;
        const d = bend(i), a = (bend(i - 1) + d) / 2, b = (d + bend(i + 1)) / 2;
        fs[0].style.opacity = a * .32; fs[1].style.opacity = b * .32;
        ks[0].style.opacity = a * .2; ks[1].style.opacity = b * .2;
      });
      castR.style.opacity = br ? .55 * (1 - smooth(t * 1.3)) * Math.min(1, t * 12) : 0;
      castL.style.opacity = al ? .55 * smooth((t - .25) * 1.3) * Math.min(1, (1 - t) * 12) : 0;
      setShift(s0 + ((touch ? shiftOf(b) : s1) - s0) * smooth(t)); // 넘기는 동안 쪽의 자리를 재면 거기로 내려앉는다
      if (!al && !single) bds[0].style.opacity = smooth((t - .5) * 4);
      bds[1].style.opacity = br ? 1 : 1 - smooth((t - .25) * 4);
      // 떠나는 쪽은 들리자마자 얇아지고, 내려앉는 쪽은 책장이 넘어오는 동안 함께 쌓인다
      const p = fwd ? t : 1 - t, off = smooth(p / .4), on = smooth((p - .35) / .4), mix = (x, y, k) => x + (y - x) * k;
      setPiles(under, fwd ? [mix(pa[0], pb[0], on), mix(pa[1], pb[1], off)] : [mix(pb[0], pa[0], off), mix(pb[1], pa[1], on)]);
    },
    run(commit, ms = 700 + T * 7, speed = null) { // speed: 손을 뗀 순간의 속도(t/ms). 그 속도를 이어받아 천천히 내려앉는다
      const t1 = commit === fwd ? 1 : 0;
      if (!pump) want = commit ? to : from;
      let t0 = t, dur = phone ? Math.max(240, 620 * Math.abs(t1 - t0)) : Math.max(speed === null ? 160 : 450, ms * Math.abs(t1 - t0)), at = performance.now(), rush = false;
      const m = speed === null ? 0 : clamp(speed * (t1 > t0 ? 1 : -1) * dur / Math.max(.05, Math.abs(t1 - t0)), .3, 2);
      const glide = x => m * (x ** 3 - 2 * x * x + x) + 3 * x * x - 2 * x ** 3 + .6 * (x ** 3 - x * x);
      const step = now => {
        const x = clamp((now - at) / dur, 0, 1);
        me.set(t0 + (t1 - t0) * (rush ? x : speed !== null ? glide(x) : phone ? (t0 === 0 || t0 === 1 ? smooth(x) * .65 + (1 - (1 - x) ** 2) * .35 : 1 - (1 - x) ** 2) : t0 === 0 || t0 === 1 ? x * .7 + x * x * .3 : 1 - (1 - x) ** 2));
        if (x < 1) raf = requestAnimationFrame(step); else end(commit);
      };
      raf = requestAnimationFrame(step);
      me.finishNow = () => end(commit);
      me.hurry = () => { // 다음 요청이 밀려 있으면 남은 거리를 빠르게 마무리한다
        if (rush) return;
        const now = performance.now(), left = at + dur - now;
        rush = true; t0 = t; at = now; dur = Math.min(left, 60 + 160 * Math.abs(t1 - t));
      };
      return finished;
    },
    finishNow() { end(false); },
  };
  function end(commit) {
    if (flip !== me) return;
    cancelAnimationFrame(raf); flip = null; $('stage').classList.remove('curling'); resumeRender();
    if (commit) arrive(to); else { if (!pump) want = cur; showSpread(); }
    done();
  }
  flip = me; me.set(t);
  return me;
}

let saveTimer;
function arrive(s) {
  cur = s; if (!pump) want = s;
  book.last = visible()[0]; if (book.kind) book.lastAt = pdf.doc.startOf(book.last);
  clearTimeout(saveTimer); saveTimer = setTimeout(() => book && save(book), 250);
  if (tall) $('stage').scrollTop = 0;
  if (touch && canTrim() && wantSnug() !== snug) layout(null, 120); else showSpread(120);
}

let pump = null; // 넘기기 요청을 차례로 처리하는 작업
function goSpread(s) {
  if (!book) return;
  if (flip && !flip.hurry) flip.finishNow(); // 손으로 잡고 있던 장은 제자리로
  if (s !== cur) unWhole();
  want = clamp(s, 0, spreadCount() - 1);
  dropStale();
  // 넘어가는 중에 또 누르면 끊지 않고, 밀린 만큼 모아서 이어 넘긴다
  flip?.hurry();
  pump ||= runPump().finally(() => { pump = null; });
  return pump;
}
async function runPump() {
  await flip?.finished;
  for (let first = true; book && cur !== want; first = false) {
    const s = want, my = ++nav;
    await Promise.race([Promise.all(pagesOf(s).map(ensure)), new Promise(r => setTimeout(r, 1200))]);
    if (my !== nav || !book || flip) return;
    if (s !== want) continue;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) arrive(s);
    else await startFlip(cur, s).run(true, first ? undefined : 520);
  }
}
// 진행 중이던 넘기기를 마무리하고 밀린 요청은 버린다
function settle() { if (flip) flip.finishNow(); want = cur; nav++; }
const turn = d => goSpread(want + d);
const goPage = n => goSpread(spreadOf(clamp(n, 1, book.pages)));

function dragFlip(ev, dir, x0 = ev.clientX) { // 책장을 잡고 끌어서 넘기기
  if (ev.button > 0 || flip) return;
  if (pump && ev.type === 'pointerdown') { ev.preventDefault(); turn(dir); return; } // 밀린 넘기기가 있으면 거기에 더한다
  ev.preventDefault(); nav++;
  const box = $('book').getBoundingClientRect(), spine = box.left + box.width / 2;
  const base = dir > 0 ? 0 : 1, f = startFlip(cur, cur + dir);
  let moved = false, lastX = x0, lastT = ev.timeStamp, v = 0, pace = 0; // v: px/이벤트, pace: px/ms
  // 가장자리를 잡으면 종이가 손을 따라오고, 안쪽을 잡으면 더 짧게 끌어도 넘어간다
  const short = Math.min(1.3 * W, innerWidth * .55), range = phone ? f.range : clamp(2 * dir * (x0 - spine), short, Math.max(short, Math.min(2 * W, innerWidth * .8))), at = x => clamp(base + (x0 - x) / range, 0, 1);
  const move = e => {
    if (Math.abs(e.clientX - x0) > 4) moved = true;
    v = v * .6 + (e.clientX - lastX) * .4;
    pace = pace * .6 + (e.clientX - lastX) / Math.max(1, e.timeStamp - lastT) * .4; lastX = e.clientX; lastT = e.timeStamp;
    if (flip === f) f.set(at(e.clientX));
  };
  const up = e => {
    removeEventListener('pointermove', move); removeEventListener('pointerup', up); removeEventListener('pointercancel', up);
    $('reader').classList.remove('grabbing');
    if (flip !== f) return;
    const gone = Math.abs(at(e.clientX) - base);
    if (e.timeStamp - lastT > 80) v = pace = 0; // 멈췄다가 놓은 경우
    const go = e.type === 'pointerup' && (!moved || (Math.abs(v) > 3 ? Math.sign(v) === -dir : gone > (phone ? .15 : .25)));
    if (moved) f.run(go, 1250, -pace / range); else f.run(go);
  };
  $('reader').classList.add('grabbing');
  if (ev.type === 'pointermove') move(ev);
  addEventListener('pointermove', move); addEventListener('pointerup', up); addEventListener('pointercancel', up);
}

// 쪽 위에서 옆으로 끌면 책장이 넘어간다. 더블클릭한 채로 끌면 글자가 선택된다.
let lastDrag = 0;
$('desk').addEventListener('mousedown', e => {
  if (touch || e.button || !book || tool || e.target.closest('.note,.ribbon,.edge,.tag')) return;
  const busy = !!flip; // 넘어가는 중에 누른 것도 놓치지 않는다
  if (e.detail > 1 && !busy && e.timeStamp - lastDrag > 700) return;
  e.preventDefault(); getSelection().removeAllRanges();
  if (document.activeElement !== document.body) document.activeElement.blur();
  const x0 = e.clientX, y0 = e.clientY;
  const stop = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); removeEventListener('pointercancel', stop); };
  const up = () => {
    stop();
    if (!busy || !book) return;
    const r = $('book').getBoundingClientRect(), w = r.width * .032;
    if (x0 > r.right - w && x0 < r.right + 20) turn(1); else if (x0 < r.left + w && x0 > r.left - 20) turn(-1);
  };
  const move = ev => {
    const dx = ev.clientX - x0, dy = ev.clientY - y0;
    if (!book || !ev.buttons) return stop();
    if (Math.abs(dx) <= 6 || Math.abs(dx) <= Math.abs(dy)) return;
    stop(); downInBook = false; lastDrag = ev.timeStamp;
    grabLeaf(ev, dx < 0 ? 1 : -1, x0);
  };
  addEventListener('pointermove', move); addEventListener('pointerup', up); addEventListener('pointercancel', stop);
});
function grabLeaf(ev, dir, x0) { // 끌기 시작한 책장을 잡는다
    const grab = at => { settle(); unWhole(); if (cur + dir >= 0 && cur + dir < spreadCount()) dragFlip(at, dir, x0); };
    if (!flip) return grab(ev);
    // 앞 장이 아직 내려앉는 중이면 자르지 않고 빠르게 마무리한 뒤 이어서 잡는다
    let last = ev, held = true;
    const track = e2 => { last = e2; }, off = () => { removeEventListener('pointermove', track); removeEventListener('pointerup', let_go); removeEventListener('pointercancel', let_go); };
    const let_go = () => { held = false; off(); turn(dir); };
    addEventListener('pointermove', track); addEventListener('pointerup', let_go); addEventListener('pointercancel', let_go);
    flip.hurry?.();
    flip.finished.then(() => { if (held && book) { off(); grab(last); } });
}

// 이동 모드: 끌면 보는 위치가 움직인다. 배율과 상관없이 책을 원하는 자리로 옮길 수 있다
function setFree(on) { // 책 둘레에 여백을 넉넉히 두어 어느 방향으로든 움직이게 한다
  const st = $('stage'); if (st.classList.contains('free') === on) return;
  const a = $('book').getBoundingClientRect();
  st.classList.toggle('free', on);
  const b = $('book').getBoundingClientRect();
  st.scrollLeft += b.left - a.left; st.scrollTop += b.top - a.top;
}
function offCenter() { // 책이 정중앙에서 벗어난 거리. 표지처럼 한 장만 보일 때는 그 장을 기준으로 한다
  const b = $('book').getBoundingClientRect(), s = $('stage').parentElement.getBoundingClientRect();
  const shift = new DOMMatrix(getComputedStyle($('book')).transform).e;
  return [b.left + b.width / 2 - shift - s.left - s.width / 2, b.top + b.height / 2 - s.top - s.height / 2];
}
function centerView() {
  const st = $('stage'), [dx, dy] = offCenter();
  hidePop();
  const done = () => { if (book && zoom <= 1 && offCenter().every(v => Math.abs(v) < 2)) setFree(false); };
  if (Math.hypot(dx, dy) < 2) return done();
  st.addEventListener('scrollend', done, { once: true });
  st.scrollBy({ left: dx, top: dy, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}
$('desk').addEventListener('pointerdown', e => {
  if (!book || e.button || tool !== 'hand' || e.target.closest('.tag,.ribbon')) return;
  e.preventDefault(); e.stopPropagation(); hidePop(); setFree(true);
  const st = $('stage'), x = e.clientX, y = e.clientY, left = st.scrollLeft, top = st.scrollTop;
  $('reader').classList.add('grabbing');
  const move = ev => { st.scrollLeft = left + x - ev.clientX; st.scrollTop = top + y - ev.clientY; };
  const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); removeEventListener('pointercancel', up); $('reader').classList.remove('grabbing'); };
  addEventListener('pointermove', move); addEventListener('pointerup', up); addEventListener('pointercancel', up);
}, true);

/* ───────── 책갈피 ───────── */
function toggleMark(n) {
  if (book.kind) { const has = book.marks.includes(n); book.markAt = has ? book.markAt.filter(at => pdf.doc.pageAt(at) !== n) : [...book.markAt, pdf.doc.startOf(n)].sort((a, b) => a - b); book.marks = book.markAt.map(at => pdf.doc.pageAt(at)); }
  else book.marks = book.marks.includes(n) ? book.marks.filter(x => x !== n) : [...book.marks, n].sort((a, b) => a - b);
  pageEl(n)?.querySelector('.ribbon').classList.toggle('on', book.marks.includes(n));
  save(book); updateChrome(); drawList(); drawTags();
}
// 마우스가 가리키는 쪽. 책 밖이면 없음
let mouse = null;
function pageUnder() {
  if (!mouse || !document.elementFromPoint(mouse.x, mouse.y)?.closest('#desk')) return null;
  const r = $('book').getBoundingClientRect(), [a, b] = pagesOf(cur);
  if (mouse.x < r.left || mouse.x > r.right || mouse.y < r.top || mouse.y > r.bottom) return null;
  return (mouse.x < r.left + r.width / 2 ? a : b) || null;
}
function markHere() { // B: 마우스가 있는 쪽에 꽂는다. 책 밖이면 꽂힌 것을 빼거나 왼쪽에 꽂는다
  const v = visible(), on = v.filter(n => book.marks.includes(n)), n = pageUnder(), list = n ? [n] : on.length ? on : [v[0]];
  list.forEach(toggleMark);
  const rib = pageEl(list[0])?.querySelector('.ribbon').getBoundingClientRect(), st = $('stage').getBoundingClientRect();
  if (rib && (rib.bottom < st.top + 12 || rib.right < st.left || rib.left > st.right)) toast(`${list.join('–')}쪽 ${book.marks.includes(list[0]) ? '책갈피를 꽂았습니다' : '책갈피를 뺐습니다'}`); // 확대해서 리본이 화면 밖일 때
}
// 쪽 윗부분에 마우스를 가져가면 그쪽에 흐린 리본이 나온다
function peekRibbon() {
  const n = (!tool || tool === 'hand') && !flip && pageUnder(), p = n && pageEl(n), r = p && p.getBoundingClientRect(), near = p && mouse.y < r.top + r.height * .12 ? p : null;
  for (const x of document.querySelectorAll('.page.near')) if (x !== near) x.classList.remove('near');
  near?.classList.add('near');
}
if (!touch) addEventListener('pointermove', e => { mouse = { x: e.clientX, y: e.clientY }; if (book && !e.buttons) peekRibbon(); }, { passive: true });
document.documentElement.addEventListener('pointerleave', () => { mouse = null; if (book) peekRibbon(); });

/* ───────── 형광펜·메모 ───────── */
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
function remember() { undo.push(JSON.stringify(book.annots)); if (undo.length > 50) undo.shift(); }
function changed(redraw = true) {
  save(book); drawList(); drawTags();
  if (redraw) for (const n of visible()) {
    const p = pageEl(n); if (!p) continue;
    const [h, t] = overlay(n);
    p.querySelector('.hls').replaceWith(h); p.querySelector('.notes').replaceWith(t);
  }
}
function undoLast() {
  if (!undo.length) return toast('되돌릴 내용이 없습니다.');
  if (flip) flip.finishNow();
  book.annots = JSON.parse(undo.pop()); placeAll(); hidePop(); changed();
}
function removeAnnot(a) {
  remember(); book.annots = book.annots.filter(x => x.id !== a.id); changed();
  toast(a.type === 'hl' ? '형광펜을 지웠습니다.' : '메모를 지웠습니다.', ['되돌리기', undoLast]);
}
function dots(selected, pick) {
  return Object.entries(COLORS).map(([k, [name, c]]) => {
    const b = el('button', 'dot', { title: name }); b.style.setProperty('--c', c);
    b.setAttribute('aria-label', name); b.setAttribute('aria-pressed', k === selected);
    b.onmousedown = e => e.preventDefault();
    b.onclick = e => { e.stopPropagation(); pick(k); };
    return b;
  });
}
function setTool(t) {
  tool = t;
  $('reader').classList.toggle('tool-hl', t === 'hl'); $('reader').classList.toggle('tool-memo', t === 'memo');
  $('reader').classList.toggle('tool-hand', t === 'hand');
  $('modeHand').setAttribute('aria-pressed', t === 'hand'); $('modeFlip').setAttribute('aria-pressed', !t);
  $('btnHl').setAttribute('aria-pressed', t === 'hl'); $('btnMemo').setAttribute('aria-pressed', t === 'memo');
  $('colors').hidden = t !== 'hl' && t !== 'memo';
  $('colors').replaceChildren(...dots(color, k => { color = k; setTool(tool); }));
  hidePop(); syncBars();
}

// 선택한 글자를 쪽별·줄별 사각형으로 바꾼다
function selectionRects() {
  const sel = getSelection(), out = [];
  if (!sel.rangeCount || sel.isCollapsed) return out;
  const range = sel.getRangeAt(0);
  if (book.kind) { // 글자 문서는 고른 곳의 위치만 알면 된다. 두 쪽에 걸쳐도 하나로 칠한다
    let from = Infinity, to = -1;
    for (const s of $('book').querySelectorAll('.textLayer span')) {
      if (!range.intersectsNode(s)) continue;
      const at = +s.dataset.s, all = document.createRange(), r = document.createRange(); all.selectNodeContents(s); r.selectNodeContents(s);
      if (s.contains(range.startContainer)) r.setStart(range.startContainer, range.startOffset);
      if (s.contains(range.endContainer)) r.setEnd(range.endContainer, range.endOffset);
      const n = r.toString().length; if (!n) continue;
      all.setEnd(r.startContainer, r.startOffset); const a = at + all.toString().length;
      from = Math.min(from, a); to = Math.max(to, a + n);
    }
    const text = to > from ? pdf.doc.text.slice(from, to) : ''; if (!text.trim()) return out;
    from += text.length - text.trimStart().length; to -= text.length - text.trimEnd().length;
    const a = { type: 'hl', from, to, text: text.trim().replace(/\s+/g, ' '), raw: text.trim() }; placeOne(a); return [a];
  }
  for (const p of $('book').querySelectorAll('.page')) {
    const layer = p.querySelector('.textLayer');
    if (!layer || !range.intersectsNode(layer)) continue;
    const box = p.getBoundingClientRect(), lines = []; let text = '';
    const w = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
    while (w.nextNode()) {
      const nd = w.currentNode; if (!range.intersectsNode(nd)) continue;
      const r = document.createRange(); r.selectNodeContents(nd);
      if (nd === range.startContainer) r.setStart(nd, range.startOffset);
      if (nd === range.endContainer) r.setEnd(nd, range.endOffset);
      const s = r.toString(); if (!s) continue;
      let fresh = false;
      for (const q of s.trim() ? r.getClientRects() : []) {
        if (q.width < 1 || q.height < 1) continue;
        const l = lines.at(-1), same = l && Math.abs((l.t + l.b) / 2 - (q.top + q.bottom) / 2) < Math.min(l.b - l.t, q.height) * .6 && q.left - l.r < q.height * 2 && l.l - q.right < q.height * 2;
        if (same) { l.l = Math.min(l.l, q.left); l.r = Math.max(l.r, q.right); l.t = Math.min(l.t, q.top); l.b = Math.max(l.b, q.bottom); }
        else { if (lines.length) fresh = true; lines.push({ l: q.left, r: q.right, t: q.top, b: q.bottom }); }
      }
      text += (fresh && !/\s$/.test(text) ? ' ' : '') + s;
    }
    if (lines.length) out.push({ page: +p.dataset.n, text: text.trim().replace(/\s+/g, ' '),
      rects: lines.map(q => [(q.l - box.left) / box.width, (q.t - box.top) / box.height, (q.r - q.l) / box.width, (q.b - q.t) / box.height]) });
  }
  return out;
}
function highlightSelection(c, parts = selectionRects()) {
  if (!parts.length) return false;
  remember();
  for (const { raw, ...p } of parts) book.annots.push({ id: uid(), type: 'hl', color: c, ...p });
  getSelection().removeAllRanges(); hidePop(); changed();
  return true;
}

function noteEl(a) {
  const n = el('div', 'note'); n.dataset.id = a.id;
  const place = () => { n.style.cssText = `left:${a.x * 100}%;top:${a.y * 100}%;width:${a.w * 100}%;font-size:${Math.max(touch ? 13 : 0, H * .0165)}px;--c:${css(a.color)}`; };
  place();
  const tx = el('div', 'tx', { textContent: a.text, contentEditable: 'plaintext-only', spellcheck: false });
  tx.setAttribute('role', 'textbox'); tx.setAttribute('aria-label', '메모');
  let before, timer;
  tx.onfocus = () => {
    before = JSON.stringify(book.annots);
    if (touch) requestAnimationFrame(() => { // 메모 도구가 화면 밖으로 나가지 않게 한다
      bar.style.left = ''; bar.classList.remove('under');
      const r = bar.getBoundingClientRect(), st = $('stage').getBoundingClientRect(); bar.style.left = Math.min(0, st.right - 6 - r.right) + 'px'; bar.classList.toggle('under', r.top < st.top);
    });
  };
  tx.oninput = () => { a.text = tx.innerText.replace(/\n$/, ''); clearTimeout(timer); timer = setTimeout(() => book && save(book), 300); };
  tx.onblur = () => {
    clearTimeout(timer);
    if (!book || !book.annots.includes(a)) return;
    if (!a.text.trim()) { book.annots = book.annots.filter(x => x !== a); n.remove(); }
    // 새로 만들고 비워 둔 메모는 되돌리기 기록에 남기지 않는다
    const old = JSON.parse(before).filter(x => x.type !== 'note' || x.text.trim());
    if (JSON.stringify(old) !== JSON.stringify(book.annots)) { undo.push(JSON.stringify(old)); changed(false); }
  };
  tx.onkeydown = e => { if (e.key === 'Escape' && !e.isComposing) { e.stopPropagation(); tx.blur(); } };
  const bar = el('div', 'nb'), grip = el('span', 'grip', { textContent: '옮기기' }), del = el('button', '', { innerHTML: TRASH, title: '메모 지우기' });
  del.setAttribute('aria-label', '메모 지우기');
  del.onmousedown = e => e.preventDefault();
  del.onclick = () => { if (a.text.trim()) removeAnnot(a); else tx.blur(); };
  bar.append(grip, ...dots(a.color, k => {
    if (a.text.trim()) remember();
    a.color = color = k; place(); save(book); drawList(); drawTags();
    bar.querySelectorAll('.dot').forEach((d, i) => d.setAttribute('aria-pressed', Object.keys(COLORS)[i] === k));
  }), del);
  const rs = el('div', 'rs');
  const drag = fn => e => {
    if (e.button) return;
    e.preventDefault(); const box = n.parentElement.getBoundingClientRect(), o = { ...a }, snap = JSON.stringify(book.annots); let mv = false;
    n.classList.add('drag');
    const move = ev => { mv = true; fn(o, (ev.clientX - e.clientX) / box.width, (ev.clientY - e.clientY) / box.height, n.offsetHeight / H); place(); };
    const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); n.classList.remove('drag');
      if (mv && book) { anchorNote(a); if (a.text.trim()) undo.push(snap); save(book); drawTags(); } };
    addEventListener('pointermove', move); addEventListener('pointerup', up);
  };
  grip.onpointerdown = drag((o, dx, dy, h) => { a.x = clamp(o.x + dx, 0, 1 - a.w); a.y = clamp(o.y + dy, 0, Math.max(0, 1 - h)); });
  rs.onpointerdown = drag((o, dx) => { a.w = clamp(o.w + dx, .12, 1 - a.x); });
  n.append(tx, bar, rs);
  return n;
}

const hlAt = (n, x, y) => book.annots.findLast(a => a.type === 'hl' && rectsOn(a, n).some(r => x >= r[0] && x <= r[0] + r[2] && y >= r[1] && y <= r[1] + r[3]));

function nearText(p, x, y) {
  for (const s of p.querySelectorAll('.textLayer span')) {
    if (!s.textContent.trim()) continue;
    const r = s.getBoundingClientRect();
    if (x > r.left - 24 && x < r.right + 24 && y > r.top - 4 && y < r.bottom + 4) return true;
  }
  return false;
}

function newNote(p, x, y) {
  if (document.activeElement.closest('.note')) document.activeElement.blur();
  const w = single ? .56 : .34, edge = snug ? Math.min(1, midOf(+p.dataset.n) + book.trim.cw / 2) : 1, a = { id: uid(), type: 'note', page: +p.dataset.n, color, text: '', x: Math.max(0, Math.min(x, edge - w)), y: Math.min(y, .94), w };
  anchorNote(a); book.annots.push(a);
  const node = noteEl(a); p.querySelector('.notes').append(node);
  setTool(null); node.querySelector('.tx').focus();
}

let downInBook = false;
$('book').addEventListener('pointerdown', e => {
  downInBook = false;
  const p = e.target.closest('.page');
  if (e.button || !p || e.target.closest('.note,.ribbon') || flip) return;
  downInBook = true; hidePop();
  const box = p.getBoundingClientRect(), n = +p.dataset.n, X = v => clamp((v - box.left) / box.width, 0, 1), Y = v => clamp((v - box.top) / box.height, 0, 1);
  if (tool === 'memo') {
    downInBook = false; if (touch) return; // 손가락을 뗄 때 붙인다. 그래야 자판이 올라온다
    e.preventDefault(); newNote(p, X(e.clientX), Y(e.clientY));
  } else if (tool === 'hl' && !book.kind && !nearText(p, e.clientX, e.clientY)) {
    // 그림이나 스캔한 쪽: 끌어서 영역을 칠한다
    e.preventDefault(); getSelection().removeAllRanges(); downInBook = false;
    const x0 = X(e.clientX), y0 = Y(e.clientY), b = el('div', 'band'); b.style.setProperty('--c', css(color)); p.append(b);
    let r = null;
    const move = ev => {
      const x = X(ev.clientX), y = Y(ev.clientY); r = [Math.min(x, x0), Math.min(y, y0), Math.abs(x - x0), Math.abs(y - y0)];
      b.style.left = r[0] * 100 + '%'; b.style.top = r[1] * 100 + '%'; b.style.width = r[2] * 100 + '%'; b.style.height = r[3] * 100 + '%';
    };
    const up = ev => {
      removeEventListener('pointermove', move); removeEventListener('pointerup', up); removeEventListener('pointercancel', up); b.remove();
      if (pinching || ev.type === 'pointercancel') return;
      if (r && r[2] * W > 5 && r[3] * H > 3) { remember(); book.annots.push({ id: uid(), type: 'hl', color, page: n, text: '', rects: [r] }); changed(); }
      else clickHl(n, X(ev.clientX), Y(ev.clientY), ev);
    };
    addEventListener('pointermove', move); addEventListener('pointerup', up); addEventListener('pointercancel', up);
  }
});
function clickHl(n, x, y, e) {
  const a = hlAt(n, x, y); if (!a) return;
  const del = el('button', '', { innerHTML: TRASH + '지우기' }); del.onclick = () => { hidePop(); removeAnnot(a); };
  showPop(e.clientX, e.clientY, [...dots(a.color, k => { remember(); a.color = k; hidePop(); changed(); }), del]);
}
function selectionPop(x, y) { // 고른 글자에 할 일
  const parts = selectionRects(); if (!parts.length) return false;
  const copy = el('button', '', { textContent: '복사' });
  copy.onmousedown = ev => ev.preventDefault();
  copy.onclick = () => { navigator.clipboard.writeText(parts.map(p => p.raw ?? p.text).join('\n')).then(() => toast('복사했습니다.'), () => toast('복사하지 못했습니다.')); hidePop(); };
  showPop(x, y, [...dots(null, k => { color = k; highlightSelection(k, parts); }), copy]);
  return true;
}
function showPic(src) { const d = $('pic'); d.replaceChildren(pdf.doc.pics.get(src).img.cloneNode()); d.showModal(); }
addEventListener('pointerup', e => {
  if (!downInBook || !book) return;
  downInBook = false;
  if (touch && tool !== 'hl') return; // 나머지는 touch.js가 맡는다
  setTimeout(() => {
    if (!book || flip) return;
    if (!getSelection().isCollapsed) {
      if (tool === 'hl') { highlightSelection(color); return; }
      selectionPop(e.clientX, e.clientY);
      return;
    }
    const at = document.elementFromPoint(e.clientX, e.clientY), p = at?.closest('.page'); if (!p) return;
    const b = p.getBoundingClientRect();
    if (at.matches('.pic') && !hlAt(+p.dataset.n, (e.clientX - b.left) / b.width, (e.clientY - b.top) / b.height)) return showPic(at.dataset.src);
    clickHl(+p.dataset.n, (e.clientX - b.left) / b.width, (e.clientY - b.top) / b.height, e);
  });
});

/* ───────── 목록 ───────── */
let tab = 'pages';
function drawList() {
  if (!book || $('panel').hidden) return;
  for (const [id, k] of [['tabPages', 'pages'], ['tabMarks', 'marks'], ['tabHl', 'hl'], ['tabNotes', 'notes']]) $(id).setAttribute('aria-selected', tab === k);
  document.querySelector('.tabs').style.setProperty('--i', TABS.indexOf(tab));
  const toc = book.kind && pdf.doc.toc.length ? pdf.doc.toc : null; $('tabPages').textContent = toc ? '목차' : '쪽';
  if (tab === 'pages' && !toc) return drawThumbs();
  clearThumbs(true);
  if (tab === 'pages') return drawToc(toc);
  const at = a => a.y ?? a.rects[0][1];
  const items = [...(tab === 'marks' ? book.marks.map(n => ({ page: n, y: -1, c: 'var(--red)', text: '책갈피', rm: () => toggleMark(n) })) : []),
    ...book.annots.filter(a => tab === 'hl' ? a.type === 'hl' : tab === 'notes' && a.type === 'note' && a.text.trim())
      .map(a => ({ page: a.page, y: at(a), c: css(a.color), id: a.id, text: a.text || '형광펜으로 칠한 곳', rm: () => removeAnnot(a) }))].sort((a, b) => a.page - b.page || a.y - b.y);
  $('list').replaceChildren(...items.map(i => {
    const row = rowEl(i, async () => { await goPage(i.page); if (i.id) flash(i.id); }), x = el('button', 'x', { innerHTML: X_ICON, title: '지우기' });
    x.setAttribute('aria-label', '지우기'); x.onclick = i.rm; row.append(x);
    return row;
  }));
  if (!items.length) $('list').append(el('div', 'none', { textContent: (touch ? { marks: '아래의 책갈피 단추를 누르면 지금 쪽에 책갈피가 꽂힙니다.', hl: '형광펜 단추를 누르고 글자 위를 손가락으로 그으면 칠해집니다.', notes: '메모 단추를 누르고 쪽을 누르면 메모를 쓸 수 있습니다.' } : { marks: '쪽 위에 마우스를 올리면 나오는 리본을 누르거나, B 키를 누르면 책갈피가 꽂힙니다.', hl: 'H 키를 누르고 글자를 끌면 형광펜이 칠해집니다.', notes: 'M 키를 누르고 쪽을 누르면 메모를 쓸 수 있습니다.' })[tab] }));
}

function drawToc(toc) {
  const doc = pdf.doc, low = Math.min(...toc.map(t => t.d));
  $('list').replaceChildren(...toc.map(t => {
    const b = el('button', 'toc'), n = doc.pageAt(t.s); b.dataset.n = n; b.style.setProperty('--in', t.d - low);
    b.append(el('span', '', { textContent: doc.text.slice(t.s, t.e).trim() }), el('em', '', { textContent: n })); b.title = b.firstChild.textContent;
    b.onclick = e => { goPage(n); if (e.detail) b.blur(); };
    return b;
  }));
  markThumb();
}
// 쪽 미리보기: 보이는 것만 차례로 그린다
const thumbs = new Map(); // 쪽 → 캔버스
let thumbKey = '', thumbQ = [], thumbRun = false;
const thumbEye = new IntersectionObserver(es => {
  for (const e of es) { const s = +e.target.dataset.s; if (e.isIntersecting) { if (!thumbQ.includes(s)) thumbQ.push(s); } else thumbQ = thumbQ.filter(x => x !== s); }
  runThumbs();
}, { root: $('list'), rootMargin: '200px' });
function clearThumbs(keep) { thumbEye.disconnect(); thumbKey = ''; thumbQ = []; if (!keep) { thumbs.clear(); $('list').replaceChildren(); } }
function drawThumbs() {
  const key = book.id + book.coverAlone + single; if (thumbKey === key) return;
  clearThumbs(true); thumbKey = key;
  $('list').style.setProperty('--th', Math.round(94 / ratio) + 'px');
  $('list').replaceChildren(...Array.from({ length: spreadCount() }, (_, s) => {
    const b = el('button', 'th'), two = el('span', 'two'), ps = pagesOf(s);
    b.dataset.s = s;
    two.append(...ps.map(n => { const i = el('i', n ? '' : 'no'); if (thumbs.has(n)) i.append(thumbs.get(n)); return i; }));
    b.append(two, ps.filter(Boolean).join('–')); b.setAttribute('aria-label', ps.filter(Boolean).join('–') + '쪽');
    b.onclick = e => { goSpread(s); if (e.detail) b.blur(); };
    thumbEye.observe(b);
    return b;
  }));
  markThumb();
}
function markThumb() {
  if (book?.kind && tab === 'pages' && !$('panel').hidden && pdf.doc.toc.length) { // 지금 보이는 제목. 없으면 바로 앞 제목
    const all = [...$('list').querySelectorAll('.toc')], v = visible(), on = all.find(b => v.includes(+b.dataset.n)) || all.findLast(b => +b.dataset.n < v[0]);
    for (const b of all) b.setAttribute('aria-current', b === on); on?.scrollIntoView({ block: 'nearest' }); return;
  }
  if (!thumbKey) return;
  $('list').querySelector('[aria-current=true]')?.removeAttribute('aria-current');
  const b = $('list').children[cur]; b?.setAttribute('aria-current', true); b?.scrollIntoView({ block: 'nearest' });
}
async function runThumbs() {
  if (thumbRun) return; thumbRun = true;
  try {
    while (thumbQ.length && pdf) {
      const s = thumbQ.shift(), doc = pdf.doc;
      for (const n of pagesOf(s)) {
        if (!n || thumbs.has(n)) continue;
        while (flip) await flip.finished; // 책장이 움직이는 동안에는 쉰다
        if (pdf?.doc !== doc) break;
        const page = await doc.getPage(n), v = page.getViewport({ scale: 1 }), k = Math.min(94 / v.width, 94 / ratio / v.height), q = Math.max(devicePixelRatio, 1.5);
        const vp = page.getViewport({ scale: k * q }), c = el('canvas', '', { width: Math.round(vp.width), height: Math.round(vp.height) });
        await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
        if (pdf?.doc !== doc) break;
        c.style.width = v.width * k + 'px'; thumbs.set(n, c);
        if (thumbKey) $('list').children[spreadOf(n)]?.querySelectorAll('i')[pagesOf(spreadOf(n)).indexOf(n)]?.replaceChildren(c);
      }
    }
  } catch (e) { if (pdf) console.error(e); } finally { thumbRun = false; }
}

/* ───────── 팝업·알림 ───────── */
function showPop(x, y, kids) {
  const p = $('pop'); p.replaceChildren(...kids); p.hidden = false;
  p.style.left = clamp(x - p.offsetWidth / 2, 8, innerWidth - p.offsetWidth - 8) + 'px';
  p.style.top = (y - p.offsetHeight - 14 < 8 ? y + 18 : y - p.offsetHeight - 14) + 'px';
}
function hidePop() { $('pop').hidden = true; }
let toastTimer;
function toast(msg, act, ms = act ? 3000 : clamp(800 + msg.length * 60, 1600, 4000)) { // 글이 길수록 조금 더 보여 준다
  const t = $('toast'); t.replaceChildren(el('span', '', { textContent: msg }));
  if (act) { const b = el('button', '', { textContent: act[0] }); b.onclick = () => { hideToast(); act[1](); }; t.append(b); }
  t.hidden = false; t.classList.remove('out'); clearTimeout(toastTimer); toastTimer = setTimeout(hideToast, ms);
  t.onmouseenter = () => clearTimeout(toastTimer); t.onmouseleave = () => { clearTimeout(toastTimer); toastTimer = setTimeout(hideToast, 1000); }; // 마우스를 올린 동안은 남는다
}
/* ───────── 보기: 책처럼 / 꽉 차게 ───────── */
let fillHint = false, wantFill = fill; // wantFill: 사용자가 고른 보기. 눕힌 휴대폰에서는 fill과 다를 수 있다
function setFill(on) {
  if (phone) return;
  if (on === fill) return;
  fill = wantFill = on; try { localStorage.look = on ? 'fill' : 'book'; } catch {} drawLook();
  if (!book) return;
  settle(); setFree(false); overTop = false; $('reader').classList.remove('top'); layout(); syncBars();
  if (on && !fillHint) { fillHint = true; toast(touch ? '화면 가운데를 누르면 단추가 나오고, 다시 누르면 숨습니다.' : '마우스를 화면 맨 위나 맨 아래로 가져가면 단추가 나옵니다. F를 누르면 돌아갑니다.'); }
}
function drawLook() {
  for (const b of $('look').children) b.setAttribute('aria-pressed', (b.value === 'fill') === fill);
  $('btnLook').querySelector('span').textContent = fill ? '책처럼 보기' : '꽉 차게 보기';
}

function hideToast() { const t = $('toast'); if (t.hidden) return; t.classList.add('out'); clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 180); }

/* ───────── 아래 바 자동 숨김 (위쪽 도구는 항상 보인다) ───────── */
let bars = true; // 터치 기기에서 꽉 차게 볼 때 단추가 나와 있는지. 화면 가운데를 누르면 바뀐다
function showBars(on) { bars = on; clearTimeout(barTimer); syncBars(); }
let barTimer, topTimer, overBar = false, overTop = false; // overTop: 꽉 차게 볼 때만 쓴다. 그때는 위쪽 도구도 숨는다
const topBusy = () => overTop || !$('menu').hidden || !!document.querySelector('.bar :focus-visible') || document.activeElement === $('pageInput');
const barBusy = () => overBar || !!document.querySelector('.foot :focus-visible');
function syncBars(delay = 400) {
  if (touch) {
    const on = !fill || bars || !!tool || ['menu', 'panel', 'type'].some(id => !$(id).hidden) || document.activeElement === $('pageInput');
    $('reader').classList.toggle('top', on); $('reader').classList.toggle('chrome', on); return;
  }
  clearTimeout(barTimer); clearTimeout(topTimer);
  if (topBusy()) $('reader').classList.add('top');
  else topTimer = setTimeout(() => { if (!topBusy()) $('reader').classList.remove('top'); }, delay);
  if (barBusy()) $('reader').classList.add('chrome');
  else barTimer = setTimeout(() => { if (!barBusy()) $('reader').classList.remove('chrome'); }, delay);
}
function flashBars() {
  if (touch) { showBars(true); barTimer = setTimeout(() => showBars(false), 2500); return; } $('reader').classList.add('chrome'); syncBars(2500); } // 책을 펼 때 잠깐 보여 준다
function barPointer(e) {
  if (touch || !book || (e.type === 'pointermove' && e.buttons)) return; // 끄는 중에는 그대로 둔다
  const shown = $('reader').classList.contains('chrome'), edge = e.pointerType === 'touch' ? 32 : 14;
  const was = overBar, wasTop = overTop;
  overTop = e.clientY < ($('reader').classList.contains('top') ? 56 : e.pointerType === 'touch' ? 32 : 8);
  overBar = e.clientY > innerHeight - (shown ? 48 : edge);
  if (overBar !== was || overTop !== wasTop) syncBars();
}
addEventListener('pointermove', barPointer);
addEventListener('pointerdown', barPointer);
addEventListener('pointerup', barPointer);
document.documentElement.addEventListener('mouseleave', () => { if (overBar || overTop) { overBar = overTop = false; syncBars(900); } });
addEventListener('focusin', () => book && syncBars());
addEventListener('focusout', () => book && syncBars());

/* ───────── 버튼·키보드 ───────── */
function retype(t) { // 쪽을 다시 나누고 읽던 글자가 있는 쪽을 편다
  settle(); hidePop(); document.activeElement?.closest?.('.note')?.querySelector('.tx').blur();
  try { localStorage['type-' + book.kind] = JSON.stringify(t); } catch {}
  pdf.doc.layout(t); placeAll(); cache.clear(); clearThumbs(); clearTimeout(saveTimer);
  cur = want = spreadOf(book.last); showTotal(); layout(); drawList(); drawType(); save(book);
}
function setSize(v) { const t = pdf.doc.type, size = clamp(v, 11, 36); if (size !== t.size) retype({ ...t, size }); }
function drawType() {
  for (const g of $('type').querySelectorAll('.seg')) for (const b of g.children) b.setAttribute('aria-pressed', String(pdf.doc.type[g.dataset.k]) === b.value);
}
function closeType() { $('type').hidden = true; $('btnType').setAttribute('aria-expanded', false); }
$('btnType').onclick = () => { const open = $('type').hidden; closeType(); if (open) { $('type').hidden = false; $('btnType').setAttribute('aria-expanded', true); drawType(); } };
$('type').onclick = e => { const b = e.target.closest('button'), k = b?.parentElement.dataset.k; if (k) retype({ ...pdf.doc.type, [k]: k === 'font' ? b.value : +b.value }); };
addEventListener('pointerdown', e => { if (!$('type').hidden && !e.target.closest('#type,#zoomSide')) closeType(); }, true);
function setZoom(z, anchor) {
  if (book.kind) return z === zoom ? undefined : setSize(pdf.doc.type.size + (z > zoom ? 1 : -1));
  z = clamp(Math.round(z * 100) / 100, .5, 4);
  if (z === zoom) return;
  zoom = z; layout(anchor, 160);
}
const full = () => document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen();
function closeMenu() { $('menu').hidden = true; $('btnMore').setAttribute('aria-expanded', false); syncBars(); }
$('btnMore').onclick = () => { const open = $('menu').hidden; $('menu').hidden = !open; $('btnMore').setAttribute('aria-expanded', open); syncBars(); };
addEventListener('pointerdown', e => { if (!$('menu').hidden && !e.target.closest('#menu,#btnMore')) closeMenu(); }, true);
const calm = matchMedia('(prefers-reduced-motion:reduce)');
const EASE = 'cubic-bezier(.2,.8,.2,1)';
function togglePanel() { // 목록은 옆에서 밀려 나오고, 책은 새 자리와 크기로 부드럽게 옮겨 간다
  const pn = $('panel'), bk = $('book'), open = pn.hidden, was = bk.getBoundingClientRect();
  for (const a of [...pn.getAnimations(), ...bk.getAnimations()]) a.cancel();
  pn.classList.remove('leaving');
  pn.hidden = !open; $('btnList').setAttribute('aria-pressed', open); drawList(); syncBars();
  if (!touch) layout(null, 280); // 터치 기기에서는 목록이 책 위에 겹친다
  if (calm.matches) return;
  const o = { duration: 260, easing: EASE };
  if (open) pn.animate([{ transform: 'translateX(-100%)' }, { transform: 'none' }], o);
  else { pn.classList.add('leaving'); pn.animate([{ transform: 'none' }, { transform: 'translateX(-100%)' }], o).onfinish = () => pn.classList.remove('leaving'); }
  if (zoom > 1 || $('stage').classList.contains('free')) return;
  const now = bk.getBoundingClientRect(), dx = was.left + was.width / 2 - now.left - now.width / 2, dy = was.top + was.height / 2 - now.top - now.height / 2;
  bk.animate([{ translate: `${dx}px ${dy}px`, scale: was.width / now.width }, { translate: '0 0', scale: 1 }], o);
}
const TABS = ['pages', 'marks', 'hl', 'notes'];
function setTab(t) { // 고른 표시가 옆으로 미끄러지고, 내용도 같은 방향에서 들어온다
  if (t === tab) return;
  const d = TABS.indexOf(t) > TABS.indexOf(tab) ? 1 : -1;
  tab = t; drawList();
  if (!calm.matches) $('list').animate([{ opacity: 0, transform: `translateX(${d * 18}px)` }, { opacity: 1, transform: 'none' }], { duration: 220, easing: EASE });
}
$('btnOpen').onclick = () => $('file').click();
$('file').onchange = e => { addFiles([...e.target.files]); e.target.value = ''; };
$('btnBack').onclick = toLibrary;
for (const b of $('views').querySelectorAll('[data-view]')) b.onclick = () => { view = b.dataset.view; drawViews(); drawShelf(); };
$('search').oninput = drawShelf;
$('search').onkeydown = e => { if (e.key === 'Escape') { e.target.value = ''; drawShelf(); } };
const SORTS = { opened: '최근 읽은 순', name: '이름 순', progress: '많이 읽은 순' };
function setSort(k) { $('sort').value = k; $('sort').firstChild.textContent = SORTS[k]; $('sort').setAttribute('aria-label', '정렬: ' + SORTS[k]); }
{ let k; try { k = localStorage.sort; } catch {} setSort(SORTS[k] ? k : 'opened'); }
$('sort').onclick = () => openPop(Object.entries(SORTS).map(([k, label]) => ({ label, checked: k === $('sort').value, run: () => { setSort(k); try { localStorage.sort = k; } catch {} drawShelf(); } })), $('sort'));
$('newTag').onclick = () => nameTag();
$('btnHl').onclick = () => setTool(tool === 'hl' ? null : 'hl');
$('btnMemo').onclick = () => setTool(tool === 'memo' ? null : 'memo');
$('btnList').onclick = togglePanel;
$('btnMark').onclick = markHere;
$('btnIn').onclick = () => setZoom(zoom + .25);
$('btnOut').onclick = () => setZoom(zoom - .25);
$('btnZoom').onclick = () => { if (book.kind) return setSize(TYPE0[book.kind].size); setFree(false); setZoom(1); }; // 배율과 위치를 모두 처음으로
$('modeFlip').onclick = () => setTool(null);
$('btnCenter').onclick = centerView;
$('modeHand').onclick = () => setTool('hand');
for (const b of document.querySelectorAll('.tools,.bar .trail,.foot,#zoomSide')) b.addEventListener('click', e => { if (e.detail && e.target.closest('button')) document.activeElement.blur(); }); // 마우스로 누른 뒤에도 키보드 넘기기가 되도록
$('btnFull').onclick = () => { closeMenu(); full(); };
$('btnLook').onclick = () => { closeMenu(); setFill(!fill); };
$('btnTrim').onclick = () => { closeMenu(); trimOn = !trimOn; try { localStorage.trim = trimOn ? 'on' : 'off'; } catch {} settle(); layout(); };
$('look').onclick = e => { const b = e.target.closest('button'); if (b) setFill(b.value === 'fill'); };
drawLook();
/* 설정: 책을 펴고 있으면 그 책에, 책장에서는 새로 넣는 책에 적용한다 */
const coverDefault = () => { try { return localStorage.cover !== 'off'; } catch { return true; } };
function openSettings() {
  closeMenu(); hidePop();
  $('btnCover').setAttribute('aria-checked', book ? book.coverAlone : coverDefault());
  $('coverFor').textContent = '1쪽을 혼자 두고 2–3쪽부터 나란히 폅니다. ' + (book ? '지금 읽는 책에만 적용됩니다.' : '새로 넣는 책부터 적용됩니다.');
  $('settings').showModal();
}
$('pic').onclick = () => $('pic').close();
$('btnSet').onclick = $('libSet').onclick = openSettings;
$('setClose').onclick = () => $('settings').close();
$('btnCover').onclick = () => {
  if (!book) { const on = !coverDefault(); try { localStorage.cover = on ? 'on' : 'off'; } catch {} $('btnCover').setAttribute('aria-checked', coverDefault()); return; }
  settle();
  const p = book.last; book.coverAlone = !book.coverAlone;
  $('btnCover').setAttribute('aria-checked', book.coverAlone);
  cur = want = spreadOf(p); save(book); showSpread(); drawList();
};
$('navPrev').onclick = () => turn(-1);
$('navNext').onclick = () => turn(1);
$('tabPages').onclick = () => setTab('pages');
$('tabMarks').onclick = () => setTab('marks');
$('tabHl').onclick = () => setTab('hl');
$('tabNotes').onclick = () => setTab('notes');
$('slider').oninput = e => { fillSlider(); $('pageInput').value = pagesOf(+e.target.value).filter(Boolean).join('–'); };
$('slider').onchange = e => { goSpread(+e.target.value); e.target.blur(); };
$('pageInput').onfocus = e => e.target.select();
$('pageInput').onkeydown = e => { if (e.key === 'Enter') { const n = parseInt(e.target.value, 10); e.target.blur(); if (n) goPage(n); } };
$('pageInput').onblur = () => { if (book) $('pageInput').value = visible().join('–'); };

addEventListener('keydown', e => {
  if (!book || pmenu || document.querySelector('dialog[open]') || e.target.isContentEditable || e.target === $('pageInput')) return;
  const c = e.code;
  if (e.ctrlKey || e.metaKey) {
    const z = { Equal: zoom + .25, NumpadAdd: zoom + .25, Minus: zoom - .25, NumpadSubtract: zoom - .25, }[c];
    if (c === 'Digit0' || c === 'Numpad0') { e.preventDefault(); $('btnZoom').click(); return; }
    if (c === 'KeyZ') { e.preventDefault(); undoLast(); } else if (z) { e.preventDefault(); setZoom(z); }
    return;
  }
  if (e.altKey) return;
  const onBtn = e.target.closest?.('button');
  const map = {
    ArrowRight: () => turn(1), PageDown: () => turn(1), ArrowLeft: () => turn(-1), PageUp: () => turn(-1),
    Home: () => goSpread(0), End: () => goSpread(spreadCount() - 1),
    KeyH: () => $('btnHl').click(), KeyM: () => $('btnMemo').click(), KeyV: () => setTool(tool === 'hand' || book.kind ? null : 'hand'), KeyC: () => book.kind || centerView(), KeyB: markHere, KeyL: togglePanel, KeyF: () => setFill(!fill), F11: full,
    Equal: () => setZoom(zoom + .25), NumpadAdd: () => setZoom(zoom + .25), Minus: () => setZoom(zoom - .25), NumpadSubtract: () => setZoom(zoom - .25), Digit0: () => $('btnZoom').click(),
    Escape: () => !$('menu').hidden ? closeMenu() : !$('type').hidden ? closeType() : !$('pop').hidden ? hidePop() : tool ? setTool(null) : toLibrary(),
  };
  if (!onBtn) map.Space = () => turn(e.shiftKey ? -1 : 1);
  if (map[c]) { e.preventDefault(); map[c](); }
});

// Ctrl+휠: 마우스가 가리키는 곳을 중심으로 10%씩 확대·축소
let wheelSum = 0;
addEventListener('wheel', e => {
  if (!book || !e.ctrlKey) return;
  e.preventDefault();
  wheelSum = Math.sign(wheelSum) === Math.sign(e.deltaY) ? wheelSum + e.deltaY : e.deltaY;
  if (Math.abs(wheelSum) < 40) return;
  setZoom(zoom + (wheelSum < 0 ? .1 : -.1), { x: e.clientX, y: e.clientY }); wheelSum = 0;
}, { passive: false });
$('stage').addEventListener('scroll', hidePop);

let rzTimer;
new ResizeObserver(() => { clearTimeout(rzTimer); rzTimer = setTimeout(() => { const w = document.querySelector('.stage-wrap'); if (laid !== w.clientWidth + 'x' + w.clientHeight) layout(); }, 120); }).observe(document.querySelector('.stage-wrap'));

let dragDepth = 0;
const hasFile = e => e.dataTransfer?.types.includes('Files');
addEventListener('dragenter', e => { if (hasFile(e)) { dragDepth++; $('drop').hidden = false; } });
addEventListener('dragleave', e => { if (hasFile(e) && --dragDepth <= 0) { dragDepth = 0; $('drop').hidden = true; } });
addEventListener('dragover', e => { if (hasFile(e)) e.preventDefault(); });
addEventListener('drop', e => { if (hasFile(e)) { e.preventDefault(); dragDepth = 0; $('drop').hidden = true; addFiles(e.dataTransfer.files); } });

/* ───────── 창 단추 (스륵.exe 안에서만) ───────── */
const host = window.chrome?.webview; // 실행 프로그램: src/스륵.cs
if (host) {
  const root = document.documentElement, zones = '.bar,.lib-head,#views';
  root.classList.add('host');
  for (const b of document.querySelectorAll('.win button')) b.onclick = () => { b.blur(); host.postMessage(b.dataset.win); };
  $('grip').onmousedown = e => { if (!e.button) host.postMessage('top'); }; // 위쪽 가장자리로 창 크기 바꾸기
  addEventListener('mousedown', e => { // 위쪽 줄의 빈 곳을 끌면 창이 움직인다
    if (e.button || !e.target.closest(zones) || e.target.closest('button,input,select,label,#menu')) return;
    e.preventDefault(); document.activeElement?.blur(); host.postMessage(e.detail === 2 ? 'max' : 'drag');
  });
  host.addEventListener('message', async e => {
    if (e.data.startsWith('saved\n')) return toast(`${e.data.slice(6)}에 저장했습니다.${savedNote}`);
    if (e.data === 'savefail') return toast('파일을 저장하지 못했습니다. 다른 곳에 저장해 보세요.');
    if (e.data.startsWith('pic')) { const [, id, i, data] = e.data.split('\n'); picWait.get(id)?.(i, data); return; }
    if (e.data === 'closing') { // 닫기 전에 보던 쪽과 쓰던 메모를 저장한다
      try { document.activeElement?.blur(); if (book) { settle(); clearTimeout(saveTimer); await save(book); } } finally { host.postMessage('bye'); }
      return;
    }
    root.classList.toggle('maxed', e.data === 'maxed');
    for (const b of document.querySelectorAll('[data-win=max]')) { b.title = e.data === 'maxed' ? '이전 크기로' : '최대화'; b.setAttribute('aria-label', b.title); }
  });
  host.postMessage('ready');
}

drawLibrary().catch(e => { console.error(e); toast('책장을 불러오지 못했습니다.'); });
