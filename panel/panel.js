// Result window: gets the snip, reads the text (page text or OCR), translates, speaks.
const api = globalThis.browser ?? globalThis.chrome;
const $ = (id) => document.getElementById(id);

const GOOGLE_ORIGIN = 'https://translate.googleapis.com/*';
const MAX_CHARS = 5000;

const settings = {
  from: 'auto',
  to: LANG_BY_CODE.has(normLang(navigator.language)) ? normLang(navigator.language) : 'en',
  rate: 0.8,
  pitch: 1,
  engine: 'online',
  repeat: false,
  lastSrc: '', // last detected source language, used as the first OCR guess
};

const state = {
  image: null, // data URL of the snipped region
  scale: 1,
  domText: '',
  pageLang: '',
  mode: 'dom', // 'dom' | 'ocr'
  prep: null, // cleaned-up picture + text blocks, see prepareImage
  ocrText: null,
  ocrLang: null, // Tesseract model that produced ocrText
  ocrConfidence: 0,
  source: '',
  detected: null,
  translation: '',
  wordCount: 0,
  linked: false, // pronunciation line matches the original word for word
  align: null, // which translation words belong to which original words, see alignWords
};

let runId = 0; // bumps on every new job so stale async results are dropped

// ---------- setup ----------

init();

async function init() {
  const stored = await api.storage.local.get('settings');
  Object.assign(settings, stored.settings || {});

  const options = LANGS.map(([code, name]) => new Option(name, code));
  $('from').append(new Option('Detect language', 'auto'), ...options);
  $('to').append(...options.map((o) => o.cloneNode(true)));
  $('from').value = settings.from;
  $('to').value = settings.to;
  $('rate').value = settings.rate;
  $('pitch').value = settings.pitch;
  $('engine').value = settings.engine;
  $('repeat').checked = settings.repeat;
  syncAudioUi();

  $('from').addEventListener('change', () => {
    settings.from = $('from').value;
    save();
    // A different source language means a different OCR model.
    if (state.mode === 'ocr' && state.image) runOcr();
    else translate();
  });
  $('to').addEventListener('change', () => {
    settings.to = $('to').value;
    save();
    translate();
  });
  $('swap').addEventListener('click', swap);
  $('modeDom').addEventListener('click', () => setMode('dom'));
  $('modeOcr').addEventListener('click', () => setMode('ocr'));
  $('editSrc').addEventListener('click', toggleEdit);
  $('srcEdit').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) toggleEdit();
  });

  // Copy and Listen act on the highlighted part when there is one.
  $('copySrc').addEventListener('click', () => copy(selectedIn($('srcWords')) || state.source, $('copySrc')));
  $('copyDst').addEventListener('click', () => copy(selectedIn($('dstText')) || state.translation, $('copyDst')));
  $('playSrc').addEventListener('click', () => speak(selectedIn($('srcWords')) || state.source, srcLang(), $('playSrc')));
  $('playDst').addEventListener('click', () => speak(selectedIn($('dstText')) || state.translation, settings.to, $('playDst')));
  for (const id of ['copySrc', 'copyDst', 'playSrc', 'playDst']) {
    $(id).addEventListener('mousedown', (e) => e.preventDefault()); // keep the highlight when pressing the button
  }
  document.addEventListener('selectionchange', syncSelectionUi);

  // Words: hover links a word with its pronunciation, click plays and explains it.
  const srcCard = $('srcCard');
  for (const card of [srcCard, $('dstCard')]) {
    card.addEventListener('mouseover', (e) => hoverWord(e.target, true));
    card.addEventListener('mouseout', (e) => hoverWord(e.target, false));
  }
  srcCard.addEventListener('click', (e) => {
    if (!getSelection().isCollapsed) return; // the user is highlighting, not clicking
    const t = e.target;
    if (t.classList?.contains('w') || (state.linked && t.classList?.contains('t'))) pickWord(Number(t.dataset.i));
  });
  $('srcWords').addEventListener('mouseup', () => {
    const part = selectedIn($('srcWords'));
    if (part && part.length <= 300) {
      clearPicked();
      showGloss(part, '');
    }
  });
  $('dstText').addEventListener('click', (e) => {
    if (getSelection().isCollapsed && e.target.classList?.contains('w')) speak(e.target.textContent, settings.to, null);
  });

  for (const id of ['rate', 'pitch', 'engine', 'repeat']) {
    $(id).addEventListener('input', () => {
      settings.rate = Number($('rate').value);
      settings.pitch = Number($('pitch').value);
      settings.engine = $('engine').value;
      settings.repeat = $('repeat').checked;
      if (playing?.audio) playing.audio.playbackRate = settings.rate;
      syncAudioUi();
      save();
    });
  }
  document.addEventListener('paste', onPaste);
  api.runtime.onMessage.addListener((msg) => {
    if (msg?.type === 'new-snip') loadSnip();
  });

  loadSnip();
}

