// Account-local, persistent fuzzy search. Prepared binary dictionaries survive restarts; SQLite
// triggers dirty only stable rowid ranges whose searchable text changed. Bounded tasks restore
// or rebuild those ranges, with cancellation between shards. Unchanged memory shards are reused.

import { db, dbEpoch, hasDb, onBeforeClose, subscribe, withWriteLock } from '@/db/database';
import {
  ALBUM_SELECT,
  ARTIST_SELECT,
  PLAYLIST_SELECT,
  SONG_SELECT,
  rowToAlbum,
  rowToArtist,
  rowToPlaylist,
  rowToSong,
  type AlbumDbRow,
  type ArtistDbRow,
  type PlaylistDbRow,
  type SongDbRow,
} from '@/db/mappers';
import { clearFuzzyQueryCache, type SearchKind } from '@/search/fuzzy';

import { emptyBuckets, groupHitIds, type ResultKind } from './logic';
import type { RowBuckets } from './serverMap';
import { abortError, searchShards } from './shardedIndex';
import { loadPersistentIndex, type CachedShard } from './persistentIndex';

interface Built {
  epoch: number;
  /** Catalog generation the reads started at; older than `generation` means stale. */
  gen: number;
  shards: CachedShard[];
}

let index: Built | null = null;
let building: { epoch: number; gen: number; controller: AbortController; promise: Promise<Built> } | null = null;
let generation = 0;
let unsubscribe: (() => void) | null = null;
let closingEpoch = 0;
let clearing: Promise<void> | null = null;

/** Abort and drain an old builder before invalidating its persisted dictionaries. */
export function clearFuzzyCache(): Promise<void> {
  if (clearing) return clearing;
  const conn = db();
  const epoch = dbEpoch();
  const work = building;
  work?.controller.abort();
  const promise = (async () => {
    await work?.promise.catch(() => undefined);
    await withWriteLock(async c => {
      if (c !== conn || epoch !== dbEpoch()) throw abortError();
      await c.runAsync('UPDATE search_shards SET payload = NULL, vectors = NULL, revision = revision + 1');
    });
    index = null; generation++; clearFuzzyQueryCache();
  })().finally(() => { if (clearing === promise) clearing = null; });
  clearing = promise;
  return promise;
}

onBeforeClose(async () => {
  closingEpoch = dbEpoch();
  const active = building;
  active?.controller.abort();
  if (active) await active.promise.catch(() => undefined);
  index = null;
  clearFuzzyQueryCache();
});

function ensureInvalidation() {
  if (unsubscribe) return;
  unsubscribe = subscribe(['songs', 'albums', 'artists', 'playlists'], () => {
    generation++;
  });
}

async function build(epoch: number, gen: number, previous: CachedShard[] | null, ctrl: AbortController): Promise<Built> {
  // Stop between shards once this account's database is gone; a newer catalog change does not stop
  // the build (its unchanged shards are reused by the next one).
  const { shards } = await loadPersistentIndex(db(), previous ?? [], {
    signal: ctrl.signal,
    yieldToHost: async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      if (epoch !== dbEpoch()) ctrl.abort();
    },
  });
  if (epoch !== dbEpoch()) throw abortError();
  const built: Built = { epoch, gen, shards };
  if (epoch === dbEpoch() && (!index || index.epoch !== epoch || index.gen <= gen)) index = built;
  return built;
}

