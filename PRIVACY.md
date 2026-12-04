# Privacy policy — No-Bullshit Translator

No-Bullshit Translator has no account, no analytics and no server of its own.
It does nothing until you click its toolbar button or press its shortcut.

## What leaves your computer, and where it goes

- **Text you choose to translate** — the text inside the region you select, a
  word you click, or text you paste into the extension — is sent to Google
  Translate (`translate.googleapis.com`). If Google cannot be reached, it is sent
  to MyMemory (`api.mymemory.translated.net`) instead.
- **Text you choose to hear** with the "Online" voice is sent to Google's speech
  service (`translate.google.com`). With "This computer's voice", speech is made
  on your computer and nothing is sent.
- **Reading models** for text recognition are downloaded from the jsDelivr CDN
  (`cdn.jsdelivr.net`) the first time a language is needed. Only the name of the
  language model is requested; none of your data is sent.

These services handle the requests under their own privacy policies.

## What stays on your computer

- **Screenshots of the region you select.** Text in pictures is recognised
  locally inside the extension; the picture is never uploaded.
- **Your settings** (languages, speech speed, voice), kept in the browser's
  extension storage.
- **Downloaded reading models**, cached by the browser so they are not
  downloaded again.

The extension reads a page only when you start a selection on it, and only the
part you select. It does not track the pages you visit and keeps no history of
what you translated.

## Contact

Questions or concerns: open an issue at
https://github.com/AndreiVladescu/No-Bullshit-Translator/issues
