/**
 * Real cover art for the Welcome collage: artwork files the downloads engine saved on this device
 * for any account (Paths.document/beatly/<accountId>/art). They are local files, so no credentials
 * are needed after sign-out. Returns [] on web or when nothing was ever downloaded.
 */
import { Directory, Paths } from 'expo-file-system';

import { downloadsSupported, scanArt } from '@/downloads/storage';
import { hashString32 } from '@/mixes';

export function findCollageArt(max: number, now: number = Date.now()): string[] {
  if (!downloadsSupported) return [];
  try {
    const root = new Directory(Paths.document, 'beatly');
    if (!root.exists) return [];
    const uris: string[] = [];
    for (const entry of root.list()) {
      if (!(entry instanceof Directory)) continue;
      for (const uri of scanArt(entry.name).values()) uris.push(uri);
      if (uris.length >= 200) break;
    }
    return pickStable(uris, max, Math.floor(now / 86_400_000));
  } catch {
    return [];
  }
}

/** A deterministic, day-stable selection so the collage does not reshuffle on every visit. */
export function pickStable(items: readonly string[], max: number, day: number): string[] {
  return [...items]
    .map((uri) => ({ uri, key: hashString32(`${day}:${uri}`) }))
    .sort((a, b) => a.key - b.key)
    .slice(0, max)
    .map((x) => x.uri);
}
