// Download file layout, sizes and cleanup (expo-file-system 58 object API).
//
//   Paths.document/beatly/<accountId>/music/<songStem>.<ext>       READY audio
//   Paths.document/beatly/<accountId>/music/<songStem>.<ext>.part  in-flight transfer
//   Paths.document/beatly/<accountId>/art/<coverStem>-600.jpg      artwork (once per coverArt id)
//
// Database rows store paths relative to the account root (`music/x.flac`) because the iOS app
// container path changes across installs and updates; they are resolved here at runtime.
import { Directory, File, FileMode, Paths } from 'expo-file-system';
import { Image } from 'expo-image';
import { Platform } from 'react-native';

import { baseName, parseArtFileName } from './policy';
import { validAudioSample } from './audioValidation';

/** expo-file-system is a stub on web: downloads are a native-only feature. */
export const downloadsSupported = Platform.OS === 'ios' || Platform.OS === 'android';

const MUSIC = 'music';
const ART = 'art';
const PART = '.part';

export function accountRoot(accountId: string): Directory {
  return new Directory(Paths.document, 'beatly', accountId);
}

export function musicDir(accountId: string): Directory {
  return new Directory(accountRoot(accountId), MUSIC);
}

export function artDir(accountId: string): Directory {
  return new Directory(accountRoot(accountId), ART);
}

export function ensureDirs(accountId: string): void {
  for (const dir of [musicDir(accountId), artDir(accountId)]) {
    if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
  }
}

export function musicRelPath(fileName: string): string {
  return `${MUSIC}/${fileName}`;
}

export function artRelPath(fileName: string): string {
  return `${ART}/${fileName}`;
}

let rootCache: { accountId: string; uri: string } | null = null;

function accountRootUri(accountId: string): string {
  if (rootCache?.accountId !== accountId) {
    const uri = accountRoot(accountId).uri;
    rootCache = { accountId, uri: uri.endsWith('/') ? uri : `${uri}/` };
  }
  return rootCache.uri;
}

/**
 * Absolute file URI for a stored path (relative paths resolve against the account root). A string
 * join, so building the READY index at boot creates no native objects per row.
 */
export function resolveUri(accountId: string, stored: string): string {
  if (stored.startsWith('file:')) return stored;
  return accountRootUri(accountId) + stored.replace(/^\/+/, '');
}

export function partFileFor(finalFile: File): File {
  return new File(finalFile.parentDirectory, finalFile.name + PART);
}

export function isPartName(name: string): boolean {
  return name.endsWith(PART);
}

/** coverArt id → absolute URI for every finished artwork file of the account. */
export function scanArt(accountId: string): Map<string, string> {
  const dir = artDir(accountId);
  const out = new Map<string, string>();
  if (!dir.exists) return out;
  for (const entry of dir.list()) {
    if (!(entry instanceof File)) continue;
    const id = parseArtFileName(entry.name || baseName(entry.uri));
    if (id) out.set(id, entry.uri);
  }
  return out;
}

export function deleteQuietly(file: File | string): void {
  try {
    const f = typeof file === 'string' ? new File(file) : file;
    if (f.exists) f.delete();
  } catch {
    // Already gone or not removable; nothing else to do.
  }
}

export function fileSize(file: File): number {
  try {
    return file.exists ? file.size : 0;
  } catch {
    return 0;
  }
}

/** First `length` bytes of a file (for content sniffing). */
export async function readPrefix(file: File, length: number): Promise<Uint8Array> {
  const handle = file.open(FileMode.ReadOnly);
  try {
    return await handle.readBytes(length);
  } finally {
    handle.close();
  }
}

export async function validateAudioFile(file: File): Promise<boolean> {
  const handle = file.open(FileMode.ReadOnly);
  try {
    return await validAudioSample(async (offset, length) => {
      handle.offset = offset;
      return handle.readBytes(length);
    }, fileSize(file));
  } finally { handle.close(); }
}

