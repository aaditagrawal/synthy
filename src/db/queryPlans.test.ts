import { afterAll, beforeAll, describe, expect, test } from 'bun:test';

import { detachCurrentDb, setCurrentDb, type BindValue } from './core';
import { ALBUM_SORTS, albumFilterPlan, albumWhere } from './repo/albums';
import { ARTIST_SORTS, artistWhere } from './repo/artists';
import { PLAYLIST_SORTS } from './repo/playlists';
import { GENRE_SORTS } from './repo/genres';
import { ARTIST_SONG_SORTS, artistSongs, SONG_SORTS, songFilterPlan, songWhere } from './repo/songs';
import { CONNECTION_PRAGMAS, migrate } from './schema';
import { orderBy, type SortSpec } from './sql';
import { runSync } from './syncEngine';
import { createBunDb } from './testing/bunSqlite';
import { fakeClient, makeLibrary } from './testing/fakeServer';

const conn = createBunDb();
beforeAll(async () => {
  await detachCurrentDb();
  await conn.execAsync(CONNECTION_PRAGMAS);
  await migrate(conn);
  setCurrentDb(conn, 'plans');
  await runSync(conn, fakeClient(makeLibrary()).client);
});
afterAll(async () => { await detachCurrentDb(); await conn.closeAsync(); });

function checkPlan(label: string, sql: string, params: BindValue[] = []) {
  test(label, async () => {
    const rows = await conn.getAllAsync<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`, params);
    const details = rows.map((r) => r.detail).join('; ');
    if (process.env.BEATLY_QUERY_PLANS) console.log(`${label}: ${details}`);
    expect(details).toMatch(/USING (?:COVERING )?INDEX/);
    expect(details).not.toMatch(/TEMP B-TREE/);
  });
}

function sorts(table: string, alias: string, map: Record<string, SortSpec>, filters: { label: string; sql: string; params: BindValue[] }[]) {
  for (const key of Object.keys(map)) {
    if (key === 'random') continue; // random() is deliberately computed per row
    for (const filter of filters) {
      checkPlan(`${table}.${key}.${filter.label}`, `SELECT ${alias}.* FROM ${table} ${alias} ${filter.sql}
        ORDER BY ${orderBy(key, map, key)} LIMIT 150 OFFSET 0`, filter.params);
    }
  }
}

describe('screen list sorts use complete ordering indexes', () => {
  const plain = { label: 'all', sql: '', params: [] };
  sorts('songs', 's', SONG_SORTS, [plain,
    { label: 'liked', ...songWhere({ starredOnly: true }) },
    { label: 'downloaded', ...songWhere({ downloadedOnly: true }) },
    { label: 'genre', ...songWhere({ genre: 'Rock' }, { scanGenre: true }) },
    { label: 'artist', ...songWhere({ artistId: 'ar0' }, { scanArtist: true }) },
  ]);
  sorts('albums', 'a', ALBUM_SORTS, [plain,
    { label: 'liked', ...albumWhere({ starredOnly: true }) },
    { label: 'downloaded', ...albumWhere({ downloadedOnly: true }) },
    { label: 'genre', ...albumWhere({ genre: 'Rock' }, { scanGenre: true }) },
    { label: 'artist', ...albumWhere({ artistId: 'ar0' }, { scanArtist: true }) },
    { label: 'rated', ...albumWhere({ ratedOnly: true }) },
    { label: 'yearRange', ...albumWhere({ fromYear: 2000, toYear: 2024 }) },
  ]);
  sorts('artists', 'ar', ARTIST_SORTS, [plain,
    { label: 'albumArtists', ...artistWhere({ albumArtistsOnly: true }) },
    { label: 'liked', ...artistWhere({ starredOnly: true }) },
    { label: 'downloaded', ...artistWhere({ downloadedOnly: true }) },
  ]);
  sorts('playlists', 'p', PLAYLIST_SORTS, [plain, {
    label: 'downloaded', params: [],
    sql: "WHERE EXISTS (SELECT 1 FROM playlist_entries e JOIN downloads d ON d.song_id = e.song_id WHERE e.playlist_id = p.id AND d.status = 'ready')",
  }]);
  for (const key of Object.keys(GENRE_SORTS)) {
    checkPlan(`genres.${key}`, `SELECT g.* FROM genres g WHERE g.song_count > 0
      ORDER BY ${orderBy<string>(key, GENRE_SORTS, 'songCount')} LIMIT 12`);
  }
  for (const dir of ['asc', 'desc'] as const) {
    checkPlan(`albums.byYear.${dir}`, `SELECT a.* FROM albums a ${albumWhere({ fromYear: 2000, toYear: 2024 }).sql}
      ORDER BY ${orderBy('byYear', ALBUM_SORTS, 'byYear', dir)} LIMIT 37 OFFSET 74`, albumWhere({ fromYear: 2000, toYear: 2024 }).params);
  }
  checkPlan('albumSongs.discTrack', `SELECT s.* FROM songs s WHERE s.album_id = ? ORDER BY
    COALESCE(s.disc, 1), COALESCE(s.track, 1000000), s.sort_title, s.id`, ['al0']);
});

// The lookup form must reach rows through an index, never by walking the whole table. A walk in
// sort-index order still says "USING INDEX", which is how the artist screen's full scan slipped past
// the checks above; here any SCAN of the outer table fails.
function checkLookup(label: string, sql: string, params: BindValue[]) {
  test(label, async () => {
    const rows = await conn.getAllAsync<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`, params);
    const details = rows.map((r) => r.detail).join('; ');
    if (process.env.BEATLY_QUERY_PLANS) console.log(`${label}: ${details}`);
    expect(details).toMatch(/SEARCH [sa] USING/);
    expect(details).not.toMatch(/\bSCAN [sa]\b/);
  });
}

