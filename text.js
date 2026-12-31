'use strict';
/* 글자 문서(txt, md)를 쪽으로 나누고 그린다. app.js가 pdf.js 문서와 같은 방법으로 쓴다.
   자리는 모두 text 안의 위치(글자 번호)로 센다. 글자 크기가 바뀌어 쪽이 다시 나뉘어도 위치는 그대로다 */
let PW = 524, PH = 748; // 쪽의 기준 크기. 창 크기와 상관없이 같은 쪽수가 나온다
let TOP = 60, END = 68; // 쪽의 위아래 여백
function setPaper(w, h) { // 휴대폰과 태블릿에서는 화면 모양에 맞춘 쪽을 쓴다
  PW = w; PH = h; TOP = 30; END = 50;
  LOOK.txt.edge = [14, 24, 38]; LOOK.md.edge = [14, 22, 36];
}
const FACES = {
  serif: '"Noto Serif KR","Nanum Myeongjo","KoPubWorldBatang",Batang,AppleMyungjo,serif',
  sans: '"Pretendard","Pretendard JP","Noto Sans KR","Malgun Gothic","Apple SD Gothic Neo","Segoe UI",sans-serif',
  mono: '"D2Coding",Consolas,Menlo,"Malgun Gothic",monospace',
};
const LOOK = { // 좁게, 보통, 넓게
  txt: { gap: [1.6, 1.85, 2.15], edge: [44, 62, 82] },
  md: { gap: [1.5, 1.7, 1.95], edge: [34, 46, 66] },
};
const PAPER = '#fcfbf6', INK = '#23231f', KEY = '#2f4d42';

/* ───────── 파일 → 글 ───────── */
function decodeText(buf) { // 유니코드가 아니면 옛 한글(CP949)로 읽는다. 글자 문서가 아니면 null
  const a = new Uint8Array(buf), n = Math.min(a.length, 4000);
  let zero = [0, 0], enc = null;
  for (let i = 0; i < n; i++) if (!a[i]) zero[i % 2]++;
  if (a[0] === 0xff && a[1] === 0xfe) enc = 'utf-16le'; else if (a[0] === 0xfe && a[1] === 0xff) enc = 'utf-16be';
  else if (zero[1] > n * .1 && zero[0] < n * .02) enc = 'utf-16le'; else if (zero[0] > n * .1 && zero[1] < n * .02) enc = 'utf-16be';
  else if (zero[0] + zero[1]) return null;
  let t;
  if (enc) t = new TextDecoder(enc).decode(buf);
  else try { t = new TextDecoder('utf-8', { fatal: true }).decode(buf); }
  catch {
    t = new TextDecoder('euc-kr').decode(buf);
    const bad = (t.match(/\ufffd/g) || []).length;
    if (bad > 20 && bad > t.length * .05) return null;
  }
  return t.replace(/^\ufeff/, '').replace(/\r\n?/g, '\n').replace(/\t/g, '    ').replace(/[\f\v\0]/g, ' ').normalize('NFC');
}

/* 글 → 덩어리: { k: 종류, s, e: 위치, runs: 굵게 같은 모양, d: 들여쓰기, m: 줄 앞 표시 } */
const CHAPTER = /^\s*(제\s*[\d一-龥]+\s*[장화편부권막회]|\d+\s*[장화]|프롤로그|에필로그|서문|머리말|맺음말|작가의 말|(chapter|part)\s+[\divxlc]+|prologue|epilogue)(?=$|[\s.:,\-–—)])/i;
function parseTxt(text) {
  // 줄마다 끊어 저장한 파일은 문단으로 다시 잇는다. 줄바꿈을 빈칸으로 바꿔 위치는 그대로 둔다
  const rows = text.split('\n'), wide = s => { let n = 0; for (let i = 0; i < s.length; i++) n += s.charCodeAt(i) > 0x10ff ? 2 : 1; return n; };
  const len = rows.map(r => wide(r.trimEnd())), full = len.filter(Boolean).sort((a, b) => a - b), top = full[Math.floor(full.length * .95)] || 0;
  if (full.length > 12 && top >= 50 && top <= 110 && full.at(-1) <= top * 1.3) {
    let mid = 0, long = 0;
    for (let i = 0; i + 1 < rows.length; i++) if (len[i] && len[i + 1]) { mid++; if (len[i] > top * .78) long++; }
    if (mid > 8 && long > mid * .6) text = rows.map((r, i) => r + (i === rows.length - 1 ? '' : len[i] > top * .78 && len[i + 1] && !/^\s/.test(rows[i + 1]) ? ' ' : '\n')).join('');
  }
  const blocks = [], toc = [];
  let at = 0, blank = true;
  for (const r of text.split('\n')) {
    const s = at + r.length - r.trimStart().length, e = at + r.trimEnd().length;
    if (e <= s) { if (blocks.at(-1)?.k === 'gap') blocks.at(-1).n++; else blocks.push({ k: 'gap', n: 1, s: at, e: at }); blank = true; }
    else if (blank && e - s < 40 && CHAPTER.test(r)) { blocks.push({ k: 'ch', s, e }); toc.push({ s, e, d: 0 }); blank = true; }
    else { const deep = s - at > 2; blocks.push({ k: deep ? 'raw' : 'p', s: deep ? at : s, e }); blank = false; } // 세 칸 넘게 띄운 줄은 띄운 대로 둔다
    at += r.length + 1;
  }
  return { text, blocks, toc };
}

