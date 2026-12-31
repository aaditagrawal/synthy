// Song metadata for queue items: SQLite first (offline-first), then `getSong` for songs the library has not
// synced yet (search results, server queues). Bounded so a whole-library queue does not pin every row.

import type { Song } from '../api/types';
import { currentAccountId, hasDb } from '../db/core';
import { mapSong, rowToSong, type SongDbRow } from '../db/mappers';
import { getSongsMap } from '../db/repo/songs';
import type { SongRow } from '../db/types';
import { isOfflineNow } from '../downloads/network';
import { getAccount, getClientOrNull } from '../state/session';
import type { QueueModel } from './queue';
import { retainedSongIds } from './rowRetain';

const MAX_ROWS = 3000;
const MAX_REMOTE_LOOKUPS = 40;
const REMOTE_CONCURRENCY = 4;
const FORMAT_LOOKUP_MS = 1_500;

/** Converts an API song into the same row shape the library database produces. */
export function songRowFromApi(s: Song): SongRow | null {
  const mapped = mapSong(s, 0);
  return mapped ? rowToSong(mapped.record as unknown as SongDbRow) : null;
}

export class SongRowCache {
  private rows = new Map<string, SongRow>();
  private remote = new Map<string, Promise<void>>();
  private readonly checkedFormat = new WeakSet<SongRow>();
  private generation = 0;

  get(id: string): SongRow | undefined {
    return this.rows.get(id);
  }

  has(id: string): boolean {
    return this.rows.has(id);
  }

  set(row: SongRow): void {
    this.rows.set(row.id, row);
  }

  clear(): void {
    this.generation++;
    this.rows.clear();
    this.remote.clear();
  }

  /** Only a selected track about to seek may need a second look at an incomplete row. */
  async ensure(ids: readonly string[], opts: { network?: boolean; concurrency?: 1 | 4; formatFor?: string } = {}): Promise<void> {
    const generation = this.generation;
    const needsLookup = (id: string) => {
      const row = this.rows.get(id);
      return !row || (id === opts.formatFor && !row.suffix.trim() && !this.checkedFormat.has(row));
    };
    const missing = [...new Set(ids)].filter(needsLookup);
    if (missing.length === 0) return;
    const fill = (row: SongRow) => {
      const existing = this.rows.get(row.id);
      if (!existing) this.rows.set(row.id, row);
      else if (!existing.suffix.trim() && row.suffix.trim()) {
        this.rows.set(row.id, { ...existing, suffix: row.suffix, bitRate: row.bitRate || existing.bitRate });
      }
    };
    if (hasDb() && currentAccountId() === getAccount()?.id) {
      try {
        const found = await getSongsMap(missing);
        if (generation !== this.generation) return;
        for (const row of found.values()) fill(row);
      } catch {
        // Database closed mid-read (account switch): fall through to the network path.
      }
    }
    if (generation !== this.generation) return;
    const still = missing.filter(needsLookup).slice(0, MAX_REMOTE_LOOKUPS);
    const client = getClientOrNull();
    if (!opts.network || still.length === 0 || !client || isOfflineNow()) return;
    let next = 0;
    const worker = async () => {
      while (next < still.length) {
        if (generation !== this.generation) return;
        const id = still[next++];
        try {
          let request = this.remote.get(id);
          if (!request) {
            request = (async () => {
              const init = id === opts.formatFor ? { timeoutMs: FORMAT_LOOKUP_MS } : undefined;
              const row = songRowFromApi(await client.getSong(id, init));
              if (generation !== this.generation || row?.id !== id) return;
              fill(row);
              // getSong itself can omit the suffix. A move's preflight and rebuild share that result.
              if (!row.suffix.trim()) this.checkedFormat.add(this.rows.get(id)!);
            })();
            this.remote.set(id, request);
          }
          try { await request; }
          finally { if (this.remote.get(id) === request) this.remote.delete(id); }
        } catch {
          // Unknown or unreachable: the item stays without metadata and is skipped when it cannot play.
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(opts.concurrency ?? REMOTE_CONCURRENCY, still.length) }, worker));
  }

  /** Re-reads cached rows from the database (stars, ratings and play counts changed). */
  async refresh(ids: readonly string[]): Promise<SongRow[]> {
    const generation = this.generation;
    const wanted = ids.filter((id) => this.rows.has(id));
    if (wanted.length === 0 || !hasDb() || currentAccountId() !== getAccount()?.id) return [];
    try {
      const found = await getSongsMap(wanted);
      if (generation !== this.generation) return [];
      for (const row of found.values()) this.rows.set(row.id, row);
      return [...found.values()];
    } catch {
      return [];
    }
  }

  /**
   * Once the cache grows past its bound, keeps only rows near the current item (plus `extra`, e.g. autoplay
   * suggestions) and drops the rest. The cost is bounded by the cache and window sizes, never by the queue
   * length: a whole-library queue no longer pins (and scans) every row. Rows dropped here are reloaded by
   * `ensure` when their items come near again.
   */
  retain(model: QueueModel, extra: readonly string[] = []): void {
    if (this.rows.size <= MAX_ROWS) return;
    const keep = retainedSongIds(model, extra);
    for (const id of this.rows.keys()) if (!keep.has(id)) this.rows.delete(id);
  }
}
