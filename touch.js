'use strict';
/* 손가락 조작. app.js 뒤에 읽으며, 터치 기기에서만 움직인다(touch는 app.js에서 정한다).
   밀기: 책장 넘기기 / 옆 가장자리 누르기: 앞뒤 장 / 두 손가락: 확대, 글자 문서는 글자 크기 / 두 번 누르기: 확대와 원래대로 / 길게 누르기: 글자 고르기 */
if (touch) (() => {
  const st = $('stage');
  // 아래쪽 조작부를 한곳에 모은다
  const dock = el('div', 'dock'), row = el('div', 'row');
  row.append(document.querySelector('.tools'), $('zoomSide')); dock.append(document.querySelector('.foot'), row); $('type').after(dock);
  $('btnFull').hidden = !document.fullscreenEnabled; // 아이폰에는 전체 화면 기능이 없다

  // 아이폰은 홈 화면에 넣은 앱과 사파리의 보관함이 따로라서, 책을 넣기 전에 알려 준다
  if (navigator.standalone === false) $('hero').before(el('div', '', { id: 'install', innerHTML: '<b>먼저 홈 화면에 추가해 주세요</b>사파리의 공유 단추를 누르고 ‘홈 화면에 추가’를 고르세요. 여기에 넣은 책은 홈 화면의 스륵으로 옮겨지지 않으니, 추가한 뒤 그 아이콘으로 열어 책을 넣어 주세요.' }));

  /* ───────── 밀어서 넘기기 ───────── */
  st.addEventListener('pointerdown', e => {
    if (!book || !e.isPrimary || tool || zoom > 1 || guard || !$('panel').hidden || e.target.closest('.note,button')) return;
    const x0 = e.clientX, y0 = e.clientY;
    const stop = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', stop); removeEventListener('pointercancel', stop); };
    const move = ev => {
      if (!ev.isPrimary) return;
      if (!book || pinching || !getSelection().isCollapsed) return stop();
      const dx = ev.clientX - x0, dy = ev.clientY - y0;
      if (Math.hypot(dx, dy) < 10) return;
      stop(); if (Math.abs(dx) <= Math.abs(dy)) return;
      if (fill && bars) showBars(false);
      try { st.setPointerCapture(ev.pointerId); } catch {} // 넘기는 동안 손가락 밑의 쪽이 새로 그려져도 움직임을 놓치지 않는다
      grabLeaf(ev, dx < 0 ? 1 : -1, x0);
    };
    addEventListener('pointermove', move); addEventListener('pointerup', stop); addEventListener('pointercancel', stop);
  });

  /* ───────── 누르기 ───────── */
  let tapAt = 0, tapX = 0, tapY = 0, tapTimer;
  st.addEventListener('click', e => {
    if (!book || pinching) return;
    if (!$('panel').hidden) return togglePanel();
    if (guard) { if (!e.target.closest('.note')) { document.activeElement?.blur(); getSelection().removeAllRanges(); } return; }
    if (e.target.closest('.note,button')) return;
    const p = e.target.closest('.page'), b = p?.getBoundingClientRect(), n = p && +p.dataset.n;
    const x = p && (e.clientX - b.left) / b.width, y = p && (e.clientY - b.top) / b.height;
    if (tool === 'memo') { if (p && !flip) newNote(p, x, y); return; }
    if (tool) return;
    if (p && !flip) {
      if (hlAt(n, x, y)) return clickHl(n, x, y, e);
      if (e.target.matches('.pic')) return showPic(e.target.dataset.src);
    }
    const box = st.getBoundingClientRect(), side = (e.clientX - box.left) / box.width;
    if (zoom <= 1 && (side < .24 || side > .76)) { if (fill && bars) showBars(false); return turn(side < .5 ? -1 : 1); }
    const twice = e.timeStamp - tapAt < 320 && Math.hypot(e.clientX - tapX, e.clientY - tapY) < 40;
    clearTimeout(tapTimer); tapAt = twice ? 0 : e.timeStamp; tapX = e.clientX; tapY = e.clientY;
    if (twice && zoom === 1 && canTrim() && !flip && (whole || spills(visible()[0]))) { whole = whole ? 0 : visible()[0]; return layout(); }
    if (twice) { if (!book.kind) setZoom(zoom > 1 ? 1 : 2.2, { x: e.clientX, y: e.clientY }); return; }
    if (fill) tapTimer = setTimeout(() => book && showBars(!bars), book.kind ? 0 : 320);
  });
  $('list').addEventListener('click', e => { if (e.target.closest('.th,.toc,.go')) togglePanel(); });

  /* ───────── 두 손가락 확대 ───────── */
  let pin = null;
  const pair = t => ({ x: (t[0].clientX + t[1].clientX) / 2, y: (t[0].clientY + t[1].clientY) / 2, d: Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY) || 1 });
  st.addEventListener('touchstart', e => {
    if (!book || !$('panel').hidden) return;
    if (e.touches.length === 2) {
      for (const t of e.touches) { t.target.addEventListener('touchmove', pinch, { passive: false }); t.target.addEventListener('touchend', letGo); t.target.addEventListener('touchcancel', letGo); } // 쪽이 새로 그려져 누른 자리가 사라져도 끝까지 따라간다
      e.preventDefault(); pinching = true; downInBook = false; clearTimeout(tapTimer);
      settle(); getSelection().removeAllRanges(); hidePop();
      const r = $('desk').getBoundingClientRect(); pin = { ...pair(e.touches), zoom, k: 1, dx: 0, dy: 0 };
      $('desk').style.transformOrigin = `${pin.x - r.left}px ${pin.y - r.top}px`;
    } else if (tool === 'hl' && e.touches.length === 1 && e.target.closest('.page') && !e.target.closest('.note,button')) e.preventDefault(); // 칠하는 동안 시스템의 글자 고르기가 끼어들지 않게 한다
  }, { passive: false });
  const pinch = e => {
    if (!pin || e.touches.length < 2) return;
    if (e.cancelable) e.preventDefault();
    const now = pair(e.touches), k = now.d / pin.d;
    pin.k = book.kind ? clamp(k, .5, 2.5) : clamp(k, .8 / pin.zoom, 5 / pin.zoom); pin.dx = now.x - pin.x; pin.dy = now.y - pin.y;
    $('desk').style.transform = `translate(${pin.dx}px,${pin.dy}px) scale(${pin.k})`;
  };
  st.addEventListener('touchmove', pinch, { passive: false });
  const letGo = e => {
    if (pin && e.touches.length < 2) {
      const { x, y, k, dx, dy, zoom: z } = pin; pin = null;
      $('desk').style.transform = $('desk').style.transformOrigin = '';
      if (book?.kind) setSize(Math.round(pdf.doc.type.size * k));
      else if (book) {
        const to = z * k < 1.08 ? 1 : Math.min(4, z * k);
        if (Math.abs(to - zoom) >= .01) setZoom(to, { x, y });
        if (zoom > 1) st.scrollBy(-dx, -dy);
      }
    }
    if (!e.touches.length) setTimeout(() => { pinching = false; }, 60);
  };
  st.addEventListener('touchend', letGo); st.addEventListener('touchcancel', letGo);
  for (const k of ['gesturestart', 'gesturechange']) document.addEventListener(k, e => e.preventDefault()); // 사파리가 화면 전체를 확대하지 않게 한다

  /* ───────── 형광펜: 손가락이 지나간 글자를 고른다. 칠하는 일은 app.js가 한다 ───────── */
  function caretAt(p, x, y) { // 가장 가까운 글자의 자리
    let hit = null, box, far = Infinity;
    for (const s of p.querySelectorAll('.textLayer span')) {
      if (s.querySelector('span') || !s.textContent.trim()) continue;
      const r = s.getBoundingClientRect(), d = Math.max(r.top - y, 0, y - r.bottom) * 4 + Math.max(r.left - x, 0, x - r.right);
      if (d < far) { far = d; hit = s; box = r; }
    }
    if (!hit) return null;
    const cx = clamp(x, box.left + .5, box.right - .5), r = x <= box.left || x >= box.right ? null : document.caretRangeFromPoint?.(cx, (box.top + box.bottom) / 2);
    if (r && hit.contains(r.startContainer) && r.startContainer.nodeType === 3) return [r.startContainer, r.startOffset];
    let left = Math.round(hit.textContent.length * (cx - box.left) / box.width);
    const w = document.createTreeWalker(hit, NodeFilter.SHOW_TEXT); let t = null;
    while (w.nextNode()) { t = w.currentNode; if (left <= t.length) break; left -= t.length; }
    return t && [t, Math.min(left, t.length)];
  }
  let from = null;
  st.addEventListener('pointerdown', e => {
    if (!e.isPrimary) return;
    const p = e.target.closest('.page'); from = tool === 'hl' && downInBook && p ? { p, at: caretAt(p, e.clientX, e.clientY), x: e.clientX, y: e.clientY } : null;
  });
  addEventListener('pointermove', e => {
    if (!from?.at || !downInBook || pinching || !e.isPrimary || Math.hypot(e.clientX - from.x, e.clientY - from.y) < 6) return;
    const to = caretAt(from.p, e.clientX, e.clientY); if (to) getSelection().setBaseAndExtent(...from.at, ...to);
  });
  for (const k of ['pointerup', 'pointercancel']) addEventListener(k, () => { from = null; });

  /* ───────── 길게 눌러 고른 글자 ───────── */
  let selTimer;
  document.addEventListener('selectionchange', () => {
    clearTimeout(selTimer);
    selTimer = setTimeout(() => {
      const s = getSelection(); if (!book || tool || flip || pinching || s.isCollapsed || !s.anchorNode?.parentElement?.closest('.textLayer')) return;
      const r = s.getRangeAt(0).getBoundingClientRect(); if (!selectionPop(r.left + r.width / 2, r.bottom)) return;
      const p = $('pop'); p.style.top = clamp(r.bottom + 18, 8, innerHeight - p.offsetHeight - 24) + 'px'; // 위쪽에는 시스템 메뉴가 뜬다
    }, 350);
  });

  /* ───────── 그 밖 ───────── */
  // 앱을 바꾸거나 화면을 끄면 바로 저장한다. 그대로 꺼질 수 있다
  document.addEventListener('visibilitychange', () => { if (document.hidden && book) { clearTimeout(saveTimer); save(book); } });
  addEventListener('focusout', () => setTimeout(() => { if (!document.activeElement?.matches('input,.tx')) scrollTo(0, 0); }, 50)); // 자판이 내려간 뒤 밀려 올라간 화면을 되돌린다
  navigator.storage?.persist?.().catch(() => {}); // 공간이 모자라도 책을 지우지 말아 달라고 부탁한다
})();