function inline(src) { // 한 덩어리 안의 굵게, 기울임, 코드, 링크
  let out = ''; const runs = [], on = { b: 0, i: 0, c: 0, x: 0 };
  const put = t => { if (!t) return; const p = runs.at(-1), v = { ...on }; if (p && p.e === out.length && p.b === v.b && p.i === v.i && p.c === v.c && p.x === v.x) p.e += t.length; else runs.push({ s: out.length, e: out.length + t.length, ...v }); out += t; };
  const walk = t => {
    const re = /\\([\\`*_{}[\]()#+\-.!~>|])|(`+)([\s\S]*?[^`])\2(?!`)|!\[([^\]]*)\]\([^)]*\)|\[((?:[^[\]]|\[[^\]]*\])*)\]\([^)]*\)|<(https?:[^>\s]+)>|<!--[\s\S]*?-->|<\/?[a-z][^>]*>|(\*\*|__)(?=\S)([\s\S]*?\S)\7|(~~)(?=\S)([\s\S]*?\S)~~|(?<![\p{L}\p{N}*])\*(?=[^\s*])([^*]*[^\s*])\*(?!\*)|(?<![\p{L}\p{N}_])_(?=[^\s_])([^_]*[^\s_])_(?![\p{L}\p{N}_])/giu;
    let k = 0;
    const nest = (key, s) => { on[key]++; walk(s); on[key]--; };
    for (const m of t.matchAll(re)) {
      put(t.slice(k, m.index)); k = m.index + m[0].length;
      if (m[1]) put(m[1]); else if (m[3] !== undefined) { on.c++; put(m[3]); on.c--; } else if (m[4] !== undefined) put(m[4] ? `[그림: ${m[4]}]` : '[그림]');
      else if (m[5] !== undefined) walk(m[5]); else if (m[6]) put(m[6]); else if (m[8]) nest('b', m[8]); else if (m[10]) nest('x', m[10]); else if (m[11] || m[12]) nest('i', m[11] || m[12]);
      else if (/^<br/i.test(m[0])) put(' ');
    }
    put(t.slice(k));
  };
  walk(src);
  return { t: out, runs: runs.filter(r => r.b || r.i || r.c || r.x) };
}
// 그림: 코드 안에 적힌 것은 건너뛴다
const PICS = /(`+)[\s\S]*?[^`]\1(?!`)|\[?!\[([^\]]*)\]\(\s*(<[^>]+>|(?:[^()"]|\([^()]*\))+?)(?:\s+"[^"]*")?\s*\)(?:\]\([^)]*\))?/g;
function picName(s) { // 적힌 주소 → 파일 이름. 인터넷 주소와 data: 는 그대로
  s = s.trim().replace(/^<|>$/g, '').replace(/^file:\/\/\/?/i, '');
  if (/^([a-z][a-z\d+.-]+:|\/\/)/i.test(s)) return s;
  s = s.replace(/[?#].*$/, ''); try { s = decodeURIComponent(s); } catch {}
  return s.replace(/\\/g, '/').replace(/^(\.\/)+/, '');
}
const isSplit = r => !!r && r.includes('|') && /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(r); // 표의 둘째 줄
const cellsOf = r => r.trim().replace(/^\||(?<!\\)\|$/g, '').split(/(?<!\\)\|/).map(c => c.trim());
function parseMd(src) {
  const rows = src.replace(/^---\n[\s\S]*?\n---(\n|$)/, '').split('\n'), blocks = [], toc = [], refs = new Map();
  let text = '', para = null, table = null;
  for (const r of rows) { const m = r.match(/^\s{0,3}\[([^\]^]+)\]:\s+(\S+)/); if (m) refs.set(m[1].toLowerCase(), m[2]); }
  const plain = t => t.replace(/<img\b[^>]*>/gi, h => { const g = n => (h.match(new RegExp('\\b' + n + '\\s*=\\s*("([^"]*)"|\'([^\']*)\')', 'i')) || []).slice(2).find(x => x !== undefined) || ''; return g('src') ? `![${g('alt').replace(/[[\]]/g, '')}](<${g('src')}>)` : ''; })
    .replace(/!\[\[([^\]|]+)(\|[^\]]*)?\]\]/g, '![](<$1>)')
    .replace(/(!?)\[([^\]]*)\]\[([^\]]*)\]/g, (all, i, t, id) => refs.has((id || t).toLowerCase()) ? `${i}[${t}](<${refs.get((id || t).toLowerCase())}>)` : all);
  const addRow = (r, head) => { // 칸마다 위치를 기억한다. 글로는 가운뎃점으로 이어 둔다
    const b = { k: 'row', s: text.length, runs: [], cells: [], head, table };
    cellsOf(plain(r)).forEach((c, j) => {
      if (j) text += '   ·   '; const x = inline(c), s = text.length; text += x.t;
      b.cells.push({ s, e: text.length, runs: x.runs }); b.runs.push(...x.runs.map(q => ({ ...q, s: q.s + s - b.s, e: q.e + s - b.s })));
    });
    b.e = text.length; text += '\n'; table.rows.push(b); table.n = Math.max(table.n, b.cells.length); blocks.push(b);
  };
  const add = (k, t, more = {}, raw) => {
    const r = raw ? { t, runs: [] } : inline(t), s = text.length; if (k === 'p' && !r.t.trim()) return;
    text += r.t + '\n'; const b = { k, s, e: s + r.t.length, runs: r.runs, ...more }; blocks.push(b);
    if (k[0] === 'h' && k !== 'hr' && r.t.trim()) toc.push({ s, e: b.e, d: +k[1] });
  };
  const flush = () => { if (para) { const { k, t, more } = para; para = null; for (const [i, x] of t.split('\u0000').entries()) {
    let at = 0, n = 0; const put = s => { if (s.trim()) add(k, s.trim(), i || n++ ? { ...more, m: '', tight: !!i } : more); }; // 그림은 글 사이에서 빼내 한 줄을 차지하게 한다
    const y = plain(x); for (const m of y.matchAll(PICS)) if (m[3] !== undefined) { put(y.slice(at, m.index)); at = m.index + m[0].length; add('img', m[2] ? `[그림: ${m[2]}]` : '[그림]', { src: picName(m[3]), alt: m[2] }, true); }
    put(y.slice(at));
  } } };
  for (let i = 0; i < rows.length; i++) {
    let r = rows[i], q = 0, m;
    if ((m = r.match(/^\s{0,3}(```+|~~~+)/))) {
      flush(); let j = i + 1, first = true; for (; j < rows.length && !rows[j].trim().startsWith(m[1]); j++) { add('code', rows[j] || ' ', { first }, true); first = false; }
      if (!first) blocks.at(-1).last = true; i = j; continue;
    }
    while ((m = r.match(/^\s{0,3}>\s?/))) { r = r.slice(m[0].length); q++; }
    if (!r.trim()) { flush(); table = null; continue; }
    if (/^\s{0,3}\[[^\]^]+\]:\s+\S+/.test(r) && !para) continue;
    if (table && r.includes('|')) { addRow(r, false); continue; }
    table = null;
    if (r.includes('|') && !para && isSplit(rows[i + 1])) {
      table = { rows: [], n: 0, align: cellsOf(rows[i + 1]).map(c => /^:-+:$/.test(c) ? .5 : /-:$/.test(c) ? 1 : 0) };
      addRow(r, true); i++; continue;
    }
    if ((m = r.match(/^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/))) { flush(); add('h' + Math.min(3, m[1].length), m[2]); continue; }
    if (para?.k === 'p' && !q && (m = r.match(/^\s{0,3}(=+|-+)\s*$/))) { const t = para.t; para = null; add(m[1][0] === '=' ? 'h1' : 'h2', t); continue; }
    if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(r)) { flush(); add('hr', '', {}, true); continue; }
    if ((m = r.match(/^(\s*)([-*+]|\d{1,9}[.)])\s+(\[[ xX]\]\s+)?(.*)$/))) {
      flush(); para = { k: 'li', t: m[4], more: { d: Math.min(5, Math.floor(m[1].length / 2)), q, m: m[3] ? (/x/i.test(m[3]) ? '☑' : '☐') : /\d/.test(m[2]) ? m[2] : '•' } };
      if (/ {2}$|\\$/.test(r)) para.t = para.t.replace(/\s*\\?$/, '') + '\u0000'; continue;
    }
    const hard = / {2}$|\\$/.test(r) ? '\u0000' : '', t = r.trim().replace(/\\$/, '') + hard;
    if (para && (para.more.q || 0) === q) para.t += (/\u0000$/.test(para.t) ? '' : ' ') + t; else { flush(); para = { k: 'p', t, more: { q } }; }
  }
  flush();
  return { text, blocks, toc };
}

