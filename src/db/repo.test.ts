import { beforeEach, describe, expect, test } from 'bun:test';

import { detachCurrentDb, invalidate, onAfterOpen, prepareCurrentDb, setCurrentDb, subscribe, transaction, withWriteLock, type SQLiteDatabase } from './core';
import { GC_MS, getEntry } from './queryCache';
import { bumpPlay, setRatingLocal, setStarredLocal } from './repo/annotations';
import { getAlbum } from './repo/albums';
import {
  addPin,
  deleteDownloads,
  downloadStats,
  getDownload,
  hasPin,
  listDownloads,
  listPins,
  readyCount,
  removePin,
  upsertDownload,
  upsertDownloads,
} from './repo/downloads';
import { clearHistory, HISTORY_CAP, historyCount, listenEvents, listeningStats, recentSongs, recordListen, trendingAlbums } from './repo/history';
import { deleteLyricsCache, getLyricsCache, putLyricsCache } from './repo/lyrics';
import { countOutbox, deleteOutbox, dueOutbox, enqueueOutbox, markOutboxFailed, nextOutboxRetryAt, outboxBackoff, pruneOutbox } from './repo/outbox';
import { deletePlaylistLocal, getPlaylist, playlistSongIds, savePlaylistLocal } from './repo/playlists';
import { libraryCounts, likedSongs, randomAlbums } from './repo/shelves';
import { allSongsForMix, getSong, listSongs } from './repo/songs';
import { migrate, SCHEMA_VERSION } from './schema';
import { runSync } from './syncEngine';
import { createBunDb } from './testing/bunSqlite';
import { fakeClient, makeLibrary } from './testing/fakeServer';

let conn: SQLiteDatabase;

beforeEach(async () => {
  await detachCurrentDb();
  conn = createBunDb();
  await migrate(conn);
  setCurrentDb(conn, 'test');
});

async function seed() {
  const lib = makeLibrary();
  const { client } = fakeClient(lib);
  await runSync(conn, client);
  return lib;
}

const tick = () => new Promise((r) => setTimeout(r, 0));

describe('schema', () => {
  test('migrate is idempotent and records the version', async () => {
    expect(await migrate(conn)).toBe(SCHEMA_VERSION);
    const v = await conn.getFirstAsync<{ user_version: number }>('PRAGMA user_version');
    expect(v?.user_version).toBe(SCHEMA_VERSION);
  });

  test('every sort column is indexed', async () => {
    const idx = await conn.getAllAsync<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'index'");
    const names = new Set(idx.map((i) => i.name));
    for (const n of ['songs_title', 'songs_artist', 'songs_year', 'songs_created', 'songs_starred', 'songs_play_count', 'songs_played', 'albums_name', 'albums_artist', 'albums_year', 'albums_created', 'albums_starred', 'albums_play_count', 'albums_played', 'artists_name', 'history_played']) {
      expect(names.has(n)).toBe(true);
    }
  });

  test('a newer schema is refused', async () => {
    await conn.execAsync('PRAGMA user_version = 999');
    await expect(migrate(conn)).rejects.toThrow('newer Synthy');
  });
});

describe('core', () => {
  test('account preparation waits for service indexes before returning', async () => {
    const phases: string[] = [];
    const remove = onAfterOpen(async () => {
      phases.push('load');
      await tick();
      phases.push('ready');
    });
    try {
      const preparing = prepareCurrentDb();
      expect(phases).toEqual(['load']);
      await preparing;
      phases.push('player');
      expect(phases).toEqual(['load', 'ready', 'player']);
    } finally { remove(); }
  });
  test('transaction rolls back on error and the lock keeps going', async () => {
    await expect(
      transaction(async (c) => {
        await c.runAsync("INSERT INTO meta (key, value) VALUES ('x', '1')");
        throw new Error('nope');
      }),
    ).rejects.toThrow('nope');
    expect(await conn.getFirstAsync("SELECT value FROM meta WHERE key = 'x'")).toBeNull();
    await withWriteLock((c) => c.runAsync("INSERT INTO meta (key, value) VALUES ('x', '2')"));
    expect(await conn.getFirstAsync<{ value: string }>("SELECT value FROM meta WHERE key = 'x'")).toEqual({ value: '2' });
  });

  test('writes are serialized in FIFO order', async () => {
    const order: number[] = [];
    await Promise.all(
      [1, 2, 3].map((n) =>
        withWriteLock(async () => {
          await tick();
          order.push(n);
        }),
      ),
    );
    expect(order).toEqual([1, 2, 3]);
  });

  test('invalidations are coalesced and filtered by table', async () => {
    let songs = 0;
    let history = 0;
    const a = subscribe(['songs', 'albums'], () => songs++);
    const b = subscribe(['history'], () => history++);
    invalidate('songs');
    invalidate('albums', 'songs');
    await tick();
    expect(songs).toBe(1);
    expect(history).toBe(0);
    a();
    b();
  });
});

