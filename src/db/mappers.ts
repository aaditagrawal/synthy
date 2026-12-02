// API types (src/api/types.ts) -> database records, and database rows -> domain rows. Pure.
import type {
  Album,
  AlbumInfo,
  Artist,
  ArtistInfo2,
  ArtistRef,
  Contributor,
  Genre,
  ItemDate,
  Playlist,
  ReplayGain,
  Song,
} from '@/api/types';

import type { BindValue } from './core';
import { normalizeText, searchHaystack, sortKey } from './text';
import type {
  AlbumInfoRow,
  AlbumRow,
  ArtistInfoRow,
  ArtistRow,
  DiscTitleRow,
  GenreRow,
  PlaylistRow,
  SimilarArtistRow,
  SongExtras,
  SongInfoRow,
  SongRow,
} from './types';

// ---------------------------------------------------------------------------------------------
// Scalar helpers

const ZERO_TIME = '0001-01-01';
const TS_RE = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2})?)(\.\d+)?\s*(Z|[+-]\d{2}:?\d{2})?$/i;

/**
 * Normalizes a server timestamp to `YYYY-MM-DDTHH:mm:ss.sssZ` (UTC), or null when absent, invalid or
 * the Go zero time. Fractional seconds are cut to milliseconds before parsing (ND sends up to 9).
 */
export function normalizeTimestamp(value: string | null | undefined): string | null {
  if (!value || typeof value !== 'string') return null;
  const v = value.trim();
  if (!v || v.startsWith(ZERO_TIME)) return null;
  const m = TS_RE.exec(v);
  let candidate = v;
  if (m) {
    const time = m[2].length === 5 ? `${m[2]}:00` : m[2];
    const frac = m[3] ? m[3].slice(0, 4).padEnd(4, '0') : '';
    const zone = !m[4] || m[4].toUpperCase() === 'Z' ? 'Z' : m[4].includes(':') ? m[4] : `${m[4].slice(0, 3)}:${m[4].slice(3)}`;
    candidate = `${m[1]}T${time}${frac}${zone}`;
  }
  const t = Date.parse(candidate);
  if (!Number.isFinite(t)) return null;
  return new Date(t).toISOString();
}

/** Epoch ms or ISO string -> normalized ISO string. */
export function toIso(at: number | string | Date): string {
  if (typeof at === 'number') return new Date(at).toISOString();
  if (at instanceof Date) return at.toISOString();
  return normalizeTimestamp(at) ?? new Date().toISOString();
}

function posInt(v: number | undefined | null): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : null;
}

function num(v: number | undefined | null): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

function int(v: number | undefined | null): number {
  return Math.round(num(v));
}

function str(v: string | undefined | null): string {
  return typeof v === 'string' ? v : '';
}

export function clampRating(v: number | undefined | null): number {
  const n = int(v);
  return n < 0 ? 0 : n > 5 ? 5 : n;
}

function refs(list: ArtistRef[] | undefined | null): ArtistRef[] {
  if (!Array.isArray(list)) return [];
  const out: ArtistRef[] = [];
  const seen = new Set<string>();
  for (const a of list) {
    if (!a || typeof a.id !== 'string' || !a.id || seen.has(a.id)) continue;
    seen.add(a.id);
    out.push({ id: a.id, name: str(a.name) });
  }
  return out;
}

function joinNames(list: ArtistRef[]): string {
  return list
    .map((a) => a.name)
    .filter(Boolean)
    .join(' • ');
}

/** `genres[].name` plus `genre`, deduplicated case-insensitively, first spelling wins. */
export function mergeGenres(genres: { name: string }[] | undefined | null, genre: string | undefined | null): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (g: string | undefined | null) => {
    const name = typeof g === 'string' ? g.trim() : '';
    if (!name) return;
    const key = name.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(name);
  };
  if (Array.isArray(genres)) for (const g of genres) add(g?.name);
  add(genre);
  return out;
}

function stringList(list: unknown): string[] {
  if (!Array.isArray(list)) return [];
  return list.filter((x): x is string => typeof x === 'string' && x.length > 0);
}

