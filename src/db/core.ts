// Pure database core: the current account connection, a write mutex and the table invalidation bus.
// No runtime import of expo-sqlite here, so repos and the sync engine run under `bun test` against
// bun:sqlite through a structural adapter (see src/db/testing/bunSqlite.ts).
import type { SQLiteBindValue, SQLiteDatabase } from 'expo-sqlite';

export type { SQLiteDatabase } from 'expo-sqlite';
export type BindValue = SQLiteBindValue;

export type TableName =
  | 'songs'
  | 'albums'
  | 'artists'
  | 'playlists'
  | 'playlist_entries'
  | 'genres'
  | 'starred'
  | 'artist_info'
  | 'album_info'
  | 'history'
  | 'downloads'
  | 'download_pins'
  | 'outbox'
  | 'lyrics_cache'
  | 'artwork_cache'
  | 'meta'
  // Virtual keys (no table of their own). They narrow two very frequent writes so that only the
  // subscribers that depend on them re-read:
  //  - 'plays': a local play-count / played-at bump on songs and albums (annotations.bumpPlay).
  //    It does NOT also emit 'songs'/'albums'. Subscribe to it in addition to 'songs'/'albums' when a
  //    query sorts, filters or shows play counts or played-at (most played, recently played, …).
  //  - 'downloaded': the set of READY downloads changed (a song became playable offline or stopped
  //    being so). Status-only moves (queued → downloading) do not emit it. Subscribe to it from
  //    downloaded-only queries and anything that reads READY membership from SQL.
  | 'plays'
  | 'downloaded';

/** Every table, for callers that need "anything changed" semantics. */
export const ALL_TABLES: readonly TableName[] = [
  'songs',
  'albums',
  'artists',
  'playlists',
  'playlist_entries',
  'genres',
  'starred',
  'artist_info',
  'album_info',
  'history',
  'downloads',
  'download_pins',
  'outbox',
  'lyrics_cache',
  'artwork_cache',
  'meta',
  'plays',
  'downloaded',
];

/** Library tables rewritten by a sync. */
export const LIBRARY_TABLES: readonly TableName[] = [
  'songs',
  'albums',
  'artists',
  'playlists',
  'playlist_entries',
  'genres',
  'starred',
  'artist_info',
  'album_info',
  'meta',
  // A full sync rewrites play counts and can cascade-delete the download rows of pruned songs.
  'plays',
  'downloaded',
];

/** Serializes async critical sections (FIFO). */
export class Mutex {
  private tail: Promise<void> = Promise.resolve();
  private depth = 0;

  get pending(): number {
    return this.depth;
  }

  run<T>(fn: () => Promise<T>): Promise<T> {
    this.depth++;
    const result = this.tail.then(fn);
    // The chain must never reject, or later waiters would be skipped.
    this.tail = result.then(
      () => {
        this.depth--;
      },
      () => {
        this.depth--;
      },
    );
    return result;
  }

  /** Resolves once every queued critical section has finished. */
  drain(): Promise<void> {
    return this.tail;
  }
}

interface Current {
  conn: SQLiteDatabase;
  accountId: string;
  epoch: number;
  mutex: Mutex;
}

let current: Current | null = null;
let epochCounter = 0;
const readyWaiters = new Set<(conn: SQLiteDatabase) => void>();
const closeHooks = new Set<() => void | Promise<void>>();
const openHooks = new Set<() => void | Promise<void>>();

export class NoDatabaseError extends Error {
  constructor() {
    super('No library database is open. Sign in first.');
    this.name = 'NoDatabaseError';
  }
}

/** The current account database. Throws `NoDatabaseError` when signed out. */
export function db(): SQLiteDatabase {
  if (!current) throw new NoDatabaseError();
  return current.conn;
}

export function hasDb(): boolean {
  return current !== null;
}

export function currentAccountId(): string | null {
  return current?.accountId ?? null;
}

/** Increments on every open/close; hooks key their caches by it so accounts never mix. */
export function dbEpoch(): number {
  return current?.epoch ?? 0;
}

/** True while `conn` is still the open account database (used to abandon work after a switch). */
export function isCurrentConn(conn: SQLiteDatabase): boolean {
  return current !== null && current.conn === conn;
}

