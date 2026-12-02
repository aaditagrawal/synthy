// Browser playback uses private blob URLs; expo-file-system is unavailable on web.
import { transferBody } from '../api/transferBody';
import { validAudioSample } from '../downloads/audioValidation';
import { isOfflineNow } from '../downloads/network';
import { sniff, validateAudioBody, validateImageBody, MAX_ART_BYTES } from '../downloads/policy';
import { getAccount } from '../state/session';

const files = new Map<string, string>();
const pending = new Map<string, Promise<string | undefined>>();
const tasks = new Map<AbortController, 'audio' | 'image'>();
const kinds = new Map<string, 'audio' | 'image'>();
let imageEpoch = 0;
let clearingImages = false;
const active = new Set<string>();
let epoch = 0;
export function peekMedia(key: string): string | undefined { return files.get(key); }
export function retainMedia(keys: string[]): void {
  active.clear(); for (const key of keys) active.add(key);
}
export function cancelPendingMedia(): void {
  epoch++;
  for (const task of tasks.keys()) task.abort();
  pending.clear();
}
export function clearMedia(): void {
  cancelPendingMedia();
  for (const uri of files.values()) URL.revokeObjectURL(uri);
  files.clear(); active.clear(); kinds.clear();
}
export async function clearMediaImages(): Promise<void> {
  clearingImages = true; imageEpoch++;
  try {
    for (const [task, kind] of tasks) if (kind === 'image') task.abort();
    await Promise.allSettled([...pending].filter(([key]) => kinds.get(key) === 'image').map(([, promise]) => promise));
    for (const [key, uri] of files) if (kinds.get(key) === 'image') {
      URL.revokeObjectURL(uri); files.delete(key); kinds.delete(key);
    }
  } finally { clearingImages = false; }
}
export function cacheMedia(key: string, url: string, kind: 'audio' | 'image', accountId: string): Promise<string | undefined> {
  if (kind === 'image' && clearingImages) return Promise.resolve(undefined);
  const cached = files.get(key);
  if (cached) return Promise.resolve(cached);
  if (isOfflineNow() || accountId !== getAccount()?.id) return Promise.resolve(undefined);
  const existing = pending.get(key);
  if (existing) return existing;
  const generation = epoch;
  const imageGeneration = imageEpoch;
  const current = () => generation === epoch && (kind !== 'image' || imageGeneration === imageEpoch) && !isOfflineNow() && getAccount()?.id === accountId;
  kinds.set(key, kind);
  const controller = new AbortController();
  tasks.set(controller, kind);
  const promise = Promise.resolve().then(async () => {
    if (!current()) return undefined;
    const chunks: Uint8Array[] = [];
    const info = await transferBody(url, async bytes => { chunks.push(bytes); }, {
      signal: controller.signal, maxBytes: kind === 'image' ? MAX_ART_BYTES : undefined,
    });
    const bytes = new Uint8Array(info.bytes);
    let offset = 0; for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
    const signature = sniff(bytes.subarray(0, 4096));
    const valid = kind === 'image' ? validateImageBody(signature, info.bytes) :
      validateAudioBody(signature, info.bytes, info.expectedBytes, info.contentType).ok &&
      await validAudioSample(async (at, count) => bytes.slice(at, at + count), bytes.length);
    if (!valid || !current()) return undefined;
    const uri = URL.createObjectURL(new Blob([bytes], { type: info.contentType }));
    files.set(key, uri);
    for (const [oldKey, oldUri] of files) {
      if (files.size <= 12) break;
      if (active.has(oldKey)) continue;
      URL.revokeObjectURL(oldUri); files.delete(oldKey); kinds.delete(oldKey);
    }
    return uri;
  }).catch(() => undefined).finally(() => {
    tasks.delete(controller);
    if (pending.get(key) === promise) pending.delete(key);
    if (!pending.has(key) && !files.has(key)) kinds.delete(key);
  });
  pending.set(key, promise);
  return promise;
}