function save() {
  api.storage.local.set({ settings });
}

function syncAudioUi() {
  $('rateOut').textContent = settings.rate.toFixed(2) + '×';
  $('pitchOut').textContent = settings.pitch.toFixed(2);
  $('pitchRow').hidden = settings.engine !== 'system'; // recorded audio keeps its pitch
}

function setStatus(text, isError = false) {
  const el = $('status');
  el.textContent = text;
  el.classList.toggle('err', isError);
}

function srcLang() {
  return settings.from !== 'auto' ? settings.from : state.detected || settings.lastSrc || 'en';
}

// The highlighted text, if the highlight lies inside the given element.
function selectedIn(el) {
  const s = getSelection();
  if (!s || s.isCollapsed || !s.rangeCount) return '';
  return el.contains(s.anchorNode) && el.contains(s.focusNode) ? s.toString().trim() : '';
}

function syncSelectionUi() {
  const src = selectedIn($('srcWords'));
  const dst = selectedIn($('dstText'));
  if ($('copySrc').textContent !== 'Copied') $('copySrc').textContent = src ? 'Copy selection' : 'Copy';
  if ($('copyDst').textContent !== 'Copied') $('copyDst').textContent = dst ? 'Copy selection' : 'Copy';
  $('playSrc').title = src ? 'Listen to the highlighted part' : 'Listen';
  $('playDst').title = dst ? 'Listen to the highlighted part' : 'Listen';
}

// ---------- getting a snip ----------

async function loadSnip() {
  let snip = null;
  try {
    snip = await api.runtime.sendMessage({ type: 'get-snip' });
  } catch (e) {
    // background not reachable; stay on the empty state
  }
  if (!snip) return;
  if (snip.error) {
    setStatus(snip.error, true);
    return;
  }
  start({ image: snip.image, scale: snip.scale, text: snip.text, pageLang: snip.pageLang });
}

function onPaste(e) {
  if (e.target === $('srcEdit')) return;
  const items = [...(e.clipboardData?.items || [])];
  const img = items.find((i) => i.type.startsWith('image/'));
  if (img) {
    e.preventDefault();
    const reader = new FileReader();
    reader.onload = () => start({ image: reader.result, scale: 1, text: '', pageLang: '' });
    reader.readAsDataURL(img.getAsFile());
    return;
  }
  const text = e.clipboardData?.getData('text/plain');
  if (text?.trim()) {
    e.preventDefault();
    start({ image: null, scale: 1, text, pageLang: '' });
  }
}

function start({ image, scale, text, pageLang }) {
  stopSpeak();
  Object.assign(state, {
    image: image || null,
    scale: scale || 1,
    domText: (text || '').trim().slice(0, MAX_CHARS),
    pageLang: normLang(pageLang) || '',
    prep: null,
    ocrText: null,
    ocrLang: null,
    detected: null,
  });
  $('empty').hidden = true;
  $('snipBox').hidden = !state.image;
  if (state.image) $('thumb').src = state.image;
  // Offer the choice only when both a picture and real page text exist.
  $('modes').hidden = !(state.image && state.domText);
  setMode(state.domText ? 'dom' : 'ocr');
}

function setMode(mode) {
  state.mode = mode;
  $('modeDom').classList.toggle('on', mode === 'dom');
  $('modeOcr').classList.toggle('on', mode === 'ocr');
  if (mode === 'dom') {
    setSource(state.domText);
    translate();
  } else if (state.ocrText != null) {
    setSource(state.ocrText);
    translate();
  } else {
    runOcr();
  }
}

function setSource(text) {
  state.source = text;
  state.translation = '';
  if (!$('srcEdit').hidden) {
    $('srcEdit').hidden = true;
    $('srcWords').hidden = false;
    $('editSrc').textContent = 'Edit';
  }
  $('srcCard').hidden = false;
  $('audioBox').hidden = false;
  $('srcLabel').textContent = 'Original';
  state.align = null;
  renderWords();
  renderTranslit('');
  $('gloss').hidden = true;
  $('dstText').textContent = '';
  $('dstTranslit').textContent = '';
}

// ---------- words ----------

