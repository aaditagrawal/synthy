import { useDbQuery } from '@/db/hooks';
import { recentSongs } from '@/db/repo/history';
import { listPlaylists } from '@/db/repo/playlists';
import { libraryCounts } from '@/db/repo/shelves';
import type { LibraryCounts, PlaylistRow, SongRow } from '@/db/types';
import { useSession } from '@/state/session';

export interface ProfileStats {
  likedSongs: number;
  playlists: number;
  /** Starred artists (the design's "Following"). */
  following: number;
  downloads: number;
}

export interface ProfileIdentity {
  displayName: string;
  username: string;
  server: string;
  isAdmin: boolean;
}

const PLAYLIST_SHELF = 12;
const RECENT_ROWS = 10;
// Stable empties so memoized consumers do not see a new array on every render while loading.
const NO_PLAYLISTS: PlaylistRow[] = [];
const NO_SONGS: SongRow[] = [];

function toStats(c: LibraryCounts): ProfileStats {
  return { likedSongs: c.likedSongs, playlists: c.playlists, following: c.starredArtists, downloads: c.downloadedSongs };
}

export function useProfileIdentity(): ProfileIdentity | null {
  const account = useSession((s) => s.account);
  if (!account) return null;
  const host = /^[a-z]+:\/\/([^/]+)/i.exec(account.baseUrl)?.[1] ?? account.baseUrl;
  return {
    displayName: account.displayName?.trim() || account.username,
    username: account.username,
    server: host,
    isAdmin: account.isAdmin === true,
  };
}

export function useProfileData(): {
  stats: ProfileStats | null;
  playlists: PlaylistRow[];
  recent: SongRow[];
  loading: boolean;
  /** The local library read failed (nothing to show is not the same as an empty library). */
  failed: boolean;
  reload(): void;
} {
  const accountId = useSession((s) => s.account?.id ?? null);
  const enabled = { enabled: accountId !== null };
  // Three queries so a download status change re-reads only the cheap counts, not playlists and history (PERF-06).
  // The counts follow READY membership ('downloaded'); the recent rows read their download marks from the
  // downloads store, so they need neither 'downloaded' nor play-count bumps ('plays').
  const counts = useDbQuery(['profile', 'counts', accountId], ['songs', 'starred', 'artists', 'playlists', 'downloaded'], libraryCounts, enabled);
  const playlists = useDbQuery(
    ['profile', 'playlists', accountId],
    ['playlists'],
    () => listPlaylists({ sort: 'changed', limit: PLAYLIST_SHELF }),
    enabled,
  );
  const recent = useDbQuery(['profile', 'recent', accountId], ['history', 'songs', 'starred'], () => recentSongs(RECENT_ROWS), enabled);
  const queries = [counts, playlists, recent];
  return {
    stats: counts.data ? toStats(counts.data) : null,
    playlists: playlists.data ?? NO_PLAYLISTS,
    recent: recent.data ?? NO_SONGS,
    loading: queries.some((q) => q.data === undefined && q.loading),
    failed: queries.some((q) => q.data === undefined && q.error !== undefined),
    reload: () => {
      counts.reload();
      playlists.reload();
      recent.reload();
    },
  };
}
