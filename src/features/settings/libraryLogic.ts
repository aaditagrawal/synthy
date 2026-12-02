// Pure helpers for the Downloads, Storage and Library settings sections: value labels, the music
// folder picker options and the sync status readout. No React Native imports (bun-testable).

import { formatBytes, formatCount, formatRelative, parseServerDate } from '@/lib/format';

import { lastSyncLabel, syncPhaseLabel, type Option } from './logic';

// ---------------------------------------------------------------------------
// Downloads

export interface SavedCounts {
  readyCount: number;
  readyBytes: number;
  activeCount: number;
  queuedCount: number;
  failedCount: number;
}

/** Any row the engine tracks (saved, in progress, waiting or failed). */
export function hasAnyDownloads(c: SavedCounts): boolean {
  return c.readyCount + c.activeCount + c.queuedCount + c.failedCount > 0;
}

/**
 * Trailing value of "Saved music": the size of READY files only (prior-art c.1 / f.2: an unfinished
 * transfer is not saved, so the measured music folder, which also holds `.part` files, is not used).
 */
export function savedMusicValue(c: SavedCounts): string {
  if (c.readyCount <= 0) return 'None';
  return c.readyBytes > 0 ? formatBytes(c.readyBytes) : formatCount(c.readyCount, 'song');
}

/**
 * One line under "Saved music": "120 songs, 3 in progress, 1 failed", or what to do when nothing is
 * saved (the value already says "None", so the line never repeats it).
 */
export function savedMusicDetail(c: SavedCounts): string {
  const parts: string[] = [];
  if (c.readyCount > 0) parts.push(formatCount(c.readyCount, 'song'));
  const pending = c.activeCount + c.queuedCount;
  if (pending > 0) parts.push(`${pending.toLocaleString('en-US')} in progress`);
  if (c.failedCount > 0) parts.push(`${c.failedCount.toLocaleString('en-US')} failed`);
  if (!parts.length) return 'Download an album or playlist to listen offline.';
  return parts.join(', ');
}

/** Confirmation body for "Remove all downloads"; names what is lost and what turns off. */
export function removeAllMessage(c: SavedCounts, likedOn: boolean): string {
  const parts: string[] = [];
  if (c.readyCount > 0) {
    const size = c.readyBytes > 0 ? ` (${formatBytes(c.readyBytes)})` : '';
    parts.push(`${formatCount(c.readyCount, 'saved song')}${size} and ${c.readyCount === 1 ? 'its' : 'their'} artwork will be deleted from this device.`);
  }
  if (c.activeCount + c.queuedCount > 0) parts.push('Unfinished downloads are cancelled.');
  if (c.failedCount > 0) parts.push('Failed downloads are cleared.');
  if (likedOn) parts.push('Downloading liked songs turns off.');
  parts.push('Your library on the server is not changed.');
  return parts.join(' ');
}

// ---------------------------------------------------------------------------
// Storage

export interface UsageLike {
  musicBytes: number;
  artBytes: number;
  imageCacheBytes: number | null;
  freeBytes: number | null;
  totalBytes: number | null;
}

export function imageCacheValue(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined) return 'Size unknown';
  return bytes > 0 ? formatBytes(bytes) : 'Empty';
}

/** "12 GB free of 64 GB" / "12 GB free" / null when the device does not report it. */
export function freeSpaceValue(free: number | null | undefined, total: number | null | undefined): string | null {
  if (typeof free !== 'number' || !Number.isFinite(free) || free < 0) return null;
  return typeof total === 'number' && total > 0 ? `${formatBytes(free)} of ${formatBytes(total)}` : formatBytes(free);
}

/** Bytes Synthy itself uses on the device (saved music + saved art + measured image cache). */
export function beatlyBytes(u: UsageLike): number {
  return Math.max(0, u.musicBytes) + Math.max(0, u.artBytes) + Math.max(0, u.imageCacheBytes ?? 0);
}

/** Footer of the Storage page's first group: one total instead of a breakdown legend (prior-art f.2). */
export function beatlyUsageNote(u: UsageLike | null | undefined): string | null {
  if (!u) return null;
  const bytes = beatlyBytes(u);
  return bytes > 0 ? `Synthy uses ${formatBytes(bytes)} on this device.` : 'Synthy keeps nothing on this device yet.';
}

export interface StorageSegment {
  key: 'music' | 'art' | 'cache' | 'other' | 'free';
  /** Share of the device's total space, 0..1; the non-empty segments sum to 1. */
  fraction: number;
}

/**
 * Device storage split into Synthy's parts, other apps and free space for the Storage bar. Non-empty
 * Synthy parts get at least `minVisible` so a few saved songs still show; null when the device does not
 * report its total or free space (the bar would be a guess).
 */
export function storageSegments(u: UsageLike, minVisible = 0.015): StorageSegment[] | null {
  const total = u.totalBytes;
  const free = u.freeBytes;
  if (typeof total !== 'number' || !Number.isFinite(total) || total <= 0) return null;
  if (typeof free !== 'number' || !Number.isFinite(free) || free < 0) return null;
  const clamp = (n: number | null) => Math.max(0, n ?? 0);
  const parts: StorageSegment[] = [
    { key: 'music', fraction: clamp(u.musicBytes) / total },
    { key: 'art', fraction: clamp(u.artBytes) / total },
    { key: 'cache', fraction: clamp(u.imageCacheBytes) / total },
  ];
  const ours = parts.reduce((sum, p) => sum + p.fraction, 0);
  const freeFraction = Math.min(1, free / total);
  parts.push({ key: 'other', fraction: Math.max(0, 1 - freeFraction - ours) });
  parts.push({ key: 'free', fraction: freeFraction });
  for (const p of parts) if (p.key !== 'free' && p.key !== 'other' && p.fraction > 0) p.fraction = Math.max(p.fraction, minVisible);
  const sum = parts.reduce((s, p) => s + p.fraction, 0);
  return parts.filter((p) => p.fraction > 0).map((p) => ({ key: p.key, fraction: p.fraction / sum }));
}

