// Fuzzy fallback search (prior-art d.1; port of Side A FuzzySearchIndex.kt).
//
// Immutable index over documents {id, fields: [title, artist, album], kind}. Each distinct field is
// normalized once and each distinct word is compared once per term. Every query term must match some
// field of the same document; ranking is tier (0 exact substring, 1 typo, 2 abbreviation — worst
// across terms), then total score, then catalog position. Fuzzy structures are built lazily on the
// first fuzzy query. The 16 most recent completed requests are cached.

import { codePoints, MAX_QUERY_UNITS, normalize, terms } from './normalize';

export { normalize, terms } from './normalize';

export type SearchKind = 'song' | 'album' | 'artist' | 'playlist';
export const SEARCH_KINDS: readonly SearchKind[] = ['song', 'album', 'artist', 'playlist'];

export interface SearchDoc {
  id: string;
  /** Field 0 is the title/name (+30 bonus); usually [title, artist, album]. */
  fields: readonly string[];
  kind?: SearchKind;
}

export interface FindOptions {
  /** Max results (per kind when `perKind`); default 100. */
  limit?: number;
  /** Facet: restrict to these kinds before matching. */
  kinds?: readonly SearchKind[];
  /** Facet: restrict to these document ids before matching (not cached). */
  ids?: ReadonlySet<string>;
  /** Apply `limit` to each kind separately (for grouped result screens). */
  perKind?: boolean;
}

// Screen adapters must set SearchDoc.kind at construction. For an Albums/Artists tab pass
// { kinds: ['album'] } / { kinds: ['artist'] }; for grouped results pass { perKind: true, limit }.
// Both filter/limit inside the index. A global top-K followed by kind filtering can hide a whole
// kind behind hundreds of same-ranked songs; multiplying the global limit does not fix that.

export interface SearchHit {
  id: string;
  kind: SearchKind;
  /** Catalog position (index into the documents passed to the constructor). */
  position: number;
  /** 0 exact substring, 1 typo correction, 2 abbreviation / subsequence. */
  tier: 0 | 1 | 2;
  score: number;
}

const SPACE = 32;
const EXACT = 10_000;
const TYPO = 5_000;
const NO_MATCH = -1_000_000;
const UNCOMPUTED = -1;
const MAX_FIELD_POINTS = 2048;
export const DEFAULT_FUZZY_LIMIT = 100;
const CACHE_SIZE = 16;

// Every shard sees the same query. Share its bounded normalization work, while result
// caches remain index-local so hits never cross accounts or catalog revisions.
const parsedQueries = new Map<string, { terms: readonly string[]; key: string }>();
export function clearFuzzyQueryCache(): void { parsedQueries.clear(); }
function parsedQuery(query: string) {
  if (query.length > MAX_QUERY_UNITS) return null;
  const cached = parsedQueries.get(query);
  if (cached) {
    parsedQueries.delete(query); parsedQueries.set(query, cached);
    return cached;
  }
  const T = terms(query);
  const parsed = { terms: T, key: T.join(' ') };
  parsedQueries.set(query, parsed);
  if (parsedQueries.size > CACHE_SIZE) parsedQueries.delete(parsedQueries.keys().next().value!);
  return parsed;
}

interface FuzzyData {
  points: Int32Array[];
  boundaries: Uint8Array[];
  maskLo: Uint32Array;
  maskHi: Uint32Array;
  fieldWords: Int32Array[];
  words: Int32Array[];
}

interface PackedIndex {
  packed: true;
  ids: string[];
  texts: string[];
  kinds: Uint8Array;
  fields: Int32Array[];
  dictionary: FuzzyData;
}

/** 64-bit character-presence mask (two uint32). Collisions only admit extra work, never reject. */
function mask(points: Int32Array): [number, number] {
  let lo = 0;
  let hi = 0;
  for (let i = 0; i < points.length; i++) {
    const b = Math.imul(points[i], -1640531527) >>> 26;
    if (b < 32) lo |= 1 << b;
    else hi |= 1 << (b - 32);
  }
  return [lo >>> 0, hi >>> 0];
}

