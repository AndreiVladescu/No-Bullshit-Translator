# No-Bullshit Translator

Browser extension (Firefox and Chrome/Chromium). Click the toolbar icon, drag a
region, get the text translated and read aloud. No account, no API key, no build step.

## Use

1. Click the toolbar icon or press `Alt+Shift+S`.
2. Drag over what you want translated. `Esc` cancels.
3. A small window shows the original, the translation and, for non-Latin
   scripts, the romanised pronunciation.
4. **Listen** plays the original or the translation. **Speed** slows it down
   without changing the pitch; **Repeat** loops it.
5. Point at a word and its pronunciation and its counterpart in the
   translation light up (and the other way round). Click a word to hear it
   alone and see its own meaning. The match with the translation is found by
   looking up each word separately, so words that are translated differently
   in context stay unmatched.
6. Highlight any part of the text: **Copy** and **Listen** then act on just
   that part, and its meaning is shown below.

You can also paste text or a screenshot into the result window with `Ctrl+V`.

If the region holds real page text, that text is used directly (exact, instant).
If it is a picture, video frame or canvas, the text is read with OCR. When both
are available you can switch between "Page text" and "Read image".

## Install

**Chrome / Chromium / Edge / Brave:** open `chrome://extensions`, turn on
*Developer mode*, click *Load unpacked*, pick this folder. It stays installed.

**Firefox, to try it:** open `about:debugging#/runtime/this-firefox`, click
*Load Temporary Add-on*, pick `manifest.json`. This lasts until Firefox closes.

**Firefox, permanently:** release Firefox only keeps signed add-ons. Signing is
free and automatic for self-distributed add-ons:

```sh
npx web-ext sign --channel=unlisted --api-key=<JWT issuer> --api-secret=<JWT secret>
```

Keys come from <https://addons.mozilla.org/developers/addon/api/key/>. The
command produces an `.xpi` you can install on any Firefox, any time.

## What leaves your computer

- The **text** you snip goes to Google Translate; if that is unreachable, to
  MyMemory as a backup. With the "Online" voice, the text being spoken goes to
  Google's speech service.
- The **screenshot** never leaves your computer. OCR runs locally (Tesseract).
  The first time a language is read, its reading model (a few MB) is downloaded
  from the jsDelivr CDN and cached.

## Known limits

- With "Detect language", a picture's alphabet is found by test-reading it
  with one model per writing system (Latin, Cyrillic, Greek, Japanese, Chinese,
  Korean, Arabic, Hindi, Hebrew, Thai). Each model is downloaded the first time
  it is tried. If nothing reads well, you are asked to pick the language.
- Pictures are cleaned before reading: table borders are removed, each table
  cell or column is read on its own, coloured and dark backgrounds are
  flattened. Very small cells (a lone number) and thin dark header rows with
  light text are still sometimes misread; **Edit** lets you fix the text.
  Heavy light lettering on a coloured banner reads best when the snip stays
  inside the banner.
- On pages that extensions cannot touch (PDFs opened in the browser,
  `about:`/`chrome://` pages), the page is photographed first and you drag the
  region on that screenshot in a temporary tab. Text there always goes through OCR.
- Text inside embedded frames is read through OCR rather than directly.
- The translation and online-voice services are free endpoints without a
  service guarantee. "This computer's voice" works offline if voices are installed.

## Layout

- `manifest.json` — one Manifest V3 file for both browsers
- `background.js` — starts the snip, captures and crops the tab, opens the result window
- `content/snip.js` — region selection and page-text extraction
- `snip/` — region selection on a screenshot, for pages that cannot be scripted
- `panel/` — result window: OCR, translation, speech (`ocr-prep.js` is the picture clean-up)
- `vendor/tesseract/` — Tesseract.js 7 (Apache-2.0), bundled unmodified

## License

MIT, see `LICENSE`. The bundled Tesseract.js files in `vendor/tesseract/` keep their own Apache-2.0 license.
