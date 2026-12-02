// Discover shelves from local history only — no server calls (prior-art b.11, Side A Discover.kt).

import { hashString32 } from './rng';
import { DAY, type ListenEvent, type MixTrack } from './types';

export interface ShelfAlbum {
  albumId: string;
  /** Heard plays of this album in retained history. */
  plays: number;
  lastPlayedAt: number | null;
}

export interface DiscoverShelves {
  hero: { albumId: string; reason: string } | null;
  /** "Recent" */
  recent: string[];
  /** "In rotation" */
  rotation: string[];
  /** "Not played lately" */
  notLately: string[];
  /** "Unplayed", or "Explore your albums" when history is empty (see `unplayedTitle`). */
  unplayed: string[];
  unplayedTitle: 'Unplayed' | 'Explore your albums';
  /** Top 10 genres by track count → album ids. */
  genres: { genre: string; albumIds: string[] }[];
  /** First 8 favorite track ids. */
  favorites: string[];
  stats: Map<string, ShelfAlbum>;
}

const SHELF = 12;

/** Short English relative time ("3 days ago"); "never" for missing times. */
export function relativeTime(at: number | null, now: number): string {
  if (at == null || at <= 0) return 'never';
  const diff = Math.max(0, now - at);
  const minute = 60_000;
  const steps: [number, string][] = [
    [365 * DAY, 'year'],
    [30 * DAY, 'month'],
    [7 * DAY, 'week'],
    [DAY, 'day'],
    [3_600_000, 'hour'],
    [minute, 'minute'],
  ];
  for (const [size, unit] of steps) {
    if (diff >= size) {
      const n = Math.floor(diff / size);
      return n === 1 ? (unit === 'day' ? 'yesterday' : `1 ${unit} ago`) : `${n} ${unit}s ago`;
    }
  }
  return 'just now';
}

function heardAlbums(albumOf: ReadonlyMap<string, string>, history: readonly ListenEvent[], now: number,
  monthly?: Map<string, number>): Map<string, ShelfAlbum> {
  const stats = new Map<string, ShelfAlbum>();
  for (const e of history) {
    if (!(e.completed || e.listenedMs >= 30_000)) continue;
    const a = albumOf.get(e.trackId);
    if (!a) continue;
    const s = stats.get(a) ?? { albumId: a, plays: 0, lastPlayedAt: null };
    s.plays++;
    s.lastPlayedAt = s.lastPlayedAt === null ? e.playedAt : Math.max(s.lastPlayedAt, e.playedAt);
    stats.set(a, s);
    if (monthly && now - e.playedAt < 30 * DAY) monthly.set(a, (monthly.get(a) ?? 0) + 1);
  }
  return stats;
}

function notLatelyAlbums(stats: ReadonlyMap<string, ShelfAlbum>, now: number): string[] {
  return [...stats.values()]
    .filter((s) => s.lastPlayedAt !== null && now - s.lastPlayedAt > 30 * DAY)
    .sort((x, y) => y.plays - x.plays)
    .slice(0, SHELF)
    .map((s) => s.albumId);
}

/** Home consumes only Rediscover; avoid computing the other seven Discover results on its query path. */
export function notPlayedLately(tracks: readonly MixTrack[], history: readonly ListenEvent[], now: number = Date.now()): string[] {
  // Retained history is bounded. Large catalogs need mappings only for the tracks it mentions.
  const heardIds = tracks.length > history.length * 2
    ? new Set(history.filter(event => event.completed || event.listenedMs >= 30_000).map(event => event.trackId))
    : null;
  const albumOf = new Map<string, string>();
  for (const track of tracks) if (track.albumId && (!heardIds || heardIds.has(track.id))) albumOf.set(track.id, track.albumId);
  return notLatelyAlbums(heardAlbums(albumOf, history, now), now);
}

export function discoverShelves(tracks: readonly MixTrack[], history: readonly ListenEvent[], now: number = Date.now()): DiscoverShelves {
  const albumOf = new Map<string, string>();
  const albums: string[] = [];
  const seenAlbum = new Set<string>();
  for (const t of tracks) {
    if (!t.albumId) continue;
    albumOf.set(t.id, t.albumId);
    if (!seenAlbum.has(t.albumId)) {
      seenAlbum.add(t.albumId);
      albums.push(t.albumId);
    }
  }
  const monthly = new Map<string, number>();
  const stats = heardAlbums(albumOf, history, now, monthly);

  const recent: string[] = [];
  const recentSeen = new Set<string>();
  for (const e of [...history].sort((x, y) => y.playedAt - x.playedAt)) {
    const a = albumOf.get(e.trackId);
    if (!a || recentSeen.has(a)) continue;
    recentSeen.add(a);
    recent.push(a);
    if (recent.length >= SHELF) break;
  }

  const rotation = [...monthly.entries()].sort((x, y) => y[1] - x[1]).slice(0, SHELF).map(([a]) => a);
  const notLately = notLatelyAlbums(stats, now);
  const today = Math.floor(now / DAY);
  const unplayed = albums
    .filter((a) => !stats.has(a))
    .map((a) => ({ a, h: hashString32(`${a}${today}`) }))
    .sort((x, y) => x.h - y.h)
    .slice(0, SHELF)
    .map((x) => x.a);

  let hero: DiscoverShelves['hero'] = null;
  if (notLately.length > 0) {
    const s = stats.get(notLately[0])!;
    hero = { albumId: s.albumId, reason: `${s.plays} ${s.plays === 1 ? 'play' : 'plays'} · Last played ${relativeTime(s.lastPlayedAt, now)}` };
  } else if (unplayed.length > 0) {
    hero = { albumId: unplayed[0], reason: 'Not played yet' };
  } else if (rotation.length > 0) {
    hero = { albumId: rotation[0], reason: 'Most played this month' };
  } else if (albums.length > 0) {
    hero = { albumId: albums[0], reason: '' };
  }

  const genreCounts = new Map<string, number>();
  for (const t of tracks) for (const g of t.genres) if (g.trim()) genreCounts.set(g, (genreCounts.get(g) ?? 0) + 1);
  const genres = [...genreCounts.entries()]
    .sort((x, y) => y[1] - x[1])
    .slice(0, 10)
    .map(([genre]) => {
      const lower = genre.toLowerCase();
      const ids = new Set<string>();
      for (const t of tracks) if (t.albumId && t.genres.some((g) => g.toLowerCase() === lower)) ids.add(t.albumId);
      return { genre, albumIds: albums.filter((a) => ids.has(a)) };
    })
    .filter((g) => g.albumIds.length > 0);

  const favorites: string[] = [];
  for (const t of tracks) {
    if (t.starred) favorites.push(t.id);
    if (favorites.length >= 8) break;
  }

  return {
    hero,
    recent,
    rotation,
    notLately,
    unplayed,
    unplayedTitle: history.length === 0 ? 'Explore your albums' : 'Unplayed',
    genres,
    favorites,
    stats,
  };
}
