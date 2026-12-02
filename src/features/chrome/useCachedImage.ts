import { Image } from 'expo-image';
import { useEffect, useState } from 'react';

/** Cache hits stay valid for the run; misses are re-checked after a minute (the image may have loaded since). */
const MISS_TTL_MS = 60_000;
const hits = new Map<string, string>();
const misses = new Map<string, number>();
let epoch = 0;
export function clearCachedImagePaths(): void { epoch++; hits.clear(); misses.clear(); }

function toFileUri(path: string): string {
  return /^[a-z]+:\/\//i.test(path) ? path : `file://${path}`;
}

/**
 * Offline mode: the file expo-image already has on disk for this credential-free cache key, so cached artwork keeps
 * showing without sending a credentialed request (parity W04). Null when not cached (the caller shows its fallback).
 * Async answers arrive through state (the module cache only seeds the first render for a key).
 */
export function useCachedImagePath(cacheKey: string | null): string | null {
  const [resolved, setResolved] = useState<{ key: string; path: string | null } | null>(null);
  const seeded = cacheKey ? (hits.get(cacheKey) ?? null) : null;

  useEffect(() => {
    if (!cacheKey || hits.has(cacheKey)) return;
    const missAt = misses.get(cacheKey);
    if (missAt !== undefined && Date.now() - missAt < MISS_TTL_MS) return;
    let alive = true;
    const generation = epoch;
    Image.getCachePathAsync(cacheKey).then(
      (path) => {
        if (generation !== epoch) return;
        const uri = path ? toFileUri(path) : null;
        if (uri) hits.set(cacheKey, uri);
        else misses.set(cacheKey, Date.now());
        if (alive) setResolved({ key: cacheKey, path: uri });
      },
      () => {
        if (generation !== epoch) return;
        misses.set(cacheKey, Date.now());
      },
    );
    return () => {
      alive = false;
    };
  }, [cacheKey]);

  if (!cacheKey) return null;
  return resolved?.key === cacheKey ? resolved.path : seeded;
}
