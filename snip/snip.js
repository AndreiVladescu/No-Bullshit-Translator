// Fallback region selector for pages that cannot be scripted (the PDF viewer,
// browser-internal pages): the user drags over a screenshot of the page instead.
const api = globalThis.browser ?? globalThis.chrome;
const shot = document.getElementById('shot');
const box = document.getElementById('box');
const hint = document.getElementById('hint');

let start = null;
let rect = null;

api.runtime.sendMessage({ type: 'get-shot' }).then((dataUrl) => {
  if (!dataUrl) return cancel();
  shot.src = dataUrl;
});

function cancel() {
  api.runtime.sendMessage({ type: 'shot-cancel' });
}

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') cancel();
});

function update(e) {
  const b = shot.getBoundingClientRect();
  const x = Math.min(Math.max(e.clientX, b.left), b.right);
  const y = Math.min(Math.max(e.clientY, b.top), b.bottom);
  rect = { x: Math.min(start.x, x), y: Math.min(start.y, y), w: Math.abs(x - start.x), h: Math.abs(y - start.y) };
  box.style.left = rect.x + 'px';
  box.style.top = rect.y + 'px';
  box.style.width = rect.w + 'px';
  box.style.height = rect.h + 'px';
}

document.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || !shot.naturalWidth) return;
  e.preventDefault();
  const b = shot.getBoundingClientRect();
  start = { x: Math.min(Math.max(e.clientX, b.left), b.right), y: Math.min(Math.max(e.clientY, b.top), b.bottom) };
  hint.style.display = 'none';
  update(e);
  box.style.display = 'block';
});

document.addEventListener('pointermove', (e) => {
  if (start) update(e);
});

document.addEventListener('pointerup', (e) => {
  if (!start) return;
  update(e);
  const r = rect;
  start = null;
  if (r.w < 6 || r.h < 6) {
    box.style.display = 'none';
    hint.style.display = '';
    return;
  }
  const b = shot.getBoundingClientRect();
  const k = shot.naturalWidth / b.width; // screenshot pixels per pixel shown here
  const sw = Math.max(1, Math.round(r.w * k));
  const sh = Math.max(1, Math.round(r.h * k));
  const canvas = document.createElement('canvas');
  canvas.width = sw;
  canvas.height = sh;
  canvas.getContext('2d').drawImage(shot, Math.round((r.x - b.left) * k), Math.round((r.y - b.top) * k), sw, sh, 0, 0, sw, sh);
  api.runtime.sendMessage({ type: 'shot-done', image: canvas.toDataURL('image/png'), scale: window.devicePixelRatio || 1 });
});
