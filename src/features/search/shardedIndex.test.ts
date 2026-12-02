import { describe, expect, test } from 'bun:test';

import { FuzzyIndex, type SearchDoc, type SearchKind } from '@/search/fuzzy';

import { buildShards, mergeShardHits, searchShards, warmShards } from './shardedIndex';

// Invented catalog: a small vocabulary so many documents tie on score and typos have neighbours.
const WORDS = ['amber', 'harbor', 'lantern', 'velvet', 'meadow', 'orbit', 'paper', 'river', 'silver', 'echo', 'north', 'quiet'];
function catalog(n: number): SearchDoc[] {
  const kinds: SearchKind[] = ['song', 'song', 'song', 'album', 'artist', 'playlist'];
  return Array.from({ length: n }, (_, i) => {
    const a = WORDS[i % WORDS.length];
    const b = WORDS[(i * 7 + 3) % WORDS.length];
    const c = WORDS[(i * 5 + 1) % WORDS.length];
    const kind = kinds[i % kinds.length];
    const fields = kind === 'artist' ? [`${a} ${b}`] : kind === 'song' ? [`${a} ${b}`, `${c} band`, `${b} sessions`] : [`${b} ${a}`, `${c}`];
    return { id: `${kind}-${i}`, kind, fields };
  });
}

const noYield = { yieldToHost: async () => undefined };
const QUERIES = ['ambr', 'harbr lantrn', 'velvet', 'mdw', 'silvr echo', 'orbt papr', 'qiet', 'nrth rvr', 'zzzz'];
const KIND_SETS: SearchKind[][] = [['song', 'album', 'artist', 'playlist'], ['album'], ['artist', 'playlist'], ['song']];

describe('sharded fuzzy index (PERF-01)', () => {
  const docs = catalog(437);
  const single = new FuzzyIndex(docs);

  test('returns exactly the single-index hits for every query, kind set and shard size', async () => {
    for (const shardSize of [1, 7, 50, 1000]) {
      const shards = await buildShards(docs, { shardSize, ...noYield });
      expect(shards.length).toBe(Math.ceil(docs.length / shardSize));
      for (const q of QUERIES)
        for (const kinds of KIND_SETS)
          for (const limit of [1, 5, 40]) {
            const expected = single.findHits(q, { kinds, perKind: true, limit }).map((h) => [h.id, h.position, h.tier, h.score]);
            const got = (await searchShards(shards, q, { kinds, limit }, noYield)).map((h) => [h.id, h.position, h.tier, h.score]);
            expect(got).toEqual(expected);
          }
    }
  });

  test('reuses shards whose text is unchanged and rebuilds only changed ones', async () => {
    const first = await buildShards(docs, { shardSize: 100, ...noYield });
    const same = await buildShards(
      docs.map((d) => ({ ...d, fields: [...d.fields] })),
      { shardSize: 100, previous: first, ...noYield },
    );
    expect(same.every((s, i) => s === first[i])).toBe(true);

    const renamed = docs.map((d, i) => (i === 250 ? { ...d, fields: ['brand new name', ...d.fields.slice(1)] } : d));
    const next = await buildShards(renamed, { shardSize: 100, previous: first, ...noYield });
    expect(next.map((s, i) => s === first[i])).toEqual([true, true, false, true, true]);
    expect((await searchShards(next, 'brand nwe', { kinds: ['song', 'album', 'artist', 'playlist'], limit: 5 }, noYield))[0]?.id).toBe(docs[250].id);
  });

  test('an inserted document shifts later shards, which are rebuilt', async () => {
    const first = await buildShards(docs, { shardSize: 100, ...noYield });
    const inserted = [...docs.slice(0, 150), { id: 'song-new', kind: 'song' as const, fields: ['amber harbor', 'x', 'y'] }, ...docs.slice(150)];
    const next = await buildShards(inserted, { shardSize: 100, previous: first, ...noYield });
    expect(next[0]).toBe(first[0]);
    expect(next.slice(1).some((s, i) => s === first[i + 1])).toBe(false);
  });

  test('yields once the time budget is spent', async () => {
    let clock = 0;
    let yields = 0;
    await buildShards(docs, {
      shardSize: 50,
      budgetMs: 6,
      now: () => (clock += 4),
      yieldToHost: async () => {
        yields++;
      },
    });
    // 9 shards, 4 ms per check against a 6 ms budget: a yield at least every other shard.
    expect(yields).toBeGreaterThanOrEqual(4);
  });

  test('abort stops building and searching between shards', async () => {
    const ctrl = new AbortController();
    let steps = 0;
    const stopAfterTwo = {
      signal: ctrl.signal,
      budgetMs: 0,
      yieldToHost: async () => {
        if (++steps === 2) ctrl.abort();
      },
    };
    await expect(buildShards(docs, { shardSize: 50, ...stopAfterTwo })).rejects.toMatchObject({ name: 'AbortError' });

    const shards = await buildShards(docs, { shardSize: 50, ...noYield });
    const late = new AbortController();
    late.abort();
    await expect(searchShards(shards, 'ambr', { kinds: ['song'], limit: 5 }, { signal: late.signal, ...noYield })).rejects.toMatchObject({
      name: 'AbortError',
    });
  });

  test('warming builds dictionaries without changing results', async () => {
    const shards = await buildShards(docs, { shardSize: 60, ...noYield });
    await warmShards(shards, noYield);
    const expected = single.findHits('lantrn', { kinds: ['song', 'album'], perKind: true, limit: 10 }).map((h) => h.id);
    expect((await searchShards(shards, 'lantrn', { kinds: ['song', 'album'], limit: 10 }, noYield)).map((h) => h.id)).toEqual(expected);
  });

  test('merge keeps the best `limit` per kind in rank order', () => {
    const hit = (id: string, kind: SearchKind, position: number, tier: 0 | 1 | 2, score: number) => ({ id, kind, position, tier, score });
    const merged = mergeShardHits(
      [
        [hit('s1', 'song', 0, 1, 50), hit('a1', 'album', 1, 0, 10)],
        [hit('s2', 'song', 10, 0, 5), hit('s3', 'song', 11, 1, 50)],
      ],
      2,
    );
    expect(merged.map((h) => h.id)).toEqual(['a1', 's2', 's1']);
  });
});
