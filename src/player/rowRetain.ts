// Pure part of the player row cache's prune (rows.ts): which rows to keep once the cache outgrows its bound.
import type { QueueModel } from './queue';

/** Items kept around the current index by `SongRowCache.retain`. */
export const RETAIN_BEHIND = 200;
export const RETAIN_AHEAD = 800;

/** Keep pinned songs and a bounded window around the current queue item. */
export function retainedSongIds(model: Pick<QueueModel, 'items' | 'index'>, extra: readonly string[] = []): Set<string> {
  const keep = new Set(extra);
  const at = Math.max(0, model.index);
  const end = Math.min(model.items.length, at + RETAIN_AHEAD + 1);
  for (let i = Math.max(0, at - RETAIN_BEHIND); i < end; i++) keep.add(model.items[i].songId);
  return keep;
}
