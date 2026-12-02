// Free and total device storage for the Downloads summary. Reading them is one cheap native call
// each (no directory walk, unlike useStorageUsage), re-read shortly after saved music changes.
import { useEffect, useState } from 'react';

import { availableBytes, totalDiskBytes } from '@/downloads/storage';

export interface DiskSpace {
  free: number | null;
  total: number | null;
}

function read(): DiskSpace {
  return { free: availableBytes(), total: totalDiskBytes() };
}

const SETTLE_MS = 400;

/** `version` is any value that changes when files are added or removed (e.g. saved bytes). */
export function useDiskSpace(version: number): DiskSpace {
  const [space, setSpace] = useState<DiskSpace>(read);
  useEffect(() => {
    const timer = setTimeout(() => {
      const next = read();
      setSpace((prev) => (prev.free === next.free && prev.total === next.total ? prev : next));
    }, SETTLE_MS);
    return () => clearTimeout(timer);
  }, [version]);
  return space;
}
