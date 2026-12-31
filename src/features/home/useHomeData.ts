/**
 * Home data: local SQLite shelves first (offline-first), a server fallback for the very first run
 * before the library index exists, the daily mixtape and the mix cards.
 */
import { useMemo } from 'react';

import { useShelf, type ShelfAlbum } from '@/cache/displayMetadata';
import { useDbQuery } from '@/db/hooks';
import { countAlbums, getAlbums } from '@/db/repo/albums';
import { listPlaylists } from '@/db/repo/playlists';
import {
  mostPlayedAlbums,
  randomAlbums,
  recentAlbumsFromHistory,
  recentlyAddedAlbums,
  recentlyPlayedAlbums,
} from '@/db/repo/shelves';
import { getSongs } from '@/db/repo/songs';
import type { AlbumRow, PlaylistRow, SongRow } from '@/db/types';
import { useIsOffline } from '@/downloads/network';
import { notPlayedLately, localDay, MIX_MESSAGES, PRESETS, runPreset, type MixPreset } from '@/mixes';
import { usePlayerStore, type QueueSession } from '@/player';
import { useDevices } from '@/player/outputs';
import { useSession } from '@/state/session';
import { useSettings } from '@/state/settings';
import { kv } from '@/state/storage';

import { parseServerTime } from './activity';
import { loadMixInput } from './mixInput';
import {
  dailyStoreKey,
  emptyScopeMessage,
  engineScope,
  mixScopeLabel,
  OFFLINE_DAILY_NOT_SAVED,
  playableDaily,
  SCOPE_EMPTY,
  scopeTracks,
  type MixScope,
} from './mixScope';
import { buildHomeItems, fillShelf, recentSessionsShelf, type HomeItem } from './sections';
import { useMusicFolderName } from './useMusicFolderName';

export const SHELF_SIZE = 12;
const NOT_LATELY_MS = 30 * 86_400_000;

/** Card view model shared by local rows and server fallback albums. */
export type HomeAlbum = ShelfAlbum;

export type HomePlaylist = Pick<PlaylistRow, 'id' | 'name' | 'songCount' | 'coverArt' | 'owner'>;
export type HomeFeedItem = HomeItem<HomeAlbum, SongRow, HomePlaylist, MixPreset, QueueSession>;

function fromRow(a: AlbumRow): HomeAlbum {
  return { id: a.id, name: a.name, artist: a.displayArtist || a.artist, coverArt: a.coverArt, year: a.year };
}

interface LocalShelves {
  albumCount: number;
  trending: HomeAlbum[];
  recent: HomeAlbum[];
  newest: HomeAlbum[];
  random: HomeAlbum[];
  rediscoverServer: HomeAlbum[];
  playlists: HomePlaylist[];
}

async function loadLocalShelves(): Promise<LocalShelves> {
  const now = Date.now();
  const [albumCount, historyRecent, serverRecent, newest, playlists, random, played] = await Promise.all([
    countAlbums(),
    recentAlbumsFromHistory(SHELF_SIZE),
    recentlyPlayedAlbums(SHELF_SIZE),
    recentlyAddedAlbums(SHELF_SIZE),
    listPlaylists({ sort: 'changed', limit: SHELF_SIZE }),
    randomAlbums(SHELF_SIZE),
    mostPlayedAlbums(80),
  ]);
  // Server-wide "not played lately": played before, but not in the last 30 days, most played first.
  const rediscoverServer = played
    .filter((a) => {
      const at = parseServerTime(a.playedAt);
      return at !== null && now - at > NOT_LATELY_MS;
    })
    .slice(0, SHELF_SIZE)
    .map(fromRow);
  return {
    albumCount,
    trending: [],
    recent: fillShelf(historyRecent.map(fromRow), serverRecent.map(fromRow), SHELF_SIZE),
    newest: newest.map(fromRow),
    random: random.map(fromRow),
    rediscoverServer,
    playlists: playlists.map((p) => ({ id: p.id, name: p.name, songCount: p.songCount, coverArt: p.coverArt, owner: p.owner })),
  };
}

interface DailyStore {
  dayKey: string;
  songIds: string[];
}

function readDaily(key: string): DailyStore | null {
  const raw = kv.getSync(key);
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as DailyStore;
    return typeof v.dayKey === 'string' && Array.isArray(v.songIds) ? v : null;
  } catch {
    return null;
  }
}

interface MixShelves {
  daily: SongRow[];
  dailyMessage: string | null;
  notLately: HomeAlbum[];
}

const DAILY_PRESET = PRESETS.find((p) => p.id === 'daily');

/**
 * The daily mixtape is frozen per local day and library scope (parity W13). Candidates and cached ids both pass
 * the scope filter (account, selected library, offline READY downloads). Offline it keeps today's order but lists
 * only downloaded songs; when there is no list for today yet, an offline one is built from downloads and not
 * saved, so the real daily pick is made from the whole library once back online.
 */
