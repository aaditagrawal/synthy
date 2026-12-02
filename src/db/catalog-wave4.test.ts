import { afterEach, beforeEach, expect, test } from 'bun:test';
import { SubsonicClient } from '../api/client';
import { failed, ok } from '../api/__tests__/mockFetch';
import { detachCurrentDb, setCurrentDb, type SQLiteDatabase } from './core';
import { albumsByDecade, albumsByYear, countAlbums, highestRatedAlbums, listAlbums } from './repo/albums';
import { albumArtists, allArtists, countArtists } from './repo/artists';
import { listGenres } from './repo/genres';
import { getPlaylist } from './repo/playlists';
import { setPlaylistRating, setPlaylistStarred } from './repo/annotations';
import { mapAlbums, writeAlbums, writeGenres, writePlaylists, writeSongs, mapSongs, updateAlbumYearBounds } from './repo/library';
import { songsByGenre } from './repo/songs';
import { migrate } from './schema';
import { refreshPlaylistWith, runSync } from './syncEngine';
import { createBunDb } from './testing/bunSqlite';
import { fakeClient, makeLibrary } from './testing/fakeServer';

let conn: SQLiteDatabase;
beforeEach(async () => { await detachCurrentDb(); conn = createBunDb(); await migrate(conn); setCurrentDb(conn, 'test'); });
afterEach(async () => { await detachCurrentDb(); await conn.closeAsync(); });

async function pages<T>(read: (offset: number, limit: number) => Promise<T[]>, size = 7): Promise<T[]> {
  const all: T[] = [];
  for (let offset = 0; ; offset += size) {
    const page = await read(offset, size);
    all.push(...page);
    if (page.length < size) return all;
  }
}

test('W10 all artists differs from album artists and paged directories never truncate at 24/200', async () => {
  const lib = makeLibrary(120, 9);
  await runSync(conn, fakeClient(lib).client);
  const all = await pages((offset, limit) => allArtists({ offset, limit }));
  const album = await pages((offset, limit) => albumArtists({ offset, limit }));
  expect(all.length).toBe(await countArtists());
  expect(album.length).toBe(await countArtists({ albumArtistsOnly: true }));
  expect(all.length).toBeGreaterThan(album.length);
  expect(album.every(a => a.isAlbumArtist)).toBe(true);
  const genres = Array.from({ length: 73 }, (_, n) => ({ value: `Genre ${n.toString().padStart(3, '0')}`, songCount: 1, albumCount: 1 }));
  await writeGenres(conn, genres, 1);
  expect((await pages((offset, limit) => listGenres({ sort: 'name', offset, limit }))).length).toBe(73);
  const songs = await pages((offset, limit) => songsByGenre('Rock', { sort: 'title', offset, limit }), 37);
  expect(songs).toHaveLength(270);
  expect(new Set(songs.map(s => s.id)).size).toBe(270);
  const albums = await pages((offset, limit) => listAlbums({ genre: 'Rock', offset, limit }));
  expect(albums).toHaveLength(30);
});

test('W10 byYear uses track release-year endpoints and reversed bounds control ordering', async () => {
  const lib = makeLibrary(4, 2);
  lib.albums[0].year = 2026; lib.albums[0].originalReleaseDate = { year: 2026 };
  lib.songs[0].year = 2001; lib.songs[1].year = 2003;
  lib.albums[1].year = 1999; lib.albums[1].originalReleaseDate = { year: 1999 };
  lib.songs[2].year = 2000; lib.songs[3].year = 2005;
  lib.songs[4].year = 1980; lib.songs[5].year = 2030; // neither endpoint in 2000..2009, ND excludes it
  lib.songs[6].year = undefined; lib.songs[7].year = undefined; lib.albums[3].year = undefined;
  await writeSongs(conn, mapSongs(lib.songs, 1));
  await writeAlbums(conn, mapAlbums(lib.albums, 1));
  expect((await albumsByYear(2000, 2009)).map(a => a.id)).toEqual(['al1', 'al0']);
  expect((await albumsByYear(2009, 2000)).map(a => a.id)).toEqual(['al0', 'al1']);
  expect((await albumsByYear(2003)).map(a => a.id)).toEqual(['al0']);
  expect(await countAlbums({ fromYear: 2009, toYear: 2000 })).toBe(2);
  expect((await albumsByDecade(2005)).map(a => a.id)).toEqual(['al1', 'al0']);
  expect((await albumsByYear(2000, 2009, { limit: 1, offset: 1 }))[0].year).toBe(2026);
  await conn.runAsync('DELETE FROM songs WHERE id = ?', ['s0']);
  await updateAlbumYearBounds(conn, ['al0']);
  expect(await albumsByYear(2001)).toEqual([]);
});

