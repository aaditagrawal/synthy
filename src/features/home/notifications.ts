/**
 * Notifications (bell) store: an honest activity feed built from server and local state.
 * Server reads: getNowPlaying, getScanStatus, getAlbumList2('newest'). Local: downloads rows and sync errors.
 */
import { create } from 'zustand';

import { friendlyMessage } from '@/api/errors';
import { CLIENT_NAME } from '@/api/urls';
import { db, hasDb } from '@/db/core';
import { useSyncStore } from '@/db/sync';
import { isOfflineNow } from '@/downloads/network';
import { FAILURE_TEXT, isFailureKind } from '@/downloads/policy';
import { usePlayerStore } from '@/player/store';
import { useSession } from '@/state/session';
import { kv } from '@/state/storage';
import { useUi } from '@/state/ui';

import {
  buildActivity,
  hasUnseenActivity,
  otherDeviceSessions,
  type ActivityItem,
  type AlbumInput,
  type DownloadEventInput,
  type NowPlayingInput,
  type ScanInput,
} from './activity';

interface NotificationsState {
  items: ActivityItem[];
  /** True until the first refresh for this account finishes. */
  loading: boolean;
  refreshing: boolean;
  /** Server part failed (feed still shows local items). */
  error: string | null;
  lastSeenAt: number | null;
  hasUnseen: boolean;
  accountId: string | null;
  /** Epoch ms of the last completed refresh (the base for relative times). */
  refreshedAt: number;
}

const INITIAL: NotificationsState = {
  items: [],
  loading: true,
  refreshing: false,
  error: null,
  lastSeenAt: null,
  hasUnseen: false,
  accountId: null,
  refreshedAt: 0,
};

export const useNotifications = create<NotificationsState>(() => ({ ...INITIAL }));

const DOWNLOAD_WINDOW_MS = 7 * 86_400_000;
const seenKey = (accountId: string) => `beatly.notifications.lastSeen.${accountId}`;

function readLastSeen(accountId: string): number | null {
  const raw = kv.getSync(seenKey(accountId));
  const n = raw ? Number(raw) : NaN;
  return Number.isFinite(n) ? n : null;
}

/** Track when the current sync error first appeared so its timestamp is stable across refreshes. */
let syncErrorSeen: { message: string; at: number } | null = null;
function currentSyncError(now: number): { message: string; at: number } | null {
  const sync = useSyncStore.getState();
  if (sync.phase !== 'error' || !sync.error) {
    syncErrorSeen = null;
    return null;
  }
  if (!syncErrorSeen || syncErrorSeen.message !== sync.error) syncErrorSeen = { message: sync.error, at: now };
  return syncErrorSeen;
}

interface DownloadEventRow {
  song_id: string;
  status: string;
  error: string | null;
  updated_at: number | string;
  title: string | null;
  artist: string | null;
}

