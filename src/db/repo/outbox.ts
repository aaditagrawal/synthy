// Durable outbox (used by the player's scrobbler, prior-art a.11). Rows are deduplicated by `id`;
// payloads must never contain credentials or URLs.
import { db, invalidate, transaction, withWriteLock } from '../core';
import { parseJson } from '../mappers';

export const OUTBOX_CAP = 1_000;
export const OUTBOX_MAX_BACKOFF_MS = 6 * 3_600_000;
export const OUTBOX_BASE_BACKOFF_MS = 30_000;

export interface OutboxRow<P = unknown> {
  id: string;
  kind: string;
  payload: P;
  createdAt: number;
  attempts: number;
  /** Epoch ms when the row becomes due. */
  retryAt: number;
}

interface OutboxDbRow {
  id: string;
  kind: string;
  payload_json: string;
  created_at: number;
  attempts: number;
  retry_at: number;
}

function toRow<P>(r: OutboxDbRow): OutboxRow<P> {
  return {
    id: r.id,
    kind: r.kind,
    payload: parseJson<P>(r.payload_json, null as P),
    createdAt: r.created_at,
    attempts: r.attempts,
    retryAt: r.retry_at,
  };
}

/** Backoff after `attempts` failures: 30 s · 2^(attempts-1), capped at 6 h. */
export function outboxBackoff(attempts: number): number {
  const n = Math.max(1, Math.floor(attempts));
  return Math.min(OUTBOX_MAX_BACKOFF_MS, OUTBOX_BASE_BACKOFF_MS * 2 ** (n - 1));
}

/**
 * Durably enqueues an item. Returns false when an item with the same id already exists (dedupe).
 * Resolves only after the row is committed, so callers may mark work as handed off afterwards.
 */
export async function enqueueOutbox<P>(item: { id: string; kind: string; payload: P; createdAt?: number; retryAt?: number }): Promise<boolean> {
  const now = Date.now();
  const inserted = await transaction(async (conn) => {
    const res = await conn.runAsync(
      'INSERT OR IGNORE INTO outbox (id, kind, payload_json, created_at, attempts, retry_at) VALUES (?, ?, ?, ?, 0, ?)',
      [item.id, item.kind, JSON.stringify(item.payload), item.createdAt ?? now, item.retryAt ?? 0],
    );
    if (res.changes > 0) {
      await conn.runAsync(
        'DELETE FROM outbox WHERE kind = ? AND id NOT IN (SELECT id FROM outbox WHERE kind = ? ORDER BY created_at DESC, id DESC LIMIT ?)',
        [item.kind, item.kind, OUTBOX_CAP],
      );
    }
    return res.changes > 0;
  });
  if (inserted) invalidate('outbox');
  return inserted;
}

/** Items due at `now`, oldest due first. */
export async function dueOutbox<P = unknown>(opts: { now?: number; kind?: string; limit?: number } = {}): Promise<OutboxRow<P>[]> {
  const now = opts.now ?? Date.now();
  const rows = opts.kind
    ? await db().getAllAsync<OutboxDbRow>(
        'SELECT * FROM outbox WHERE retry_at <= ? AND kind = ? ORDER BY retry_at ASC, created_at ASC LIMIT ?',
        [now, opts.kind, opts.limit ?? 50],
      )
    : await db().getAllAsync<OutboxDbRow>('SELECT * FROM outbox WHERE retry_at <= ? ORDER BY retry_at ASC, created_at ASC LIMIT ?', [
        now,
        opts.limit ?? 50,
      ]);
  return rows.map((r) => toRow<P>(r));
}

export async function listOutbox<P = unknown>(kind?: string): Promise<OutboxRow<P>[]> {
  const rows = kind
    ? await db().getAllAsync<OutboxDbRow>('SELECT * FROM outbox WHERE kind = ? ORDER BY created_at ASC', [kind])
    : await db().getAllAsync<OutboxDbRow>('SELECT * FROM outbox ORDER BY created_at ASC');
  return rows.map((r) => toRow<P>(r));
}

/** Earliest `retry_at` among pending items (for scheduling the next flush), or null when empty. */
export async function nextOutboxRetryAt(kind?: string): Promise<number | null> {
  const r = kind
    ? await db().getFirstAsync<{ t: number | null }>('SELECT MIN(retry_at) AS t FROM outbox WHERE kind = ?', [kind])
    : await db().getFirstAsync<{ t: number | null }>('SELECT MIN(retry_at) AS t FROM outbox');
  return r?.t ?? null;
}

export async function countOutbox(kind?: string): Promise<number> {
  const r = kind
    ? await db().getFirstAsync<{ n: number }>('SELECT COUNT(*) AS n FROM outbox WHERE kind = ?', [kind])
    : await db().getFirstAsync<{ n: number }>('SELECT COUNT(*) AS n FROM outbox');
  return r?.n ?? 0;
}

/** Records a failed delivery: attempts + 1 and the next retry time (default backoff). */
export async function markOutboxFailed(id: string, retryAt?: number): Promise<void> {
  await withWriteLock(async (conn) => {
    const row = await conn.getFirstAsync<{ attempts: number }>('SELECT attempts FROM outbox WHERE id = ?', [id]);
    if (!row) return;
    const attempts = row.attempts + 1;
    await conn.runAsync('UPDATE outbox SET attempts = ?, retry_at = ? WHERE id = ?', [attempts, retryAt ?? Date.now() + outboxBackoff(attempts), id]);
  });
  invalidate('outbox');
}

export async function deleteOutbox(ids: string | readonly string[]): Promise<void> {
  const list = typeof ids === 'string' ? [ids] : [...ids];
  if (list.length === 0) return;
  await transaction((conn) => conn.runAsync('DELETE FROM outbox WHERE id IN (SELECT value FROM json_each(?))', [JSON.stringify(list)]));
  invalidate('outbox');
}

/** Drops items created before `olderThan` (epoch ms), e.g. listens older than 14 days. */
export async function pruneOutbox(olderThan: number, kind?: string): Promise<number> {
  const res = await withWriteLock((conn) =>
    kind
      ? conn.runAsync('DELETE FROM outbox WHERE created_at < ? AND kind = ?', [olderThan, kind])
      : conn.runAsync('DELETE FROM outbox WHERE created_at < ?', [olderThan]),
  );
  if (res.changes > 0) invalidate('outbox');
  return res.changes;
}

export async function clearOutbox(kind?: string): Promise<void> {
  await withWriteLock((conn) => (kind ? conn.runAsync('DELETE FROM outbox WHERE kind = ?', [kind]) : conn.runAsync('DELETE FROM outbox')));
  invalidate('outbox');
}
