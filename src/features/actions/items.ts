// Pure builders for the Synthy action sheets. The glue (ActionSheetHost) maps keys to icons
// and runners; this file decides *which* actions are offered and how they are labelled.

import { canEditPlaylist } from '@/features/detail/playlistEdit';

export type ActionKey =
  | 'play'
  | 'shuffle'
  | 'playNext'
  | 'addToQueue'
  | 'addToPlaylist'
  | 'like'
  | 'rate'
  | 'download'
  | 'removeDownload'
  | 'cancelDownload'
  | 'goAlbum'
  | 'goArtist'
  | 'startRadio'
  | 'mixFrom'
  | 'share'
  | 'info'
  | 'removeFromPlaylist'
  | 'removeFromQueue'
  | 'rename'
  | 'delete'
  | 'refresh';

export interface ActionItem {
  key: ActionKey;
  label: string;
  /** Secondary text, e.g. "Saving…" or why an action is unavailable. */
  hint?: string;
  destructive?: boolean;
  disabled?: boolean;
  /** Toggle actions render a filled icon when active (e.g. liked). */
  active?: boolean;
}

export function editsQueue(key: ActionKey) {
  return key === 'playNext' || key === 'addToQueue' || key === 'removeFromQueue';
}

export function actionsForPlayer(items: ActionItem[], remote: boolean): ActionItem[] {
  return remote ? items.map(item => editsQueue(item.key) ? { ...item, disabled: true, hint: 'Shared queue' } : item) : items;
}

export function queuedMessage(count: number, next: boolean) {
  if (!Number.isInteger(count) || count <= 0) return null;
  if (next) return count === 1 ? 'Playing next' : `${count} songs playing next`;
  return count === 1 ? 'Added to queue' : `Added ${count} songs to queue`;
}

export type DownloadStatusLike = 'queued' | 'downloading' | 'ready' | 'failed' | 'cancelled' | 'paused' | null;

export interface SongActionState {
  starred: boolean;
  likePending: boolean;
  rating: number;
  download: DownloadStatusLike;
  hasAlbum: boolean;
  hasArtist: boolean;
  /** Present when opened from a playlist the user can edit. */
  playlistEditable: boolean;
  /** Present when opened from a queue row. */
  queueIndex?: number;
  /** The row is the song currently playing (queue removal of the current item is not offered). */
  isCurrent: boolean;
  online: boolean;
  shareEnabled: boolean;
  /** The server answered that sharing is turned off: Share stays visible but disabled, with why. */
  shareOff?: boolean;
  /** Hide "Go to album" when already on that album screen etc. */
  hideGoAlbum?: boolean;
  hideGoArtist?: boolean;
}

function downloadItem(s: { download: DownloadStatusLike; online: boolean }): ActionItem {
  switch (s.download) {
    case 'ready':
      return { key: 'removeDownload', label: 'Remove download', destructive: true };
    case 'queued':
    case 'downloading':
    case 'paused':
      return { key: 'cancelDownload', label: 'Cancel download', hint: s.download === 'downloading' ? 'Downloading' : 'Waiting' };
    case 'failed':
      return { key: 'download', label: 'Retry download', hint: 'Download failed', disabled: !s.online };
    default:
      return { key: 'download', label: 'Download', disabled: !s.online, hint: s.online ? undefined : 'Offline' };
  }
}

const offlineHint = (online: boolean) => (online ? undefined : 'Needs a connection');

/** Radio falls back to matching downloaded songs when offline (player.startRadio), so it stays available. */
function radioItem(s: { online: boolean }, disabled = false): ActionItem {
  return { key: 'startRadio', label: 'Start radio', disabled, hint: s.online ? undefined : 'From downloads' };
}

function likeItem(s: { starred: boolean; likePending: boolean; online: boolean }, on = 'Unlike', off = 'Like'): ActionItem {
  return {
    key: 'like',
    label: s.starred ? on : off,
    active: s.starred,
    disabled: s.likePending || !s.online,
    hint: s.likePending ? 'Saving…' : offlineHint(s.online),
  };
}

function rateItem(s: { rating: number; online: boolean }): ActionItem {
  return { key: 'rate', label: s.rating > 0 ? `Rated ${s.rating} of 5` : 'Rate', disabled: !s.online, hint: offlineHint(s.online) };
}

/** Share row: hidden when not offered, disabled with a reason when the server turned sharing off. */
function shareItem(s: { shareEnabled: boolean; shareOff?: boolean; online: boolean }, extraDisabled = false): ActionItem | null {
  if (!s.shareEnabled) return null;
  if (s.shareOff) return { key: 'share', label: 'Share', disabled: true, hint: 'Off on this server' };
  return { key: 'share', label: 'Share', disabled: !s.online || extraDisabled, hint: offlineHint(s.online) };
}

function pushIf(items: ActionItem[], item: ActionItem | null) {
  if (item) items.push(item);
}

