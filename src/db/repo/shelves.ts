// Home / Library / Profile shelf helpers composed from the repos.
import { db } from '../core';
import { dayIndex } from '../text';
import type { AlbumRow, ArtistRow, LibraryCounts, SongRow } from '../types';
import { listAlbums, seededAlbums, type AlbumSort } from './albums';
import { listArtists } from './artists';
import { listSongs, type SongSort } from './songs';

export { topGenres } from './genres';
export { recentAlbumsFromHistory, recentSongs, trendingAlbums } from './history';

/** Newest additions to the library (server `created`). */
export function recentlyAddedAlbums(limit = 20): Promise<AlbumRow[]> {
  return listAlbums({ sort: 'added', limit });
}

/** Albums by the server's last play date (Navidrome `played`, kept current by scrobbles). */
export function recentlyPlayedAlbums(limit = 20): Promise<AlbumRow[]> {
  return listAlbums({ sort: 'recent', playedOnly: true, limit }).then((rows) => rows.filter((a) => a.playedAt !== null));
}

/** Albums by server play count (only albums played at least once). */
export function mostPlayedAlbums(limit = 20): Promise<AlbumRow[]> {
  return listAlbums({ sort: 'playCount', playedOnly: true, limit }).then((rows) => rows.filter((a) => a.playCount > 0));
}

/** Random albums that stay the same for the whole local day (or for an explicit `seed`). */
export function randomAlbums(limit = 20, seed: string | number = dayIndex()): Promise<AlbumRow[]> {
  return seededAlbums(`albums:${seed}`, limit);
}

export function albumsByGenre(
  genre: string,
  opts: { sort?: AlbumSort; dir?: 'asc' | 'desc'; limit?: number; offset?: number } = {},
): Promise<AlbumRow[]> {
  return listAlbums({ genre, sort: opts.sort ?? 'playCount', dir: opts.dir, limit: opts.limit, offset: opts.offset });
}

export type LikedSort = 'recent' | 'title' | 'artist' | 'album' | 'playCount' | 'rating' | 'added';

const LIKED_TO_SONG_SORT: Record<LikedSort, SongSort> = {
  recent: 'starred',
  title: 'title',
  artist: 'artist',
  album: 'album',
  playCount: 'playCount',
  rating: 'rating',
  added: 'added',
};

/** Starred ("liked") songs. `recent` = most recently liked first. */
export function likedSongs(
  opts: { sort?: LikedSort; dir?: 'asc' | 'desc'; limit?: number; offset?: number; downloadedOnly?: boolean } = {},
): Promise<SongRow[]> {
  return listSongs({
    starredOnly: true,
    downloadedOnly: opts.downloadedOnly,
    sort: LIKED_TO_SONG_SORT[opts.sort ?? 'recent'] ?? 'starred',
    dir: opts.dir,
    limit: opts.limit,
    offset: opts.offset,
  });
}

export function starredAlbums(opts: { sort?: AlbumSort; dir?: 'asc' | 'desc'; limit?: number } = {}): Promise<AlbumRow[]> {
  return listAlbums({ starredOnly: true, sort: opts.sort ?? 'starred', dir: opts.dir, limit: opts.limit });
}

export function starredArtists(opts: { limit?: number } = {}): Promise<ArtistRow[]> {
  return listArtists({ starredOnly: true, sort: 'starred', limit: opts.limit });
}

/** All headline counts in one round trip (Library chips, Profile stats). */
export async function libraryCounts(): Promise<LibraryCounts> {
  const r = await db().getFirstAsync<{
    songs: number;
    albums: number;
    artists: number;
    album_artists: number;
    playlists: number;
    genres: number;
    liked: number;
    starred_albums: number;
    starred_artists: number;
    downloaded: number;
  }>(
    `SELECT
       (SELECT COUNT(*) FROM songs) AS songs,
       (SELECT COUNT(*) FROM albums) AS albums,
       (SELECT COUNT(*) FROM artists) AS artists,
       (SELECT COUNT(*) FROM artists WHERE is_album_artist = 1) AS album_artists,
       (SELECT COUNT(*) FROM playlists) AS playlists,
       (SELECT COUNT(*) FROM genres WHERE song_count > 0) AS genres,
       (SELECT COUNT(*) FROM songs WHERE starred_at IS NOT NULL) AS liked,
       (SELECT COUNT(*) FROM albums WHERE starred_at IS NOT NULL) AS starred_albums,
       (SELECT COUNT(*) FROM artists WHERE starred_at IS NOT NULL) AS starred_artists,
       (SELECT COUNT(*) FROM downloads WHERE status = 'ready') AS downloaded`,
  );
  return {
    songs: r?.songs ?? 0,
    albums: r?.albums ?? 0,
    artists: r?.artists ?? 0,
    albumArtists: r?.album_artists ?? 0,
    playlists: r?.playlists ?? 0,
    genres: r?.genres ?? 0,
    likedSongs: r?.liked ?? 0,
    starredAlbums: r?.starred_albums ?? 0,
    starredArtists: r?.starred_artists ?? 0,
    downloadedSongs: r?.downloaded ?? 0,
  };
}
