// Cross-feature action sheets (ARCHITECTURE.md "Cross-feature hosts"). Rows anywhere call these;
// the single <ActionSheetHost/> mounted by the root layout renders the sheet.

import type { PlayContext } from '@/player/types';

import { useActionSheet, type HideableAction } from './store';

export { ActionSheetHost } from './ActionSheetHost';
export { toggleLike, rate, useLiked, useLikePending, useRating } from './likes';
export { addSongsToPlaylist, createPlaylistFrom, removeFromPlaylist, renamePlaylist } from './playlistWrites';
export type { ActionTarget, SongActionContext } from './store';

export function openSongActions(
  songId: string,
  ctx?: { playlistId?: string; playlistIndex?: number; queueIndex?: number; context?: PlayContext; hide?: HideableAction[] },
): void {
  useActionSheet.getState().open({ kind: 'song', id: songId, ...ctx });
}

export function openAlbumActions(albumId: string): void {
  useActionSheet.getState().open({ kind: 'album', id: albumId });
}

export function openArtistActions(artistId: string): void {
  useActionSheet.getState().open({ kind: 'artist', id: artistId });
}

export function openPlaylistActions(playlistId: string): void {
  useActionSheet.getState().open({ kind: 'playlist', id: playlistId });
}

export function closeActions(): void {
  useActionSheet.getState().close();
}