/** `{year,month,day}` -> `YYYY`, `YYYY-MM` or `YYYY-MM-DD`; null when no year. */
export function formatItemDate(d: ItemDate | undefined | null): string | null {
  if (!d || !posInt(d.year)) return null;
  const y = String(d.year).padStart(4, '0');
  if (!posInt(d.month)) return y;
  const m = String(d.month).padStart(2, '0');
  if (!posInt(d.day)) return `${y}-${m}`;
  return `${y}-${m}-${String(d.day).padStart(2, '0')}`;
}

function cleanReplayGain(rg: ReplayGain | undefined | null): ReplayGain | null {
  if (!rg || typeof rg !== 'object') return null;
  const out: ReplayGain = {};
  let any = false;
  for (const k of ['trackGain', 'albumGain', 'trackPeak', 'albumPeak', 'baseGain', 'fallbackGain'] as const) {
    const v = rg[k];
    if (typeof v === 'number' && Number.isFinite(v)) {
      out[k] = v;
      any = true;
    }
  }
  return any ? out : null;
}

function json(v: unknown): string {
  return JSON.stringify(v);
}

export function parseJson<T>(text: string | null | undefined, fallback: T): T {
  if (!text) return fallback;
  try {
    const v = JSON.parse(text) as unknown;
    return (v ?? fallback) as T;
  } catch {
    return fallback;
  }
}

function parseArray<T>(text: string | null | undefined): T[] {
  const v = parseJson<unknown>(text, []);
  return Array.isArray(v) ? (v as T[]) : [];
}

// ---------------------------------------------------------------------------------------------
// Records (what gets written). Keys are column names; order of *_COLUMNS is the insert order.

export const SONG_COLUMNS = [
  'id',
  'title',
  'sort_title',
  'album',
  'album_id',
  'sort_album',
  'artist',
  'artist_id',
  'display_artist',
  'sort_artist',
  'album_artist',
  'album_artist_id',
  'track',
  'disc',
  'year',
  'genre',
  'genres_json',
  'duration',
  'bit_rate',
  'suffix',
  'content_type',
  'sampling_rate',
  'bit_depth',
  'channel_count',
  'size',
  'cover_art',
  'starred_at',
  'user_rating',
  'play_count',
  'played_at',
  'created_at',
  'explicit',
  'replay_gain_json',
  'bpm',
  'mbid',
  'artists_json',
  'extra_json',
  'search_name',
  'search_text',
  'gen',
] as const;
export type SongColumn = (typeof SONG_COLUMNS)[number];
export type SongRecord = Record<SongColumn, BindValue>;

export interface SongLinks {
  artists: { song_id: string; artist_id: string; role: 'artist' | 'albumartist' }[];
  genres: { song_id: string; genre: string }[];
}

export interface MappedSong {
  record: SongRecord;
  links: SongLinks;
}

