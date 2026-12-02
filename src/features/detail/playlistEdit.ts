// Checked playlist writes (prior-art a.10): preflight re-read + revision compare, one write
// with no transparent retry, then a verifying re-read. Pure TS: the client is injected.

import type { Playlist } from '@/api/types';

export const PLAYLIST_MAX_SONGS = 2000;

export const MSG_CHANGED = 'This playlist changed in Navidrome. Refresh it before editing.';
export const MSG_UNCONFIRMED = 'The server did not confirm this edit. Refresh playlists to see the server version.';
export const MSG_UNCERTAIN =
  'Could not confirm the server write. It may have completed. Refresh playlists and check Navidrome before trying again.';
export const MSG_TOO_LARGE = `Playlists are limited to ${PLAYLIST_MAX_SONGS.toLocaleString('en-US')} songs. Nothing was sent.`;
export const MSG_READONLY = 'This playlist is read-only in Navidrome. Nothing was sent.';
export const MSG_READONLY_TRACKS = 'The songs of this playlist are read-only in Navidrome. Nothing was sent.';
export const PLAYLIST_COMMENT_MAX = 1000;

export interface PlaylistRevision {
  id: string;
  name: string;
  owner: string;
  readonly: boolean;
  changed: string;
  trackIds: string[];
}

/** `readonly` is conservative: present and not exactly `false` counts as read-only (prior-art a.10). */
export function isReadonlyFlag(v: unknown): boolean {
  return v !== undefined && v !== null && v !== false;
}

/**
 * Revision of a server playlist. `normalizeChanged` maps the server `changed` timestamp to the form
 * the expected revision uses (local rows store normalized timestamps).
 */
export function revisionOf(p: Playlist, normalizeChanged: (raw: string) => string = (raw) => raw): PlaylistRevision {
  return {
    id: p.id,
    name: p.name,
    owner: p.owner ?? '',
    readonly: isReadonlyFlag(p.readonly),
    changed: normalizeChanged(p.changed ?? ''),
    trackIds: (p.entry ?? []).map((e) => e.id),
  };
}

export function sameRevision(a: PlaylistRevision, b: PlaylistRevision): boolean {
  return (
    a.id === b.id &&
    a.name === b.name &&
    a.owner === b.owner &&
    a.readonly === b.readonly &&
    a.changed === b.changed &&
    sameIds(a.trackIds, b.trackIds)
  );
}

export function sameIds(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * Track edits (add, remove, reorder) need the owner and a playlist that is not read-only (synced
 * m3u / smart .nsp). Unknown owners never get edit rights.
 */
export function canEditPlaylist(p: { owner?: string | null; readonly?: unknown }, username: string | null | undefined): boolean {
  return canEditPlaylistMetadata(p, username) && !isReadonlyFlag(p.readonly);
}

/**
 * Name, comment and public flag belong to the owner even on read-only playlists: Navidrome 0.64.2
 * accepts metadata updates on a synced playlist and refuses only track changes (error 50, verified
 * against the fixture). Parity W09: metadata rights are separate from track rights.
 */
export function canEditPlaylistMetadata(p: { owner?: string | null }, username: string | null | undefined): boolean {
  return !!username && !!p.owner && p.owner === username;
}

/** Smart playlists (.nsp) carry `validUntil`; synced m3u playlists are read-only without it. */
export function playlistBadges(p: { readonly?: unknown; validUntil?: string | null; isPublic?: boolean | null }): string[] {
  const out: string[] = [];
  if (p.validUntil) out.push('Smart');
  else if (isReadonlyFlag(p.readonly)) out.push('Read-only');
  if (p.isPublic) out.push('Public');
  return out;
}

export type PlaylistOp =
  | { kind: 'rename'; name: string }
  | { kind: 'comment'; comment: string }
  | { kind: 'public'; isPublic: boolean }
  | { kind: 'remove'; index: number }
  | { kind: 'add'; songIds: string[] }
  | { kind: 'reorder'; songIds: string[] }
  | { kind: 'move'; from: number; to: number };

export interface PlaylistWriteApi {
  getPlaylist(id: string): Promise<Playlist>;
  updatePlaylist(
    id: string,
    changes: { name?: string; comment?: string; public?: boolean; songIdsToAdd?: string[]; songIndexesToRemove?: number[] },
  ): Promise<unknown>;
  replacePlaylistSongs(id: string, songIds: string[]): Promise<unknown>;
}

export type PlaylistEditResult =
  | { ok: true; playlist: Playlist }
  | { ok: false; reason: 'changed' | 'unconfirmed' | 'uncertain' | 'rejected' | 'invalid'; message: string; playlist?: Playlist };

/** Applies `op` to an ordered id list exactly the way Navidrome will (used for the verification compare). */
export function applyOp(ids: readonly string[], op: PlaylistOp): string[] | null {
  switch (op.kind) {
    case 'rename':
    case 'comment':
    case 'public':
      return ids.slice();
    case 'remove':
      if (!Number.isInteger(op.index) || op.index < 0 || op.index >= ids.length) return null;
      return ids.filter((_, i) => i !== op.index);
    case 'add':
      return [...ids, ...op.songIds];
    case 'reorder':
      return op.songIds.slice();
    case 'move': {
      const { from, to } = op;
      if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || from >= ids.length || to < 0 || to >= ids.length) return null;
      const next = ids.slice();
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
      return next;
    }
  }
}

