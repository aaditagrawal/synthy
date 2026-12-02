// Search text normalization (prior-art d.1, Side A FuzzySearchIndex.normalize).
// NFKC; per-code-point case fold; combining marks dropped only after LATIN bases (é→e, ñ→n) while
// other scripts keep vowel signs / dakuten; tokens are runs of letters, marks and numbers joined by
// single spaces. No transliteration between scripts.

const MARK = /^\p{M}$/u;
const LATIN = /^\p{Script=Latin}$/u;
const TOKEN = /[\p{L}\p{M}\p{N}]+/gu;

function isAscii(text: string): boolean {
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) >= 128) return false;
  return true;
}

function asciiNormalize(text: string): string {
  let out = '';
  let pendingSpace = false;
  for (let i = 0; i < text.length; i++) {
    let c = text.charCodeAt(i);
    if (c >= 65 && c <= 90) c += 32;
    else if (!((c >= 97 && c <= 122) || (c >= 48 && c <= 57))) {
      pendingSpace = out.length > 0;
      continue;
    }
    if (pendingSpace) {
      out += ' ';
      pendingSpace = false;
    }
    out += String.fromCharCode(c);
  }
  return out;
}

const caseMemo = new Map<string, string>();

/**
 * Simple (1:1) case folding like Kotlin `Character.toLowerCase(Character.toUpperCase(cp))`:
 * JS full mappings that expand (ß → "SS", İ → "i̇") fall back to a single code point.
 */
function foldCodePoint(ch: string): string {
  const cached = caseMemo.get(ch);
  if (cached !== undefined) return cached;
  const single = (s: string) => s.length === 1 || (s.length === 2 && s.codePointAt(0)! > 0xffff);
  const up = ch.toUpperCase();
  const base = single(up) ? up : ch;
  const low = base.toLowerCase();
  const out = single(low) ? low : String.fromCodePoint(low.codePointAt(0)!);
  if (caseMemo.size < 4096) caseMemo.set(ch, out);
  return out;
}

export function normalize(text: string): string {
  if (isAscii(text)) return asciiNormalize(text);
  let out = '';
  let latin = false;
  for (const ch of text.normalize('NFKC').normalize('NFD')) {
    if (MARK.test(ch)) {
      if (!latin) out += ch;
    } else {
      latin = LATIN.test(ch);
      out += foldCodePoint(ch);
    }
  }
  return (out.normalize('NFC').match(TOKEN) ?? []).join(' ');
}

/** Number of Unicode code points (not UTF-16 units). */
export function codePointLength(text: string): number {
  let n = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length) {
      const d = text.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) i++;
    }
    n++;
  }
  return n;
}

export function codePoints(text: string): Int32Array {
  const out = new Int32Array(codePointLength(text));
  let k = 0;
  for (const ch of text) out[k++] = ch.codePointAt(0)!;
  return out;
}

export const MAX_QUERY_UNITS = 512;
export const MAX_TERMS = 8;
export const MAX_TERM_POINTS = 64;

/** Distinct normalized query terms; [] when the query is out of bounds (> 512 units, > 8 terms, > 64 points). */
export function terms(query: string): string[] {
  if (query.length > MAX_QUERY_UNITS) return [];
  const out = [...new Set(normalize(query).split(' ').filter((t) => t.length > 0))];
  if (out.length < 1 || out.length > MAX_TERMS) return [];
  for (const t of out) {
    const n = codePointLength(t);
    if (n < 1 || n > MAX_TERM_POINTS) return [];
  }
  return out;
}