// Put text into an element with every word in its own numbered span.
function fillWords(el, text, lang, cls) {
  el.textContent = '';
  if (!text) return 0;
  if (!Intl.Segmenter) {
    el.textContent = text;
    return 0;
  }
  let segmenter;
  try {
    segmenter = new Intl.Segmenter(lang || undefined, { granularity: 'word' });
  } catch (e) {
    segmenter = new Intl.Segmenter(undefined, { granularity: 'word' });
  }
  let i = 0;
  let line = 0;
  for (const s of segmenter.segment(text)) {
    if (s.isWordLike) {
      const span = document.createElement('span');
      span.className = cls;
      span.dataset.i = i++;
      span.dataset.l = line;
      span.textContent = s.segment;
      el.append(span);
    } else {
      line += s.segment.split('\n').length - 1;
      el.append(s.segment);
    }
  }
  return i;
}

function renderWords() {
  const lang = settings.from !== 'auto' ? settings.from : state.detected;
  state.wordCount = fillWords($('srcWords'), state.source, lang, 'w');
}

// The pronunciation line. When it has exactly one word per original word, the
// two are linked: pointing at either one highlights its partner.
function renderTranslit(text) {
  const el = $('srcTranslit');
  const count = fillWords(el, text, undefined, 't');
  state.linked = count > 0 && count === state.wordCount;
  el.classList.toggle('linked', state.linked);
}

function wordPair(i) {
  return [
    $('srcWords').querySelector(`.w[data-i="${i}"]`),
    state.linked ? $('srcTranslit').querySelector(`.t[data-i="${i}"]`) : null,
  ];
}

// Everything that belongs with a word: the word, its pronunciation, and its
// counterpart(s) in the other language.
function related(target) {
  const cl = target.classList;
  if (!cl) return [];
  const i = Number(target.dataset.i);
  if (cl.contains('w') && $('dstText').contains(target)) {
    return [target, ...(state.align?.rev.get(i) || []).flatMap(wordPair)];
  }
  if (cl.contains('w') || (state.linked && cl.contains('t'))) {
    const dst = (state.align?.fwd.get(i) || []).map((k) => $('dstText').querySelector(`.w[data-i="${k}"]`));
    return [...wordPair(i), ...dst];
  }
  return [];
}

function hoverWord(target, on) {
  for (const el of related(target)) el?.classList.toggle('hl', on);
}

function clearPicked() {
  for (const el of document.querySelectorAll('.card .sel')) el.classList.remove('sel');
}

function pickWord(i) {
  const [word, translit] = wordPair(i);
  if (!word) return;
  clearPicked();
  for (const el of related(word)) el?.classList.add('sel');
  speak(word.textContent, srcLang(), null);
  showGloss(word.textContent, translit?.textContent || '');
}

// ---------- matching words with the translation ----------

// The translator does not say which translated word came from which original
// word. Approximation: look up every original word on its own, then find that
// meaning in the translated line, preferring the occurrence at the most similar
// position. Words translated differently in context simply stay unmatched.
const ALIGN_SKIP = new Set(['a', 'an', 'the', 'to', 'of']);
const normWord = (w) => w.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const glossKey = (from, to, text) => `${from}|${to}|${text.toLowerCase()}`;

function sameWord(a, b) {
  if (a === b) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (short.length < 3) return false;
  if (long.startsWith(short) && long.length - short.length <= 2) return true; // you ~ your
  if (short.length < 4) return false;
  const stem = (w) => w.slice(0, Math.max(4, w.length - 2)); // farewell ~ farewells, city ~ cities
  return a.startsWith(stem(b)) || b.startsWith(stem(a));
}