describe('artist and small-genre filters look rows up instead of scanning', () => {
  const songFilters = [{ label: 'artist', f: { artistId: 'ar0' } }, { label: 'genre', f: { genre: 'Rock' } }];
  for (const key of Object.keys(SONG_SORTS)) {
    if (key === 'random') continue;
    for (const { label, f } of songFilters) {
      const w = songWhere(f);
      checkLookup(`songs.${key}.${label}`, `SELECT s.* FROM songs s ${w.sql}
        ORDER BY ${orderBy<string>(key, SONG_SORTS, key)} LIMIT 150`, w.params);
    }
  }
  for (const key of Object.keys(ARTIST_SONG_SORTS)) {
    const w = songWhere({ artistId: 'ar0' });
    checkLookup(`artistSongs.${key}`, `SELECT s.* FROM songs s ${w.sql}
      ORDER BY ${orderBy<string>(key, ARTIST_SONG_SORTS, 'album')} LIMIT 150`, w.params);
  }
  for (const key of Object.keys(ALBUM_SORTS)) {
    if (key === 'random') continue;
    for (const { label, f } of [{ label: 'artist', f: { artistId: 'ar0' } }, { label: 'genre', f: { genre: 'Rock' } }]) {
      const w = albumWhere(f);
      checkLookup(`albums.${key}.${label}`, `SELECT a.* FROM albums a ${w.sql}
        ORDER BY ${orderBy<string>(key, ALBUM_SORTS, key)} LIMIT 150`, w.params);
    }
  }
  checkLookup('songs.count.artist', `SELECT COUNT(*) FROM songs s ${songWhere({ artistId: 'ar0' }).sql}`, songWhere({ artistId: 'ar0' }).params);
  checkLookup('albums.count.genre', `SELECT COUNT(*) FROM albums a ${albumWhere({ genre: 'Rock' }).sql}`, albumWhere({ genre: 'Rock' }).params);
});

