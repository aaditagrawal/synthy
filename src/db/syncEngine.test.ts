import { beforeEach, describe, expect, test } from 'bun:test';

import { SubsonicError } from '@/api/errors';

import { detachCurrentDb, setCurrentDb } from './core';
import { getAlbum, getAlbumInfo, listAlbums } from './repo/albums';
import { artistSongCount, getArtist, getArtistInfo, listArtists } from './repo/artists';
import { topGenres } from './repo/genres';
import { readMeta } from './repo/meta';
import { getPlaylist, playlistSongIds, playlistSongs } from './repo/playlists';
import { searchLocal } from './repo/search';
import { libraryCounts, likedSongs } from './repo/shelves';
import { albumSongs, artistSongs, countSongs, getSong, getSongs, listSongs } from './repo/songs';
import { migrate } from './schema';
import { decideSync, pageAll, pool, refreshAlbumWith, refreshArtistWith, refreshPlaylistWith, runSync, SyncError, type SyncProgress } from './syncEngine';
import { createBunDb } from './testing/bunSqlite';
import { fakeClient, makeLibrary, type FakeLibrary } from './testing/fakeServer';

let conn: ReturnType<typeof createBunDb>;

async function freshDb() {
  await detachCurrentDb();
  const c = createBunDb();
  await migrate(c);
  setCurrentDb(c, 'test');
  return c;
}

beforeEach(async () => {
  conn = await freshDb();
});

describe('decideSync', () => {
  const base = {
    force: false,
    now: 10 * 3_600_000,
    lastFullSyncAt: 9 * 3_600_000,
    prevLastScan: '2026-10-25T10:00:00.123Z',
    scan: { scanning: false, lastScan: '2026-10-25T10:00:00.123456789Z' },
    prevFolder: null,
    folder: '',
    pendingFull: false,
  };
  test('light when unchanged and recent', () => expect(decideSync(base).kind).toBe('light'));
  test('full when never synced', () => expect(decideSync({ ...base, lastFullSyncAt: null }).kind).toBe('full'));
  test('full when rescanned', () => expect(decideSync({ ...base, scan: { scanning: false, lastScan: '2026-10-26T00:00:00Z' } }).kind).toBe('full'));
  test('unchanged revision stays light across days and restarts', () => expect(decideSync({ ...base, now: base.lastFullSyncAt + 7 * 24 * 3_600_000 }).kind).toBe('light'));
  test('servers without a revision still reconcile periodically', () => expect(decideSync({ ...base, prevLastScan: null, scan: null, now: base.lastFullSyncAt + 6 * 3_600_000 + 1 }).kind).toBe('full'));
  test('full when forced or folder changed', () => {
    expect(decideSync({ ...base, force: true }).kind).toBe('full');
    expect(decideSync({ ...base, folder: '2' }).kind).toBe('full');
  });
  test('light while scanning, then full once finished', () => {
    const d = decideSync({ ...base, scan: { scanning: true, lastScan: '2026-10-26T00:00:00Z' } });
    expect(d).toEqual({ kind: 'light', reason: 'server is scanning', markPendingFull: true });
    expect(decideSync({ ...base, pendingFull: true }).kind).toBe('full');
  });
});

describe('pageAll', () => {
  test('stops on the empty page and asks again after a short page', async () => {
    const data = Array.from({ length: 7 }, (_, i) => ({ id: `x${i}` }));
    const offsets: number[] = [];
    const seen: string[] = [];
    const n = await pageAll(
      async (offset) => {
        offsets.push(offset);
        return data.slice(offset, offset + 3);
      },
      async (page) => {
        seen.push(...page.map((p) => p.id));
      },
    );
    expect(n).toBe(7);
    expect(seen).toEqual(data.map((d) => d.id));
    expect(offsets).toEqual([0, 3, 6, 7]);
  });

  test('fetches ahead while pages are full and drops speculation after a short page', async () => {
    const data = Array.from({ length: 7 }, (_, i) => ({ id: `x${i}` }));
    const offsets: number[] = [];
    const seen: string[] = [];
    const n = await pageAll(
      async (offset) => {
        offsets.push(offset);
        return data.slice(offset, offset + 3);
      },
      async (page) => {
        seen.push(...page.map((p) => p.id));
      },
      undefined,
      { pageSize: 3, ahead: 2 },
    );
    expect(n).toBe(7);
    expect(seen).toEqual(data.map((d) => d.id));
    expect(offsets).toEqual([0, 3, 6, 9, 12, 7]);
  });

  test('a repeated page fails', async () => {
    await expect(pageAll(async () => [{ id: 'a' }], async () => undefined)).rejects.toBeInstanceOf(SyncError);
  });
});