describe('history', () => {
  test('records, caps at 2,000 and aggregates', async () => {
    await seed();
    const now = Date.UTC(2026, 9, 25);
    for (let i = 0; i < HISTORY_CAP + 5; i++) {
      await recordListen({ songId: `s${i % 10}`, playedAt: now - (HISTORY_CAP + 5 - i) * 60_000, listenedMs: 60_000, completed: true, skipped: false, endReason: 'ended' });
    }
    expect(await historyCount()).toBe(HISTORY_CAP);
    const events = await listenEvents();
    expect(events[0].playedAt).toBe(now - HISTORY_CAP * 60_000);
    expect(events.at(-1)?.trackId).toBe(`s${(HISTORY_CAP + 4) % 10}`);
    const recent = await recentSongs(3);
    expect(recent.map((s) => s.id)).toEqual(['s4', 's3', 's2']);
    const stats = await listeningStats({ now });
    expect(stats.listens).toBe(HISTORY_CAP);
    expect(stats.distinctSongs).toBe(10);
    expect(stats.topAlbums[0].id).toBe('al0');
    await clearHistory();
    expect(await historyCount()).toBe(0);
  });

  test('trending ranks by qualifying listens in the window and fills from play counts', async () => {
    await seed();
    const now = Date.UTC(2026, 9, 25);
    await recordListen({ songId: 's10', playedAt: now - 1000, listenedMs: 200_000, completed: true, skipped: false, endReason: 'ended' });
    await recordListen({ songId: 's11', playedAt: now - 2000, listenedMs: 200_000, completed: true, skipped: false, endReason: 'ended' });
    await recordListen({ songId: 's0', playedAt: now - 3000, listenedMs: 40_000, completed: false, skipped: false, endReason: 'transition' });
    await recordListen({ songId: 's5', playedAt: now - 4000, listenedMs: 5_000, completed: false, skipped: true, endReason: 'skip' });
    await recordListen({ songId: 's25', playedAt: now - 20 * 86_400_000, listenedMs: 200_000, completed: true, skipped: false, endReason: 'ended' });
    const t = await trendingAlbums({ now, limit: 4 });
    expect(t[0]).toMatchObject({ id: 'al2', recentPlays: 2 });
    expect(t[1]).toMatchObject({ id: 'al0', recentPlays: 1 });
    expect(t.length).toBe(4);
    expect(t.slice(2).every((a) => a.recentPlays === 0 && a.playCount > 0)).toBe(true);
    expect(t.map((a) => a.id)).not.toContain('al1'); // skipped listen does not count
    const onlyLocal = await trendingAlbums({ now, fill: false });
    expect(onlyLocal.map((a) => a.id)).toEqual(['al2', 'al0']);
  });
});

describe('annotations', () => {
  test('star, rating and play bumps', async () => {
    await seed();
    await setStarredLocal('song', 's2', Date.UTC(2026, 9, 25));
    expect((await getSong('s2'))?.starredAt).toBe('2026-10-25T00:00:00.000Z');
    expect((await likedSongs())[0].id).toBe('s2');
    await setStarredLocal('song', ['s2'], null);
    expect((await getSong('s2'))?.starredAt).toBeNull();
    await setRatingLocal('album', 'al1', 9);
    expect((await getAlbum('al1'))?.userRating).toBe(5);
    const before = await getSong('s3');
    const albumBefore = await getAlbum('al0');
    await bumpPlay('s3', '2027-01-01T00:00:00Z');
    expect((await getSong('s3'))?.playCount).toBe((before?.playCount ?? 0) + 1);
    expect((await getSong('s3'))?.playedAt).toBe('2027-01-01T00:00:00.000Z');
    expect((await getAlbum('al0'))?.playCount).toBe((albumBefore?.playCount ?? 0) + 1);
  });
});

