// Local listening history (prior-art b.2): each occurrence is finalized exactly once by the scrobbler and
// recorded here when it qualifies. History holds ids and timings only (no titles, no URLs).

import { hasDb } from '../db/core';
import { listenEvents, recordListen } from '../db/repo/history';
import type { ListenEvent } from '../mixes/types';
import { historyDecision, type EndReason } from './scrobbleRules';

export interface OccurrenceEnd {
  songId: string;
  /** Epoch ms of first audibility; null when the occurrence never became audible. */
  startedAt: number | null;
  listenedMs: number;
  durationMs: number;
  reason: EndReason;
  /** The source failed (network/decoder): never counts as a skip. */
  sourceFailed: boolean;
}

/** Records the occurrence when b.2 says it counts. Never throws. */
export async function recordOccurrenceEnd(e: OccurrenceEnd): Promise<void> {
  if (e.startedAt === null || !hasDb()) return;
  const d = historyDecision(e.listenedMs, e.durationMs, e.reason, e.sourceFailed);
  if (!d) return;
  try {
    await recordListen({
      songId: e.songId,
      playedAt: e.startedAt,
      listenedMs: e.listenedMs,
      completed: d.completed,
      skipped: d.skipped,
      endReason: e.reason,
    });
  } catch {
    // The database closed (account switch) — the listen belongs to the old account and is dropped.
  }
}

/** History as mix-engine events (oldest first); empty when signed out or the database is unavailable. */
export async function loadListenEvents(): Promise<ListenEvent[]> {
  if (!hasDb()) return [];
  try {
    return await listenEvents();
  } catch {
    return [];
  }
}