async function fullSync(lib: FakeLibrary = makeLibrary()) {
  const { client, controls } = fakeClient(lib);
  const progress: SyncProgress[] = [];
  const outcome = await runSync(conn, client, { onProgress: (p) => progress.push(p) });
  return { client, controls, outcome, progress };
}

describe('full sync', () => {
  test('indexes the whole library', async () => {
    const lib = makeLibrary(6, 5);
    const { outcome, progress, controls } = await fullSync(lib);
    expect(outcome.kind).toBe('full');
    expect(outcome.counts.songs).toBe(30);
    expect(outcome.counts.albums).toBe(6);
    expect(outcome.counts.artists).toBe(lib.artists.length);
    expect(outcome.counts.playlists).toBe(2);
    expect(outcome.counts.playlistEntriesFetched).toBe(2);
    expect(controls.calls.getAlbum ?? 0).toBe(0); // no per-album getAlbum during sync
    expect(progress.map((p) => p.phase)).toContain('songs');
    expect(progress.at(-1)?.phase).toBe('done');

    const counts = await libraryCounts();
    expect(counts).toMatchObject({ songs: 30, albums: 6, playlists: 2, genres: 4, starredAlbums: 1 });
    expect(counts.albumArtists).toBe(3);
    expect(counts.likedSongs).toBe(lib.songs.filter((s) => s.starred).length);
    expect(await readMeta(conn, 'gen')).toBe('1');
    expect(await readMeta(conn, 'lastScan')).toBe('2026-10-25T10:00:00.123Z');
  });

  test('full sync can finish while a screen still holds a read cursor', async () => {
    const { client } = await fullSync(makeLibrary(2, 4));
    const rows = conn.raw.query('SELECT id FROM albums').iterate();
    expect(rows.next().done).toBe(false);
    try {
      expect((await runSync(conn, client, { force: true })).kind).toBe('full');
    } finally {
      rows.return?.();
    }
  });

  test('album tracklists follow disc then track', async () => {
    await fullSync(makeLibrary(2, 4));
    const songs = await albumSongs('al1');
    expect(songs.map((s) => [s.disc, s.track])).toEqual([
      [1, 1],
      [1, 2],
      [1, 3],
      [2, 1],
    ]);
    const album = await getAlbum('al1');
    expect(album?.discTitles).toEqual([
      { disc: 1, title: '' },
      { disc: 2, title: 'Bonus' },
    ]);
  });

  test('track artists get artist pages; album artists are flagged', async () => {
    await fullSync();
    const guest = await getArtist('feat0');
    expect(guest?.isAlbumArtist).toBe(false);
    expect((await artistSongs('feat0')).length).toBeGreaterThan(0);
    expect(await artistSongCount('feat0')).toBe((await artistSongs('feat0')).length);
    expect((await getArtist('ar0'))?.isAlbumArtist).toBe(true);
    const albumArtists = await listArtists({ albumArtistsOnly: true });
    expect(albumArtists.map((a) => a.name)).toEqual(['Beyoncé', 'The Cure', 'Massive Attack'].sort((a, b) => a.replace('The ', '').localeCompare(b.replace('The ', ''))));
  });

  test('playlists keep server order and duplicates', async () => {
    await fullSync();
    expect(await playlistSongIds('p1')).toEqual(['s1', 's2', 's1', 's7']);
    const rows = await playlistSongs('p1');
    expect(rows.map((r) => [r.position, r.id])).toEqual([
      [0, 's1'],
      [1, 's2'],
      [2, 's1'],
      [3, 's7'],
    ]);
    expect((await getPlaylist('p2'))?.readonly).toBe(true);
    expect((await getPlaylist('p1'))?.entriesSyncedAt).not.toBeNull();
  });

  test('getSongs preserves order and duplicates', async () => {
    await fullSync();
    expect((await getSongs(['s3', 'missing', 's1', 's3'])).map((s) => s.id)).toEqual(['s3', 's1', 's3']);
  });

  test('liked songs, sorts and filters', async () => {
    const lib = makeLibrary();
    await fullSync(lib);
    const liked = await likedSongs();
    const expected = lib.songs.filter((s) => s.starred).sort((a, b) => (a.starred! < b.starred! ? 1 : a.starred! > b.starred! ? -1 : 0));
    expect(liked.map((s) => s.starredAt)).toEqual(expected.map((s) => new Date(s.starred!).toISOString()));
    const byYear = await listSongs({ sort: 'year', limit: 3 });
    expect(byYear[0].year).toBe(1995);
    expect(await countSongs({ genre: 'rock' })).toBe(lib.songs.filter((s) => s.genre === 'Rock').length);
    const recent = await listAlbums({ sort: 'recent', playedOnly: true });
    expect(recent.every((a) => a.playedAt !== null)).toBe(true);
  });

  test('top genres carry a representative cover', async () => {
    await fullSync();
    const g = await topGenres(10);
    expect(g.length).toBe(4);
    expect(g.every((x) => x.coverArt.startsWith('al-'))).toBe(true);
  });

  test('search ranks prefix above substring and requires all tokens', async () => {
    await fullSync();
    const r = await searchLocal('love');
    expect(r.songs.length).toBe(6);
    expect(r.songs[0].title.startsWith('Love Song')).toBe(true);
    const both = await searchLocal('love beyonce');
    expect(both.songs.length).toBeGreaterThan(0);
    expect(both.songs.every((s) => s.displayArtist.includes('Beyoncé'))).toBe(true);
    const artist = await searchLocal('cure', { kinds: ['artists'] });
    expect(artist.artists[0].name).toBe('The Cure');
    expect(artist.songs).toEqual([]);
    expect((await searchLocal('   ')).songs).toEqual([]);
    expect((await searchLocal('%')).songs).toEqual([]);
  });
});

