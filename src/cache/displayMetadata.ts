import { useEffect, useMemo, useSyncExternalStore } from 'react';
import type { ResponseObject, SubsonicClient } from '../api/client';
import type { MusicFolder } from '../api/types';
import { useIsOffline } from '../downloads/network';
import { useSession } from '../state/session';
import { useSettings } from '../state/settings';
import { kv } from '../state/storage';
import { DisplayRead } from './displayRead';

export interface ShelfAlbum { id: string; name: string; artist: string; coverArt: string; year: number | null }
type Shelf = 'recent' | 'newest' | 'random';
const key = (account: string, slot: string) => `synthy.display.v1.${account}.${slot}`;
const shelves = new Map<string, DisplayRead<ShelfAlbum[]>>();
let folders: DisplayRead<MusicFolder[]> | null = null;
// A client change can also mean that the same account received new credentials.
function clearShelves() {
  for (const entry of shelves.values()) entry.clear();
  shelves.clear();
}
useSession.subscribe((next, previous) => {
  if (next.client === previous.client) return;
  folders?.clear();
  folders = null;
  clearShelves();
});
useSettings.subscribe((next, previous) => {
  if (next.musicFolderId !== previous.musicFolderId) clearShelves();
});

export function invalidateDisplayMetadata(account: string) {
  for (const slot of ['folders', 'recent', 'newest', 'random']) kv.removeSync(key(account, slot));
  kv.removeSync(`beatly.musicFolders.${account}`);
  // Mounted subscribers retain their instance and can refresh it again.
  if (useSession.getState().account?.id === account) {
    folders?.clear();
    for (const entry of shelves.values()) entry.clear();
  }
}
export async function refreshDisplayMetadata(signal: AbortSignal) {
  const entries = [...(folders ? [folders] : []), ...shelves.values()];
  const cancel = () => { for (const entry of entries) entry.cancel(); };
  if (signal.aborted) return;
  signal.addEventListener('abort', cancel, { once: true });
  try {
    await Promise.all(entries.map(entry => entry.refresh(true)));
    const error = entries.map(entry => entry.snapshot().error).find(Boolean);
    if (error) throw new Error(error);
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function items(env: ResponseObject, container: string, field: string): unknown[] {
  const group = env[container];
  if (!object(group)) throw new Error('Invalid server list.');
  if (group[field] === undefined && Object.keys(group).length === 0) return [];
  if (!Array.isArray(group[field])) throw new Error('Invalid server list.');
  return group[field];
}
function folderList(value: unknown): value is MusicFolder[] {
  return Array.isArray(value) && value.every(f => object(f) && Number.isInteger(f.id) && typeof f.name === 'string');
}
function folderRead(client: SubsonicClient) {
  if (!folders) {
    const account = client.account.id;
    const storageKey = key(account, 'folders');
    const legacyKey = `beatly.musicFolders.${account}`;
    const legacy = kv.getSync(legacyKey);
    if (legacy && !kv.getSync(storageKey)) {
      try {
        const value = JSON.parse(legacy);
        if (folderList(value)) kv.setSync(storageKey, JSON.stringify({ value, scope: '', checked: 0, etag: null, modified: null, policy: null }));
      } catch { /* A malformed legacy entry is refetched. */ }
    }
    if (legacy) kv.removeSync(legacyKey);
    folders = new DisplayRead(kv, storageKey, '', 60 * 60_000, env => {
      const list = items(env, 'musicFolders', 'musicFolder');
      if (!folderList(list)) throw new Error('Invalid music folders.');
      return list.map(({ id, name }) => ({ id, name }));
    }, folderList, (previous, signal) => client.displayMetadata('getMusicFolders', {}, previous, signal));
  }
  return folders;
}
function albumList(value: unknown): value is ShelfAlbum[] {
  return Array.isArray(value) && value.every(a => object(a) && typeof a.id === 'string' && typeof a.name === 'string' &&
    typeof a.artist === 'string' && typeof a.coverArt === 'string' && (a.year === null || typeof a.year === 'number'));
}
function shelfRead(client: SubsonicClient, type: Shelf, folder: number | null, size: number) {
  const scope = JSON.stringify([type, folder, size]);
  let entry = shelves.get(scope);
  if (!entry) {
    entry = new DisplayRead(kv, key(client.account.id, type), scope, 5 * 60_000, env =>
      items(env, 'albumList2', 'album').slice(0, size).map(a => {
        if (!object(a) || typeof a.id !== 'string' || !a.id || typeof a.name !== 'string') throw new Error('Invalid album.');
        return { id: a.id, name: a.name, artist: typeof a.displayArtist === 'string' ? a.displayArtist : typeof a.artist === 'string' ? a.artist : '',
          coverArt: typeof a.coverArt === 'string' ? a.coverArt : '', year: typeof a.year === 'number' && a.year > 0 ? a.year : null };
      }), albumList, (previous, signal) => client.displayMetadata('getAlbumList2', { type, size, musicFolderId: folder }, previous, signal));
    shelves.set(scope, entry);
  }
  return entry;
}

const empty = { value: null, error: null };
const emptySnapshot = () => empty;
const noop = () => () => {};
function useRead<T>(entry: DisplayRead<T> | null) {
  const offline = useIsOffline();
  const state = useSyncExternalStore(entry?.subscribe ?? noop, entry?.snapshot ?? emptySnapshot, emptySnapshot);
  useEffect(() => { if (!offline) void entry?.refresh(); }, [entry, offline]);
  return { ...state, refresh: entry?.refresh };
}
export function useFolders(enabled = true) {
  const client = useSession(s => s.client);
  const entry = useMemo(() => client && enabled ? folderRead(client) : null, [client, enabled]);
  return useRead(entry);
}
export function useShelf(type: Shelf, folder: number | null, size: number, enabled: boolean) {
  const client = useSession(s => s.client);
  const entry = useMemo(() => client && enabled ? shelfRead(client, type, folder, size) : null, [client, enabled, folder, size, type]);
  return useRead(entry);
}
