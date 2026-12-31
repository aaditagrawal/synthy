import { describe, expect, test } from 'bun:test';

import { boundedDistance, clearFuzzyQueryCache, FuzzyIndex, FuzzyQueryMemo, SEARCH_KINDS, subsequenceScore, type SearchDoc, type SearchHit, type SearchKind } from './fuzzy';
import { buildCatalogIndex, searchCatalog } from './index';
import { codePoints, normalize, terms } from './normalize';

const SONGS: [string, string, string][] = [
  ['Paranoid Android', 'Radiohead', 'OK Computer'],
  ['Karma Police', 'Radiohead', 'OK Computer'],
  ['No Surprises', 'Radiohead', 'OK Computer'],
  ['Radioactive', 'Imagine Dragons', 'Night Visions'],
  ['Demons', 'Imagine Dragons', 'Night Visions'],
  ['Money', 'Pink Floyd', 'The Dark Side of the Moon'],
  ['Time', 'Pink Floyd', 'The Dark Side of the Moon'],
  ['Déjà Vu', 'Beyoncé', "B'Day"],
  ['Halo', 'Beyoncé', 'I Am... Sasha Fierce'],
  ['Radio Ga Ga', 'Queen', 'The Works'],
  ['Video Killed the Radio Star', 'The Buggles', 'The Age of Plastic'],
  ['Purple Rain', 'Prince', 'Purple Rain'],
  ['Android Dreams', 'Some Band', 'Electric Sheep'],
  ['Hello', 'Adele', '25'],
  ['Hey Jude', 'The Beatles', 'Hey Jude'],
];

const docs: SearchDoc[] = SONGS.map(([title, artist, album], i) => ({ id: `s${i}`, kind: 'song', fields: [title, artist, album] }));
const idOf = (title: string) => `s${SONGS.findIndex((s) => s[0] === title)}`;

describe('normalize', () => {
  test('folds Latin accents and case, splits on punctuation', () => {
    expect(normalize('Déjà Vu')).toBe('deja vu');
    expect(normalize('Beyoncé')).toBe('beyonce');
    expect(normalize('Mañana!')).toBe('manana');
    expect(normalize("  B'Day -- (Deluxe)  ")).toBe('b day deluxe');
    expect(normalize('AC/DC')).toBe('ac dc');
    expect(normalize('Sigur Rós')).toBe('sigur ros');
  });

  test('NFKC compatibility forms', () => {
    expect(normalize('ＡＢＣ１２３')).toBe('abc123');
    expect(normalize('ﬁre')).toBe('fire');
  });

  test('keeps marks on non-Latin scripts', () => {
    expect(normalize('हिन्दी')).toBe('हिन्दी');
    expect(normalize('ガンダム')).toBe('ガンダム');
    expect(normalize('Ελλάδα')).toBe('ελλάδα');
  });

  test('per-code-point case folding does not expand ß', () => {
    expect(normalize('Straße')).toBe('straße');
  });

  test('empty and symbol-only input', () => {
    expect(normalize('')).toBe('');
    expect(normalize('!!! ???')).toBe('');
  });
});

describe('terms', () => {
  test('distinct normalized terms', () => {
    expect(terms('Pink  pink FLOYD')).toEqual(['pink', 'floyd']);
  });
  test('bounds', () => {
    expect(terms('')).toEqual([]);
    expect(terms('a b c d e f g h')).toHaveLength(8);
    expect(terms('a b c d e f g h i')).toEqual([]);
    expect(terms('x'.repeat(64))).toHaveLength(1);
    expect(terms('x'.repeat(65))).toEqual([]);
    expect(terms('a '.repeat(300))).toEqual([]); // > 512 UTF-16 units
  });
});

describe('prior-art example queries', () => {
  const index = new FuzzyIndex(docs);

  test('rdhd → Radiohead', () => {
    const hits = index.findHits('rdhd');
    expect(hits.length).toBe(3);
    for (const h of hits) expect(SONGS[Number(h.id.slice(1))][1]).toBe('Radiohead');
    expect(hits[0].tier).toBe(2);
  });

  test('prnd andrd → Paranoid Android', () => {
    expect(index.find('prnd andrd')[0]).toBe(idOf('Paranoid Android'));
  });

  test('radiactive → Radioactive (typo)', () => {
    const hits = index.findHits('radiactive');
    expect(hits[0].id).toBe(idOf('Radioactive'));
    expect(hits[0].tier).toBe(1);
  });

  test('pf → Pink Floyd (initials)', () => {
    const ids = index.find('pf');
    expect(ids.length).toBe(2);
    for (const id of ids) expect(SONGS[Number(id.slice(1))][1]).toBe('Pink Floyd');
  });

  test('beyonce deja → Beyoncé – Déjà Vu', () => {
    const hits = index.findHits('beyonce deja');
    expect(hits[0].id).toBe(idOf('Déjà Vu'));
    expect(hits[0].tier).toBe(0);
    expect(hits).toHaveLength(1);
  });
});

