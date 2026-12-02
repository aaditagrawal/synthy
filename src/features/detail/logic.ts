// Pure helpers for album / artist / playlist / genre detail screens. No React Native imports.

import { PRESET_LENGTH, clean, type MixPreset } from '@/mixes';

/** "3:50", "1:02:07". */
export function formatTrackTime(totalSec: number | null | undefined): string {
  const s = Math.max(0, Math.round(totalSec ?? 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

/** "42 min", "1 hr 12 min", "3 hr". Under a minute rounds up to "1 min". */
export function formatTotalDuration(totalSec: number | null | undefined): string {
  const s = Math.max(0, Math.round(totalSec ?? 0));
  if (s === 0) return '';
  const totalMin = Math.max(1, Math.round(s / 60));
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h === 0) return `${m} min`;
  return m === 0 ? `${h} hr` : `${h} hr ${m} min`;
}

export function songCountLabel(n: number): string {
  return `${n.toLocaleString('en-US')} ${n === 1 ? 'song' : 'songs'}`;
}

const RELEASE_TYPE_LABELS: Record<string, string> = {
  album: 'Album',
  ep: 'EP',
  single: 'Single',
  compilation: 'Compilation',
  live: 'Live',
  soundtrack: 'Soundtrack',
  remix: 'Remix',
  'dj-mix': 'DJ mix',
  mixtape: 'Mixtape',
  'mixtape/street': 'Mixtape',
  demo: 'Demo',
  interview: 'Interview',
  spokenword: 'Spoken word',
  audiobook: 'Audiobook',
  broadcast: 'Broadcast',
  other: 'Other',
};

/** Release type label from supplied MusicBrainz release types; nothing when the server supplied none. */
export function releaseTypeLabel(types: readonly string[] | null | undefined, isCompilation?: boolean): string {
  const list = (types ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean);
  // Secondary types (live, compilation, soundtrack...) are more specific than the primary "album".
  const secondary = list.find((t) => t !== 'album' && t !== 'ep' && t !== 'single' && t !== 'other');
  const primary = list.find((t) => t === 'ep' || t === 'single' || t === 'album');
  const pick = secondary ?? primary ?? (isCompilation ? 'compilation' : undefined);
  if (!pick) return '';
  return RELEASE_TYPE_LABELS[pick] ?? pick.charAt(0).toUpperCase() + pick.slice(1);
}

export interface AlbumMetaInput {
  year?: number | null;
  songCount?: number | null;
  duration?: number | null;
  genre?: string | null;
  genres?: readonly string[] | null;
  releaseTypes?: readonly string[] | null;
  isCompilation?: boolean | null;
}

/** "2016 · 18 songs · 1 hr 8 min · R&B · Album" — omits unknown parts, never invents. */
export function albumMetaParts(a: AlbumMetaInput): string[] {
  const parts: string[] = [];
  if (a.year && a.year > 0) parts.push(String(a.year));
  if (a.songCount && a.songCount > 0) parts.push(songCountLabel(a.songCount));
  const dur = formatTotalDuration(a.duration);
  if (dur) parts.push(dur);
  const genre = a.genre?.trim() || a.genres?.find((g) => g.trim())?.trim();
  if (genre) parts.push(genre);
  const type = releaseTypeLabel(a.releaseTypes, a.isCompilation ?? false);
  if (type) parts.push(type);
  return parts;
}

export function joinMeta(parts: readonly (string | null | undefined | false)[]): string {
  return parts.filter((p): p is string => typeof p === 'string' && p.length > 0).join(' · ');
}

// ---------------------------------------------------------------------------
// Disc grouping

export interface DiscSong {
  id: string;
  disc: number | null;
  track: number | null;
}

export type TrackListItem<T> =
  | { type: 'disc'; key: string; disc: number; title: string | null }
  | { type: 'track'; key: string; song: T; index: number; number: number | null };

/**
 * Inserts disc headers when the album spans more than one disc or the server supplied a disc title.
 * Disc titles are shown verbatim; nothing is invented (no vinyl sides, no "CD" letters).
 * `index` is the song's position in the flat play order.
 */
export function buildTrackList<T extends DiscSong>(
  songs: readonly T[],
  discTitles: readonly { disc: number; title: string }[] | null | undefined,
): TrackListItem<T>[] {
  const titles = new Map<number, string>();
  for (const d of discTitles ?? []) if (d.title?.trim()) titles.set(d.disc, d.title.trim());
  const discs = new Set(songs.map((s) => s.disc ?? 1));
  const showHeaders = discs.size > 1 || titles.size > 0;
  const out: TrackListItem<T>[] = [];
  let lastDisc: number | null = null;
  songs.forEach((song, index) => {
    const disc = song.disc ?? 1;
    if (showHeaders && disc !== lastDisc) {
      out.push({ type: 'disc', key: `disc:${disc}:${index}`, disc, title: titles.get(disc) ?? null });
    }
    lastDisc = disc;
    out.push({ type: 'track', key: `${song.id}:${index}`, song, index, number: song.track && song.track > 0 ? song.track : null });
  });
  return out;
}

export function discHeaderLabel(disc: number): string {
  return `Disc ${disc}`;
}

/**
 * Album track-row subtitle: the track artist only when it differs from the album artist, then the
 * duration ("Daft Punk · 3:50", "3:50"). Durations live in the subtitle so ⋯ stays at the row edge.
 */
export function albumTrackSubtitle(trackArtist: string | null | undefined, albumArtist: string | null | undefined, durationSec: number | null | undefined): string {
  const artist = trackArtist?.trim() && trackArtist.trim() !== (albumArtist ?? '').trim() ? trackArtist.trim() : '';
  const time = durationSec && durationSec > 0 ? formatTrackTime(durationSec) : '';
  return joinMeta([artist, time]);
}

/** "12 albums", "1 album". */
export function countLabel(n: number, one: string, many: string): string {
  return `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
}

// ---------------------------------------------------------------------------
// Artist page

/** Newest first; unknown years last; ties by name. */
export function sortAlbumsByYear<T extends { name: string; year: number | null }>(albums: readonly T[]): T[] {
  return albums.slice().sort((a, b) => {
    const ya = a.year && a.year > 0 ? a.year : -Infinity;
    const yb = b.year && b.year > 0 ? b.year : -Infinity;
    if (ya !== yb) return yb - ya;
    return a.name.localeCompare(b.name);
  });
}

export interface TopSongCandidate {
  id: string;
  playCount: number;
  starredAt: string | null;
  userRating: number;
}

/**
 * Local fallback for Top songs when the server's getTopSongs is empty: most played, then liked/rated.
 * Songs with no plays, like or rating are left out, so a never-played artist shows no "Top songs"
 * rather than an arbitrary list.
 */
export function localTopSongs<T extends TopSongCandidate>(songs: readonly T[], limit = 10): T[] {
  return songs
    .filter((s) => s.playCount > 0 || Boolean(s.starredAt) || s.userRating > 0)
    .sort(
      (a, b) =>
        b.playCount - a.playCount ||
        Number(Boolean(b.starredAt)) - Number(Boolean(a.starredAt)) ||
        b.userRating - a.userRating,
    )
    .slice(0, limit);
}

/**
 * Keeps server top-song ids that exist in the local library (so rows render from SQLite),
 * preserving server order and removing duplicates.
 */
export function resolveServerTopSongs(serverIds: readonly string[], localIds: ReadonlySet<string>, limit = 10): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const id of serverIds) {
    if (seen.has(id)) continue;
    seen.add(id);
    if (localIds.size === 0 || localIds.has(id)) out.push(id);
    if (out.length >= limit) break;
  }
  return out;
}

const ENTITY: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };

/** Strips the HTML (Last.fm "Read more" links) from a supplied biography; returns '' when nothing remains. */
export function cleanBiography(html: string | null | undefined): string {
  if (!html) return '';
  let text = html
    .replace(/<a\b[^>]*>\s*Read more on Last\.fm\s*<\/a>\.?/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n\n')
    .replace(/<[^>]+>/g, '');
  text = text.replace(/&(#\d+|#x[0-9a-f]+|\w+);/gi, (m, code: string) => {
    if (code[0] === '#') {
      const n = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : m;
    }
    return ENTITY[code.toLowerCase()] ?? m;
  });
  return text
    .replace(/\s*Read more on Last\.fm\.?\s*$/i, '')
    .replace(/\(?\bhttps?:\/\/[^\s)]+\)?/gi, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Collapsed biographies show 4 lines; offer "More" only when the text is likely to be cut. */
export function biographyNeedsToggle(bio: string): boolean {
  return bio.length > 220 || bio.split('\n').filter((l) => l.trim()).length > 3;
}

/**
 * Title for a genre page's song list sorted by play count: "Most played" only when something was
 * actually played (otherwise the order is alphabetical and the claim would be false).
 */
/**
 * Caption under a mix button naming what the mix draws from (parity W13): offline only downloaded
 * songs can play; online the synced library scope (Settings › Library).
 */
export function mixScopeCaption(scope: { offline: boolean; musicFolderId: number | null; folderName: string | null }): string {
  if (scope.offline) return 'Offline: mixes use downloaded songs only.';
  if (scope.musicFolderId === null) return 'From all your libraries.';
  return scope.folderName ? `From ${scope.folderName}.` : 'From your selected library.';
}

export function genreSongsTitle(songs: readonly { playCount: number }[]): string {
  return songs.some((s) => s.playCount > 0) ? 'Most played' : 'Songs';
}

// ---------------------------------------------------------------------------
// Download toggle state

export type CollectionDownloadPhase = 'none' | 'downloading' | 'partial' | 'complete';

export function collectionDownloadPhase(s: { pinned: boolean; ready: number; total: number; downloading: boolean }): CollectionDownloadPhase {
  if (s.downloading) return 'downloading';
  if (s.total > 0 && s.ready >= s.total) return 'complete';
  if (s.pinned || s.ready > 0) return 'partial';
  return 'none';
}

export function collectionDownloadLabel(s: { pinned: boolean; ready: number; total: number; downloading: boolean }): string {
  switch (collectionDownloadPhase(s)) {
    case 'downloading':
      return s.total > 0 ? `Downloading ${s.ready}/${s.total}` : 'Downloading';
    case 'complete':
      return 'Saved';
    case 'partial':
      return s.total > 0 ? `${s.ready}/${s.total} saved` : 'Queued';
    case 'none':
      return 'Download';
  }
}

/** Tapping the download toggle pins an unpinned collection and offers removal for a pinned one. */
export function downloadToggleAction(s: { pinned: boolean }): 'pin' | 'unpin' {
  return s.pinned ? 'unpin' : 'pin';
}

// ---------------------------------------------------------------------------
// Genre mix

/**
 * The "{Genre} mix" preset for one genre page, built the same way src/mixes builds its generated
 * genre presets (discovery mode restricted to the genre, PRESET_LENGTH songs, no history needed).
 */
export function genreMixPreset(genre: string): MixPreset {
  const label = genre.trim();
  const key = clean(label) || label.toLowerCase();
  return {
    id: `genre-${key.replace(/ /g, '-')}`,
    title: `${label} mix`,
    subtitle: `Songs tagged ${label} in your library.`,
    gradient: 'pink',
    group: 'genre',
    recipe: { kind: 'mix', options: { mode: 'discovery', genre: label, limit: PRESET_LENGTH } },
    personal: false,
  };
}
