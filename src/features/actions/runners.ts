// Executes action-sheet items. Every runner reports confirmed outcomes only (toasts after the
// server/player accepted the change) and returns whether the sheet should close.

import * as Clipboard from 'expo-clipboard';
import { router } from 'expo-router';
import { Platform, Share } from 'react-native';

import { friendlyMessage, isSubsonicError } from '@/api/errors';
import { deletePlaylistLocal } from '@/db/repo/playlists';
import { MSG_UNCERTAIN } from '@/features/detail/playlistEdit';
import { downloads } from '@/downloads/manager';
import { isOfflineNow } from '@/downloads/network';
import { reservePlayback } from '@/features/home/playbackIntent';
import { player, usePlayerStore } from '@/player';
import { canEditQueue, useDevices } from '@/player/outputs';
import type { PlayContext } from '@/player/types';
import { refreshPlaylist } from '@/db/sync';
import { getAccount, getClient } from '@/state/session';

import { confirmAction } from './confirm';
import { editsQueue, queuedMessage, type ActionKey } from './items';
import { MSG_OFFLINE_SAVE, toggleLike } from './likes';
import { notify } from './notify';
import { removeFromPlaylist } from './playlistWrites';
import { noteShareOutcome, shareErrorMessage } from './share';
import { albumSongIds, artistSongIds, playlistSongIds } from './resolve';
import { useActionSheet, type SongActionContext } from './store';

export type RunResult = 'close' | 'stay';

export interface SongSubject {
  id: string;
  title: string;
  albumId: string | null;
  artistId: string | null;
  starred: boolean;
}

export interface CollectionSubject {
  kind: 'album' | 'artist' | 'playlist';
  id: string;
  title: string;
  artistId?: string | null;
  starred: boolean;
}

const join = (ids: string[]) => ids.join(',');

export const MSG_OFFLINE_ACTION = "You're offline. This needs a connection to Navidrome.";

/** Actions that read from or write to the server; refused without contacting it while offline (F01). */
const SERVER_ACTIONS: ReadonlySet<ActionKey> = new Set<ActionKey>([
  'addToPlaylist',
  'like',
  'rate',
  'share',
  'removeFromPlaylist',
  'rename',
  'delete',
  'refresh',
]);

function refusedOffline(key: ActionKey): boolean {
  if (!SERVER_ACTIONS.has(key) || !isOfflineNow()) return false;
  notify(key === 'like' || key === 'rate' ? MSG_OFFLINE_SAVE : MSG_OFFLINE_ACTION);
  return true;
}

/**
 * Download, or Retry for a failed/cancelled song. Retry goes through downloads.retry so the
 * rendition the user chose originally (its quality key and file name) is kept (W05).
 */
async function downloadOrRetry(songId: string): Promise<void> {
  const status = downloads.statusOf(songId);
  if (status === 'failed' || status === 'cancelled') {
    downloads.retry(songId);
    notify('Retrying download');
    return;
  }
  await downloads.downloadSongs([songId]);
  notify('Downloading');
}

async function shareIds(ids: string[], description: string): Promise<RunResult> {
  const accountId = getAccount()?.id;
  try {
    const share = await getClient().createShare(ids, description);
    noteShareOutcome(accountId);
    if (!share.url) {
      notify('Navidrome created the share but did not return a link. Find it in the Navidrome web UI.', 'error');
      return 'stay';
    }
    useActionSheet.getState().setShareUrl(share.url);
    return 'stay';
  } catch (e) {
    noteShareOutcome(accountId, e);
    notify(shareErrorMessage(e), 'error');
    return 'stay';
  }
}

