// Live sync against the disposable Navidrome test server (read-only use). Runs only when
// ND_TEST_URL, ND_TEST_USER and ND_TEST_PASSWORD are set:
//   set -a; source /tmp/shear-nd-test.env; set +a; bun test src/db/sync.live.test.ts
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { createHash, randomBytes } from 'node:crypto';

import { login, type AuthDeps } from '@/api/authCore';
import { SubsonicClient } from '@/api/client';

import { detachCurrentDb, setCurrentDb, type SQLiteDatabase } from './core';
import { albumSongs } from './repo/songs';
import { getAlbum, listAlbums } from './repo/albums';
import { getArtistInfo, listArtists } from './repo/artists';
import { playlistSongIds, listPlaylists } from './repo/playlists';
import { searchLocal } from './repo/search';
import { libraryCounts } from './repo/shelves';
import { migrate } from './schema';
import { refreshAlbumWith, refreshArtistWith, runSync } from './syncEngine';
import { createBunDb } from './testing/bunSqlite';
import { loadPersistentIndex } from '@/features/search/persistentIndex';

const URL_ = process.env.ND_TEST_URL;
const USER = process.env.ND_TEST_USER;
const PASS = process.env.ND_TEST_PASSWORD;
const enabled = Boolean(URL_ && USER && PASS);

const deps: AuthDeps = {
  fetchImpl: fetch,
  randomSalt: () => randomBytes(16).toString('hex'),
  sha256Hex: async (s) => createHash('sha256').update(s, 'utf8').digest('hex'),
};

describe.skipIf(!enabled)('live sync', () => {
  let client: SubsonicClient;
  let conn: SQLiteDatabase;
  let truth: { songs: number; albums: number; artists: number };

  beforeAll(async () => {
    if (URL_ !== 'http://127.0.0.1:4545') throw new Error('Live tests require the disposable localhost:4545 fixture.');
    const account = await login(deps, URL_!, USER!, PASS!);
    client = new SubsonicClient(account);
    await detachCurrentDb();
    conn = createBunDb();
    await migrate(conn);
    setCurrentDb(conn, account.id);
    const all = await client.search3('', { songCount: 100_000, albumCount: 100_000, artistCount: 100_000 });
    truth = { songs: all.song.length, albums: all.album.length, artists: all.artist.length };
  });

  afterAll(async () => {
    await detachCurrentDb();
  });

  test('full sync matches the server', async () => {
    const out = await runSync(conn, client, { force: true });
    expect(out.kind).toBe('full');
    const counts = await libraryCounts();
    expect(counts.songs).toBe(truth.songs);
    expect(counts.albums).toBe(truth.albums);
    expect(counts.artists).toBe(truth.artists);
    const playlists = await client.getPlaylists();
    expect(counts.playlists).toBe(playlists.length);
    expect(counts.albumArtists).toBeGreaterThan(0);
    expect(counts.albumArtists).toBeLessThan(counts.artists);
    // Every playlist's entries match the server, in order.
    for (const p of await listPlaylists()) {
      const server = await client.getPlaylist(p.id);
      expect(await playlistSongIds(p.id)).toEqual(server.entry.map((s) => s.id));
    }
    console.log(`[live] full sync: ${JSON.stringify(out.timings)} requests=${out.requests} counts=${JSON.stringify(out.counts)}`);
  }, 120_000);

  test('second sync is light', async () => {
    const out = await runSync(conn, client);
    expect(out.kind).toBe('light');
    console.log(`[live] light refresh: ${JSON.stringify(out.timings)} requests=${out.requests}`);
  }, 60_000);

  test('unchanged full promotion reuses search dictionaries and an unchanged revision stays light after seven days', async () => {
    const first = await loadPersistentIndex(conn);
    expect(first.shards.length).toBeGreaterThan(0);
    await runSync(conn, client, { force: true });
    const refreshed = await loadPersistentIndex(conn, first.shards);
    expect(refreshed.stats.rebuilt).toBe(0);
    expect(refreshed.stats.documentsRead).toBe(0);
    const later = await runSync(conn, client, { now: () => Date.now() + 7 * 24 * 3_600_000 });
    expect(later.kind).toBe('light');
    const warm = await loadPersistentIndex(conn);
    expect(warm.stats.rebuilt).toBe(0);
    expect(warm.stats.restored).toBe(warm.shards.length);
  }, 120_000);

  test('album tracklists match getAlbum order', async () => {
    const [album] = await listAlbums({ sort: 'name', limit: 1 });
    const server = await client.getAlbum(album.id);
    expect((await albumSongs(album.id)).map((s) => s.id)).toEqual(server.song.map((s) => s.id));
    await refreshAlbumWith(conn, client, album.id);
    expect((await getAlbum(album.id))?.detailSyncedAt).not.toBeNull();
  }, 60_000);

  test('artist refresh stores info', async () => {
    const [artist] = await listArtists({ albumArtistsOnly: true, sort: 'albumCount', limit: 1 });
    await refreshArtistWith(conn, client, artist.id);
    expect(await getArtistInfo(artist.id)).not.toBeNull();
  }, 60_000);

  test('local search finds an exact title first', async () => {
    const [album] = await listAlbums({ sort: 'playCount', limit: 1 });
    const r = await searchLocal(album.name, { kinds: ['albums'] });
    expect(r.albums[0]?.name.toLowerCase()).toBe(album.name.toLowerCase());
  });
});
