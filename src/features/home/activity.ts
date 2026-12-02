/**
 * Pure activity-feed model for the bell / notifications screen. Everything here is derived
 * from real server or local state; nothing is invented (prior-art f.2).
 */

export interface NowPlayingInput {
  songId: string;
  title: string;
  artist?: string;
  albumId?: string;
  coverArt?: string;
  username: string;
  playerName?: string;
  state?: 'starting' | 'playing' | 'paused';
  minutesAgo: number;
}

export interface ScanInput {
  scanning: boolean;
  count: number;
  lastScan?: string;
  error?: string;
}

export interface AlbumInput {
  id: string;
  name: string;
  artist?: string;
  coverArt?: string;
  created?: string;
}

export interface DownloadEventInput {
  songId: string;
  title: string;
  artist?: string;
  status: 'ready' | 'failed';
  error?: string | null;
  /** epoch ms */
  updatedAt: number;
}

export type ActivityItem =
  | {
      kind: 'nowPlaying';
      key: string;
      at: number;
      songId: string;
      albumId?: string;
      title: string;
      artist?: string;
      coverArt?: string;
      device: string;
      paused: boolean;
    }
  | { kind: 'scanning'; key: string; at: number; count: number }
  | { kind: 'scanError'; key: string; at: number; message: string }
  | { kind: 'scanned'; key: string; at: number; count: number }
  | { kind: 'newAlbums'; key: string; at: number; albums: AlbumInput[] }
  | { kind: 'downloadsSaved'; key: string; at: number; count: number; lastTitle: string }
  | { kind: 'downloadFailed'; key: string; at: number; songId: string; title: string; message: string }
  | { kind: 'syncError'; key: string; at: number; message: string };

/** Parse an RFC 3339 timestamp; Go's zero time and garbage map to null. */
export function parseServerTime(value: string | null | undefined): number | null {
  if (!value || value.startsWith('0001-01-01')) return null;
  // Normalize >3 fractional digits so every JS engine parses it identically.
  const normalized = value.replace(/(\.\d{3})\d+/, '$1');
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) ? ms : null;
}

export interface SelfIdentity {
  username: string;
  clientName: string;
  /**
   * Song loaded in this device's player, playing or paused. Navidrome keeps reporting a paused player for a while,
   * so matching only while audible would list this phone as "another device".
   */
  currentSongId: string | null;
}

/**
 * Sessions playing elsewhere. Navidrome reports every player, including this one, so we drop
 * the entry that matches what this device is audibly playing under our own client name.
 * (Two Synthy devices playing the same song at once are indistinguishable from the API.)
 */
export function otherDeviceSessions(entries: NowPlayingInput[], self: SelfIdentity): NowPlayingInput[] {
  let droppedSelf = false;
  return entries.filter((e) => {
    if (e.username !== self.username) return false;
    const looksLikeSelf =
      !droppedSelf &&
      self.currentSongId !== null &&
      e.songId === self.currentSongId &&
      (e.playerName ?? '') === self.clientName;
    if (looksLikeSelf) {
      droppedSelf = true;
      return false;
    }
    return true;
  });
}

export interface ActivityInput {
  now: number;
  nowPlaying: NowPlayingInput[];
  scan: ScanInput | null;
  /** Albums from getAlbumList2('newest'); only those created after `newSince` are reported. */
  newestAlbums: AlbumInput[];
  /** Epoch ms of the user's previous visit to the feed (null on first visit). */
  newSince: number | null;
  downloads: DownloadEventInput[];
  syncError: { message: string; at: number } | null;
}

const MAX_NEW_ALBUMS = 12;
const MAX_FAILED_DOWNLOADS = 5;

export function buildActivity(input: ActivityInput): ActivityItem[] {
  const items: ActivityItem[] = [];

  for (const e of input.nowPlaying) {
    items.push({
      kind: 'nowPlaying',
      key: `np:${e.playerName ?? ''}:${e.songId}`,
      at: input.now - Math.max(0, e.minutesAgo) * 60_000,
      songId: e.songId,
      albumId: e.albumId,
      title: e.title,
      artist: e.artist,
      coverArt: e.coverArt,
      device: e.playerName?.trim().replace(/^(?:beatly|rill)$/i, 'Synthy') || 'Another device',
      paused: e.state === 'paused',
    });
  }

  if (input.scan) {
    const lastScan = parseServerTime(input.scan.lastScan);
    if (input.scan.scanning) {
      items.push({ kind: 'scanning', key: 'scan:running', at: input.now, count: input.scan.count });
    } else if (input.scan.error) {
      items.push({ kind: 'scanError', key: `scan:error:${lastScan ?? 0}`, at: lastScan ?? input.now, message: input.scan.error });
    } else if (lastScan !== null) {
      items.push({ kind: 'scanned', key: `scan:${lastScan}`, at: lastScan, count: input.scan.count });
    }
  }

  if (input.newSince !== null) {
    const fresh = input.newestAlbums
      .map((a) => ({ album: a, at: parseServerTime(a.created) }))
      .filter((x): x is { album: AlbumInput; at: number } => x.at !== null && x.at > (input.newSince ?? 0))
      .sort((a, b) => b.at - a.at);
    if (fresh.length) {
      items.push({
        kind: 'newAlbums',
        key: `new:${fresh[0].album.id}`,
        at: fresh[0].at,
        albums: fresh.slice(0, MAX_NEW_ALBUMS).map((x) => x.album),
      });
    }
  }

  const saved = input.downloads.filter((d) => d.status === 'ready').sort((a, b) => b.updatedAt - a.updatedAt);
  if (saved.length) {
    items.push({
      kind: 'downloadsSaved',
      key: `dl:ready:${saved[0].songId}:${saved[0].updatedAt}`,
      at: saved[0].updatedAt,
      count: saved.length,
      lastTitle: saved[0].title,
    });
  }
  input.downloads
    .filter((d) => d.status === 'failed')
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, MAX_FAILED_DOWNLOADS)
    .forEach((d) =>
      items.push({
        kind: 'downloadFailed',
        key: `dl:failed:${d.songId}`,
        at: d.updatedAt,
        songId: d.songId,
        title: d.title,
        message: d.error?.trim() || 'Download failed.',
      }),
    );

  if (input.syncError) {
    items.push({ kind: 'syncError', key: 'sync:error', at: input.syncError.at, message: input.syncError.message });
  }

  return items.sort((a, b) => b.at - a.at);
}

/** Live sessions are always "news"; everything else counts only when newer than the last visit. */
export function hasUnseenActivity(items: ActivityItem[], lastSeenAt: number | null): boolean {
  return items.some((item) => {
    if (item.kind === 'nowPlaying') return !item.paused;
    if (item.kind === 'scanning') return false;
    return lastSeenAt === null ? item.kind !== 'scanned' : item.at > lastSeenAt;
  });
}

/** "Just now", "5 min ago", "3 h ago", "2 days ago", or a date. */
export function relativeTime(at: number, now: number): string {
  const diff = Math.max(0, now - at);
  const min = Math.floor(diff / 60_000);
  if (min < 1) return 'Just now';
  if (min < 60) return `${min} min ago`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.floor(h / 24);
  if (d < 7) return d === 1 ? 'Yesterday' : `${d} days ago`;
  const date = new Date(at);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}
