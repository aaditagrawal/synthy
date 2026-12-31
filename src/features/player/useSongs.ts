// Resolves song rows for queue occurrences from SQLite, with a small shared cache so the Up
// Next sheet and the Queue screen render instantly when reopened. Unknown ids stay unresolved
// (rows render a neutral skeleton instead of invented metadata).
//
// The cache belongs to one account database (`dbEpoch()`): it is emptied when the epoch changes,
// a query started under an older epoch is discarded, and a hook never shows rows read under
// another epoch, so a signed-in account never sees the previous account's metadata (F07).

import { useEffect, useState } from 'react';

import { dbEpoch, hasDb, subscribe } from '@/db/core';
import { getSongsMap, type SongRow } from '@/db/repo/songs';

import { queueDurationSuffix, upcomingFrom } from './queueWindow';

const EMPTY_SUFFIX = new Float64Array(1);

const CACHE_MAX = 3000;
const EMPTY: ReadonlyMap<string, SongRow> = new Map();
const cache = new Map<string, SongRow>();
let cacheEpoch = dbEpoch();

/** The cache for the current epoch (cleared when the account database changed). */
function epochCache(): Map<string, SongRow> {
  const epoch = dbEpoch();
  if (epoch !== cacheEpoch) {
    cache.clear();
    cacheEpoch = epoch;
  }
  return cache;
}

function remember(epoch: number, rows: ReadonlyMap<string, SongRow>, requested: readonly string[]) {
  if (epoch !== dbEpoch()) return;
  const c = epochCache();
  // Ids the database no longer has must not keep resolving from the cache.
  for (const id of requested) if (!rows.has(id)) c.delete(id);
  for (const [id, row] of rows) {
    c.delete(id);
    c.set(id, row);
  }
  while (c.size > CACHE_MAX) {
    const oldest = c.keys().next().value;
    if (oldest === undefined) break;
    c.delete(oldest);
  }
}

export function cachedSong(id: string): SongRow | undefined {
  return epochCache().get(id);
}

function seed(ids: readonly string[]): Map<string, SongRow> {
  const c = epochCache();
  const m = new Map<string, SongRow>();
  for (const id of ids) {
    const hit = c.get(id);
    if (hit) m.set(id, hit);
  }
  return m;
}

interface Held {
  epoch: number;
  key: string;
  map: ReadonlyMap<string, SongRow>;
}

/** Map of id -> SongRow for `ids` (order irrelevant). Re-reads when the songs table changes. */
export function useSongsMap(ids: readonly string[]): ReadonlyMap<string, SongRow> {
  const key = ids.join('\u0001');
  const epoch = dbEpoch();
  const [held, setHeld] = useState<Held>(() => ({ epoch, key, map: seed(ids) }));
  const [generation, setGeneration] = useState(0);

  // Opening/closing an account database invalidates every table, so this also fires on a switch.
  useEffect(() => subscribe(['songs', 'starred'], () => setGeneration((g) => g + 1)), []);

  useEffect(() => {
    let alive = true;
    const started = dbEpoch();
    const unique = [...new Set(key ? key.split('\u0001') : [])];
    if (unique.length === 0) return;
    getSongsMap(unique)
      .then((rows) => {
        if (!alive || started !== dbEpoch()) return;
        remember(started, rows, unique);
        setHeld({ epoch: started, key, map: rows });
      })
      .catch(() => {
        // Keep whatever this epoch already resolved; the DB may be switching accounts.
      });
    return () => {
      alive = false;
    };
  }, [key, generation, epoch]);

  if (!key) return EMPTY;
  // Rows from another account database are never shown; fall back to this epoch's cache.
  if (held.epoch !== epoch) return seed(ids);
  return held.map;
}

export function useSong(id: string | null | undefined): SongRow | undefined {
  const map = useSongsMap(id ? [id] : []);
  return id ? (map.get(id) ?? cachedSong(id)) : undefined;
}

/**
 * Seconds of queue audio after position `afterIndex` (Up Next total). One SQL pass per queue edit (or real
 * song change: 'songs', e.g. a sync) builds duration suffix sums; a track change is then an array lookup.
 * Play-count bumps do not re-read it. Keeps the previous sums while new ones are read.
 */
export function useUpcomingDuration(songIds: readonly string[], afterIndex: number): number {
  const [suffix, setSuffix] = useState<Float64Array>(EMPTY_SUFFIX);
  const [generation, setGeneration] = useState(0);
  useEffect(() => subscribe(['songs'], () => setGeneration((g) => g + 1)), []);
  useEffect(() => {
    if (!hasDb() || songIds.length === 0) return;
    let alive = true;
    const started = dbEpoch();
    queueDurationSuffix(JSON.stringify(songIds))
      .then((sums) => {
        if (alive && started === dbEpoch()) setSuffix(sums);
      })
      .catch(() => {
        // Database switching accounts: keep the last sums until the next run.
      });
    return () => {
      alive = false;
    };
  }, [songIds, generation]);
  // Until a new queue's sums land, the previous ones give an estimate (0 past their end).
  return songIds.length === 0 ? 0 : upcomingFrom(suffix, afterIndex);
}
