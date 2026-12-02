import { afterEach, beforeEach, expect, test } from 'bun:test';
import { detachCurrentDb, invalidate, setCurrentDb } from '@/db/core';
import { allSongsForMix } from '@/db/repo/songs';
import { CONNECTION_PRAGMAS, migrate } from '@/db/schema';
import { runSync } from '@/db/syncEngine';
import { createBunDb } from '@/db/testing/bunSqlite';
import { fakeClient, makeLibrary } from '@/db/testing/fakeServer';
import { notPlayedLately } from '@/mixes/shelves';
import { engineScope, scopeTracks } from './mixScope';
import { loadMixInput } from './mixInput';

let conn: ReturnType<typeof createBunDb>;
beforeEach(async () => {
  conn = createBunDb();
  await conn.execAsync(CONNECTION_PRAGMAS); await migrate(conn);
  setCurrentDb(conn, 'home-input');
  await runSync(conn, fakeClient(makeLibrary()).client);
});
afterEach(async () => { await detachCurrentDb(); await conn.closeAsync(); });

test('saved daily loads just its songs and qualifying history; generation retains the full catalog', async () => {
  await conn.runAsync("INSERT INTO history(song_id,played_at,listened_ms,completed,skipped,end_reason) VALUES('s5',1,30000,0,0,'ended'),('s6',2,1000,0,1,'skip')");
  const partial = await loadMixInput(['s0','missing']);
  expect(partial.tracks.map(t => t.id)).toEqual(['s0','s5']);
  expect(partial.history).toHaveLength(2);
  const full = await loadMixInput();
  expect(full.tracks).toHaveLength(30);
  expect(notPlayedLately(partial.tracks,partial.history)).toEqual(notPlayedLately(full.tracks,full.history));
  const calls = conn.stats.calls;
  expect((await loadMixInput(['s0'])).tracks).toBe(full.tracks);
  expect(conn.stats.calls).toBe(calls);
});

test('bounded and full inputs preserve folder and offline eligibility and reject non-catalog rows', async () => {
  await conn.execAsync("UPDATE mix_catalog SET music_folder_id='2' WHERE song_id IN ('s0','s1'); DELETE FROM mix_catalog WHERE song_id='s2'");
  const subset = await loadMixInput(['s0','s1','s2','s3']);
  expect(subset.tracks.map(t=>t.id)).toEqual(['s0','s1','s3']);
  const full = await loadMixInput();
  for (const offline of [false,true]) for (const musicFolderId of [null,2,3]) {
    const scope = {offline,musicFolderId};
    const ids = new Set(['s0','s1','s2','s3']);
    const expected = scopeTracks(full.tracks,engineScope('home-input',scope,full.tracks)).filter(t=>ids.has(t.id));
    expect(scopeTracks(subset.tracks,engineScope('home-input',scope,subset.tracks))).toEqual(expected);
  }
  expect(await allSongsForMix([])).toEqual([]);
});

test('a catalog invalidation refreshes saved rows and never retains a removed membership', async () => {
  expect((await loadMixInput(['s0'])).tracks).toHaveLength(1);
  await conn.execAsync("DELETE FROM mix_catalog WHERE song_id='s0'"); invalidate('songs');
  expect((await loadMixInput(['s0'])).tracks).toEqual([]);
});

test('an account switch during the history read cannot query or tag the next account', async () => {
  const read = conn.getAllAsync.bind(conn);
  let release: (()=>void) | undefined;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let began: (()=>void) | undefined;
  const started = new Promise<void>(resolve => { began = resolve; });
  conn.getAllAsync = async <T>(sql: string): Promise<T[]> => {
    if (sql.includes('FROM history')) { began?.(); await gate; }
    return read<T>(sql);
  };
  const pending = loadMixInput(['s0']);
  await started;
  setCurrentDb(conn,'another-account'); release?.();
  await expect(pending).rejects.toThrow('account changed');
});