async function loadMixShelves(accountId: string, learnFromHistory: boolean, scope: MixScope): Promise<MixShelves> {
  const { key: dayKey } = localDay();
  const storeKey = dailyStoreKey(accountId, scope.musicFolderId);
  const stored = readDaily(storeKey);
  const savedToday = stored?.dayKey === dayKey && stored.songIds.length > 0;
  const input = await loadMixInput(savedToday ? stored.songIds : undefined);
  const inScope = scopeTracks(input.tracks, engineScope(accountId, scope, input.tracks));
  const eligibleIds = new Set(inScope.map((t) => t.id));
  let ids: string[] = [];
  let message: string | null = null;
  if (stored && stored.dayKey === dayKey && stored.songIds.length) {
    ids = stored.songIds;
  } else if (DAILY_PRESET && input.tracks.length) {
    message = emptyScopeMessage(input.tracks.length, inScope.length, scope.offline, MIX_MESSAGES.emptyLibrary);
    if (!message) {
      const outcome = runPreset(DAILY_PRESET, { tracks: inScope, history: input.history, ctx: { learnFromHistory }, accountId });
      ids = outcome.result.songIds;
      message = outcome.message;
      if (ids.length && !scope.offline) kv.setSync(storeKey, JSON.stringify({ dayKey, songIds: ids } satisfies DailyStore));
    }
  }
  // Rediscover lists albums to open, not songs to play, so it keeps the online library scope even offline.
  const browsable = scope.offline ? scopeTracks(input.tracks, engineScope(accountId, { ...scope, offline: false }, input.tracks)) : inScope;
  const rediscover = input.history.length ? notPlayedLately(browsable, input.history) : [];
  const [rows, notLately] = await Promise.all([
    ids.length ? getSongs(ids) : Promise.resolve([]),
    rediscover.length ? getAlbums(rediscover.slice(0, SHELF_SIZE)) : Promise.resolve([]),
  ]);
  const daily = playableDaily(rows, eligibleIds);
  if (!daily.length && rows.length) message = scope.offline ? OFFLINE_DAILY_NOT_SAVED : SCOPE_EMPTY;
  return { daily, dailyMessage: daily.length ? null : message, notLately: notLately.map(fromRow) };
}

export interface HomeData {
  items: HomeFeedItem[];
  /** The local index has no albums yet (first sync not finished, or an empty library). */
  libraryEmpty: boolean;
  /** Album previews are available while the library index is empty. */
  usingServerFallback: boolean;
  loading: boolean;
  reload(): void;
}

export function useHomeData(): HomeData {
  const accountId = useSession((s) => s.account?.id ?? null);
  const personalized = useSettings((s) => s.personalizedMixes);
  const musicFolderId = useSettings((s) => s.musicFolderId);
  const offline = useIsOffline();
  const folderName = useMusicFolderName(musicFolderId);
  // The player's earlier queues are already account-scoped (it republishes them on every account switch).
  const recentSessions = usePlayerStore((s) => s.recentSessions);
  const controlling = useDevices(s => s.remote);
  const queueHead = usePlayerStore((s) => s.queue[0]?.occurrenceId ?? null);
  const queueLength = usePlayerStore((s) => s.queue.length);
  const queueTitle = usePlayerStore((s) => (s.queue.length ? (s.context?.title ?? 'Queue') : null));

  // 'plays': the recently played and most played (rediscover) shelves follow local play bumps.
  const local = useDbQuery(
    ['home', 'shelves', accountId],
    ['albums', 'history', 'songs', 'playlists', 'starred', 'plays'],
    loadLocalShelves,
    { enabled: accountId !== null },
  );
  // Offline, the daily mixtape lists READY downloads only, so it follows READY membership too.
  const mixes = useDbQuery(
    ['home', 'mixes', accountId, personalized, offline, musicFolderId],
    offline ? ['songs', 'starred', 'history', 'downloaded'] : ['songs', 'starred', 'history'],
    () => loadMixShelves(accountId ?? '', personalized, { offline, musicFolderId }),
    { enabled: accountId !== null },
  );

  const libraryEmpty = local.data !== undefined && local.data.albumCount === 0;
  const recent = useShelf('recent', musicFolderId, SHELF_SIZE, libraryEmpty);
  const newest = useShelf('newest', musicFolderId, SHELF_SIZE, libraryEmpty);
  const random = useShelf('random', musicFolderId, SHELF_SIZE, libraryEmpty);

  const items = useMemo<HomeFeedItem[]>(() => {
    const l = local.data;
    const m = mixes.data;
    const presets = PRESETS.filter((p) => p.id !== 'daily' && (personalized || !p.personal));
    return buildHomeItems<HomeAlbum, SongRow, HomePlaylist, MixPreset, QueueSession>({
      trending: l?.trending ?? [],
      recent: recent.value ?? l?.recent ?? [],
      daily: { songs: m?.daily ?? [], message: m?.dailyMessage ?? null, ready: m !== undefined && !libraryEmpty },
      mixes: libraryEmpty ? [] : presets,
      mixesNote: mixScopeLabel({ offline, musicFolderId }, folderName),
      sessions: libraryEmpty || controlling ? [] : recentSessionsShelf(recentSessions, { head: queueHead, length: queueLength, title: queueTitle }),
      newest: newest.value ?? l?.newest ?? [],
      playlists: l?.playlists ?? [],
      rediscover: fillShelf(m?.notLately ?? [], l?.rediscoverServer ?? [], SHELF_SIZE),
      random: random.value ?? l?.random ?? [],
    });
  }, [local.data, mixes.data, recent.value, newest.value, random.value, libraryEmpty, personalized, offline, musicFolderId, folderName, recentSessions, controlling, queueHead, queueLength, queueTitle]);

  return {
    items,
    libraryEmpty,
    usingServerFallback: libraryEmpty && !!(recent.value?.length || newest.value?.length || random.value?.length),
    loading: local.data === undefined && local.loading,
    reload: () => {
      if (!offline) {
        void recent.refresh?.(true);
        void newest.refresh?.(true);
        void random.refresh?.(true);
      }
      local.reload();
      mixes.reload();
    },
  };
}
