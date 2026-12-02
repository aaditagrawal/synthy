import { formatBytes, formatCompact, formatCount, formatNumber } from '@/lib/format';

/** Profile stat value: exact up to 9,999 ("2,044"), compact above ("12K") so a column never wraps. */
export function formatStat(n: number): string {
  const v = Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0;
  return v < 10_000 ? formatNumber(v) : formatCompact(v);
}

export interface DownloadCounts {
  supported: boolean;
  readyCount: number;
  readyBytes: number;
  activeCount: number;
  queuedCount: number;
}

/** The Downloads entry's one useful value: work in flight first, then what is saved. */
export function downloadsValue(s: DownloadCounts): string {
  if (!s.supported) return 'Not on this device';
  const pending = s.activeCount + s.queuedCount;
  if (pending > 0) return `Saving ${formatCount(pending, 'song')}`;
  if (s.readyCount === 0) return 'None yet';
  return `${formatCount(s.readyCount, 'song')} · ${formatBytes(s.readyBytes)}`;
}

export type ProfileSection = 'playlists' | 'liked' | 'recent';

export interface LibraryStatus {
  /** The local library query failed. */
  failed: boolean;
  /** A full sync has completed at least once for this account. */
  synced: boolean;
  /** A sync is running right now. */
  syncing: boolean;
}

const EMPTY_COPY: Record<ProfileSection, string> = {
  playlists: 'No playlists on your server yet.',
  liked: 'Songs you like show up here.',
  recent: 'Nothing played yet. Songs you play show up here.',
};

/** Honest copy for an empty Profile section: a read failure or an unsynced library is not "empty". */
export function emptySectionNote(section: ProfileSection, s: LibraryStatus): string {
  if (s.failed) return "Couldn't read your library on this device. Pull down to try again.";
  // History is recorded locally, so "nothing played" is true before the first sync too.
  if (!s.synced && section !== 'recent') {
    return s.syncing ? 'Your library is still syncing.' : "Your library hasn't synced yet. Pull down to sync.";
  }
  return EMPTY_COPY[section];
}
