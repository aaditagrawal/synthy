// Pure helpers for the Up Next sheet and the Queue screen. Indices always refer to queue
// occurrences (prior-art a.13): repeats are distinct slots. Functions marked 'worklet' also run on
// the UI thread during a drag (the directive is a plain string outside Reanimated's Babel plugin).

export interface QueueItemLike {
  occurrenceId: string;
  songId: string;
}

export interface IndexedItem<T extends QueueItemLike = QueueItemLike> {
  item: T;
  index: number;
}

/** Items after the current one, up to `limit` (all when omitted). */
export function upcoming<T extends QueueItemLike>(queue: T[], current: number, limit?: number): IndexedItem<T>[] {
  const start = Math.max(0, current + 1);
  const end = limit == null ? queue.length : Math.min(queue.length, start + Math.max(0, limit));
  const out: IndexedItem<T>[] = [];
  for (let i = start; i < end; i++) out.push({ item: queue[i], index: i });
  return out;
}

/** Items before the current one (history part of the queue). */
export function previous<T extends QueueItemLike>(queue: T[], current: number): IndexedItem<T>[] {
  const out: IndexedItem<T>[] = [];
  for (let i = 0; i < Math.min(current, queue.length); i++) out.push({ item: queue[i], index: i });
  return out;
}

export function clamp(v: number, lo: number, hi: number): number {
  'worklet';
  return v < lo ? lo : v > hi ? hi : v;
}

/** Target slot for a row dragged `dy` points from `from`, rows of equal height, bounded to [min, max]. */
export function dragTarget(from: number, dy: number, rowHeight: number, min: number, max: number): number {
  'worklet';
  if (rowHeight <= 0) return clamp(from, min, max);
  const steps = Math.round(dy / rowHeight);
  return clamp(from + steps, min, max);
}

/**
 * Visual offset (in rows) for a non-dragged row `i` while a drag moves `from` -> `to`:
 * rows between shift by one slot toward the vacated position.
 */
export function shiftForRow(i: number, from: number, to: number): number {
  'worklet';
  if (from < 0 || from === to || i === from) return 0;
  if (from < to && i > from && i <= to) return -1;
  if (from > to && i >= to && i < from) return 1;
  return 0;
}

/**
 * Auto-scroll speed (points per frame, negative = up) while a dragged row's finger is within `edge`
 * points of the top or bottom of a viewport of height `viewport`. 0 in the middle.
 */
export function autoScrollStep(fingerY: number, viewport: number, edge: number, maxStep: number): number {
  'worklet';
  if (viewport <= 0 || edge <= 0) return 0;
  const e = Math.min(edge, viewport / 3);
  if (fingerY < e) return -maxStep * clamp((e - fingerY) / e, 0, 1);
  if (fingerY > viewport - e) return maxStep * clamp((fingerY - (viewport - e)) / e, 0, 1);
  return 0;
}

/** Applies a move to a plain array (used to mirror optimistic UI and in tests). */
export function moveItem<T>(list: T[], from: number, to: number): T[] {
  if (from === to || from < 0 || from >= list.length) return list;
  const target = clamp(to, 0, list.length - 1);
  const next = list.slice();
  const [it] = next.splice(from, 1);
  next.splice(target, 0, it);
  return next;
}

// ---------------------------------------------------------------------------------------------
// Drag reorder resolution. A drag is planned against the snapshot of upcoming occurrences shown when
// it started, then resolved against the live queue at commit time: the track may have advanced or an
// item may have been removed meanwhile, so positions are re-derived from occurrence ids (never from
// stale indices). The result feeds `player.move(from, to)` (array-move semantics on the whole queue).

export interface DragPlan {
  /** The occurrence being moved. */
  dragged: string;
  /** Occurrence that should end up directly before it (null = first upcoming). */
  before: string | null;
  /** Occurrence that should end up directly after it (null = last). */
  after: string | null;
}

/** Captures where the user dropped `fromPos` (positions within `snapshot`, the upcoming occurrence ids). */
export function planDrag(snapshot: readonly string[], fromPos: number, toPos: number): DragPlan | null {
  const n = snapshot.length;
  if (!Number.isInteger(fromPos) || fromPos < 0 || fromPos >= n) return null;
  const to = clamp(Math.round(toPos), 0, n - 1);
  if (to === fromPos) return null;
  // Moving down places the dragged row after the target. Moving up places it before the target.
  const before = fromPos < to ? to : to - 1;
  const after = fromPos < to ? to + 1 : to;
  return {
    dragged: snapshot[fromPos],
    before: before >= 0 ? snapshot[before] : null,
    after: after < n ? snapshot[after] : null,
  };
}

export interface QueueMove {
  from: number;
  to: number;
}

/**
 * Absolute `player.move` arguments for a plan against the live queue (`occurrenceIds` in queue order,
 * `current` = playing index). Moves stay within the upcoming part. Null when nothing should happen
 * (dragged item gone or already playing/played, anchors gone, or no-op).
 */
