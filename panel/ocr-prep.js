// Image clean-up before OCR. Works on a plain RGBA pixel array (ImageData-like)
// that has already been upscaled to roughly 3 device pixels per CSS pixel.
// Tesseract reads black text on a flat white page best, so this:
//   1. converts to grey,
//   2. turns the paper white and the ink dark, region by region,
//   3. erases long thin rules (table borders, underlines) that it would
//      otherwise read as dashes and letters.

const PREP_LINE_MIN = 110; // a dark run this long...
const PREP_LINE_THICK = 12; // ...and at most this thick is a rule, not a letter

function prepForOcr(image) {
  const { data, width: w, height: h } = image;
  const n = w * h;
  const grey = new Uint8ClampedArray(n);
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    grey[i] = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
  }

  flattenBackground(grey, w, h);
  const ink = inkThreshold(grey);
  const rules = removeRules(grey, w, h, ink);
  const boxes = findTextBoxes(grey, rules, w, h, ink);

  for (let i = 0, p = 0; i < n; i++, p += 4) {
    data[p] = data[p + 1] = data[p + 2] = grey[i];
    data[p + 3] = 255;
  }
  return boxes;
}

// Make the paper white and the ink dark, whatever the original colours were.
// Works per neighbourhood, so one picture can mix dark-on-light and light-on-dark
// (a table with a dark header row), gradients, and uneven scan lighting.
//   closing (max then min filter) = the picture with thin dark strokes removed
//   opening (min then max filter) = the picture with thin light strokes removed
// The paper is whichever of the two covers more of the neighbourhood.
const PREP_CELL = 4; // the paper estimate is computed at 1/4 resolution
const PREP_RADIUS = 7; // in cells: strokes up to ~60px wide count as ink
const PREP_MIN_CONTRAST = 70;

function flattenBackground(grey, w, h) {
  const sw = Math.ceil(w / PREP_CELL);
  const sh = Math.ceil(h / PREP_CELL);
  let hi = new Float32Array(sw * sh);
  let lo = new Float32Array(sw * sh);
  let mean = new Float32Array(sw * sh);
  for (let cy = 0; cy < sh; cy++) {
    for (let cx = 0; cx < sw; cx++) {
      let mx = 0, mn = 255, sum = 0, count = 0;
      const y1 = Math.min(h, (cy + 1) * PREP_CELL), x1 = Math.min(w, (cx + 1) * PREP_CELL);
      for (let y = cy * PREP_CELL; y < y1; y++) {
        for (let x = cx * PREP_CELL; x < x1; x++) {
          const v = grey[y * w + x];
          if (v > mx) mx = v;
          if (v < mn) mn = v;
          sum += v;
          count++;
        }
      }
      const i = cy * sw + cx;
      hi[i] = mx;
      lo[i] = mn;
      mean[i] = sum / count;
    }
  }
  const R = PREP_RADIUS;
  hi = slide(slide(hi, sw, sh, R, 'max'), sw, sh, R, 'min');
  lo = slide(slide(lo, sw, sh, R, 'min'), sw, sh, R, 'max');
  const share = slide(mean, sw, sh, R, 'avg');
  const forced = heavyLetteringPolarity(grey, w, h, share, hi, lo, sw * sh);

  for (let y = 0; y < h; y++) {
    const fy = Math.min(sh - 1, Math.max(0, y / PREP_CELL - 0.5));
    const y0 = Math.floor(fy), y1 = Math.min(sh - 1, y0 + 1), wy = fy - y0;
    for (let x = 0; x < w; x++) {
      const fx = Math.min(sw - 1, Math.max(0, x / PREP_CELL - 0.5));
      const x0 = Math.floor(fx), x1 = Math.min(sw - 1, x0 + 1), wx = fx - x0;
      const a = y0 * sw + x0, b = y0 * sw + x1, c = y1 * sw + x0, d = y1 * sw + x1;
      const k00 = (1 - wx) * (1 - wy), k01 = wx * (1 - wy), k10 = (1 - wx) * wy, k11 = wx * wy;
      const light = hi[a] * k00 + hi[b] * k01 + hi[c] * k10 + hi[d] * k11;
      const dark = lo[a] * k00 + lo[b] * k01 + lo[c] * k10 + lo[d] * k11;
      const avg = share[a] * k00 + share[b] * k01 + share[c] * k10 + share[d] * k11;
      const i = y * w + x;
      // Stretch by the local contrast, but never by less than PREP_MIN_CONTRAST,
      // so blank paper stays blank instead of having its grain amplified.
      const range = Math.max(light - dark, PREP_MIN_CONTRAST);
      // Paper is the tone covering more of the neighbourhood, leaning towards
      // the usual dark-on-light (ink must cover under 3/8 to count as paper).
      const darkPaper = forced === null ? (avg - dark) * 8 < (light - dark) * 3 : forced;
      if (darkPaper) {
        grey[i] = 255 - ((grey[i] - dark) / range) * 255; // dark paper, light ink
      } else {
        grey[i] = 255 - ((light - grey[i]) / range) * 255;
      }
    }
  }
}

