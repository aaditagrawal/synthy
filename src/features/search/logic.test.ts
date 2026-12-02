import { describe, expect, test } from 'bun:test';

import {
  bucketsEmpty,
  emptyBuckets,
  kindsForFilter,
  mergeById,
  recentSubtitle,
  runSearch,
  groupHitIds,
  mergeBuckets,
  toResultItems,
  type Buckets,
  type SearchDeps,
} from './logic';

type Item = { id: string };
type B = Buckets<Item, Item, Item, Item>;

describe('recent searches', () => {
  test('subtitles follow the design copy', () => {
    expect(recentSubtitle('artist', 'ignored')).toBe('Artist');
    expect(recentSubtitle('song', 'Night Ferry')).toBe('Song · Night Ferry');
    expect(recentSubtitle('song', '  ')).toBe('Song');
    expect(recentSubtitle('album', 'Pale Harbor')).toBe('Album · Pale Harbor');
    expect(recentSubtitle('playlist', null, 'mav')).toBe('Playlist · mav');
  });
});

describe('grouping', () => {
  const b: B = {
    songs: Array.from({ length: 10 }, (_, i) => ({ id: `s${i}` })),
    albums: [{ id: 'al1' }],
    artists: [],
    playlists: [{ id: 'p1' }],
  };

  test('All groups by kind with headers and caps, skipping empty kinds', () => {
    const items = toResultItems(b, 'all');
    expect(items.filter((i) => i.type === 'header').map((i) => (i.type === 'header' ? i.title : ''))).toEqual([
      'Songs',
      'Albums',
      'Playlists',
    ]);
    expect(items.filter((i) => i.type === 'song')).toHaveLength(6);
    const header = items[0];
    expect(header.type === 'header' && header.count).toBe(10);
  });

  test('a chip yields a flat list of one kind', () => {
    const items = toResultItems(b, 'songs');
    expect(items).toHaveLength(10);
    expect(items.every((i) => i.type === 'song')).toBe(true);
    expect(toResultItems(b, 'artists')).toHaveLength(0);
  });

  test('kindsForFilter', () => {
    expect(kindsForFilter('all')).toHaveLength(4);
    expect(kindsForFilter('albums')).toEqual(['album']);
  });

  test('mergeById keeps order and drops duplicates', () => {
    expect(mergeById([{ id: 'a' }, { id: 'b' }], [{ id: 'b' }, { id: 'c' }]).map((x) => x.id)).toEqual(['a', 'b', 'c']);
  });

  test('groupHitIds keeps rank order per kind', () => {
    expect(
      groupHitIds([
        { id: '1', kind: 'song' },
        { id: '2', kind: 'artist' },
        { id: '3', kind: 'song' },
        { id: 'a:b', kind: 'album' },
      ]),
    ).toEqual({ song: ['1', '3'], artist: ['2'], album: ['a:b'], playlist: [] });
  });
});