/** Maps a `Child` song. Returns null for directories, videos and entries without an id. */
export function mapSong(s: Song, gen: number): MappedSong | null {
  if (!s || typeof s.id !== 'string' || !s.id || s.isDir === true) return null;
  if (s.mediaType && s.mediaType !== 'song' && s.mediaType !== 'music') return null;
  const artists = refs(s.artists);
  if (artists.length === 0 && s.artistId) artists.push({ id: s.artistId, name: str(s.artist) });
  const albumArtists = refs(s.albumArtists);
  const displayArtist = s.displayArtist || s.artist || joinNames(artists);
  const albumArtist = s.displayAlbumArtist || joinNames(albumArtists) || s.artist || '';
  const genres = mergeGenres(s.genres, s.genre);
  const title = str(s.title);
  const extras: SongExtras = {
    composer: str(s.displayComposer),
    comment: str(s.comment),
    contributors: Array.isArray(s.contributors)
      ? s.contributors
          .filter((c): c is Contributor => !!c && typeof c.role === 'string' && !!c.artist?.id)
          .map((c) => ({ role: c.role, ...(c.subRole ? { subRole: c.subRole } : {}), artist: { id: c.artist.id, name: str(c.artist.name) } }))
      : [],
    moods: stringList(s.moods),
    isrc: stringList(s.isrc),
    albumArtists,
  };
  const hasExtras =
    !!extras.composer ||
    !!extras.comment ||
    extras.contributors.length > 0 ||
    extras.moods.length > 0 ||
    extras.isrc.length > 0 ||
    extras.albumArtists.length > 0;
  const replayGain = cleanReplayGain(s.replayGain);
  const record: SongRecord = {
    id: s.id,
    title,
    sort_title: sortKey(s.sortName || title),
    album: str(s.album),
    album_id: str(s.albumId),
    sort_album: sortKey(s.album),
    artist: str(s.artist),
    artist_id: s.artistId || artists[0]?.id || '',
    display_artist: displayArtist,
    sort_artist: sortKey(displayArtist),
    album_artist: albumArtist,
    album_artist_id: albumArtists[0]?.id ?? '',
    track: posInt(s.track),
    disc: posInt(s.discNumber),
    year: posInt(s.year),
    genre: s.genre || genres[0] || '',
    genres_json: json(genres),
    duration: int(s.duration),
    bit_rate: int(s.bitRate),
    suffix: str(s.suffix),
    content_type: str(s.contentType),
    sampling_rate: int(s.samplingRate),
    bit_depth: int(s.bitDepth),
    channel_count: int(s.channelCount),
    size: int(s.size),
    cover_art: str(s.coverArt),
    starred_at: normalizeTimestamp(s.starred),
    user_rating: clampRating(s.userRating),
    play_count: int(s.playCount),
    played_at: normalizeTimestamp(s.played),
    created_at: normalizeTimestamp(s.created) ?? '',
    explicit: s.explicitStatus === 'explicit' ? 1 : 0,
    replay_gain_json: replayGain ? json(replayGain) : null,
    bpm: int(s.bpm),
    mbid: !s.mediaType || s.mediaType === 'song' ? str(s.musicBrainzId) : '',
    artists_json: json(artists),
    extra_json: hasExtras ? json(extras) : null,
    search_name: normalizeText(title),
    search_text: searchHaystack([title, displayArtist, s.album, albumArtist, ...artists.map((a) => a.name)]),
    gen,
  };
  const linkSeen = new Set<string>();
  const artistLinks: SongLinks['artists'] = [];
  const addLink = (artistId: string, role: 'artist' | 'albumartist') => {
    if (!artistId || artistId === '-1') return;
    const k = `${artistId}\u0000${role}`;
    if (linkSeen.has(k)) return;
    linkSeen.add(k);
    artistLinks.push({ song_id: s.id, artist_id: artistId, role });
  };
  for (const a of artists) addLink(a.id, 'artist');
  for (const a of albumArtists) addLink(a.id, 'albumartist');
  return {
    record,
    links: { artists: artistLinks, genres: genres.map((g) => ({ song_id: s.id, genre: g })) },
  };
}

export const ALBUM_COLUMNS = [
  'id',
  'name',
  'sort_name',
  'artist',
  'artist_id',
  'display_artist',
  'sort_artist',
  'cover_art',
  'song_count',
  'duration',
  'year',
  'genre',
  'genres_json',
  'created_at',
  'starred_at',
  'user_rating',
  'play_count',
  'played_at',
  'release_types_json',
  'is_compilation',
  'explicit',
  'version',
  'disc_titles_json',
  'record_labels_json',
  'original_release_date',
  'release_date',
  'artists_json',
  'mbid',
  'search_name',
  'search_text',
  'gen',
] as const;
export type AlbumColumn = (typeof ALBUM_COLUMNS)[number];
export type AlbumRecord = Record<AlbumColumn, BindValue>;

export interface MappedAlbum {
  record: AlbumRecord;
  links: { artists: { album_id: string; artist_id: string }[]; genres: { album_id: string; genre: string }[] };
}