/** Free space on the device's internal storage in bytes, or null when it cannot be read. */
export function availableBytes(): number | null {
  try {
    const v = Paths.availableDiskSpace;
    return Number.isFinite(v) && v >= 0 ? v : null;
  } catch {
    return null;
  }
}

export function totalDiskBytes(): number | null {
  try {
    const v = Paths.totalDiskSpace;
    return Number.isFinite(v) && v > 0 ? v : null;
  } catch {
    return null;
  }
}

/** Deletes leftover artwork `.part` files (no partial resume across restarts). */
export function removeArtPartFiles(accountId: string): void {
  const dir = artDir(accountId);
  if (!dir.exists) return;
  for (const entry of dir.list()) {
    if (entry instanceof File && isPartName(entry.name)) deleteQuietly(entry);
  }
}

/**
 * Finished music files (no `.part`) by file name, from one directory listing. Leftover `.part` files
 * met in the same listing are deleted (no partial resume across restarts).
 */
export function scanMusicFiles(accountId: string): Map<string, File> {
  const out = new Map<string, File>();
  const dir = musicDir(accountId);
  if (!dir.exists) return out;
  for (const entry of dir.list()) {
    if (!(entry instanceof File)) continue;
    if (isPartName(entry.name)) deleteQuietly(entry);
    else out.set(entry.name || baseName(entry.uri), entry);
  }
  return out;
}

/** Deletes every downloaded file of an account (music, artwork, partial transfers). */
export function removeAccountFiles(accountId: string): void {
  for (const dir of [musicDir(accountId), artDir(accountId)]) {
    try {
      if (dir.exists) dir.delete();
    } catch {
      // Fall through: the next init re-creates the directories and cleans orphans.
    }
  }
}

function dirSize(dir: Directory): number {
  try {
    return dir.exists ? (dir.size ?? 0) : 0;
  } catch {
    return 0;
  }
}

export interface StorageUsage {
  /** Bytes used by downloaded audio (READY files and in-flight `.part` files). */
  musicBytes: number;
  /** Bytes used by saved offline artwork. */
  artBytes: number;
  /** Bytes in the expo-image disk cache directory (streamed artwork), when it can be measured. */
  imageCacheBytes: number | null;
  freeBytes: number | null;
  totalBytes: number | null;
}

/**
 * On-disk usage breakdown for the Storage settings section. Pass `musicBytes` (e.g. the engine's
 * tracked READY bytes) to skip walking the music folder, which holds one file per saved song.
 */
export function storageUsage(accountId: string | null, opts?: { musicBytes?: number }): StorageUsage {
  return {
    musicBytes: opts?.musicBytes ?? (accountId ? dirSize(musicDir(accountId)) : 0),
    artBytes: accountId ? dirSize(artDir(accountId)) : 0,
    imageCacheBytes: imageCacheBytes(),
    freeBytes: availableBytes(),
    totalBytes: totalDiskBytes(),
  };
}

/**
 * expo-image keeps its disk cache inside the app cache directory (SDWebImage on iOS, Glide on
 * Android). Measures the known cache folders; null when none exists.
 */
function imageCacheBytes(): number | null {
  const candidates =
    Platform.OS === 'ios'
      ? [new Directory(Paths.cache, 'com.hackemist.SDImageCache')]
      : [new Directory(Paths.cache, 'image_manager_disk_cache')];
  candidates.push(new Directory(Paths.cache, 'rill-artwork'), new Directory(Paths.cache, 'rill-avatars'));
  let total = 0;
  let found = false;
  for (const dir of candidates) {
    if (!dir.exists) continue;
    found = true;
    total += dirSize(dir);
  }
  return found ? total : null;
}

/** Clears expo-image's memory and disk caches (streamed artwork). Saved offline art is kept. */
export async function clearImageCache(): Promise<boolean> {
  const [memory, disk] = await Promise.all([
    Image.clearMemoryCache().catch(() => false),
    Image.clearDiskCache().catch(() => false),
  ]);
  return memory && disk;
}
