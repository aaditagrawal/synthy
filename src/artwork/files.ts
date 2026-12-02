import { Directory, File, Paths } from 'expo-file-system';
import { md5Hex } from '@/lib/md5';

const valid = (name: string) => /^[a-f0-9]{32}-[a-f0-9-]{36}\.img$/.test(name);
const dir = (accountId: string) => new Directory(Paths.cache, 'rill-artwork', accountId);

export function artworkFile(accountId: string, name: string | null): string | null {
  if (!name || !valid(name)) return null;
  const file = new File(dir(accountId), name);
  return file.exists ? file.uri : null;
}

export async function writeArtworkFile(accountId: string, coverArt: string, revision: string, bytes: Uint8Array): Promise<string> {
  const name = `${md5Hex(coverArt)}-${revision}.img`;
  if (!valid(name)) throw new Error('Invalid artwork cache identity');
  const folder = dir(accountId);
  folder.create({ intermediates: true, idempotent: true });
  const file = new File(folder, name);
  file.create({ overwrite: true });
  try { await file.write(bytes); }
  catch (error) { if (file.exists) file.delete(); throw error; }
  return name;
}

export function removeArtworkFile(accountId: string, name: string | null): void {
  if (!name || !valid(name)) return;
  const file = new File(dir(accountId), name);
  if (file.exists) file.delete();
}

export async function clearArtworkFiles(accountId: string): Promise<void> {
  const folder = dir(accountId);
  if (!folder.exists) return;
  let count = 0;
  for (const file of folder.list()) {
    if (file instanceof File) file.delete();
    if (++count % 16 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
  }
  folder.delete();
}

/** Old revisions are disposable, but allow a day for in-flight image views to release their files. */
export async function pruneArtworkFiles(accountId: string, keep: ReadonlySet<string>, yieldToHost: () => Promise<void>): Promise<void> {
  const folder = dir(accountId);
  if (!folder.exists) return;
  let count = 0;
  for (const file of folder.list()) {
    if (!(file instanceof File) || keep.has(file.name)) continue;
    if ((file.modificationTime ?? Date.now()) < Date.now() - 86_400_000) file.delete();
    if (++count % 16 === 0) await yieldToHost();
  }
}
