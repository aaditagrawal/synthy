import { Directory, File, Paths } from 'expo-file-system';
import { md5Hex } from '../lib/md5';
import { fetchAvatarImage } from './avatarCore';
import type { Account } from './types';
import { avatarCacheKey } from './urls';

export { fetchAvatarImage, gravatarRedirect } from './avatarCore';
export type { AvatarImage } from './avatarCore';
export interface PreparedAvatar { uri: string; cacheKey: string }

const inflight = new Map<string, Promise<PreparedAvatar>>();
let sequence = 0;
const epochs = new Map<string, number>();
const tasks = new Map<Promise<PreparedAvatar>, string>();

export async function clearPreparedAvatars(account: Account): Promise<void> {
  epochs.set(account.id, (epochs.get(account.id) ?? 0) + 1);
  await Promise.allSettled([...tasks].filter(([, id]) => id === account.id).map(([promise]) => promise));
  const folder = new Directory(Paths.cache, 'rill-avatars', account.id);
  if (folder.exists) folder.delete();
  // Remove the pre-maintenance cache format too.
  const legacy = new File(Paths.cache, `beatly-avatar-${md5Hex(avatarCacheKey(account))}.img`);
  if (legacy.exists) legacy.delete();
}

/** Only this private file URI goes to native image loaders, never the signed getAvatar URL. */
export function prepareAvatar(account: Account, opts: { username?: string; signal?: AbortSignal; refresh?: boolean } = {}): Promise<PreparedAvatar> {
  const cacheKey = avatarCacheKey(account, opts.username);
  const generation = epochs.get(account.id) ?? 0;
  const imageKey = `${cacheKey}:${generation}`;
  const folder = new Directory(Paths.cache, 'rill-avatars', account.id);
  const file = new File(folder, `${md5Hex(cacheKey)}.img`);
  if (file.exists && !opts.refresh) return Promise.resolve({ uri: file.uri, cacheKey: imageKey });
  const legacy = new File(Paths.cache, `beatly-avatar-${md5Hex(cacheKey)}.img`);
  if (legacy.exists && !opts.refresh) return Promise.resolve({ uri: legacy.uri, cacheKey: imageKey });
  if (!opts.signal) {
    const existing = inflight.get(cacheKey);
    if (existing) return existing;
  }
  const promise = fetchAvatarImage(account, opts).then(async image => {
    const check = () => { if (opts.signal?.aborted || generation !== (epochs.get(account.id) ?? 0)) throw Object.assign(new Error('Aborted'), { name: 'AbortError' }); };
    check();
    const staging = new File(folder, `${md5Hex(cacheKey)}-${++sequence}.part`);
    try {
      staging.create({ overwrite: true, intermediates: true });
      await staging.write(image.bytes);
      check();
      await staging.move(file, { overwrite: true });
      check();
      return { uri: file.uri, cacheKey: imageKey };
    } finally { if (staging.exists && staging.uri !== file.uri) staging.delete(); }
  }).finally(() => { tasks.delete(promise); if (inflight.get(cacheKey) === promise) inflight.delete(cacheKey); });
  tasks.set(promise, account.id);
  if (!opts.signal) inflight.set(cacheKey, promise);
  return promise;
}
