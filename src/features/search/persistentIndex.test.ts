import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { detachCurrentDb, setCurrentDb, transaction, type SQLiteDatabase } from '@/db/core';
import { migrate, MIGRATIONS } from '@/db/schema';
import { createBunDb } from '@/db/testing/bunSqlite';
import { FuzzyIndex } from '@/search/fuzzy';

import { loadPersistentIndex } from './persistentIndex';
import { searchShards } from './shardedIndex';

let conn: SQLiteDatabase;
let dir: string;
const control = { budgetMs: 0, yieldToHost: async () => {} };
const query = (shards: Parameters<typeof searchShards>[0], q: string) => searchShards(shards, q, { kinds: ['song', 'album', 'artist', 'playlist'], limit: 20 }, control);
async function seed(n = 600) {
  await conn.execAsync('BEGIN');
  for (let i = 0; i < n; i++) await conn.runAsync('INSERT INTO songs(id,title,display_artist,album) VALUES (?,?,?,?)', [`s${i}`, `Song ${i}`, 'Max Richter', 'Four seasons']);
  await conn.runAsync("INSERT INTO albums(id,name,display_artist) VALUES ('a','Four seasons','Max Richter')");
  await conn.runAsync("INSERT INTO artists(id,name) VALUES ('ar','Max Richter')");
  await conn.runAsync("INSERT INTO playlists(id,name,owner) VALUES ('p','Morning songs','me')");
  await conn.execAsync('COMMIT');
}
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'beatly-index-'));
  conn = createBunDb(join(dir, 'account.db'));
  await migrate(conn);
  setCurrentDb(conn, 'test');
});
afterEach(async () => { await detachCurrentDb(); await conn.closeAsync(); rmSync(dir, { recursive: true, force: true }); });

