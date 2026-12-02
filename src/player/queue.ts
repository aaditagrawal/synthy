// Pure queue model (prior-art a.13). Immutable: every operation returns a new model.
//
// `items` is the traversal order: what plays and what Up Next shows. While shuffle is on, `original` keeps the
// unshuffled occurrence order so turning shuffle off restores it. Items are occurrences, so a song can appear
// several times and every edit works on positions, never on song ids.

import type { QueueItem, RepeatMode } from './types';

/** Uniform random number in [0, 1). Injectable so tests are deterministic. */
export type Rng = () => number;
/** Produces a new unique occurrence id. */
export type IdGen = () => string;

export interface QueueModel {
  items: QueueItem[];
  /** Current position in `items`; -1 when the queue is empty. */
  index: number;
  shuffle: boolean;
  repeat: RepeatMode;
  /** Unshuffled occurrence order while shuffle is on; null while it is off (items is the order). */
  original: string[] | null;
  /** Last occurrence inserted by Play next, so successive Play next calls keep the chosen order. */
  playNextTail: string | null;
}

export const EMPTY_QUEUE: QueueModel = Object.freeze({
  items: [],
  index: -1,
  shuffle: false,
  repeat: 'off',
  original: null,
  playNextTail: null,
}) as QueueModel;

/** Occurrence ids that stay unique across app launches: a per-session random prefix plus a counter. */
export function createIdGen(prefix?: string): IdGen {
  const p = prefix ?? `${Date.now().toString(36)}${Math.floor(Math.random() * 1e9).toString(36)}`;
  let n = 0;
  return () => `${p}-${(n++).toString(36)}`;
}

/** Uniform Fisher–Yates on a copy. */
export function fisherYates<T>(input: readonly T[], rng: Rng = Math.random): T[] {
  const a = input.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const t = a[i];
    a[i] = a[j];
    a[j] = t;
  }
  return a;
}

export function makeItems(songIds: readonly string[], newId: IdGen, contextId?: string): QueueItem[] {
  return songIds.map((songId) =>
    contextId === undefined ? { occurrenceId: newId(), songId } : { occurrenceId: newId(), songId, contextId },
  );
}

export interface CreateQueueOptions {
  /** Row tap: start at this position of `songIds` (it plays first even when shuffling). */
  startIndex?: number;
  shuffle?: boolean;
  repeat?: RepeatMode;
  contextId?: string;
}

/**
 * Builds a fresh queue. With shuffle and no start index the traversal starts at the permutation head
 * (a.13.3) so, with repeat off, every occurrence plays exactly once.
 */
export function createQueue(
  songIds: readonly string[],
  opts: CreateQueueOptions,
  newId: IdGen,
  rng: Rng = Math.random,
): QueueModel {
  const repeat = opts.repeat ?? 'off';
  const shuffle = opts.shuffle ?? false;
  if (songIds.length === 0) return { ...EMPTY_QUEUE, repeat, shuffle };
  const items = makeItems(songIds, newId, opts.contextId);
  const start = opts.startIndex === undefined ? undefined : clamp(opts.startIndex, 0, items.length - 1);
  if (!shuffle) {
    return { items, index: start ?? 0, shuffle: false, repeat, original: null, playNextTail: null };
  }
  const original = items.map((it) => it.occurrenceId);
  let traversal: QueueItem[];
  if (start === undefined) {
    traversal = fisherYates(items, rng);
  } else {
    const first = items[start];
    traversal = [first, ...fisherYates(items.filter((_, i) => i !== start), rng)];
  }
  return { items: traversal, index: 0, shuffle: true, repeat, original, playNextTail: null };
}

/** Builds a model from already-made items (restore, server queue). Validates and clamps. */
export function fromItems(
  items: QueueItem[],
  index: number,
  opts: { shuffle?: boolean; repeat?: RepeatMode; original?: string[] | null } = {},
): QueueModel {
  const seen = new Set<string>();
  const unique = items.filter((it) => {
    if (!it.occurrenceId || !it.songId || seen.has(it.occurrenceId)) return false;
    seen.add(it.occurrenceId);
    return true;
  });
  const repeat = opts.repeat ?? 'off';
  if (unique.length === 0) return { ...EMPTY_QUEUE, repeat, shuffle: opts.shuffle ?? false };
  const shuffle = opts.shuffle ?? false;
  let original: string[] | null = null;
  if (shuffle) {
    // Keep the saved unshuffled order when it is a permutation of the items; otherwise fall back to traversal.
    const ids = opts.original ?? [];
    const valid = ids.length === unique.length && ids.every((id) => seen.has(id)) && new Set(ids).size === ids.length;
    original = valid ? ids.slice() : unique.map((it) => it.occurrenceId);
  }
  return {
    items: unique,
    index: clamp(Number.isFinite(index) ? Math.trunc(index) : 0, 0, unique.length - 1),
    shuffle,
    repeat,
    original,
    playNextTail: null,
  };
}