/** Ops that change the song list (refused on read-only playlists). */
export function isTrackOp(op: PlaylistOp): boolean {
  return op.kind === 'remove' || op.kind === 'add' || op.kind === 'reorder' || op.kind === 'move';
}

/** The comment as the server reports it ('' when absent). */
export function playlistComment(p: Pick<Playlist, 'comment'>): string {
  return p.comment ?? '';
}

/** Navidrome omits `public` when false. */
export function playlistIsPublic(p: Pick<Playlist, 'public'>): boolean {
  return p.public === true;
}

// ---------------------------------------------------------------------------
// Ops from on-screen rows. Rows carry the server occurrence `position`; songs missing from the local
// index are not rendered, so a row's list index can differ from its server index. `trackIds` is the
// full ordered occurrence list (every entry, rendered or not).

export interface OccurrenceRow {
  id: string;
  /** 0-based server index of this occurrence. */
  position: number;
}

/** True when every rendered row still sits at its server position in `trackIds`. */
export function rowsMatchOccurrences(rows: readonly OccurrenceRow[], trackIds: readonly string[]): boolean {
  return rows.every((r) => Number.isInteger(r.position) && trackIds[r.position] === r.id);
}

/** Remove the occurrence the user tapped, or null when the screen no longer matches the list. */
export function removeOpFor(trackIds: readonly string[], row: OccurrenceRow): PlaylistOp | null {
  if (!rowsMatchOccurrences([row], trackIds)) return null;
  return { kind: 'remove', index: row.position };
}

/**
 * Up/down step between two neighbouring rendered rows: `row` takes the place of `neighbour`
 * (above when moving up, below when moving down). Entries that are not rendered keep their order.
 */
export function moveOpFor(trackIds: readonly string[], row: OccurrenceRow, neighbour: OccurrenceRow): PlaylistOp | null {
  if (!rowsMatchOccurrences([row, neighbour], trackIds) || row.position === neighbour.position) return null;
  return { kind: 'move', from: row.position, to: neighbour.position };
}

/** Reorder must be a permutation of the current occurrences (no songs added or lost). */
export function isPermutation(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const counts = new Map<string, number>();
  for (const id of a) counts.set(id, (counts.get(id) ?? 0) + 1);
  for (const id of b) {
    const n = counts.get(id);
    if (!n) return false;
    counts.set(id, n - 1);
  }
  return true;
}

export interface ErrorClassifier {
  /** True when the request may have reached the server (timeouts, dropped connections). */
  isUncertain(e: unknown): boolean;
  message(e: unknown): string;
  /** True when the server says the playlist does not exist (used to confirm a delete). */
  isNotFound?(e: unknown): boolean;
  /** See revisionOf. */
  normalizeChanged?: (raw: string) => string;
}

/**
 * Runs one checked write. `expected` is the revision the UI is showing; if Navidrome's current
 * revision differs, nothing is sent.
 */