describe('lookup and scan forms of a filter return the same rows', () => {
  async function ids(table: string, alias: string, where: { sql: string; params: BindValue[] }, order: string) {
    const rows = await conn.getAllAsync<{ id: string }>(`SELECT ${alias}.id FROM ${table} ${alias} ${where.sql} ORDER BY ${order}`, where.params);
    return rows.map((r) => r.id);
  }
  test('songs, every sort, artist and genre', async () => {
    const artists = await conn.getAllAsync<{ id: string }>('SELECT DISTINCT artist_id AS id FROM song_artists LIMIT 6');
    const filters = [...artists.map((a) => ({ artistId: a.id })), { genre: 'Rock' }, { genre: 'rock' }, { genre: 'No Such Genre' }];
    for (const key of Object.keys(SONG_SORTS)) {
      if (key === 'random') continue;
      const order = orderBy<string>(key, SONG_SORTS, key);
      for (const f of filters) {
        const lookup = await ids('songs', 's', songWhere(f), order);
        expect(await ids('songs', 's', songWhere(f, { scanArtist: true, scanGenre: true }), order)).toEqual(lookup);
      }
    }
    expect((await ids('songs', 's', songWhere({ artistId: artists[0].id }), 's.id')).length).toBeGreaterThan(0);
  });
  test('albums, every sort, artist and genre', async () => {
    const artists = await conn.getAllAsync<{ id: string }>('SELECT DISTINCT artist_id AS id FROM album_artists LIMIT 6');
    const filters = [...artists.map((a) => ({ artistId: a.id })), { genre: 'Rock' }, { genre: 'No Such Genre' }];
    for (const key of Object.keys(ALBUM_SORTS)) {
      if (key === 'random') continue;
      const order = orderBy<string>(key, ALBUM_SORTS, key);
      for (const f of filters) {
        const lookup = await ids('albums', 'a', albumWhere(f), order);
        expect(await ids('albums', 'a', albumWhere(f, { scanArtist: true, scanGenre: true }), order)).toEqual(lookup);
      }
    }
  });
  test('artistSongs returns the same songs as the old OR query', async () => {
    const artists = await conn.getAllAsync<{ id: string }>('SELECT DISTINCT artist_id AS id FROM song_artists LIMIT 6');
    for (const { id } of artists) {
      const old = await conn.getAllAsync<{ id: string }>(`SELECT s.id FROM songs s
        WHERE s.artist_id = ? OR EXISTS (SELECT 1 FROM song_artists sa WHERE sa.song_id = s.id AND sa.artist_id = ?)
        ORDER BY ${orderBy<string>('album', ARTIST_SONG_SORTS, 'album')}`, [id, id]);
      expect((await artistSongs(id)).map((r) => r.id)).toEqual(old.map((r) => r.id));
    }
  });
});

describe('the filter plan follows how much of the library a filter matches', () => {
  test('a genre covering a large share of a small library walks the sort index for a first page', async () => {
    const total = (await conn.getFirstAsync<{ n: number }>('SELECT max(rowid) AS n FROM songs'))!.n;
    const rock = (await conn.getFirstAsync<{ n: number }>("SELECT song_count AS n FROM genres WHERE name = 'Rock'"))!.n;
    const plan = await songFilterPlan({ genre: 'Rock' }, 1);
    expect(plan.scanGenre).toBe(rock * rock * 7 > total);
    expect(await songFilterPlan({ genre: 'No Such Genre' }, 150)).toEqual({ scanArtist: false, scanGenre: false });
    expect(await songFilterPlan({ genre: 'Rock' }, 150, 'random')).toEqual({});
    expect(await songFilterPlan({}, 150)).toEqual({});
  });
  test('a whole-library window always looks rows up', async () => {
    expect(await songFilterPlan({ artistId: 'ar0', genre: 'Rock' }, 100_000)).toEqual({ scanArtist: false, scanGenre: false });
    expect(await albumFilterPlan({ artistId: 'ar0', genre: 'Rock' }, 50_000)).toEqual({ scanArtist: false, scanGenre: false });
  });
});
