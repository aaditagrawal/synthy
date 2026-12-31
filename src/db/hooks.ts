// Reactive SQLite reads for React. `useDbQuery` re-runs when any listed table is invalidated, keeps
// the previous data while reloading, drops stale results, and shares one query per key across
// components (useSyncExternalStore over queryCache.ts).
//
// The `key` must capture every input of `fn` (the first element names the query).
import { useState, useSyncExternalStore } from 'react';

import { dbEpoch, type TableName } from './core';
import { disabledSnapshot, getEntry, type QueryState } from './queryCache';
import { getAlbum, getAlbumInfo, listAlbums, artistAlbums, artistAppearsOn, albumsByYear, albumsByDecade, highestRatedAlbums, type AlbumSort, type ListAlbumsOptions } from './repo/albums';
import { getArtist, getArtistInfo, listArtists, type ListArtistsOptions } from './repo/artists';
import { listGenres, topGenres, type ListGenresOptions } from './repo/genres';
import { listeningStats, recentHistory, recentSongs, trendingAlbums, historyCount } from './repo/history';
import { isLibrarySynced } from './repo/meta';
import { getPlaylist, listPlaylists, playlistsContaining, playlistSongs, type ListPlaylistsOptions } from './repo/playlists';
import { searchLocal, type SearchOptions } from './repo/search';
import {
  albumsByGenre,
  libraryCounts,
  likedSongs,
  mostPlayedAlbums,
  randomAlbums,
  recentlyAddedAlbums,
  recentlyPlayedAlbums,
  starredAlbums,
  starredArtists,
  type LikedSort,
} from './repo/shelves';
import { albumSongs, artistSongs, getSong, getSongInfo, getSongs, listSongs, type ArtistSongSort, type ListSongsOptions } from './repo/songs';

export interface DbQueryResult<T> {
  data: T | undefined;
  loading: boolean;
  error?: unknown;
  /** Increments on every settled run. */
  version: number;
  reload(): void;
}

export interface DbQueryOptions {
  enabled?: boolean;
  /** When the key changes, keep showing the previous key's data until the new result arrives. */
  keepPreviousData?: boolean;
}

// Virtual keys (see core.ts): 'plays' for play-count / played-at bumps, 'downloaded' for READY membership.
const PLAY_SORTS: ReadonlySet<string> = new Set(['playCount', 'recent']);

/** True when a song/album list's order or filter depends on play counts or played-at. */
export function dependsOnPlays(opts: { sort?: string; playedOnly?: boolean }): boolean {
  return opts.playedOnly === true || (opts.sort !== undefined && PLAY_SORTS.has(opts.sort));
}

/** `base` plus 'plays' / 'downloaded' when the query reads them. */
export function withReadKeys(base: readonly TableName[], reads: { plays?: boolean; downloaded?: boolean }): TableName[] {
  const out = [...base];
  if (reads.plays) out.push('plays');
  if (reads.downloaded) out.push('downloaded');
  return out;
}

const noopSubscribe = () => () => undefined;
const noop = () => undefined;

export function useDbQuery<T>(key: unknown[], tables: TableName[], fn: () => Promise<T>, opts?: DbQueryOptions): DbQueryResult<T> {
  const enabled = opts?.enabled ?? true;
  const keep = opts?.keepPreviousData ?? false;
  // getEntry is an idempotent cache lookup keyed by (account epoch, key).
  const entry = enabled ? getEntry<T>(key, tables, fn) : null;
  const state: QueryState<T> = useSyncExternalStore(
    entry ? entry.subscribe : noopSubscribe,
    entry ? entry.getSnapshot : disabledSnapshot<T>,
    entry ? entry.getSnapshot : disabledSnapshot<T>,
  );
  const epoch = dbEpoch();
  const [held, setHeld] = useState<{ epoch: number; data: T | undefined }>({ epoch, data: undefined });
  if (held.epoch !== epoch || (keep && state.data !== undefined && state.data !== held.data)) {
    setHeld({ epoch, data: keep ? state.data : undefined });
  }
  const data = state.data !== undefined ? state.data : keep && enabled && held.epoch === epoch ? held.data : undefined;
  return {
    data,
    loading: state.loading || (enabled && state.data === undefined && state.error === undefined && state.version === 0),
    error: state.error,
    version: state.version,
    reload: entry ? entry.reload : noop,
  };
}

// Songs -------------------------------------------------------------------------------------------

export function useSong(id: string | null | undefined) {
  return useDbQuery(['song', id], ['songs'], () => getSong(id as string), { enabled: !!id });
}

export function useSongInfo(id: string | null | undefined) {
  // The info sheet shows the play count and last played time.
  return useDbQuery(['songInfo', id], ['songs', 'plays'], () => getSongInfo(id as string), { enabled: !!id });
}

/** Songs for ids in order (queue, history). */
export function useSongsByIds(ids: readonly string[] | null | undefined) {
  return useDbQuery(['songsByIds', ids], ['songs'], () => getSongs(ids ?? []), { enabled: !!ids });
}