describe('incremental behaviour', () => {
  test('second sync with an unchanged scan is a light refresh', async () => {
    const lib = makeLibrary();
    const { client, controls } = await fullSync(lib);
    const before = { ...controls.calls };
    const light = await runSync(conn, client);
    expect(light.kind).toBe('light');
    expect(controls.calls.search3).toBe(before.search3); // no paging
    expect(controls.calls.getPlaylist).toBe(before.getPlaylist); // nothing changed
    expect(light.requests).toBeLessThanOrEqual(5);
  });

  test('light refresh picks up favourites, changed playlists and play counts', async () => {
    const lib = makeLibrary();
    const { client, controls } = await fullSync(lib);
    lib.songs[1].starred = '2026-10-25T12:00:00Z';
    lib.playlists[0].entry = [lib.songs[9], lib.songs[8]];
    lib.playlists[0].songCount = 2;
    lib.playlists[0].changed = '2026-10-25T12:00:00Z';
    lib.albums[2].playCount = 99;
    const calls = controls.calls.getPlaylist;
    await runSync(conn, client);
    expect(controls.calls.getPlaylist).toBe(calls + 1);
    expect(await playlistSongIds('p1')).toEqual(['s9', 's8']);
    expect((await getSong('s1'))?.starredAt).toBe('2026-10-25T12:00:00.000Z');
    expect((await getAlbum('al2'))?.playCount).toBe(99);
  });

  test('unstarred items are cleared', async () => {
    const lib = makeLibrary();
    const { client } = await fullSync(lib);
    const starred = lib.songs.find((s) => s.starred)!;
    delete starred.starred;
    await runSync(conn, client);
    expect((await getSong(starred.id))?.starredAt).toBeNull();
  });

  test('a rescan triggers a full sync that prunes deleted rows', async () => {
    const lib = makeLibrary();
    const { client } = await fullSync(lib);
    lib.songs = lib.songs.filter((s) => s.id !== 's29');
    lib.playlists = lib.playlists.filter((p) => p.id !== 'p2');
    lib.scan = { ...lib.scan, lastScan: '2026-10-26T00:00:00Z' };
    const out = await runSync(conn, client);
    expect(out.kind).toBe('full');
    expect(out.pruned.songs).toBe(1);
    // Missing playlists are pruned with the successful snapshot promotion.
    expect(await getSong('s29')).toBeNull();
    expect(await getPlaylist('p2')).toBeNull();
    expect(await readMeta(conn, 'gen')).toBe('2');
  });

  test('a failed full sync keeps the previous snapshot', async () => {
    const lib = makeLibrary();
    const { client, controls } = await fullSync(lib);
    lib.songs = lib.songs.slice(0, 10);
    lib.scan = { ...lib.scan, lastScan: '2026-10-27T00:00:00Z' };
    controls.failOn.getStarred2 = new SubsonicError('boom', { kind: 'server', httpStatus: 503 });
    await expect(runSync(conn, client)).rejects.toThrow();
    expect(await countSongs()).toBe(30);
    expect(await readMeta(conn, 'gen')).toBe('1');
    expect(await readMeta(conn, 'lastScan')).toBe('2026-10-25T10:00:00.123Z');
    // The next successful attempt prunes with a fresh generation.
    delete controls.failOn.getStarred2;
    const out = await runSync(conn, client);
    expect(out.kind).toBe('full');
    expect(out.generation).toBe(3);
    expect(await countSongs()).toBe(10);
  });

  async function snapshot() {
    const result: Record<string, unknown[]> = {};
    for (const table of ['songs', 'albums', 'artists', 'playlists', 'playlist_entries', 'song_artists', 'song_genres', 'album_artists', 'album_genres', 'starred', 'genres']) {
      result[table] = await conn.getAllAsync(`SELECT * FROM ${table} ORDER BY 1, 2`);
    }
    return result;
  }

  test('a failure after starred preserves metadata, removed playlists, duplicate entries and new rows', async () => {
    const lib = makeLibrary();
    const { client, controls } = await fullSync(lib);
    const before = await snapshot();
    lib.songs = lib.songs.map((s) => ({ ...s, title: `Changed ${s.title}`, starred: undefined }));
    lib.songs.push({ ...lib.songs[0], id: 'new-song' });
    lib.albums[0] = { ...lib.albums[0], name: 'Changed album' };
    lib.playlists = [{ ...lib.playlists[0], name: 'Changed playlist', songCount: 1, entry: [lib.songs[0]] }];
    controls.failOn.getGenres = new SubsonicError('late failure', { kind: 'server' });
    await expect(runSync(conn, client, { force: true })).rejects.toThrow('late failure');
    expect(await snapshot()).toEqual(before);
    expect(await conn.getFirstAsync("SELECT 1 FROM temp.beatly_sync_stage LIMIT 1")).toBeNull();
  });

  test('promotion rolls back songs when a later SQL write fails', async () => {
    const lib = makeLibrary();
    const { client } = await fullSync(lib);
    const before = await snapshot();
    lib.songs[0] = { ...lib.songs[0], title: 'Changed song' };
    await conn.execAsync(`CREATE TRIGGER fail_promotion BEFORE INSERT ON albums BEGIN
      SELECT RAISE(ABORT, 'write failed'); END`);
    await expect(runSync(conn, client, { force: true })).rejects.toThrow('write failed');
    expect(await snapshot()).toEqual(before);
  });

  test('readers keep the old snapshot during staging and cancellation discards it', async () => {
    const lib = makeLibrary();
    const { client } = await fullSync(lib);
    const before = await snapshot();
    lib.songs[0] = { ...lib.songs[0], title: 'Changed song' };
    const ac = new AbortController();
    const getGenres = client.getGenres.bind(client);
    client.getGenres = async (...args) => {
      expect(await snapshot()).toEqual(before);
      ac.abort();
      return getGenres(...args);
    };
    await expect(runSync(conn, client, { force: true, signal: ac.signal })).rejects.toThrow();
    expect(await snapshot()).toEqual(before);
  });

  test('a server that ignores offsets fails instead of looping', async () => {
    const lib = makeLibrary();
    const { client, controls } = fakeClient(lib);
    controls.ignoreOffsets = true;
    controls.maxPage = 5;
    await expect(runSync(conn, client)).rejects.toBeInstanceOf(SyncError);
    expect(await readMeta(conn, 'lastFullSyncAt')).toBeNull();
  });

  test('a capped page size still pages through everything', async () => {
    const lib = makeLibrary();
    const { client, controls } = fakeClient(lib);
    controls.maxPage = 7;
    const out = await runSync(conn, client);
    expect(out.counts.songs).toBe(30);
  });

  test('abort leaves the snapshot alone', async () => {
    const lib = makeLibrary();
    const { client } = fakeClient(lib);
    const ac = new AbortController();
    ac.abort();
    await expect(runSync(conn, client, { signal: ac.signal })).rejects.toThrow('Sync cancelled.');
    expect(await countSongs()).toBe(0);
  });
});