async function alignWords(id) {
  const src = [...$('srcWords').querySelectorAll('.w')];
  const dst = [...$('dstText').querySelectorAll('.w')];
  if (!src.length || !dst.length || src.length > 400) return;
  const from = srcLang();
  const to = settings.to;
  const missing = [...new Set(src.map((e) => e.textContent.toLowerCase()))]
    .filter((w) => !glossCache.has(glossKey(from, to, w)))
    .slice(0, 150);
  if (missing.length) {
    try {
      // One request for all words, one word per line. Google only: the backup
      // service would need a request per word.
      const r = await translateGoogle(missing.join('\n'), from, to, true);
      const lines = r.text.split('\n');
      if (lines.length !== missing.length) return;
      const says = r.srcTranslit.split('\n');
      const alts = r.alternatives.length === missing.length ? r.alternatives : [];
      missing.forEach((w, k) => {
        glossCache.set(glossKey(from, to, w), {
          text: lines[k].trim(),
          srcTranslit: says.length === missing.length ? says[k].trim() : '',
          alts: alts[k] || [], // synonyms: "привет" is "hi" alone but "hello" in a sentence
        });
      });
    } catch (e) {
      return;
    }
  }
  if (id !== runId) return;

  // Position of each word inside its line (or inside the whole text when the
  // two sides are not split into the same lines).
  const lastLine = (els) => Number(els[els.length - 1].dataset.l);
  const byLine = lastLine(src) === lastLine(dst);
  const place = (els) => {
    const counts = new Map();
    const lines = els.map((e) => (byLine ? Number(e.dataset.l) : 0));
    for (const l of lines) counts.set(l, (counts.get(l) || 0) + 1);
    const seen = new Map();
    return lines.map((l) => {
      const k = seen.get(l) || 0;
      seen.set(l, k + 1);
      return { line: l, pos: (k + 0.5) / counts.get(l) };
    });
  };
  const sp = place(src);
  const dp = place(dst);
  const dn = dst.map((e) => normWord(e.textContent));

  const fwd = new Map();
  const rev = new Map();
  src.forEach((e, i) => {
    const gloss = glossCache.get(glossKey(from, to, e.textContent));
    if (!gloss) return;
    const targets = new Set();
    // The word's own meaning first; its synonyms only if that finds nothing.
    for (const meaning of [gloss.text, ...(gloss.alts || [])]) {
      if (targets.size) break;
      for (const g of meaning.split(/\s+/).map(normWord)) {
      if (!g || ALIGN_SKIP.has(g)) continue;
      let best = -1;
      let bestGap = Infinity;
      dn.forEach((d, j) => {
        if (dp[j].line !== sp[i].line || !sameWord(g, d)) return;
        const gap = Math.abs(dp[j].pos - sp[i].pos);
        if (gap < bestGap) {
          bestGap = gap;
          best = j;
        }
      });
      if (best >= 0) targets.add(best);
      }
    }
    if (!targets.size) return;
    fwd.set(i, [...targets]);
    for (const t of targets) rev.set(t, [...(rev.get(t) || []), i]);
  });
  state.align = { fwd, rev };
}

// One-line explanation of a word or highlighted phrase: original, pronunciation, meaning.
const glossCache = new Map();
let glossId = 0;

async function showGloss(text, translit) {
  const id = ++glossId;
  const el = $('gloss');
  const strong = document.createElement('strong');
  strong.textContent = text;
  const say = document.createElement('em');
  say.textContent = translit;
  const meaning = document.createElement('span');
  meaning.textContent = '…';
  el.replaceChildren(strong, say, meaning);
  el.hidden = false;

  const from = srcLang();
  const key = glossKey(from, settings.to, text);
  let result = glossCache.get(key);
  if (!result) {
    try {
      result = await translateAny(text, from, settings.to);
      glossCache.set(key, result);
    } catch (e) {
      if (id === glossId) meaning.textContent = '(no translation available)';
      return;
    }
  }
  if (id !== glossId) return;
  if (!translit && result.srcTranslit) say.textContent = result.srcTranslit;
  meaning.textContent = result.text;
}

function toggleEdit() {
  const editing = !$('srcEdit').hidden;
  if (editing) {
    const text = $('srcEdit').value.trim().slice(0, MAX_CHARS);
    if (state.mode === 'ocr') state.ocrText = text;
    else state.domText = text;
    setSource(text);
    translate({ refineOcr: false });
  } else {
    stopSpeak();
    $('srcEdit').value = state.source;
    $('srcEdit').hidden = false;
    $('srcWords').hidden = true;
    $('editSrc').textContent = 'Done';
    $('srcEdit').focus();
  }
}

function swap() {
  const from = srcLang();
  const to = settings.to;
  if (from === to) return;
  settings.from = to;
  settings.to = from;
  $('from').value = to;
  $('to').value = from;
  save();
  if (state.translation) {
    // Continue from the translation, as swapping does in any translator.
    const text = state.translation;
    state.image = null;
    state.prep = null;
    state.ocrText = null;
    $('snipBox').hidden = true;
    $('modes').hidden = true;
    state.mode = 'dom';
    state.domText = text;
    state.detected = null;
    setSource(text);
  }
  translate();
}

async function copy(text, btn) {
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
  } catch (e) {
    setStatus('The browser did not allow copying. Highlight the text and press Ctrl+C instead.', true);
    return;
  }
  btn.textContent = 'Copied';
  setTimeout(() => {
    btn.textContent = 'Copy';
    syncSelectionUi();
  }, 900);
}

// ---------- OCR ----------

// With "Detect language" a picture gives no hint of its alphabet, so one model
// per writing system is tried on a sample until one reads it confidently.
const SCRIPT_PROBES = ['rus', 'ell', 'jpn', 'chi_sim', 'kor', 'ara', 'hin', 'heb', 'tha'];
const CONFIDENT = 80; // a reading this sure needs no second opinion
const PLAUSIBLE = 68; // below this, keep trying other writing systems
const UNREADABLE = 50; // below this, do not translate at all

