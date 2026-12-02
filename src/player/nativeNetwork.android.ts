import { requireOptionalNativeModule } from 'expo';

interface NativeNetwork {
  setAutoPlaybackNotice?(message: string, fatal: boolean): void;
  prefetchPlayback?(urls: string[]): void;
  isPlaybackCached?(url: string): boolean;
}

// Older installed binaries lack these functions; every call degrades to a no-op.
const native = requireOptionalNativeModule<NativeNetwork>('ExpoAudio');

export function setCarNotice(message: string, fatal: boolean): void {
  try { native?.setAutoPlaybackNotice?.(message, fatal); } catch { /* best effort */ }
}

export function prefetchPlayback(urls: string[]): void {
  try { native?.prefetchPlayback?.(urls); } catch { /* best effort */ }
}

export function isPlaybackCached(url: string): boolean {
  try { return native?.isPlaybackCached?.(url) === true; } catch { return false; }
}
