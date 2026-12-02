import { md5Hex } from '@/lib/md5';

const files = new Map<string, string>();
export function artworkFile(accountId: string, name: string | null): string | null {
  return name ? files.get(`${accountId}:${name}`) ?? null : null;
}
export async function writeArtworkFile(accountId: string, coverArt: string, revision: string, bytes: Uint8Array): Promise<string> {
  const name = `${md5Hex(coverArt)}-${revision}.img`;
  files.set(`${accountId}:${name}`, URL.createObjectURL(new Blob([new Uint8Array(bytes)])));
  return name;
}
export function removeArtworkFile(accountId: string, name: string | null): void {
  const key = `${accountId}:${name}`;
  const uri = files.get(key);
  if (uri) URL.revokeObjectURL(uri);
  files.delete(key);
}
export async function clearArtworkFiles(accountId: string): Promise<void> {
  for (const [key, uri] of files) if (key.startsWith(`${accountId}:`)) { URL.revokeObjectURL(uri); files.delete(key); }
}
export async function pruneArtworkFiles(accountId: string, keep: ReadonlySet<string>, yieldToHost: () => Promise<void>): Promise<void> {
  for (const key of files.keys()) if (key.startsWith(`${accountId}:`) && !keep.has(key.slice(accountId.length + 1))) {
    removeArtworkFile(accountId, key.slice(accountId.length + 1));
  }
  await yieldToHost();
}
