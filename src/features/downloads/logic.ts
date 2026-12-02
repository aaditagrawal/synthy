// Pure helpers for the Downloads screen: sectioning, the gate banner, failure notes, the storage
// bar and row labels. Queue and failure wording comes from src/downloads/policy (GATE_TEXT,
// FAILURE_TEXT, FAILURE_SHORT) and prior-art §c.2 / §f.3. No React Native imports (bun-testable).

import {
  FAILURE_SHORT,
  FAILURE_TEXT,
  GATE_TEXT,
  type DownloadGate,
  type DownloadStatus,
  type FailureKind,
} from '../../downloads/policy';
import { formatBytes, formatCount, formatNumber } from '../../lib/format';

export { formatBytes };

export type DlStatus = DownloadStatus;

/** The fields of a download row this screen reads (a subset of src/downloads DownloadRow). */
export interface DownloadRowLike {
  songId: string;
  status: DownloadStatus;
  bytes: number;
  totalBytes: number | null;
  error: FailureKind | null;
  retryAt: number | null;
  createdAt: number;
  updatedAt: number;
}

// ---------------------------------------------------------------------------------------------
// Copy

export const DOWNLOADS_TITLE = 'Downloads';

export const EMPTY_COPY = {
  title: 'No saved music yet',
  body: 'Download an album or playlist to listen offline.',
  action: 'Go to library',
} as const;

export const UNSUPPORTED_COPY = {
  title: 'Downloads need the app',
  body: 'Saving music for offline listening works in the Android and iOS app. On the web, music streams from your server.',
} as const;

export const REMOVE_ALL_CONFIRM = {
  title: 'Remove downloads?',
  message: 'Saved songs are deleted from this device and queued downloads stop. Your library is not changed.',
  confirm: 'Remove',
  cancel: 'Keep',
  destructive: true,
} as const;

export const REMOVE_ONE_CONFIRM = {
  title: 'Remove download?',
  message: 'The saved copy on this device is deleted. Your library is not changed.',
  confirm: 'Remove',
  cancel: 'Keep',
  destructive: true,
} as const;

// ---------------------------------------------------------------------------------------------
// Sections

export type DownloadSectionKey = 'active' | 'queued' | 'failed' | 'ready';

export const SECTION_TITLES: Record<DownloadSectionKey, string> = {
  active: 'Downloading',
  queued: 'Queued',
  failed: 'Failed',
  ready: 'Saved',
};

export interface FailureNote {
  kind: FailureKind;
  /** Actionable full sentence (FAILURE_TEXT). */
  text: string;
  count: number;
}

export type DownloadListItem<T> =
  | {
      type: 'section';
      key: string;
      section: DownloadSectionKey;
      title: string;
      count: number;
      /** Failed section only: the distinct causes, most frequent first. */
      notes: FailureNote[];
    }
  | { type: 'row'; key: string; section: DownloadSectionKey; row: T; position: number };

export function sectionOf(status: DownloadStatus): DownloadSectionKey | null {
  switch (status) {
    case 'downloading':
      return 'active';
    case 'queued':
    case 'paused':
      return 'queued';
    case 'failed':
      return 'failed';
    case 'ready':
      return 'ready';
    default:
      return null; // cancelled rows are not shown
  }
}

/** "Saved · 128". */
export function sectionHeading(section: DownloadSectionKey, count: number): string {
  return `${SECTION_TITLES[section]} · ${formatNumber(count)}`;
}

/**
 * Groups rows into Downloading / Queued / Failed / Saved. Downloading and Queued keep enqueue order
 * (the drain order); Failed is most recent first; Saved is newest batch first. Sorts are stable, so
 * songs saved together (an album) keep the order they were requested in.
 */
