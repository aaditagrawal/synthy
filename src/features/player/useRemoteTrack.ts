import { useEffect, useEffectEvent, useMemo } from 'react';

import { useSong } from '@/db/hooks';
import { usePlayerStore } from '@/player';
import type { Live } from '@/player/devices';
import { canEditQueue, sharedPlayback, useDevices } from '@/player/outputs';

import { sameOccurrence, trackInfo } from './deviceUi';

/** Recheck a local control after a gesture or animation crosses back to JS. */
export function useLocalTrackGuard() {
  const version = useDevices(s => s.outputVersion);
  const occurrence = usePlayerStore(s => s.queue[s.index]?.occurrenceId);
  const station = usePlayerStore(s => s.liveStream);
  return () => {
    const current = usePlayerStore.getState();
    if (station) return station === current.liveStream;
    return !current.liveStream && canEditQueue(version) && current.queue[current.index]?.occurrenceId === occurrence;
  };
}

/** Resolve just this occurrence against the signed-in library, without loading a local player. */
export function useRemoteTrack() {
  const radio = usePlayerStore(s => !!s.liveStream);
  const state = useDevices(s => !radio && s.remote ? s.live : null);
  const queue = state?.queue;
  const ids = useMemo(() => queue ? queue.split(',') : [], [queue]);
  const id = state ? ids[state.index] : null;
  const local = usePlayerStore(s => id && s.current?.id === id ? s.current : null);
  const resolved = useSong(local ? null : id).data;
  return state ? trackInfo(state, ids, local ?? resolved) : null;
}

/** Interpolate between server reports with the device client's clock. Never advance a paused queue. */
export function useRemoteClock(state: Live | null, report: (positionMs: number) => void) {
  const emit = useEffectEvent(report);
  useEffect(() => {
    if (!state) return;
    const tick = () => {
      const client = sharedPlayback();
      if (client && sameOccurrence(client.live, state)) emit(client.position());
    };
    tick();
    if (!state.playing) return;
    const timer = setInterval(tick, 250);
    return () => clearInterval(timer);
  }, [state]);
}