test('pool waits for active workers after cancellation and propagates null rejections', async () => {
  const ac = new AbortController();
  let finished = false;
  await expect(pool([0, 1, 2], 2, async (n) => {
    if (n === 0) { ac.abort(); await new Promise((r) => setTimeout(r, 5)); finished = true; }
  }, ac.signal)).rejects.toThrow('Sync cancelled.');
  expect(finished).toBe(true);
  await expect(pool([1], 1, async () => { throw null; })).rejects.toBeNull();
});

describe('targeted refreshes', () => {
  test('refreshAlbum stores disc titles, songs and notes; removes songs that left', async () => {
    const lib = makeLibrary();
    const { client } = await fullSync(lib);
    lib.songs = lib.songs.filter((s) => s.id !== 's0');
    lib.albums[0].discTitles = [{ disc: 1, title: 'Side A' }];
    await refreshAlbumWith(conn, client, 'al0', { info: true });
    const album = await getAlbum('al0');
    expect(album?.discTitles).toEqual([{ disc: 1, title: 'Side A' }]);
    expect(album?.detailSyncedAt).not.toBeNull();
    expect(await getSong('s0')).toBeNull();
    expect((await getAlbumInfo('al0'))?.notes).toBe('Notes for al0');
  });

  test('refreshAlbum removes an album deleted on the server and rethrows', async () => {
    const lib = makeLibrary();
    const { client } = await fullSync(lib);
    lib.albums = lib.albums.filter((a) => a.id !== 'al5');
    await expect(refreshAlbumWith(conn, client, 'al5')).rejects.toBeInstanceOf(SubsonicError);
    expect(await getAlbum('al5')).toBeNull();
    expect(await albumSongs('al5')).toEqual([]);
  });

  test('refreshArtist stores biography and similar artists', async () => {
    const { client } = await fullSync();
    await refreshArtistWith(conn, client, 'ar1');
    const info = await getArtistInfo('ar1');
    expect(info?.biography).toBe('Bio of ar1');
    expect(info?.similar.length).toBe(2);
    expect((await getArtist('ar1'))?.isAlbumArtist).toBe(true);
  });

  test('refreshPlaylist replaces entries and drops deleted playlists', async () => {
    const lib = makeLibrary();
    const { client } = await fullSync(lib);
    lib.playlists[1].entry = [lib.songs[0]];
    lib.playlists[1].songCount = 1;
    await refreshPlaylistWith(conn, client, 'p2');
    expect(await playlistSongIds('p2')).toEqual(['s0']);
    lib.playlists = lib.playlists.filter((p) => p.id !== 'p2');
    await expect(refreshPlaylistWith(conn, client, 'p2')).rejects.toBeInstanceOf(SubsonicError);
    expect(await getPlaylist('p2')).toBeNull();
  });
});
