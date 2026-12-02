// Pure model for the Song info screen. Only supplied facts are shown; absent fields are omitted
// rather than rendered as "Unknown" (prior-art §0 rule 18).

import type { Contributor, ReplayGain, Song } from '@/api/types';
import type { SongInfoRow } from '@/db/types';
import {
  codecLabel,
  formatBitDepth,
  formatBitrate,
  formatBytes,
  formatChannels,
  formatClock,
  formatDate,
  formatGain,
  formatSampleRate,
  groupThousands,
} from './format';

/** Union of server `Song` (getSong) and local `SongRow` facts the screen can show. */
export interface SongFacts {
  id: string;
  title: string;
  album?: string | null;
  artist?: string | null;
  displayArtist?: string | null;
  albumArtist?: string | null;
  displayAlbumArtist?: string | null;
  track?: number | null;
  discNumber?: number | null;
  year?: number | null;
  genres?: string[];
  duration?: number | null;
  suffix?: string | null;
  contentType?: string | null;
  bitRate?: number | null;
  samplingRate?: number | null;
  bitDepth?: number | null;
  channelCount?: number | null;
  size?: number | null;
  path?: string | null;
  playCount?: number | null;
  played?: string | null;
  created?: string | null;
  starred?: string | null;
  userRating?: number | null;
  bpm?: number | null;
  comment?: string | null;
  contributors?: Contributor[];
  displayComposer?: string | null;
  replayGain?: ReplayGain | null;
  isrc?: string[];
  musicBrainzId?: string | null;
  explicit?: boolean;
}

export interface InfoRow {
  label: string;
  value: string;
  /** Long values (paths, ids) render selectable and wrap. */
  mono?: boolean;
  copyable?: boolean;
}

export interface InfoSection {
  title: string;
  rows: InfoRow[];
}

const ROLE_LABELS: Record<string, string> = {
  composer: 'Composer',
  lyricist: 'Lyricist',
  arranger: 'Arranger',
  conductor: 'Conductor',
  producer: 'Producer',
  engineer: 'Engineer',
  mixer: 'Mixer',
  remixer: 'Remixer',
  djmixer: 'DJ mixer',
  director: 'Director',
  performer: 'Performer',
};

function roleLabel(role: string, subRole?: string): string {
  const base = ROLE_LABELS[role.toLowerCase()] ?? role.charAt(0).toUpperCase() + role.slice(1);
  return subRole ? `${base} (${subRole})` : base;
}

/** Groups contributors by role (order of first appearance), de-duplicating names. */
export function groupContributors(list: Contributor[] | undefined): InfoRow[] {
  if (!list?.length) return [];
  const order: string[] = [];
  const byRole = new Map<string, string[]>();
  for (const c of list) {
    if (!c?.artist?.name || !c.role) continue;
    // Album/track artists are already shown at the top of the screen.
    if (c.role === 'artist' || c.role === 'albumartist') continue;
    const key = roleLabel(c.role, c.subRole);
    if (!byRole.has(key)) {
      byRole.set(key, []);
      order.push(key);
    }
    const names = byRole.get(key)!;
    if (!names.includes(c.artist.name)) names.push(c.artist.name);
  }
  return order.map((label) => ({ label, value: byRole.get(label)!.join(', ') }));
}

function push(rows: InfoRow[], label: string, value: string | null | undefined, extra?: Partial<InfoRow>) {
  if (value == null) return;
  const v = String(value).trim();
  if (!v) return;
  rows.push({ label, value: v, ...extra });
}

function replayGainRows(rg: ReplayGain | null | undefined): InfoRow[] {
  if (!rg) return [];
  const rows: InfoRow[] = [];
  const track = [formatGain(rg.trackGain), rg.trackPeak != null && rg.trackGain != null ? `peak ${rg.trackPeak.toFixed(3)}` : null]
    .filter(Boolean)
    .join(' · ');
  const album = [formatGain(rg.albumGain), rg.albumPeak != null && rg.albumGain != null ? `peak ${rg.albumPeak.toFixed(3)}` : null]
    .filter(Boolean)
    .join(' · ');
  if (track) rows.push({ label: 'Track gain', value: track });
  if (album) rows.push({ label: 'Album gain', value: album });
  return rows;
}

