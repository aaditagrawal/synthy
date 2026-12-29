// Which action sheet is open. Pure zustand store (no React Native) so it can be driven from
// anywhere: rows call openSongActions(...) and the single <ActionSheetHost/> renders it.

import { create } from 'zustand';

import type { PlayContext } from '@/player/types';

export type HideableAction = 'goAlbum' | 'goArtist';

export interface SongActionContext {
  /** Opened from this playlist (enables "Remove from playlist" when editable). */
  playlistId?: string;
  /** Occurrence index inside that playlist (Navidrome `songIndexToRemove`). */
  playlistIndex?: number;
  /** Opened from this queue slot (enables "Remove from queue"). */
  queueIndex?: number;
  queueOccurrenceId?: string;
  /** Context used by "Start radio" / play actions ("Playing from …"). */
  context?: PlayContext;
  /** Hide navigation that would lead back to the current screen. */
  hide?: HideableAction[];
}

export type ActionTarget =
  | ({ kind: 'song'; id: string } & SongActionContext)
  | { kind: 'album'; id: string }
  | { kind: 'artist'; id: string }
  | { kind: 'playlist'; id: string };

export type ActionView = 'menu' | 'rate' | 'rename' | 'share';

export interface ActionSheetState {
  target: ActionTarget | null;
  view: ActionView;
  /** Increments per open so the host can reset transient state. */
  nonce: number;
  /** Share result shown in the 'share' view. */
  shareUrl: string | null;
  open(target: ActionTarget): void;
  setView(view: ActionView): void;
  setShareUrl(url: string | null): void;
  close(): void;
}

export const useActionSheet = create<ActionSheetState>()((set) => ({
  target: null,
  view: 'menu',
  nonce: 0,
  shareUrl: null,
  open: (target) => set((s) => ({ target, view: 'menu', nonce: s.nonce + 1, shareUrl: null })),
  setView: (view) => set({ view }),
  setShareUrl: (shareUrl) => set({ shareUrl, view: shareUrl ? 'share' : 'menu' }),
  close: () => set({ target: null, view: 'menu', shareUrl: null }),
}));