describe('downloads rows', () => {
  test('upsert patches only given fields', async () => {
    await upsertDownload({ songId: 'a', qualityKey: 'original', pinnedBy: ['album:al0', 'album:al0'] });
    let row = await getDownload('a');
    expect(row).toMatchObject({ status: 'queued', qualityKey: 'original', bytes: 0, pinnedBy: ['album:al0'], attempts: 0 });
    await upsertDownload({ songId: 'a', status: 'downloading', totalBytes: 100 });
    await upsertDownload({ songId: 'a', status: 'ready', bytes: 100, fileUri: 'file:///x/a.flac' });
    row = await getDownload('a');
    expect(row).toMatchObject({ status: 'ready', qualityKey: 'original', bytes: 100, totalBytes: 100, fileUri: 'file:///x/a.flac', pinnedBy: ['album:al0'] });
    await upsertDownloads([
      { songId: 'b', status: 'failed', error: 'HTTP 503', attempts: 2, retryAt: 5 },
      { songId: 'c' },
    ]);
    expect((await listDownloads({ status: ['queued', 'failed'] })).map((r) => r.songId)).toEqual(['b', 'c']);
    const stats = await downloadStats();
    expect(stats.byStatus).toMatchObject({ ready: 1, failed: 1, queued: 1 });
    expect(stats.readyBytes).toBe(100);
    expect(await readyCount(['a', 'b', 'zzz'])).toBe(1);
    await deleteDownloads(['a', 'b']);
    expect((await listDownloads()).map((r) => r.songId)).toEqual(['c']);
  });

  test('downloadedOnly filters and counts', async () => {
    await seed();
    await upsertDownload({ songId: 's1', status: 'ready', bytes: 10 });
    await upsertDownload({ songId: 's2', status: 'downloading' });
    expect((await listSongs({ downloadedOnly: true })).map((s) => s.id)).toEqual(['s1']);
    expect((await libraryCounts()).downloadedSongs).toBe(1);
  });

  test('pins', async () => {
    await addPin('album', 'al0');
    await addPin('album', 'al0');
    await addPin('liked', '');
    expect(await hasPin('album', 'al0')).toBe(true);
    expect((await listPins()).length).toBe(2);
    await removePin('album', 'al0');
    expect(await hasPin('album', 'al0')).toBe(false);
  });
});

describe('outbox', () => {
  test('dedupes, schedules with backoff and deletes', async () => {
    expect(await enqueueOutbox({ id: 'k1', kind: 'scrobble', payload: { id: 's1', time: 1 }, createdAt: 100 })).toBe(true);
    expect(await enqueueOutbox({ id: 'k1', kind: 'scrobble', payload: { id: 's1', time: 1 } })).toBe(false);
    await enqueueOutbox({ id: 'k2', kind: 'scrobble', payload: { id: 's2', time: 2 }, createdAt: 200 });
    expect((await dueOutbox<{ id: string }>({ now: 1000 })).map((r) => r.payload.id)).toEqual(['s1', 's2']);
    await markOutboxFailed('k1', 5_000);
    expect((await dueOutbox({ now: 1000 })).map((r) => r.id)).toEqual(['k2']);
    expect(await nextOutboxRetryAt()).toBe(0);
    await deleteOutbox('k2');
    expect(await nextOutboxRetryAt()).toBe(5_000);
    expect(await countOutbox('scrobble')).toBe(1);
    expect(await pruneOutbox(150)).toBe(1);
    expect(await countOutbox()).toBe(0);
  });

  test('backoff doubles from 30 s and caps at 6 h', () => {
    expect(outboxBackoff(1)).toBe(30_000);
    expect(outboxBackoff(2)).toBe(60_000);
    expect(outboxBackoff(30)).toBe(6 * 3_600_000);
  });

  test('failed delivery remains durable and is withheld until its next exponential retry', async () => {
    await enqueueOutbox({ id: 'retry', kind: 'scrobble', payload: { songId: 's0', time: 1 } });
    const start = Date.now();
    await markOutboxFailed('retry');
    const first = await nextOutboxRetryAt('scrobble');
    expect(first).toBeGreaterThanOrEqual(start + 30_000);
    expect(await dueOutbox({ now: start, kind: 'scrobble' })).toEqual([]);
    expect((await dueOutbox({ now: first!, kind: 'scrobble' }))[0].attempts).toBe(1);
    await markOutboxFailed('retry');
    const second = await nextOutboxRetryAt('scrobble');
    expect(second).toBeGreaterThanOrEqual(start + 60_000);
    expect((await dueOutbox({ now: second!, kind: 'scrobble' }))[0].attempts).toBe(2);
  });
});

describe('lyrics cache', () => {
  test('put/get/delete', async () => {
    await putLyricsCache('s1', { docs: [] }, 10);
    expect(await getLyricsCache('s1')).toEqual({ songId: 's1', fetchedAt: 10, payload: { docs: [] } });
    await deleteLyricsCache('s1');
    expect(await getLyricsCache('s1')).toBeNull();
  });
});

