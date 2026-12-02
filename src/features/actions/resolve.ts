// Resolves the ordered song ids behind a collection: SQLite first (offline-first), then the
// server when the local index has nothing (e.g. a search3 result that was never synced). In
// Offline mode or without a connection the server is never contacted.

import { albumSongs, artistSongs } from '@/db/repo/songs';
import { playlistSongs } from '@/db/repo/playlists';
import { isOfflineNow } from '@/downloads/network';
import { getClient } from '@/state/session';

export const MSG_OFFLINE_NOT_SAVED = "You're offline, and these songs aren't saved on this device yet.";

/** Throws honest offline copy instead of letting a server fallback run while offline. */
export function assertOnline(message = MSG_OFFLINE_NOT_SAVED): void {
  if (isOfflineNow()) throw new Error(message);
}

export async function albumSongIds(albumId: string): Promise<string[]> {
  const local = await albumSongs(albumId).catch(() => []);
  if (local.length) return local.map((s) => s.id);
  assertOnline();
  const album = await getClient().getAlbum(albumId);
  return album.song.filter((s) => !s.isDir).map((s) => s.id);
}

export async function artistSongIds(artistId: string): Promise<string[]> {
  const local = await artistSongs(artistId).catch(() => []);
  if (local.length) return local.map((s) => s.id);
  assertOnline();
  const client = getClient();
  const artist = await client.getArtist(artistId);
  const albums = artist.album;
  const perAlbum: string[][] = albums.map(() => []);
  // Bounded concurrency (4) for the per-album reads; results keep the server's album order.
  let cursor = 0;
  const workers = Array.from({ length: Math.min(4, albums.length) }, async () => {
    while (cursor < albums.length) {
      const i = cursor++;
      const full = await client.getAlbum(albums[i].id);
      perAlbum[i] = full.song.filter((s) => !s.isDir).map((s) => s.id);
    }
  });
  await Promise.all(workers);
  return perAlbum.flat();
}

/** Playlist occurrences in server order (duplicates kept). */
export async function playlistSongIds(playlistId: string): Promise<string[]> {
  const local = await playlistSongs(playlistId).catch(() => []);
  if (local.length) return local.map((e) => e.id);
  assertOnline();
  const p = await getClient().getPlaylist(playlistId);
  return p.entry.map((s) => s.id);
}
