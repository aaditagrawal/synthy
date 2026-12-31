// Which writes invalidate which keys. Play bumps and download status moves are the two most frequent writes in
// the app; they must reach only the readers that depend on them ('plays', 'downloaded'), never every song or
// album reader.
import { beforeEach, describe, expect, test } from 'bun:test';

import { ALL_TABLES, detachCurrentDb, LIBRARY_TABLES, setCurrentDb, subscribe, type SQLiteDatabase, type TableName } from './core';
import { dependsOnPlays, withReadKeys } from './hooks';
import { bumpPlay, onPlayBumped, setStarredLocal } from './repo/annotations';
import { deleteAllDownloads, deleteDownloads, upsertDownload, upsertDownloads } from './repo/downloads';
import { recordListen } from './repo/history';
import { migrate } from './schema';
import { runSync } from './syncEngine';
import { createBunDb } from './testing/bunSqlite';
import { fakeClient, makeLibrary } from './testing/fakeServer';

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

const WATCHED: TableName[] = ['songs', 'albums', 'history', 'plays', 'downloads', 'downloaded', 'starred'];

/** Keys invalidated while `fn` runs (each listener is per key, so the set is exact). */
async function keysOf(fn: () => Promise<unknown>): Promise<string[]> {
  const seen = new Set<string>();
  const offs = WATCHED.map((t) => subscribe([t], () => seen.add(t)));
  try {
    await fn();
    await tick();
  } finally {
    for (const off of offs) off();
  }
  return [...seen].sort();
}

describe('play events', () => {
  test('a play bump invalidates only plays, not songs or albums', async () => {
    expect(await keysOf(() => bumpPlay('s3', '2027-01-01T00:00:00Z'))).toEqual(['plays']);
  });

  test('a finished or skipped track invalidates only history', async () => {
    expect(await keysOf(() => recordListen({ songId: 's1', playedAt: Date.now(), listenedMs: 5_000, completed: false, skipped: true, endReason: 'skip' })))
      .toEqual(['history']);
  });

  test('play bump listeners get the song and ISO time after the write committed', async () => {
    const seen: [string, string][] = [];
    const off = onPlayBumped((id, iso) => seen.push([id, iso]));
    try {
      await bumpPlay('s2', Date.UTC(2027, 0, 2));
    } finally { off(); }
    expect(seen).toEqual([['s2', '2027-01-02T00:00:00.000Z']]);
    const row = await conn.getFirstAsync<{ play_count: number }>('SELECT play_count FROM songs WHERE id = ?', ['s2']);
    expect(row?.play_count).toBeGreaterThan(0);
  });

  test('a like still invalidates songs (unchanged)', async () => {
    expect(await keysOf(() => setStarredLocal('song', 's1', Date.now()))).toEqual(['songs', 'starred']);
  });
});

describe('download events', () => {
  test('status-only moves invalidate downloads, never songs or downloaded', async () => {
    expect(await keysOf(() => upsertDownload({ songId: 's0', status: 'queued' }))).toEqual(['downloads']);
    expect(await keysOf(() => upsertDownload({ songId: 's0', status: 'downloading', bytes: 10 }))).toEqual(['downloads']);
    expect(await keysOf(() => upsertDownload({ songId: 's0', bytes: 20 }))).toEqual(['downloads']);
  });

  test('READY membership changes invalidate downloaded, not songs', async () => {
    expect(await keysOf(() => upsertDownload({ songId: 's0', status: 'ready', fileUri: 'music/s0.flac' }))).toEqual(['downloaded', 'downloads']);
    // Still ready (a byte count or file move): membership did not change.
    expect(await keysOf(() => upsertDownload({ songId: 's0', status: 'ready', bytes: 99 }))).toEqual(['downloads']);
    expect(await keysOf(() => upsertDownloads([{ songId: 's0', status: 'failed' }, { songId: 's1', status: 'queued' }]))).toEqual(['downloaded', 'downloads']);
    expect(await keysOf(() => deleteDownloads(['s1']))).toEqual(['downloaded', 'downloads']);
    expect(await keysOf(() => deleteAllDownloads())).toEqual(['downloaded', 'downloads']);
  });
});

describe('account and sync events', () => {
  test('opening a database and a full sync reach play and READY readers too', async () => {
    expect(ALL_TABLES).toContain('plays');
    expect(ALL_TABLES).toContain('downloaded');
    expect(LIBRARY_TABLES).toContain('plays');
    expect(LIBRARY_TABLES).toContain('downloaded');
    const keys = await keysOf(async () => {
      const next = createBunDb();
      await migrate(next);
      setCurrentDb(next, 'other');
    });
    expect(keys).toEqual([...WATCHED].sort());
  });
});

describe('hook table keys', () => {
  test('play-ordered and played-only lists subscribe to plays', () => {
    expect(dependsOnPlays({ sort: 'playCount' })).toBe(true);
    expect(dependsOnPlays({ sort: 'recent' })).toBe(true);
    expect(dependsOnPlays({ playedOnly: true })).toBe(true);
    expect(dependsOnPlays({ sort: 'title' })).toBe(false);
    expect(dependsOnPlays({})).toBe(false);
  });

  test('withReadKeys adds only the keys a query reads', () => {
    expect(withReadKeys(['songs'], {})).toEqual(['songs']);
    expect(withReadKeys(['songs', 'starred'], { plays: true, downloaded: true })).toEqual(['songs', 'starred', 'plays', 'downloaded']);
    expect(withReadKeys(['albums'], { downloaded: false, plays: false })).toEqual(['albums']);
  });
});
