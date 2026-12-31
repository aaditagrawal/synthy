// SQLite-backed data for the Library (Favorites) tab: one paged hook per chip.

import { useEffect, useState } from 'react';

import { subscribe, type TableName } from '@/db/database';
import { listAlbums } from '@/db/repo/albums';
import { listArtists } from '@/db/repo/artists';
import { listPlaylists } from '@/db/repo/playlists';
import { countSongs, listSongs } from '@/db/repo/songs';
import type { AlbumRow, ArtistRow, PlaylistRow, SongRow } from '@/db/types';

import { albumRepoSort, artistRepoSort, playlistRepoSort, songRepoSort, type LibrarySort, type LibraryView } from './logic';
import { usePagedRows, type PagedState } from './usePaged';

// Download status changes (queued, running, failed) never change these rows: row badges read the
// downloads store themselves. Only READY membership matters, for the Downloaded view, and the
// downloads module invalidates 'downloaded' exactly when READY membership changes (PERF-06).
// Local play bumps invalidate only 'plays', so the Most played sort subscribes to it.
const SONG_TABLES: TableName[] = ['songs', 'starred'];
const tablesFor = (base: TableName, view: LibraryView, sort?: LibrarySort): TableName[] => [
  ...(view === 'downloaded' ? [base, 'starred', 'songs', 'downloaded'] as TableName[] : [base, 'starred'] as TableName[]),
  ...(sort === 'mostPlayed' ? ['plays'] as TableName[] : []),
];

export function useLibrarySongs(view: LibraryView, sort: LibrarySort, enabled: boolean): PagedState<SongRow> {
  return usePagedRows(
    `songs:${view}:${sort}`,
    tablesFor('songs', view, sort),
    (offset, limit) =>
      listSongs({
        starredOnly: view === 'favorites',
        downloadedOnly: view === 'downloaded',
        sort: songRepoSort(sort, view),
        offset,
        limit,
      }),
    { enabled, pageSize: 150, scope: view },
  );
}

export function useLibraryAlbums(view: LibraryView, sort: LibrarySort, enabled: boolean): PagedState<AlbumRow> {
  return usePagedRows(
    `albums:${view}:${sort}`,
    tablesFor('albums', view, sort),
    (offset, limit) =>
      listAlbums({
        starredOnly: view === 'favorites',
        downloadedOnly: view === 'downloaded',
        sort: albumRepoSort(sort, view),
        offset,
        limit,
      }),
    { enabled, pageSize: 120, scope: view },
  );
}

export type ArtistScope = 'albumArtists' | 'all';

/**
 * Artists load in one page: the Entire library view needs the full list for its A–Z rail, and
 * artist counts are small compared with songs.
 */
export function useLibraryArtists(view: LibraryView, sort: LibrarySort, enabled: boolean, scope: ArtistScope = 'albumArtists'): PagedState<ArtistRow> {
  return usePagedRows(
    `artists:${view}:${sort}:${scope}`,
    tablesFor('artists', view),
    () =>
      listArtists({
        starredOnly: view === 'favorites',
        downloadedOnly: view === 'downloaded',
        // The entire library defaults to album artists (as Navidrome's index does); "All artists" adds
        // track-only and contributing artists (parity W10). Favorites list everything liked.
        albumArtistsOnly: view === 'library' && scope === 'albumArtists',
        sort: artistRepoSort(sort, view),
      }),
    { enabled, singlePage: true, scope: `${view}:${scope}` },
  );
}

export function useLibraryPlaylists(view: LibraryView, sort: LibrarySort, enabled: boolean): PagedState<PlaylistRow> {
  return usePagedRows(
    `playlists:${view}:${sort}`,
    tablesFor('playlists', view),
    () => listPlaylists({ downloadedOnly: view === 'downloaded', sort: playlistRepoSort(sort) }),
    { enabled, singlePage: true, scope: view },
  );
}

/** Live count for a song filter (Liked Songs card, Downloads card). */
export function useSongCount(filter: { starredOnly?: boolean; downloadedOnly?: boolean }): number | null {
  const [count, setCount] = useState<number | null>(null);
  const { starredOnly, downloadedOnly } = filter;
  useEffect(() => {
    let alive = true;
    let running = false;
    let dirty = false;
    // Single-flight: invalidations during a count coalesce into one recount after it settles.
    const load = () => {
      if (running) {
        dirty = true;
        return;
      }
      running = true;
      dirty = false;
      countSongs({ starredOnly, downloadedOnly })
        .then((n) => alive && setCount(n))
        .catch(() => undefined)
        .finally(() => {
          running = false;
          if (alive && dirty) load();
        });
    };
    load();
    const unsub = subscribe(downloadedOnly ? [...SONG_TABLES, 'downloaded'] : SONG_TABLES, load);
    return () => {
      alive = false;
      unsub();
    };
  }, [starredOnly, downloadedOnly]);
  return count;
}
