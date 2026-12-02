// Player state for React. `usePlayerStore` changes at low frequency (track, queue, modes); position lives in
// `useProgressStore` (~4 Hz) so most components never re-render while a song plays. Components must subscribe
// with selectors that return stored values (never build new arrays/objects inside a selector).

import { create } from 'zustand';

import type { SongRow } from '../db/types';
import { SLEEP_OFF } from './sleepTimer';
import type { QueueSession } from './sessions';
import type {
  LiveStream,
  PlayContext,
  PlaybackQualityInfo,
  QueueItem,
  RemoteQueueOffer,
  RepeatMode,
  SleepTimerState,
} from './types';

export interface PlayerState {
  /** Traversal order (what plays next is `queue[index + 1]`). */
  queue: QueueItem[];
  index: number;
  context: PlayContext | null;
  current: SongRow | null;
  /** Audible right now (not buffering, not paused). */
  isPlaying: boolean;
  /** The user wants playback (playWhenReady); stays true while buffering. */
  playIntent: boolean;
  buffering: boolean;
  /** The queue played to its end; Play restarts it. Never shown as playing. */
  ended: boolean;
  shuffle: boolean;
  repeat: RepeatMode;
  durationSec: number;
  canSeek: boolean;
  error: string | null;
  /** One-time session explanation when direct media verification fails. UI may dismiss it. */
  mediaNotice: string | null;
  /** Suggested continuation shown under Up Next (appended when the queue reaches its end). */
  autoplayItems: QueueItem[];
  autoplayLoading: boolean;
  sleepTimer: SleepTimerState;
  rate: number;
  /** A Like write for the current song is in flight ("Saving…"). */
  likePending: boolean;
  /** Why the last Like write failed (the heart kept its confirmed state). Cleared on the next attempt/track. */
  likeError: string | null;
  /** Facts about the bytes being played (null when nothing is loaded). */
  quality: PlaybackQualityInfo | null;
  /** Internet radio station playing instead of the queue. */
  liveStream: LiveStream | null;
  /** Server-saved queue from another client that is newer than ours ("Continue from …"). */
  remoteOffer: RemoteQueueOffer | null;
  /** init() finished (restored queue, if any, is in place). */
  ready: boolean;
  recentSessions: QueueSession[];
}

export const INITIAL_PLAYER_STATE: PlayerState = {
  queue: [],
  index: -1,
  context: null,
  current: null,
  isPlaying: false,
  playIntent: false,
  buffering: false,
  ended: false,
  shuffle: false,
  repeat: 'off',
  durationSec: 0,
  canSeek: false,
  error: null,
  mediaNotice: null,
  autoplayItems: [],
  autoplayLoading: false,
  sleepTimer: SLEEP_OFF,
  rate: 1,
  likePending: false,
  likeError: null,
  quality: null,
  liveStream: null,
  remoteOffer: null,
  ready: false,
  recentSessions: [],
};

export const usePlayerStore = create<PlayerState>()(() => ({ ...INITIAL_PLAYER_STATE }));

export interface ProgressState {
  positionSec: number;
  /** expo-audio playlists do not report buffered ranges; stays 0 rather than inventing a value. */
  bufferedSec: number;
}

export const useProgressStore = create<ProgressState>()(() => ({ positionSec: 0, bufferedSec: 0 }));

// ---------------------------------------------------------------------------------------------
// Selector hooks

export const useCurrentSong = (): SongRow | null => usePlayerStore((s) => s.current);
export const useIsPlaying = (): boolean => usePlayerStore((s) => s.isPlaying);
export const usePlayIntent = (): boolean => usePlayerStore((s) => s.playIntent);
export const usePlayerQueue = (): QueueItem[] => usePlayerStore((s) => s.queue);
export const useQueueIndex = (): number => usePlayerStore((s) => s.index);
export const usePlayContext = (): PlayContext | null => usePlayerStore((s) => s.context);
export const usePlaybackQualityInfo = (): PlaybackQualityInfo | null => usePlayerStore((s) => s.quality);
export const usePositionSec = (): number => useProgressStore((s) => s.positionSec);
export const useDurationSec = (): number => usePlayerStore((s) => s.durationSec);
export const useAutoplayItems = (): QueueItem[] => usePlayerStore((s) => s.autoplayItems);
export const useSleepTimer = (): SleepTimerState => usePlayerStore((s) => s.sleepTimer);
export const useRecentQueueSessions = (): QueueSession[] => usePlayerStore((s) => s.recentSessions);
export const useRemoteQueueOffer = (): RemoteQueueOffer | null => usePlayerStore((s) => s.remoteOffer);
/** True when the given occurrence is the current one (for row highlighting without re-rendering every row). */
export const useIsCurrentOccurrence = (occurrenceId: string): boolean =>
  usePlayerStore((s) => s.index >= 0 && s.queue[s.index]?.occurrenceId === occurrenceId);
/** True when `songId` is the current song (lists outside the queue highlight by song). */
export const useIsCurrentSong = (songId: string): boolean => usePlayerStore((s) => s.current?.id === songId);
