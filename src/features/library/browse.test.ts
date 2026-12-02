import { describe, expect, test } from 'bun:test';

import type { AlbumRow, ArtistRow, PlaylistRow } from '@/db/types';

import {
  albumPage,
  browseAlbumSubtitle,
  browseEmptyBody,
  browsePage,
  chunkRows,
  BROWSE_DEFS,
  BROWSE_KINDS,
  decadesFrom,
  mergeUnique,
  parseBrowseKind,
  parseYearRange,
  yearRangeQuery,
  yearRangeTitle,
  TRENDING_LIMIT,
  uniqueById,
  type AlbumQuery,
  type BrowseSources,
} from './browse';

function album(id: string, extra: Partial<AlbumRow> = {}): AlbumRow {
  return { id, name: id, playCount: 0, playedAt: null, ...extra } as AlbumRow;
}

/** In-memory sources that behave like the SQLite repos (ordered windows). */
function sources(data: { history?: AlbumRow[]; albums?: AlbumRow[]; seeded?: AlbumRow[] }) {
  const calls: { fn: string; args: unknown }[] = [];
  const all = data.albums ?? [];
  const src: BrowseSources = {
    async trendingAlbums(days, limit) {
      calls.push({ fn: 'trending', args: { days, limit } });
      return (data.history ?? []).slice(0, limit);
    },
    async historyAlbums(limit) {
      calls.push({ fn: 'history', args: limit });
      return (data.history ?? []).slice(0, limit);
    },
    async listAlbums(q: AlbumQuery) {
      calls.push({ fn: 'list', args: q });
      let rows = all.slice();
      if (q.starredOnly) rows = rows.filter((a) => a.starredAt);
      if (q.playedOnly) rows = rows.filter((a) => a.playCount > 0 || a.playedAt !== null);
      if (q.sort === 'recent') rows.sort((a, b) => (b.playedAt ?? '').localeCompare(a.playedAt ?? ''));
      if (q.sort === 'playCount') rows.sort((a, b) => b.playCount - a.playCount);
      if (q.sort === 'rating') rows.sort((a, b) => b.userRating - a.userRating);
      if (typeof q.fromYear === 'number') rows = rows.filter((a) => (a.year ?? 0) >= q.fromYear! && (a.year ?? 0) <= q.toYear!);
      if (q.sort === 'year') rows.sort((a, b) => ((a.year ?? 0) - (b.year ?? 0)) * (q.dir === 'desc' ? -1 : 1));
      return rows.slice(q.offset, q.offset + q.limit);
    },
    async seededAlbums(limit) {
      return (data.seeded ?? []).slice(0, limit);
    },
    async listPlaylists() {
      return [] as PlaylistRow[];
    },
    async listArtists() {
      return [] as ArtistRow[];
    },
    async genres() {
      return [];
    },
    async albumYears() {
      return [];
    },
  };
  return { src, calls };
}

describe('definitions', () => {
  test('parseBrowseKind accepts own kinds only', () => {
    expect(parseBrowseKind('trending')).toBe('trending');
    expect(parseBrowseKind(['starred-albums', 'x'])).toBe('starred-albums');
    expect(parseBrowseKind('constructor')).toBeNull();
    expect(parseBrowseKind('__proto__')).toBeNull();
    expect(parseBrowseKind('')).toBeNull();
    expect(parseBrowseKind([])).toBeNull();
  });
  test('every kind Home and Notifications link to is defined, titles match Home', () => {
    for (const k of ['trending', 'recent', 'newest', 'random', 'playlists'] as const) expect(BROWSE_KINDS).toContain(k);
    expect(BROWSE_DEFS.trending.title).toBe('Most played recently');
    expect(BROWSE_DEFS.recent.title).toBe('Recently played');
    expect(BROWSE_DEFS.newest.title).toBe('Recently added');
    expect(BROWSE_DEFS.random.title).toBe('Random picks');
    expect(BROWSE_DEFS.playlists.title).toBe('Your playlists');
  });
  test('every def is consistent', () => {
    for (const k of BROWSE_KINDS) {
      const d = BROWSE_DEFS[k];
      expect(d.kind).toBe(k);
      expect(d.tables.length).toBeGreaterThan(0);
      expect(d.empty.title.endsWith('!')).toBe(false);
      if (d.shape !== 'albums' && d.shape !== 'genres') expect(d.layout).toBe('rows');
    }
  });
});

