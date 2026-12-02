// Pure model for the "Add to playlist" picker (prior-art a.10): which playlists can receive songs,
// how the route param is parsed, and the duplicate warning. No React Native imports (bun-tested).

import { canEditPlaylist, PLAYLIST_MAX_SONGS } from '@/features/detail/playlistEdit';

/** Longest playlist name the picker sends (Navidrome stores names as text; keep them sane). */
export const PLAYLIST_NAME_MAX = 200;

/**
 * `songIds` route param → ordered ids. Accepts the comma-joined form produced by the action
 * runners (and an array, which expo-router yields for repeated params). Order and duplicates are
 * preserved: a playlist added to another playlist keeps its occurrences.
 */
export function parseSongIds(raw: string | string[] | null | undefined): string[] {
  if (raw == null) return [];
  const parts = Array.isArray(raw) ? raw.flatMap((r) => r.split(',')) : raw.split(',');
  return parts.map((p) => p.trim()).filter((p) => p.length > 0);
}

export interface PickablePlaylist {
  id: string;
  name: string;
  owner?: string | null;
  readonly?: unknown;
  songCount: number;
  changedAt?: string | null;
  /** Smart playlists (.nsp) carry an expiry; their contents come from rules, never from appends. */
  validUntil?: string | null;
}

/**
 * Playlists the signed-in user may append to: owned (case-sensitive username match, unknown owner
 * never qualifies), not read-only and not smart (rule-based contents). Most recently
 * changed first, then by name, so the playlist you just edited is at the top.
 */
export function pickablePlaylists<T extends PickablePlaylist>(rows: readonly T[], username: string | null | undefined): T[] {
  return rows
    .filter((p) => canEditPlaylist(p, username) && !p.validUntil)
    .slice()
    .sort((a, b) => {
      const ca = a.changedAt ?? '';
      const cb = b.changedAt ?? '';
      if (ca !== cb) return ca < cb ? 1 : -1;
      return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
    });
}

export interface DuplicateReport {
  /** Distinct song ids being added that already occur in the playlist. */
  duplicates: string[];
  /** Ids (with order and multiplicity) that are new to the playlist. */
  fresh: string[];
}

export function findDuplicates(existing: readonly string[], adding: readonly string[]): DuplicateReport {
  const present = new Set(existing);
  const dup = new Set<string>();
  const fresh: string[] = [];
  for (const id of adding) {
    if (present.has(id)) dup.add(id);
    else fresh.push(id);
  }
  return { duplicates: [...dup], fresh };
}

/** Readable warning for the duplicate dialog, or null when nothing is duplicated. */
export function duplicateMessage(report: DuplicateReport, addingCount: number, playlistName: string): string | null {
  const n = report.duplicates.length;
  if (n === 0) return null;
  if (addingCount === 1) return `This song is already in “${playlistName}”.`;
  if (report.fresh.length === 0) {
    return n === 1 ? `This song is already in “${playlistName}”.` : `All ${addingCount} songs are already in “${playlistName}”.`;
  }
  return n === 1 ? `1 song is already in “${playlistName}”.` : `${n} songs are already in “${playlistName}”.`;
}

/** Validation for the new-playlist name; null when the name can be sent. */
export function playlistNameError(name: string): string | null {
  const t = name.trim();
  if (!t) return 'Enter a playlist name.';
  if (t.length > PLAYLIST_NAME_MAX) return `Keep the name under ${PLAYLIST_NAME_MAX} characters.`;
  return null;
}

/** Whether appending would exceed Navidrome's playlist cap (checked before any write). */
export function exceedsPlaylistLimit(currentCount: number, adding: number): boolean {
  return currentCount + adding > PLAYLIST_MAX_SONGS;
}

export function songCountLabel(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return 'No songs';
  return n === 1 ? '1 song' : `${n.toLocaleString('en-US')} songs`;
}

/** Sheet title for the picker header. */
export function pickerTitle(count: number): string {
  if (count <= 1) return 'Add to playlist';
  return `Add ${count.toLocaleString('en-US')} songs to playlist`;
}