// Area share cannot tell paper from ink on heavy bold lettering, where letters
// cover as much area as the gaps between them. If the snip as a whole is like
// that, its outer edge decides for the whole snip: people select text with a
// little margin, so the edge is paper. Returns null when area share is clear.
function heavyLetteringPolarity(grey, w, h, share, hi, lo, n) {
  let total = 0, cells = 0, darkEnd = 0, lightEnd = 0;
  for (let i = 0; i < n; i++) {
    const range = hi[i] - lo[i];
    if (range < 60) continue; // no lettering here
    total += (share[i] - lo[i]) / range;
    darkEnd += lo[i];
    lightEnd += hi[i];
    cells++;
  }
  if (!cells) return null;
  const lightShare = total / cells;
  // Measured: ordinary text 0.70-0.86, light-on-dark text ~0.2, heavy lettering ~0.5.
  if (lightShare < 0.35 || lightShare > 0.65) return null;

  // Median tone of a 2px ring around the snip.
  const hist = new Uint32Array(256);
  let ringCount = 0;
  for (let y = 0; y < h; y++) {
    const edgeRow = y < 2 || y >= h - 2;
    for (let x = 0; x < w; x++) {
      if (!edgeRow && x >= 2 && x < w - 2) {
        x = w - 3; // jump over the inside of the picture
        continue;
      }
      hist[grey[y * w + x]]++;
      ringCount++;
    }
  }
  let ring = 0;
  for (let acc = 0; ring < 255; ring++) {
    acc += hist[ring];
    if (acc >= ringCount / 2) break;
  }
  return ring - darkEnd / cells < lightEnd / cells - ring;
}

// Sliding-window max / min / average over a square of the given radius (separable).
function slide(src, w, h, r, op) {
  const pass = (input, horizontal) => {
    const out = new Float32Array(input.length);
    const outer = horizontal ? h : w, inner = horizontal ? w : h;
    for (let o = 0; o < outer; o++) {
      for (let i = 0; i < inner; i++) {
        const from = Math.max(0, i - r), to = Math.min(inner - 1, i + r);
        let acc = op === 'max' ? -Infinity : op === 'min' ? Infinity : 0;
        for (let k = from; k <= to; k++) {
          const v = input[horizontal ? o * w + k : k * w + o];
          if (op === 'max') { if (v > acc) acc = v; }
          else if (op === 'min') { if (v < acc) acc = v; }
          else acc += v;
        }
        out[horizontal ? o * w + i : i * w + o] = op === 'avg' ? acc / (to - from + 1) : acc;
      }
    }
    return out;
  };
  return pass(pass(src, true), false);
}

// Otsu's method: the grey level that best separates ink from paper. Scans and
// photos have pale ink, so a fixed level would miss it.
function inkThreshold(grey) {
  const hist = new Float64Array(256);
  for (let i = 0; i < grey.length; i++) hist[grey[i]]++;
  let total = 0;
  for (let v = 0; v < 256; v++) total += v * hist[v];
  let best = 128, bestVar = -1, w0 = 0, sum0 = 0;
  for (let v = 0; v < 256; v++) {
    w0 += hist[v];
    sum0 += v * hist[v];
    const w1 = grey.length - w0;
    if (!w0 || !w1) continue;
    const d = sum0 / w0 - (total - sum0) / w1;
    const between = w0 * w1 * d * d;
    if (between > bestVar) { bestVar = between; best = v; }
  }
  return Math.min(215, Math.max(90, best + 1));
}

function removeRules(grey, w, h, DARK) {
  const erase = new Uint8Array(w * h);
  // horizontal rules
  for (let y = 0; y < h; y++) {
    let x = 0;
    while (x < w) {
      if (grey[y * w + x] >= DARK) { x++; continue; }
      let e = x;
      while (e < w && grey[y * w + e] < DARK) e++;
      if (e - x >= PREP_LINE_MIN) {
        for (let k = x; k < e; k++) {
          let up = 0, down = 0;
          while (up <= PREP_LINE_THICK && y - up - 1 >= 0 && grey[(y - up - 1) * w + k] < DARK) up++;
          while (down <= PREP_LINE_THICK && y + down + 1 < h && grey[(y + down + 1) * w + k] < DARK) down++;
          if (up + down + 1 <= PREP_LINE_THICK) erase[y * w + k] |= 1;
        }
      }
      x = e;
    }
  }
  // vertical rules
  for (let x = 0; x < w; x++) {
    let y = 0;
    while (y < h) {
      if (grey[y * w + x] >= DARK) { y++; continue; }
      let e = y;
      while (e < h && grey[e * w + x] < DARK) e++;
      if (e - y >= PREP_LINE_MIN) {
        for (let k = y; k < e; k++) {
          let l = 0, r = 0;
          while (l <= PREP_LINE_THICK && x - l - 1 >= 0 && grey[k * w + x - l - 1] < DARK) l++;
          while (r <= PREP_LINE_THICK && x + r + 1 < w && grey[k * w + x + r + 1] < DARK) r++;
          if (l + r + 1 <= PREP_LINE_THICK) erase[k * w + x] |= 2;
        }
      }
      y = e;
    }
  }
  // Whiten the rule plus a 2px halo of its anti-aliased edge.
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!erase[y * w + x]) continue;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const yy = y + dy, xx = x + dx;
          if (yy < 0 || yy >= h || xx < 0 || xx >= w) continue;
          if (erase[yy * w + xx] || grey[yy * w + xx] >= DARK * 0.6 || Math.abs(dy) + Math.abs(dx) <= 2) grey[yy * w + xx] = 255;
        }
      }
    }
  }
  return erase;
}

