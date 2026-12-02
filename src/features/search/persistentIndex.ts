// Prepared dictionaries live in the account's SQLite file. Only changed text dirties a shard;
// ratings, play counts, downloads and unchanged sync upserts leave both disk and memory intact.
import { transaction, type SQLiteDatabase } from '@/db/core';
import { SEARCH_SHARD_SIZE, SEARCH_SOURCES } from '@/db/searchCacheSchema';
import { FuzzyIndex, type SearchDoc } from '@/search/fuzzy';

import { createTaskScheduler, type Shard, type TaskControl } from './shardedIndex';

export interface CachedShard extends Shard {
  cacheId: string;
  revision: number;
}

export interface IndexStats {
  reused: number;
  restored: number;
  rebuilt: number;
  documentsRead: number;
}

export async function loadPersistentIndex(
  conn: SQLiteDatabase,
  previous: readonly CachedShard[] = [],
  control: TaskControl = {},
): Promise<{ shards: CachedShard[]; stats: IndexStats }> {
  const tasks = createTaskScheduler(control);
  const old = new Map(previous.map(s => [s.cacheId, s]));
  // Small metadata read first. Payloads are read/parsed one shard at a time, never one catalog-sized JSON blob.
  const rows = await conn.getAllAsync<{ kind: string; bucket: number; revision: number }>(
    `SELECT kind, bucket, revision FROM search_shards ORDER BY CASE kind WHEN 'song' THEN 0 WHEN 'album' THEN 1 WHEN 'artist' THEN 2 ELSE 3 END, bucket`,
  );
  const shards: CachedShard[] = [];
  const stats: IndexStats = { reused: 0, restored: 0, rebuilt: 0, documentsRead: 0 };
  let offset = 0;
  for (const row of rows) {
    await tasks.step();
    const cacheId = `${row.kind}:${row.bucket}`;
    const prior = old.get(cacheId);
    let idx: FuzzyIndex | null = null;
    if (prior?.revision === row.revision) {
      idx = prior.idx;
      stats.reused++;
    } else {
      const cached = await conn.getFirstAsync<{ payload: string | null; vectors: Uint8Array | null }>(
        'SELECT payload, vectors FROM search_shards WHERE kind = ? AND bucket = ? AND revision = ?', [row.kind, row.bucket, row.revision],
      );
      if (cached?.payload && cached.vectors) {
        idx = FuzzyIndex.unpack(cached.payload, cached.vectors);
        if (idx) stats.restored++;
      }
      if (!idx) {
        const source = SEARCH_SOURCES.find(s => s.kind === row.kind);
        if (!source) continue;
        const first = row.bucket * SEARCH_SHARD_SIZE + 1;
        const docs = await conn.getAllAsync<Record<string, string>>(
          `SELECT id, ${source.fields.join(', ')} FROM ${source.table} WHERE rowid >= ? AND rowid < ? ORDER BY rowid`, [first, first + SEARCH_SHARD_SIZE],
        );
        tasks.check();
        const prepared: SearchDoc[] = docs.map(d => ({ id: d.id, kind: source.kind, fields: source.fields.map(f => d[f]) }));
        idx = new FuzzyIndex(prepared);
        const packed = idx.pack();
        await tasks.step();
        // The write lock prevents cache writes being absorbed into a catalog promotion. The revision
        // predicate prevents an intervening sync/rename from marking a stale dictionary clean.
        const saved = await transaction(c => c.runAsync(
          'UPDATE search_shards SET payload = ?, vectors = ? WHERE kind = ? AND bucket = ? AND revision = ?',
          [packed.metadata, packed.vectors, row.kind, row.bucket, row.revision],
        ), conn);
        if (!saved.changes) {
          // A writer raced the read. Let the adapter retry against the new committed revision.
          const e = new Error('Catalog changed during search preparation.');
          e.name = 'StaleIndexError';
          throw e;
        }
        stats.rebuilt++;
        stats.documentsRead += docs.length;
      }
    }
    shards.push({ offset, key: cacheId, cacheId, revision: row.revision, idx });
    offset += idx.size;
  }
  tasks.check();
  return { shards, stats };
}
