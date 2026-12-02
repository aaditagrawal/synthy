/**
 * Pure: what Home's mixes and daily mixtape may draw from (parity W13). Candidates pass the mixes module's
 * `eligibleForScope` before any generation: they must come from this account and, when a music folder is
 * selected in Settings › Library, from an index synced for that folder; offline, only READY downloads can play,
 * so offline mixes are built from downloaded songs only and never fall back to songs that cannot play.
 * No React Native imports.
 */
import { eligibleForScope, type MixScope as EngineScope, type MusicFolderId } from '@/mixes';
import { SOURCE_DOWNLOADED } from '@/mixes/types';

export interface ScopedTrack {
  id: string;
  accountId?: string;
  musicFolderId?: MusicFolderId | null;
  sources?: readonly string[];
}

export interface MixScope {
  offline: boolean;
  /** Selected music folder (null = every library on the server). */
  musicFolderId: number | null;
}

export const OFFLINE_NO_DOWNLOADS = 'No downloaded songs to mix. Download music, or go online to use mixes.';
export const OFFLINE_DAILY_NOT_SAVED = "None of today's mixtape is downloaded. It plays again when you're back online.";
export const SCOPE_EMPTY = 'Nothing from the selected library is on this device yet. Wait for the sync, or change it in Settings › Library.';

export function isDownloadedTrack(t: ScopedTrack): boolean {
  return t.sources?.includes(SOURCE_DOWNLOADED) === true;
}

/**
 * The engine scope for one generation. READY ids come from the same query snapshot as the tracks (the account's
 * own downloads table), so a download finishing meanwhile cannot change an in-flight mix.
 */
export function engineScope(accountId: string, scope: MixScope, tracks: readonly ScopedTrack[]): EngineScope {
  const readyIds = new Set<string>();
  if (scope.offline) {
    for (const track of tracks) if (isDownloadedTrack(track)) readyIds.add(track.id);
  }
  return {
    accountId,
    musicFolderId: scope.musicFolderId,
    offline: scope.offline,
    readyIds,
  };
}

/** Tracks a mix may use in this scope. Unknown origins are excluded (fail closed). */
export function scopeTracks<T extends ScopedTrack>(tracks: readonly T[], scope: EngineScope): T[] {
  return tracks.filter(eligibleForScope(scope));
}

/** Honest copy when the scope leaves nothing to mix, or null when there are candidates. */
export function emptyScopeMessage(total: number, inScope: number, offline: boolean, emptyLibrary: string): string | null {
  if (inScope > 0) return null;
  if (total === 0) return emptyLibrary;
  return offline ? OFFLINE_NO_DOWNLOADS : SCOPE_EMPTY;
}

/** The daily mixtape is frozen per day *and* per library scope, so switching libraries never shows another's picks. */
export function dailyStoreKey(accountId: string, musicFolderId: number | null): string {
  return musicFolderId === null ? `beatly.daily.${accountId}` : `beatly.daily.${accountId}.folder.${musicFolderId}`;
}

/** Cached daily ids are admitted only while their songs are still in scope (and, offline, playable). */
export function playableDaily<S extends { id: string }>(songs: readonly S[], eligibleIds: ReadonlySet<string>): S[] {
  return songs.filter((s) => eligibleIds.has(s.id));
}

/**
 * Caption under the Mixes header, shown only when the scope is narrower than "everything on the server" so the
 * usual case stays as clean as the board. `folderName` comes from the server's music folder list when known.
 */
export function mixScopeLabel(scope: MixScope, folderName?: string | null): string | null {
  const library = scope.musicFolderId === null ? null : folderName?.trim() ? `“${folderName.trim()}”` : 'your selected library';
  if (scope.offline) return library ? `Offline: downloaded songs from ${library} only.` : 'Offline: mixes use downloaded songs only.';
  return library ? `From ${library}. Change it in Settings › Library.` : null;
}
