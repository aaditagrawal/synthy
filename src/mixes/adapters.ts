// Pure adapters: library rows / API songs → MixTrack. Structural input types keep this file free
// of database and React Native imports (SongRow from src/db satisfies `SongRowLike`).

import { SOURCE_DOWNLOADED, SOURCE_SERVER, type MixTrack } from './types';
import type { MusicFolderId } from './scope';

export interface SongRowLike {
  id: string;
  accountId?: string;
  musicFolderId?: MusicFolderId | null;
  title: string;
  artist?: string | null;
  artistId?: string | null;
  albumArtist?: string | null;
  album?: string | null;
  albumId?: string | null;
  year?: number | null;
  genre?: string | null;
  genres?: readonly string[] | null;
  /** Seconds. */
  duration?: number | null;
  starredAt?: string | null;
  userRating?: number | null;
  playCount?: number | null;
  playedAt?: string | null;
  explicit?: boolean | null;
  artists?: readonly { name: string }[] | null;
}

/** Subset of the API `Song` (src/api/types.ts). */
export interface ApiSongLike {
  id: string;
  title: string;
  artist?: string;
  artistId?: string;
  album?: string;
  albumId?: string;
  year?: number;
  genre?: string;
  genres?: readonly { name: string }[];
  duration?: number;
  starred?: string;
  userRating?: number;
  playCount?: number;
  played?: string;
  explicitStatus?: string;
  artists?: readonly { name: string }[];
  albumArtists?: readonly { name: string }[];
  displayAlbumArtist?: string;
}

export interface AdapterExtras {
  accountId?: string;
  musicFolderId?: MusicFolderId | null;
  downloaded?: boolean;
  releaseTypes?: readonly string[];
  version?: string;
}

/** ISO-8601 (or epoch-ms number) → epoch ms; null when absent or unparseable. */
export function parseTimestamp(value: string | number | null | undefined): number | null {
  if (value == null || value === '') return null;
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? value : null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && ms > 0 ? ms : null;
}

const num = (v: number | null | undefined): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

function genreList(genres: readonly string[] | null | undefined, genre: string | null | undefined): string[] {
  const list = (genres ?? []).filter((g) => g && g.trim() !== '');
  if (list.length > 0) return [...list];
  return genre && genre.trim() !== '' ? [genre] : [];
}

function names(list: readonly { name: string }[] | null | undefined): string[] | undefined {
  const out = (list ?? []).map((a) => a.name).filter((n) => n && n.trim() !== '');
  return out.length > 0 ? out : undefined;
}

export function songRowToMixTrack(row: SongRowLike, extras: AdapterExtras = {}): MixTrack {
  const track: MixTrack = {
    id: row.id,
    title: row.title,
    artist: row.artist ?? '',
    albumArtist: row.albumArtist ?? '',
    album: row.album ?? '',
    albumId: row.albumId ?? '',
    artistId: row.artistId ?? '',
    year: num(row.year),
    genres: genreList(row.genres, row.genre),
    duration: num(row.duration),
    starred: row.starredAt != null && row.starredAt !== '',
    playCount: num(row.playCount),
    playedAt: parseTimestamp(row.playedAt),
    rating: num(row.userRating),
    explicit: row.explicit === true,
    sources: extras.downloaded ? [SOURCE_SERVER, SOURCE_DOWNLOADED] : [SOURCE_SERVER],
  };
  const artistNames = names(row.artists);
  if (extras.accountId ?? row.accountId) track.accountId = extras.accountId ?? row.accountId;
  if (extras.musicFolderId !== undefined || row.musicFolderId !== undefined) {
    track.musicFolderId = extras.musicFolderId !== undefined ? extras.musicFolderId : row.musicFolderId;
  }
  if (artistNames) track.artistNames = artistNames;
  if (extras.releaseTypes && extras.releaseTypes.length > 0) track.releaseTypes = extras.releaseTypes;
  if (extras.version) track.version = extras.version;
  return track;
}

/** Batch adapter; `isDownloaded` marks offline-playable tracks (SOURCE_DOWNLOADED). */
export function songRowsToMixTracks(rows: readonly SongRowLike[], isDownloaded?: (songId: string) => boolean): MixTrack[] {
  return rows.map((r) => songRowToMixTrack(r, { downloaded: isDownloaded?.(r.id) ?? false }));
}

/** For server results when the library is not synced yet. */
export function apiSongToMixTrack(song: ApiSongLike, extras: AdapterExtras = {}): MixTrack {
  const albumArtist = song.displayAlbumArtist ?? names(song.albumArtists)?.join(', ') ?? '';
  return songRowToMixTrack(
    {
      id: song.id,
      title: song.title,
      artist: song.artist,
      artistId: song.artistId,
      albumArtist,
      album: song.album,
      albumId: song.albumId,
      year: song.year,
      genre: song.genre,
      genres: song.genres?.map((g) => g.name),
      duration: song.duration,
      starredAt: song.starred ?? null,
      userRating: song.userRating,
      playCount: song.playCount,
      playedAt: song.played ?? null,
      explicit: song.explicitStatus === 'explicit',
      artists: song.artists,
    },
    extras,
  );
}

/** id → track map for `radioFromServer`. */
export function catalogMap(tracks: readonly MixTrack[]): Map<string, MixTrack> {
  const map = new Map<string, MixTrack>();
  for (const t of tracks) if (!map.has(t.id)) map.set(t.id, t);
  return map;
}