let worker = null;
let workerLang = null;
let workerTarget = ''; // model being loaded, for the status line
let onWorkerError = null; // set while a model loads, see getWorker
const MODEL_LOAD_TIMEOUT = 90000; // models are 1-15 MB; slow connections need time
let ocrChain = Promise.resolve(); // one recognition at a time

function tessOf(code) {
  return LANG_BY_CODE.get(code)?.tess || null;
}

function tessName(tess) {
  return LANGS.find((l) => l[2] === tess)?.[1] || tess;
}

async function getWorker(lang) {
  if (workerLang === lang) return worker;
  workerTarget = lang;
  // Until the new model is in, the worker holds no usable model. If loading
  // fails (offline, CDN blocked) it must not be reused as if it had the old one.
  workerLang = null;
  // The OCR library reports a failed download only to its error callback; the
  // load itself would then never finish. Turn that report (or a load that
  // stalls for too long) into a failure.
  let fail;
  const failed = new Promise((_, reject) => (fail = reject));
  onWorkerError = (e) => fail(new Error(String(e).replace(/^(Type)?Error: /, '')));
  const stall = setTimeout(() => fail(new Error('the download stalled')), MODEL_LOAD_TIMEOUT);
  try {
    await Promise.race([loadModel(lang), failed]);
  } catch (e) {
    await worker?.terminate().catch(() => {});
    worker = null;
    throw new Error(`could not get the reading model for ${tessName(lang)} (${e?.message || e})`);
  } finally {
    clearTimeout(stall);
    onWorkerError = null;
  }
  workerLang = lang;
  return worker;
}

async function loadModel(lang) {
  if (!worker) {
    worker = await Tesseract.createWorker(lang, 1, {
      workerPath: api.runtime.getURL('vendor/tesseract/worker.min.js'),
      corePath: api.runtime.getURL('vendor/tesseract/'),
      workerBlobURL: false, // blob workers are blocked by the extension CSP
      errorHandler: (e) => onWorkerError?.(e),
      logger: (m) => {
        if (/traineddata/.test(m.status) && m.progress < 1) {
          setStatus(`Loading the reading model for ${tessName(workerTarget)}…`);
        }
      },
    });
  } else {
    await worker.reinitialize(lang, 1);
  }
  // Each block is handed over separately, so "one uniform block of text" is the right mode.
  await worker.setParameters({ tessedit_pageseg_mode: '6', user_defined_dpi: '300' });
}

// Enlarge the snip to ~3 device pixels per CSS pixel, clean it up (see
// ocr-prep.js) and find the blocks of text to read one by one.
async function prepareImage(dataUrl, scale) {
  const img = new Image();
  img.src = dataUrl;
  await img.decode();
  let factor = Math.min(3, Math.max(1, 3 / (scale || 1)));
  factor = Math.min(factor, 4000 / Math.max(img.width, img.height));
  const w = Math.max(1, Math.round(img.width * factor));
  const h = Math.max(1, Math.round(img.height * factor));
  const canvas = document.createElement('canvas');
  const margin = 24; // Tesseract misreads text that touches the edge
  canvas.width = w + margin * 2;
  canvas.height = h + margin * 2;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, margin, margin, w, h);
  const pixels = ctx.getImageData(margin, margin, w, h);
  const boxes = prepForOcr(pixels);
  ctx.putImageData(pixels, margin, margin);
  for (const b of boxes) {
    b.left += margin;
    b.top += margin;
  }
  return { canvas, boxes };
}

// Read the given blocks with one language model. Resolves to null if a newer job took over.
function readBoxes(prep, boxes, tess, id, label) {
  const job = ocrChain.then(async () => {
    if (id !== runId) return null;
    setStatus(label);
    const w = await getWorker(tess);
    const parts = [];
    let weight = 0;
    let sum = 0;
    for (let i = 0; i < boxes.length; i++) {
      if (id !== runId) return null;
      setStatus(boxes.length > 1 ? `${label} ${i + 1}/${boxes.length}` : label);
      const { data } = await w.recognize(prep.canvas, { rectangle: boxes[i] });
      const text = tidyOcr(data.text, tess);
      if (!text || (data.confidence < 30 && text.length < 4)) continue; // a speck, not text
      parts.push(text);
      sum += data.confidence * text.length;
      weight += text.length;
    }
    return { text: parts.join('\n').slice(0, MAX_CHARS), confidence: weight ? sum / weight : 0, tess };
  });
  ocrChain = job.catch(() => {});
  return job;
}