describe('persistent incremental search', () => {
  test('restart restores prepared dictionaries without reading or indexing catalog documents', async () => {
    await seed();
    const cold = await loadPersistentIndex(conn, [], control);
    expect(cold.stats.rebuilt).toBe(6);
    const expected = await query(cold.shards, 'Richtr');
    expect(expected.length).toBeGreaterThan(0);
    await detachCurrentDb(); await conn.closeAsync();
    conn = createBunDb(join(dir, 'account.db')); setCurrentDb(conn, 'test');
    const warm = await loadPersistentIndex(conn, [], control);
    expect(warm.stats).toEqual({ restored: 6, reused: 0, rebuilt: 0, documentsRead: 0 });
    expect(await query(warm.shards, 'Richtr')).toEqual(expected);
  });

  test('play counts, likes, ratings, generation and identical metadata leave the cache unchanged', async () => {
    await seed(); const first = await loadPersistentIndex(conn, [], control);
    await conn.runAsync("UPDATE songs SET play_count=42, user_rating=5, starred_at='today', gen=2, title=title");
    const next = await loadPersistentIndex(conn, first.shards, control);
    expect(next.stats).toEqual({ restored: 0, rebuilt: 0, reused: 6, documentsRead: 0 });
    expect(next.shards.map(s => s.idx)).toEqual(first.shards.map(s => s.idx));
  });

  test('rename rebuilds just one range; deletion/insertion keep later shards and ranking stable', async () => {
    await seed(); const first = await loadPersistentIndex(conn, [], control);
    await conn.runAsync("UPDATE songs SET title='Unusual aurora' WHERE id='s1'");
    const renamed = await loadPersistentIndex(conn, first.shards, control);
    expect(renamed.stats).toEqual({ restored: 0, rebuilt: 1, reused: 5, documentsRead: 256 });
    expect((await query(renamed.shards, 'aurora'))[0]?.id).toBe('s1');
    await conn.runAsync("DELETE FROM songs WHERE id='s1'");
    await conn.runAsync("INSERT INTO songs(id,title) VALUES ('new','Unusual aurora')");
    const next = await loadPersistentIndex(conn, renamed.shards, control);
    expect(next.stats.rebuilt).toBe(2);
    expect(next.shards[1].idx).toBe(renamed.shards[1].idx);
    expect((await query(next.shards, 'aurora')).map(h => h.id)).toEqual(['new']);
  });

  test('corrupt payload rebuilds only that shard', async () => {
    await seed(); const first = await loadPersistentIndex(conn, [], control);
    await conn.runAsync("UPDATE search_shards SET payload='{}' WHERE kind='artist'");
    const next = await loadPersistentIndex(conn, [], control);
    expect(next.stats.rebuilt).toBe(1); expect(next.stats.restored).toBe(5);
    expect(await query(next.shards, 'Richtr')).toEqual(await query(first.shards, 'Richtr'));
  });

  test('rolled-back edits leave cache revisions and results intact', async () => {
    await seed(); const first = await loadPersistentIndex(conn, [], control);
    await expect(transaction(async c => {
      await c.runAsync("UPDATE songs SET title='Discarded'"); throw new Error('rollback');
    }, conn)).rejects.toThrow('rollback');
    expect((await loadPersistentIndex(conn, first.shards, control)).stats.rebuilt).toBe(0);
  });

  test('a write racing preparation cannot save a stale payload', async () => {
    await seed(2); let changed = false;
    await expect(loadPersistentIndex(conn, [], { budgetMs: 0, yieldToHost: async () => {
      if (!changed) { changed = true; await conn.runAsync("UPDATE songs SET title='Changed'"); }
    } })).rejects.toMatchObject({ name: 'StaleIndexError' });
    const fixed = await loadPersistentIndex(conn, [], control);
    expect((await query(fixed.shards, 'Changed')).filter(h => h.kind === 'song')).toHaveLength(2);
  });

  test('migration prepares dirty ranges for existing libraries without deleting the catalog', async () => {
    await detachCurrentDb(); await conn.closeAsync(); conn = createBunDb();
    for (const m of MIGRATIONS.filter(m => m.version < 5)) await conn.execAsync(m.sql);
    await conn.execAsync('PRAGMA user_version=4'); setCurrentDb(conn, 'test');
    await seed(3); await migrate(conn);
    expect((await loadPersistentIndex(conn, [], control)).stats.documentsRead).toBe(6);
  });

  test('cancellation yields between small shards and never drops a completed cache', async () => {
    await seed(); const abort = new AbortController(); let yields = 0;
    await expect(loadPersistentIndex(conn, [], { signal: abort.signal, budgetMs: 0, yieldToHost: async () => { if (++yields === 3) abort.abort(); } })).rejects.toMatchObject({ name: 'AbortError' });
    const after = await loadPersistentIndex(conn, [], control);
    expect(after.shards.reduce((n,s) => n+s.idx.size,0)).toBe(603);
  });

  test('binary roundtrip preserves Unicode, facets and scores; rejects truncation and obsolete metadata', () => {
    const idx = new FuzzyIndex([{ id: 's', kind: 'song', fields: ['Björk 東京', 'Richter'] }, { id: 'a', kind: 'album', fields: ['Richter'] }]);
    const packed = idx.pack();
    const restored = FuzzyIndex.unpack(packed.metadata, packed.vectors)!;
    for (const q of ['bjork', '東京', 'Richtr', 'rk']) expect(restored.findHits(q, { perKind: true })).toEqual(idx.findHits(q, { perKind: true }));
    expect(FuzzyIndex.unpack(packed.metadata, packed.vectors.slice(0, -4))).toBeNull();
    expect(FuzzyIndex.unpack('{"version":999}', packed.vectors)).toBeNull();
    const unaligned = new Uint8Array(packed.vectors.length + 1); unaligned.set(packed.vectors, 1);
    expect(FuzzyIndex.unpack(packed.metadata, unaligned.subarray(1))?.findHits('Richtr')).toEqual(idx.findHits('Richtr'));
    const invalid = packed.vectors.slice(); new DataView(invalid.buffer).setUint32(0,0xffffffff,true);
    expect(FuzzyIndex.unpack(packed.metadata,invalid)).toBeNull();
  });
});