/* ───────── 글자 폭 ───────── */
const ruler = document.createElement('canvas').getContext('2d'), widths = new Map();
function widthOf(font) { // 글꼴마다 글자 폭을 한 번만 잰다(크기 1 기준)
  let f = widths.get(font); if (f) return f;
  const w = new Float32Array(65536).fill(-1), far = new Map();
  const ask = c => { prep(ruler, font, 100); return ruler.measureText(c).width / 100; };
  f = (code, ch) => {
    if (ch) { let v = far.get(ch); if (v === undefined) far.set(ch, v = ask(ch)); return v; }
    let v = w[code]; if (v < 0) v = w[code] = (code >= 0x300 && code < 0x370) || code === 0x200d || code === 0xfe0f ? 0 : ask(String.fromCharCode(code)); return v;
  };
  widths.set(font, f); return f;
}
function prep(ctx, font, px) { ctx.font = font.replace('$', px + 'px'); ctx.fontKerning = 'none'; ctx.textRendering = 'geometricPrecision'; }
const fontName = (face, b, i) => `${i ? 'italic ' : ''}${b ? 700 : 400} $ ${face}`;

const isCJK = c => c >= 0x1100 && (c < 0x1200 || c >= 0x2e80 && c < 0xd7a4 || c >= 0xf900 && c < 0xfb00 || c >= 0xff00 && c < 0xfff0);
const isHangul = c => c >= 0xac00 && c < 0xd7a4 || c >= 0x3130 && c < 0x3190;
const NO_HEAD = new Set([...`.,!?:;)]}%~…·‥、。」』】〉》”’"'）］，．！？：；ー々`].map(c => c.charCodeAt(0))); // 줄 앞에 오지 않는 글자
const NO_TAIL = new Set([...'([{“‘「『【〈《（［'].map(c => c.charCodeAt(0)));                      // 줄 끝에 남지 않는 글자