// OCR returns one line per visual line; rejoin wrapped lines into paragraphs
// and drop lines that are only leftovers of borders and bullets.
function tidyOcr(text, tess) {
  const noSpaces = /^(chi_|jpn|tha)/.test(tess);
  return text
    .replace(/\r/g, '')
    .split(/\n\s*\n/)
    .map((p) => {
      const lines = p
        .split('\n')
        .map((l) => l.replace(/^[|\s]+|[|\s]+$/g, ''))
        .filter((l) => /[\p{L}\p{N}]/u.test(l));
      return noSpaces ? lines.join('').replace(/ (?=[^\x00-\x7f])/g, '') : lines.join(' ');
    })
    .filter(Boolean)
    .join('\n');
}

// Pick the model for "Detect language" by test-reading the two largest blocks.
async function pickModel(prep, id) {
  const sample = [...prep.boxes].sort((a, b) => b.width * b.height - a.width * a.height).slice(0, 2);
  const likely = [...new Set([tessOf(settings.lastSrc), tessOf(state.pageLang), 'eng'].filter(Boolean))];
  const others = SCRIPT_PROBES.filter((t) => !likely.includes(t));
  let best = null;
  let failure = null;
  for (const tess of [...likely, ...others]) {
    const enough = likely.includes(tess) ? CONFIDENT : PLAUSIBLE;
    if (best && best.confidence >= enough) break;
    let r;
    try {
      r = await readBoxes(prep, sample, tess, id, `Working out the language… trying ${tessName(tess)}`);
    } catch (e) {
      failure = e; // this writing system's model is unavailable: try the others
      continue;
    }
    if (!r) return null;
    if (!best || r.confidence > best.confidence) best = r;
  }
  if (!best) throw failure;
  best.wholePicture = sample.length === prep.boxes.length;
  best.modelsMissing = !!failure;
  return best;
}

async function runOcr() {
  if (!state.image) return;
  const id = ++runId;
  stopSpeak();
  setStatus('Preparing the picture…');
  try {
    const prep = state.prep || (await prepareImage(state.image, state.scale));
    if (id !== runId) return;
    state.prep = prep;

    let best = null;
    if (settings.from !== 'auto') {
      best = await readBoxes(prep, prep.boxes, tessOf(settings.from) || 'eng', id, 'Reading text…');
    } else {
      const pick = await pickModel(prep, id);
      if (!pick) return;
      best = pick.wholePicture ? pick : await readBoxes(prep, prep.boxes, pick.tess, id, 'Reading text…');
      if (best) best.modelsMissing = pick.modelsMissing;
    }
    if (!best || id !== runId) return;

    state.ocrText = best.text;
    state.ocrLang = best.tess;
    state.ocrConfidence = best.confidence;
    setSource(best.text);
    $('dstCard').hidden = true;
    if (!best.text) {
      setStatus('No text found in that region.', true);
      return;
    }
    if (settings.from === 'auto' && best.confidence < UNREADABLE) {
      // Translating a bad reading would only produce confident nonsense.
      setStatus(
        best.modelsMissing
          ? 'I could not read this picture reliably, and some reading models could not be downloaded. Check your internet connection, or choose the language it is written in (top left).'
          : 'I could not read this picture reliably. Choose the language it is written in (top left) and I will read it again.',
        true,
      );
      $('from').focus();
      return;
    }
    await translate({ refineOcr: settings.from === 'auto', keepRun: id });
  } catch (e) {
    if (id === runId) setStatus('Could not read the image: ' + (e?.message || e), true);
  }
}

// ---------- translation ----------

async function translate({ refineOcr = false, keepRun = null } = {}) {
  const text = state.source.trim();
  const id = keepRun ?? ++runId;
  $('dstCard').hidden = !text;
  if (!text) return;
  stopSpeak();
  setStatus('Translating…');
  $('dstLabel').textContent = LANG_BY_CODE.get(settings.to)?.name || 'Translation';

  let result;
  try {
    result = await translateAny(text, settings.from, settings.to);
  } catch (e) {
    if (id === runId) setStatus(`Translation failed (${e.message}). Check your connection and try again.`, true);
    return;
  }
  if (id !== runId) return;

  // The translator now knows the language. If the picture was read with a
  // neighbouring model (English for German, Russian for Ukrainian), letters
  // specific to the real language are lost: read it once more with the right one.
  const detectedTess = tessOf(result.detected);
  if (refineOcr && state.mode === 'ocr' && state.prep && detectedTess && detectedTess !== state.ocrLang) {
    try {
      const again = await readBoxes(state.prep, state.prep.boxes, detectedTess, id, `Reading again as ${tessName(detectedTess)}…`);
      if (!again) return;
      if (again.text && again.confidence >= state.ocrConfidence - 5) {
        state.ocrText = again.text;
        state.ocrLang = again.tess;
        state.ocrConfidence = again.confidence;
        setSource(again.text);
        return translate({ keepRun: id });
      }
    } catch (e) {
      // keep the first reading
    }
    if (id !== runId) return;
    setStatus('Translating…');
  }

  state.detected = settings.from === 'auto' ? result.detected : settings.from;
  state.translation = result.text;
  if (state.detected && LANG_BY_CODE.has(state.detected)) {
    settings.lastSrc = state.detected;
    save();
  }
  const srcName = LANG_BY_CODE.get(state.detected)?.name;
  $('srcLabel').textContent = srcName ? (settings.from === 'auto' ? `${srcName} · detected` : srcName) : 'Original';
  renderWords(); // re-segment now that the language is known
  renderTranslit(result.srcTranslit || '');
  fillWords($('dstText'), result.text, settings.to, 'w');
  $('dstTranslit').textContent = result.dstTranslit || '';
  alignWords(id); // in the background; highlighting across languages appears when ready

  setStatus(`Translated by ${result.provider}.`);
  if (result.usedBackup) offerGoogleAccess();
}