test('W10 highest-rated excludes zero ratings and has stable pages', async () => {
  const lib = makeLibrary(35, 1);
  lib.albums.forEach((a, n) => { a.userRating = n % 6; });
  await writeAlbums(conn, mapAlbums(lib.albums, 1));
  const rows = await pages((offset, limit) => highestRatedAlbums({ offset, limit }), 3);
  expect(rows).toHaveLength(lib.albums.filter(a => (a.userRating ?? 0) > 0).length);
  expect(rows.every((a, n) => a.userRating > 0 && (n === 0 || a.userRating <= rows[n - 1].userRating))).toBe(true);
});

test('W09 playlist annotations commit only after ok, survive refresh, and ignore old-account completions', async () => {
  const lib = makeLibrary();
  const server = fakeClient(lib).client;
  await runSync(conn, server);
  let reject = true;
  let release: (() => void) | null = null;
  let wait = false;
  const client = new SubsonicClient({ id: 'test', baseUrl: 'https://test.invalid', username: 'test', token: 'token', salt: 'salt',
    serverType: 'navidrome', serverVersion: '0.64.2', openSubsonic: true, extensions: {} }, {
    fetchImpl: (async () => {
      if (wait) await new Promise<void>(resolve => { release = resolve; });
      return reject ? failed(50, 'forbidden') : ok();
    }) as unknown as typeof fetch,
  });
  await expect(setPlaylistStarred(client, 'p1', true)).rejects.toMatchObject({ kind: 'forbidden' });
  await expect(setPlaylistRating(client, 'p1', 5)).rejects.toMatchObject({ kind: 'forbidden' });
  expect(await getPlaylist('p1')).toMatchObject({ starredAt: null, userRating: 0 });
  reject = false;
  await setPlaylistStarred(client, 'p1', true);
  await setPlaylistRating(client, 'p1', 4);
  const starred = (await getPlaylist('p1'))?.starredAt;
  lib.playlists[0].comment = 'persisted comment'; lib.playlists[0].public = true;
  await refreshPlaylistWith(conn, server, 'p1');
  await runSync(conn, server);
  await runSync(conn, server, { force: true });
  expect(await getPlaylist('p1')).toMatchObject({ starredAt: starred, userRating: 4, comment: 'persisted comment', isPublic: true });
  wait = true;
  const pending = setPlaylistRating(client, 'p1', 1);
  await Promise.resolve();
  const next = createBunDb(); await migrate(next); await detachCurrentDb(); setCurrentDb(next, 'other');
  await writePlaylists(next, [lib.playlists[0]], 1);
  expect(release).not.toBeNull();
  if (release) (release as () => void)();
  await pending;
  expect(await getPlaylist('p1')).toMatchObject({ userRating: 0, starredAt: null });
  expect((await conn.getFirstAsync<{ n: number }>('SELECT local_user_rating AS n FROM playlists WHERE id = ?', ['p1']))?.n).toBe(4);
  await detachCurrentDb(); await next.closeAsync(); setCurrentDb(conn, 'test');
});