/* ───────── 쪽 나누기 ───────── */
class TextDoc {
  constructor({ text, blocks, toc }, kind) { this.text = text; this.blocks = blocks; this.kind = kind; this.toc = toc.length > 1 ? toc : []; this.pics = new Map(); }
  srcs() { return [...new Set(this.blocks.filter(b => b.k === 'img').map(b => b.src))]; }
  runAt(b, i) { return b.runs?.length ? b.runs.find(r => i >= b.s + r.s && i < b.s + r.e) : null; }
  look(b) { // 덩어리 종류별 모양
    const z = this.type.size, g = this.lead, md = this.kind === 'md', base = { fs: z, lh: z * g, face: this.face, x: 0, first: 0, up: 0, down: 0, keep: md, just: !md, bold: false, ink: INK };
    switch (b.k) {
      case 'p': return md ? { ...base, up: b.tight ? 0 : z * .8, down: z * .8, x: (b.q || 0) * z, ink: b.q ? '#46493f' : INK } : { ...base, first: z };
      case 'raw': return { ...base, just: false };
      case 'ch': return { ...base, fs: z * 1.3, lh: z * 1.3 * 1.4, up: z * 2, down: z * 1.4, bold: true, just: false, keep: true, head: true };
      case 'h1': return { ...base, fs: z * 1.55, lh: z * 1.55 * 1.4, up: z * 2, down: z * 1.3, bold: true, head: true };
      case 'h2': return { ...base, fs: z * 1.2, lh: z * 1.2 * 1.4, up: z * 1.7, down: z * .55, bold: true, head: true };
      case 'h3': return { ...base, fs: z * 1.04, lh: z * 1.04 * 1.4, up: z * 1.4, down: z * .4, bold: true, head: true };
      case 'li': return { ...base, x: z * (1.35 + b.d * 1.25 + (b.q || 0)), up: b.tight ? 0 : z * .28, down: z * .28 };
      case 'code': return { ...base, fs: z * .88, lh: z * 1.5, face: FACES.mono, x: z * .8, pad: z * .8, up: b.first ? z * 1.1 : 0, down: b.last ? z * 1.1 : 0, keep: false };
      case 'row': return { ...base, up: b.head ? z : 0, down: b === b.table.rows.at(-1) ? z : 0 };
      case 'img': return { ...base, up: z, down: z };
      case 'hr': return { ...base, lh: z, up: z * .8, down: z * .8 };
    }
  }
  layout(type) { // type: { font, size, gap, edge }
    const L = LOOK[this.kind]; this.type = type; this.lead = L.gap[type.gap]; this.face = FACES[type.font];
    const mx = this.mx = L.edge[type.edge], top = TOP, end = PH - END, room = PW - mx * 2, text = this.text;
    const lines = this.lines = [], heads = this.heads = [0]; // heads: 쪽마다 첫 줄 번호
    const boxes = this.boxes = [], again = this.again = []; // 쪽마다: 표의 줄 상자, 다음 쪽에 다시 그리는 표 머리
    let y = top, gap = 0;
    const page = () => { if (heads.at(-1) !== lines.length) heads.push(lines.length); y = top; gap = 0; };
    for (const b of this.blocks) {
      if (b.k === 'gap') { if (y > top) gap = Math.max(gap, type.size * this.lead * Math.min(b.n, 2) * .5); continue; }
      const k = b.look = this.look(b);
      gap = Math.max(gap, k.up);
      if (y > top) y += gap;
      if (b.k === 'img') { // 쪽보다 크면 줄이고, 조금 모자라면 남은 자리에 맞춘다
        const p = this.pics.get(b.src); let w = p ? Math.min(p.w, room) : room, h = p ? w * p.h / p.w : 58;
        const fitTo = v => { w *= v / h; h = v; };
        if (h > end - top) fitTo(end - top); if (y + h > end) { if (p && end - y > h * .72) fitTo(end - y); else page(); }
        k.lh = h; lines.push({ b, s: b.s, e: b.e, x: (room - w) / 2, y, sp: 0, w }); y += h; gap = k.down; continue;
      }
      if (b.k === 'row') {
        if (b.head) this.fitTable(b.table, room);
        const put = (r, m, to) => { (boxes[heads.length - 1] ||= []).push({ y, h: m.h, w: b.table.wide, head: r.head }); for (const l of m.lines) { l.y += y; to.push(l); } y += m.h; };
        const m = this.tableRow(b);
        if (m.h < end - top) {
          if (y > top && y + m.h + (b.head ? b.table.fs * 3 : 0) > end) {
            page(); const h = b.table.rows[0], hm = h !== b && this.tableRow(h); if (hm && hm.h + m.h < end - top) put(h, hm, again[heads.length - 1] ||= []);
          }
          put(b, m, lines); gap = k.down; continue;
        } // 한 쪽보다 긴 줄은 아래에서 보통 글처럼 흘려보낸다
      }
      if (k.head && y > top && y + k.lh + type.size * this.lead * 2 > end) page(); // 제목만 쪽 끝에 남지 않게
      for (const [s, e, more] of this.breakLines(b, k, room)) {
        if (y > top && y + k.lh > end + .5) page();
        const ln = { b, s, e, x: k.x + (s === b.s ? k.first : 0), y, sp: 0 };
        if (more && k.just) { // 양쪽 맞춤. 너무 벌어지는 줄은 그대로 둔다
          let n = 0; for (let i = s; i < e; i++) if (text.charCodeAt(i) === 32) n++;
          const left = room - (k.pad || 0) - ln.x - this.span(ln, s, e); if (n && left / n < type.size * .9) ln.sp = left / n;
        }
        lines.push(ln); y += k.lh;
      }
      gap = k.down;
    }
    if (heads.length > 1 && heads.at(-1) === lines.length) heads.pop();
    this.numPages = heads.length;
  }
  fitTable(t, room) { // 칸 폭: 낱말이 잘리지 않는 가장 큰 글자로, 넉넉하면 내용만큼만
    const z = this.type.size;
    for (const f of [.92, .84, .76]) {
      const fs = t.fs = z * f, pad = t.pad = fs * .65, max = Array(t.n).fill(fs), min = Array(t.n).fill(fs);
      for (const r of t.rows) r.cells.forEach((c, j) => {
        const l = { b: { ...c, look: { fs, face: this.face, bold: r.head } }, sp: 0 }; max[j] = Math.max(max[j], this.span(l, c.s, c.e) + 1);
        for (const m of this.text.slice(c.s, c.e).matchAll(/\S+/g)) min[j] = Math.max(min[j], this.span(l, c.s + m.index, c.s + m.index + m[0].length) + 1);
      });
      const sum = a => a.reduce((x, y) => x + y, 0), free = room - pad * 2 * t.n, a = sum(max), b = sum(min);
      t.keep = b <= free;
      if (a <= free) t.w = max; else if (t.keep) { // 짧은 칸은 한 줄로 다 보이게 먼저 채우고, 긴 칸들이 남은 폭을 나눈다
        const at = v => max.map((m, j) => Math.min(m, Math.max(min[j], v))); let lo = 0, hi = free;
        for (let i = 0; i < 30; i++) { const v = (lo + hi) / 2; sum(at(v)) > free ? hi = v : lo = v; } t.w = at(lo);
      }
      else { const c = max.map(v => Math.min(v, free / 2)), s = sum(c), low = Math.min(fs * 2, free / t.n); const w = c.map(v => Math.max(low, v / s * free)), o = sum(w); t.w = w.map(v => v / o * free); }
      if (t.keep) break;
    }
    t.w = t.w.map(v => v + t.pad * 2); let x = 0; t.x = t.w.map(v => (x += v) - v); t.wide = x;
  }
  tableRow(r) { // 한 줄의 글줄들(위를 0으로)과 높이
    const t = r.table, lh = t.fs * 1.5, gap = t.fs * .42; let most = 1; const lines = [];
    r.cells.forEach((c, j) => {
      const x = t.x[j] + t.pad, right = t.x[j] + t.w[j] - t.pad + .5, look = { fs: t.fs, lh, face: this.face, x, first: 0, bold: r.head, keep: t.keep, ink: INK }, b = { k: 'cell', ...c, look };
      const got = this.breakLines(b, look, right).filter(([s, e]) => e > s); most = Math.max(most, got.length);
      got.forEach(([s, e], i) => { const l = { b, s, e, x, y: gap + i * lh, sp: 0 }; l.x += Math.max(0, right - x - this.span(l, s, e)) * (t.align[j] || 0); lines.push(l); });
    });
    return { lines, h: most * lh + gap * 2 };
  }
  breakLines(b, k, room) { // 덩어리를 줄로 나눈다: [시작, 끝, 뒤에 더 있는지]
    const text = this.text, out = [], max = room - (k.pad || 0);
    let from = b.s, i = from, x = k.x + k.first, brk = -1, prev = 0;
    if (b.s === b.e) return [[b.s, b.e, false]];
    const plain = widthOf(fontName(k.face, k.bold)), styled = b.runs?.length;
    while (i < b.e) {
      const c = text.charCodeAt(i), two = c >= 0xd800 && c < 0xdc00 ? text.slice(i, i + 2) : null;
      const w = (styled ? widthOf(this.fontOf(b, k, i)) : plain)(c, two) * k.fs * (styled && this.runAt(b, i)?.c ? .9 : 1);
      if (c !== 32) {
        if (i > from && (prev === 32 || !NO_HEAD.has(c) && !NO_TAIL.has(prev) && (isCJK(c) || isCJK(prev)) && !(k.keep && (isHangul(c) || isHangul(prev) || c < 0x2e80 || prev < 0x2e80)))) brk = i;
        if (x + w > max + .01 && i > from) {
          const cut = brk > from ? brk : i; let e = cut; while (e > from && text.charCodeAt(e - 1) === 32) e--;
          out.push([from, e, true]); from = i = cut; x = k.x; brk = -1; prev = 0; continue;
        }
      }
      x += w; prev = c; i += two ? 2 : 1;
    }
    out.push([from, b.e, false]);
    return out;
  }
  fontOf(b, k, i) { const r = this.runAt(b, i); return fontName(r?.c ? FACES.mono : k.face, k.bold || r?.b, r?.i); }
  span(ln, a, z) { // 줄 안에서 a부터 z까지의 폭
    const { b } = ln, k = b.look, text = this.text; let x = 0;
    for (let i = a; i < z; i++) {
      const c = text.charCodeAt(i), two = c >= 0xd800 && c < 0xdc00 ? text.slice(i, i + 2) : null, r = this.runAt(b, i);
      x += widthOf(this.fontOf(b, k, i))(c, two) * k.fs * (r?.c ? .9 : 1) + (c === 32 ? ln.sp : 0); if (two) i++;
    }
    return x;
  }
  parts(ln) { // 같은 모양으로 이어지는 조각
    const cuts = [ln.s, ln.e]; for (const r of ln.b.runs || []) for (const p of [r.s, r.e]) if (ln.b.s + p > ln.s && ln.b.s + p < ln.e) cuts.push(ln.b.s + p);
    cuts.sort((a, b) => a - b); return cuts.slice(1).map((e, i) => [cuts[i], e]).filter(([s, e]) => e > s);
  }
  /* 위치 ↔ 쪽 */
  linesOf(n) { return this.lines.slice(this.heads[n - 1], this.heads[n] ?? this.lines.length); }
  startOf(n) { return this.lines[this.heads[n - 1]]?.s ?? 0; }
  lineAt(at) { let a = 0, z = this.lines.length - 1; while (a < z) { const m = (a + z + 1) >> 1; if (this.lines[m].s <= at) a = m; else z = m - 1; } return a; }
  pageAt(at) { const l = this.lineAt(at); let a = 0, z = this.heads.length - 1; while (a < z) { const m = (a + z + 1) >> 1; if (this.heads[m] <= l) a = m; else z = m - 1; } return a + 1; }
  yOf(at) { return (this.lines[this.lineAt(at)]?.y ?? TOP) / PH; }
  near(n, y) { let hit = this.startOf(n); for (const l of this.linesOf(n)) if (l.y / PH <= y) hit = l.s; return hit; } // 쪽 안의 높이에서 가장 가까운 줄
  rects(from, to, n) { // 쪽 n에서 from~to가 차지하는 줄 상자(쪽 크기에 대한 비율)
    const out = [];
    for (const l of this.linesOf(n)) {
      const a = Math.max(from, l.s), z = Math.min(to, l.e); if (z <= a) continue;
      if (l.w) { out.push([(this.mx + l.x) / PW, l.y / PH, l.w / PW, l.b.look.lh / PH]); continue; }
      const k = l.b.look, h = Math.min(k.lh, k.fs * 1.4);
      out.push([(this.mx + l.x + this.span(l, l.s, a)) / PW, (l.y + (k.lh - h) / 2) / PH, this.span(l, a, z) / PW, h / PH]);
    }
    return out;
  }
  /* pdf.js 문서와 같은 모양 */
  async getPage(n) {
    return {
      getViewport: ({ scale, offsetX = 0, offsetY = 0 }) => ({ width: PW * scale, height: PH * scale, scale, offsetX, offsetY }),
      render: ({ canvasContext: c, viewport: v }) => { this.draw(c, v, n); return { promise: Promise.resolve(), cancel() {} }; },
    };
  }
  draw(c, v, n) {
    c.setTransform(1, 0, 0, 1, 0, 0); c.fillStyle = PAPER; c.fillRect(0, 0, c.canvas.width, c.canvas.height);
    c.setTransform(v.scale, 0, 0, v.scale, v.offsetX, v.offsetY); c.textBaseline = 'alphabetic';
    const mx = this.mx, z = this.type.size;
    for (const [i, r] of (this.boxes[n - 1] || []).entries()) {
      if (r.head) { c.fillStyle = '#2f4d4214'; c.fillRect(mx, r.y, r.w, r.h); }
      c.fillStyle = r.head ? '#2f4d4280' : '#1d2a2426'; c.fillRect(mx, r.y + r.h - .5, r.w, 1); if (!i && !r.head) c.fillRect(mx, r.y - .5, r.w, 1);
    }
    for (const l of [...this.again[n - 1] || [], ...this.linesOf(n)]) {
      const { b } = l, k = b.look, base = l.y + k.lh / 2 + k.fs * .36;
      for (let q = 0; q < (b.q || 0); q++) { c.fillStyle = '#2f4d4255'; c.fillRect(mx + q * z, l.y, 2.5, k.lh); }
      if (b.k === 'code') { c.fillStyle = '#2f4d4212'; c.fillRect(mx, l.y - (b.first && l.s === b.s ? z * .4 : 0), PW - mx * 2, k.lh + (b.first && l.s === b.s ? z * .4 : 0) + (b.last && l.e === b.e ? z * .4 : 0)); }
      if (l.w) {
        const p = this.pics.get(b.src), x = mx + l.x;
        if (p) { c.imageSmoothingQuality = 'high'; c.drawImage(p.img, x, l.y, l.w, k.lh); continue; }
        c.fillStyle = '#2f4d420d'; c.strokeStyle = '#2f4d4233'; c.lineWidth = 1; c.beginPath(); c.roundRect(x + .5, l.y + .5, l.w - 1, k.lh - 1, 8); c.fill(); c.stroke();
        const web = /^(https?:|\/\/)/i.test(b.src), name = web ? b.src : b.src.startsWith('data:') ? '' : b.src;
        prep(c, fontName(FACES.sans), 12); c.wordSpacing = '0px'; c.textAlign = 'center'; c.fillStyle = '#53564f'; c.fillText(web ? '인터넷에 있는 그림은 불러오지 않습니다' : '그림 파일을 찾지 못했습니다', PW / 2, l.y + 25);
        c.fillStyle = '#7b7e75'; c.fillText(name.length > 56 ? name.slice(0, 26) + '…' + name.slice(-28) : name, PW / 2, l.y + 43, l.w - 24); c.textAlign = 'left'; continue;
      }
      if (b.k === 'hr') { c.fillStyle = '#1d2a2433'; c.fillRect(mx, l.y + k.lh / 2, PW - mx * 2, 1); continue; }
      if (b.m && l.s === b.s) {
        prep(c, fontName(k.face), k.fs); c.fillStyle = KEY; c.wordSpacing = '0px'; c.textAlign = 'right'; c.fillText(b.m, mx + l.x - z * .45, base); c.textAlign = 'left';
      }
      let x = mx + l.x;
      for (const [s, e] of this.parts(l)) {
        const r = this.runAt(b, s), w = this.span(l, s, e);
        if (r?.c) { c.fillStyle = '#2f4d4214'; c.beginPath(); c.roundRect(x - 1, l.y + (k.lh - k.fs * 1.4) / 2, w + 2, k.fs * 1.4, 4); c.fill(); }
        prep(c, this.fontOf(b, k, s), k.fs * (r?.c ? .9 : 1)); c.wordSpacing = l.sp + 'px'; c.fillStyle = k.ink;
        if (l.sp && !('wordSpacing' in c)) { let u = x; for (const m of this.text.slice(s, e).matchAll(/\S+\s*/g)) { u = x + this.span(l, s, s + m.index); c.fillText(m[0], u, base); } } // 낱말 사이를 벌리지 못하는 사파리에서는 낱말마다 자리를 잡아 그린다
        else c.fillText(this.text.slice(s, e), x, base);
        if (r?.x) c.fillRect(x, base - k.fs * .3, w, 1);
        x += w;
      }
    }
    c.wordSpacing = '0px'; prep(c, fontName(FACES.sans), 12); c.fillStyle = '#6a6c62'; c.textAlign = 'center'; c.fillText(String(n), PW / 2, PH - 26); c.textAlign = 'left';
  }
  layer(t, n, scale) { // 끌어서 고를 수 있는 보이지 않는 글자
    const made = [];
    for (const l of this.linesOf(n)) {
      if (l.e <= l.s) continue;
      if (l.w) { // 그림은 누르면 크게 볼 수 있게 자리만 둔다
        const p = this.pics.get(l.b.src); if (!p) continue;
        const i = document.createElement('i'); i.className = 'pic'; i.title = '크게 보기'; i.dataset.src = l.b.src; i.style.cssText = `left:${(this.mx + l.x) * scale}px;top:${l.y * scale}px;width:${l.w * scale}px;height:${l.b.look.lh * scale}px`; t.append(i); continue;
      }
      const k = l.b.look, sp = document.createElement('span'); sp.dataset.s = l.s;
      for (const [s, e] of this.parts(l)) {
        const p = document.createElement('i'), r = this.runAt(l.b, s); p.textContent = this.text.slice(s, e); p.style.font = this.fontOf(l.b, k, s).replace('$', k.fs * scale * (r?.c ? .9 : 1) + 'px/1'); sp.append(p);
      }
      sp.style.cssText = `left:${(this.mx + l.x) * scale}px;top:${l.y * scale}px;height:${k.lh * scale}px;line-height:${k.lh * scale}px;font-size:${k.fs * scale}px;word-spacing:${l.sp * scale}px`;
      t.append(sp); made.push([sp, this.span(l, l.s, l.e) * scale]);
    }
    const now = made.map(([s]) => s.offsetWidth); made.forEach(([s, w], i) => { if (now[i]) s.style.transform = `scaleX(${w / now[i]})`; });
  }
}
function openText(buf, kind) {
  const t = decodeText(buf); if (t === null) throw new Error('글자 문서가 아님');
  return new TextDoc(kind === 'md' ? parseMd(t) : parseTxt(t), kind);
}