export function resolveDragMove(occurrenceIds: readonly string[], current: number, plan: DragPlan): QueueMove | null {
  const n = occurrenceIds.length;
  const from = occurrenceIds.indexOf(plan.dragged);
  if (from < 0 || from <= current) return null;
  const min = current + 1;
  let to: number | null = null;
  if (plan.before === null) {
    to = min;
  } else {
    const p = occurrenceIds.indexOf(plan.before);
    if (p >= 0) to = p > from ? p : p + 1;
  }
  if (to === null && plan.after !== null) {
    const a = occurrenceIds.indexOf(plan.after);
    if (a >= 0) to = a > from ? a - 1 : a;
  }
  if (to === null) return null;
  to = clamp(to, min, n - 1);
  return to === from ? null : { from, to };
}

/** Accessibility Move up / Move down for the upcoming item at absolute `index` (null at the edges). */
export function stepMove(length: number, current: number, index: number, dir: -1 | 1): QueueMove | null {
  if (index <= current || index >= length) return null;
  const to = index + dir;
  if (to <= current || to >= length) return null;
  return { from: index, to };
}

/** Index of an occurrence in the live queue, or -1. */
export function occurrenceIndex(queue: readonly QueueItemLike[], occurrenceId: string): number {
  for (let i = 0; i < queue.length; i++) if (queue[i].occurrenceId === occurrenceId) return i;
  return -1;
}

// ---------------------------------------------------------------------------------------------

/** Song ids in queue order from `from` (inclusive) — used for "Save as playlist" (whole permutation from head). */
export function queueSongIds(queue: QueueItemLike[], from = 0): string[] {
  return queue.slice(Math.max(0, from)).map((q) => q.songId);
}

export function totalDuration(durations: (number | null | undefined)[]): number {
  let s = 0;
  for (const d of durations) if (d && d > 0) s += d;
  return s;
}

/** Default playlist name for a saved queue, e.g. "Queue · Oct 25". */
export function defaultQueuePlaylistName(now: Date, contextTitle?: string | null): string {
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const date = `${months[now.getMonth()]} ${now.getDate()}`;
  return contextTitle ? `${contextTitle} · ${date}` : `Queue · ${date}`;
}

/** Same value as PLAYLIST_MAX_SONGS in features/detail/playlistEdit (checked by a test). */
export const PLAYLIST_WRITE_CAP = 2000;

export const SPEED_STEPS = [0.5, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2] as const;

export function formatRate(r: number): string {
  const v = Math.round(r * 100) / 100;
  return `${Number.isInteger(v) ? v.toFixed(1) : String(v)}×`;
}

/** Index of the speed step closest to `rate`. */
export function nearestSpeedStep(rate: number): number {
  let best = 0;
  for (let i = 1; i < SPEED_STEPS.length; i++) {
    if (Math.abs(SPEED_STEPS[i] - rate) < Math.abs(SPEED_STEPS[best] - rate)) best = i;
  }
  return best;
}

export type RepeatModeLike = 'off' | 'all' | 'one';

export function repeatLabel(mode: RepeatModeLike): string {
  return mode === 'off' ? 'Repeat off' : mode === 'all' ? 'Repeat all' : 'Repeat one';
}

export const SLEEP_PRESETS = [5, 10, 15, 30, 45, 60, 90] as const;

export function sleepPresetLabel(minutes: number): string {
  if (minutes < 60) return `${minutes} minutes`;
  if (minutes === 60) return '1 hour';
  const h = minutes / 60;
  return Number.isInteger(h) ? `${h} hours` : `${Math.floor(h)} hr ${minutes % 60} min`;
}

/** Remaining sleep-timer label from an absolute end time. */
export function sleepRemaining(endsAt: number | null, now: number): string | null {
  if (endsAt == null) return null;
  const ms = endsAt - now;
  if (ms <= 0) return null;
  const totalMin = Math.ceil(ms / 60_000);
  if (totalMin >= 60) {
    const h = Math.floor(totalMin / 60);
    const m = totalMin % 60;
    return m ? `${h} hr ${m} min left` : `${h} hr left`;
  }
  return `${totalMin} min left`;
}

/** Countdown clock for remaining seconds (from player `sleepRemainingSec`): "12:30", "1:02:05". */
export function formatCountdown(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const ss = String(r).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/** Origin facts the player attaches to suggested continuation items (W24). */
export interface ContinuationFacts {
  source?: 'server' | 'library';
  provenance?: 'server-similar' | 'server-top' | 'library-similar' | 'library-fill';
  label?: string;
}

/** Short, honest origin for an autoplay row; null when the player recorded none. */
export function continuationOrigin(item: ContinuationFacts): string | null {
  switch (item.provenance) {
    case 'server-similar':
      return 'Similar, from your server';
    case 'server-top':
      return 'Top song on your server';
    case 'library-similar':
      return 'Related, from your library';
    case 'library-fill':
      return 'From your library';
  }
  if (item.label?.trim()) return item.label.trim();
  if (item.source === 'server') return 'Suggested by your server';
  if (item.source === 'library') return 'From your library';
  return null;
}

/** Second line of an autoplay row: artist, then where the suggestion came from. */
export function autoSubtitleText(item: ContinuationFacts, artist: string | null | undefined): string | undefined {
  const parts = [artist?.trim() || null, continuationOrigin(item)].filter(Boolean);
  return parts.length ? parts.join(' · ') : undefined;
}