describe('runSearch pipeline', () => {
  const hit = (id: string): B => ({ ...emptyBuckets(), songs: [{ id }] });

  function deps(over: Partial<SearchDeps<Item, Item, Item, Item>>): SearchDeps<Item, Item, Item, Item> & { calls: string[] } {
    const calls: string[] = [];
    return {
      calls,
      librarySynced: true,
      local: async () => {
        calls.push('local');
        return emptyBuckets();
      },
      fuzzy: async () => {
        calls.push('fuzzy');
        return hit('fz');
      },
      server: async () => {
        calls.push('server');
        return hit('srv');
      },
      ...over,
    };
  }

  test('empty query does nothing', async () => {
    const d = deps({});
    const r = await runSearch('   ', 'all', d);
    expect(r.source).toBe('none');
    expect(d.calls).toEqual([]);
  });

  test('exact local hits skip the fuzzy fallback', async () => {
    const d = deps({ local: async () => hit('loc') });
    const r = await runSearch('star', 'all', d);
    expect(r.source).toBe('local');
    expect(r.buckets.songs[0].id).toBe('loc');
  });

  test('fuzzy runs only when exact search finds nothing', async () => {
    const d = deps({});
    const r = await runSearch('rdhd', 'all', d);
    expect(d.calls).toEqual(['local', 'fuzzy']);
    expect(r.source).toBe('fuzzy');
  });

  test('fuzzy results outside the chip kinds do not count', async () => {
    const d = deps({});
    const r = await runSearch('rdhd', 'artists', d);
    expect(r.source).toBe('local');
    expect(bucketsEmpty(r.buckets)).toBe(true);
  });

  test('unsynced library uses the server for queries of 2+ chars', async () => {
    const d = deps({ librarySynced: false });
    expect((await runSearch('ab', 'all', d)).source).toBe('server');
    expect((await runSearch('a', 'all', d)).source).toBe('fuzzy');
    expect(d.calls).toEqual(['local', 'server', 'local', 'fuzzy']);
  });

  test('unsynced: server rows lead, locally known rows follow without duplicates', async () => {
    const d = deps({
      librarySynced: false,
      local: async () => ({ ...emptyBuckets(), songs: [{ id: 'srv' }, { id: 'loc' }] }),
    });
    const r = await runSearch('ab', 'songs', d);
    expect(r.buckets.songs.map((x) => x.id)).toEqual(['srv', 'loc']);
  });

  test('a failing server keeps local results and reports the error (W12)', async () => {
    const boom = new Error('server down');
    const d = deps({
      librarySynced: false,
      local: async () => hit('loc'),
      server: async () => {
        throw boom;
      },
    });
    const r = await runSearch('ab', 'all', d);
    expect(r.source).toBe('local');
    expect(r.buckets.songs[0].id).toBe('loc');
    expect(r.error).toBe(boom);
  });

  test('a failing database still tries the server and fuzzy paths', async () => {
    const boom = new Error('db');
    const failing = deps({
      local: async () => {
        throw boom;
      },
      fuzzy: async () => null,
    });
    const r = await runSearch('ab', 'all', failing);
    expect(r.error).toBe(boom);
    expect(bucketsEmpty(r.buckets)).toBe(true);
    const viaServer = await runSearch('ab', 'all', { ...failing, librarySynced: false });
    expect(viaServer.source).toBe('server');
    expect(viaServer.error).toBeUndefined();
  });

  test('an aborted search rejects instead of reporting stale results', async () => {
    const ctrl = new AbortController();
    const d = deps({
      librarySynced: false,
      server: async () => {
        ctrl.abort();
        throw new Error('aborted');
      },
    });
    await expect(runSearch('ab', 'all', d, { signal: ctrl.signal })).rejects.toBeDefined();
  });

  test('hasMore when a requested kind fills its page, so hit 101 is reachable by paging', async () => {
    const many = Array.from({ length: 100 }, (_, i) => ({ id: `s${i}` }));
    const d = deps({ local: async (_q, _k, limit) => ({ ...emptyBuckets(), songs: many.slice(0, limit) }) });
    expect((await runSearch('ab', 'songs', d)).hasMore).toBe(true);
    expect((await runSearch('ab', 'songs', d, { limit: 200 })).hasMore).toBe(false);
  });

  test('mergeBuckets', () => {
    const a: B = { ...emptyBuckets(), albums: [{ id: '1' }] };
    const b: B = { ...emptyBuckets(), albums: [{ id: '1' }, { id: '2' }] };
    expect(mergeBuckets(a, b).albums.map((x) => x.id)).toEqual(['1', '2']);
  });
});

describe('fuzzy kind facets (parity W11)', () => {
  test('401 matching songs cannot hide a matching album or artist', async () => {
    const { FuzzyIndex } = await import('@/search/fuzzy');
    const docs = [
      ...Array.from({ length: 401 }, (_, i) => ({ id: `s${i}`, kind: 'song' as const, fields: [`Lanternfly ${i}`, 'Someone', 'Elsewhere'] })),
      { id: 'al1', kind: 'album' as const, fields: ['Lanternfly', 'Someone'] },
      { id: 'ar1', kind: 'artist' as const, fields: ['Lanternfly Choir'] },
    ];
    const idx = new FuzzyIndex(docs);
    // The options fuzzyCatalog passes: kind facet + per-kind limit inside the index.
    const albums = groupHitIds(idx.findHits('lantrnfly', { kinds: ['album'], perKind: true, limit: 100 }));
    expect(albums.album).toEqual(['al1']);
    const all = groupHitIds(idx.findHits('lantrnfly', { kinds: ['song', 'album', 'artist', 'playlist'], perKind: true, limit: 25 }));
    expect(all.song).toHaveLength(25);
    expect(all.album).toEqual(['al1']);
    expect(all.artist).toEqual(['ar1']);
  });
});