/** Deletes an owned playlist after an explicit confirmation; reports the confirmed outcome. */
async function deletePlaylist(c: CollectionSubject, currentPath?: string): Promise<RunResult> {
  const ok = await confirmAction({
    title: `Delete “${c.title}”?`,
    message: 'This removes the playlist from Navidrome for every device. The songs stay in your library.',
    confirm: 'Delete',
    cancel: 'Keep',
    destructive: true,
  });
  if (!ok) return 'stay';
  try {
    await getClient().deletePlaylist(c.id);
  } catch (e) {
    const uncertain = isSubsonicError(e) && (e.kind === 'network' || e.timedOut);
    notify(uncertain ? MSG_UNCERTAIN : `Could not delete the playlist. ${friendlyMessage(e)}`, 'error');
    return 'stay';
  }
  await deletePlaylistLocal(c.id).catch(() => undefined);
  notify(`Deleted “${c.title}”`, 'success');
  if (currentPath === `/playlist/${c.id}` && router.canGoBack()) router.back();
  return 'close';
}

export async function copyLink(url: string): Promise<void> {
  try {
    await Clipboard.setStringAsync(url);
    notify('Link copied');
  } catch {
    notify('Could not copy the link.', 'error');
  }
}

export async function shareLink(url: string, title: string): Promise<void> {
  try {
    // iOS uses `url`; Android only reads `message`.
    await Share.share(Platform.OS === 'ios' ? { url, message: title } : { message: `${title}\n${url}`, title });
  } catch {
    // Dismissed or unavailable: nothing changed.
  }
}

async function removeDownloads(songIds: string[], what: string): Promise<void> {
  const ok = await confirmAction({
    title: 'Remove download?',
    message: `${what} will need a connection to play.`,
    confirm: 'Remove',
    cancel: 'Keep',
    destructive: true,
  });
  if (!ok) return;
  await downloads.remove(songIds);
  notify('Download removed');
}

export async function startSongRadio({ id, title }: Pick<SongSubject, 'id' | 'title'>): Promise<void> {
  try {
    await player.startRadio({ songId: id }, { kind: 'radio', id, title: `${title} radio` });
  } catch (e) {
    notify(`Could not start radio. ${friendlyMessage(e)}`, 'error');
  }
}

export function queueSongs(ids: string[], next: boolean): boolean {
  const added = next ? player.playNext(ids) : player.addToQueue(ids);
  const message = queuedMessage(added, next);
  if (!message) return false;
  notify(message);
  return true;
}

export async function runSongAction(key: ActionKey, s: SongSubject, ctx: SongActionContext): Promise<RunResult> {
  if (refusedOffline(key)) return 'stay';
  if (editsQueue(key) && !canEditQueue()) return 'close';
  switch (key) {
    case 'playNext':
    case 'addToQueue':
      queueSongs([s.id], key === 'playNext');
      return 'close';
    case 'addToPlaylist':
      router.push({ pathname: '/playlist-picker', params: { songIds: s.id } });
      return 'close';
    case 'like':
      void toggleLike('song', s.id, s.starred);
      return 'stay';
    case 'rate':
      useActionSheet.getState().setView('rate');
      return 'stay';
    case 'download':
      await downloadOrRetry(s.id);
      return 'close';
    case 'cancelDownload':
      downloads.cancel(s.id);
      notify('Download cancelled');
      return 'close';
    case 'removeDownload':
      await removeDownloads([s.id], `“${s.title}”`);
      return 'close';
    case 'goAlbum':
      if (s.albumId) router.push({ pathname: '/album/[id]', params: { id: s.albumId } });
      return 'close';
    case 'goArtist':
      if (s.artistId) router.push({ pathname: '/artist/[id]', params: { id: s.artistId } });
      return 'close';
    case 'startRadio':
      await startSongRadio(s);
      return 'close';
    case 'mixFrom':
      router.push({ pathname: '/mixes', params: { seed: s.id } });
      return 'close';
    case 'share':
      return shareIds([s.id], s.title);
    case 'info':
      router.push({ pathname: '/song-info', params: { id: s.id } });
      return 'close';
    case 'removeFromPlaylist': {
      if (!ctx.playlistId) return 'close';
      const res = await removeFromPlaylist(ctx.playlistId, s.id, ctx.playlistIndex);
      notify(res.message, res.ok ? 'success' : 'error');
      return 'close';
    }
    case 'removeFromQueue':
      if (ctx.queueIndex != null) {
        const { queue, index } = usePlayerStore.getState();
        const row = queue[ctx.queueIndex];
        if (row?.songId === s.id && row.occurrenceId === ctx.queueOccurrenceId && ctx.queueIndex !== index &&
            player.removeAt(ctx.queueIndex)) notify('Removed from queue');
      }
      return 'close';
    default:
      return 'close';
  }
}