// Split the picture into blocks that should be read separately: table cells and
// side-by-side columns. Read as one block, their lines get glued across columns.
// Recursive cut: first along horizontal rules / tall empty bands, then along
// vertical rules / wide empty gutters. Returns boxes in reading order.
const PREP_MAX_BOXES = 40;

function findTextBoxes(grey, rules, w, h, INK) {
  const boxes = [];

  function profile(x0, y0, x1, y1, alongY) {
    // For every row (alongY) or column: is there ink, and is there a rule across it?
    const len = alongY ? y1 - y0 : x1 - x0;
    const span = alongY ? x1 - x0 : y1 - y0;
    const flag = alongY ? 1 : 2;
    const ink = new Uint8Array(len);
    const rule = new Uint8Array(len);
    for (let a = 0; a < len; a++) {
      let inkCount = 0, ruleCount = 0;
      for (let b = 0; b < span; b++) {
        const i = alongY ? (y0 + a) * w + x0 + b : (y0 + b) * w + x0 + a;
        if (grey[i] < INK) inkCount++;
        if (rules[i] & flag) ruleCount++;
      }
      ink[a] = inkCount >= 2 ? 1 : 0;
      rule[a] = ruleCount >= span * 0.6 ? 1 : 0;
    }
    return { ink, rule };
  }

  function lineHeight(ink) {
    const runs = [];
    for (let i = 0; i < ink.length; ) {
      if (!ink[i]) { i++; continue; }
      let e = i;
      while (e < ink.length && ink[e]) e++;
      if (e - i >= 10) runs.push(e - i);
      i = e;
    }
    if (!runs.length) return 36;
    runs.sort((a, b) => a - b);
    return Math.min(120, runs[runs.length >> 1]);
  }

  // Empty stretches that are wide enough, or that hold a rule, become cuts.
  function cuts(ink, rule, minGap) {
    const out = [];
    let first = 0, last = ink.length - 1;
    while (first <= last && !ink[first]) first++;
    while (last >= first && !ink[last]) last--;
    for (let i = first; i <= last; ) {
      if (ink[i]) { i++; continue; }
      let e = i, hasRule = false;
      while (e <= last && !ink[e]) { if (rule[e]) hasRule = true; e++; }
      if (hasRule || e - i >= minGap) out.push((i + e) >> 1);
      i = e;
    }
    return { out, first, last };
  }

  function cut(x0, y0, x1, y1, depth) {
    if (x1 - x0 < 8 || y1 - y0 < 8 || boxes.length > PREP_MAX_BOXES) return;
    const rows = profile(x0, y0, x1, y1, true);
    const cols = profile(x0, y0, x1, y1, false);
    const lh = lineHeight(rows.ink);
    const r = cuts(rows.ink, rows.rule, Math.max(80, lh * 2));
    const c = cuts(cols.ink, cols.rule, Math.max(50, lh * 1.5));
    if (r.first > r.last || c.first > c.last) return; // no ink at all
    const top = y0 + r.first, bottom = y0 + r.last + 1, left = x0 + c.first, right = x0 + c.last + 1;
    if (depth < 8 && r.out.length) {
      const ys = [top, ...r.out.map((v) => y0 + v), bottom];
      for (let i = 0; i + 1 < ys.length; i++) cut(left, ys[i], right, ys[i + 1], depth + 1);
    } else if (depth < 8 && c.out.length) {
      const xs = [left, ...c.out.map((v) => x0 + v), right];
      for (let i = 0; i + 1 < xs.length; i++) cut(xs[i], top, xs[i + 1], bottom, depth + 1);
    } else if (right - left >= 12 && bottom - top >= 12) {
      const pad = 14;
      const bx = Math.max(0, left - pad), by = Math.max(0, top - pad);
      boxes.push({ left: bx, top: by, width: Math.min(w, right + pad) - bx, height: Math.min(h, bottom + pad) - by });
    }
  }

  cut(0, 0, w, h, 0);
  // Too fragmented to be a real layout (a photo, a chart): read it as one piece.
  if (!boxes.length || boxes.length > PREP_MAX_BOXES) return [{ left: 0, top: 0, width: w, height: h }];
  return boxes;
}

if (typeof module !== 'undefined') module.exports = { prepForOcr };