export async function checkedPlaylistWrite(
  api: PlaylistWriteApi,
  expected: PlaylistRevision,
  op: PlaylistOp,
  errors: ErrorClassifier,
): Promise<PlaylistEditResult> {
  if (expected.readonly && isTrackOp(op)) return { ok: false, reason: 'invalid', message: MSG_READONLY_TRACKS };

  const target = applyOp(expected.trackIds, op);
  if (!target) return { ok: false, reason: 'invalid', message: MSG_CHANGED };
  if (target.length > PLAYLIST_MAX_SONGS) return { ok: false, reason: 'invalid', message: MSG_TOO_LARGE };
  if (op.kind === 'reorder' && !isPermutation(expected.trackIds, op.songIds)) {
    return { ok: false, reason: 'invalid', message: MSG_CHANGED };
  }
  const targetName = op.kind === 'rename' ? op.name.trim() : expected.name;
  if (op.kind === 'rename' && !targetName) return { ok: false, reason: 'invalid', message: 'Enter a playlist name. Nothing was sent.' };
  const targetComment = op.kind === 'comment' ? op.comment.trim() : null;
  if (targetComment !== null && targetComment.length > PLAYLIST_COMMENT_MAX) {
    return { ok: false, reason: 'invalid', message: `Keep the description under ${PLAYLIST_COMMENT_MAX.toLocaleString('en-US')} characters. Nothing was sent.` };
  }

  // 1. Preflight revision check.
  let current: Playlist;
  try {
    current = await api.getPlaylist(expected.id);
  } catch (e) {
    return { ok: false, reason: 'rejected', message: errors.message(e) };
  }
  const currentRev = revisionOf(current, errors.normalizeChanged);
  if (current.id !== expected.id || !sameRevision(currentRev, expected)) {
    return { ok: false, reason: 'changed', message: MSG_CHANGED, playlist: current };
  }

  // 2. One write, never retried.
  try {
    switch (op.kind) {
      case 'rename':
        await api.updatePlaylist(expected.id, { name: targetName });
        break;
      case 'comment':
        await api.updatePlaylist(expected.id, { comment: targetComment ?? '' });
        break;
      case 'public':
        await api.updatePlaylist(expected.id, { public: op.isPublic });
        break;
      case 'remove':
        await api.updatePlaylist(expected.id, { songIndexesToRemove: [op.index] });
        break;
      case 'add':
        await api.updatePlaylist(expected.id, { songIdsToAdd: op.songIds });
        break;
      case 'reorder':
      case 'move':
        await api.replacePlaylistSongs(expected.id, target);
        break;
    }
  } catch (e) {
    if (errors.isUncertain(e)) return { ok: false, reason: 'uncertain', message: MSG_UNCERTAIN };
    return { ok: false, reason: 'rejected', message: errors.message(e) };
  }

  // 3. Verify.
  let after: Playlist;
  try {
    after = await api.getPlaylist(expected.id);
  } catch {
    return { ok: false, reason: 'unconfirmed', message: MSG_UNCONFIRMED };
  }
  const afterRev = revisionOf(after, errors.normalizeChanged);
  const metaConfirmed =
    (targetComment === null || playlistComment(after).trim() === targetComment) &&
    (op.kind !== 'public' || playlistIsPublic(after) === op.isPublic);
  if (afterRev.name !== targetName || !sameIds(afterRev.trackIds, target) || !metaConfirmed) {
    return { ok: false, reason: 'unconfirmed', message: MSG_UNCONFIRMED, playlist: after };
  }
  return { ok: true, playlist: after };
}

export interface PlaylistDeleteApi {
  getPlaylist(id: string): Promise<Playlist>;
  deletePlaylist(id: string): Promise<unknown>;
}

export type PlaylistDeleteResult =
  | { ok: true }
  | { ok: false; reason: 'changed' | 'unconfirmed' | 'uncertain' | 'rejected' | 'invalid'; message: string; playlist?: Playlist };

/**
 * Deletes a playlist with the same discipline as the edits: preflight revision compare, one
 * request with no retry, then a re-read that must report the playlist as gone.
 */
export async function checkedPlaylistDelete(
  api: PlaylistDeleteApi,
  expected: PlaylistRevision,
  errors: ErrorClassifier,
): Promise<PlaylistDeleteResult> {
  if (expected.readonly) return { ok: false, reason: 'invalid', message: MSG_READONLY };

  let current: Playlist;
  try {
    current = await api.getPlaylist(expected.id);
  } catch (e) {
    // Already gone on the server: nothing to send, the local copy is stale.
    if (errors.isNotFound?.(e)) return { ok: true };
    return { ok: false, reason: 'rejected', message: errors.message(e) };
  }
  if (current.id !== expected.id || !sameRevision(revisionOf(current, errors.normalizeChanged), expected)) {
    return { ok: false, reason: 'changed', message: MSG_CHANGED, playlist: current };
  }

  try {
    await api.deletePlaylist(expected.id);
  } catch (e) {
    if (errors.isUncertain(e)) return { ok: false, reason: 'uncertain', message: MSG_UNCERTAIN };
    return { ok: false, reason: 'rejected', message: errors.message(e) };
  }

  try {
    const after = await api.getPlaylist(expected.id);
    return { ok: false, reason: 'unconfirmed', message: MSG_UNCONFIRMED, playlist: after };
  } catch (e) {
    if (errors.isNotFound?.(e)) return { ok: true };
    return { ok: false, reason: 'unconfirmed', message: MSG_UNCONFIRMED };
  }
}

/** Short confirmation copy for a successful edit (sentence case, no exclamation marks). */
export function editSuccessMessage(op: PlaylistOp, playlistName: string): string {
  switch (op.kind) {
    case 'rename':
      return `Renamed to “${playlistName}”`;
    case 'comment':
      return op.comment.trim() ? 'Description saved' : 'Description removed';
    case 'public':
      return op.isPublic ? `${playlistName} is public` : `${playlistName} is private`;
    case 'remove':
      return `Removed from ${playlistName}`;
    case 'add':
      return op.songIds.length === 1 ? `Added to ${playlistName}` : `Added ${op.songIds.length.toLocaleString('en-US')} songs to ${playlistName}`;
    case 'reorder':
    case 'move':
      return 'Order saved';
  }
}