describe('matching rules', () => {
  const index = new FuzzyIndex(docs);

  test('terms can appear in any order across fields, but all in one document', () => {
    expect(index.find('computer karma')[0]).toBe(idOf('Karma Police'));
    expect(index.find('floyd money')).toEqual([idOf('Money')]);
    expect(index.find('money radiohead')).toEqual([]);
  });

  test('tiers: exact substring before typo before abbreviation', () => {
    const idx = new FuzzyIndex([
      { id: 'abbr', fields: ['Rock And Dance In Old Halls'] },
      { id: 'typo', fields: ['Raido'] },
      { id: 'exact', fields: ['Radio'] },
    ]);
    // "radio" is exact in one, 1 edit (transposition) in another, subsequence-only in the third.
    const hits = idx.findHits('radio');
    expect(hits.map((h) => h.id)).toEqual(['exact', 'typo', 'abbr']);
    expect(hits.map((h) => h.tier)).toEqual([0, 1, 2]);
  });

  test('two-letter queries match literally or as initials, never as typos', () => {
    const idx = new FuzzyIndex([
      { id: 'initials', fields: ['Pink Floyd'] },
      { id: 'inside', fields: ['Upfront'] },
      { id: 'scattered', fields: ['Pacific'] },
    ]);
    expect(idx.find('pf')).toEqual(['inside', 'initials']);
  });

  test('three-letter terms get no spelling correction', () => {
    const idx = new FuzzyIndex([{ id: 'a', fields: ['Cat'] }]);
    expect(idx.find('cut')).toEqual([]);
    expect(idx.find('cats')).toEqual(['a']); // 4 code points: 1 edit allowed
  });

  test('two edits allowed from eight code points', () => {
    const idx = new FuzzyIndex([{ id: 'a', fields: ['Paranoid'] }]);
    expect(idx.find('parenoud')).toEqual(['a']);
    const short = new FuzzyIndex([{ id: 'b', fields: ['Police'] }]);
    expect(short.find('pulicu')).toEqual([]);
  });

  test('title field gets a bonus, ties keep catalog order', () => {
    const idx = new FuzzyIndex([
      { id: 'artist-match', fields: ['Something', 'Hello'] },
      { id: 'title-match', fields: ['Hello', 'Someone'] },
      { id: 'title-match-2', fields: ['Hello', 'Other'] },
    ]);
    expect(idx.find('hello')).toEqual(['title-match', 'title-match-2', 'artist-match']);
  });

  test('limit and empty queries', () => {
    expect(index.find('radiohead', 2)).toHaveLength(2);
    expect(index.find('radiohead', 0)).toEqual([]);
    expect(index.find('')).toEqual([]);
    expect(index.find('   ')).toEqual([]);
  });

  test('repeated queries hit the cache and return equal results', () => {
    const a = index.find('rdhd');
    const b = index.find('RDHD');
    expect(b).toEqual(a);
    b.push('mutated');
    expect(index.find('rdhd')).toEqual(a);
  });

  test('the same normalized query remains independent across indexes and facets', () => {
    const oldAccount = new FuzzyIndex([{ id: 'old-song', kind: 'song', fields: ['Björk Jóga'] }]);
    const newAccount = new FuzzyIndex([{ id: 'new-artist', kind: 'artist', fields: ['Björk Jóga'] }]);
    for (const query of ['bjork joga', 'Björk Jóga', 'BJORK JOGA']) {
      expect(oldAccount.find(query, { kinds: ['song'] })).toEqual(['old-song']);
      expect(newAccount.find(query, { kinds: ['artist'] })).toEqual(['new-artist']);
      expect(newAccount.find(query, { kinds: ['song'] })).toEqual([]);
    }
    clearFuzzyQueryCache();
    const afterClear = new FuzzyIndex([{ id: 'fresh-song', kind: 'song', fields: ['Björk Jóga'] }]);
    expect(afterClear.find('bjork joga')).toEqual(['fresh-song']);
  });

  test('cache holds the most recent requests without changing results', () => {
    const idx = new FuzzyIndex(docs);
    const first = idx.find('prnd andrd');
    for (let i = 0; i < 40; i++) idx.find(`query${i}`);
    expect(idx.find('prnd andrd')).toEqual(first);
  });

  test('kinds and id facets restrict documents before matching', () => {
    const idx = new FuzzyIndex([
      { id: 'song1', kind: 'song', fields: ['Radiohead Tribute', 'X', 'Y'] },
      { id: 'artist1', kind: 'artist', fields: ['Radiohead'] },
      { id: 'album1', kind: 'album', fields: ['Radiohead Live', 'Radiohead'] },
    ]);
    expect(idx.find('radiohead', { kinds: ['artist'] })).toEqual(['artist1']);
    expect(idx.find('radiohead', { ids: new Set(['song1', 'album1']) }).sort()).toEqual(['album1', 'song1']);
    const perKind = idx.findHits('radiohead', { perKind: true, limit: 1 });
    expect(perKind.map((h) => h.kind).sort()).toEqual(['album', 'artist', 'song']);
  });

  test('accent-insensitive and code-point based', () => {
    const idx = new FuzzyIndex([{ id: 'sigur', fields: ['Hoppípolla', 'Sigur Rós'] }]);
    expect(idx.find('hoppipolla')).toEqual(['sigur']);
    expect(idx.find('sigur ros')).toEqual(['sigur']);
  });

  test('fields longer than 2048 code points skip subsequence matching', () => {
    const long = 'a'.repeat(1500) + ' ' + 'z'.repeat(1500);
    const idx = new FuzzyIndex([{ id: 'long', fields: [long] }]);
    expect(idx.find('az')).toEqual([]);
    const ok = new FuzzyIndex([{ id: 'ok', fields: ['a'.repeat(100) + ' ' + 'z'.repeat(100)] }]);
    expect(ok.find('az')).toEqual(['ok']);
  });
});

