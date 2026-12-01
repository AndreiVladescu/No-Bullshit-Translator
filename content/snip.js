// Injected on toolbar click: lets the user drag a region, then reports the
// rectangle plus any real page text inside it (so OCR is only needed for images).
(() => {
  if (window.__nbtSnipActive) return;
  window.__nbtSnipActive = true;
  const api = globalThis.browser ?? globalThis.chrome;

  const overlay = document.createElement('div');
  overlay.style.cssText =
    'all:initial;position:fixed;inset:0;z-index:2147483647;cursor:crosshair;' +
    'background:rgba(0,0,0,.25);touch-action:none;user-select:none;';
  const box = document.createElement('div');
  box.style.cssText =
    'all:initial;position:fixed;display:none;pointer-events:none;' +
    'outline:2px solid #ffc43d;box-shadow:0 0 0 100000px rgba(0,0,0,.4);';
  const hint = document.createElement('div');
  hint.textContent = 'Drag to select what to translate · Esc to cancel';
  hint.style.cssText =
    'all:initial;position:fixed;top:14px;left:50%;transform:translateX(-50%);pointer-events:none;' +
    'font:600 13px/1 system-ui,sans-serif;color:#fff;background:#181c24;padding:9px 14px;' +
    'border-radius:8px;box-shadow:0 2px 12px rgba(0,0,0,.4);white-space:nowrap;';
  overlay.append(box, hint);
  document.documentElement.appendChild(overlay);

  let start = null;
  let rect = null;

  function cleanup() {
    overlay.remove();
    window.removeEventListener('keydown', onKey, true);
    window.__nbtSnipActive = false;
  }

  function onKey(e) {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      cleanup();
    }
  }
  window.addEventListener('keydown', onKey, true);

  overlay.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    overlay.setPointerCapture(e.pointerId);
    start = { x: e.clientX, y: e.clientY };
    overlay.style.background = 'transparent';
    hint.style.display = 'none';
    update(e);
    box.style.display = 'block';
  });

  overlay.addEventListener('pointermove', (e) => {
    if (start) update(e);
  });

  overlay.addEventListener('pointerup', (e) => {
    if (!start) return;
    update(e);
    const r = rect;
    start = null;
    if (r.w < 6 || r.h < 6) {
      // An accidental click, not a drag: reset and let the user try again.
      box.style.display = 'none';
      overlay.style.background = 'rgba(0,0,0,.25)';
      hint.style.display = '';
      return;
    }
    cleanup();
    let text = '';
    try {
      text = collectText(r);
    } catch (err) {
      // Page text is a bonus; the screenshot still works without it.
    }
    // Let the overlay disappear from the screen before the screenshot is taken.
    const send = () =>
      api.runtime.sendMessage({
        type: 'snip-done',
        rect: r,
        vw: window.innerWidth,
        text,
        pageLang: document.documentElement.lang || '',
      });
    requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(send, 40)));
  });

  function update(e) {
    const x = Math.min(Math.max(e.clientX, 0), window.innerWidth);
    const y = Math.min(Math.max(e.clientY, 0), window.innerHeight);
    rect = {
      x: Math.min(start.x, x),
      y: Math.min(start.y, y),
      w: Math.abs(x - start.x),
      h: Math.abs(y - start.y),
    };
    box.style.left = rect.x + 'px';
    box.style.top = rect.y + 'px';
    box.style.width = rect.w + 'px';
    box.style.height = rect.h + 'px';
  }

  // Characters from scripts written without spaces are tested one by one.
  const NOSPACE = '\\u3040-\\u30ff\\u3400-\\u9fff\\uf900-\\ufaff\\u0e00-\\u0e7f';
  const TOKEN = new RegExp(`[${NOSPACE}]|[^\\s${NOSPACE}]+`, 'g');

  function collectText(r) {
    const left = r.x, top = r.y, right = r.x + r.w, bottom = r.y + r.h;
    const info = new Map(); // element -> { visible, block }
    const elInfo = (el) => {
      let v = info.get(el);
      if (!v) {
        const cs = getComputedStyle(el);
        let block = el;
        while (block.parentElement && getComputedStyle(block).display.startsWith('inline')) {
          block = block.parentElement;
        }
        v = { visible: cs.visibility !== 'hidden' && cs.opacity !== '0', block };
        info.set(el, v);
      }
      return v;
    };

    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    let out = '';
    let lastBlock = null, lastNode = null, lastEnd = -1;
    let node;
    while ((node = walker.nextNode())) {
      const s = node.nodeValue;
      const el = node.parentElement;
      if (!el || !s.trim()) continue;
      if (/^(SCRIPT|STYLE|NOSCRIPT|TEXTAREA|OPTION|TITLE)$/.test(el.tagName)) continue;
      range.selectNodeContents(node);
      const b = range.getBoundingClientRect();
      if (!b.width || b.bottom < top || b.top > bottom || b.right < left || b.left > right) continue;
      const { visible, block } = elInfo(el);
      if (!visible) continue;

      TOKEN.lastIndex = 0;
      let m;
      while ((m = TOKEN.exec(s))) {
        range.setStart(node, m.index);
        range.setEnd(node, m.index + m[0].length);
        const q = range.getClientRects()[0];
        if (!q || !q.width) continue;
        const cx = q.left + q.width / 2, cy = q.top + q.height / 2;
        if (cx < left || cx > right || cy < top || cy > bottom) continue;
        // Skip text that is covered by something else (an image, a modal...).
        const hit = document.elementFromPoint(cx, cy);
        if (!hit || !(el.contains(hit) || hit.contains(el))) continue;

        if (out) {
          if (block !== lastBlock) out += '\n';
          else if (!(node === lastNode && m.index === lastEnd)) out += ' ';
        }
        out += m[0];
        lastBlock = block;
        lastNode = node;
        lastEnd = m.index + m[0].length;
      }
    }
    return out.trim();
  }
})();