class Workspace {
  first = new Int32Array(64);
  second = new Int32Array(64);
  third = new Int32Array(64);
  ensure(size: number): void {
    if (this.first.length < size) {
      const n = Math.max(size, this.first.length * 2);
      this.first = new Int32Array(n);
      this.second = new Int32Array(n);
      this.third = new Int32Array(n);
    }
  }
}

/** fzf-inspired subsequence DP (independent implementation): word-start bonus, runs, affine gaps. */
export function subsequenceScore(pattern: Int32Array, text: Int32Array, boundaries: Uint8Array, work: Workspace = new Workspace()): number {
  const m = pattern.length;
  const n = text.length;
  let next = 0;
  for (let j = 0; j < n; j++) if (text[j] === pattern[next] && ++next === m) break;
  if (next !== m) return NO_MATCH;
  if (m === 2) {
    // Two letters may be initials, but never guess a two-letter spelling error.
    let first = false;
    for (let i = 0; i < n; i++) {
      if (!boundaries[i]) continue;
      if (first && text[i] === pattern[1]) return 1000;
      if (text[i] === pattern[0]) first = true;
    }
    return NO_MATCH;
  }
  work.ensure(n);
  let previous = work.first;
  let current = work.second;
  previous.fill(NO_MATCH, 0, n);
  for (let i = 0; i < m; i++) {
    current.fill(NO_MATCH, 0, n);
    let gap = NO_MATCH;
    const pi = pattern[i];
    for (let j = 0; j < n; j++) {
      if (j > 0) gap = Math.max(gap - 1, previous[j - 1] - 4);
      if (text[j] !== pi) continue;
      const bonus = boundaries[j] ? 12 : 0;
      if (i === 0) current[j] = 16 + bonus * 2;
      else {
        const consecutive = j > 0 ? previous[j - 1] + 24 + bonus : NO_MATCH;
        current[j] = Math.max(consecutive, gap + 16 + bonus);
      }
    }
    const spare = previous;
    previous = current;
    current = spare;
  }
  let quality = NO_MATCH;
  for (let j = 0; j < n; j++) if (previous[j] > quality) quality = previous[j];
  return quality >= m * 12 ? 1000 + quality : NO_MATCH;
}

/** Banded restricted optimal-string-alignment distance (adjacent transposition = 1). Returns bound+1 when exceeded. */
export function boundedDistance(a: Int32Array, b: Int32Array, bound: number, work: Workspace = new Workspace()): number {
  if (Math.abs(a.length - b.length) > bound) return bound + 1;
  if (bound === 1) {
    // After the first mismatch, a single edit must make the remaining suffix identical.
    let i = 0;
    let j = 0;
    while (i < a.length && j < b.length && a[i] === b[j]) {
      i++;
      j++;
    }
    if (i === a.length && j === b.length) return 0;
    if (a.length === b.length) {
      const swapped = i + 1 < a.length && a[i] === b[j + 1] && a[i + 1] === b[j];
      i += swapped ? 2 : 1;
      j = i;
    } else if (a.length > b.length) {
      i++;
    } else {
      j++;
    }
    while (i < a.length) {
      if (a[i] !== b[j]) return 2;
      i++;
      j++;
    }
    return 1;
  }
  work.ensure(b.length + 1);
  let before = work.first;
  let previous = work.second;
  let current = work.third;
  before.fill(bound + 1, 0, b.length + 1);
  for (let j = 0; j <= b.length; j++) previous[j] = j <= bound ? j : bound + 1;
  for (let i = 1; i <= a.length; i++) {
    const start = Math.max(1, i - bound);
    const end = Math.min(b.length, i + bound);
    current[0] = i <= bound ? i : bound + 1;
    if (start > 1) current[start - 1] = bound + 1;
    if (end < b.length) current[end + 1] = bound + 1;
    let smallest = current[0];
    for (let j = start; j <= end; j++) {
      let value = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) value = Math.min(value, before[j - 2] + 1);
      current[j] = value;
      if (value < smallest) smallest = value;
    }
    if (smallest > bound) return bound + 1;
    const spare = before;
    before = previous;
    previous = current;
    current = spare;
  }
  return Math.min(previous[b.length], bound + 1);
}