// ---------------------------------------------------------------------------
// Library (music folders)

export interface FolderLike {
  id: number;
  name: string;
}

export const ALL_LIBRARIES = 'All libraries';

/** Name shown for a folder id that the folder list does not (or not yet) contain. */
export function fallbackFolderName(id: number): string {
  return `Library ${id}`;
}

/**
 * Picker options: "All libraries" first, then the server's folders in server order (duplicates and
 * blank names cleaned). A selected id the server no longer lists stays visible so the current value
 * is never hidden.
 */
export function musicFolderOptions(folders: readonly FolderLike[] | null | undefined, current: number | null): Option<number | null>[] {
  const out: Option<number | null>[] = [{ value: null, label: ALL_LIBRARIES, description: 'Every library on the server.' }];
  const seen = new Set<number>();
  for (const f of folders ?? []) {
    if (typeof f?.id !== 'number' || !Number.isInteger(f.id) || seen.has(f.id)) continue;
    seen.add(f.id);
    const name = typeof f.name === 'string' && f.name.trim() ? f.name.trim() : fallbackFolderName(f.id);
    out.push({ value: f.id, label: name });
  }
  if (current !== null && !seen.has(current)) {
    out.push({
      value: current,
      label: fallbackFolderName(current),
      description: folders ? 'The server no longer lists this library.' : undefined,
    });
  }
  return out;
}

export function musicFolderLabel(folders: readonly FolderLike[] | null | undefined, current: number | null): string {
  if (current === null) return folders?.length === 1 ? folders[0].name?.trim() || ALL_LIBRARIES : ALL_LIBRARIES;
  const f = (folders ?? []).find((x) => x.id === current);
  return f && typeof f.name === 'string' && f.name.trim() ? f.name.trim() : fallbackFolderName(current);
}

// ---------------------------------------------------------------------------
// Sync readout

export interface SyncLike {
  running: boolean;
  phase: string;
  done: number;
  total?: number;
  error?: string;
  lastSyncedAt?: string;
  lastFullSyncAt?: string;
}

export interface SyncView {
  /** Trailing value of "Sync now". */
  value: string;
  /** 0..1 when the running phase has a known total; null otherwise (indeterminate). */
  progress: number | null;
  /** Persistent error line (sync failed), or null. */
  error: string | null;
}

export function syncProgress(done: number, total: number | undefined): number | null {
  if (!(typeof total === 'number' && total > 0)) return null;
  const d = Number.isFinite(done) && done > 0 ? done : 0;
  return Math.min(1, d / total);
}

/** "database table is locked" -> "Database table is locked." (raw engine text reads as a sentence). */
export function asSentence(text: string): string {
  const t = text.trim();
  if (!t) return t;
  const first = t.charAt(0).toUpperCase() + t.slice(1);
  return /[.!?…]$/.test(first) ? first : `${first}.`;
}

export function syncView(s: SyncLike, now: number): SyncView {
  if (s.running) {
    return { value: syncPhaseLabel(s.phase, s.done, s.total) || 'Syncing', progress: syncProgress(s.done, s.total), error: null };
  }
  const error = s.phase === 'error' ? (s.error?.trim() ? asSentence(s.error) : 'The last sync did not finish.') : null;
  return { value: error ? 'Sync failed' : lastSyncLabel(s.lastSyncedAt, now), progress: null, error };
}

/** "Last full sync 2 h ago" / "No full sync yet" (description of the Full resync row). */
export function lastFullSyncLabel(at: string | undefined, now: number): string {
  const label = lastSyncLabel(at, now);
  return label === 'Not synced yet' ? 'No full sync yet' : label.replace(/^Synced /, 'Last full sync ');
}

// ---------------------------------------------------------------------------
// Server scan (admin; parity W19)

export interface ScanLike {
  scanning: boolean;
  count: number;
  lastScan?: string;
  error?: string;
  scanType?: 'full' | 'quick';
}

/** Row value for the server's scan state: "Scanning · 1,204 files", "2 h ago · 2,044 files", "Failed". */
export function scanStatusValue(s: ScanLike | null, now: number): string {
  if (!s) return '';
  const files = s.count > 0 ? formatCount(s.count, 'file') : '';
  if (s.scanning) return [s.scanType === 'full' ? 'Full scan running' : 'Scanning', files].filter(Boolean).join(' · ');
  if (s.error) return 'Last scan failed';
  const at = parseServerDate(s.lastScan);
  const when = at ? formatRelative(at, now).replace(/^(Just now|Yesterday)$/, (w) => w.toLowerCase()) : '';
  return [when ? `Last scan ${when}` : 'Not scanned yet', files].filter(Boolean).join(' · ');
}

/** True when a scan that was running has finished (the catalog should be re-read). */
export function scanFinished(prev: ScanLike | null, next: ScanLike | null): boolean {
  return !!prev?.scanning && !!next && !next.scanning;
}
