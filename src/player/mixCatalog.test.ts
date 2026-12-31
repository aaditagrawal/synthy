import { beforeEach, expect, test } from 'bun:test';

import { detachCurrentDb, invalidate, setCurrentDb, type SQLiteDatabase } from '../db/core';
import { bumpPlay } from '../db/repo/annotations';
import { upsertDownload } from '../db/repo/downloads';
import { recordListen } from '../db/repo/history';
import { migrate } from '../db/schema';
import { runSync } from '../db/syncEngine';
import { createBunDb } from '../db/testing/bunSqlite';
import { fakeClient, makeLibrary } from '../db/testing/fakeServer';
import type { MixTrack } from '../mixes/types';
import { MixCatalogCache, withPlay } from './mixCatalog';

let conn: SQLiteDatabase;
const tick = () => new Promise((r) => setTimeout(r, 0));

beforeEach(async () => {
  await detachCurrentDb();
  conn = createBunDb();
  await migrate(conn);
  setCurrentDb(conn, 'test');
  const { client } = fakeClient(makeLibrary());
  await runSync(conn, client);
  await tick();
});

test('the radio catalog survives play bumps and patches the played entry in place', async () => {
  const cache = new MixCatalogCache();
  const first = await cache.get();
  expect(cache.loads).toBe(1);
  const before = first.get('s3')!;
  expect(before).toBeDefined();

  await bumpPlay('s3', '2030-01-01T00:00:00Z');
  await recordListen({ songId: 's3', playedAt: Date.now(), listenedMs: 200_000, completed: true, skipped: false, endReason: 'ended' });
  await tick();

  const again = await cache.get();
  expect(cache.loads).toBe(1);
  expect(again).toBe(first);
  const after = again.get('s3')!;
  expect(after).not.toBe(before);
  expect(after.playCount).toBe(before.playCount + 1);
  expect(after.playedAt).toBe(Date.parse('2030-01-01T00:00:00Z'));
  // Matches what a reload would read.
  const fresh = await new MixCatalogCache().get();
  expect(fresh.get('s3')?.playCount).toBe(after.playCount);
  expect(fresh.get('s3')?.playedAt).toBe(after.playedAt);
});

test('download status and READY changes do not reload the catalog', async () => {
  const cache = new MixCatalogCache();
  await cache.get();
  await upsertDownload({ songId: 's0', status: 'downloading' });
  await upsertDownload({ songId: 's0', status: 'ready', fileUri: 'music/s0.flac' });
  await tick();
  await cache.get();
  expect(cache.loads).toBe(1);
});

test('real song changes (sync, account switch) reload it, and later bumps do not touch the old map', async () => {
  const cache = new MixCatalogCache();
  const first = await cache.get();
  invalidate('songs');
  await tick();
  const second = await cache.get();
  expect(cache.loads).toBe(2);
  expect(second).not.toBe(first);
  const oldS1 = first.get('s1');
  await bumpPlay('s1');
  await tick();
  expect(first.get('s1')).toBe(oldS1);
  expect(second.get('s1')?.playCount).toBe((oldS1?.playCount ?? 0) + 1);
  cache.clear();
  await cache.get();
  expect(cache.loads).toBe(3);
});

test('withPlay never moves played-at backwards', () => {
  const t = { id: 'x', playCount: 2, playedAt: Date.parse('2030-01-01T00:00:00Z') } as MixTrack;
  expect(withPlay(t, '2029-01-01T00:00:00Z')).toMatchObject({ playCount: 3, playedAt: t.playedAt });
  expect(withPlay({ ...t, playedAt: null }, '2029-01-01T00:00:00Z').playedAt).toBe(Date.parse('2029-01-01T00:00:00Z'));
});