export function useSongList(opts: ListSongsOptions = {}) {
  const tables = withReadKeys(['songs'], { plays: dependsOnPlays(opts), downloaded: opts.downloadedOnly });
  return useDbQuery(['songList', opts], tables, () => listSongs(opts));
}

export function useAlbumSongs(albumId: string | null | undefined) {
  return useDbQuery(['albumSongs', albumId], ['songs'], () => albumSongs(albumId as string), { enabled: !!albumId });
}

export function useArtistSongs(artistId: string | null | undefined, opts: { sort?: ArtistSongSort; limit?: number } = {}) {
  return useDbQuery(['artistSongs', artistId, opts], withReadKeys(['songs'], { plays: dependsOnPlays(opts) }), () => artistSongs(artistId as string, opts), {
    enabled: !!artistId,
  });
}

export function useLikedSongs(opts: { sort?: LikedSort; dir?: 'asc' | 'desc'; limit?: number; downloadedOnly?: boolean } = {}) {
  const tables = withReadKeys(['songs', 'starred'], { plays: opts.sort === 'playCount', downloaded: opts.downloadedOnly });
  return useDbQuery(['likedSongs', opts], tables, () => likedSongs(opts));
}

export function useRecentSongs(limit = 20) {
  return useDbQuery(['recentSongs', limit], ['history', 'songs'], () => recentSongs(limit));
}

// Albums ------------------------------------------------------------------------------------------

export function useAlbum(id: string | null | undefined) {
  return useDbQuery(['album', id], ['albums'], () => getAlbum(id as string), { enabled: !!id });
}

export function useAlbumInfo(id: string | null | undefined) {
  return useDbQuery(['albumInfo', id], ['album_info'], () => getAlbumInfo(id as string), { enabled: !!id });
}

export function useAlbums(opts: ListAlbumsOptions = {}) {
  const tables = withReadKeys(['albums'], { plays: dependsOnPlays(opts), downloaded: opts.downloadedOnly });
  return useDbQuery(['albums', opts], tables, () => listAlbums(opts));
}

export function useArtistAlbums(artistId: string | null | undefined) {
  return useDbQuery(['artistAlbums', artistId], ['albums'], () => artistAlbums(artistId as string), { enabled: !!artistId });
}

export function useArtistAppearsOn(artistId: string | null | undefined, limit = 50) {
  return useDbQuery(['artistAppearsOn', artistId, limit], ['albums', 'songs'], () => artistAppearsOn(artistId as string, limit), {
    enabled: !!artistId,
  });
}

export function useRecentlyAddedAlbums(limit = 20) {
  return useDbQuery(['recentlyAdded', limit], ['albums'], () => recentlyAddedAlbums(limit));
}

export function useRecentlyPlayedAlbums(limit = 20) {
  return useDbQuery(['recentlyPlayed', limit], ['albums', 'plays'], () => recentlyPlayedAlbums(limit));
}

export function useMostPlayedAlbums(limit = 20) {
  return useDbQuery(['mostPlayed', limit], ['albums', 'plays'], () => mostPlayedAlbums(limit));
}

/** Stable for the local day unless `seed` is given. */
export function useRandomAlbums(limit = 20, seed?: string | number) {
  return useDbQuery(['randomAlbums', limit, seed ?? null], ['albums'], () => (seed === undefined ? randomAlbums(limit) : randomAlbums(limit, seed)));
}

export function useAlbumsByGenre(genre: string | null | undefined, opts: { sort?: AlbumSort; dir?: 'asc' | 'desc'; limit?: number; offset?: number } = {}) {
  // albumsByGenre sorts by play count unless told otherwise.
  const plays = dependsOnPlays({ sort: opts.sort ?? 'playCount' });
  return useDbQuery(['albumsByGenre', genre, opts], withReadKeys(['albums'], { plays }), () => albumsByGenre(genre as string, opts), { enabled: !!genre });
}

export function useHighestRatedAlbums(opts: Omit<ListAlbumsOptions, 'sort' | 'ratedOnly'> = {}) {
  return useDbQuery(['highestRatedAlbums', opts], withReadKeys(['albums'], { plays: dependsOnPlays(opts), downloaded: opts.downloadedOnly }), () => highestRatedAlbums(opts));
}

export function useAlbumsByYear(fromYear: number, toYear = fromYear, opts: Omit<ListAlbumsOptions, 'fromYear' | 'toYear'> = {}) {
  return useDbQuery(['albumsByYear', fromYear, toYear, opts], withReadKeys(['albums', 'songs'], { plays: dependsOnPlays(opts), downloaded: opts.downloadedOnly }), () => albumsByYear(fromYear, toYear, opts));
}

