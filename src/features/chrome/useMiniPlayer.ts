import { usePlayerStore } from '@/player';

/** The bottom chrome shows a mini player: a queue song is loaded or an internet radio station is on. */
export function useHasMiniPlayer(): boolean {
  return usePlayerStore((s) => s.current !== null || s.liveStream !== null);
}