// Google first; the public MyMemory service if Google is unreachable or refuses.
async function translateAny(text, from, to) {
  try {
    return await translateGoogle(text, from, to);
  } catch (e) {
    try {
      const result = await translateMyMemory(text, from, to);
      result.usedBackup = true;
      return result;
    } catch (e2) {
      throw new Error(`${e.message}; backup: ${e2.message}`);
    }
  }
}

async function translateGoogle(text, from, to, withAlternatives = false) {
  const params = new URLSearchParams({ client: 'gtx', sl: from, tl: to, dj: '1' });
  params.append('dt', 't');
  params.append('dt', 'rm');
  if (withAlternatives) params.append('dt', 'at');
  const base = 'https://translate.googleapis.com/translate_a/single?' + params;
  const q = new URLSearchParams({ q: text }).toString();
  const signal = AbortSignal.timeout(12000);
  const res =
    q.length < 1500
      ? await fetch(`${base}&${q}`, { signal })
      : await fetch(base, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
          body: q,
          signal,
        });
  if (!res.ok) throw new Error(`Google ${res.status}`);
  const j = await res.json();
  const s = j.sentences || [];
  const out = s.map((x) => x.trans || '').join('');
  if (!out) throw new Error('Google returned nothing');
  return {
    text: out,
    srcTranslit: s.map((x) => x.src_translit || '').join(' ').trim(),
    dstTranslit: s.map((x) => x.translit || '').join(' ').trim(),
    detected: normLang(j.src),
    provider: 'Google Translate',
    // Other ways to translate each line, when asked for (used to match single words).
    alternatives: (j.alternative_translations || [])
      .filter((a) => a.alternative)
      .map((a) => a.alternative.map((x) => x.word_postproc || '')),
  };
}