export function buildSongInfo(s: SongFacts): InfoSection[] {
  const track: InfoRow[] = [];
  push(track, 'Title', s.title);
  push(track, 'Artist', s.displayArtist || s.artist);
  push(track, 'Album', s.album);
  const albumArtist = s.displayAlbumArtist || s.albumArtist;
  if (albumArtist && albumArtist !== (s.displayArtist || s.artist)) push(track, 'Album artist', albumArtist);
  if (s.track && s.track > 0) {
    push(track, 'Track', s.discNumber && s.discNumber > 0 ? `Disc ${s.discNumber} · Track ${s.track}` : String(s.track));
  } else if (s.discNumber && s.discNumber > 0) {
    push(track, 'Disc', String(s.discNumber));
  }
  if (s.year && s.year > 0) push(track, 'Year', String(s.year));
  if (s.genres?.length) push(track, s.genres.length > 1 ? 'Genres' : 'Genre', s.genres.join(', '));
  if (s.duration && s.duration > 0) push(track, 'Duration', formatClock(s.duration));
  if (s.bpm && s.bpm > 0) push(track, 'BPM', String(Math.round(s.bpm)));
  if (s.explicit) push(track, 'Content', 'Explicit');

  const file: InfoRow[] = [];
  const codec = codecLabel(s.suffix, s.contentType);
  push(file, 'Format', codec && s.contentType ? `${codec} (${s.contentType})` : codec ?? s.contentType ?? null);
  push(file, 'Bitrate', formatBitrate(s.bitRate));
  push(file, 'Sample rate', formatSampleRate(s.samplingRate));
  push(file, 'Bit depth', formatBitDepth(s.bitDepth));
  push(file, 'Channels', formatChannels(s.channelCount));
  push(file, 'Size', formatBytes(s.size));
  push(file, 'Path', s.path, { mono: true, copyable: true });
  file.push(...replayGainRows(s.replayGain));

  const listening: InfoRow[] = [];
  // Navidrome omits playCount when it is 0; a reported (or locally mirrored) count is a fact.
  if (s.playCount != null && s.playCount >= 0) push(listening, 'Play count', groupThousands(s.playCount));
  push(listening, 'Last played', formatDate(s.played));
  push(listening, 'Added', formatDate(s.created));
  push(listening, 'Liked', formatDate(s.starred));
  if (s.userRating && s.userRating > 0) {
    const r = Math.max(0, Math.min(5, Math.round(s.userRating)));
    push(listening, 'Your rating', `${'★'.repeat(r)}${'☆'.repeat(5 - r)}`);
  }

  const credits: InfoRow[] = groupContributors(s.contributors);
  if (s.displayComposer && !credits.some((r) => r.label === 'Composer')) push(credits, 'Composer', s.displayComposer);
  push(credits, 'Comment', s.comment);

  const ids: InfoRow[] = [];
  const isrc = (s.isrc ?? []).filter((x) => !!x && x.trim());
  if (isrc.length) push(ids, isrc.length > 1 ? 'ISRCs' : 'ISRC', isrc.join(', '), { mono: true, copyable: true });
  push(ids, 'MusicBrainz ID', s.musicBrainzId, { mono: true, copyable: true });
  push(ids, 'Navidrome ID', s.id, { mono: true, copyable: true });

  return [
    { title: 'Track', rows: track },
    { title: 'File', rows: file },
    { title: 'Listening', rows: listening },
    { title: 'Credits', rows: credits },
    { title: 'Identifiers', rows: ids },
  ].filter((sec) => sec.rows.length > 0);
}

