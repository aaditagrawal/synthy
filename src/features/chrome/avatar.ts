/**
 * Pure: does the server have a real avatar for this account (parity W23)? Navidrome's getAvatar returns a generic
 * placeholder image (a record icon) unless Gravatar is enabled, in which case it redirects to Gravatar; showing the
 * placeholder would hide the initials for no reason. So for Navidrome only a Gravatar image counts as a configured
 * avatar. Other Subsonic servers serve the user's uploaded image (or an error) directly. The api's
 * `fetchAvatarImage` has already validated the bytes and reports where they came from. No React Native imports.
 */
import type { AvatarImage } from '@/api/avatarCore';

export interface AvatarRecord {
  available: boolean;
  checkedAt: number;
}

/** Re-check a known answer weekly (a user can turn Gravatar on/off or upload an image). */
export const AVATAR_RECHECK_MS = 7 * 86_400_000;

export function avatarAvailable(serverType: string, source: AvatarImage['source']): boolean {
  if (serverType.trim().toLowerCase() === 'navidrome') return source === 'gravatar';
  return true;
}

export function parseAvatarRecord(raw: string | null): AvatarRecord | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<AvatarRecord>;
    return typeof v.available === 'boolean' && typeof v.checkedAt === 'number' && Number.isFinite(v.checkedAt)
      ? { available: v.available, checkedAt: v.checkedAt }
      : null;
  } catch {
    return null;
  }
}

/** A probe is due when nothing is known yet or the answer is older than a week. */
export function avatarCheckDue(record: AvatarRecord | null, now: number): boolean {
  return record === null || now - record.checkedAt >= AVATAR_RECHECK_MS || now < record.checkedAt;
}