/** Resolves with the database as soon as one is open. */
export function whenDbReady(): Promise<SQLiteDatabase> {
  if (current) return Promise.resolve(current.conn);
  return new Promise((resolve) => {
    readyWaiters.add(resolve);
  });
}

/** Installs a connection as current. Used by database.ts and by tests. */
export function setCurrentDb(conn: SQLiteDatabase, accountId: string): void {
  current = { conn, accountId, epoch: ++epochCounter, mutex: new Mutex() };
  for (const resolve of readyWaiters) resolve(conn);
  readyWaiters.clear();
  invalidate(...ALL_TABLES);
}

/**
 * Detaches the current connection after running close hooks (sync abort) and draining queued writes.
 * Returns the detached connection so the caller can close it.
 */
export async function detachCurrentDb(): Promise<SQLiteDatabase | null> {
  const cur = current;
  if (!cur) return null;
  for (const hook of closeHooks) {
    try {
      await hook();
    } catch {
      // A failing hook must not keep the database open.
    }
  }
  await cur.mutex.drain();
  if (current === cur) {
    current = null;
    epochCounter++;
    invalidate(...ALL_TABLES);
  }
  return cur.conn;
}

/** Registers work to run before the database closes (for example aborting a running sync). */
export function onBeforeClose(hook: () => void | Promise<void>): () => void {
  closeHooks.add(hook);
  return () => {
    closeHooks.delete(hook);
  };
}

/** Account services prepare their synchronous indexes before openAccountDb resolves. */
export function onAfterOpen(hook: () => void | Promise<void>): () => void {
  openHooks.add(hook);
  return () => { openHooks.delete(hook); };
}

export async function prepareCurrentDb(): Promise<void> {
  for (const hook of openHooks) await hook();
}

function mutexFor(conn: SQLiteDatabase): Mutex {
  if (!current || current.conn !== conn) {
    throw new NoDatabaseError();
  }
  return current.mutex;
}

/**
 * Runs `fn` while holding the write lock of the current connection. All writes in this module go
 * through here (or `transaction`) so a sync transaction never absorbs an unrelated write.
 */
export function withWriteLock<T>(fn: (conn: SQLiteDatabase) => Promise<T>): Promise<T> {
  const conn = db();
  return mutexFor(conn).run(() => fn(conn));
}

/** Runs `fn` inside BEGIN IMMEDIATE … COMMIT while holding the write lock. Rolls back on throw. */
export function transaction<T>(fn: (conn: SQLiteDatabase) => Promise<T>, conn: SQLiteDatabase = db()): Promise<T> {
  return mutexFor(conn).run(() => runInTransaction(conn, fn));
}

/** BEGIN/COMMIT without taking the lock — only for callers that already hold it. */
export async function runInTransaction<T>(conn: SQLiteDatabase, fn: (conn: SQLiteDatabase) => Promise<T>): Promise<T> {
  await conn.execAsync('BEGIN IMMEDIATE');
  try {
    const result = await fn(conn);
    await conn.execAsync('COMMIT');
    return result;
  } catch (e) {
    try {
      await conn.execAsync('ROLLBACK');
    } catch {
      // SQLite may already have rolled back; keep the original error.
    }
    throw e;
  }
}

// ---------------------------------------------------------------------------------------------
// Invalidation bus

type Listener = { tables: ReadonlySet<TableName>; cb: () => void };
const listeners = new Set<Listener>();
const pendingTables = new Set<TableName>();
let flushScheduled = false;

function flush(): void {
  flushScheduled = false;
  if (pendingTables.size === 0) return;
  const changed = new Set(pendingTables);
  pendingTables.clear();
  for (const l of [...listeners]) {
    if (!listeners.has(l)) continue;
    for (const t of changed) {
      if (l.tables.has(t)) {
        try {
          l.cb();
        } catch {
          // Listener errors must not break other subscribers.
        }
        break;
      }
    }
  }
}

/** Notifies subscribers of the given tables. Coalesced per microtask. */
export function invalidate(...tables: TableName[]): void {
  if (tables.length === 0) return;
  for (const t of tables) pendingTables.add(t);
  if (!flushScheduled) {
    flushScheduled = true;
    queueMicrotask(flush);
  }
}

export function subscribe(tables: readonly TableName[], cb: () => void): () => void {
  const l: Listener = { tables: new Set(tables), cb };
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}