/** Merge server facts over local facts: server wins for every field it actually supplies. */
export function mergeFacts(local: SongFacts | null, server: SongFacts | null): SongFacts | null {
  if (!local) return server;
  if (!server) return local;
  const out: SongFacts = { ...local };
  for (const [k, v] of Object.entries(server) as [keyof SongFacts, unknown][]) {
    if (v === undefined || v === null || v === '') continue;
    if (Array.isArray(v) && v.length === 0 && Array.isArray(out[k]) && (out[k] as unknown[]).length > 0) continue;
    (out as unknown as Record<string, unknown>)[k] = v;
  }
  return out;
}

const posOrNull = (n: number | null | undefined): number | null => (n != null && Number.isFinite(n) && n > 0 ? n : null);
const strOrNull = (v: string | null | undefined): string | null => (v && v.trim() ? v : null);

/** Local SQLite row → facts. The mirror stores 0 / '' for "not reported"; those become absent. */
export function factsFromInfoRow(r: SongInfoRow): SongFacts {
  return {
    id: r.id,
    title: r.title,
    album: strOrNull(r.album),
    artist: strOrNull(r.artist),
    displayArtist: strOrNull(r.displayArtist),
    albumArtist: strOrNull(r.albumArtist),
    track: posOrNull(r.track),
    discNumber: posOrNull(r.disc),
    year: posOrNull(r.year),
    genres: r.genres?.length ? r.genres : r.genre ? [r.genre] : [],
    duration: posOrNull(r.duration),
    suffix: strOrNull(r.suffix),
    contentType: strOrNull(r.contentType),
    bitRate: posOrNull(r.bitRate),
    samplingRate: posOrNull(r.samplingRate),
    bitDepth: posOrNull(r.bitDepth),
    channelCount: posOrNull(r.channelCount),
    size: posOrNull(r.size),
    playCount: r.playCount,
    played: r.playedAt,
    created: strOrNull(r.createdAt),
    starred: r.starredAt,
    userRating: r.userRating,
    bpm: posOrNull(r.bpm),
    comment: strOrNull(r.extras?.comment),
    contributors: r.extras?.contributors ?? [],
    displayComposer: strOrNull(r.extras?.composer),
    replayGain: r.replayGain,
    isrc: r.extras?.isrc ?? [],
    musicBrainzId: strOrNull(r.musicBrainzId),
    explicit: r.explicit,
  };
}

/** Server `getSong` → facts (only what the server supplied; absent stays absent). */
export function factsFromSong(s: Song): SongFacts {
  const genres = s.genres?.map((g) => g.name).filter((n) => !!n && n.trim()) ?? [];
  return {
    id: s.id,
    title: s.title,
    album: strOrNull(s.album),
    artist: strOrNull(s.artist),
    displayArtist: strOrNull(s.displayArtist),
    displayAlbumArtist: strOrNull(s.displayAlbumArtist),
    albumArtist: s.albumArtists?.length ? s.albumArtists.map((a) => a.name).join(', ') : null,
    track: posOrNull(s.track),
    discNumber: posOrNull(s.discNumber),
    year: posOrNull(s.year),
    genres: genres.length ? genres : s.genre ? [s.genre] : [],
    duration: posOrNull(s.duration),
    suffix: strOrNull(s.suffix),
    contentType: strOrNull(s.contentType),
    bitRate: posOrNull(s.bitRate),
    samplingRate: posOrNull(s.samplingRate),
    bitDepth: posOrNull(s.bitDepth),
    channelCount: posOrNull(s.channelCount),
    size: posOrNull(s.size),
    path: strOrNull(s.path),
    // Navidrome omits playCount/userRating when zero; getSong is authoritative, so absent = 0.
    playCount: s.playCount ?? 0,
    played: strOrNull(s.played),
    created: strOrNull(s.created),
    starred: strOrNull(s.starred),
    userRating: s.userRating ?? 0,
    bpm: posOrNull(s.bpm),
    comment: strOrNull(s.comment),
    contributors: s.contributors ?? [],
    displayComposer: strOrNull(s.displayComposer),
    replayGain: s.replayGain ?? null,
    isrc: s.isrc ?? [],
    musicBrainzId: strOrNull(s.musicBrainzId),
    explicit: s.explicitStatus === 'explicit',
  };
}