export function mapAlbum(a: Album, gen: number): MappedAlbum | null {
  if (!a || typeof a.id !== 'string' || !a.id) return null;
  const artists = refs(a.artists);
  if (artists.length === 0 && a.artistId) artists.push({ id: a.artistId, name: str(a.artist) });
  const displayArtist = a.displayArtist || a.artist || joinNames(artists);
  const genres = mergeGenres(a.genres, a.genre);
  const name = str(a.name);
  const discTitles: DiscTitleRow[] = Array.isArray(a.discTitles)
    ? a.discTitles
        .filter((d) => d && posInt(d.disc) !== null)
        .map((d) => ({ disc: Math.round(d.disc), title: str(d.title) }))
        .sort((x, y) => x.disc - y.disc)
    : [];
  const labels = Array.isArray(a.recordLabels) ? a.recordLabels.map((l) => str(l?.name)).filter(Boolean) : [];
  const record: AlbumRecord = {
    id: a.id,
    name,
    sort_name: sortKey(a.sortName || name),
    artist: str(a.artist),
    artist_id: a.artistId || artists[0]?.id || '',
    display_artist: displayArtist,
    sort_artist: sortKey(displayArtist),
    cover_art: str(a.coverArt),
    song_count: int(a.songCount),
    duration: int(a.duration),
    year: posInt(a.year),
    genre: a.genre || genres[0] || '',
    genres_json: json(genres),
    created_at: normalizeTimestamp(a.created) ?? '',
    starred_at: normalizeTimestamp(a.starred),
    user_rating: clampRating(a.userRating),
    play_count: int(a.playCount),
    played_at: normalizeTimestamp(a.played),
    release_types_json: json(stringList(a.releaseTypes)),
    is_compilation: a.isCompilation ? 1 : 0,
    explicit: a.explicitStatus === 'explicit' ? 1 : 0,
    version: str(a.version),
    disc_titles_json: json(discTitles),
    record_labels_json: json(labels),
    original_release_date: formatItemDate(a.originalReleaseDate),
    release_date: formatItemDate(a.releaseDate),
    artists_json: json(artists),
    mbid: str(a.musicBrainzId),
    search_name: normalizeText(name),
    search_text: searchHaystack([name, displayArtist, ...artists.map((x) => x.name)]),
    gen,
  };
  return {
    record,
    links: {
      artists: artists.filter((x) => x.id !== '-1').map((x) => ({ album_id: a.id, artist_id: x.id })),
      genres: genres.map((g) => ({ album_id: a.id, genre: g })),
    },
  };
}

export const ARTIST_COLUMNS = [
  'id',
  'name',
  'sort_name',
  'cover_art',
  'artist_image_url',
  'album_count',
  'starred_at',
  'user_rating',
  'roles_json',
  'is_album_artist',
  'mbid',
  'search_name',
  'search_text',
  'gen',
] as const;
export type ArtistColumn = (typeof ARTIST_COLUMNS)[number];
export type ArtistRecord = Record<ArtistColumn, BindValue>;

export function mapArtist(a: Artist, gen: number, isAlbumArtist: boolean): ArtistRecord | null {
  if (!a || typeof a.id !== 'string' || !a.id || a.id === '-1') return null;
  const name = str(a.name);
  return {
    id: a.id,
    name,
    sort_name: sortKey(a.sortName || name),
    cover_art: str(a.coverArt),
    artist_image_url: str(a.artistImageUrl),
    album_count: int(a.albumCount),
    starred_at: normalizeTimestamp(a.starred),
    user_rating: clampRating(a.userRating),
    roles_json: json(stringList(a.roles)),
    is_album_artist: isAlbumArtist ? 1 : 0,
    mbid: str(a.musicBrainzId),
    search_name: normalizeText(name),
    search_text: normalizeText(name),
    gen,
  };
}

export const PLAYLIST_COLUMNS = [
  'id',
  'name',
  'sort_name',
  'comment',
  'owner',
  'is_public',
  'song_count',
  'duration',
  'cover_art',
  'readonly',
  'valid_until',
  'created_at',
  'changed_at',
  'search_name',
  'search_text',
  'gen',
] as const;
export type PlaylistColumn = (typeof PLAYLIST_COLUMNS)[number];
export type PlaylistRecord = Record<PlaylistColumn, BindValue>;

