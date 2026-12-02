import { fetchAvatarImage } from './avatarCore';
import type { Account } from './types';
import { avatarCacheKey } from './urls';
import type { PreparedAvatar } from './avatar';

export { fetchAvatarImage, gravatarRedirect } from './avatarCore';
export type { AvatarImage } from './avatarCore';
export type { PreparedAvatar } from './avatar';

const cache = new Map<string, PreparedAvatar>();
let epoch = 0;
export async function clearPreparedAvatars(account: Account): Promise<void> {
  epoch++;
  for (const [key, avatar] of cache) if (key.startsWith(`${account.id}:avatar:`)) {
    URL.revokeObjectURL(avatar.uri); cache.delete(key);
  }
}
export async function prepareAvatar(account: Account, opts: { username?: string; signal?: AbortSignal; refresh?: boolean } = {}): Promise<PreparedAvatar> {
  const generation = epoch;
  const cacheKey = avatarCacheKey(account, opts.username);
  const previous = cache.get(cacheKey);
  if (previous && !opts.refresh) return previous;
  const image = await fetchAvatarImage(account, opts);
  if (generation !== epoch || opts.signal?.aborted) throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
  const blob = new Blob([new Uint8Array(image.bytes)], { type: image.contentType });
  const next = { cacheKey: `${cacheKey}:${epoch}`, uri: URL.createObjectURL(blob) };
  cache.set(cacheKey, next);
  if (previous) URL.revokeObjectURL(previous.uri);
  return next;
}
