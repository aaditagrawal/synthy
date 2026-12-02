// Internet radio playback: a thin delegate over the player module's live-stream path
// (`player.playStream` / `player.stopStream`). The player pauses and keeps the queue, owns the lock
// screen, never scrobbles or persists the station, and publishes `liveStream` in its store; this file
// only adapts a Navidrome station and derives per-station status from confirmed player state.

import type { InternetRadioStation } from '@/api/types';
import { player, usePlayerStore, type LiveStream } from '@/player';

import { RADIO_COPY, isPlayableStreamUrl, normalizeHomepage, radioStatus, stationPressAction, type RadioStatus, type StationPress } from './radio';

export { isPlayableStreamUrl, type RadioStatus };

/**
 * The station last handed to the player. The player's `liveStream` carries no stream address, so this is
 * what "Try again" restarts when the station is no longer in the visible list.
 */
let lastStarted: InternetRadioStation | null = null;

/** Starts `station` in place of the queue. Rejects with user-facing copy when it cannot start. */
export async function playStation(station: InternetRadioStation): Promise<void> {
  if (!isPlayableStreamUrl(station.streamUrl)) throw new Error(RADIO_COPY.noStream);
  lastStarted = station;
  const homePageUrl = normalizeHomepage(station.homePageUrl);
  await player.playStream(
    homePageUrl
      ? { id: station.id, name: station.name, streamUrl: station.streamUrl.trim(), homePageUrl }
      : { id: station.id, name: station.name, streamUrl: station.streamUrl.trim() },
  );
}

/** Pause / resume the live station (no-op when nothing live is loaded). */
export function toggleStation(): void {
  if (usePlayerStore.getState().liveStream) player.toggle();
}

/** Stops the station; the paused queue stays as it was. */
export function stopStation(): void {
  player.stopStream();
}

/** The station playing instead of the queue, if any. */
export function useLiveStation(): LiveStream | null {
  return usePlayerStore((s) => s.liveStream);
}

/** Status of one station (or of the live one when `stationId` is omitted). Returns a primitive, so rows re-render only on change. */
export function useRadioStatus(stationId?: string): RadioStatus {
  return usePlayerStore((s) => radioStatus(s, stationId));
}

/** The player's error text while a station is live (null otherwise). */
export function useRadioError(): string | null {
  return usePlayerStore((s) => (s.liveStream ? s.error : null));
}

/** The station data behind the live stream: the fresh list entry when present, else what was started. */
export function liveStationSource(list: readonly InternetRadioStation[] | null): InternetRadioStation | null {
  const id = usePlayerStore.getState().liveStream?.id;
  if (!id) return null;
  return list?.find((s) => s.id === id) ?? (lastStarted?.id === id ? lastStarted : null);
}

/** Id of the live station right now (non-reactive; for press handlers). */
export function liveStationId(): string | null {
  return usePlayerStore.getState().liveStream?.id ?? null;
}

/**
 * Tap on a station row: pause/resume the live one, otherwise (re)start it. Resolves with what happened;
 * rejects with user-facing copy when the stream cannot start.
 */
export async function pressStation(station: InternetRadioStation, offline: boolean): Promise<StationPress> {
  const action = stationPressAction(usePlayerStore.getState(), station, offline);
  if (action === 'toggle') player.toggle();
  else if (action === 'play') await playStation(station);
  return action;
}