export function songActionItems(s: SongActionState): ActionItem[] {
  const items: ActionItem[] = [];
  if (!s.isCurrent) items.push({ key: 'playNext', label: 'Play next' });
  items.push({ key: 'addToQueue', label: 'Add to queue' });
  items.push({ key: 'addToPlaylist', label: 'Add to playlist', disabled: !s.online, hint: offlineHint(s.online) });
  items.push(likeItem(s));
  items.push(rateItem(s));
  items.push(downloadItem(s));
  if (s.hasAlbum && !s.hideGoAlbum) items.push({ key: 'goAlbum', label: 'Go to album' });
  if (s.hasArtist && !s.hideGoArtist) items.push({ key: 'goArtist', label: 'Go to artist' });
  items.push(radioItem(s));
  items.push({ key: 'mixFrom', label: 'Mix from this song' });
  pushIf(items, shareItem(s));
  items.push({ key: 'info', label: 'Song info' });
  if (s.playlistEditable) items.push({ key: 'removeFromPlaylist', label: 'Remove from playlist', destructive: true, disabled: !s.online });
  if (s.queueIndex != null && !s.isCurrent) items.push({ key: 'removeFromQueue', label: 'Remove from queue', destructive: true });
  return items;
}

export interface CollectionActionState {
  starred: boolean;
  likePending: boolean;
  rating: number;
  pinned: boolean;
  downloading: boolean;
  online: boolean;
  shareEnabled: boolean;
  shareOff?: boolean;
  empty: boolean;
}

function collectionDownload(s: CollectionActionState): ActionItem {
  if (s.pinned) return { key: 'removeDownload', label: 'Remove download', destructive: true, hint: s.downloading ? 'Downloading' : undefined };
  return { key: 'download', label: 'Download', disabled: !s.online || s.empty, hint: offlineHint(s.online) };
}

export function albumActionItems(s: CollectionActionState & { hasArtist: boolean }): ActionItem[] {
  const items: ActionItem[] = [
    { key: 'play', label: 'Play', disabled: s.empty },
    { key: 'shuffle', label: 'Shuffle', disabled: s.empty },
    { key: 'playNext', label: 'Play next', disabled: s.empty },
    { key: 'addToQueue', label: 'Add to queue', disabled: s.empty },
    { key: 'addToPlaylist', label: 'Add to playlist', disabled: s.empty || !s.online, hint: offlineHint(s.online) },
    likeItem(s),
    rateItem(s),
    collectionDownload(s),
  ];
  if (s.hasArtist) items.push({ key: 'goArtist', label: 'Go to artist' });
  items.push(radioItem(s, s.empty));
  pushIf(items, shareItem(s));
  return items;
}

export function artistActionItems(s: Omit<CollectionActionState, 'pinned' | 'downloading'>): ActionItem[] {
  return [
    { key: 'play', label: 'Play', disabled: s.empty },
    { key: 'shuffle', label: 'Shuffle', disabled: s.empty },
    { key: 'playNext', label: 'Play next', disabled: s.empty },
    { key: 'addToQueue', label: 'Add to queue', disabled: s.empty },
    { key: 'addToPlaylist', label: 'Add to playlist', disabled: s.empty || !s.online, hint: offlineHint(s.online) },
    radioItem(s),
    likeItem(s, 'Unfollow', 'Follow'),
    rateItem(s),
  ];
}

/**
 * Playlist menu. Like/Rate are confirmed server writes; OpenSubsonic has no playlist star/rating
 * readback, so the shown state is this account's own confirmed writes (W09).
 */
export function playlistActionItems(s: CollectionActionState & { editable: boolean }): ActionItem[] {
  const items: ActionItem[] = [
    { key: 'play', label: 'Play', disabled: s.empty },
    { key: 'shuffle', label: 'Shuffle', disabled: s.empty },
    { key: 'playNext', label: 'Play next', disabled: s.empty },
    { key: 'addToQueue', label: 'Add to queue', disabled: s.empty },
    { key: 'addToPlaylist', label: 'Add to another playlist', disabled: s.empty || !s.online, hint: offlineHint(s.online) },
    likeItem(s),
    rateItem(s),
    collectionDownload(s),
  ];
  if (s.editable) items.push({ key: 'rename', label: 'Rename', disabled: !s.online, hint: offlineHint(s.online) });
  items.push({ key: 'refresh', label: 'Refresh from server', disabled: !s.online, hint: offlineHint(s.online) });
  pushIf(items, shareItem(s, s.empty));
  if (s.editable) items.push({ key: 'delete', label: 'Delete playlist', destructive: true, disabled: !s.online, hint: offlineHint(s.online) });
  return items;
}

/**
 * Editable means the signed-in user owns it and the server did not mark it read-only.
 * Delegates to the app-wide rule in features/detail/playlistEdit (prior-art a.10: unknown owner
 * never gets edit rights; `readonly` counts when present and not exactly false).
 */
export function isPlaylistEditable(
  p: { owner?: string | null; readonly?: boolean | null } | null | undefined,
  username: string | null | undefined,
): boolean {
  return !!p && canEditPlaylist(p, username);
}

/** Clamp a star rating to the Subsonic range (server does not validate; opensubsonic §0 rule 11). */
export function clampRating(r: number): number {
  if (!Number.isFinite(r)) return 0;
  return Math.max(0, Math.min(5, Math.round(r)));
}
