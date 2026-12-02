// Text normalization for the `search_name` / `search_text` / `sort_*` columns. Pure.
// Explicit character ranges instead of \p{…} classes keep behavior identical on Hermes and Bun.

const COMBINING_MARKS = /[̀-ͯ᪰-᫿᷀-᷿⃐-⃿︠-︯]/g;
// Apostrophes and quote-like marks vanish ("don't" -> "dont"); other punctuation/symbols become spaces.
const APOSTROPHES = /['‘’‛ʼ`´]/g;
const PUNCTUATION =
  /[!-/:-@[-`{-~¡-¿×÷ -⁯₠-⃏℀-⅏←-⏿─-➿⸀-⹿　-〿！-／：-＠［-｀｛-･]+/g;
const PLAIN_WORDS = /^[A-Za-z0-9]+(?: [A-Za-z0-9]+)*$/;
const WHITESPACE = /\s+/g;

// Letters that NFKD does not decompose.
const FOLD: Record<string, string> = {
  ß: 'ss',
  æ: 'ae',
  œ: 'oe',
  ø: 'o',
  đ: 'd',
  ð: 'd',
  ł: 'l',
  þ: 'th',
  ı: 'i',
  ħ: 'h',
};
const FOLD_RE = /[ßæœøđðłþıħ]/g;

/** Lowercase, strip diacritics, fold punctuation to single spaces. */
export function normalizeText(input: string | null | undefined): string {
  if (!input) return '';
  let s = String(input);
  if (PLAIN_WORDS.test(s)) return s.toLowerCase();
  if (typeof s.normalize === 'function') s = s.normalize('NFKD');
  s = s.replace(COMBINING_MARKS, '').toLowerCase();
  s = s.replace(FOLD_RE, (c) => FOLD[c] ?? c);
  s = s.replace(APOSTROPHES, '').replace(PUNCTUATION, ' ').replace(WHITESPACE, ' ').trim();
  return s;
}

const LEADING_ARTICLES = /^(the|a|an|el|la|los|las|le|les|os|as|o) (?=\S)/;

/** Ordering key: normalized, leading article dropped ("The Beatles" sorts under B). */
export function sortKey(input: string | null | undefined): string {
  const n = normalizeText(input);
  const stripped = n.replace(LEADING_ARTICLES, '');
  return stripped || n;
}

/** Joins non-empty normalized parts into one searchable haystack, deduplicating repeated parts. */
export function searchHaystack(parts: (string | null | undefined)[]): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const p of parts) {
    const n = normalizeText(p);
    if (!n || seen.has(n)) continue;
    seen.add(n);
    out.push(n);
  }
  return out.join(' ');
}

/** Splits a normalized query into distinct tokens. */
export function queryTokens(query: string): string[] {
  const n = normalizeText(query);
  if (!n) return [];
  return [...new Set(n.split(' '))].filter(Boolean);
}

/** Escapes `%`, `_` and the escape char for `LIKE … ESCAPE '\'`. */
export function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/** FNV-1a 32-bit hash; used for stable per-day shuffles. */
export function fnv1a(input: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Deterministic order of `ids` for `seed` (same seed -> same order). */
export function seededOrder<T>(items: readonly T[], seed: string, idOf: (item: T) => string): T[] {
  return items
    .map((item) => ({ item, h: fnv1a(`${seed}\u0000${idOf(item)}`) }))
    .sort((a, b) => a.h - b.h || (idOf(a.item) < idOf(b.item) ? -1 : idOf(a.item) > idOf(b.item) ? 1 : 0))
    .map((x) => x.item);
}

/** Local calendar day index, for "stable per day" selections. */
export function dayIndex(now: number = Date.now()): number {
  const d = new Date(now);
  return Math.floor((now - d.getTimezoneOffset() * 60_000) / 86_400_000);
}
