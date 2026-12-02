// Pure (de)serialisation of the persisted playback state. Only ids, positions and modes are stored: never URLs,
// tokens or metadata (prior-art a.13.1, rule 19). Parsing validates everything because the blob outlives builds.

import { fromItems, type QueueModel } from './queue';
import { redact } from '../api/errors';
import type { PlayContext, PlayContextKind, QueueItem, RepeatMode } from './types';

export const PERSIST_VERSION = 1;
export const MAX_PERSISTED_ITEMS = 10_000;
export const playbackStorageKey = (accountId: string) => `beatly.player.v1.${accountId}`;

/** Scrobble identity of the current occurrence, so a restored queue resumes the same play (a.11). */
export interface PersistedPlaySession {
  occurrenceId: string;
  songId: string;
  startedAt: number | null;
  listenedMs: number;
  path: 'report' | 'outbox' | 'off';
  queued: boolean;
  stopSent: boolean;
}

export interface PersistedPlayback {
  v: number;
  accountId: string;
  /** [occurrenceId, songId, contextId?] in traversal order. */
  items: [string, string, string?][];
  original: string[] | null;
  index: number;
  positionSec: number;
  shuffle: boolean;
  repeat: RepeatMode;
  context: PlayContext | null;
  rate: number;
  savedAt: number;
  /** Epoch ms of the last local queue edit (compared with the server queue's `changed`). */
  changedAt: number;
  session: PersistedPlaySession | null;
}

export interface RestoredPlayback {
  model: QueueModel;
  positionSec: number;
  context: PlayContext | null;
  rate: number;
  changedAt: number;
  session: PersistedPlaySession | null;
}

export function serializePlayback(input: {
  accountId: string;
  model: QueueModel;
  positionSec: number;
  context: PlayContext | null;
  rate: number;
  changedAt: number;
  session: PersistedPlaySession | null;
  now?: number;
}): string {
  const start = Math.max(0, Math.min(input.model.items.length - MAX_PERSISTED_ITEMS,
    input.model.index - Math.floor(MAX_PERSISTED_ITEMS / 2)));
  const items = input.model.items.slice(start, start + MAX_PERSISTED_ITEMS);
  const truncated = items.length < input.model.items.length;
  const record: PersistedPlayback = {
    v: PERSIST_VERSION,
    accountId: input.accountId,
    items: items.map((it) => (it.contextId ? [it.occurrenceId, it.songId, it.contextId] : [it.occurrenceId, it.songId])),
    original: input.model.shuffle && !truncated ? input.model.original : null,
    index: Math.min(input.model.index - start, items.length - 1),
    positionSec: finiteOr(input.positionSec, 0),
    shuffle: input.model.shuffle,
    repeat: input.model.repeat,
    context: parseContext(input.context),
    rate: finiteOr(input.rate, 1),
    savedAt: input.now ?? Date.now(),
    changedAt: input.changedAt,
    session: input.session,
  };
  return JSON.stringify(record);
}

const CONTEXT_KINDS = new Set<PlayContextKind>([
  'album',
  'playlist',
  'artist',
  'liked',
  'library',
  'search',
  'mix',
  'radio',
  'genre',
  'downloads',
  'queue',
]);

function parseContext(v: unknown): PlayContext | null {
  if (!v || typeof v !== 'object') return null;
  const c = v as Record<string, unknown>;
  if (typeof c.kind !== 'string' || !CONTEXT_KINDS.has(c.kind as PlayContextKind) || typeof c.title !== 'string') return null;
  return typeof c.id === 'string'
    ? { kind: c.kind as PlayContextKind, id: redact(c.id), title: redact(c.title) }
    : { kind: c.kind as PlayContextKind, title: redact(c.title) };
}

function parseSession(v: unknown): PersistedPlaySession | null {
  if (!v || typeof v !== 'object') return null;
  const s = v as Record<string, unknown>;
  if (typeof s.occurrenceId !== 'string' || typeof s.songId !== 'string') return null;
  return {
    occurrenceId: s.occurrenceId,
    songId: s.songId,
    startedAt: typeof s.startedAt === 'number' && Number.isFinite(s.startedAt) ? s.startedAt : null,
    listenedMs: finiteOr(s.listenedMs, 0),
    path: s.path === 'off' ? 'off' : s.path === 'outbox' ? 'outbox' : 'report',
    queued: s.queued === true,
    stopSent: s.stopSent === true,
  };
}

const REPEAT_MODES = new Set<RepeatMode>(['off', 'all', 'one']);

/** Returns null for missing, corrupt, foreign-account or future-version data. */
export function parsePlayback(raw: string | null | undefined, accountId: string): RestoredPlayback | null {
  if (!raw) return null;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!data || typeof data !== 'object') return null;
  const d = data as Record<string, unknown>;
  if (d.v !== PERSIST_VERSION || d.accountId !== accountId || !Array.isArray(d.items)) return null;
  const items: QueueItem[] = [];
  for (const entry of d.items.slice(0, MAX_PERSISTED_ITEMS)) {
    if (!Array.isArray(entry)) continue;
    const [occurrenceId, songId, contextId] = entry as unknown[];
    if (typeof occurrenceId !== 'string' || typeof songId !== 'string' || !occurrenceId || !songId) continue;
    items.push(typeof contextId === 'string' ? { occurrenceId, songId, contextId } : { occurrenceId, songId });
  }
  const repeat = REPEAT_MODES.has(d.repeat as RepeatMode) ? (d.repeat as RepeatMode) : 'off';
  const original = Array.isArray(d.original) && d.original.every((x) => typeof x === 'string') ? (d.original as string[]) : null;
  const model = fromItems(items, finiteOr(d.index, 0), { shuffle: d.shuffle === true, repeat, original });
  return {
    model,
    positionSec: Math.max(0, finiteOr(d.positionSec, 0)),
    context: parseContext(d.context),
    rate: finiteOr(d.rate, 1),
    changedAt: finiteOr(d.changedAt, finiteOr(d.savedAt, 0)),
    session: parseSession(d.session),
  };
}

function finiteOr(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

/**
 * Remote queue offer rule: offer the server queue when it was saved by another client (changedBy ≠ ours) and
 * is newer than our last local change, or when we have nothing locally.
 */
export function remoteIsNewer(opts: {
  remoteChangedAt: number;
  remoteChangedBy: string;
  clientName: string;
  localChangedAt: number;
  localEmpty: boolean;
  sameContent: boolean;
}): boolean {
  if (opts.sameContent) return false;
  if (!(opts.remoteChangedAt > 0)) return false;
  if (opts.localEmpty) return true;
  if (opts.remoteChangedBy !== opts.clientName) return opts.remoteChangedAt > opts.localChangedAt;
  // Saved by another Beatly install: only when strictly newer than what we have.
  return opts.remoteChangedAt > opts.localChangedAt + 1000;
}

/** RFC 3339 → epoch ms; Go's zero time and garbage give 0. Trims fractions to 3 digits for portable parsing. */
export function parseServerTime(value: string | null | undefined): number {
  if (!value || value.startsWith('0001-01-01')) return 0;
  const trimmed = value.replace(/(\.\d{3})\d+/, '$1');
  const t = Date.parse(trimmed);
  return Number.isFinite(t) ? t : 0;
}
