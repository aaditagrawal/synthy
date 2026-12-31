// React hooks over the download stores. Selectors return primitives (or stable row objects) so a
// progress tick or another song's change never re-renders unrelated rows.
import { useEffect, useMemo, useState } from 'react';

import type { TableName } from '@/db/core';
import { useDbQuery } from '@/db/hooks';

import {
  downloads,
  useDownloadProgress,
  useDownloadsStore,
  useDownloadSummary,
  type DownloadRow,
} from './manager';
import {
  collectionState,
  FAILURE_SHORT,
  FAILURE_TEXT,
  normalizePinId,
  pinKey,
  rowLabel,
  type DownloadStatus,
  type FailureKind,
  type PinKind,
} from './policy';
import { collectionSongIds } from './rows';
import { availableBytes, storageUsage, totalDiskBytes, type StorageUsage } from './storage';

const NO_IDS: readonly string[] = [];

export function useDownloadState(songId: string | null | undefined): { status: DownloadStatus | null; progress: number } {
  const status = useDownloadsStore((s) => (songId ? (s.entries[songId]?.status ?? null) : null));
  const progress = useDownloadProgress((s) =>
    !songId || status !== 'downloading' ? (status === 'ready' ? 1 : 0) : (s.progress[songId] ?? 0),
  );
  return { status, progress };
}

/** True only for a durable READY file (never for a queued or in-flight transfer). */
export function useIsDownloaded(songId: string | null | undefined): boolean {
  return useDownloadsStore((s) => (songId ? s.entries[songId]?.status === 'ready' : false));
}

export interface DownloadDetail {
  status: DownloadStatus | null;
  progress: number;
  /** Readable state from the observed gate ("Saved", "Waiting for Wi-Fi", "Retrying", "Up next", …). */
  label: string | null;
  error: FailureKind | null;
  /** Actionable failure text, when the row failed. */
  errorText: string | null;
  /** Short badge word for compact rows ("Not on server", "Sign-in needed"). */
  errorShort: string | null;
  canCancel: boolean;
  canRetry: boolean;
}

export function useDownloadDetail(songId: string | null | undefined): DownloadDetail {
  const row = useDownloadsStore((s) => (songId ? s.entries[songId] : undefined));
  const { progress } = useDownloadState(songId);
  const gate = useDownloadSummary((s) => s.gate);
  const anyActive = useDownloadSummary((s) => s.activeCount > 0);
  const observedAt = useDownloadSummary((s) => s.observedAt);
  if (!row) {
    return { status: null, progress: 0, label: null, error: null, errorText: null, errorShort: null, canCancel: false, canRetry: false };
  }
  const failed = row.status === 'failed';
  const error = failed ? (row.error ?? 'interrupted') : null;
  return {
    status: row.status,
    progress,
    label: rowLabel(row, gate, observedAt, anyActive),
    error,
    errorText: error ? FAILURE_TEXT[error] : null,
    errorShort: error ? FAILURE_SHORT[error] : null,
    canCancel: row.status === 'queued' || row.status === 'downloading' || row.status === 'paused',
    canRetry: failed || row.status === 'cancelled' || (row.status === 'queued' && row.retryAt !== null),
  };
}

export function useIsPinned(kind: PinKind, id: string | null | undefined): boolean {
  const key = id || kind === 'liked' ? pinKey(kind, id ?? '') : null;
  return useDownloadsStore((s) => (key ? s.pins[key] === true : false));
}

function tablesFor(kind: PinKind): TableName[] {
  if (kind === 'album') return ['songs'];
  if (kind === 'playlist') return ['playlist_entries'];
  return ['songs', 'starred'];
}

/** Song ids of a collection from the local library, reloaded when the library changes. */
function useCollectionMembers(kind: PinKind, id: string | null | undefined): readonly string[] {
  const accountId = useDownloadsStore((s) => s.accountId);
  const refId = id || kind === 'liked' ? normalizePinId(kind, id ?? '') : null;
  const query = useDbQuery(['downloadCollection', accountId, kind, refId], tablesFor(kind),
    () => accountId && refId ? collectionSongIds(accountId, kind, refId) : Promise.resolve(NO_IDS),
    { enabled: !!accountId && refId !== null });
  return query.data ?? NO_IDS;
}

export interface CollectionDownloadState {
  pinned: boolean;
  /** Distinct songs of the collection with a READY file. */
  ready: number;
  /** Distinct songs in the collection (from the local library). */
  total: number;
  /** Some songs of the collection are queued, transferring or paused. */
  downloading: boolean;
}

export function useCollectionDownloadState(kind: PinKind, id: string | null | undefined): CollectionDownloadState {
  const pinned = useIsPinned(kind, id);
  const members = useCollectionMembers(kind, id);
  const distinct = useMemo(() => new Set(members), [members]);
  // One packed number keeps the selector's result a primitive: ready * 2 + (downloading ? 1 : 0).
  const packed = useDownloadsStore((s) => {
    const c = collectionState(distinct, (songId) => s.entries[songId]?.status ?? null, false);
    return c.ready * 2 + (c.downloading ? 1 : 0);
  });
  return { pinned, ready: Math.floor(packed / 2), total: distinct.size, downloading: packed % 2 === 1 };
}

/** Every download row in enqueue order (for the Downloads screen). */
export function useDownloadEntries(): readonly DownloadRow[] {
  const entries = useDownloadsStore((s) => s.entries);
  return useMemo(() => Object.values(entries), [entries]);
}

/**
 * On-disk usage for the Storage settings section. Saved music is the engine's tracked READY bytes
 * (updated live); the artwork and image-cache folders are walked once when the screen mounts, since a
 * directory size walks every file on the JS thread. Free space is re-read when saved music changes.
 */
export function useStorageUsage(): StorageUsage | null {
  const accountId = useDownloadsStore((s) => s.accountId);
  const readyBytes = useDownloadSummary((s) => s.readyBytes);
  const [walked, setWalked] = useState<{ accountId: string; usage: StorageUsage } | null>(null);
  const [disk, setDisk] = useState<{ freeBytes: number | null; totalBytes: number | null } | null>(null);
  useEffect(() => {
    if (!accountId) return;
    // Measure after the frame that mounted the screen.
    const timer = setTimeout(() => setWalked({ accountId, usage: storageUsage(accountId, { musicBytes: 0 }) }), 0);
    return () => clearTimeout(timer);
  }, [accountId]);
  useEffect(() => {
    if (!accountId) return;
    const timer = setTimeout(() => {
      const freeBytes = availableBytes();
      const totalBytes = totalDiskBytes();
      setDisk((prev) => (prev?.freeBytes === freeBytes && prev.totalBytes === totalBytes ? prev : { freeBytes, totalBytes }));
    }, 0);
    return () => clearTimeout(timer);
  }, [accountId, readyBytes]);
  return useMemo(() => {
    if (!accountId || walked?.accountId !== accountId) return null;
    return { ...walked.usage, ...(disk ?? {}), musicBytes: readyBytes };
  }, [accountId, walked, disk, readyBytes]);
}

// `version` is an explicit argument so memoization (React Compiler) re-runs the lookup when art changes.
function localArt(coverArtId: string | null | undefined, version: number): string | null {
  return version >= 0 ? downloads.localArtFor(coverArtId) : null;
}

/** Saved offline artwork for a coverArt id (file:// URI), re-rendering when it is saved or removed. */
export function useLocalArt(coverArtId: string | null | undefined): string | null {
  const version = useDownloadsStore((s) => s.artVersion);
  return localArt(coverArtId, version);
}
