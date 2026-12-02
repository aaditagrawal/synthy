import { afterAll, beforeAll, describe, expect, test } from 'bun:test';

import { detachCurrentDb, setCurrentDb, type BindValue } from './core';
import { ALBUM_SORTS, albumWhere } from './repo/albums';
import { ARTIST_SORTS, artistWhere } from './repo/artists';
import { PLAYLIST_SORTS } from './repo/playlists';
import { GENRE_SORTS } from './repo/genres';
import { ARTIST_SONG_SORTS, SONG_SORTS, songWhere } from './repo/songs';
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
    { label: 'genre', ...songWhere({ genre: 'Rock' }) },
  ]);
  sorts('albums', 'a', ALBUM_SORTS, [plain,
    { label: 'liked', ...albumWhere({ starredOnly: true }) },
    { label: 'downloaded', ...albumWhere({ downloadedOnly: true }) },
    { label: 'genre', ...albumWhere({ genre: 'Rock' }) },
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
  for (const key of Object.keys(ARTIST_SONG_SORTS)) {
    checkPlan(`artistSongs.${key}`, `SELECT s.* FROM songs s WHERE s.artist_id = ? OR EXISTS
      (SELECT 1 FROM song_artists sa WHERE sa.song_id = s.id AND sa.artist_id = ?)
      ORDER BY ${orderBy<string>(key, ARTIST_SONG_SORTS, 'album')} LIMIT 150`, ['ar0', 'ar0']);
  }
  checkPlan('albumSongs.discTrack', `SELECT s.* FROM songs s WHERE s.album_id = ? ORDER BY
    COALESCE(s.disc, 1), COALESCE(s.track, 1000000), s.sort_title, s.id`, ['al0']);
});
