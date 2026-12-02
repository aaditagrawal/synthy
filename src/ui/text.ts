// Pure text helpers for UI components (no react-native imports).

/** Up to two initials from a display name or username ("Abby Sweety" -> "AS", "abbysweety" -> "A"). */
export function initialsFor(name: string | null | undefined): string {
  const clean = (name ?? '').replace(/^@/, '').trim();
  if (!clean) return '?';
  const words = clean.split(/[\s._-]+/).filter(Boolean);
  const first = Array.from(words[0] ?? clean)[0] ?? '?';
  const second = words.length > 1 ? (Array.from(words[words.length - 1])[0] ?? '') : '';
  return (first + second).toUpperCase();
}

/** "m:ss" / "h:mm:ss" for a second count; negative values render with a leading minus ("-3:11"). */
export function formatClock(totalSec: number): string {
  if (!Number.isFinite(totalSec)) return '0:00';
  const neg = totalSec < 0;
  const s = Math.floor(Math.abs(totalSec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const body = h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`;
  return neg ? `-${body}` : body;
}
