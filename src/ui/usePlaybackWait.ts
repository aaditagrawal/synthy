import { useEffect, useState } from 'react';

const PLAYBACK_WAIT_MS = 1000;

export function usePlaybackWait(waiting: boolean): boolean {
  const [elapsed, setElapsed] = useState(false);
  if (!waiting && elapsed) setElapsed(false);

  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setElapsed(true), PLAYBACK_WAIT_MS);
    return () => clearTimeout(timer);
  }, [waiting]);

  return waiting && elapsed;
}
