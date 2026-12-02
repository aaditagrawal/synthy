// Pure helpers for the local listening-history screen: day grouping, labels and the play queue.

export interface DayGroupItem {
  type: 'day';
  key: string;
  label: string;
  /** Entries under this header among the rows grouped so far. */
  count: number;
  /** More rows may still belong to this day (last group of a list that has more pages). */
  partial: boolean;
}

export type HistoryListItem<T> = DayGroupItem | { type: 'entry'; key: string; entry: T; index: number };

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const pad2 = (n: number) => String(n).padStart(2, '0');

/** Local calendar day key `YYYY-MM-DD`. */
export function dayKey(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function startOfDay(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** "Today", "Yesterday", weekday within the last week, else "Mon, Oct 5" (+ year when not this year). */
export function dayLabel(ms: number, now: number = Date.now()): string {
  // Rounded so a DST change (23 h / 25 h day) still counts as one calendar day.
  const days = Math.round((startOfDay(now) - startOfDay(ms)) / 86_400_000);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  const d = new Date(ms);
  if (days < 7) return WEEKDAYS[d.getDay()];
  const base = `${WEEKDAYS[d.getDay()].slice(0, 3)}, ${MONTHS[d.getMonth()]} ${d.getDate()}`;
  return d.getFullYear() === new Date(now).getFullYear() ? base : `${base}, ${d.getFullYear()}`;
}

/** Time of day: "14:05", or "2:05 PM" with `hour12`. */
export function timeOfDay(ms: number, hour12 = false): string {
  const d = new Date(ms);
  const h = d.getHours();
  const m = pad2(d.getMinutes());
  if (!hour12) return `${pad2(h)}:${m}`;
  return `${h % 12 === 0 ? 12 : h % 12}:${m} ${h < 12 ? 'AM' : 'PM'}`;
}

/**
 * Groups entries (already sorted newest first) into day sections. `playedAt` may be epoch ms or an
 * ISO string; unparseable entries are skipped, and repeated keys (a page that overlapped the
 * previous one) are dropped so list keys stay unique. With `partialTail`, the last header is
 * flagged as possibly incomplete (more pages to load), so its count should not be shown as final.
 * `index` on entries is the position among kept entries (for "play from here").
 */
export function groupByDay<T>(
  entries: readonly T[],
  playedAt: (e: T) => number | string,
  keyOf: (e: T) => string,
  now = Date.now(),
  opts: { partialTail?: boolean } = {},
): HistoryListItem<T>[] {
  const out: HistoryListItem<T>[] = [];
  const seen = new Set<string>();
  let currentKey: string | null = null;
  let header: DayGroupItem | null = null;
  let index = 0;
  for (const e of entries) {
    const raw = playedAt(e);
    const ms = typeof raw === 'number' ? raw : Date.parse(raw);
    if (!Number.isFinite(ms)) continue;
    const key = keyOf(e);
    if (seen.has(key)) continue;
    seen.add(key);
    const k = dayKey(ms);
    if (k !== currentKey) {
      currentKey = k;
      header = { type: 'day', key: `day:${k}`, label: dayLabel(ms, now), count: 0, partial: false };
      out.push(header);
    }
    if (header) header.count += 1;
    out.push({ type: 'entry', key, entry: e, index: index++ });
  }
  if (opts.partialTail && header) header.partial = true;
  return out;
}

/** "1 play", "12 plays". */
export function playsLabel(n: number): string {
  const v = Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0;
  return `${v.toLocaleString('en-US')} ${v === 1 ? 'play' : 'plays'}`;
}

/**
 * Row subtitle: time played first (so a long artist line never truncates it away), "Skipped" for
 * deliberate skips (honest history), then the artist. Empty parts are left out.
 */
export function historySubtitle(entry: { skipped: boolean }, artist: string, time = ''): string {
  return [time, entry.skipped ? 'Skipped' : '', artist].filter(Boolean).join(' · ');
}

/**
 * Queue for "play from this point": the history in list order with back-to-back repeats of the same
 * song collapsed (a song on repeat is one queue item), and `start` remapped to the collapsed list.
 */
export function historyQueue(songIds: readonly string[], start: number): { ids: string[]; index: number } {
  const ids: string[] = [];
  let index = 0;
  for (let i = 0; i < songIds.length; i++) {
    const id = songIds[i];
    if (!id) continue;
    if (ids[ids.length - 1] !== id) ids.push(id);
    if (i === start) index = ids.length - 1;
  }
  return { ids, index: Math.max(0, Math.min(index, ids.length - 1)) };
}

/** Index of the history row `entryId` in `entries`, or -1. */
export function indexOfEntry(entries: readonly { id: number }[], entryId: number): number {
  for (let i = 0; i < entries.length; i++) if (entries[i].id === entryId) return i;
  return -1;
}
