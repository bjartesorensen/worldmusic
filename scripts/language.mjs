// Best-effort guess of the language a track is sung in. No free source gives this
// directly, so we combine three hints, most reliable first:
//   1. the genre label (Apple uses many language-specific genres: "Tamil", "K-Pop", ...)
//   2. the writing system of the title / artist name
//   3. where the artist is from (only when that leaves a single obvious answer)
// Returns { lang, langSrc } with lang as an ISO 639-3 code or null. Always an estimate.

const GENRE_RULES = [
  [/tamil/i, 'tam'], [/telugu/i, 'tel'], [/punjabi/i, 'pan'], [/malayalam/i, 'mal'], [/kannada/i, 'kan'],
  [/bengali/i, 'ben'], [/marathi/i, 'mar'], [/gujarati/i, 'guj'], [/bhojpuri/i, 'bho'], [/urdu|ghazal|qawwali/i, 'urd'],
  [/bollywood|hindi|indian pop/i, 'hin'],
  [/k-pop|korean|trot/i, 'kor'], [/j-pop|japan|kayokyoku|enka|anime/i, 'jpn'],
  [/cantopop/i, 'zho'], [/mandopop|chinese|c-pop/i, 'zho'],
  [/french pop|chanson|variété|french/i, 'fra'], [/german pop|schlager|german|deutsch/i, 'deu'],
  [/turkish|arabesque|anatolian/i, 'tur'], [/arabic|khaleeji|levant|north african|raï|maghreb/i, 'ara'],
  [/russian/i, 'rus'], [/farsi|persian/i, 'fas'], [/israeli|hebrew/i, 'heb'], [/thai/i, 'tha'],
  [/indo pop|dangdut|indonesian/i, 'ind'], [/v-pop|vietnamese/i, 'vie'], [/afrikaans/i, 'afr'],
  [/original pilipino|opm|pinoy|tagalog/i, 'fil'], [/italian|cantautori/i, 'ita'], [/polish/i, 'pol'],
  [/sertanejo|mpb|samba|pagode|baile funk|axé|forró|brazilian|fado|piseiro|arrocha/i, 'por'],
  [/música mexicana|regional mexicano|urbano latino|latin urban|pop latino|pop in spanish|reggaeton|salsa|bachata|flamenco|cumbia|rock y alternativo|música tropical|latin pop/i, 'spa'],
];

// Unicode script -> language. A function receives the chart country's languages.
const pick = (prefs, fallback) => (langs) => prefs.find((l) => langs.includes(l)) || fallback;
const SCRIPT_RULES = [
  [/\p{Script=Hangul}/u, 'kor'], [/[\p{Script=Hiragana}\p{Script=Katakana}]/u, 'jpn'],
  [/\p{Script=Thai}/u, 'tha'], [/\p{Script=Hebrew}/u, 'heb'], [/\p{Script=Greek}/u, 'ell'],
  [/\p{Script=Tamil}/u, 'tam'], [/\p{Script=Telugu}/u, 'tel'], [/\p{Script=Gurmukhi}/u, 'pan'],
  [/\p{Script=Bengali}/u, 'ben'], [/\p{Script=Malayalam}/u, 'mal'], [/\p{Script=Kannada}/u, 'kan'],
  [/\p{Script=Georgian}/u, 'kat'], [/\p{Script=Armenian}/u, 'hye'], [/\p{Script=Khmer}/u, 'khm'],
  [/\p{Script=Devanagari}/u, pick(['hin', 'nep', 'mar'], 'hin')],
  [/\p{Script=Arabic}/u, pick(['ara', 'fas', 'urd', 'prs', 'pus'], 'ara')],
  [/\p{Script=Cyrillic}/u, pick(['rus', 'ukr', 'bul', 'srp', 'kaz', 'bel', 'mkd', 'mon', 'kir', 'tgk'], 'rus')],
  [/\p{Script=Han}/u, 'zho'],
];

// Countries where an artist almost certainly sings in English.
const ENGLISH = new Set(['US', 'GB', 'AU', 'CA', 'IE', 'NZ', 'JM', 'BB', 'TT', 'BS']);

export function guessLanguage(track, chartCountry, countries) {
  const genres = [track.genre, ...(track.genres || [])].filter(Boolean).join(' | ');
  if (/\blatin\b/i.test(genres) && countries[track.origin || chartCountry]?.langs.includes('por')) return { lang: 'por', langSrc: 'genre' };
  for (const [re, lang] of GENRE_RULES) if (re.test(genres)) return { lang, langSrc: 'genre' };
  if (/\blatin\b/i.test(genres)) return { lang: 'spa', langSrc: 'genre' };

  const text = `${track.title} ${track.artist}`;
  const local = countries[chartCountry]?.langs || [];
  for (const [re, lang] of SCRIPT_RULES) if (re.test(text)) return { lang: typeof lang === 'function' ? lang(local) : lang, langSrc: 'script' };

  if (track.origin) {
    if (ENGLISH.has(track.origin)) return { lang: 'eng', langSrc: 'origin' };
    const rest = (countries[track.origin]?.langs || []).filter((l) => l !== 'eng');
    if (rest.length === 1) return { lang: rest[0], langSrc: 'origin' };
  }
  return { lang: null, langSrc: null };
}