export function useAlbumsByDecade(decade: number, opts: Omit<ListAlbumsOptions, 'fromYear' | 'toYear'> = {}) {
  return useDbQuery(['albumsByDecade', decade, opts], withReadKeys(['albums', 'songs'], { plays: dependsOnPlays(opts), downloaded: opts.downloadedOnly }), () => albumsByDecade(decade, opts));
}

export function useTrendingAlbums(opts: { days?: number; limit?: number; fill?: boolean } = {}) {
  // Filled with most-played albums when history is short.
  return useDbQuery(['trendingAlbums', opts], ['history', 'albums', 'songs', 'plays'], () => trendingAlbums(opts));
}

export function useStarredAlbums(opts: { sort?: AlbumSort; dir?: 'asc' | 'desc'; limit?: number } = {}) {
  return useDbQuery(['starredAlbums', opts], ['albums', 'starred'], () => starredAlbums(opts));
}

// Artists -----------------------------------------------------------------------------------------

export function useArtist(id: string | null | undefined) {
  return useDbQuery(['artist', id], ['artists'], () => getArtist(id as string), { enabled: !!id });
}

export function useArtistInfo(id: string | null | undefined) {
  return useDbQuery(['artistInfo', id], ['artist_info'], () => getArtistInfo(id as string), { enabled: !!id });
}

export function useArtists(opts: ListArtistsOptions = {}) {
  const tables = withReadKeys(['artists'], { downloaded: opts.downloadedOnly });
  return useDbQuery(['artists', opts], tables, () => listArtists(opts));
}

export function useAllArtists(opts: ListArtistsOptions = {}) { return useArtists({ ...opts, albumArtistsOnly: false }); }
export function useAlbumArtists(opts: ListArtistsOptions = {}) { return useArtists({ ...opts, albumArtistsOnly: true }); }

export function useSongsByGenre(genre: string | null | undefined, opts: Omit<ListSongsOptions, 'genre'> = {}) {
  return useDbQuery(['songsByGenre', genre, opts], withReadKeys(['songs'], { plays: dependsOnPlays(opts), downloaded: opts.downloadedOnly }),
    () => listSongs({ ...opts, genre: genre ?? '' }), { enabled: !!genre });
}

export function useStarredArtists(limit?: number) {
  return useDbQuery(['starredArtists', limit ?? null], ['artists', 'starred'], () => starredArtists({ limit }));
}

// Playlists ---------------------------------------------------------------------------------------

export function usePlaylist(id: string | null | undefined) {
  return useDbQuery(['playlist', id], ['playlists'], () => getPlaylist(id as string), { enabled: !!id });
}

export function usePlaylistSongs(id: string | null | undefined) {
  return useDbQuery(['playlistSongs', id], ['playlist_entries', 'songs'], () => playlistSongs(id as string), { enabled: !!id });
}

export function usePlaylists(opts: ListPlaylistsOptions = {}) {
  const tables = withReadKeys(opts.downloadedOnly ? ['playlists', 'playlist_entries'] : ['playlists'], { downloaded: opts.downloadedOnly });
  return useDbQuery(['playlists', opts], tables, () => listPlaylists(opts));
}

export function usePlaylistsContaining(songId: string | null | undefined) {
  return useDbQuery(['playlistsContaining', songId], ['playlists', 'playlist_entries'], () => playlistsContaining(songId as string), {
    enabled: !!songId,
  });
}

// Genres, counts, history, search -----------------------------------------------------------------

export function useGenres(opts: ListGenresOptions = {}) {
  return useDbQuery(['genres', opts], ['genres'], () => listGenres(opts));
}

export function useTopGenres(limit = 12) {
  // Each genre's cover is its most played album.
  return useDbQuery(['topGenres', limit], ['genres', 'albums', 'plays'], () => topGenres(limit));
}

export function useLibraryCounts() {
  // The downloaded count changes only with READY membership.
  return useDbQuery(['libraryCounts'], ['songs', 'albums', 'artists', 'playlists', 'genres', 'starred', 'downloaded'], libraryCounts);
}

export function useRecentHistory(limit = 100) {
  return useDbQuery(['recentHistory', limit], ['history', 'songs'], () => recentHistory(limit));
}

export function useHistoryCount() {
  return useDbQuery(['historyCount'], ['history'], historyCount);
}

export function useListeningStats(opts: { days?: number; top?: number } = {}) {
  return useDbQuery(['listeningStats', opts], ['history', 'songs', 'albums', 'artists'], () => listeningStats(opts));
}

/** True once a full sync completed (screens fall back to server search3 until then). */
export function useIsLibrarySynced() {
  return useDbQuery(['isLibrarySynced'], ['meta'], isLibrarySynced);
}

/** Instant local search; keeps the previous results visible while the next query runs. */
export function useLocalSearch(query: string, opts: SearchOptions = {}) {
  const q = query.trim();
  return useDbQuery(['localSearch', q, opts], ['songs', 'albums', 'artists', 'playlists'], () => searchLocal(q, opts), {
    enabled: q.length > 0,
    keepPreviousData: true,
  });
}