export function mapPlaylist(p: Playlist, gen: number): PlaylistRecord | null {
  if (!p || typeof p.id !== 'string' || !p.id) return null;
  const name = str(p.name);
  return {
    id: p.id,
    name,
    sort_name: sortKey(name),
    comment: str(p.comment),
    owner: str(p.owner),
    is_public: p.public === true ? 1 : 0,
    song_count: int(p.songCount),
    duration: int(p.duration),
    cover_art: str(p.coverArt),
    // Conservative: present and not exactly false means read-only (prior-art a.10).
    readonly: p.readonly !== undefined && p.readonly !== false ? 1 : 0,
    valid_until: normalizeTimestamp(p.validUntil),
    created_at: normalizeTimestamp(p.created) ?? '',
    changed_at: normalizeTimestamp(p.changed) ?? '',
    search_name: normalizeText(name),
    search_text: searchHaystack([name, p.owner]),
    gen,
  };
}

export const GENRE_COLUMNS = ['name', 'song_count', 'album_count', 'search_name', 'gen'] as const;
export type GenreColumn = (typeof GENRE_COLUMNS)[number];
export type GenreRecord = Record<GenreColumn, BindValue>;

export function mapGenre(g: Genre, gen: number): GenreRecord | null {
  const name = typeof g?.value === 'string' ? g.value.trim() : '';
  if (!name) return null;
  return { name, song_count: int(g.songCount), album_count: int(g.albumCount), search_name: normalizeText(name), gen };
}

function similarRow(a: Artist): SimilarArtistRow | null {
  if (!a || typeof a.id !== 'string' || !a.name) return null;
  return {
    id: a.id,
    name: a.name,
    coverArt: str(a.coverArt),
    artistImageUrl: str(a.artistImageUrl),
    albumCount: int(a.albumCount),
    inLibrary: a.id !== '-1' && a.id !== '',
  };
}

export function mapArtistInfo(artistId: string, info: ArtistInfo2, fetchedAt: number): ArtistInfoRow {
  const similar = Array.isArray(info?.similarArtist)
    ? info.similarArtist.map(similarRow).filter((x): x is SimilarArtistRow => x !== null)
    : [];
  return {
    artistId,
    biography: str(info?.biography).trim(),
    musicBrainzId: str(info?.musicBrainzId),
    lastFmUrl: str(info?.lastFmUrl),
    smallImageUrl: str(info?.smallImageUrl),
    mediumImageUrl: str(info?.mediumImageUrl),
    largeImageUrl: str(info?.largeImageUrl),
    similar,
    fetchedAt,
  };
}

export function mapAlbumInfo(albumId: string, info: AlbumInfo, fetchedAt: number): AlbumInfoRow {
  return {
    albumId,
    notes: str(info?.notes).trim(),
    musicBrainzId: str(info?.musicBrainzId),
    lastFmUrl: str(info?.lastFmUrl),
    smallImageUrl: str(info?.smallImageUrl),
    mediumImageUrl: str(info?.mediumImageUrl),
    largeImageUrl: str(info?.largeImageUrl),
    fetchedAt,
  };
}

// ---------------------------------------------------------------------------------------------
// Rows (what gets read)

export const SONG_SELECT = `s.id, s.title, s.album, s.album_id, s.artist, s.artist_id, s.display_artist, s.album_artist,
  s.album_artist_id, s.track, s.disc, s.year, s.genre, s.genres_json, s.duration, s.bit_rate, s.suffix, s.content_type,
  s.sampling_rate, s.bit_depth, s.channel_count, s.size, s.cover_art, s.starred_at, s.user_rating, s.play_count,
  s.played_at, s.created_at, s.explicit, s.replay_gain_json, s.bpm, s.mbid, s.artists_json`;

export interface SongDbRow {
  id: string;
  title: string;
  album: string;
  album_id: string;
  artist: string;
  artist_id: string;
  display_artist: string;
  album_artist: string;
  album_artist_id: string;
  track: number | null;
  disc: number | null;
  year: number | null;
  genre: string;
  genres_json: string;
  duration: number;
  bit_rate: number;
  suffix: string;
  content_type: string;
  sampling_rate: number;
  bit_depth: number;
  channel_count: number;
  size: number;
  cover_art: string;
  starred_at: string | null;
  user_rating: number;
  play_count: number;
  played_at: string | null;
  created_at: string;
  explicit: number;
  replay_gain_json: string | null;
  bpm: number;
  mbid: string;
  artists_json: string;
}

