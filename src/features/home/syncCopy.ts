/** Honest first-sync copy for Home (pure). Numbers come straight from the sync engine's progress. */

export type SyncPhaseLike = 'idle' | 'checking' | 'songs' | 'albums' | 'artists' | 'playlists' | 'starred' | 'genres' | 'done' | 'error';

export interface SyncLike {
  phase: SyncPhaseLike;
  running: boolean;
  done: number;
  total?: number;
  error?: string;
}

export interface SyncBannerCopy {
  title: string;
  message: string;
  /** 0..1 when the engine knows a total, otherwise null (indeterminate). */
  progress: number | null;
  failed: boolean;
}

const PHASE_LABEL: Record<SyncPhaseLike, string> = {
  idle: 'Preparing',
  checking: 'Checking your server',
  songs: 'Indexing songs',
  albums: 'Reading albums',
  artists: 'Reading artists',
  playlists: 'Reading playlists',
  starred: 'Reading your likes',
  genres: 'Reading genres',
  done: 'Finishing up',
  error: 'Sync stopped',
};

/**
 * Returns the banner for an empty local library: progress while the first sync runs, the error
 * when it failed, or an empty-library note after a successful sync with nothing in it.
 */
export function firstSyncCopy(sync: SyncLike, libraryEmpty: boolean, serverName: string): SyncBannerCopy | null {
  if (!libraryEmpty) return null;
  if (sync.phase === 'error' && !sync.running) {
    return {
      title: 'Your library could not be synced',
      message: sync.error || `Unable to reach ${serverName}. Pull down to try again.`,
      progress: null,
      failed: true,
    };
  }
  if (sync.running) {
    const known = typeof sync.total === 'number' && sync.total > 0;
    const counts = known
      ? `${sync.done.toLocaleString('en-US')} of ${sync.total!.toLocaleString('en-US')}`
      : sync.done > 0
        ? `${sync.done.toLocaleString('en-US')} so far`
        : '';
    return {
      title: 'Syncing your library',
      message: counts ? `${PHASE_LABEL[sync.phase]} · ${counts}` : `${PHASE_LABEL[sync.phase]}…`,
      progress: known ? Math.min(1, sync.done / sync.total!) : null,
      failed: false,
    };
  }
  if (sync.phase === 'done') {
    return {
      title: 'No music on this server yet',
      message: `${serverName} has no albums in the libraries this account can see.`,
      progress: null,
      failed: false,
    };
  }
  return null;
}