describe('merge helpers', () => {
  test('mergeUnique keeps primary order and appends new fill items', () => {
    expect(mergeUnique([album('a'), album('b')], [album('b'), album('c')]).map((a) => a.id)).toEqual(['a', 'b', 'c']);
  });
  test('uniqueById returns the same array when there are no repeats', () => {
    const rows = [album('a'), album('b')];
    expect(uniqueById(rows)).toBe(rows);
    expect(uniqueById([album('a'), album('b'), album('a')]).map((a) => a.id)).toEqual(['a', 'b']);
  });
});

describe('albumPage', () => {
  test('trending is one page of the ranked window', async () => {
    const { src, calls } = sources({ history: [album('t1'), album('t2')] });
    expect((await albumPage('trending', src, 0, 60)).map((a) => a.id)).toEqual(['t1', 't2']);
    expect(await albumPage('trending', src, 60, 60)).toEqual([]);
    expect(calls[0]).toEqual({ fn: 'trending', args: { days: 14, limit: TRENDING_LIMIT } });
  });

  test('recent: local history first, then server last-played, deduplicated, paged', async () => {
    const { src } = sources({
      history: [album('h1'), album('s2'), album('h3')],
      albums: [
        album('s1', { playedAt: '2026-10-20T10:00:00Z', playCount: 3 }),
        album('s2', { playedAt: '2026-10-19T10:00:00Z', playCount: 1 }),
        album('s3', { playedAt: '2026-10-18T10:00:00Z', playCount: 1 }),
        album('n1', { playCount: 4 }), // played per count, but no play date: excluded
        album('n2'),
      ],
    });
    const p1 = await albumPage('recent', src, 0, 4);
    const p2 = await albumPage('recent', src, 4, 4);
    expect(p1.map((a) => a.id)).toEqual(['h1', 's2', 'h3', 's1']);
    expect(p2.map((a) => a.id)).toEqual(['s3']);
    expect(p2.length < 4).toBe(true); // short page ends the list
  });

  test('frequent stops at the first album without plays', async () => {
    const { src } = sources({
      albums: [album('a', { playCount: 9 }), album('b', { playCount: 2 }), album('c', { playedAt: '2026-01-01T00:00:00Z' })],
    });
    expect((await albumPage('frequent', src, 0, 10)).map((a) => a.id)).toEqual(['a', 'b']);
  });

  test('random pages are windows over the seeded order', async () => {
    const seeded = ['r1', 'r2', 'r3', 'r4', 'r5'].map((id) => album(id));
    const { src } = sources({ seeded });
    expect((await albumPage('random', src, 0, 2)).map((a) => a.id)).toEqual(['r1', 'r2']);
    expect((await albumPage('random', src, 2, 2)).map((a) => a.id)).toEqual(['r3', 'r4']);
    expect((await albumPage('random', src, 4, 2)).map((a) => a.id)).toEqual(['r5']);
  });

  test('newest and liked albums pass their sort and filter through', async () => {
    const { src, calls } = sources({ albums: [album('x', { starredAt: '2026-01-01T00:00:00Z' }), album('y')] });
    await albumPage('newest', src, 0, 60);
    const liked = await albumPage('starred-albums', src, 0, 60);
    expect(calls.map((c) => c.args)).toEqual([
      { sort: 'added', offset: 0, limit: 60 },
      { sort: 'starred', starredOnly: true, offset: 0, limit: 60 },
    ]);
    expect(liked.map((a) => a.id)).toEqual(['x']);
  });

  test('non-album kinds yield no albums', async () => {
    const { src } = sources({ albums: [album('a')] });
    expect(await albumPage('playlists', src, 0, 10)).toEqual([]);
    expect(await albumPage('artists', src, 0, 10)).toEqual([]);
  });
});

