/** Up to two initials for an avatar ("Abby Sweety" → "AS", "shear" → "S"). Pure. */
export function initialsFor(name: string): string {
  const words = name
    .trim()
    .split(/[\s._-]+/)
    .filter(Boolean);
  if (!words.length) return '?';
  const first = Array.from(words[0])[0] ?? '';
  const second = words.length > 1 ? (Array.from(words[words.length - 1])[0] ?? '') : '';
  return (first + second).toUpperCase();
}

/** "Hello, {first name}" — the first word of a display name, or the username. */
export function greetingName(displayName: string): string {
  const first = displayName.trim().split(/\s+/)[0];
  return first || displayName;
}