/** Full-matrix restricted OSA distance (reference). */
function osa(a: Int32Array, b: Int32Array): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

describe('boundedDistance', () => {
  test('matches a full-matrix OSA on 12,000 seeded comparisons at three thresholds', () => {
    let s = 12345;
    const rand = () => {
      s = (Math.imul(s, 1103515245) + 12345) >>> 0;
      return s / 2 ** 32;
    };
    const word = () => {
      const n = 1 + Math.floor(rand() * 9);
      const alphabet = 'abcde';
      let w = '';
      for (let i = 0; i < n; i++) w += alphabet[Math.floor(rand() * alphabet.length)];
      return w;
    };
    for (let k = 0; k < 4000; k++) {
      const a = codePoints(word());
      const b = codePoints(word());
      const full = osa(a, b);
      for (const bound of [0, 1, 2]) expect(boundedDistance(a, b, bound)).toBe(full <= bound ? full : bound + 1);
    }
  });

  test('adjacent transposition costs one edit', () => {
    expect(boundedDistance(codePoints('radio'), codePoints('raido'), 1)).toBe(1);
    expect(boundedDistance(codePoints('abc'), codePoints('xyz'), 2)).toBe(3);
  });
});

describe('searchCatalog', () => {
  const index = buildCatalogIndex({
    songs: SONGS.map(([title, artist, album], i) => ({ id: `s${i}`, title, artist, album })),
    albums: [
      { id: 'al1', name: 'OK Computer', artist: 'Radiohead' },
      { id: 'al2', name: 'Night Visions', artist: 'Imagine Dragons' },
    ],
    artists: [
      { id: 'ar1', name: 'Radiohead' },
      { id: 'ar2', name: 'Pink Floyd' },
    ],
    playlists: [{ id: 'p1', name: 'Radio favourites', owner: 'me' }],
  });

  test('exact substring hits first, grouped by kind', () => {
    const r = searchCatalog(index, 'radiohead');
    expect(r.mode).toBe('exact');
    expect(r.artists).toEqual(['ar1']);
    expect(r.albums).toEqual(['al1']);
    expect(r.songs).toHaveLength(3);
  });

  test('exact ranks whole-word prefix matches above partial and inner matches', () => {
    const r = searchCatalog(index, 'radio');
    expect(r.mode).toBe('exact');
    expect(r.songs.slice(0, 2)).toEqual([idOf('Radio Ga Ga'), idOf('Radioactive')]);
    expect(r.songs).toContain(idOf('Video Killed the Radio Star'));
    expect(r.playlists).toEqual(['p1']);
  });

  test('fuzzy fallback only when exact finds nothing', () => {
    const r = searchCatalog(index, 'rdhd');
    expect(r.mode).toBe('fuzzy');
    expect(r.artists).toEqual(['ar1']);
    expect(r.hits.every((h) => h.tier === 2)).toBe(true);
    // Exact matches exist for "pink", so fuzzy initials never run.
    expect(searchCatalog(index, 'pink').mode).toBe('exact');
  });

  test('nothing matches → none', () => {
    const r = searchCatalog(index, 'zzzzqqq');
    expect(r).toMatchObject({ mode: 'none', songs: [], albums: [], artists: [], playlists: [] });
  });

  test('kinds restriction', () => {
    const r = searchCatalog(index, 'radiohead', { kinds: ['artist'] });
    expect(r.songs).toEqual([]);
    expect(r.artists).toEqual(['ar1']);
  });
});

