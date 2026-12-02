import { afterEach, beforeEach, expect, test } from 'bun:test';
import { detachCurrentDb, setCurrentDb, type SQLiteDatabase } from './core';
import { allSongsForMix, getSong } from './repo/songs';
import { mapSongs, writeSongs } from './repo/library';
import { MIGRATIONS, migrate } from './schema';
import { refreshAlbumWith, refreshPlaylistWith, runSync } from './syncEngine';
import { createBunDb } from './testing/bunSqlite';
import { fakeClient, makeLibrary } from './testing/fakeServer';
import { eligibleForScope } from '../mixes/scope';
import { createMixRule, startRule } from '../mixes/rules';

let conn: SQLiteDatabase;
beforeEach(async () => { await detachCurrentDb(); conn = createBunDb(); await migrate(conn); setCurrentDb(conn, 'test'); });
afterEach(async () => { await detachCurrentDb(); await conn.closeAsync(); });

test('R2-F03 full/light/playlist/album detail imports never join the selected-folder mix catalog', async () => {
  const lib = makeLibrary(2, 2);
  const outside = lib.songs[2];
  const server = fakeClient(lib).client;
  const client = { ...server, search3: async (...args: Parameters<typeof server.search3>) => {
    const result = await server.search3(...args);
    return { ...result, song: result.song.filter(s => s.id !== 's2' && s.id !== 's3') };
  } };
  // Playlists and album details remain account-wide, unlike search3's folder catalog.
  lib.playlists[0].entry = [lib.songs[0], outside]; lib.playlists[0].songCount = 2;
  await runSync(conn, client, { musicFolderId: 1 });
  const ids = async () => (await allSongsForMix()).map(t => t.id);
  expect(await ids()).toEqual(['s0', 's1']);
  await refreshPlaylistWith(conn, client, lib.playlists[0].id);
  expect(await getSong('s2')).not.toBeNull();
  expect(await ids()).toEqual(['s0', 's1']);
  await refreshAlbumWith(conn, client, lib.albums[1].id);
  expect(await getSong('s3')).not.toBeNull();
  expect(await ids()).toEqual(['s0', 's1']);
  await runSync(conn, client, { musicFolderId: 1 });
  expect(await ids()).toEqual(['s0', 's1']);
  const tracks = (await allSongsForMix()).map(t => ({ ...t, accountId: 'test' }));
  const scope = { accountId: 'test', musicFolderId: 1, offline: false, readyIds: new Set<string>() };
  expect(tracks.every(eligibleForScope(scope))).toBe(true);
  expect(tracks.some(eligibleForScope({ ...scope, musicFolderId: 2 }))).toBe(false);
  const result = startRule(createMixRule({ name: 'Scoped', mode: 'random' }), tracks, [], { scope, learnFromHistory: false });
  expect(result.result.songIds.sort()).toEqual(['s0', 's1']);

  // A failed promotion preserves membership alongside the original songs and folder metadata.
  await conn.execAsync("CREATE TRIGGER reject_membership BEFORE INSERT ON mix_catalog BEGIN SELECT RAISE(ABORT, 'failed promotion'); END");
  await expect(runSync(conn, server, { musicFolderId: 2 })).rejects.toThrow('failed promotion');
  expect(await ids()).toEqual(['s0', 's1']);
  expect((await allSongsForMix()).every(t => t.musicFolderId === '1')).toBe(true);
  await conn.execAsync('DROP TRIGGER reject_membership');
  await runSync(conn, server, { musicFolderId: 2 });
  expect(await ids()).toEqual(['s0', 's1', 's2', 's3']);
  expect((await allSongsForMix()).every(t => t.musicFolderId === '2')).toBe(true);
});

test('R2-F03 migration refuses to infer folder membership from previously contaminated rows', async () => {
  await detachCurrentDb(); await conn.closeAsync(); conn = createBunDb();
  for (const m of MIGRATIONS.filter(m => m.version <= 3)) await conn.execAsync(m.sql);
  await conn.execAsync('PRAGMA user_version = 3'); setCurrentDb(conn, 'test');
  await writeSongs(conn, mapSongs(makeLibrary(1, 1).songs, 1));
  await conn.runAsync("INSERT INTO meta(key, value) VALUES ('lastFullSyncAt', ?)", [String(Date.now())]);
  await conn.runAsync("INSERT INTO meta(key, value) VALUES ('musicFolderId', '1')");
  expect(MIGRATIONS.some(m => m.version === 4)).toBe(true);
  await migrate(conn);
  expect(await allSongsForMix()).toEqual([]);
  expect(await getSong('s0')).not.toBeNull();
  const out = await runSync(conn, fakeClient(makeLibrary(1, 1)).client, { musicFolderId: 1 });
  expect(out.kind).toBe('full');
  expect((await allSongsForMix()).map(t => t.id)).toEqual(['s0']);
});


test('R2-F03 catalog membership only includes accepted song rows', async () => {
  const lib = makeLibrary(1, 1);
  lib.songs.push({ ...lib.songs[0], id: 'directory', isDir: true, starred: undefined });
  lib.songs.push({ ...lib.songs[0], id: 'podcast', mediaType: 'podcast', starred: undefined });
  await runSync(conn, fakeClient(lib).client, { musicFolderId: 1 });
  expect((await allSongsForMix()).map(t => t.id)).toEqual(['s0']);
});
