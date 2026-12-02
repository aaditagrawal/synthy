// Pure mapping between the JS queue (source of truth) and the native expo-audio playlist, which only mirrors a
// window around the current occurrence (default 2 behind, 8 ahead).
//
// Platform facts (expo-audio 58 native sources): appending and removing items AFTER the current one are
// non-destructive on both platforms. On iOS, insert() and remove(i <= current) rebuild the AVQueuePlayer and
// restart the current item, so behind-the-current edits are only planned when `editBehind` is true (Android).

import { behindIndices, upcomingIndices, type QueueModel } from './queue';
import type { QueueItem } from './types';

export const WINDOW_BEHIND = 2;
export const WINDOW_AHEAD = 8;

export interface WindowSlot {
  occurrenceId: string;
  songId: string;
  /** Autoplay continuation that is not in the queue yet; committed when playback reaches it. */
  virtual: boolean;
}

export interface DesiredWindow {
  slots: WindowSlot[];
  current: number;
}

/** A slot with its resolved source variant (e.g. "file", "raw", "opus:160"); a variant change means a new item. */
export interface PlannedSlot extends WindowSlot {
  variant: string;
}

export type WindowOp =
  | { type: 'remove'; index: number }
  | { type: 'add'; slot: PlannedSlot }
  | { type: 'insert'; index: number; slot: PlannedSlot };

export interface ReconcilePlan {
  ops: WindowOp[];
  /** Native items behind the current one beyond the desired count that could not be trimmed (iOS). */
  behindExcess: number;
}

export function desiredWindow(
  model: QueueModel,
  autoplay: readonly QueueItem[],
  opts: { behind?: number; ahead?: number } = {},
): DesiredWindow | null {
  if (model.index < 0 || model.items.length === 0) return null;
  const behindCount = opts.behind ?? WINDOW_BEHIND;
  const aheadCount = opts.ahead ?? WINDOW_AHEAD;
  const toSlot = (it: QueueItem, virtual = false): WindowSlot => ({
    occurrenceId: it.occurrenceId,
    songId: it.songId,
    virtual,
  });
  const cur = model.items[model.index];
  const behind = behindIndices(model, behindCount).map((i) => toSlot(model.items[i]));
  // Native single-item loop handles Repeat one. Remote Next always targets the real next occurrence.
  const ahead: WindowSlot[] = [];
  for (const i of upcomingIndices(model, aheadCount - ahead.length)) ahead.push(toSlot(model.items[i]));
  if (model.repeat === 'off' && ahead.length < aheadCount && autoplay.length > 0) {
    const inQueue = new Set(model.items.map((it) => it.occurrenceId));
    for (const it of autoplay) {
      if (ahead.length >= aheadCount) break;
      if (!inQueue.has(it.occurrenceId)) ahead.push(toSlot(it, true));
    }
  }
  return { slots: [...behind, toSlot(cur), ...ahead], current: behind.length };
}

const keyOf = (s: PlannedSlot) => `${s.occurrenceId}|${s.variant}`;

/**
 * Plans the minimal native edits that turn `native` into `desired` without touching the current item.
 * Returns null when the current items differ: the caller must rebuild the native playlist.
 */
export function planReconcile(
  native: readonly PlannedSlot[],
  nativeCur: number,
  desired: readonly PlannedSlot[],
  desiredCur: number,
  opts: { editBehind: boolean },
): ReconcilePlan | null {
  const nCur = native[nativeCur];
  const dCur = desired[desiredCur];
  if (!nCur || !dCur || nCur.occurrenceId !== dCur.occurrenceId) return null;
  const ops: WindowOp[] = [];

  // Ahead: keep the common prefix, drop the rest from the end (indices stay valid), then append.
  const nAhead = native.slice(nativeCur + 1);
  const dAhead = desired.slice(desiredCur + 1);
  let p = 0;
  while (p < nAhead.length && p < dAhead.length && keyOf(nAhead[p]) === keyOf(dAhead[p])) p++;
  for (let i = native.length - 1; i >= nativeCur + 1 + p; i--) ops.push({ type: 'remove', index: i });
  for (let i = p; i < dAhead.length; i++) ops.push({ type: 'add', slot: dAhead[i] });

  // Behind: keep the common suffix next to the current item, replace the rest.
  const nBehind = native.slice(0, nativeCur);
  const dBehind = desired.slice(0, desiredCur);
  let behindExcess = 0;
  if (opts.editBehind) {
    let s = 0;
    while (
      s < nBehind.length &&
      s < dBehind.length &&
      keyOf(nBehind[nBehind.length - 1 - s]) === keyOf(dBehind[dBehind.length - 1 - s])
    ) {
      s++;
    }
    const dropCount = nBehind.length - s;
    for (let i = 0; i < dropCount; i++) ops.push({ type: 'remove', index: 0 });
    const addCount = dBehind.length - s;
    for (let i = 0; i < addCount; i++) ops.push({ type: 'insert', index: i, slot: dBehind[i] });
  } else {
    behindExcess = Math.max(0, nBehind.length - dBehind.length);
  }
  return { ops, behindExcess };
}

/** Applies ops with native playlist semantics; used to keep the JS mirror in sync and by tests. */
export function applyOps<T extends PlannedSlot>(
  native: readonly T[],
  nativeCur: number,
  ops: readonly WindowOp[],
  make: (slot: PlannedSlot) => T,
): { slots: T[]; current: number } {
  const slots = native.slice();
  let cur = nativeCur;
  for (const op of ops) {
    if (op.type === 'remove') {
      if (op.index < 0 || op.index >= slots.length) continue;
      slots.splice(op.index, 1);
      if (op.index < cur) cur--;
    } else if (op.type === 'add') {
      slots.push(make(op.slot));
    } else {
      if (op.index < 0 || op.index > slots.length) continue;
      slots.splice(op.index, 0, make(op.slot));
      if (op.index <= cur) cur++;
    }
  }
  return { slots, current: cur };
}

/**
 * Whether the previous item ended by itself (vs a lock-screen/Bluetooth Next): the last observed position was
 * within a status tick or two of the end. Unknown durations count as natural.
 */
export function endedNaturally(lastPositionSec: number, durationSec: number, rate = 1): boolean {
  if (!(durationSec > 0)) return true;
  return lastPositionSec >= durationSec - Math.max(2, 1.5 * rate);
}