export function current(model: QueueModel): QueueItem | null {
  return model.index >= 0 ? (model.items[model.index] ?? null) : null;
}

export function indexOfOccurrence(model: QueueModel, occurrenceId: string): number {
  return model.items.findIndex((it) => it.occurrenceId === occurrenceId);
}

/** Number of items after the current one (no wrap). */
export function remainingAfterCurrent(model: QueueModel): number {
  return model.index < 0 ? 0 : model.items.length - model.index - 1;
}

export function setRepeat(model: QueueModel, repeat: RepeatMode): QueueModel {
  return model.repeat === repeat ? model : { ...model, repeat };
}

export function cycleRepeatMode(mode: RepeatMode): RepeatMode {
  return mode === 'off' ? 'all' : mode === 'all' ? 'one' : 'off';
}

/**
 * Shuffle on keeps the current occurrence first and shuffles every other occurrence after it (including ones
 * already played) so nothing is skipped. Shuffle off restores the original order around the current occurrence.
 */
export function setShuffle(model: QueueModel, on: boolean, rng: Rng = Math.random): QueueModel {
  if (model.shuffle === on) return model;
  if (model.items.length === 0) return { ...model, shuffle: on, original: null, playNextTail: null };
  if (on) {
    const cur = model.items[model.index];
    const others = model.items.filter((_, i) => i !== model.index);
    return {
      ...model,
      items: [cur, ...fisherYates(others, rng)],
      index: 0,
      shuffle: true,
      original: model.items.map((it) => it.occurrenceId),
      playNextTail: null,
    };
  }
  const byId = new Map(model.items.map((it) => [it.occurrenceId, it] as const));
  const restored: QueueItem[] = [];
  for (const id of model.original ?? []) {
    const it = byId.get(id);
    if (it) {
      restored.push(it);
      byId.delete(id);
    }
  }
  // Anything missing from `original` (should not happen) keeps its traversal order at the end.
  for (const it of model.items) if (byId.has(it.occurrenceId)) restored.push(it);
  const curId = model.items[model.index].occurrenceId;
  return {
    ...model,
    items: restored,
    index: Math.max(0, restored.findIndex((it) => it.occurrenceId === curId)),
    shuffle: false,
    original: null,
    playNextTail: null,
  };
}

/**
 * Index after the current one, or null at the end of the queue.
 * `natural` = the track finished by itself (repeat one replays it); user Next always moves on.
 */
export function nextIndex(model: QueueModel, natural: boolean): number | null {
  const n = model.items.length;
  if (n === 0 || model.index < 0) return null;
  if (natural && model.repeat === 'one') return model.index;
  if (model.index < n - 1) return model.index + 1;
  return model.repeat === 'all' ? 0 : null;
}

/** Index for Previous (the caller restarts the track instead when the position is past 3 s). */
export function previousIndex(model: QueueModel): number {
  const n = model.items.length;
  if (n === 0) return -1;
  if (model.index > 0) return model.index - 1;
  return model.repeat === 'all' ? n - 1 : 0;
}

/**
 * Up to `k` queue indices that follow the current one in traversal order. Repeat all wraps around (at most one
 * full lap, so a small queue does not flood the native window); other modes stop at the end.
 */
export function upcomingIndices(model: QueueModel, k: number): number[] {
  const n = model.items.length;
  if (n === 0 || model.index < 0 || k <= 0) return [];
  const out: number[] = [];
  if (model.repeat === 'all') {
    const count = Math.min(k, n);
    for (let step = 1; step <= count; step++) out.push((model.index + step) % n);
    return out;
  }
  for (let i = model.index + 1; i < n && out.length < k; i++) out.push(i);
  return out;
}

/** Up to `k` queue indices before the current one, ascending (no wrap). */
export function behindIndices(model: QueueModel, k: number): number[] {
  if (model.index <= 0 || k <= 0) return [];
  const out: number[] = [];
  for (let i = Math.max(0, model.index - k); i < model.index; i++) out.push(i);
  return out;
}

export function skipTo(model: QueueModel, index: number): QueueModel {
  if (model.items.length === 0) return model;
  const i = clamp(Math.trunc(index), 0, model.items.length - 1);
  return i === model.index ? model : { ...model, index: i };
}

/**
 * Play next: the first call inserts right after the current item; later calls insert after the previous
 * Play next group while it has not been reached yet, so successive choices play in the order chosen.
 */
