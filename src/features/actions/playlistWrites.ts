// Confirmed Navidrome playlist writes used by the action sheet, the playlist picker and the
// queue screen. Each write is preflighted, sent once (never retried) and verified by a re-read
// (prior-art a.10) via the shared checker in features/detail/playlistEdit.

import { friendlyMessage, isSubsonicError } from '@/api/errors';
import type { Playlist } from '@/api/types';
import { playlistSongs } from '@/db/repo/playlists';
import { refreshPlaylist } from '@/db/sync';
import {
  checkedPlaylistWrite,
  MSG_CHANGED,
  MSG_UNCERTAIN,
  PLAYLIST_MAX_SONGS,
  revisionOf,
  sameIds,
  type ErrorClassifier,
  type PlaylistWriteApi,
} from '@/features/detail/playlistEdit';
import { isOfflineNow } from '@/downloads/network';
import { getClient, getClientOrNull } from '@/state/session';

import { preflightSongIds } from './preflight';

export type WriteResult = { ok: true; playlist: Playlist; message: string } | { ok: false; message: string };

const OFFLINE: WriteResult = { ok: false, message: "You're offline. Playlist changes need a connection. Nothing was sent." };

const errors: ErrorClassifier = {
  // A timeout or dropped connection may have reached the server: report it as uncertain.
  isUncertain: (e) => isSubsonicError(e) && (e.kind === 'network' || e.timedOut),
  message: (e) => friendlyMessage(e),
};

function api(): PlaylistWriteApi {
  const c = getClient();
  return {
    getPlaylist: (id) => c.getPlaylist(id),
    updatePlaylist: (id, changes) => c.updatePlaylist(id, changes),
    replacePlaylistSongs: (id, ids) => c.replacePlaylistSongs(id, ids),
  };
}

async function syncAfter(id: string) {
  try {
    await refreshPlaylist(id);
  } catch {
    // The server write is confirmed; the local mirror catches up on the next sync.
  }
}

/** Appends songs (duplicates allowed, server order kept) and confirms the result. */
export async function addSongsToPlaylist(playlistId: string, songIds: string[], playlistName?: string): Promise<WriteResult> {
  if (isOfflineNow()) return OFFLINE;
  if (!songIds.length) return { ok: false, message: 'No songs to add. Nothing was sent.' };
  let current: Playlist;
  try {
    current = await getClient().getPlaylist(playlistId);
  } catch (e) {
    return { ok: false, message: friendlyMessage(e) };
  }
  const res = await checkedPlaylistWrite(api(), revisionOf(current), { kind: 'add', songIds }, errors);
  if (!res.ok) return { ok: false, message: res.message };
  await syncAfter(playlistId);
  const name = playlistName || res.playlist.name;
  const what = songIds.length === 1 ? 'Added' : `Added ${songIds.length} songs`;
  return { ok: true, playlist: res.playlist, message: `${what} to ${name}` };
}

/**
 * Removes one occurrence. The local copy (what the user saw) must match the server's current
 * order, otherwise nothing is sent. Without an index, the song must occur exactly once.
 */
export async function removeFromPlaylist(playlistId: string, songId: string, index?: number): Promise<WriteResult> {
  if (isOfflineNow()) return OFFLINE;
  let current: Playlist;
  try {
    current = await getClient().getPlaylist(playlistId);
  } catch (e) {
    return { ok: false, message: friendlyMessage(e) };
  }
  const rev = revisionOf(current);
  const local = await playlistSongs(playlistId)
    .then((rows) => rows.map((r) => r.id))
    .catch(() => [] as string[]);
  if (local.length && !sameIds(local, rev.trackIds)) {
    await syncAfter(playlistId);
    return { ok: false, message: MSG_CHANGED };
  }
  let i = index;
  if (i == null || rev.trackIds[i] !== songId) {
    const hits = rev.trackIds.reduce<number[]>((acc, id, k) => (id === songId ? [...acc, k] : acc), []);
    if (hits.length !== 1) {
      return {
        ok: false,
        message: hits.length === 0 ? MSG_CHANGED : 'This song appears more than once. Remove it from the playlist screen. Nothing was sent.',
      };
    }
    i = hits[0];
  }
  const res = await checkedPlaylistWrite(api(), rev, { kind: 'remove', index: i }, errors);
  if (!res.ok) return { ok: false, message: res.message };
  await syncAfter(playlistId);
  return { ok: true, playlist: res.playlist, message: `Removed from ${res.playlist.name}` };
}