async function idsFor(c: CollectionSubject): Promise<string[]> {
  if (c.kind === 'album') return albumSongIds(c.id);
  if (c.kind === 'artist') return artistSongIds(c.id);
  return playlistSongIds(c.id);
}

function contextFor(c: CollectionSubject): PlayContext {
  return { kind: c.kind, id: c.id, title: c.title };
}

export async function runCollectionAction(key: ActionKey, c: CollectionSubject, currentPath?: string): Promise<RunResult> {
  if (refusedOffline(key)) return 'stay';
  const version = useDevices.getState().outputVersion;
  if (editsQueue(key) && !canEditQueue(version)) return 'close';
  const needsIds = key === 'play' || key === 'shuffle' || key === 'playNext' || key === 'addToQueue' || key === 'addToPlaylist';
  let ids: string[] = [];
  if (needsIds) {
    // Resolving ids can await the DB or server: a newer playback choice or another account wins (F03).
    const intent = reservePlayback();
    try {
      ids = await idsFor(c);
    } catch (e) {
      intent.release();
      notify(e instanceof Error && e.message.startsWith("You're offline") ? e.message : friendlyMessage(e), 'error');
      return 'stay';
    }
    const stillCurrent = intent.current;
    const sameAccount = intent.accountId !== null && intent.accountId === (getAccount()?.id ?? null);
    intent.release();
    if (!sameAccount || (key !== 'addToPlaylist' && !stillCurrent)) return 'close';
    if (!ids.length) {
      notify('No songs here yet.', 'error');
      return 'stay';
    }
  }
  switch (key) {
    case 'play':
      await player.playSongs(ids, 0, contextFor(c), { shuffle: false });
      return 'close';
    case 'shuffle':
      await player.shuffleSongs(ids, contextFor(c));
      return 'close';
    case 'playNext':
    case 'addToQueue':
      if (canEditQueue(version)) queueSongs(ids, key === 'playNext');
      return 'close';
    case 'addToPlaylist':
      router.push({ pathname: '/playlist-picker', params: { songIds: join(ids) } });
      return 'close';
    case 'like':
      void toggleLike(c.kind, c.id, c.starred);
      return 'stay';
    case 'rate':
      useActionSheet.getState().setView('rate');
      return 'stay';
    case 'download':
      if (c.kind === 'artist') return 'close';
      await downloads.pin(c.kind, c.id);
      notify('Downloading');
      return 'close';
    case 'removeDownload': {
      if (c.kind === 'artist') return 'close';
      const ok = await confirmAction({
        title: 'Remove download?',
        message: `“${c.title}” will need a connection to play.`,
        confirm: 'Remove',
        cancel: 'Keep',
        destructive: true,
      });
      if (ok) {
        await downloads.unpin(c.kind, c.id, true);
        notify('Download removed');
      }
      return 'close';
    }
    case 'goArtist':
      if (c.artistId) router.push({ pathname: '/artist/[id]', params: { id: c.artistId } });
      return 'close';
    case 'startRadio':
      try {
        const seed = c.kind === 'album' ? { albumId: c.id } : { artistId: c.id };
        await player.startRadio(seed, { kind: 'radio', id: c.id, title: `${c.title} radio` });
      } catch (e) {
        notify(`Could not start radio. ${friendlyMessage(e)}`, 'error');
      }
      return 'close';
    case 'share':
      return shareIds([c.id], c.title);
    case 'rename':
      useActionSheet.getState().setView('rename');
      return 'stay';
    case 'delete':
      if (c.kind !== 'playlist') return 'close';
      return deletePlaylist(c, currentPath);
    case 'refresh':
      try {
        await refreshPlaylist(c.id);
        notify('Playlist refreshed');
      } catch (e) {
        notify(friendlyMessage(e), 'error');
      }
      return 'close';
    default:
      return 'close';
  }
}