interface Ranked {
  position: number;
  tier: number;
  score: number;
}

const compareRanked = (a: Ranked, b: Ranked): number => a.tier - b.tier || b.score - a.score || a.position - b.position;

/** Bounded max-heap holding the best `k` hits (worst at the root). */
class TopK {
  private readonly heap: Ranked[] = [];
  constructor(private readonly k: number) {}
  push(hit: Ranked): void {
    const h = this.heap;
    if (h.length < this.k) {
      h.push(hit);
      let i = h.length - 1;
      while (i > 0) {
        const parent = (i - 1) >> 1;
        if (compareRanked(h[i], h[parent]) <= 0) break;
        [h[i], h[parent]] = [h[parent], h[i]];
        i = parent;
      }
    } else if (this.k > 0 && compareRanked(hit, h[0]) < 0) {
      h[0] = hit;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1;
        const r = l + 1;
        let worst = i;
        if (l < h.length && compareRanked(h[l], h[worst]) > 0) worst = l;
        if (r < h.length && compareRanked(h[r], h[worst]) > 0) worst = r;
        if (worst === i) break;
        [h[i], h[worst]] = [h[worst], h[i]];
        i = worst;
      }
    }
  }
  sorted(): Ranked[] {
    return this.heap.slice().sort(compareRanked);
  }
}

const kindCode = (k: SearchKind | undefined): number => (k ? SEARCH_KINDS.indexOf(k) : 0);

export class FuzzyIndex {
  private readonly docIds: string[];
  private readonly docKinds: Uint8Array;
  private readonly docFields: Int32Array[];
  private readonly fieldTexts: string[] = [];
  private fuzzyData: FuzzyData | null = null;
  private readonly work = new Workspace();
  private readonly cache = new Map<string, SearchHit[]>();

  constructor(docs: readonly SearchDoc[], prepared?: PackedIndex) {
    if (prepared) {
      this.docIds = prepared.ids; this.fieldTexts = prepared.texts;
      this.docKinds = prepared.kinds; this.docFields = prepared.fields;
      this.fuzzyData = prepared.dictionary;
      return;
    }
    const byRaw = new Map<string, number>();
    const byText = new Map<string, number>();
    this.docIds = new Array<string>(docs.length);
    this.docKinds = new Uint8Array(docs.length);
    this.docFields = new Array<Int32Array>(docs.length);
    docs.forEach((doc, position) => {
      this.docIds[position] = doc.id;
      this.docKinds[position] = Math.max(0, kindCode(doc.kind));
      const ids = new Int32Array(doc.fields.length);
      doc.fields.forEach((raw, k) => {
        const value = raw ?? '';
        let id = byRaw.get(value);
        if (id === undefined) {
          const text = normalize(value);
          id = byText.get(text);
          if (id === undefined) {
            id = this.fieldTexts.length;
            this.fieldTexts.push(text);
            byText.set(text, id);
          }
          byRaw.set(value, id);
        }
        ids[k] = id;
      });
      this.docFields[position] = ids;
    });
  }

  /** Numeric dictionaries stay binary on disk. Hydration creates views over the SQLite BLOB,
   * avoiding JSON number parsing, per-codepoint validation and copies of every vector. */
  pack(): { metadata: string; vectors: Uint8Array } {
    const d = this.data();
    const arrays = [this.docKinds, ...this.docFields, ...d.points, ...d.boundaries, d.maskLo, d.maskHi, ...d.fieldWords, ...d.words];
    const align = (n: number) => Math.ceil(n / 4) * 4;
    const vectors = new Uint8Array(arrays.reduce((n, a) => n + 4 + align(a.byteLength), 0));
    const view = new DataView(vectors.buffer);
    let offset = 0;
    for (const a of arrays) {
      view.setUint32(offset, a.length, true);
      vectors.set(new Uint8Array(a.buffer, a.byteOffset, a.byteLength), offset + 4);
      offset += 4 + align(a.byteLength);
    }
    return { metadata: JSON.stringify({ version: 2, ids: this.docIds, texts: this.fieldTexts, wordCount: d.words.length }), vectors };
  }

