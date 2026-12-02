// React glue for checked playlist edits (rename, remove, reorder, add, delete) on top of
// playlistEdit.ts (prior-art a.10). Writes never retry. After a confirmed write the verified
// server version is stored in SQLite (savePlaylistLocal / deletePlaylistLocal); when Navidrome
// reports a different version, that version is stored so the screen shows the server's truth.

import { useRef, useState } from 'react';

import { friendlyMessage, isSubsonicError } from '@/api/errors';
import type { Playlist } from '@/api/types';
import { normalizeTimestamp } from '@/db/mappers';
import { deletePlaylistLocal, savePlaylistLocal } from '@/db/repo/playlists';
import { refreshPlaylist } from '@/db/sync';
import type { PlaylistRow } from '@/db/types';
import { getClientOrNull } from '@/state/session';
import { showToast } from '@/state/ui';

import {
  checkedPlaylistDelete,
  checkedPlaylistWrite,
  editSuccessMessage,
  type ErrorClassifier,
  type PlaylistOp,
  type PlaylistRevision,
} from './playlistEdit';

export const errorClassifier: ErrorClassifier = {
  // A dropped connection or timeout may have reached the server: report it as uncertain.
  isUncertain: (e) => isSubsonicError(e) && (e.kind === 'network' || e.timedOut),
  isNotFound: (e) => isSubsonicError(e) && e.kind === 'notFound',
  message: (e) => friendlyMessage(e),
  normalizeChanged: (raw) => normalizeTimestamp(raw) ?? '',
};

/**
 * The revision the screen is showing: local header + every stored occurrence in server order
 * (including entries whose song is not in the local index, which are not rendered).
 */
export function localRevision(row: PlaylistRow, trackIds: readonly string[]): PlaylistRevision {
  return {
    id: row.id,
    name: row.name,
    owner: row.owner,
    readonly: row.readonly,
    changed: row.changedAt,
    trackIds: trackIds.slice(),
  };
}

/** Stores a server version locally; falls back to a full re-read when the write fails. */
async function storeServerVersion(id: string, playlist: Playlist | undefined): Promise<void> {
  try {
    if (playlist && playlist.id === id && Array.isArray(playlist.entry)) await savePlaylistLocal(playlist);
    else await refreshPlaylist(id);
  } catch {
    // The server state is what matters; the local mirror catches up on the next sync.
  }
}

type Client = NonNullable<ReturnType<typeof getClientOrNull>>;
type EditOutcome = { ok: true } | { ok: false; message: string };

// The write bodies live at module scope: try/catch inside the hook would stop the React Compiler from
// compiling it (performance-r1 PERF-05). An unexpected exception becomes the usual failure message.

async function applyWrite(client: Client, row: PlaylistRow, trackIds: readonly string[], op: PlaylistOp): Promise<EditOutcome> {
  try {
    const result = await checkedPlaylistWrite(client, localRevision(row, trackIds), op, errorClassifier);
    if (result.ok) {
      await storeServerVersion(row.id, result.playlist);
      // Each up/down step is a routine save: the moved row is the confirmation (prior-art c.2 "stay quiet").
      if (op.kind !== 'move') showToast({ message: editSuccessMessage(op, result.playlist.name), kind: 'success' });
      return { ok: true };
    }
    if (result.reason === 'changed' || result.reason === 'unconfirmed') await storeServerVersion(row.id, result.playlist);
    return { ok: false, message: result.message };
  } catch (e) {
    return { ok: false, message: friendlyMessage(e) };
  }
}

async function applyDelete(client: Client, row: PlaylistRow, trackIds: readonly string[]): Promise<EditOutcome> {
  try {
    const result = await checkedPlaylistDelete(client, localRevision(row, trackIds), errorClassifier);
    if (result.ok) {
      await deletePlaylistLocal(row.id).catch(() => undefined);
      showToast({ message: `Deleted “${row.name}”`, kind: 'success' });
      return { ok: true };
    }
    if (result.reason === 'changed' || result.reason === 'unconfirmed') await storeServerVersion(row.id, result.playlist);
    return { ok: false, message: result.message };
  } catch (e) {
    return { ok: false, message: friendlyMessage(e) };
  }
}

export interface PlaylistEditor {
  /** The write in flight, or null. */
  pending: PlaylistOp['kind'] | 'delete' | null;
  /** Last failure (also shown as a toast); kept for the rename / add sheets. */
  error: string | null;
  clearError(): void;
  /** Shows a failure for an edit that was refused before anything was sent. */
  report(message: string): void;
  run(op: PlaylistOp): Promise<boolean>;
  remove(): Promise<boolean>;
}

export function usePlaylistEditor(row: PlaylistRow | null | undefined, trackIds: readonly string[]): PlaylistEditor {
  const [pending, setPending] = useState<PlaylistEditor['pending']>(null);
  const [error, setError] = useState<string | null>(null);
  const busy = useRef(false);

  const fail = (message: string) => {
    setError(message);
    showToast({ message, kind: 'error' });
  };

  const run = async (op: PlaylistOp): Promise<boolean> => {
    const client = getClientOrNull();
    if (!row || busy.current) return false;
    if (!client) {
      fail('Sign in to edit playlists. Nothing was sent.');
      return false;
    }
    busy.current = true;
    setPending(op.kind);
    setError(null);
    const outcome = await applyWrite(client, row, trackIds, op);
    busy.current = false;
    setPending(null);
    if (!outcome.ok) fail(outcome.message);
    return outcome.ok;
  };

  const remove = async (): Promise<boolean> => {
    const client = getClientOrNull();
    if (!row || busy.current) return false;
    if (!client) {
      fail('Sign in to delete playlists. Nothing was sent.');
      return false;
    }
    busy.current = true;
    setPending('delete');
    setError(null);
    const outcome = await applyDelete(client, row, trackIds);
    busy.current = false;
    setPending(null);
    if (!outcome.ok) fail(outcome.message);
    return outcome.ok;
  };

  return { pending, error, clearError: () => setError(null), report: fail, run, remove };
}