// Free public API, 500 bytes per request, so long text goes in pieces.
async function translateMyMemory(text, from, to) {
  let detected = from === 'auto' ? null : from;
  const lines = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) {
      lines.push('');
      continue;
    }
    const parts = [];
    for (const chunk of chunkBytes(line, 450)) {
      const pair = `${detected || 'autodetect'}|${to}`;
      const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(chunk)}&langpair=${encodeURIComponent(pair)}`;
      const res = await fetch(url, { signal: AbortSignal.timeout(12000) });
      if (!res.ok) throw new Error(`MyMemory ${res.status}`);
      const j = await res.json();
      if (Number(j.responseStatus) !== 200) throw new Error(String(j.responseDetails || 'MyMemory error').slice(0, 120));
      if (!detected && j.responseData?.detectedLanguage) detected = normLang(j.responseData.detectedLanguage);
      parts.push(decodeEntities(j.responseData?.translatedText || ''));
    }
    lines.push(parts.join(' '));
  }
  return { text: lines.join('\n'), srcTranslit: '', dstTranslit: '', detected, provider: 'MyMemory (backup service)' };
}

function chunkBytes(line, maxBytes) {
  const enc = new TextEncoder();
  const size = (s) => enc.encode(s).length;
  const chunks = [];
  let cur = '';
  // Prefer sentence boundaries, then words, then single characters (CJK has no spaces).
  for (const piece of line.match(/[^.!?。！？]+[.!?。！？]*\s*/g) || [line]) {
    const units = size(piece) <= maxBytes ? [piece] : piece.match(/\S+\s*/g).flatMap((w) => (size(w) <= maxBytes ? [w] : [...w]));
    for (const u of units) {
      if (cur && size(cur + u) > maxBytes) {
        chunks.push(cur.trim());
        cur = '';
      }
      cur += u;
    }
  }
  if (cur.trim()) chunks.push(cur.trim());
  return chunks;
}

function decodeEntities(s) {
  return new DOMParser().parseFromString(s, 'text/html').documentElement.textContent;
}

// Firefox can leave host access ungranted; without it Google is unreachable from here.
async function offerGoogleAccess() {
  try {
    if (await api.permissions.contains({ origins: [GOOGLE_ORIGIN] })) return;
  } catch (e) {
    return;
  }
  const btn = document.createElement('button');
  btn.textContent = 'Allow Google Translate (better quality)';
  btn.addEventListener('click', async () => {
    if (await api.permissions.request({ origins: [GOOGLE_ORIGIN] })) translate();
  });
  $('status').append(btn);
}

// ---------- speech ----------

let playing = null;

function stopSpeak() {
  if (playing) {
    playing.cancelled = true;
    playing.audio?.pause();
    playing.done?.();
    playing = null;
  }
  globalThis.speechSynthesis?.cancel();
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function speak(text, lang, btn) {
  const wasThisButton = btn && playing?.btn === btn;
  stopSpeak();
  if (wasThisButton || !text?.trim()) return; // second click on the same button = stop

  const job = { btn, cancelled: false, audio: null, done: null };
  playing = job;
  const label = btn?.textContent;
  if (btn) {
    btn.textContent = '■ Stop';
    btn.classList.add('on');
  }
  try {
    do {
      if (settings.engine === 'online') {
        try {
          await speakOnline(job, text, lang);
        } catch (e) {
          if (job.cancelled) break;
          await speakSystem(job, text, lang);
          setStatus("Online voice unavailable; used this computer's voice instead.");
        }
      } else {
        await speakSystem(job, text, lang);
      }
      if (settings.repeat && !job.cancelled) await sleep(400);
    } while (settings.repeat && !job.cancelled);
  } catch (e) {
    if (!job.cancelled) setStatus('Could not play audio: ' + (e?.message || e), true);
  } finally {
    if (playing === job) playing = null;
    if (btn) {
      btn.textContent = label;
      btn.classList.remove('on');
    }
  }
}

// Recorded-quality voice; slowed with playbackRate, which keeps the pitch natural.
async function speakOnline(job, text, lang) {
  for (const chunk of ttsChunks(text, 180)) {
    if (job.cancelled) return;
    await new Promise((resolve, reject) => {
      const url =
        'https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob' +
        `&tl=${encodeURIComponent(lang)}&q=${encodeURIComponent(chunk)}`;
      const a = new Audio(url);
      job.audio = a;
      job.done = resolve;
      a.preservesPitch = true;
      a.defaultPlaybackRate = settings.rate;
      a.playbackRate = settings.rate;
      a.onended = resolve;
      a.onerror = () => reject(new Error('online voice unavailable'));
      a.play().catch(reject);
    });
  }
}

async function speakSystem(job, text, lang) {
  const synth = globalThis.speechSynthesis;
  if (!synth) throw new Error('this browser has no built-in voice');
  let voices = synth.getVoices();
  if (!voices.length) {
    await Promise.race([new Promise((r) => synth.addEventListener('voiceschanged', r, { once: true })), sleep(1000)]);
    voices = synth.getVoices();
  }
  if (!voices.length) throw new Error('no voices are installed on this computer');
  const want = lang.toLowerCase();
  const voice =
    voices.find((v) => v.lang.toLowerCase() === want) ||
    voices.find((v) => v.lang.toLowerCase().startsWith(want.split('-')[0]));
  if (!voice) throw new Error(`no ${LANG_BY_CODE.get(lang)?.name || lang} voice is installed on this computer`);
  await new Promise((resolve, reject) => {
    const u = new SpeechSynthesisUtterance(text);
    u.voice = voice;
    u.lang = voice.lang;
    u.rate = settings.rate;
    u.pitch = settings.pitch;
    job.done = resolve;
    u.onend = resolve;
    u.onerror = (e) => (job.cancelled ? resolve() : reject(new Error(e.error || 'speech error')));
    synth.speak(u);
  });
}

function ttsChunks(text, max) {
  const chunks = [];
  for (const sentence of text.match(/[^.!?。！？\n]+[.!?。！？]*\s*/g) || [text]) {
    let cur = '';
    const units = sentence.length <= max ? [sentence] : sentence.match(/\S+\s*/g).flatMap((w) => (w.length <= max ? [w] : [...w]));
    for (const u of units) {
      if (cur && (cur + u).length > max) {
        chunks.push(cur.trim());
        cur = '';
      }
      cur += u;
    }
    if (cur.trim()) chunks.push(cur.trim());
  }
  return chunks;
}