  static unpack(metadata: string, bytes: Uint8Array): FuzzyIndex | null {
    try {
      const m: unknown = JSON.parse(metadata);
      if (!m || typeof m !== 'object' || !('version' in m) || m.version !== 2) return null;
      if (!('ids' in m) || !Array.isArray(m.ids) || !m.ids.every(v => typeof v === 'string')) return null;
      if (!('texts' in m) || !Array.isArray(m.texts) || !m.texts.every(v => typeof v === 'string')) return null;
      if (!('wordCount' in m) || typeof m.wordCount !== 'number' || !Number.isInteger(m.wordCount) || m.wordCount < 0 || m.wordCount > bytes.byteLength / 4) return null;
      if (m.ids.length + m.texts.length > bytes.byteLength / 4) return null;
      const ids: string[] = m.ids, texts: string[] = m.texts;
      // Expo normally returns an aligned Uint8Array. Handle adapters/slices without an unaligned view.
      const data = bytes.byteOffset % 4 ? bytes.slice() : bytes;
      const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
      let offset = 0;
      const read = <A extends Int32Array | Uint8Array | Uint32Array>(Type: { new(buffer: ArrayBufferLike, byteOffset: number, length: number): A; BYTES_PER_ELEMENT: number }, expected?: number): A => {
        const length = view.getUint32(offset, true);
        const size = length * Type.BYTES_PER_ELEMENT;
        if (expected !== undefined && length !== expected || offset + 4 + size > data.byteLength) throw new Error('Invalid search cache.');
        const a = new Type(data.buffer, data.byteOffset + offset + 4, length);
        offset += 4 + Math.ceil(size / 4) * 4;
        return a;
      };
      const kinds = read(Uint8Array, ids.length);
      const fields = ids.map(() => read(Int32Array));
      const points = texts.map(() => read(Int32Array));
      const boundaries = texts.map((_, i) => read(Uint8Array, points[i].length));
      const maskLo = read(Uint32Array, texts.length), maskHi = read(Uint32Array, texts.length);
      const fieldWords = texts.map(() => read(Int32Array));
      const words = Array.from({ length: m.wordCount }, () => read(Int32Array));
      if (offset !== data.byteLength || kinds.some(k => k >= SEARCH_KINDS.length) || fields.some(f => f.some(n => n < 0 || n >= texts.length)) || fieldWords.some(f => f.some(n => n < 0 || n >= words.length))) return null;
      return new FuzzyIndex([], { packed: true, ids, texts, kinds, fields, dictionary: { points, boundaries, maskLo, maskHi, fieldWords, words } });
    } catch { return null; }
  }

  get size(): number {
    return this.docIds.length;
  }

  get fieldCount(): number {
    return this.fieldTexts.length;
  }

  idAt(position: number): string {
    return this.docIds[position];
  }

  kindAt(position: number): SearchKind {
    return SEARCH_KINDS[this.docKinds[position]];
  }

  /** Fuzzy fallback: ranked document ids. */
  find(query: string, limitOrOptions: number | FindOptions = {}): string[] {
    const opts = typeof limitOrOptions === 'number' ? { limit: limitOrOptions } : limitOrOptions;
    return this.findHits(query, opts).map((h) => h.id);
  }

  /** Fuzzy fallback with tiers and scores. */
  findHits(query: string, opts: FindOptions = {}): SearchHit[] {
    const limit = Math.floor(opts.limit ?? DEFAULT_FUZZY_LIMIT);
    if (limit <= 0) return [];
    const parsed = parsedQuery(query);
    if (!parsed?.terms.length) return [];
    return this.cached('f', parsed.key, opts, limit, () => this.fuzzy(parsed.terms, opts, limit));
  }

