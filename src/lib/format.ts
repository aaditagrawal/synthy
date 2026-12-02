// Display formatting: durations, times, server dates, relative dates, counts, sizes and
// audio specs. Pure and deterministic (no Intl dependency; English copy, sentence case).

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const pad2 = (n: number) => (n < 10 ? `0${n}` : String(n));

function safeSeconds(sec: number | null | undefined): number {
  return typeof sec === 'number' && Number.isFinite(sec) && sec > 0 ? sec : 0;
}

/** Track/elapsed time: "3:07", "12:45", "1:02:03". Fractions are floored. */
export function formatDuration(sec: number | null | undefined): string {
  const total = Math.floor(safeSeconds(sec));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0 ? `${h}:${pad2(m)}:${pad2(s)}` : `${m}:${pad2(s)}`;
}

/** Remaining time for a scrubber: "-1:23". */
export function formatRemaining(positionSec: number, durationSec: number): string {
  const left = Math.max(0, Math.ceil(safeSeconds(durationSec) - safeSeconds(positionSec)));
  return `-${formatDuration(left)}`;
}

/** Collection length: "45 min", "1 hr 12 min", "2 hr", "Under a minute" (0 -> ""). */
export function formatTotalDuration(sec: number | null | undefined): string {
  const total = Math.round(safeSeconds(sec));
  if (total === 0) return '';
  if (total < 60) return 'Under a minute';
  const minutes = Math.round(total / 60);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m} min`;
  return m === 0 ? `${h} hr` : `${h} hr ${m} min`;
}

/** "1,234". */
export function formatNumber(n: number): string {
  if (!Number.isFinite(n)) return '0';
  const sign = n < 0 ? '-' : '';
  const [int, frac] = Math.abs(n).toString().split('.');
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return sign + grouped + (frac ? `.${frac}` : '');
}

/** "1 song", "2,044 songs". `plural` defaults to singular + "s". */
export function formatCount(n: number, singular: string, plural = `${singular}s`): string {
  const v = Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0;
  return `${formatNumber(v)} ${v === 1 ? singular : plural}`;
}

/** Compact stat: 999, "1.2K", "12K", "3.4M". */
export function formatCompact(n: number): string {
  const v = Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0;
  if (v < 1000) return String(v);
  const [div, suffix] = v < 1_000_000 ? [1000, 'K'] : v < 1_000_000_000 ? [1_000_000, 'M'] : [1_000_000_000, 'B'];
  const x = v / div;
  const s = x < 10 ? (Math.floor(x * 10) / 10).toFixed(1).replace(/\.0$/, '') : String(Math.floor(x));
  return `${s}${suffix}`;
}

/** "512 KB", "12.3 MB", "1.25 GB" (binary units, labelled conventionally). */
export function formatBytes(bytes: number | null | undefined): string {
  const b = typeof bytes === 'number' && Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  if (b < 1024) return `${Math.round(b)} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = b / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  const digits = i === 0 ? (v >= 10 ? 0 : 1) : v >= 100 ? 0 : v >= 10 ? 1 : 2;
  // Drop trailing zeros of the fraction only ("1.50" -> "1.5", "2.00" -> "2", "100" stays).
  const text = v.toFixed(digits).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
  return `${text} ${units[i]}`;
}

/** "320 kbps" ("" when unknown). */
export function formatBitrate(kbps: number | null | undefined): string {
  return kbps && kbps > 0 ? `${Math.round(kbps)} kbps` : '';
}

/** "44.1 kHz", "96 kHz" ("" when unknown). */
export function formatSampleRate(hz: number | null | undefined): string {
  if (!hz || hz <= 0) return '';
  const k = hz / 1000;
  return `${Number.isInteger(k) ? k : k.toFixed(1).replace(/\.0$/, '')} kHz`;
}

/** "FLAC · 24-bit · 96 kHz", "MP3 · 320 kbps". Only facts the server supplied. */
export function formatAudioSpec(s: {
  suffix?: string | null;
  bitRate?: number | null;
  bitDepth?: number | null;
  samplingRate?: number | null;
}): string {
  const parts: string[] = [];
  if (s.suffix) parts.push(s.suffix.toUpperCase());
  if (s.bitDepth && s.bitDepth > 0) parts.push(`${s.bitDepth}-bit`);
  const rate = formatSampleRate(s.samplingRate);
  if (rate) parts.push(rate);
  if (!s.bitDepth) {
    const br = formatBitrate(s.bitRate);
    if (br) parts.push(br);
  }
  return parts.join(' · ');
}

/**
 * Parses a server timestamp (RFC 3339 with 0–9 fractional digits) to epoch ms. Returns null
 * for empty values and Go's zero time ("0001-01-01T00:00:00Z", which means "unset").
 */
export function parseServerDate(value: string | null | undefined): number | null {
  if (!value) return null;
  if (value.startsWith('0001-01-01')) return null;
  // Trim fractional seconds to milliseconds for consistent parsing across JS engines.
  const normalized = value.replace(/(\.\d{3})\d+/, '$1');
  const ms = Date.parse(normalized);
  return Number.isNaN(ms) ? null : ms;
}

function sameLocalDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/** "Mar 4" (this year) or "Mar 4, 2024". */
export function formatShortDate(ms: number, now = Date.now()): string {
  const d = new Date(ms);
  const base = `${MONTHS[d.getMonth()]} ${d.getDate()}`;
  return d.getFullYear() === new Date(now).getFullYear() ? base : `${base}, ${d.getFullYear()}`;
}

/**
 * "Just now", "5 min ago", "3 hr ago", "Yesterday", "4 days ago", then a short date.
 * Future times (clock skew) read as "Just now".
 */
export function formatRelative(ms: number | null | undefined, now = Date.now()): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return '';
  const diff = now - ms;
  if (diff < 60_000) return 'Just now';
  const min = Math.floor(diff / 60_000);
  if (min < 60) return `${min} min ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24 && sameLocalDay(new Date(ms), new Date(now))) return `${hr} hr ago`;
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  if (sameLocalDay(new Date(ms), yesterday)) return 'Yesterday';
  if (hr < 24) return `${hr} hr ago`;
  const days = Math.max(2, Math.round(diff / 86_400_000));
  if (days < 7) return `${days} days ago`;
  return formatShortDate(ms, now);
}

/** OpenSubsonic ItemDate: "2015", "Mar 2015", "Mar 4, 2015" ("" when unknown). */
export function formatItemDate(d: { year?: number; month?: number; day?: number } | null | undefined): string {
  if (!d?.year) return '';
  if (!d.month || d.month < 1 || d.month > 12) return String(d.year);
  const mon = MONTHS[d.month - 1];
  return d.day ? `${mon} ${d.day}, ${d.year}` : `${mon} ${d.year}`;
}

/** Sleep-timer style countdown "12:05" from ms remaining. */
export function formatCountdown(msLeft: number): string {
  return formatDuration(Math.ceil(Math.max(0, msLeft) / 1000));
}
