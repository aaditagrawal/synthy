/**
 * Pure Home feed model: turns shelf data into a flat, typed item list for one vertical FlashList
 * (headers, carousels and song rows), so the screen renders a single virtualized list.
 */

import { spacing } from '@/ui/tokens';

export interface Identified {
  id: string;
}

/** Trending first, then most-played fill, de-duplicated, capped (product mapping: "filled with frequent"). */
export function fillShelf<T extends Identified>(primary: readonly T[], fill: readonly T[], limit: number): T[] {
  const out: T[] = [];
  const seen = new Set<string>();
  for (const list of [primary, fill]) {
    for (const item of list) {
      if (out.length >= limit) return out;
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      out.push(item);
    }
  }
  return out;
}

export type ShelfKey = 'trending' | 'recent' | 'newest' | 'rediscover' | 'random';
export type SeeAllTarget = ShelfKey | 'playlists' | 'mixes' | 'daily' | 'sessions';

export interface HomeData<
  Album extends Identified,
  Song extends Identified,
  Playlist extends Identified,
  Mix extends Identified,
  Session extends Identified = Identified,
> {
  trending: readonly Album[];
  recent: readonly Album[];
  daily: { songs: readonly Song[]; message: string | null; ready: boolean };
  mixes: readonly Mix[];
  /** Scope caption under the Mixes header (offline / selected library), or null. */
  mixesNote?: string | null;
  /** Earlier queues the player kept (parity W21), newest first; already trimmed by `recentSessionsShelf`. */
  sessions?: readonly Session[];
  newest: readonly Album[];
  playlists: readonly Playlist[];
  rediscover: readonly Album[];
  random: readonly Album[];
}

export type HomeItem<Album, Song, Playlist, Mix, Session = Identified> =
  | { type: 'section'; key: string; title: string; seeAll: SeeAllTarget | null; action?: 'playAll' }
  | { type: 'albums'; key: string; shelf: ShelfKey; variant: 'tall' | 'square'; albums: readonly Album[] }
  | { type: 'song'; key: string; song: Song; index: number; queue: readonly string[] }
  | { type: 'mixes'; key: string; mixes: readonly Mix[] }
  | { type: 'playlists'; key: string; playlists: readonly Playlist[] }
  | { type: 'sessions'; key: string; sessions: readonly Session[] }
  | { type: 'note'; key: string; message: string };

export const SECTION_TITLES = {
  trending: 'Trending now',
  recent: 'Recently played',
  daily: 'Daily mixtape',
  mixes: 'Mixes',
  sessions: 'Recent sessions',
  newest: 'Recently added',
  playlists: 'Your playlists',
  rediscover: 'Rediscover',
  random: 'Random picks',
} as const;

/**
 * Build the Home item list. Empty shelves are omitted entirely (no fake placeholders), except the
 * daily mixtape, which explains honestly why it is empty once it has been computed.
 */
export function buildHomeItems<
  A extends Identified,
  S extends Identified,
  P extends Identified,
  M extends Identified,
  R extends Identified = Identified,
>(data: HomeData<A, S, P, M, R>): HomeItem<A, S, P, M, R>[] {
  const items: HomeItem<A, S, P, M, R>[] = [];
  const albumShelf = (shelf: ShelfKey, albums: readonly A[], variant: 'tall' | 'square') => {
    if (!albums.length) return;
    items.push({ type: 'section', key: `h:${shelf}`, title: SECTION_TITLES[shelf], seeAll: shelf });
    items.push({ type: 'albums', key: `c:${shelf}`, shelf, variant, albums });
  };

  albumShelf('recent', data.recent, 'tall');

  if (data.daily.songs.length) {
    const queue = data.daily.songs.map((s) => s.id);
    items.push({ type: 'section', key: 'h:daily', title: SECTION_TITLES.daily, seeAll: null, action: 'playAll' });
    data.daily.songs.forEach((song, index) => items.push({ type: 'song', key: `s:daily:${song.id}:${index}`, song, index, queue }));
  } else if (data.daily.ready && data.daily.message) {
    items.push({ type: 'section', key: 'h:daily', title: SECTION_TITLES.daily, seeAll: null });
    items.push({ type: 'note', key: 'n:daily', message: data.daily.message });
  }

  if (data.mixes.length) {
    items.push({ type: 'section', key: 'h:mixes', title: SECTION_TITLES.mixes, seeAll: 'mixes' });
    if (data.mixesNote) items.push({ type: 'note', key: 'n:mixes', message: data.mixesNote });
    items.push({ type: 'mixes', key: 'c:mixes', mixes: data.mixes });
  }

  if (data.sessions?.length) {
    items.push({ type: 'section', key: 'h:sessions', title: SECTION_TITLES.sessions, seeAll: null });
    items.push({ type: 'sessions', key: 'c:sessions', sessions: data.sessions });
  }

  albumShelf('newest', data.newest, 'square');

  if (data.playlists.length) {
    items.push({ type: 'section', key: 'h:playlists', title: SECTION_TITLES.playlists, seeAll: 'playlists' });
    items.push({ type: 'playlists', key: 'c:playlists', playlists: data.playlists });
  }

  albumShelf('rediscover', data.rediscover, 'square');
  albumShelf('random', data.random, 'square');
  return items;
}