export function buildDownloadSections<T extends DownloadRowLike>(rows: readonly T[]): DownloadListItem<T>[] {
  const buckets: Record<DownloadSectionKey, T[]> = { active: [], queued: [], failed: [], ready: [] };
  for (const r of rows) {
    const s = sectionOf(r.status);
    if (s) buckets[s].push(r);
  }
  buckets.active.sort((a, b) => a.createdAt - b.createdAt);
  buckets.queued.sort((a, b) => a.createdAt - b.createdAt);
  buckets.failed.sort((a, b) => b.updatedAt - a.updatedAt);
  buckets.ready.sort((a, b) => b.createdAt - a.createdAt);
  const out: DownloadListItem<T>[] = [];
  for (const key of ['active', 'queued', 'failed', 'ready'] as const) {
    const list = buckets[key];
    if (list.length === 0) continue;
    out.push({
      type: 'section',
      key: `section:${key}`,
      section: key,
      title: sectionHeading(key, list.length),
      count: list.length,
      notes: key === 'failed' ? failureNotes(list) : [],
    });
    list.forEach((row, position) => out.push({ type: 'row', key: `${key}:${row.songId}`, section: key, row, position }));
  }
  return out;
}

/** Saved song ids in displayed order, keeping only the ones `playable` accepts. */
export function playableOrder<T extends DownloadRowLike>(
  items: readonly DownloadListItem<T>[],
  playable: (songId: string) => boolean,
): string[] {
  const out: string[] = [];
  for (const it of items) {
    if (it.type === 'row' && it.section === 'ready' && playable(it.row.songId)) out.push(it.row.songId);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Failures and per-row labels

export function failureKindOf(row: { error: FailureKind | null }): FailureKind {
  return row.error ?? 'interrupted';
}

/** Short badge for a failed row ("Not on server", "Sign-in needed"). */
export function failureShort(row: { error: FailureKind | null }): string {
  return FAILURE_SHORT[failureKindOf(row)];
}

/** Distinct failure causes of the failed rows with their full text, most frequent first. */
export function failureNotes(rows: readonly { status: DownloadStatus; error: FailureKind | null }[], limit = 3): FailureNote[] {
  const counts = new Map<FailureKind, number>();
  for (const r of rows) {
    if (r.status !== 'failed') continue;
    const k = failureKindOf(r);
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  // Map keeps first-seen order; the stable sort keeps it for equal counts.
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, Math.max(0, limit))
    .map(([kind, count]) => ({ kind, text: FAILURE_TEXT[kind], count }));
}

/**
 * Row-specific state for a waiting row. Gate words ("Waiting for Wi-Fi") are shown once in the
 * banner, not repeated on every row.
 */
export function queuedNote(row: { status: DownloadStatus; retryAt: number | null }): string | null {
  if (row.status === 'paused') return 'Paused';
  if (row.status === 'queued' && row.retryAt !== null) return 'Retrying';
  return null;
}

/** Retry is offered for failed rows and rows waiting out a backoff (retrying skips the wait). */
export function canRetryRow(row: { status: DownloadStatus; retryAt: number | null }): boolean {
  return row.status === 'failed' || row.status === 'cancelled' || (row.status === 'queued' && row.retryAt !== null);
}

export function percentLabel(progress: number): string {
  const p = Number.isFinite(progress) ? Math.max(0, Math.min(1, progress)) : 0;
  return `${Math.floor(p * 100)}%`;
}

/** Joins the non-empty parts with " · ". */
export function joinParts(...parts: (string | null | undefined | false)[]): string {
  return parts.filter((p): p is string => typeof p === 'string' && p.length > 0).join(' · ');
}

// ---------------------------------------------------------------------------------------------
// Gate banner

export type GateActionKind = 'resume' | 'retryNow' | 'settings' | 'goOnline' | 'account';

export interface GateBanner {
  key: DownloadGate | 'retrying';
  text: string;
  hint: string | null;
  action: { kind: GateActionKind; label: string } | null;
}

/**
 * The one readout explaining why the queue is not moving, from the observed gate (prior-art §c.2:
 * never inferred from a preference). Network and storage constraints only matter while something
 * is waiting; Paused and sign-in stay visible because they also hold back future downloads.
 */
export function gateBanner(
  gate: DownloadGate,
  counts: { pending: number },
  retryAt: number | null,
): GateBanner | null {
  const pending = Math.max(0, counts.pending);
  if (gate === 'ok') {
    if (retryAt === null || pending === 0) return null;
    return {
      key: 'retrying',
      text: 'Retrying',
      hint: 'A temporary problem paused downloads. They continue after a short wait.',
      action: { kind: 'retryNow', label: 'Retry now' },
    };
  }
  if (pending === 0 && gate !== 'paused' && gate !== 'signIn') return null;
  const text = GATE_TEXT[gate] ?? '';
  switch (gate) {
    case 'waitingNetwork':
      return { key: gate, text, hint: 'Downloads continue when you are connected.', action: null };
    case 'waitingWifi':
      return { key: gate, text, hint: 'Downloads are set to Wi-Fi only.', action: { kind: 'settings', label: 'Settings' } };
    case 'storageLow':
      return { key: gate, text, hint: 'Free up space on this device to continue.', action: null };
    case 'paused':
      return {
        key: gate,
        text,
        hint: pending > 0 ? `${formatCount(pending, 'song')} waiting` : null,
        action: { kind: 'resume', label: 'Resume' },
      };
    case 'offlineMode':
      return { key: gate, text, hint: 'Downloads continue when you go online.', action: { kind: 'goOnline', label: 'Go online' } };
    case 'signIn':
      return { key: gate, text, hint: null, action: { kind: 'account', label: 'Account' } };
  }
}

// ---------------------------------------------------------------------------------------------
// Summary and storage bar

export function savedSummary(count: number, bytes: number): string {
  if (count <= 0) return 'Nothing saved yet';
  return `${formatCount(count, 'song')} · ${formatBytes(bytes)}`;
}

export interface StorageSegments {
  /** Saved music. */
  saved: number;
  /** Everything else on the device (other apps, system). */
  other: number;
  free: number;
}

/**
 * Bar fractions (0..1, summing to 1) of the device storage: saved music, other use, free space.
 * Without a total, saved music is compared with the free space only. A non-zero saved share is
 * drawn at least `minVisible` wide so a few songs on a large disk stay visible. Null when free
 * space cannot be read.
 */
export function storageSegments(
  savedBytes: number,
  freeBytes: number | null,
  totalBytes: number | null,
  minVisible = 0.015,
): StorageSegments | null {
  const saved = Math.max(0, savedBytes || 0);
  if (freeBytes == null || !Number.isFinite(freeBytes) || freeBytes < 0) return null;
  const free = freeBytes;
  let parts: StorageSegments;
  if (totalBytes != null && Number.isFinite(totalBytes) && totalBytes > 0) {
    const total = Math.max(totalBytes, saved + free);
    parts = { saved: saved / total, other: Math.max(0, total - free - saved) / total, free: free / total };
  } else {
    const total = saved + free;
    if (total <= 0) return { saved: 0, other: 0, free: 1 };
    parts = { saved: saved / total, other: 0, free: free / total };
  }
  if (saved > 0 && parts.saved < minVisible) {
    let need = minVisible - parts.saved;
    const fromOther = Math.min(need, parts.other);
    need -= fromOther;
    const fromFree = Math.min(need, parts.free);
    parts = { saved: parts.saved + fromOther + fromFree, other: parts.other - fromOther, free: parts.free - fromFree };
  }
  return parts;
}

/** "48.3 GB free of 128 GB" / "48.3 GB free"; null when free space is unknown. */
export function freeSpaceLine(freeBytes: number | null, totalBytes: number | null): string | null {
  if (freeBytes == null || !Number.isFinite(freeBytes) || freeBytes < 0) return null;
  if (totalBytes != null && Number.isFinite(totalBytes) && totalBytes > 0) {
    return `${formatBytes(freeBytes)} free of ${formatBytes(totalBytes)}`;
  }
  return `${formatBytes(freeBytes)} free`;
}

/** Song ids from `ids` that were never looked up and are not being looked up now. */
export function missingIds(ids: readonly string[], resolved: ReadonlySet<string>, inflight: ReadonlySet<string>): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const id of ids) {
    if (!id || seen.has(id) || resolved.has(id) || inflight.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}