export function rowToSong(r: SongDbRow): SongRow {
  return {
    id: r.id,
    title: r.title,
    album: r.album,
    albumId: r.album_id,
    artist: r.artist,
    artistId: r.artist_id,
    albumArtist: r.album_artist,
    albumArtistId: r.album_artist_id,
    displayArtist: r.display_artist,
    track: r.track ?? null,
    disc: r.disc ?? null,
    year: r.year ?? null,
    genre: r.genre,
    genres: parseArray<string>(r.genres_json),
    duration: r.duration,
    bitRate: r.bit_rate,
    suffix: r.suffix,
    contentType: r.content_type,
    samplingRate: r.sampling_rate,
    bitDepth: r.bit_depth,
    channelCount: r.channel_count,
    size: r.size,
    coverArt: r.cover_art,
    starredAt: r.starred_at ?? null,
    userRating: r.user_rating,
    playCount: r.play_count,
    playedAt: r.played_at ?? null,
    createdAt: r.created_at,
    explicit: r.explicit === 1,
    replayGain: parseJson<ReplayGain | null>(r.replay_gain_json, null),
    bpm: r.bpm,
    musicBrainzId: r.mbid,
    artists: parseArray<ArtistRef>(r.artists_json),
  };
}

const EMPTY_EXTRAS: SongExtras = { composer: '', comment: '', contributors: [], moods: [], isrc: [], albumArtists: [] };

export function rowToSongInfo(r: SongDbRow & { extra_json: string | null }): SongInfoRow {
  const extras = parseJson<Partial<SongExtras>>(r.extra_json, {});
  return {
    ...rowToSong(r),
    extras: {
      composer: extras.composer ?? EMPTY_EXTRAS.composer,
      comment: extras.comment ?? EMPTY_EXTRAS.comment,
      contributors: Array.isArray(extras.contributors) ? extras.contributors : [],
      moods: Array.isArray(extras.moods) ? extras.moods : [],
      isrc: Array.isArray(extras.isrc) ? extras.isrc : [],
      albumArtists: Array.isArray(extras.albumArtists) ? extras.albumArtists : [],
    },
  };
}

export const ALBUM_SELECT = `a.id, a.name, a.artist, a.artist_id, a.display_artist, a.cover_art, a.song_count, a.duration,
  a.year, a.genre, a.genres_json, a.created_at, a.starred_at, a.user_rating, a.play_count, a.played_at,
  a.release_types_json, a.is_compilation, a.explicit, a.version, a.disc_titles_json, a.record_labels_json,
  a.original_release_date, a.release_date, a.artists_json, a.mbid, a.detail_synced_at`;

export interface AlbumDbRow {
  id: string;
  name: string;
  artist: string;
  artist_id: string;
  display_artist: string;
  cover_art: string;
  song_count: number;
  duration: number;
  year: number | null;
  genre: string;
  genres_json: string;
  created_at: string;
  starred_at: string | null;
  user_rating: number;
  play_count: number;
  played_at: string | null;
  release_types_json: string;
  is_compilation: number;
  explicit: number;
  version: string;
  disc_titles_json: string;
  record_labels_json: string;
  original_release_date: string | null;
  release_date: string | null;
  artists_json: string;
  mbid: string;
  detail_synced_at: number | null;
}

export function rowToAlbum(r: AlbumDbRow): AlbumRow {
  return {
    id: r.id,
    name: r.name,
    artist: r.artist,
    artistId: r.artist_id,
    displayArtist: r.display_artist,
    coverArt: r.cover_art,
    songCount: r.song_count,
    duration: r.duration,
    year: r.year ?? null,
    genre: r.genre,
    genres: parseArray<string>(r.genres_json),
    createdAt: r.created_at,
    starredAt: r.starred_at ?? null,
    userRating: r.user_rating,
    playCount: r.play_count,
    playedAt: r.played_at ?? null,
    releaseTypes: parseArray<string>(r.release_types_json),
    isCompilation: r.is_compilation === 1,
    explicit: r.explicit === 1,
    version: r.version,
    discTitles: parseArray<DiscTitleRow>(r.disc_titles_json),
    recordLabels: parseArray<string>(r.record_labels_json),
    originalReleaseDate: r.original_release_date ?? null,
    releaseDate: r.release_date ?? null,
    artists: parseArray<ArtistRef>(r.artists_json),
    musicBrainzId: r.mbid,
    detailSyncedAt: r.detail_synced_at ?? null,
  };
}

