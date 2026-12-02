/** Small account-scoped history. Uses the queue serializer's whitelist, never native sources or URLs. */
import { parsePlayback, serializePlayback, type RestoredPlayback } from './persist';
export const MAX_QUEUE_SESSIONS = 8;
export const MAX_SESSION_ITEMS = 500;
export const MAX_SESSION_BYTES = 512 * 1024;
export interface QueueSession {
  id: string;
  savedAt: number;
  songCount: number;
  positionSec: number;
  title: string;
}
interface SavedSession { id: string; playback: string }

export function parseSessions(raw: string | null, accountId: string): SavedSession[] {
  if (!raw || raw.length * 2 > MAX_SESSION_BYTES) return [];
  try {
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) return [];
    return value.slice(0, MAX_QUEUE_SESSIONS).flatMap(entry => {
      if (!entry || typeof entry.id !== 'string' || typeof entry.playback !== 'string') return [];
      const p = parsePlayback(entry.playback, accountId);
      return p && p.model.items.length <= MAX_SESSION_ITEMS ? [{ id: entry.id, playback: entry.playback }] : [];
    });
  } catch { return []; }
}
export function addSession(raw: string | null, accountId: string, playback: string): string {
  const parsed = parsePlayback(playback, accountId);
  if (!parsed || parsed.model.index < 0) return raw ?? '[]';
  // Keep the current neighbourhood when a whole-library queue exceeds the history budget.
  const start = Math.max(0, parsed.model.index - Math.floor(MAX_SESSION_ITEMS / 2));
  const items = parsed.model.items.slice(start, start + MAX_SESSION_ITEMS);
  const truncated = items.length !== parsed.model.items.length;
  const model = { ...parsed.model, items, index: parsed.model.index - start,
    original: truncated ? null : parsed.model.original, shuffle: truncated ? false : parsed.model.shuffle };
  const clean = serializePlayback({ accountId, ...parsed, model, session: null });
  const id = parsed.model.items[0].occurrenceId;
  const entries = [{ id, playback: clean }, ...parseSessions(raw, accountId).filter(e => e.id !== id)].slice(0, MAX_QUEUE_SESSIONS);
  while (entries.length && JSON.stringify(entries).length * 2 > MAX_SESSION_BYTES) entries.pop();
  return JSON.stringify(entries);
}
export function listSessions(raw: string | null, accountId: string): QueueSession[] {
  return parseSessions(raw, accountId).map(entry => {
    const p = parsePlayback(entry.playback, accountId)!;
    return { id: entry.id, savedAt: JSON.parse(entry.playback).savedAt, songCount: p.model.items.length,
      positionSec: p.positionSec, title: p.context?.title ?? 'Queue' };
  });
}
export function sessionPlayback(raw: string | null, accountId: string, id: string): RestoredPlayback | null {
  const entry = parseSessions(raw, accountId).find(e => e.id === id);
  return entry ? parsePlayback(entry.playback, accountId) : null;
}
