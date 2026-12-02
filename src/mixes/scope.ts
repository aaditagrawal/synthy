/** OpenSubsonic folder ids are numeric; cached/imported projections may use their string form. */
export type MusicFolderId = string | number;

/** A captured account/library/download snapshot. READY ids must come from this account. */
export interface MixScope {
  accountId: string;
  musicFolderId?: MusicFolderId | null;
  offline: boolean;
  /** Only durable READY files, never queued, paused, failed or partial transfers. */
  readyIds: ReadonlySet<string>;
}

export interface ScopedTrack {
  id: string;
  accountId?: string;
  musicFolderId?: MusicFolderId | null;
}

/**
 * Filter BEFORE generation and before reading cached daily ids. Unknown origin fails closed.
 * Tag rows with the account/folder of the query that produced them, not the current account after
 * an await. Folder-less catalogs cannot satisfy a selected-folder scope. The READY set is copied
 * so mutations cannot change an in-flight generation. Playback-intent guards remain the caller's job.
 */
export function eligibleForScope(scope: MixScope): (track: ScopedTrack) => boolean {
  const { accountId, musicFolderId, offline } = scope;
  const ready = offline ? new Set(scope.readyIds) : null;
  const knownAccount = accountId.trim() !== '';
  const folder = musicFolderId == null ? null : String(musicFolderId);
  return (track) =>
    knownAccount &&
    track.accountId === accountId &&
    (folder === null || track.musicFolderId != null && String(track.musicFolderId) === folder) &&
    (ready === null || ready.has(track.id));
}