export const ARTIST_SELECT = `ar.id, ar.name, ar.cover_art, ar.artist_image_url, ar.album_count, ar.starred_at,
  ar.user_rating, ar.roles_json, ar.is_album_artist, ar.mbid`;

export interface ArtistDbRow {
  id: string;
  name: string;
  cover_art: string;
  artist_image_url: string;
  album_count: number;
  starred_at: string | null;
  user_rating: number;
  roles_json: string;
  is_album_artist: number;
  mbid: string;
}

export function rowToArtist(r: ArtistDbRow): ArtistRow {
  return {
    id: r.id,
    name: r.name,
    coverArt: r.cover_art,
    artistImageUrl: r.artist_image_url,
    albumCount: r.album_count,
    starredAt: r.starred_at ?? null,
    userRating: r.user_rating,
    roles: parseArray<string>(r.roles_json),
    isAlbumArtist: r.is_album_artist === 1,
    musicBrainzId: r.mbid,
  };
}

export const PLAYLIST_SELECT = `p.id, p.name, p.comment, p.owner, p.is_public, p.song_count, p.duration, p.cover_art,
  p.readonly, p.valid_until, p.created_at, p.changed_at, p.entries_synced_at, p.local_starred_at, p.local_user_rating`;

export interface PlaylistDbRow {
  id: string;
  name: string;
  comment: string;
  owner: string;
  is_public: number;
  song_count: number;
  duration: number;
  cover_art: string;
  readonly: number;
  valid_until: string | null;
  created_at: string;
  changed_at: string;
  entries_synced_at: number | null;
  local_starred_at: string | null;
  local_user_rating: number;
}

export function rowToPlaylist(r: PlaylistDbRow): PlaylistRow {
  return {
    id: r.id,
    name: r.name,
    comment: r.comment,
    owner: r.owner,
    isPublic: r.is_public === 1,
    songCount: r.song_count,
    duration: r.duration,
    coverArt: r.cover_art,
    readonly: r.readonly === 1,
    validUntil: r.valid_until ?? null,
    createdAt: r.created_at,
    changedAt: r.changed_at,
    entriesSyncedAt: r.entries_synced_at != null ? new Date(r.entries_synced_at).toISOString() : null,
    starredAt: r.local_starred_at ?? null,
    userRating: r.local_user_rating ?? 0,
  };
}

export interface GenreDbRow {
  name: string;
  song_count: number;
  album_count: number;
}

export function rowToGenre(r: GenreDbRow): GenreRow {
  return { name: r.name, songCount: r.song_count, albumCount: r.album_count };
}

export interface ArtistInfoDbRow {
  artist_id: string;
  biography: string;
  mbid: string;
  lastfm_url: string;
  small_image_url: string;
  medium_image_url: string;
  large_image_url: string;
  similar_json: string;
  fetched_at: number;
}

export function rowToArtistInfo(r: ArtistInfoDbRow): ArtistInfoRow {
  return {
    artistId: r.artist_id,
    biography: r.biography,
    musicBrainzId: r.mbid,
    lastFmUrl: r.lastfm_url,
    smallImageUrl: r.small_image_url,
    mediumImageUrl: r.medium_image_url,
    largeImageUrl: r.large_image_url,
    similar: parseArray<SimilarArtistRow>(r.similar_json),
    fetchedAt: r.fetched_at,
  };
}

export interface AlbumInfoDbRow {
  album_id: string;
  notes: string;
  mbid: string;
  lastfm_url: string;
  small_image_url: string;
  medium_image_url: string;
  large_image_url: string;
  fetched_at: number;
}

export function rowToAlbumInfo(r: AlbumInfoDbRow): AlbumInfoRow {
  return {
    albumId: r.album_id,
    notes: r.notes,
    musicBrainzId: r.mbid,
    lastFmUrl: r.lastfm_url,
    smallImageUrl: r.small_image_url,
    mediumImageUrl: r.medium_image_url,
    largeImageUrl: r.large_image_url,
    fetchedAt: r.fetched_at,
  };
}
