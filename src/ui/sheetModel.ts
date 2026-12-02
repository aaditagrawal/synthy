// Pure model for the draggable bottom Sheet (no react-native imports). Everything is expressed as the sheet's
// visible height in pt (0 = closed). Functions marked 'worklet' run in gesture callbacks on the UI thread.

/** A height in pt or a percentage of the available height ("50%"). */
export type SnapPoint = number | `${number}%`;

/** Resolves snap points to ascending, de-duplicated heights in 1..available. Invalid entries are dropped. */
export function resolveSnapPoints(points: readonly SnapPoint[], available: number): number[] {
  if (!(available > 0)) return [];
  const out = new Set<number>();
  for (const p of points) {
    const h = typeof p === 'number' ? p : (parseFloat(p) / 100) * available;
    if (!Number.isFinite(h) || h <= 0) continue;
    out.add(Math.round(Math.min(h, available)));
  }
  return [...out].sort((a, b) => a - b);
}

/** iOS-style rubber band: overshoot past an edge is damped and never exceeds `dimension`. */
export function rubberband(overshoot: number, dimension: number, coefficient = 0.55): number {
  'worklet';
  if (overshoot <= 0 || dimension <= 0) return 0;
  return (1 - 1 / ((overshoot * coefficient) / dimension + 1)) * dimension;
}

/**
 * Visible height while dragging: follows the finger between 0 and the tallest snap, damped above it and (when the
 * sheet cannot be dismissed) damped below the lowest snap.
 */
export function dragHeight(startHeight: number, translationY: number, maxHeight: number, minHeight: number): number {
  'worklet';
  const raw = startHeight - translationY;
  if (raw > maxHeight) return maxHeight + rubberband(raw - maxHeight, Math.max(1, maxHeight * 0.3));
  if (raw < minHeight) {
    if (minHeight <= 0) return Math.max(0, raw);
    return minHeight - rubberband(minHeight - raw, Math.max(1, minHeight));
  }
  return raw;
}

export interface ReleaseOptions {
  dismissible: boolean;
  /** Velocities above this (pt/s) step one snap in the fling direction. */
  flingVelocity?: number;
  /** How far ahead (s) the release velocity projects the position. */
  projectionSec?: number;
}

/**
 * Decides where a released sheet goes. Returns an index into `snaps` (ascending heights) or -1 to dismiss.
 * `velocityY` is the gesture velocity: positive = finger moving down (sheet shrinking).
 */
export function releaseTarget(visibleHeight: number, velocityY: number, snaps: readonly number[], opts: ReleaseOptions): number {
  'worklet';
  if (snaps.length === 0) return -1;
  const fling = opts.flingVelocity ?? 1100;
  const projection = opts.projectionSec ?? 0.12;
  // Candidate heights, with 0 (closed) first when dismissible; candidate index i maps to snap index i - offset.
  const offset = opts.dismissible ? 1 : 0;
  const count = snaps.length + offset;
  const heightAt = (i: number): number => (i < offset ? 0 : snaps[i - offset]);

  if (Math.abs(velocityY) >= fling) {
    if (velocityY > 0) {
      // Fling down: the tallest candidate clearly below the current height.
      for (let i = count - 1; i >= 0; i--) {
        if (heightAt(i) < visibleHeight - 1) return i - offset;
      }
      return opts.dismissible ? -1 : 0;
    }
    for (let i = 0; i < count; i++) {
      if (heightAt(i) > visibleHeight + 1) return i - offset;
    }
    return snaps.length - 1;
  }

  const projected = visibleHeight - velocityY * projection;
  let best = 0;
  let bestDist = Infinity;
  for (let i = 0; i < count; i++) {
    const d = Math.abs(heightAt(i) - projected);
    if (d < bestDist) {
      best = i;
      bestDist = d;
    }
  }
  return best - offset;
}

/** Backdrop opacity for a visible height: fades in over the first snap, full above it. */
export function backdropProgress(visibleHeight: number, firstSnap: number): number {
  'worklet';
  if (!(firstSnap > 0)) return 0;
  const t = visibleHeight / firstSnap;
  return t <= 0 ? 0 : t >= 1 ? 1 : t;
}

/** Clamps a requested initial snap index into range. */
export function clampSnapIndex(index: number, count: number): number {
  if (count <= 0) return -1;
  if (!Number.isFinite(index)) return 0;
  return Math.max(0, Math.min(count - 1, Math.round(index)));
}
