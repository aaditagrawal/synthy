// Public surface of the player module (ARCHITECTURE.md §src/player). Pure helpers live in their own files
// (queue.ts, lyricsParse.ts, …) so tests and other pure modules can import them without React Native.

import { controller, type StationInput } from './controller';
import type { Live } from './devices';
import type { RadioSeed } from '../mixes/radio';
import type { PlayContext, RemoteQueueOffer } from './types';

export const player = {
  setDevices: (enabled: boolean) => controller.setDevices(enabled),
  reserveIntent: (): number => controller.reserveIntent(),
  isIntentCurrent: (token: number): boolean => controller.isIntentCurrent(token),
  /** Audio mode, restore the persisted queue (paused), flush the scrobble outbox, check the server queue. */
  init: (): Promise<void> => controller.init(),
  playSongs: (songIds: string[], startIndex?: number, ctx?: PlayContext, opts?: { shuffle?: boolean; startPaused?: boolean }): Promise<void> =>
    controller.playSongs(songIds, startIndex, ctx, opts),
  /** Loads a generated mix in order with shuffle OFF. */
  playMix: (result: { songIds: string[] }, ctx: PlayContext): Promise<void> => controller.playMix(result, ctx),
  /** Uniform Fisher–Yates shuffle starting at the permutation head. */
  shuffleSongs: (songIds: string[], ctx: PlayContext): Promise<void> => controller.shuffleSongs(songIds, ctx),
  /** Successive Play next calls keep the chosen order. Both edits return the number actually added. */
  playNext: (songIds: string[]): number => controller.playNext(songIds),
  addToQueue: (songIds: string[]): number => controller.addToQueue(songIds),
  play: (): void => controller.play(),
  pause: (): void => controller.pause(),
  pauseIndependent: (seen: Live): void => controller.pauseIndependent(seen),
  stop: (): void => controller.stop(),
  resumeQueueSession: (id: string): Promise<void> => controller.resumeQueueSession(id),
  toggle: (): void => controller.toggle(),
  next: (): void => controller.next(),
  /** Restarts the song when past 3 s, otherwise goes to the previous item. */
  previous: (): void => controller.previous(),
  seekTo: (sec: number): Promise<void> => controller.seekTo(sec),
  skipTo: (index: number): void => controller.skipTo(index),
  setShuffle: (on: boolean): void => controller.setShuffle(on),
  cycleRepeat: (): void => controller.cycleRepeat(),
  setRate: (r: number): void => controller.setRate(r),
  removeAt: (index: number): boolean => controller.removeAt(index),
  move: (from: number, to: number): void => controller.move(from, to),
  clearUpcoming: (): void => controller.clearUpcoming(),
  /** Stops playback and empties the queue. */
  clearQueue: (): void => controller.clearQueue(),
  /** Starts the first radio track with shuffle off, then fills its queue in the background. */
  startRadio: (seed: RadioSeed, ctx?: PlayContext): Promise<void> => controller.startRadio(seed, ctx),
  setSleepTimer: (minutes: number | 'endOfTrack' | null): void => controller.setSleepTimer(minutes),
  toggleLikeCurrent: (): Promise<void> => controller.toggleLikeCurrent(),
  /** Server queue newer than ours (sets `usePlayerStore.remoteOffer`), or null. */
  fetchRemoteQueue: (): Promise<RemoteQueueOffer | null> => controller.fetchRemoteQueue(),
  acceptRemoteQueue: (offer: RemoteQueueOffer): void => controller.acceptRemoteQueue(offer),
  dismissRemoteQueue: (): void => controller.dismissRemoteQueue(),
  /** Internet radio: plays an external stream instead of the queue (queue paused and kept). */
  playStream: (station: StationInput): Promise<void> => controller.playStream(station),
  stopStream: (): void => controller.stopStream(),
};

export type { StationInput } from './controller';
export type { RadioSeed } from '../mixes/radio';
export * from './types';
export {
  INITIAL_PLAYER_STATE,
  useAutoplayItems,
  useCurrentSong,
  useDurationSec,
  useIsCurrentOccurrence,
  useIsCurrentSong,
  useIsPlaying,
  usePlayContext,
  usePlaybackQualityInfo,
  usePlayerQueue,
  usePlayerStore,
  usePlayIntent,
  usePositionSec,
  useProgressStore,
  useQueueIndex,
  useRemoteQueueOffer,
  useSleepTimer,
  useRecentQueueSessions,
} from './store';
export type { QueueSession } from './sessions';
export type { PlayerState, ProgressState } from './store';
export { activeLineIndex, defaultDocIndex, lineTimeMs, loadLyrics, peekLyrics, useLyrics, lookupLyricsExternal } from './lyrics';
export type { LyricsDoc, LyricsKind, LyricsLine, ExternalLyricsResult } from './lyrics';
export { sleepRemainingSec } from './sleepTimer';