describe('browsePage', () => {
  const pl = (id: string) => ({ id, name: id }) as PlaylistRow;
  const ar = (id: string) => ({ id, name: id }) as ArtistRow;

  test('playlists and artists page through their sources and drop repeated ids', async () => {
    const { src } = sources({});
    const seen: unknown[] = [];
    src.listPlaylists = async (offset, limit) => {
      seen.push(['pl', offset, limit]);
      return [pl('p1'), pl('p2'), pl('p1')];
    };
    src.listArtists = async (offset, limit) => {
      seen.push(['ar', offset, limit]);
      return [ar('a1'), ar('a1')];
    };
    expect((await browsePage('playlists', src, 60, 60)).map((r) => r.id)).toEqual(['p1', 'p2']);
    expect((await browsePage('artists', src, 0, 60)).map((r) => r.id)).toEqual(['a1']);
    expect(seen).toEqual([
      ['pl', 60, 60],
      ['ar', 0, 60],
    ]);
  });

  test('album kinds go through albumPage', async () => {
    const { src } = sources({ albums: [album('a', { playCount: 3 }), album('b', { playCount: 1 }), album('c')] });
    expect((await browsePage('frequent', src, 0, 60)).map((r) => r.id)).toEqual(['a', 'b']);
  });

  test('trending past the first page is empty (single page list)', async () => {
    const { src } = sources({ history: [album('t')] });
    expect(await browsePage('trending', src, 60, 60)).toEqual([]);
  });
});

describe('chunkRows', () => {
  test('pairs rows, last line may be short, keys from the first id', () => {
    const rows = [album('a'), album('b'), album('c')];
    const c = chunkRows(rows, 2);
    expect(c.map((x) => x.key)).toEqual(['row:a', 'row:c']);
    expect(c.map((x) => x.items.map((a) => a.id))).toEqual([['a', 'b'], ['c']]);
  });
  test('keys stay stable when a page is appended', () => {
    const first = chunkRows([album('a'), album('b')], 2).map((x) => x.key);
    const more = chunkRows([album('a'), album('b'), album('c'), album('d')], 2).map((x) => x.key);
    expect(more.slice(0, first.length)).toEqual(first);
  });
  test('empty input and bad column counts', () => {
    expect(chunkRows([], 2)).toEqual([]);
    expect(chunkRows([album('a'), album('b')], 0).length).toBe(2);
  });
});

describe('browseAlbumSubtitle', () => {
  const plays = (n: number) => `${n} plays`;
  test('most played shows the server play count after the artist', () => {
    expect(browseAlbumSubtitle('frequent', { displayArtist: 'Low', artist: 'x', playCount: 12 }, plays)).toBe('Low · 12 plays');
    expect(browseAlbumSubtitle('frequent', { displayArtist: '', artist: '', playCount: 2 }, plays)).toBe('2 plays');
  });
  test('trending shows local plays, falls back to the default line for server fill', () => {
    expect(browseAlbumSubtitle('trending', { displayArtist: '', artist: 'Low', playCount: 40, recentPlays: 3 }, plays)).toBe('Low · 3 plays');
    expect(browseAlbumSubtitle('trending', { displayArtist: '', artist: 'Low', playCount: 40, recentPlays: 0 }, plays)).toBeNull();
  });
  test('other lists keep the default line', () => {
    expect(browseAlbumSubtitle('newest', { displayArtist: 'Low', artist: 'Low', playCount: 9 }, plays)).toBeNull();
  });
});

describe('browseEmptyBody', () => {
  const idle = { offline: false, syncing: false };
  test('library lists explain a running or blocked sync', () => {
    expect(browseEmptyBody(BROWSE_DEFS.newest, idle)).toBe(BROWSE_DEFS.newest.empty.body);
    expect(browseEmptyBody(BROWSE_DEFS.newest, { offline: false, syncing: true })).toBe('Your library is syncing. This list fills in when it finishes.');
    expect(browseEmptyBody(BROWSE_DEFS.playlists, { offline: true, syncing: false })).toBe(
      'Playlists from your Navidrome account show up here. Offline mode is on, so your library does not sync.',
    );
  });
  test('lists built from local plays keep their own copy', () => {
    for (const kind of ['trending', 'recent'] as const) {
      expect(browseEmptyBody(BROWSE_DEFS[kind], { offline: true, syncing: true })).toBe(BROWSE_DEFS[kind].empty.body);
    }
  });
  test('every definition has short sentence-case copy without exclamation marks', () => {
    for (const kind of BROWSE_KINDS) {
      const { title, empty } = BROWSE_DEFS[kind];
      for (const text of [title, empty.title, empty.body]) {
        expect(text).not.toContain('!');
        expect(text[0]).toBe(text[0].toUpperCase());
      }
      expect(title.slice(1)).toBe(title.slice(1).toLowerCase());
    }
  });
});