export function insertNext(model: QueueModel, items: QueueItem[]): QueueModel {
  if (items.length === 0) return model;
  if (model.items.length === 0) return fromItems(items, 0, { shuffle: model.shuffle, repeat: model.repeat });
  const tailPos = model.playNextTail ? indexOfOccurrence(model, model.playNextTail) : -1;
  const at = tailPos > model.index ? tailPos + 1 : model.index + 1;
  const nextItems = model.items.slice();
  nextItems.splice(at, 0, ...items);
  let original = model.original;
  if (original) {
    // Keep the group next to the item it follows, so turning shuffle off preserves "play next".
    const anchor = original.indexOf(model.items[at - 1].occurrenceId);
    original = original.slice();
    original.splice(anchor + 1, 0, ...items.map((it) => it.occurrenceId));
  }
  return { ...model, items: nextItems, original, playNextTail: items[items.length - 1].occurrenceId };
}

/** Add to queue: appends in the given order (an album keeps disc/track order, a.13.7). */
export function append(model: QueueModel, items: QueueItem[]): QueueModel {
  if (items.length === 0) return model;
  if (model.items.length === 0) return fromItems(items, 0, { shuffle: model.shuffle, repeat: model.repeat });
  return {
    ...model,
    items: [...model.items, ...items],
    original: model.original ? [...model.original, ...items.map((it) => it.occurrenceId)] : null,
  };
}

export interface RemoveResult {
  model: QueueModel;
  /** The removed item was the current one: the controller must load the new current item. */
  currentRemoved: boolean;
}

export function removeAt(model: QueueModel, index: number): RemoveResult {
  const n = model.items.length;
  if (index < 0 || index >= n) return { model, currentRemoved: false };
  const removed = model.items[index];
  const items = model.items.filter((_, i) => i !== index);
  if (items.length === 0) {
    return { model: { ...EMPTY_QUEUE, repeat: model.repeat, shuffle: model.shuffle }, currentRemoved: true };
  }
  let newIndex = model.index;
  if (index < model.index) newIndex = model.index - 1;
  else if (index === model.index) newIndex = Math.min(model.index, items.length - 1);
  let tail = model.playNextTail;
  if (tail === removed.occurrenceId) {
    const before = items[index - 1];
    tail = index - 1 > newIndex && before ? before.occurrenceId : null;
  }
  return {
    model: {
      ...model,
      items,
      index: newIndex,
      original: model.original ? model.original.filter((id) => id !== removed.occurrenceId) : null,
      playNextTail: tail,
    },
    currentRemoved: index === model.index,
  };
}

/** Moves one item; the current occurrence keeps playing and `index` follows it. */
export function move(model: QueueModel, from: number, to: number): QueueModel {
  const n = model.items.length;
  if (from < 0 || from >= n || n === 0) return model;
  const target = clamp(to, 0, n - 1);
  if (target === from) return model;
  const curId = model.items[model.index]?.occurrenceId;
  const items = model.items.slice();
  const [it] = items.splice(from, 1);
  items.splice(target, 0, it);
  return { ...model, items, index: items.findIndex((x) => x.occurrenceId === curId) };
}

/** Removes everything after the current item. */
export function clearUpcoming(model: QueueModel): QueueModel {
  if (model.index < 0 || model.index >= model.items.length - 1) return { ...model, playNextTail: null };
  const items = model.items.slice(0, model.index + 1);
  const keep = new Set(items.map((it) => it.occurrenceId));
  return {
    ...model,
    items,
    original: model.original ? model.original.filter((id) => keep.has(id)) : null,
    playNextTail: null,
  };
}

export function songIdSet(model: QueueModel): Set<string> {
  return new Set(model.items.map((it) => it.songId));
}

/**
 * The complete queue for saving (a.13.8): the whole traversal from its head, never just "up next".
 * Returns the song ids and the current position.
 */
export function snapshotForSave(model: QueueModel): { songIds: string[]; index: number } {
  return { songIds: model.items.map((it) => it.songId), index: Math.max(0, model.index) };
}

/** Throws when an invariant is broken; used by tests and by the controller in dev builds. */
export function assertInvariants(model: QueueModel): void {
  const n = model.items.length;
  if (n === 0) {
    if (model.index !== -1) throw new Error(`empty queue must have index -1, got ${model.index}`);
    return;
  }
  if (model.index < 0 || model.index >= n) throw new Error(`index ${model.index} out of range 0..${n - 1}`);
  const ids = new Set(model.items.map((it) => it.occurrenceId));
  if (ids.size !== n) throw new Error('duplicate occurrence ids');
  if (model.shuffle) {
    const o = model.original;
    if (!o || o.length !== n || new Set(o).size !== n || o.some((id) => !ids.has(id))) {
      throw new Error('original order is not a permutation of the items');
    }
  } else if (model.original !== null) {
    throw new Error('original must be null while shuffle is off');
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}
