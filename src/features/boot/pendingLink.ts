/**
 * Pure: a deep link opened while signed out (beatly://playlist/<id>) is remembered and opened after sign-in
 * (parity W23). Only known, content-bearing routes are accepted; modal/utility routes, auth screens and unknown
 * paths are dropped. No React Native imports.
 */

/** Routes with one id/name segment after the root. */
const DETAIL_ROOTS = new Set(['album', 'artist', 'playlist', 'genre', 'browse']);
/** Single-segment routes (tabs are reached without their group). */
const PAGE_ROOTS = new Set(['liked', 'downloads', 'history', 'mixes', 'notifications', 'queue', 'radio', 'search', 'library', 'profile']);
const MAX_SEGMENT = 200;

/** A remembered link older than this is stale (the user gave up and came back later). */
export const PENDING_LINK_TTL_MS = 15 * 60_000;

function decode(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

function validSegment(raw: string): string | null {
  const s = decode(raw);
  if (s === null || !s.trim() || s.length > MAX_SEGMENT || /[\u0000-\u001f\u007f]/.test(s)) return null;
  return encodeURIComponent(s);
}

/** The href to open after sign-in for a signed-out pathname (groups already stripped), or null. */
export function pendingHref(pathname: string): string | null {
  const path = pathname.split('?')[0].split('#')[0];
  const parts = path.split('/').filter(Boolean);
  if (!parts.length) return null;
  const [root, ...rest] = parts;
  let ok = false;
  if (DETAIL_ROOTS.has(root)) ok = rest.length === 1;
  else if (root === 'settings') ok = rest.length <= 1;
  else if (PAGE_ROOTS.has(root)) ok = rest.length === 0;
  if (!ok) return null;
  const encoded = rest.map(validSegment);
  if (encoded.some((s) => s === null)) return null;
  return `/${[root, ...encoded].join('/')}`;
}

export interface PendingLink {
  href: string;
  at: number;
}

/** The link to open now, if it is still fresh. */
export function freshPending(link: PendingLink | null, now: number): string | null {
  if (!link) return null;
  const age = now - link.at;
  return age >= 0 && age <= PENDING_LINK_TTL_MS ? link.href : null;
}
