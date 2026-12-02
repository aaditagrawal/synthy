// Pure helpers for the Now Playing / Up Next / Lyrics surfaces (no React Native imports so bun
// tests can run them). Functions marked 'worklet' are also called from gesture callbacks.

/** Clamp to [0, 1]. */
export function clamp01(v: number): number {
  'worklet';
  return v < 0 ? 0 : v > 1 ? 1 : Number.isFinite(v) ? v : 0;
}

/** Fraction of the seek track under a touch at `x` in a track `width` pt wide. */
export function seekFraction(x: number, width: number): number {
  'worklet';
  return width > 0 ? clamp01(x / width) : 0;
}

/**
 * Whole second shown while scrubbing. The drag only crosses to JS when this changes, so a
 * scrub costs at most one label update per second of song time rather than one per frame.
 */
export function scrubSecond(frac: number, durationSec: number): number {
  'worklet';
  if (!(durationSec > 0)) return 0;
  return Math.floor(clamp01(frac) * durationSec);
}

/**
 * Bottom offset of the "Share Lyrics" pill inside the lyrics sheet's content area (which already
 * ends `insetBottom` above the screen edge). board3: the pill bottom sits 32 pt above the screen
 * edge on a 34 pt home-indicator inset; on devices without an inset it keeps a 16 pt margin.
 */
export function lyricsPillOffset(insetBottom: number): number {
  const fromScreen = Math.max(insetBottom - 2, 16);
  return fromScreen - insetBottom;
}

/** Up Next sheet: how far (0 collapsed … 1 expanded) the sheet is open for a translateY. */
export function sheetOpenness(y: number, travel: number): number {
  'worklet';
  if (!(travel > 0)) return 1;
  return clamp01(1 - y / travel);
}

/** Snap decision when an Up Next drag ends (fast flicks win, otherwise the nearer state). */
export function snapOpen(y: number, travel: number, velocityY: number): boolean {
  'worklet';
  if (velocityY < -500) return true;
  if (velocityY > 500) return false;
  return y < travel / 2;
}

/** Header subtitle for the Now Playing screen; null when there is no confirmed context. */
export function playingFromLabel(contextTitle: string | null | undefined, live: boolean): string | null {
  if (live) return 'Internet radio';
  const t = contextTitle?.trim();
  return t ? `Playing from ${t}` : null;
}

/**
 * Title for the autoplay section under Up Next. "Similar to" is claimed only when some item is an
 * actual similarity result; a pure library fill says so instead (W24).
 */
export function autoplayHeader(
  seedTitle: string | null | undefined,
  items: readonly { provenance?: string }[] = [],
): string {
  const t = seedTitle?.trim();
  const known = items.filter((i) => i.provenance);
  if (known.length > 0 && known.length === items.length && known.every((i) => i.provenance === 'library-fill')) {
    return 'Autoplay · from your library';
  }
  return t ? `Autoplay · similar to ${t}` : 'Autoplay';
}

/** Direction of a cover swipe that should skip, or 0 when the swipe should spring back. */
export function coverSwipeDirection(translationX: number, velocityX: number, coverSize: number): 1 | -1 | 0 {
  'worklet';
  const far = Math.abs(translationX) > coverSize * 0.28 || Math.abs(velocityX) > 800;
  if (!far || translationX === 0) return 0;
  return translationX < 0 ? 1 : -1;
}

/** Songs at least this long get a "save my place" bookmark control on Now Playing (W17). */
export const LONG_TRACK_SEC = 600;

export function isLongTrack(durationSec: number | null | undefined): boolean {
  return typeof durationSec === 'number' && durationSec >= LONG_TRACK_SEC;
}

/** Bookmark position in whole milliseconds (OpenSubsonic `position`), never negative. */
export function bookmarkPositionMs(positionSec: number): number {
  return Number.isFinite(positionSec) ? Math.max(0, Math.round(positionSec * 1000)) : 0;
}
