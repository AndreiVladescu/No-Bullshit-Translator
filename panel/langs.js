// [translation/speech code, display name, Tesseract OCR model]
const LANGS = [
  ['af', 'Afrikaans', 'afr'],
  ['sq', 'Albanian', 'sqi'],
  ['ar', 'Arabic', 'ara'],
  ['hy', 'Armenian', 'hye'],
  ['az', 'Azerbaijani', 'aze'],
  ['eu', 'Basque', 'eus'],
  ['be', 'Belarusian', 'bel'],
  ['bn', 'Bengali', 'ben'],
  ['bg', 'Bulgarian', 'bul'],
  ['ca', 'Catalan', 'cat'],
  ['zh-CN', 'Chinese (Simplified)', 'chi_sim'],
  ['zh-TW', 'Chinese (Traditional)', 'chi_tra'],
  ['hr', 'Croatian', 'hrv'],
  ['cs', 'Czech', 'ces'],
  ['da', 'Danish', 'dan'],
  ['nl', 'Dutch', 'nld'],
  ['en', 'English', 'eng'],
  ['et', 'Estonian', 'est'],
  ['fi', 'Finnish', 'fin'],
  ['fr', 'French', 'fra'],
  ['gl', 'Galician', 'glg'],
  ['ka', 'Georgian', 'kat'],
  ['de', 'German', 'deu'],
  ['el', 'Greek', 'ell'],
  ['he', 'Hebrew', 'heb'],
  ['hi', 'Hindi', 'hin'],
  ['hu', 'Hungarian', 'hun'],
  ['is', 'Icelandic', 'isl'],
  ['id', 'Indonesian', 'ind'],
  ['ga', 'Irish', 'gle'],
  ['it', 'Italian', 'ita'],
  ['ja', 'Japanese', 'jpn'],
  ['ko', 'Korean', 'kor'],
  ['la', 'Latin', 'lat'],
  ['lv', 'Latvian', 'lav'],
  ['lt', 'Lithuanian', 'lit'],
  ['mk', 'Macedonian', 'mkd'],
  ['ms', 'Malay', 'msa'],
  ['no', 'Norwegian', 'nor'],
  ['fa', 'Persian', 'fas'],
  ['pl', 'Polish', 'pol'],
  ['pt', 'Portuguese', 'por'],
  ['ro', 'Romanian', 'ron'],
  ['ru', 'Russian', 'rus'],
  ['sr', 'Serbian', 'srp'],
  ['sk', 'Slovak', 'slk'],
  ['sl', 'Slovenian', 'slv'],
  ['es', 'Spanish', 'spa'],
  ['sw', 'Swahili', 'swa'],
  ['sv', 'Swedish', 'swe'],
  ['ta', 'Tamil', 'tam'],
  ['th', 'Thai', 'tha'],
  ['tr', 'Turkish', 'tur'],
  ['uk', 'Ukrainian', 'ukr'],
  ['ur', 'Urdu', 'urd'],
  ['vi', 'Vietnamese', 'vie'],
  ['cy', 'Welsh', 'cym'],
];

const LANG_BY_CODE = new Map(LANGS.map((l) => [l[0], { code: l[0], name: l[1], tess: l[2] }]));

// Map whatever a service or a page reports ("de-DE", "iw", "zh-Hant") to a code above.
function normLang(code) {
  if (!code) return null;
  const c = String(code).toLowerCase();
  if (c === 'iw') return 'he';
  if (c.startsWith('zh')) return /tw|hk|hant/.test(c) ? 'zh-TW' : 'zh-CN';
  if (c === 'nb' || c === 'nn') return 'no';
  return c.split(/[-_]/)[0];
}