/**
 * Vertical rhythm of a Home section header (ui-spacing-r1), on the shared spacing roles: every section starts
 * `sectionGap` below the previous block (the greeting row for the first one) and its content starts
 * `sectionContent` below the 24 pt title row. Song rows carry `rowPadding` above their thumb, so they need less
 * to put the artwork on the same line. A note under the header reads as its subtitle (`textPair`).
 */
export const SECTION_RHYTHM = {
  firstTop: spacing.sectionGap,
  top: spacing.sectionGap,
  belowRail: spacing.sectionContent,
  belowRecent: spacing.sectionContent,
  belowSongs: spacing.sectionContent - spacing.rowPadding,
  belowNote: spacing.textPair,
} as const;

export function sectionInsets(items: readonly { type: string; shelf?: string }[], index: number): { top: number; bottom: number } {
  const top = index === 0 ? SECTION_RHYTHM.firstTop : SECTION_RHYTHM.top;
  const next = items[index + 1];
  if (!next) return { top, bottom: 0 };
  if (next.type === 'song') return { top, bottom: SECTION_RHYTHM.belowSongs };
  if (next.type === 'note') return { top, bottom: SECTION_RHYTHM.belowNote };
  if (next.type === 'albums' && next.shelf === 'recent') return { top, bottom: SECTION_RHYTHM.belowRecent };
  return { top, bottom: SECTION_RHYTHM.belowRail };
}

/** Home shows this many earlier queues (prior-art: three resume slots to start with). */
export const HOME_SESSIONS = 3;

/** What the player has loaded now, to keep that queue off the shelf. */
export interface LoadedQueue {
  /** First occurrence id of the loaded queue. */
  head: string | null;
  length: number;
  /** Context title as the player names sessions ('Queue' without a context), or null when nothing is loaded. */
  title: string | null;
}

/** True when a session describes the queue that is loaded right now. */
export function isLoadedSession(session: Identified & { songCount: number; title: string }, loaded: LoadedQueue): boolean {
  if (loaded.length === 0) return false;
  // The session id is its first occurrence; snapshots over 500 songs keep only a neighbourhood, so also match
  // on size and name (a resumed snapshot stays in the player's history).
  return session.id === loaded.head || (session.songCount === loaded.length && session.title === loaded.title);
}

/** Sessions for the Home shelf: newest first, without the loaded queue or empty snapshots, capped at `HOME_SESSIONS`. */
export function recentSessionsShelf<T extends Identified & { songCount: number; title: string }>(
  sessions: readonly T[],
  loaded: LoadedQueue,
  limit = HOME_SESSIONS,
): T[] {
  return sessions.filter((s) => s.songCount > 0 && !isLoadedSession(s, loaded)).slice(0, limit);
}

/** Stable per-type ids for FlashList recycling pools. */
export function homeItemType(item: { type: string; variant?: string }): string {
  return item.type === 'albums' ? `albums:${item.variant}` : item.type;
}

/**
 * A remote queue offer (from player.fetchRemoteQueue, which only returns queues newer than ours)
 * is shown unless it is empty, unparseable, older than our last local save, or was dismissed.
 */
export function shouldOfferRemoteQueue(
  offer: { songIds: readonly string[]; changedAt: string } | null,
  localSavedAt: number | null,
  dismissedChangedAt: string | null,
): boolean {
  if (!offer || offer.songIds.length === 0) return false;
  if (dismissedChangedAt !== null && dismissedChangedAt === offer.changedAt) return false;
  const changed = Date.parse(offer.changedAt.replace(/(\.\d{3})\d+/, '$1'));
  if (!Number.isFinite(changed)) return false;
  return localSavedAt === null || changed > localSavedAt;
}
