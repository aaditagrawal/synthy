// Native playback-network hooks. Android implements them in nativeNetwork.android.ts; elsewhere
// (iOS, web, bun tests) they do nothing and report no cached streams.

/** Car-visible message: a passing notice, or a fatal state that stays until cleared with ''. */
export function setCarNotice(_message: string, _fatal: boolean): void {}

/** Fully cache upcoming stream URLs in the background; an empty list cancels. */
export function prefetchPlayback(_urls: string[]): void {}

/** True when every byte of this stream URL is in the playback cache. */
export function isPlaybackCached(_url: string): boolean {
  return false;
}