describe('whole catalog (parity W10)', () => {
  test('highest rated excludes unrated albums', async () => {
    const { src } = sources({
      albums: [album('a', { userRating: 0 }), album('b', { userRating: 5 }), album('c', { userRating: 3 }), album('d', { userRating: 0 })],
    });
    expect((await albumPage('highest', src, 0, 60)).map((a) => a.id)).toEqual(['b', 'c']);
  });

  test('album artists vs all artists', async () => {
    const { src } = sources({});
    const asked: boolean[] = [];
    src.listArtists = async (_o, _l, albumArtistsOnly) => {
      asked.push(albumArtistsOnly);
      return [];
    };
    await browsePage('artists', src, 0, 60);
    await browsePage('all-artists', src, 0, 60);
    expect(asked).toEqual([true, false]);
    expect(BROWSE_DEFS['all-artists'].title).toBe('All artists');
  });

  test('the genre directory pages past 24 and keeps genre 25 reachable', async () => {
    const { src } = sources({});
    const all = Array.from({ length: 30 }, (_, i) => ({ name: `g${i + 1}`, songCount: 30 - i, albumCount: 1, coverArt: '' }));
    src.genres = async (limit) => all.slice(0, limit);
    const first = await browsePage('genres', src, 0, 24);
    const second = await browsePage('genres', src, 24, 24);
    expect(first).toHaveLength(24);
    expect(second.map((g) => g.id)).toEqual(['g25', 'g26', 'g27', 'g28', 'g29', 'g30']);
  });

  test('year ranges follow byYear semantics (reversed ranges list newest first)', async () => {
    const { src } = sources({ albums: [album('a', { year: 1991 }), album('b', { year: 1999 }), album('c', { year: 2003 }), album('d', { year: 1995 })] });
    const fwd = await albumPage('years', src, 0, 60, { from: 1990, to: 1999 });
    expect(fwd.map((a) => a.id)).toEqual(['a', 'd', 'b']);
    const rev = await albumPage('years', src, 0, 60, { from: 1999, to: 1990 });
    expect(rev.map((a) => a.id)).toEqual(['b', 'd', 'a']);
    expect(await albumPage('years', src, 0, 60, null)).toEqual([]);
  });

  test('parseYearRange / yearRangeQuery / yearRangeTitle', () => {
    expect(parseYearRange('1990', '1999')).toEqual({ from: 1990, to: 1999 });
    expect(parseYearRange('2004', undefined)).toEqual({ from: 2004, to: 2004 });
    expect(parseYearRange('abc', 'x')).toBeNull();
    expect(parseYearRange('0', '12345')).toBeNull();
    expect(yearRangeQuery({ from: 2001, to: 1995 })).toEqual({ fromYear: 1995, toYear: 2001, dir: 'desc' });
    expect(yearRangeTitle({ from: 1990, to: 1999 })).toBe('1990s');
    expect(yearRangeTitle({ from: 2004, to: 2004 })).toBe('2004');
    expect(yearRangeTitle({ from: 2001, to: 1995 })).toBe('2001 – 1995');
  });

  test('decades group years newest first', () => {
    expect(
      decadesFrom([
        { year: 1994, albums: 2 },
        { year: 2001, albums: 1 },
        { year: 1999, albums: 3 },
        { year: 0, albums: 9 },
      ]),
    ).toEqual([
      { id: 'd2000', decade: 2000, label: '2000s', albums: 1, from: 2000, to: 2009 },
      { id: 'd1990', decade: 1990, label: '1990s', albums: 5, from: 1990, to: 1999 },
    ]);
  });
});