function toEpochMs(value: number | string): number {
  if (typeof value === 'number') return value < 1e11 ? value * 1000 : value; // tolerate seconds
  const n = Number(value);
  if (Number.isFinite(n)) return toEpochMs(n);
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

async function recentDownloadEvents(now: number): Promise<DownloadEventInput[]> {
  if (!hasDb()) return [];
  const rows = await db().getAllAsync<DownloadEventRow>(
    `SELECT d.song_id, d.status, d.error, d.updated_at, s.title, s.artist
       FROM downloads d LEFT JOIN songs s ON s.id = d.song_id
      WHERE d.status IN ('ready', 'failed')
      ORDER BY d.updated_at DESC
      LIMIT 300`,
  );
  const since = now - DOWNLOAD_WINDOW_MS;
  return rows
    .map((r) => ({
      songId: r.song_id,
      title: r.title ?? 'Unknown song',
      artist: r.artist ?? undefined,
      status: r.status as 'ready' | 'failed',
      // The row stores a failure kind; show the downloads module's actionable copy.
      error: isFailureKind(r.error) ? FAILURE_TEXT[r.error] : null,
      updatedAt: toEpochMs(r.updated_at),
    }))
    .filter((d) => d.updatedAt >= since);
}

let inflight: Promise<void> | null = null;

/**
 * Rebuild the feed. `newSince` defaults to the stored last visit; the notifications screen passes
 * the value captured when it opened so "new albums" stay visible while the user reads them.
 */
export function refreshActivity(opts: { newSince?: number | null } = {}): Promise<void> {
  if (inflight) return inflight;
  const run: Promise<void> = doRefresh(opts).finally(() => {
    if (inflight === run) inflight = null;
  });
  inflight = run;
  return run;
}

async function doRefresh(opts: { newSince?: number | null }): Promise<void> {
  const { account, client } = useSession.getState();
  if (!account || !client) return;

  let state = useNotifications.getState();
  if (state.accountId !== account.id) {
    useNotifications.setState({
      items: [],
      loading: true,
      error: null,
      accountId: account.id,
      lastSeenAt: readLastSeen(account.id),
      hasUnseen: false,
    });
    state = useNotifications.getState();
  }
  useNotifications.setState({ refreshing: true });

  const now = Date.now();
  const newSince = opts.newSince !== undefined ? opts.newSince : state.lastSeenAt;
  let nowPlaying: NowPlayingInput[] = [];
  let scan: ScanInput | null = null;
  let newest: AlbumInput[] = [];
  let error: string | null = null;

  // Offline mode or no connectivity: no requests (review F01); local download/sync events still show.
  if (!isOfflineNow()) {
    const [np, sc, al] = await Promise.allSettled([
      client.getNowPlaying(),
      client.getScanStatus(),
      newSince !== null ? client.getAlbumList2('newest', { size: 30 }) : Promise.resolve([]),
    ]);
    const { current } = usePlayerStore.getState();
    if (np.status === 'fulfilled') {
      nowPlaying = otherDeviceSessions(
        np.value.map((e) => ({
          songId: e.id,
          title: e.title,
          artist: e.displayArtist ?? e.artist,
          albumId: e.albumId,
          coverArt: e.coverArt,
          username: e.username,
          playerName: e.playerName,
          state: e.state,
          minutesAgo: e.minutesAgo,
        })),
        { username: account.username, clientName: CLIENT_NAME, currentSongId: current?.id ?? null },
      );
    }
    if (sc.status === 'fulfilled') scan = sc.value;
    if (al.status === 'fulfilled') {
      newest = al.value.map((a) => ({
        id: a.id,
        name: a.name,
        artist: a.displayArtist ?? a.artist,
        coverArt: a.coverArt,
        created: a.created,
      }));
    }
    const failure = [np, sc, al].find((r) => r.status === 'rejected');
    if (failure && failure.status === 'rejected') error = friendlyMessage(failure.reason);
  } else {
    error = 'You are offline. Showing activity from this device.';
  }

  let downloadEvents: DownloadEventInput[] = [];
  try {
    downloadEvents = await recentDownloadEvents(now);
  } catch {
    // The downloads table may be busy or absent during a migration; the feed stays partial.
  }

  // Abandon results if the account changed while we were waiting.
  if (useSession.getState().account?.id !== account.id) {
    useNotifications.setState({ refreshing: false });
    return;
  }

  const items = buildActivity({
    now,
    nowPlaying,
    scan,
    newestAlbums: newest,
    newSince,
    downloads: downloadEvents,
    syncError: currentSyncError(now),
  });
  const lastSeenAt = useNotifications.getState().lastSeenAt;
  const hasUnseen = hasUnseenActivity(items, lastSeenAt);
  useNotifications.setState({ items, loading: false, refreshing: false, error, hasUnseen, refreshedAt: now });
  useUi.getState().setUnseenActivity(hasUnseen);
}

/** Sign-out: drop the previous account's feed and bell dot (an in-flight refresh discards itself). */
export function resetNotifications(): void {
  syncErrorSeen = null;
  inflight = null; // a pending refresh for the old account discards its own result

  useNotifications.setState({ ...INITIAL });
  useUi.getState().setUnseenActivity(false);
}

/** Called once the notifications feed has loaded and again when the user leaves the screen. */
export function markActivitySeen(at: number = Date.now()): void {
  const accountId = useSession.getState().account?.id;
  if (!accountId) return;
  kv.setSync(seenKey(accountId), String(at));
  const items = useNotifications.getState().items;
  const hasUnseen = hasUnseenActivity(items, at);
  useNotifications.setState({ lastSeenAt: at, hasUnseen });
  useUi.getState().setUnseenActivity(hasUnseen);
}
