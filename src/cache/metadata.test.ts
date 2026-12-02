import { expect, test } from 'bun:test';
import { migrate, MIGRATIONS } from '@/db/schema';
import { createBunDb } from '@/db/testing/bunSqlite';
import { artworkToCheck, getArtwork, recentArtwork, saveArtwork, touchArtwork } from '@/artwork/repository';
import { cachedMetadata, invalidateCachedMetadata } from './metadata';

test('v5 upgrade and complete cache invalidation preserve offline music and personal state', async () => {
  const conn = createBunDb();
  for (const migration of MIGRATIONS.filter(m => m.version <= 5)) await conn.execAsync(migration.sql);
  await conn.execAsync(`PRAGMA user_version = 5;
    INSERT INTO songs(id,title) VALUES ('s','Song');
    INSERT INTO albums(id,name,detail_synced_at) VALUES ('a','Album',123);
    INSERT INTO artists(id,name) VALUES ('ar','Artist');
    INSERT INTO album_info(album_id,fetched_at) VALUES ('a',123);
    INSERT INTO artist_info(artist_id,fetched_at) VALUES ('ar',123);
    INSERT INTO lyrics_cache VALUES ('s',123,'{}');
    INSERT INTO downloads(song_id,status,file_uri,created_at,updated_at) VALUES ('s','ready','music/s.flac',1,1);
    INSERT INTO download_pins VALUES ('album','a',1);
    INSERT INTO starred VALUES ('song','s','2026-01-01');
    INSERT INTO history(song_id,played_at) VALUES ('s',123);
    INSERT INTO outbox VALUES ('queued','scrobble','{}',1,0,0);`);
  await migrate(conn);
  await touchArtwork(conn, ['a'], 10);
  expect(await cachedMetadata(conn)).toEqual({ albums: ['a'], artists: ['ar'], lyrics: ['s'] });
  await invalidateCachedMetadata(conn);
  for (const table of ['songs','albums','artists','downloads','download_pins','starred','history','outbox']) {
    expect((await conn.getFirstAsync<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`))?.n).toBe(1);
  }
  expect(await conn.getFirstAsync('SELECT status,file_uri FROM downloads')).toEqual({ status: 'ready', file_uri: 'music/s.flac' });
  expect(await cachedMetadata(conn)).toEqual({ albums: [], artists: [], lyrics: [] });
  expect(await conn.getFirstAsync("SELECT value FROM meta WHERE key = 'pendingFullSync'")).toEqual({ value: '1' });
  await conn.closeAsync();
});
test('registration preserves validators and saved covers do not overwrite recent-use ordering', async () => {
  const conn = createBunDb(); await migrate(conn);
  const [record] = await touchArtwork(conn, ['a'], 100);
  await saveArtwork(conn, { ...record, revision: 'v2', digest: 'digest', etag: 'etag', fileName: 'local.img', checkedAt: 50 });
  await touchArtwork(conn, ['a'], 0);
  await touchArtwork(conn, ['b'], 10);
  expect(await getArtwork(conn, 'a')).toMatchObject({ usedAt: 100, revision: 'v2', etag: 'etag', checkedAt: 50 });
  expect((await artworkToCheck(conn, 2)).map(r => r.coverArt)).toEqual(['b','a']);
  expect((await recentArtwork(conn, 1))[0].coverArt).toBe('a');
  await conn.closeAsync();
});
