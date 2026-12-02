import { Directory, File, Paths } from 'expo-file-system';
import { sha256HexSync } from '../lib/sha256';
import { SafeTransfer } from '../downloads/safeTransfer';
import { deleteQuietly, fileSize, readPrefix, validateAudioFile } from '../downloads/storage';
import { sniff, validateAudioBody, validateImageBody, SNIFF_BYTES, MAX_ART_BYTES } from '../downloads/policy';
import { isOfflineNow } from '../downloads/network';
import { getAccount } from '../state/session';

const files = new Map<string, File>();
const pending = new Map<string, Promise<string | undefined>>();
const active = new Set<string>();
let epoch = 0;
const tasks = new Map<SafeTransfer, 'audio' | 'image'>();
const kinds = new Map<string, 'audio' | 'image'>();
let imageEpoch = 0;
let clearingImages = false;

export function peekMedia(key: string): string | undefined {
  const file = files.get(key);
  return file?.exists ? file.uri : undefined;
}
export function retainMedia(keys: string[]): void {
  active.clear();
  for (const key of keys) active.add(key);
}
export function cancelPendingMedia(): void {
  epoch++;
  for (const task of tasks.keys()) task.cancel();
  pending.clear();
}
export function clearMedia(): void {
  cancelPendingMedia();
  tasks.clear();
  pending.clear();
  for (const file of files.values()) deleteQuietly(file);
  files.clear();
  active.clear();
  kinds.clear();
  try {
    const root = new Directory(Paths.cache, 'beatly-private-media');
    if (root.exists) root.delete();
  } catch { /* cache cleanup is best effort */ }
}

/** Artwork maintenance must leave the files backing the current audio window alone. */
export async function clearMediaImages(): Promise<void> {
  clearingImages = true;
  imageEpoch++;
  try {
    for (const [task, kind] of tasks) if (kind === 'image') task.cancel();
    await Promise.allSettled([...pending].filter(([key]) => kinds.get(key) === 'image').map(([, promise]) => promise));
    for (const [key, file] of files) if (kinds.get(key) === 'image') {
      deleteQuietly(file); files.delete(key); kinds.delete(key);
    }
    const root = new Directory(Paths.cache, 'beatly-private-media');
    if (root.exists) for (const folder of root.list()) if (folder instanceof Directory) {
      for (const file of folder.list()) if (file instanceof File && /\.jpg(?:\.part-\d+)?$/.test(file.name)) deleteQuietly(file);
    }
  } finally { clearingImages = false; }
}

/** Private cache contains bytes and hashed identities only, never URLs or credentials. */
export function cacheMedia(key: string, url: string, kind: 'audio' | 'image', accountId: string): Promise<string | undefined> {
  if (kind === 'image' && clearingImages) return Promise.resolve(undefined);
  const cached = peekMedia(key);
  if (cached) return Promise.resolve(cached);
  if (isOfflineNow() || getAccount()?.id !== accountId) return Promise.resolve(undefined);
  const existing = pending.get(key);
  if (existing) return existing;
  const generation = epoch;
  const imageGeneration = imageEpoch;
  kinds.set(key, kind);
  const current = () => generation === epoch && (kind !== 'image' || imageGeneration === imageEpoch) && !isOfflineNow() && getAccount()?.id === accountId;
  const promise = Promise.resolve().then(async () => {
    if (!current()) return undefined;
    const dir = new Directory(Paths.cache, 'beatly-private-media', accountId);
    dir.create({ intermediates: true, idempotent: true });
    const file = new File(dir, `${sha256HexSync(key)}.${kind === 'image' ? 'jpg' : 'audio'}`);
    const part = new File(dir, `${file.name}.part-${generation}`);
    const task = new SafeTransfer(url, part, { maxBytes: kind === 'image' ? MAX_ART_BYTES : undefined });
    tasks.set(task, kind);
    let moved = false;
    try {
      if (!await task.downloadAsync()) return undefined;
      const size = fileSize(part);
      const head = sniff(await readPrefix(part, SNIFF_BYTES));
      const valid = kind === 'image' ? validateImageBody(head, size) : validateAudioBody(head, size, task.expectedBytes, task.contentType).ok;
      if (kind === 'audio' && valid && !await validateAudioFile(part)) return undefined;
      if (!valid || !current()) return undefined;
      await part.move(file, { overwrite: true });
      moved = true;
      if (!current()) { deleteQuietly(file); return undefined; }
      files.set(key, file);
      for (const [oldKey, oldFile] of files) {
        if (files.size <= 12) break;
        if (active.has(oldKey)) continue;
        deleteQuietly(oldFile);
        files.delete(oldKey);
        kinds.delete(oldKey);
      }
      return file.uri;
    } catch { return undefined; }
    finally {
      if (!moved) deleteQuietly(part);
      tasks.delete(task);
      task.release();
    }
  }).catch(() => undefined).finally(() => {
    if (pending.get(key) === promise) pending.delete(key);
    if (!pending.has(key) && !files.has(key)) kinds.delete(key);
  });
  pending.set(key, promise);
  return promise;
}
