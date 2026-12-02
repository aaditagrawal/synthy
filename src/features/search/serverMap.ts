// Maps server search3 results (API types) to the same domain rows the local repos return, by
// reusing the db mappers (API -> record -> row). Pure; used when the library is not synced yet.

import type { Album, Artist, Playlist, SearchResult3, Song } from '@/api/types';
import {
  mapAlbum,
  mapArtist,
  mapPlaylist,
  mapSong,
  rowToAlbum,
  rowToArtist,
  rowToPlaylist,
  rowToSong,
  type AlbumDbRow,
  type ArtistDbRow,
  type PlaylistDbRow,
  type SongDbRow,
} from '@/db/mappers';
import type { AlbumRow, ArtistRow, PlaylistRow, SongRow } from '@/db/types';

import type { Buckets } from './logic';

export type RowBuckets = Buckets<SongRow, AlbumRow, ArtistRow, PlaylistRow>;

export function songFromApi(s: Song): SongRow | null {
  const m = mapSong(s, 0);
  return m ? rowToSong(m.record as unknown as SongDbRow) : null;
}

export function albumFromApi(a: Album): AlbumRow | null {
  const m = mapAlbum(a, 0);
  return m ? rowToAlbum({ ...(m.record as unknown as AlbumDbRow), detail_synced_at: null }) : null;
}

export function artistFromApi(a: Artist): ArtistRow | null {
  const r = mapArtist(a, 0, (a.albumCount ?? 0) > 0);
  return r ? rowToArtist(r as unknown as ArtistDbRow) : null;
}

export function playlistFromApi(p: Playlist): PlaylistRow | null {
  const r = mapPlaylist(p, 0);
  return r ? rowToPlaylist({ ...(r as unknown as PlaylistDbRow), entries_synced_at: null }) : null;
}

function compact<T, R>(items: readonly T[] | undefined, fn: (x: T) => R | null): R[] {
  const out: R[] = [];
  for (const x of items ?? []) {
    const r = fn(x);
    if (r) out.push(r);
  }
  return out;
}

export function bucketsFromSearch3(r: SearchResult3, playlists: readonly Playlist[] = []): RowBuckets {
  return {
    songs: compact(r.song, songFromApi),
    albums: compact(r.album, albumFromApi),
    artists: compact(r.artist, artistFromApi),
    playlists: compact(playlists, playlistFromApi),
  };
}