describe('W11 kind filtering before top-K', () => {
  // Same-ranked songs precede the other kinds, reproducing the screen adapter's old 4x over-fetch bug.
  const index = buildCatalogIndex({
    songs: Array.from({ length: 401 }, (_, i) => ({ id: `song-${i}`, title: 'Radiohead' })),
    albums: [{ id: 'album', name: 'Radiohead' }],
    artists: [{ id: 'artist', name: 'Radiohead' }],
  });

  test.each(['radiohead', 'rdhd', 'radiahead'])('%s: 401 matching songs cannot hide a kind-filtered album or artist', (query) => {
    // A global 400-result cap hides both, even though each matches the query.
    expect(index.findHits(query, { limit: 400 }).every((h) => h.kind === 'song')).toBe(true);
    expect(index.find(query, { kinds: ['album'], limit: 1 })).toEqual(['album']);
    expect(index.find(query, { kinds: ['artist'], limit: 1 })).toEqual(['artist']);
    expect(index.exactHits('radiohead', { kinds: ['album'], limit: 1 }).map((h) => h.id)).toEqual(['album']);
    expect(index.exactHits('radiohead', { kinds: ['artist'], limit: 1 }).map((h) => h.id)).toEqual(['artist']);
    const grouped = index.findHits(query, { perKind: true, limit: 1 });
    expect(grouped.map((h) => h.id)).toEqual(['song-0', 'album', 'artist']);
    // A warmed global cache must not contaminate kind-specific/per-kind results.
    expect(index.find(query, { kinds: ['album'], limit: 1 })).toEqual(['album']);
  });

  test.each(['radiohead', 'rdhd', 'radiahead'])('%s: grouped and tabbed catalog queries have independent kind caps', (query) => {
    const results = searchCatalog(index, query, { limitPerKind: 100 });
    expect(results.songs).toHaveLength(100);
    expect(results.albums).toEqual(['album']);
    expect(results.artists).toEqual(['artist']);
    expect(searchCatalog(index, query, { kinds: ['album'], limitPerKind: 1 }).albums).toEqual(['album']);
    expect(searchCatalog(index, query, { kinds: ['artist'], limitPerKind: 1 }).artists).toEqual(['artist']);
  });

  test('id facets and empty kinds also run before limiting and do not pollute the cache', () => {
    expect(index.find('rdhd', { perKind: true, limit: 1, ids: new Set(['song-400', 'album']) }))
      .toEqual(['song-400', 'album']);
    expect(index.find('rdhd', { kinds: [] })).toEqual([]);
    expect(index.find('rdhd', { kinds: ['artist'], limit: 1 })).toEqual(['artist']);
  });
});

