import type { Playlist } from './types';

/** Validate the complete occurrence list before any cache replacement. Duplicates are valid. */
export function completePlaylist(p: Playlist | undefined, id: string): p is Playlist {
  return !!p && p.id === id && !!id && Number.isInteger(p.songCount) && p.songCount >= 0 &&
    (p.entry === undefined ? p.songCount === 0 : Array.isArray(p.entry) && p.entry.length === p.songCount &&
      p.entry.every(s => !!s && typeof s.id === 'string' && s.id.trim().length > 0));
}
