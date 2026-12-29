import { usePlayerStore } from '@/player';
import { useDevices } from '@/player/outputs';

/** The bottom chrome shows a mini player: a queue song is loaded or an internet radio station is on. */
export function useHasMiniPlayer(): boolean {
  const local = usePlayerStore((s) => s.current !== null || s.liveStream !== null);
  const remote = useDevices(s => s.remote);
  return local || remote;
}