describe('fuzzy scoring matches a brute-force reference', () => {
  // Reference: every field gets the substring test, the subsequence DP and the typo test against
  // every word, with no character mask, typo postings or shared memo. The index must return exactly
  // the same hits (ids, tiers, scores and order).
  const EXACT = 10_000, TYPO = 5_000, NONE = -1_000_000;
  function fieldScore(term: string, text: string): number {
    const points = codePoints(term);
    const allowed = points.length >= 8 ? 2 : points.length >= 4 ? 1 : 0;
    const at = text.indexOf(term);
    let score = at >= 0 ? EXACT + (text === term ? 900 : at === 0 ? 700 : text.charCodeAt(at - 1) === 32 ? 500 : 200) : NONE;
    const fp = codePoints(text);
    if (score === NONE && points.length >= 2 && fp.length <= 2048) {
      const boundaries = Uint8Array.from(fp, (_, i) => (i === 0 || fp[i - 1] === 32 ? 1 : 0));
      score = subsequenceScore(points, fp, boundaries);
    }
    if (allowed > 0 && score < TYPO) {
      for (const word of text === '' ? [] : text.split(' ')) {
        const d = boundedDistance(points, codePoints(word), allowed);
        if (d <= allowed) score = Math.max(score, TYPO + (3 - d) * 100);
      }
    }
    return score;
  }
  const normalized = new Map<SearchDoc, string[]>();
  const normalizedFields = (doc: SearchDoc) => {
    let texts = normalized.get(doc);
    if (!texts) normalized.set(doc, (texts = doc.fields.map(normalize)));
    return texts;
  };
  function reference(docs: readonly SearchDoc[], query: string, kinds: readonly SearchKind[], limit: number): [string, number, number][] {
    const T = terms(query);
    if (T.length === 0) return [];
    const ranked: { id: string; kind: SearchKind; position: number; tier: number; score: number }[] = [];
    const known = new Map<string, number>();
    const scoreOf = (term: string, text: string) => {
      const key = `${term}\u0000${text}`;
      let v = known.get(key);
      if (v === undefined) known.set(key, (v = fieldScore(term, text)));
      return v;
    };
    docs.forEach((doc, position) => {
      if (!kinds.includes(doc.kind ?? 'song')) return;
      const texts = normalizedFields(doc);
      let total = 0;
      let tier = 0;
      for (const term of T) {
        let best = NONE;
        texts.forEach((text, k) => {
          const v = scoreOf(term, text);
          if (v !== NONE) best = Math.max(best, v + (k === 0 ? 30 : 0));
        });
        if (best === NONE) return;
        tier = Math.max(tier, best >= EXACT ? 0 : best >= TYPO ? 1 : 2);
        total += best;
      }
      ranked.push({ id: doc.id, kind: doc.kind ?? 'song', position, tier, score: total });
    });
    const order = (a: (typeof ranked)[number], b: (typeof ranked)[number]) => a.tier - b.tier || b.score - a.score || a.position - b.position;
    const out = SEARCH_KINDS.flatMap((k) => ranked.filter((r) => r.kind === k).sort(order).slice(0, limit)).sort(order);
    return out.map((r) => [r.id, r.tier, r.score]);
  }

  // Seeded catalog mixing ASCII, accented Latin, Greek, Japanese, Chinese and Korean words.
  let state = 7;
  const rand = (n: number) => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return (state >>> 8) % n;
  };
  const WORDS = ['radiohead', 'paranoid', 'android', 'karma', 'police', 'pink', 'floyd', 'money', 'déjà', 'vu', 'beyoncé', 'café', 'señorita',
    'straße', 'sigur', 'rós', 'ελλάδα', '夜に駆ける', 'さくらんぼ', 'ロビンソン', '紅蓮華', '月亮代表我的心', '晴天', '봄날', '사랑했나봐', '밤편지', 'live', 'remix', '2024', 'ab'];
  const phrase = (n: number) => Array.from({ length: 1 + rand(n) }, () => WORDS[rand(WORDS.length)]).join(rand(4) === 0 ? ' - ' : ' ');
  const kindsOf: SearchKind[] = ['song', 'song', 'song', 'album', 'artist', 'playlist'];
  const docs: SearchDoc[] = Array.from({ length: 1200 }, (_, i) => {
    const kind = kindsOf[rand(kindsOf.length)];
    const fields = kind === 'artist' ? [phrase(2)] : kind === 'song' ? [phrase(4), phrase(2), phrase(3)] : [phrase(3), phrase(2)];
    return { id: `d${i}`, kind, fields };
  });
  const mutate = (w: string) => {
    const cs = [...w];
    const i = rand(cs.length);
    const op = rand(4);
    if (op === 0) cs[i] = 'xyzé봄夜'[rand(6)];
    else if (op === 1 && cs.length > 1) cs.splice(i, 1);
    else if (op === 2) cs.splice(i, 0, 'qa사'[rand(3)]);
    else if (i + 1 < cs.length) [cs[i], cs[i + 1]] = [cs[i + 1], cs[i]];
    return cs.join('');
  };
  const queries = ['radoihed', 'flyod pinkk', 'paranod andriod', 'zzzzqx', '夜に駆けル', 'さくらんぼう', '사랑했나', 'cafe del', 'senorita', 'strasse', 'ελλαδα',
    'pf', 'rdhd', 'ab', 'ra', 'tic', 'beyonce deja', '봄낡', '晴夭', 'remxi 2024'];
  for (let i = 0; i < 40; i++) {
    const w = WORDS[rand(WORDS.length)];
    queries.push(rand(3) === 0 ? `${mutate(w)} ${WORDS[rand(WORDS.length)]}` : rand(2) ? mutate(mutate(w)) : mutate(w));
  }
  const ALL_KINDS: SearchKind[] = ['song', 'album', 'artist', 'playlist'];
  const index = new FuzzyIndex(docs);
  const packed = index.pack();
  const restored = FuzzyIndex.unpack(packed.metadata, packed.vectors)!;
  const shards = [0, 400, 800].map((offset) => ({ offset, idx: new FuzzyIndex(docs.slice(offset, offset + 400)) }));
  const view = (hits: SearchHit[]) => hits.map((h): [string, number, number] => [h.id, h.tier, h.score]);

  test('single, restored and memo-sharing sharded indexes all equal the reference', () => {
    let nonEmpty = 0;
    for (const query of queries) {
      for (const kinds of [ALL_KINDS, ['album', 'artist'] as SearchKind[]]) {
        clearFuzzyQueryCache();
        const expected = reference(docs, query, kinds, 40);
        if (expected.length > 0) nonEmpty++;
        expect(view(index.findHits(query, { kinds, perKind: true, limit: 40 }))).toEqual(expected);
        expect(view(restored.findHits(query, { kinds, perKind: true, limit: 40 }))).toEqual(expected);
        const memo = new FuzzyQueryMemo();
        const merged = shards
          .flatMap(({ offset, idx }) => idx.findHits(query, { kinds, perKind: true, limit: 40, memo }).map((h) => ({ ...h, position: h.position + offset })))
          .sort((a, b) => a.tier - b.tier || b.score - a.score || a.position - b.position);
        const perKind = new Map<string, number>();
        const kept = merged.filter((h) => (perKind.set(h.kind, (perKind.get(h.kind) ?? 0) + 1).get(h.kind)! <= 40));
        expect(view(kept)).toEqual(expected);
      }
    }
    expect(nonEmpty).toBeGreaterThan(50);
  }, 60_000);

  test('a memo from an older intern generation is ignored, never misread', () => {
    for (const query of queries.slice(0, 30)) {
      const expected = reference(docs, query, ALL_KINDS, 40);
      const memo = new FuzzyQueryMemo();
      const lists = shards.map(({ offset, idx }, i) => {
        // Reset the process-wide intern tables between shards of one query.
        if (i === 1) clearFuzzyQueryCache();
        return idx.findHits(query, { kinds: ALL_KINDS, perKind: true, limit: 60 + i, memo }).map((h) => ({ ...h, position: h.position + offset }));
      });
      const merged = lists.flat().sort((a, b) => a.tier - b.tier || b.score - a.score || a.position - b.position);
      const perKind = new Map<string, number>();
      const kept = merged.filter((h) => (perKind.set(h.kind, (perKind.get(h.kind) ?? 0) + 1).get(h.kind)! <= 40));
      expect(view(kept)).toEqual(expected);
    }
  }, 60_000);

  test('id facets equal the reference over the same documents', () => {
    const ids = new Set(docs.filter((_, i) => i % 3 === 0).map((d) => d.id));
    const subset = docs.filter((d) => ids.has(d.id));
    for (const query of queries.slice(0, 40)) {
      const expected = reference(subset, query, ALL_KINDS, 25).map(([id, tier, score]) => [id, tier, score]);
      expect(view(index.findHits(query, { perKind: true, limit: 25, ids }))).toEqual(expected as [string, number, number][]);
    }
  }, 60_000);
});