async function getIndex(): Promise<Built> {
  if (clearing) await clearing;
  ensureInvalidation();
  const epoch = dbEpoch();
  if (epoch === closingEpoch) throw abortError();
  if (index?.epoch === epoch && index.gen === generation) return Promise.resolve(index);
  if (!building || building.epoch !== epoch || building.gen !== generation) {
    if (building?.epoch === epoch) {
      // One build at a time per account: wait for the running one, then catch up if still stale.
      const after = building.promise.catch(() => undefined).then(() => getIndex());
      return after;
    }
    const gen = generation;
    const previous = index?.epoch === epoch ? index.shards : null;
    const controller = new AbortController();
    const promise = build(epoch, gen, previous, controller).finally(() => {
      if (building?.promise === promise) building = null;
    });
    building = { epoch, gen, controller, promise };
  }
  try {
    const built = await building.promise;
    return built.epoch === dbEpoch() && built.gen !== generation ? getIndex() : built;
  } catch (e) {
    if (epoch === dbEpoch() && e instanceof Error && e.name === 'StaleIndexError') return getIndex();
    throw e;
  }
}

/** Resolves with the index, or rejects as soon as `signal` aborts (the shared build keeps going). */
function indexFor(signal?: AbortSignal): Promise<Built> {
  const pending = getIndex();
  if (!signal) return pending;
  if (signal.aborted) return Promise.reject(abortError(signal));
  return new Promise<Built>((resolve, reject) => {
    const onAbort = () => reject(abortError(signal));
    signal.addEventListener('abort', onAbort, { once: true });
    pending.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

/** Loads rows for ids, preserving the given (rank) order. */
async function rowsByIds<R, T extends { id: string }>(sql: string, ids: string[], map: (r: R) => T): Promise<T[]> {
  if (ids.length === 0) return [];
  const placeholders = ids.map(() => '?').join(',');
  const rows = await db().getAllAsync<R>(`${sql} WHERE id IN (${placeholders})`, ids);
  const byId = new Map(
    rows.map((r) => {
      const t = map(r);
      return [t.id, t] as const;
    }),
  );
  return ids.map((id) => byId.get(id)).filter((x): x is T => !!x);
}

/**
 * Typo/abbreviation fallback over the open account's catalog. Restricts to `kinds` and applies
 * `limit` to each kind inside the index, so many matching songs can never hide a matching album.
 * Rejects with an AbortError when `signal` aborts (between shards).
 */
export async function fuzzySearch(query: string, kinds: ResultKind[], limit: number, signal?: AbortSignal): Promise<RowBuckets | null> {
  if (!hasDb() || kinds.length === 0) return null;
  const epoch = dbEpoch();
  const built = await indexFor(signal);
  if (epoch !== dbEpoch() || built.epoch !== epoch) return null;
  const hits = await searchShards(built.shards, query, { kinds: kinds as SearchKind[], limit }, { signal });
  const ids = groupHitIds(hits);
  const out = emptyBuckets<RowBuckets['songs'][number], RowBuckets['albums'][number], RowBuckets['artists'][number], RowBuckets['playlists'][number]>();
  const [songs, albums, artists, playlists] = await Promise.all([
    rowsByIds(`SELECT ${SONG_SELECT} FROM songs s`, ids.song, (r: SongDbRow) => rowToSong(r)),
    rowsByIds(`SELECT ${ALBUM_SELECT} FROM albums a`, ids.album, (r: AlbumDbRow) => rowToAlbum(r)),
    rowsByIds(`SELECT ${ARTIST_SELECT} FROM artists ar`, ids.artist, (r: ArtistDbRow) => rowToArtist(r)),
    rowsByIds(`SELECT ${PLAYLIST_SELECT} FROM playlists p`, ids.playlist, (r: PlaylistDbRow) => rowToPlaylist(r)),
  ]);
  if (epoch !== dbEpoch()) return null;
  out.songs = songs;
  out.albums = albums;
  out.artists = artists;
  out.playlists = playlists;
  return out;
}

/**
 * Warms the index in the background (e.g. when the search tab gains focus): builds or refreshes the
 * shards, then each shard's fuzzy dictionary, all in bounded tasks.
 */
export function prewarmFuzzyIndex(): void {
  if (!hasDb()) return;
  // Cached shards already include the fuzzy dictionary. No query or dictionary warmup is needed.
  void getIndex().catch(() => undefined);
}
