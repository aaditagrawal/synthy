// Pure logic for Settings › Shared links (parity W18): list labels, expiry choices and checked
// update / revoke that re-read getShares to confirm. Navidrome facts (0.64.2, verified on the
// fixture): `expires=0` keeps the current expiry (it never removes one), and an empty description is
// replaced by a default name taken from the shared music. No React Native imports.

import type { Share } from '@/api/types';
import { formatCount, parseServerDate } from '@/lib/format';

const DAY = 86_400_000;

export interface ShareItem {
  id: string;
  url: string;
  description: string;
  createdAt: number | null;
  expiresAt: number | null;
  lastVisitedAt: number | null;
  visitCount: number;
  songCount: number;
}

export function toShareItems(list: readonly Share[]): ShareItem[] {
  return list
    .filter((s) => !!s.id)
    .map((s) => ({
      id: s.id,
      url: s.url,
      description: (s.description ?? '').trim(),
      createdAt: parseServerDate(s.created),
      expiresAt: parseServerDate(s.expires),
      lastVisitedAt: parseServerDate(s.lastVisited),
      visitCount: Number.isFinite(s.visitCount) ? s.visitCount : 0,
      songCount: s.entry?.length ?? 0,
    }))
    .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
}

/** "Expires in 6 days" / "Expires today" / "Expired" / "No expiry date". */
export function expiryLabel(expiresAt: number | null, now: number): string {
  if (expiresAt === null) return 'No expiry date';
  const left = expiresAt - now;
  if (left <= 0) return 'Expired';
  if (left < DAY) return 'Expires today';
  const days = Math.ceil(left / DAY);
  if (days < 60) return `Expires in ${formatCount(days, 'day')}`;
  const months = Math.round(days / 30);
  if (months < 18) return `Expires in ${formatCount(months, 'month')}`;
  return `Expires in ${formatCount(Math.round(days / 365), 'year')}`;
}

export function isExpired(item: Pick<ShareItem, 'expiresAt'>, now: number): boolean {
  return item.expiresAt !== null && item.expiresAt <= now;
}

/** "12 songs · Expires in 6 days · 3 visits". */
export function shareSubtitle(item: ShareItem, now: number): string {
  const parts = [formatCount(item.songCount, 'song'), expiryLabel(item.expiresAt, now)];
  if (item.visitCount > 0) parts.push(formatCount(item.visitCount, 'visit'));
  return parts.join(' · ');
}

export interface ExpiryChoice {
  key: string;
  label: string;
  ms: number;
}

/** Only future dates: Navidrome cannot remove an expiry, so "Never" is not offered. */
export const EXPIRY_CHOICES: readonly ExpiryChoice[] = [
  { key: 'day', label: '1 day from now', ms: DAY },
  { key: 'week', label: '1 week from now', ms: 7 * DAY },
  { key: 'month', label: '30 days from now', ms: 30 * DAY },
  { key: 'year', label: '1 year from now', ms: 365 * DAY },
];

export interface ShareWriteApi {
  updateShare(id: string, description?: string, expiresMs?: number): Promise<unknown>;
  deleteShare(id: string): Promise<unknown>;
  getShares(): Promise<Share[]>;
}

export type ShareWriteResult = { ok: true; shares: Share[] } | { ok: false; reason: 'rejected' | 'unconfirmed'; message: string; shares?: Share[] };

export const MSG_SHARE_UNCONFIRMED = 'The server did not confirm this change. Refresh to see your shared links.';
/** Expiry readback is rounded by the server; a second of slack is plenty. */
const EXPIRY_SLACK_MS = 1_000;

/**
 * One update (never retried) and a re-read. A non-empty description must read back exactly; an
 * empty one is accepted with whatever default name Navidrome chose.
 */
export async function checkedUpdateShare(
  api: ShareWriteApi,
  id: string,
  change: { description?: string; expiresMs?: number },
  message: (e: unknown) => string,
): Promise<ShareWriteResult> {
  const description = change.description?.trim();
  try {
    await api.updateShare(id, description, change.expiresMs);
  } catch (e) {
    return { ok: false, reason: 'rejected', message: message(e) };
  }
  let after: Share[];
  try {
    after = await api.getShares();
  } catch {
    return { ok: false, reason: 'unconfirmed', message: MSG_SHARE_UNCONFIRMED };
  }
  const s = after.find((x) => x.id === id);
  const descOk = !s ? false : description === undefined || description === '' || (s.description ?? '').trim() === description;
  const exp = s ? parseServerDate(s.expires) : null;
  const expOk = change.expiresMs === undefined || (exp !== null && Math.abs(exp - change.expiresMs) <= EXPIRY_SLACK_MS);
  if (!descOk || !expOk) return { ok: false, reason: 'unconfirmed', message: MSG_SHARE_UNCONFIRMED, shares: after };
  return { ok: true, shares: after };
}

/** Revoke once, then re-read: success only when the link is gone. */
export async function checkedRevokeShare(api: ShareWriteApi, id: string, message: (e: unknown) => string): Promise<ShareWriteResult> {
  try {
    await api.deleteShare(id);
  } catch (e) {
    return { ok: false, reason: 'rejected', message: message(e) };
  }
  let after: Share[];
  try {
    after = await api.getShares();
  } catch {
    return { ok: false, reason: 'unconfirmed', message: MSG_SHARE_UNCONFIRMED };
  }
  if (after.some((x) => x.id === id)) return { ok: false, reason: 'unconfirmed', message: MSG_SHARE_UNCONFIRMED, shares: after };
  return { ok: true, shares: after };
}
