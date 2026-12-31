// Read metadata around the visible queue rows. Block alignment avoids a database query on every scroll event.
import { db } from '@/db/core';

export interface RowRange {
  first: number;
  last: number;
}

/** Rows read around the visible ones (FlashList draws a little beyond the viewport too). */
export const WINDOW_MARGIN = 30;
/** Window edges snap to multiples of this, so small scrolls keep the same window. */
export const WINDOW_BLOCK = 40;
/** Rows assumed visible before FlashList reports viewability (a phone screen of queue rows, generously). */
export const INITIAL_VISIBLE: RowRange = { first: 0, last: 20 };

/**
 * Block-aligned row window covering `visible` plus `margin` rows on each side, clamped to the list.
 * Returns `{ first: 0, last: -1 }` for an empty list.
 */
export function rowWindow(visible: RowRange, rowCount: number, margin = WINDOW_MARGIN, block = WINDOW_BLOCK): RowRange {
  if (rowCount <= 0) return { first: 0, last: -1 };
  const lo = Math.max(0, Math.min(visible.first, visible.last) - margin);
  const hi = Math.max(visible.first, visible.last) + margin;
  const first = Math.min(Math.floor(lo / block) * block, Math.max(0, rowCount - 1));
  const last = Math.min(rowCount - 1, Math.ceil((hi + 1) / block) * block - 1);
  return { first, last: Math.max(first, last) };
}

/** First and last index among FlashList's viewable tokens, or null when none is viewable. */
export function visibleRange(tokens: readonly { index: number | null | undefined; isViewable?: boolean }[]): RowRange | null {
  let first = Infinity;
  let last = -Infinity;
  for (const t of tokens) {
    if (t.isViewable === false || t.index == null || t.index < 0) continue;
    if (t.index < first) first = t.index;
    if (t.index > last) last = t.index;
  }
  return first === Infinity ? null : { first, last };
}

/**
 * Read pinned songs first, then the visible window. Skip empty and duplicate ids and keep the order stable.
 */
export function windowSongIds<R>(
  rows: readonly R[],
  win: RowRange,
  songIdOf: (row: R) => string | null | undefined,
  pinned: readonly (string | null | undefined)[] = [],
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const add = (id: string | null | undefined) => {
    if (!id || seen.has(id)) return;
    seen.add(id);
    out.push(id);
  };
  for (const id of pinned) add(id);
  const end = Math.min(rows.length - 1, win.last);
  for (let i = Math.max(0, win.first); i <= end; i++) add(songIdOf(rows[i]));
  return out;
}

/**
 * Duration suffix sums for a queue, in one SQL pass: `out[i]` is the total seconds of queue positions `i..end`
 * (`out.length` is the queue length + 1, the last entry 0). `idsJson` is `JSON.stringify(songIds)` of the whole
 * queue. Read once per queue edit; the Up Next total for any current index is then `upcomingFrom(out, index)`,
 * so a track change costs nothing. Songs the library does not know, or without a duration, count as 0, like
 * `totalDuration` over unresolved rows; repeated songs count once per occurrence.
 */
export async function queueDurationSuffix(idsJson: string): Promise<Float64Array> {
  const r = await db().getFirstAsync<{ d: string | null }>(
    `SELECT group_concat(CASE WHEN s.duration > 0 THEN s.duration ELSE 0 END, ',' ORDER BY j.key) AS d
       FROM json_each(?) j LEFT JOIN songs s ON s.id = j.value`,
    [idsJson],
  );
  return suffixSums(r?.d ? r.d.split(',') : []);
}

/** Suffix sums of numeric strings (see queueDurationSuffix). */
export function suffixSums(values: readonly string[]): Float64Array {
  const out = new Float64Array(values.length + 1);
  for (let i = values.length - 1; i >= 0; i--) {
    const v = Number(values[i]);
    out[i] = out[i + 1] + (v > 0 ? v : 0);
  }
  return out;
}

/** Total seconds after position `index` (Up Next), from `queueDurationSuffix`. */
export function upcomingFrom(suffix: Float64Array, index: number): number {
  const i = Math.max(0, index + 1);
  return i < suffix.length ? suffix[i] : 0;
}