/**
 * Creates a playlist with the given occurrences. Every distinct song is first confirmed on the
 * target server (W08); if any is unavailable or the check cannot finish, nothing is sent
 * (prior-art a.10 "Create").
 */
export async function createPlaylistFrom(name: string, songIds: string[]): Promise<WriteResult> {
  const trimmed = name.trim();
  if (!trimmed) return { ok: false, message: 'Enter a playlist name. Nothing was sent.' };
  if (songIds.length > PLAYLIST_MAX_SONGS) {
    return { ok: false, message: `Playlists are limited to ${PLAYLIST_MAX_SONGS.toLocaleString('en-US')} songs. Nothing was sent.` };
  }
  if (isOfflineNow()) return OFFLINE;
  const client = getClient();
  const activeClient = () => {
    if (getClientOrNull() !== client) throw new Error('The signed-in account changed.');
    return client;
  };
  const check = await preflightSongIds(
    {
      getSong: (id) => activeClient().getSong(id).catch((e: unknown) => (isSubsonicError(e) && e.kind === 'notFound' ? null : Promise.reject(e))),
      songPage: (offset, count) =>
        activeClient().search3('', { songCount: count, songOffset: offset, artistCount: 0, albumCount: 0 }).then((r) => r.song),
    },
    songIds,
  );
  if (!check.ok) {
    if ('missing' in check) {
      const n = check.missing.length;
      return {
        ok: false,
        message: `${n === 1 ? 'A song is' : `${n} songs are`} no longer available on this Navidrome account. Nothing was sent.`,
      };
    }
    return { ok: false, message: `Could not check the songs. ${friendlyMessage(check.error)} Nothing was sent.` };
  }
  let created: Playlist & { entry: { id: string }[] };
  try {
    created = await activeClient().createPlaylist(trimmed, songIds);
  } catch (e) {
    if (errors.isUncertain(e)) return { ok: false, message: MSG_UNCERTAIN };
    return { ok: false, message: friendlyMessage(e) };
  }
  // Verify with a re-read: same name and exact ordered occurrences.
  try {
    const after = await activeClient().getPlaylist(created.id);
    if (after.name !== trimmed || !sameIds(after.entry.map((e) => e.id), songIds)) {
      return { ok: false, message: 'The server did not confirm this edit. Refresh playlists to see the server version.' };
    }
    if (getClientOrNull() === client) await syncAfter(created.id);
    return { ok: true, playlist: after, message: `Saved “${trimmed}”` };
  } catch {
    return { ok: false, message: 'The server did not confirm this edit. Refresh playlists to see the server version.' };
  }
}

/** Renames an owned playlist (checked write). */
export async function renamePlaylist(playlistId: string, name: string): Promise<WriteResult> {
  if (isOfflineNow()) return OFFLINE;
  let current: Playlist;
  try {
    current = await getClient().getPlaylist(playlistId);
  } catch (e) {
    return { ok: false, message: friendlyMessage(e) };
  }
  const res = await checkedPlaylistWrite(api(), revisionOf(current), { kind: 'rename', name }, errors);
  if (!res.ok) return { ok: false, message: res.message };
  await syncAfter(playlistId);
  return { ok: true, playlist: res.playlist, message: `Renamed to “${res.playlist.name}”` };
}
