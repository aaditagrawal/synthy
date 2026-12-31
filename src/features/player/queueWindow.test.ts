import { beforeEach, describe, expect, test } from 'bun:test';

import { detachCurrentDb, setCurrentDb, type SQLiteDatabase } from '@/db/core';
import { migrate } from '@/db/schema';
import { runSync } from '@/db/syncEngine';
import { createBunDb } from '@/db/testing/bunSqlite';
import { fakeClient, makeLibrary } from '@/db/testing/fakeServer';

import { totalDuration } from './queueOps';
import { queueDurationSuffix, rowWindow, suffixSums, upcomingFrom, visibleRange, windowSongIds, WINDOW_BLOCK, WINDOW_MARGIN } from './queueWindow';

describe('rowWindow', () => {
  test('covers the visible rows plus the margin, aligned to blocks and clamped to the list', () => {
    const w = rowWindow({ first: 100, last: 112 }, 50_000);
    expect(w.first).toBeLessThanOrEqual(100 - WINDOW_MARGIN);
    expect(w.last).toBeGreaterThanOrEqual(112 + WINDOW_MARGIN);
    expect(w.first % WINDOW_BLOCK).toBe(0);
    expect((w.last + 1) % WINDOW_BLOCK).toBe(0);
    expect(rowWindow({ first: 0, last: 10 }, 5)).toEqual({ first: 0, last: 4 });
    expect(rowWindow({ first: 0, last: 10 }, 0)).toEqual({ first: 0, last: -1 });
  });

  test('stays the same while scrolling inside a block (no re-read per frame)', () => {
    const a = rowWindow({ first: 41, last: 53 }, 50_000);
    const b = rowWindow({ first: 44, last: 56 }, 50_000);
    expect(b).toEqual(a);
  });

  test('stays small at the end of a huge queue', () => {
    const w = rowWindow({ first: 49_990, last: 49_999 }, 50_000);
    expect(w.last).toBe(49_999);
    expect(w.last - w.first).toBeLessThan(2 * (WINDOW_MARGIN + WINDOW_BLOCK) + 10);
  });
});

describe('visibleRange', () => {
  test('ignores non-viewable and unindexed tokens', () => {
    expect(visibleRange([{ index: 7, isViewable: true }, { index: 3, isViewable: true }, { index: 20, isViewable: false }, { index: null }])).toEqual({ first: 3, last: 7 });
    expect(visibleRange([])).toBeNull();
  });
});

describe('windowSongIds', () => {
  const rows = Array.from({ length: 50_000 }, (_, i) => (i === 0 ? { header: true } : { songId: `s${i % 7_000}` }));
  const songIdOf = (r: { songId?: string }) => r.songId ?? null;

  test('reads only the window (plus pinned ids), never the whole queue', () => {
    const ids = windowSongIds(rows, { first: 0, last: 79 }, songIdOf, ['cur', null, 's1']);
    expect(ids[0]).toBe('cur');
    expect(ids.length).toBe(1 + 79);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test('clamps to the rows that exist', () => {
    expect(windowSongIds(rows.slice(0, 3), { first: 0, last: 100 }, songIdOf)).toEqual(['s1', 's2']);
  });
});

describe('queueDurationSuffix', () => {
  let conn: SQLiteDatabase;
  beforeEach(async () => {
    await detachCurrentDb();
    conn = createBunDb();
    await migrate(conn);
    setCurrentDb(conn, 'test');
    const { client } = fakeClient(makeLibrary());
    await runSync(conn, client);
  });

  test('matches summing the upcoming rows in JS, counting repeats and skipping unknown songs', async () => {
    const rows = await conn.getAllAsync<{ id: string; duration: number }>('SELECT id, duration FROM songs ORDER BY id LIMIT 8');
    const dur = new Map(rows.map((r) => [r.id, r.duration]));
    const queue = [...rows.map((r) => r.id), 'missing', rows[1].id, rows[2].id];
    const suffix = await queueDurationSuffix(JSON.stringify(queue));
    expect(suffix.length).toBe(queue.length + 1);
    for (const index of [-1, 0, 3, queue.length - 2, queue.length - 1, queue.length + 5]) {
      expect(upcomingFrom(suffix, index)).toBe(totalDuration(queue.slice(index + 1).map((id) => dur.get(id))));
    }
    expect(upcomingFrom(await queueDurationSuffix('[]'), -1)).toBe(0);
  });

  test('suffixSums ignores non-positive and non-numeric values', () => {
    expect([...suffixSums(['10', '0', '-3', 'x', '5.5'])]).toEqual([15.5, 5.5, 5.5, 5.5, 5.5, 0]);
  });
});
