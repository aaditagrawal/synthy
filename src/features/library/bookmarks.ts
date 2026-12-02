// Pure logic for the Bookmarks screen (parity W17): ordering, labels, resume position and a checked
// delete that re-reads the list to confirm the bookmark is gone. No React Native imports.

import type { Bookmark } from '@/api/types';
import { formatDuration, parseServerDate } from '@/lib/format';

export interface BookmarkItem {
  /** One bookmark per song and user on Navidrome, so the song id is the key. */
  id: string;
  songId: string;
  title: string;
  artist: string;
  coverArt: string;
  positionSec: number;
  durationSec: number;
  comment: string;
  changedAt: number | null;
}

/** Bookmarks with a usable song, most recently saved first. */
export function toBookmarkItems(list: readonly Bookmark[]): BookmarkItem[] {
  const out: BookmarkItem[] = [];
  const seen = new Set<string>();
  for (const b of list) {
    const song = b.entry;
    if (!song?.id || seen.has(song.id)) continue;
    seen.add(song.id);
    out.push({
      id: song.id,
      songId: song.id,
      title: song.title || 'Unknown song',
      artist: song.displayArtist || song.artist || '',
      coverArt: song.coverArt ?? '',
      positionSec: resumePositionSec(b.position, song.duration),
      durationSec: song.duration ?? 0,
      comment: (b.comment ?? '').trim(),
      changedAt: parseServerDate(b.changed) ?? parseServerDate(b.created),
    });
  }
  return out.sort((a, b) => (b.changedAt ?? 0) - (a.changedAt ?? 0) || a.title.localeCompare(b.title));
}

/** Server position (ms) -> seconds to seek to, clamped inside the song. */
export function resumePositionSec(positionMs: number | null | undefined, durationSec?: number | null): number {
  const sec = typeof positionMs === 'number' && Number.isFinite(positionMs) && positionMs > 0 ? positionMs / 1000 : 0;
  if (typeof durationSec === 'number' && durationSec > 0) return Math.min(sec, Math.max(0, durationSec - 1));
  return sec;
}

/** "Artist · 12:34 of 45:00" (or "12:34" when the length is unknown). */
export function bookmarkSubtitle(item: Pick<BookmarkItem, 'artist' | 'positionSec' | 'durationSec'>): string {
  const at = item.durationSec > 0 ? `${formatDuration(item.positionSec)} of ${formatDuration(item.durationSec)}` : formatDuration(item.positionSec);
  return item.artist ? `${item.artist} · ${at}` : at;
}

export interface BookmarkDeleteApi {
  deleteBookmark(songId: string): Promise<unknown>;
  getBookmarks(): Promise<Bookmark[]>;
}

export type BookmarkDeleteResult =
  | { ok: true; bookmarks: Bookmark[] }
  | { ok: false; reason: 'rejected' | 'unconfirmed'; message: string; bookmarks?: Bookmark[] };

export const MSG_BOOKMARK_UNCONFIRMED = 'The server did not confirm this. Refresh to see your bookmarks.';

/** Deletes once (never retried), then re-reads: success only when the bookmark is gone. */
export async function checkedDeleteBookmark(
  api: BookmarkDeleteApi,
  songId: string,
  message: (e: unknown) => string,
): Promise<BookmarkDeleteResult> {
  try {
    await api.deleteBookmark(songId);
  } catch (e) {
    return { ok: false, reason: 'rejected', message: message(e) };
  }
  let after: Bookmark[];
  try {
    after = await api.getBookmarks();
  } catch {
    return { ok: false, reason: 'unconfirmed', message: MSG_BOOKMARK_UNCONFIRMED };
  }
  if (after.some((b) => b.entry?.id === songId)) return { ok: false, reason: 'unconfirmed', message: MSG_BOOKMARK_UNCONFIRMED, bookmarks: after };
  return { ok: true, bookmarks: after };
}