  /**
   * Exact search: the whole normalized query as a substring of one field. Ranked by match quality
   * (whole field > prefix > word start > inside; +50 when the match ends on a word end; title +30),
   * then catalog position.
   */
  exactHits(query: string, opts: FindOptions = {}): SearchHit[] {
    const limit = Math.floor(opts.limit ?? DEFAULT_FUZZY_LIMIT);
    if (limit <= 0 || query.length > 512) return [];
    const q = normalize(query);
    if (q === '') return [];
    return this.cached('e', q, opts, limit, () => {
      const active = this.active(opts);
      if (active.length === 0) return [];
      const fieldScore = new Int32Array(this.fieldTexts.length).fill(NO_MATCH - 1); // NO_MATCH - 1 = unscored
      return this.rank(active, opts, limit, (position) => {
        let best = NO_MATCH;
        const fields = this.docFields[position];
        for (let k = 0; k < fields.length; k++) {
          const f = fields[k];
          let s = fieldScore[f];
          if (s === NO_MATCH - 1) {
            const text = this.fieldTexts[f];
            const at = text.indexOf(q);
            if (at < 0) s = NO_MATCH;
            else {
              const end = at + q.length;
              const wholeWord = end === text.length || text.charCodeAt(end) === SPACE;
              s = EXACT + (text === q ? 900 : at === 0 ? 700 : text.charCodeAt(at - 1) === SPACE ? 500 : 200) + (wholeWord ? 50 : 0);
            }
            fieldScore[f] = s;
          }
          if (s !== NO_MATCH) best = Math.max(best, s + (k === 0 ? 30 : 0));
        }
        return best === NO_MATCH ? null : { tier: 0, score: best };
      });
    });
  }

  private cached(prefix: string, key: string, opts: FindOptions, limit: number, run: () => SearchHit[]): SearchHit[] {
    if (opts.ids) return run();
    const cacheKey = `${prefix}|${limit}|${opts.perKind ? 1 : 0}|${opts.kinds ? [...opts.kinds].sort().join(',') : '*'}|${key}`;
    const hit = this.cache.get(cacheKey);
    if (hit) {
      this.cache.delete(cacheKey);
      this.cache.set(cacheKey, hit);
      return hit.slice();
    }
    const out = run();
    this.cache.set(cacheKey, out);
    if (this.cache.size > CACHE_SIZE) this.cache.delete(this.cache.keys().next().value!);
    return out.slice();
  }

  private active(opts: FindOptions): number[] {
    const n = this.docIds.length;
    const kinds = opts.kinds ? new Set(opts.kinds.map(kindCode)) : null;
    const ids = opts.ids;
    const out: number[] = [];
    for (let p = 0; p < n; p++) {
      if (kinds && !kinds.has(this.docKinds[p])) continue;
      if (ids && !ids.has(this.docIds[p])) continue;
      out.push(p);
    }
    return out;
  }

  private rank(active: readonly number[], opts: FindOptions, limit: number, score: (position: number) => { tier: number; score: number } | null): SearchHit[] {
    const heaps = new Map<number, TopK>();
    const heapFor = (kind: number) => {
      const key = opts.perKind ? kind : -1;
      let h = heaps.get(key);
      if (!h) {
        h = new TopK(limit);
        heaps.set(key, h);
      }
      return h;
    };
    for (const position of active) {
      const s = score(position);
      if (s) heapFor(this.docKinds[position]).push({ position, tier: s.tier, score: s.score });
    }
    const ranked: Ranked[] = [];
    for (const h of heaps.values()) ranked.push(...h.sorted());
    if (heaps.size > 1) ranked.sort(compareRanked);
    return ranked.map((r) => ({
      id: this.docIds[r.position],
      kind: SEARCH_KINDS[this.docKinds[r.position]],
      position: r.position,
      tier: r.tier as 0 | 1 | 2,
      score: r.score,
    }));
  }