/* ───────── 표지: 단색 천에 제목 종이 ───────── */
const CLOTH = ['#2f4d42', '#3f5470', '#74503f', '#5c4a66', '#7a4148', '#4a5a3a', '#6b5a34', '#37585e'];
function textCover(name, kind, cloth) {
  const c = document.createElement('canvas'), x = c.getContext('2d'), W = c.width = 300, H = c.height = 424;
  x.fillStyle = cloth; x.fillRect(0, 0, W, H);
  const font = fontName(FACES.serif, true); prep(x, font, 26);
  const rows = ['']; let cut = false;
  for (const w of name.trim().split(/(?<=\s)/)) for (const part of x.measureText(w.trim()).width > 176 ? [...w] : [w]) {
    if (x.measureText((rows.at(-1) + part).trim()).width > 176 && rows.at(-1)) { if (rows.length === 5) { cut = true; break; } rows.push(''); }
    if (!cut) rows[rows.length - 1] += part;
  }
  if (cut) rows[4] = rows[4].trim().slice(0, -1) + '…';
  const h = rows.length * 38 + 38;
  x.fillStyle = '#f6f5ee'; x.beginPath(); x.roundRect(48, 55, 216, h, 4); x.fill();
  x.fillStyle = '#1d1d1f'; rows.forEach((r, i) => x.fillText(r.trim(), 68, 55 + 19 + i * 38 + 28));
  prep(x, fontName(FACES.sans, true), 20); x.fillStyle = '#ffffffd9'; x.fillText(kind.toUpperCase(), 48, H - 36);
  return c.toDataURL('image/png');
}

/* ───────── 그림 ───────── */
const PIC_TYPE = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', svg: 'image/svg+xml', avif: 'image/avif' };
const picType = n => PIC_TYPE[(n.match(/\.([a-z]+)$/i) || [])[1]?.toLowerCase()];
async function loadPics(doc, saved = {}) { // 저장해 둔 그림을 그릴 수 있게 준비한다. 못 읽는 그림은 빈 상자로 나온다
  const urls = [];
  await Promise.all(doc.srcs().map(async src => {
    let url = /^data:image\//i.test(src) ? src : null; if (!url && saved[src]) urls.push(url = URL.createObjectURL(saved[src])); if (!url) return;
    const img = new Image(); img.src = url;
    try { await img.decode(); if (img.naturalWidth && img.naturalHeight) doc.pics.set(src, { img, w: img.naturalWidth, h: img.naturalHeight }); } catch (e) { console.warn('그림을 읽지 못함', e.message); }
  }));
  return () => urls.forEach(u => URL.revokeObjectURL(u));
}
