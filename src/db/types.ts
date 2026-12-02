// Domain row types returned by src/db repos (camelCase). Re-exported from repo/*.ts and index.ts.
import type { ArtistRef, Contributor, ReplayGain } from '@/api/types';

export type { ArtistRef, ReplayGain } from '@/api/types';

export interface SongRow {
  id: string;
  title: string;
  album: string;
  albumId: string;
  /** Raw `artist` string from the server ('' when absent). */
  artist: string;
  artistId: string;
  /** Album artist display string. */
  albumArtist: string;
  albumArtistId: string;
  /** `displayArtist || artist` — what rows show. */
  displayArtist: string;
  /** Reported track number; null when the server did not report one. */
  track: number | null;
  /** Reported disc number; null when the server did not report one (never defaulted to 1). */
  disc: number | null;
  year: number | null;
  genre: string;
  genres: string[];
  /** Seconds. */
  duration: number;
  /** kbps, 0 when unknown. */
  bitRate: number;
  suffix: string;
  contentType: string;
  /** Hz, 0 when unknown. */
  samplingRate: number;
  bitDepth: number;
  channelCount: number;
  /** Bytes, 0 when unknown. */
  size: number;
  coverArt: string;
  starredAt: string | null;
  userRating: number;
  playCount: number;
  playedAt: string | null;
  createdAt: string;
  explicit: boolean;
  replayGain: ReplayGain | null;
  /** 0 when unknown. */
  bpm: number;
  musicBrainzId: string;
  artists: ArtistRef[];
}

/** Song fields only needed by "Song info". */
export interface SongExtras {
  composer: string;
  comment: string;
  contributors: Contributor[];
  moods: string[];
  isrc: string[];
  albumArtists: ArtistRef[];
}

export interface SongInfoRow extends SongRow {
  extras: SongExtras;
}

export interface DiscTitleRow {
  disc: number;
  title: string;
}

export interface AlbumRow {
  id: string;
  name: string;
  artist: string;
  artistId: string;
  displayArtist: string;
  coverArt: string;
  songCount: number;
  /** Seconds. */
  duration: number;
  year: number | null;
  genre: string;
  genres: string[];
  createdAt: string;
  starredAt: string | null;
  userRating: number;
  playCount: number;
  playedAt: string | null;
  releaseTypes: string[];
  isCompilation: boolean;
  explicit: boolean;
  version: string;
  discTitles: DiscTitleRow[];
  recordLabels: string[];
  /** `YYYY`, `YYYY-MM` or `YYYY-MM-DD`; null when unknown. */
  originalReleaseDate: string | null;
  releaseDate: string | null;
  artists: ArtistRef[];
  musicBrainzId: string;
  /** Epoch ms of the last `refreshAlbum`; null when only list data is known. */
  detailSyncedAt: number | null;
}

export interface ArtistRow {
  id: string;
  name: string;
  coverArt: string;
  artistImageUrl: string;
  albumCount: number;
  starredAt: string | null;
  userRating: number;
  roles: string[];
  isAlbumArtist: boolean;
  musicBrainzId: string;
}

export interface SimilarArtistRow {
  id: string;
  name: string;
  coverArt: string;
  artistImageUrl: string;
  albumCount: number;
  /** False for similar artists the server reports as not present in the library (id "-1"). */
  inLibrary: boolean;
}

export interface ArtistInfoRow {
  artistId: string;
  biography: string;
  musicBrainzId: string;
  lastFmUrl: string;
  smallImageUrl: string;
  mediumImageUrl: string;
  largeImageUrl: string;
  similar: SimilarArtistRow[];
  fetchedAt: number;
}

export interface AlbumInfoRow {
  albumId: string;
  notes: string;
  musicBrainzId: string;
  lastFmUrl: string;
  smallImageUrl: string;
  mediumImageUrl: string;
  largeImageUrl: string;
  fetchedAt: number;
}

export interface PlaylistRow {
  id: string;
  name: string;
  comment: string;
  owner: string;
  isPublic: boolean;
  songCount: number;
  /** Seconds. */
  duration: number;
  coverArt: string;
  readonly: boolean;
  validUntil: string | null;
  createdAt: string;
  changedAt: string;
  /** ISO time the entries were last stored; null when only the header is known. */
  entriesSyncedAt: string | null;
  /** Device-local confirmation of a successful playlist star call; ND has no readback. */
  starredAt: string | null;
  /** Device-local confirmed rating, independent of server playlist refreshes. */
  userRating: number;
}

/** One playlist occurrence (duplicates are distinct rows). `position` is the 0-based server index. */
export interface PlaylistSongRow extends SongRow {
  position: number;
}

export interface GenreRow {
  name: string;
  songCount: number;
  albumCount: number;
}

export interface GenreWithCoverRow extends GenreRow {
  /** Cover art id of a representative album ('' when none). */
  coverArt: string;
}

export type StarKind = 'song' | 'album' | 'artist' | 'playlist';

export interface HistoryEntryRow {
  id: number;
  songId: string;
  /** Epoch ms of first audibility. */
  playedAt: number;
  listenedMs: number;
  completed: boolean;
  skipped: boolean;
  endReason: string;
}

export interface LibraryCounts {
  songs: number;
  albums: number;
  artists: number;
  albumArtists: number;
  playlists: number;
  genres: number;
  likedSongs: number;
  starredAlbums: number;
  starredArtists: number;
  downloadedSongs: number;
}
