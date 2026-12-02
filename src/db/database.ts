// Opens one SQLite file per account (`beatly-<accountId>.db`), applies pragmas + migrations, and
// exposes the pure core (db(), invalidate(), subscribe(), transactions). RN/Expo glue only.
import { deleteDatabaseAsync, openDatabaseAsync, type SQLiteDatabase } from 'expo-sqlite';

import { useSession } from '@/state/session';

import { currentAccountId, db, detachCurrentDb, hasDb, prepareCurrentDb, setCurrentDb } from './core';
import { CONNECTION_PRAGMAS, migrate } from './schema';

export {
  ALL_TABLES,
  LIBRARY_TABLES,
  NoDatabaseError,
  currentAccountId,
  db,
  dbEpoch,
  hasDb,
  invalidate,
  onBeforeClose,
  onAfterOpen,
  subscribe,
  transaction,
  whenDbReady,
  withWriteLock,
  type TableName,
} from './core';

const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;

export function databaseNameFor(accountId: string): string {
  if (!SAFE_ID.test(accountId)) throw new Error('Invalid account id for the library database.');
  return `beatly-${accountId}.db`;
}

let opening: { accountId: string; promise: Promise<SQLiteDatabase> } | null = null;
// Serializes open/close so a sign-out racing a sign-in can never leave two connections current.
let lifecycle: Promise<unknown> = Promise.resolve();

function serialized<T>(fn: () => Promise<T>): Promise<T> {
  const next = lifecycle.then(fn, fn);
  lifecycle = next.catch(() => undefined);
  return next;
}

/**
 * Opens (or returns the already-open) database for `accountId`. Idempotent per account; opening a
 * different account closes the previous one first.
 */
export function openAccountDb(accountId: string): Promise<SQLiteDatabase> {
  if (opening && opening.accountId === accountId) return opening.promise;
  const promise = serialized(async () => {
    if (hasDb() && currentAccountId() === accountId) return db();
    if (hasDb()) await closeCurrent();
    const conn = await openDatabaseAsync(databaseNameFor(accountId));
    try {
      await conn.execAsync(CONNECTION_PRAGMAS);
      await migrate(conn);
    } catch (e) {
      await conn.closeAsync().catch(() => undefined);
      throw e;
    }
    setCurrentDb(conn, accountId);
    await prepareCurrentDb();
    return conn;
  });
  const entry = { accountId, promise };
  opening = entry;
  const clear = () => {
    if (opening === entry) opening = null;
  };
  promise.then(clear, clear);
  return promise;
}

async function closeCurrent(): Promise<void> {
  const conn = await detachCurrentDb();
  if (conn) await conn.closeAsync().catch(() => undefined);
}

/** Closes the current account database (sign-out). Aborts a running sync and drains queued writes. */
export function closeAccountDb(): Promise<void> {
  opening = null; // a later open must queue behind this close, not reuse its earlier promise
  return serialized(closeCurrent);
}

/** Closes (if open) and deletes an account's database file, e.g. when the user removes the account. */
export function deleteAccountDb(accountId: string): Promise<void> {
  return serialized(async () => {
    if (currentAccountId() === accountId) await closeCurrent();
    await deleteDatabaseAsync(databaseNameFor(accountId)).catch(() => undefined);
  });
}

/**
 * Keeps the open database in step with the session: opens on sign-in or account switch, closes on
 * sign-out. Call once at boot; returns an unsubscribe function. Safe to combine with explicit
 * `openAccountDb` calls (opening is idempotent).
 */
export function attachDbToSession(): () => void {
  const apply = (accountId: string | null) => {
    if (accountId) {
      openAccountDb(accountId).catch(() => undefined);
    } else {
      closeAccountDb().catch(() => undefined);
    }
  };
  let last = useSession.getState().account?.id ?? null;
  apply(last);
  return useSession.subscribe((state) => {
    const next = state.account?.id ?? null;
    if (next === last) return;
    last = next;
    apply(next);
  });
}

// Also cover sign-out paths that do not explicitly close the DB, including a pending open.
useSession.subscribe((state, previous) => {
  if (state.status === 'signedOut' && previous.status !== 'signedOut') void closeAccountDb();
});
