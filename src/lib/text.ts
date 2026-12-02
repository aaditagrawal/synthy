// Text normalization for search (SQLite `search_text` and query terms), sort keys,
// SQL LIKE escaping and avatar initials. Uses code-point ranges instead of Unicode
// property escapes so results are identical on Hermes, JSC and Bun.

// Generic combining diacritics (used with Latin, Greek, Cyrillic). Script-specific marks
// (Devanagari vowel signs, kana dakuten U+3099/309A, Arabic harakat) are in other blocks
// and are kept, so non-Latin text still matches itself exactly.
function isGenericMark(cp: number): boolean {
  return (
    (cp >= 0x0300 && cp <= 0x036f) ||
    (cp >= 0x1ab0 && cp <= 0x1aff) ||
    (cp >= 0x1dc0 && cp <= 0x1dff) ||
    (cp >= 0x20d0 && cp <= 0x20ff) ||
    (cp >= 0xfe20 && cp <= 0xfe2f)
  );
}

// Letters that NFKD does not decompose to ASCII.
const FOLD: Record<string, string> = {
  ß: 'ss',
  ẞ: 'ss',
  æ: 'ae',
  Æ: 'ae',
  œ: 'oe',
  Œ: 'oe',
  ø: 'o',
  Ø: 'o',
  đ: 'd',
  Đ: 'd',
  ð: 'd',
  Ð: 'd',
  ł: 'l',
  Ł: 'l',
  þ: 'th',
  Þ: 'th',
  ı: 'i',
  ħ: 'h',
  Ħ: 'h',
};

// Apostrophe-like characters are removed (so "don't" matches "dont").
const APOSTROPHES = new Set(["'", '’', '‘', '`', '´', 'ʼ', 'ʻ']);

/** Separators: ASCII punctuation/symbols/controls, Latin-1 punctuation, general and CJK punctuation. */
function isSeparator(cp: number): boolean {
  if (cp <= 0x2f) return true;
  if (cp >= 0x3a && cp <= 0x40) return true;
  if (cp >= 0x5b && cp <= 0x60) return true;
  if (cp >= 0x7b && cp <= 0xbf) return cp !== 0xaa && cp !== 0xb5 && cp !== 0xba;
  if (cp === 0xd7 || cp === 0xf7) return true;
  if (cp >= 0x2000 && cp <= 0x206f) return true; // general punctuation, spaces
  if (cp >= 0x2190 && cp <= 0x2bff) return true; // arrows, math, technical, shapes, dingbats
  if (cp >= 0x3000 && cp <= 0x3003) return true; // ideographic space, 、。〃
  if (cp >= 0x3008 && cp <= 0x3011) return true; // CJK brackets
  if (cp >= 0x3014 && cp <= 0x301f) return true;
  if (cp === 0x30fb) return true; // katakana middle dot
  if (cp >= 0xfe30 && cp <= 0xfe4f) return true;
  return false;
}

/**
 * Search normalization: NFKD, strip generic diacritics, fold special letters, lowercase,
 * drop apostrophes, turn punctuation into spaces, collapse whitespace, recompose (NFC).
 * "Beyoncé – Déjà Vu" -> "beyonce deja vu"; "AC/DC" -> "ac dc"; "Don't" -> "dont".
 */
export function normalizeSearch(text: string | null | undefined): string {
  if (!text) return '';
  let out = '';
  let pendingSpace = false;
  for (const ch of unicodeNormalize(text, 'NFKD')) {
    const cp = ch.codePointAt(0) ?? 0;
    if (isGenericMark(cp) || APOSTROPHES.has(ch)) continue;
    if (isSeparator(cp)) {
      pendingSpace = out.length > 0;
      continue;
    }
    if (pendingSpace) {
      out += ' ';
      pendingSpace = false;
    }
    out += FOLD[ch] ?? ch.toLowerCase();
  }
  return unicodeNormalize(out, 'NFC');
}

/** String#normalize, or the input unchanged on engines built without it. */
function unicodeNormalize(text: string, form: 'NFC' | 'NFKD'): string {
  try {
    return text.normalize(form);
  } catch {
    return text;
  }
}

/** Unique normalized terms of a query, in order. */
export function searchTerms(query: string | null | undefined): string[] {
  const n = normalizeSearch(query);
  return n ? [...new Set(n.split(' '))] : [];
}

/** Text to store in a `search_text` column: normalized fields joined by a space. */
export function searchText(...fields: (string | null | undefined)[]): string {
  return fields
    .map((f) => normalizeSearch(f))
    .filter(Boolean)
    .join(' ');
}

/** True when every term occurs in the normalized haystack (any order). */
export function matchesAllTerms(normalizedHaystack: string, terms: readonly string[]): boolean {
  return terms.length > 0 && terms.every((t) => normalizedHaystack.includes(t));
}

/** Escapes `%`, `_` and `\` for `LIKE ? ESCAPE '\'`. */
export function escapeLike(term: string): string {
  return term.replace(/[\\%_]/g, (c) => `\\${c}`);
}

const DEFAULT_ARTICLES = ['the', 'a', 'an'];

/**
 * Sort key: normalized text with one leading article removed (Navidrome's
 * `ignoredArticles` is a space-separated list, e.g. "The El La Los Las Le Les Os As O A").
 */
export function sortKey(text: string | null | undefined, ignoredArticles?: string | readonly string[]): string {
  const n = normalizeSearch(text);
  const articles = (
    typeof ignoredArticles === 'string' ? ignoredArticles.split(/\s+/) : (ignoredArticles ?? DEFAULT_ARTICLES)
  )
    .map((a) => a.toLowerCase())
    .filter(Boolean);
  for (const a of articles) {
    if (n.startsWith(`${a} `) && n.length > a.length + 1) return n.slice(a.length + 1);
  }
  return n;
}

/** Up to two initials for an avatar: "Shear Time" -> "ST", "shear" -> "S". */
export function initials(name: string | null | undefined): string {
  const words = (name ?? '')
    .trim()
    .split(/[\s._-]+/)
    .filter(Boolean);
  if (!words.length) return '';
  const first = Array.from(words[0])[0] ?? '';
  const second = words.length > 1 ? (Array.from(words[words.length - 1])[0] ?? '') : '';
  return (first + second).toUpperCase();
}