  private data(): FuzzyData {
    if (this.fuzzyData) return this.fuzzyData;
    const count = this.fieldTexts.length;
    const wordIds = new Map<string, number>();
    const words: Int32Array[] = [];
    const data: FuzzyData = {
      points: new Array(count),
      boundaries: new Array(count),
      maskLo: new Uint32Array(count),
      maskHi: new Uint32Array(count),
      fieldWords: new Array(count),
      words,
    };
    for (let f = 0; f < count; f++) {
      const text = this.fieldTexts[f];
      const points = codePoints(text);
      const boundaries = new Uint8Array(points.length);
      for (let i = 0; i < points.length; i++) boundaries[i] = i === 0 || points[i - 1] === SPACE ? 1 : 0;
      const [lo, hi] = mask(points);
      const tokens = text === '' ? [] : text.split(' ');
      const ids = new Int32Array(tokens.length);
      tokens.forEach((token, k) => {
        let id = wordIds.get(token);
        if (id === undefined) {
          id = words.length;
          words.push(codePoints(token));
          wordIds.set(token, id);
        }
        ids[k] = id;
      });
      data.points[f] = points;
      data.boundaries[f] = boundaries;
      data.maskLo[f] = lo;
      data.maskHi[f] = hi;
      data.fieldWords[f] = ids;
    }
    this.fuzzyData = data;
    return data;
  }

  private fuzzy(T: readonly string[], opts: FindOptions, limit: number): SearchHit[] {
    const active = this.active(opts);
    if (active.length === 0) return [];
    const d = this.data();
    const fieldCount = this.fieldTexts.length;
    let selected: number[];
    if (active.length === this.docIds.length) {
      selected = Array.from({ length: fieldCount }, (_, i) => i);
    } else {
      const used = new Uint8Array(fieldCount);
      selected = [];
      for (const p of active) for (const f of this.docFields[p]) if (!used[f]) {
        used[f] = 1;
        selected.push(f);
      }
    }
    const scores: Int32Array[] = [];
    for (const term of T) {
      const points = codePoints(term);
      const [reqLo, reqHi] = mask(points);
      const allowed = points.length >= 8 ? 2 : points.length >= 4 ? 1 : 0;
      // Zero means uncomputed; stored edit distances are offset by one.
      const wordScores = new Int32Array(d.words.length);
      const fieldScores = new Int32Array(fieldCount);
      for (const f of selected) {
        const text = this.fieldTexts[f];
        const start = text.indexOf(term);
        let score =
          start >= 0 ? EXACT + (text === term ? 900 : start === 0 ? 700 : text.charCodeAt(start - 1) === SPACE ? 500 : 200) : NO_MATCH;
        const fp = d.points[f];
        if (
          score === NO_MATCH &&
          points.length >= 2 &&
          fp.length <= MAX_FIELD_POINTS &&
          ((d.maskLo[f] & reqLo) >>> 0) === reqLo &&
          ((d.maskHi[f] & reqHi) >>> 0) === reqHi
        ) {
          score = subsequenceScore(points, fp, d.boundaries[f], this.work);
        }
        if (allowed > 0 && score < TYPO) {
          const fw = d.fieldWords[f];
          for (let k = 0; k < fw.length; k++) {
            const w = fw[k];
            let distance = wordScores[w] - 1;
            if (distance === UNCOMPUTED) {
              distance = boundedDistance(points, d.words[w], allowed, this.work);
              wordScores[w] = distance + 1;
            }
            if (distance <= allowed) score = Math.max(score, TYPO + (3 - distance) * 100);
          }
        }
        fieldScores[f] = score;
      }
      scores.push(fieldScores);
    }
    return this.rank(active, opts, limit, (position) => {
      const fields = this.docFields[position];
      let total = 0;
      let tier = 0;
      for (const termScores of scores) {
        let best = NO_MATCH;
        for (let k = 0; k < fields.length; k++) {
          const v = termScores[fields[k]];
          if (v !== NO_MATCH) best = Math.max(best, v + (k === 0 ? 30 : 0));
        }
        if (best === NO_MATCH) return null;
        tier = Math.max(tier, best >= EXACT ? 0 : best >= TYPO ? 1 : 2);
        total += best;
      }
      return { tier, score: total };
    });
  }
}