describe('playlists local', () => {
  test('save and delete a confirmed playlist', async () => {
    const lib = await seed();
    await savePlaylistLocal({
      id: 'p9',
      name: 'New',
      owner: 'tester',
      songCount: 2,
      duration: 10,
      created: '2026-10-25T00:00:00Z',
      changed: '2026-10-25T00:00:00Z',
      readonly: false,
      entry: [lib.songs[4], lib.songs[4]],
    });
    expect(await playlistSongIds('p9')).toEqual(['s4', 's4']);
    await deletePlaylistLocal('p9');
    expect(await getPlaylist('p9')).toBeNull();
  });
});

test('randomAlbums is stable for a seed', async () => {
  await seed();
  const a = await randomAlbums(4, 100);
  const b = await randomAlbums(4, 100);
  expect(a.map((x) => x.id)).toEqual(b.map((x) => x.id));
  expect(new Set(a.map((x) => x.id)).size).toBe(4);
});

describe('query cache', () => {
  test('clears old-account data and ignores its pending result after switching databases', async () => {
    let resolve!: (v: string) => void;
    const old = getEntry(['account-query'], ['songs'], async () => new Promise<string>((r) => { resolve = r; }));
    const stop = old.subscribe(() => undefined);
    await detachCurrentDb();
    const other = createBunDb();
    await migrate(other);
    setCurrentDb(other, 'other');
    resolve('private old account');
    await tick();
    expect(old.getSnapshot().data).toBeUndefined();
    const next = getEntry(['account-query'], ['songs'], async () => 'new account');
    expect(next).not.toBe(old);
    const stopNext = next.subscribe(() => undefined);
    await tick();
    expect(next.getSnapshot().data).toBe('new account');
    stop(); stopNext();
  });
  test('runs on subscribe, reruns on invalidation, keeps data while reloading, drops stale results', async () => {
    let n = 0;
    const resolvers: ((v: number) => void)[] = [];
    const entry = getEntry(['test-q'], ['songs'], () => {
      n++;
      return new Promise<number>((r) => resolvers.push(r));
    });
    const seen: { data: number | undefined; loading: boolean }[] = [];
    const unsub = entry.subscribe(() => seen.push({ data: entry.getSnapshot().data, loading: entry.getSnapshot().loading }));
    expect(n).toBe(1);
    resolvers[0](1);
    await tick();
    expect(entry.getSnapshot()).toMatchObject({ data: 1, loading: false, version: 1 });
    invalidate('songs');
    await tick();
    expect(n).toBe(2);
    expect(entry.getSnapshot()).toMatchObject({ data: 1, loading: true });
    invalidate('songs');
    await tick();
    expect(n).toBe(3);
    resolvers[2](3); // newest first
    resolvers[1](2); // stale: ignored
    await tick();
    expect(entry.getSnapshot()).toMatchObject({ data: 3, loading: false });
    invalidate('history');
    await tick();
    expect(n).toBe(3);
    unsub();
    expect(GC_MS).toBeGreaterThan(0);
    // Same key returns the same entry.
    expect(getEntry(['test-q'], ['songs'], async () => 0)).toBe(entry);
  });
});

test('mix projection retains multi-artist spacing names and READY source membership', async () => {
  const lib = await seed();
  await upsertDownload({ songId: 's0', status: 'ready', fileUri: 'music/s0.flac' });
  await upsertDownload({ songId: 's1', status: 'failed' });
  const tracks = await allSongsForMix();
  expect(tracks.find((t) => t.id === 's0')?.artistNames).toEqual(lib.songs[0].artists!.map((a) => a.name));
  expect(tracks.find((t) => t.id === 's0')?.sources).toEqual(['server', 'downloaded']);
  expect(tracks.find((t) => t.id === 's1')?.sources).toEqual(['server']);
});

test('READY membership invalidates cached mix input without catalog invalidation for progress writes', async () => {
  await seed();
  await tick();
  let changes = 0;
  let songs = 0;
  const stop = subscribe(['downloaded'], () => changes++);
  const stopSongs = subscribe(['songs'], () => songs++);
  try {
    await upsertDownload({ songId: 's0', status: 'queued' });
    await upsertDownload({ songId: 's0', status: 'downloading', bytes: 500 });
    await tick();
    expect(changes).toBe(0);
    await upsertDownload({ songId: 's0', status: 'ready', fileUri: 'music/s0.flac' });
    await tick();
    expect(changes).toBe(1);
    await upsertDownload({ songId: 's0', bytes: 1000 });
    await tick();
    expect(changes).toBe(1);
    await deleteDownloads(['s0']);
    await tick();
    expect(changes).toBe(2);
    // Song rows themselves never change with a download.
    expect(songs).toBe(0);
  } finally { stop(); stopSongs(); }
});
