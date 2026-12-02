// Random identifiers backed by expo-crypto's CSPRNG (native on iOS/Android,
// crypto.getRandomValues on web). Pure modules that need ids should accept a
// generator parameter instead of importing this file (keeps them bun-testable).

import { getRandomBytes } from 'expo-crypto';

import { bytesToHex } from './hex';

/** `byteCount` random bytes as lowercase hex (2 chars per byte). */
export function randomHex(byteCount = 16): string {
  return bytesToHex(getRandomBytes(byteCount));
}

/** Subsonic token-auth salt: 16 random bytes, 32 hex chars. */
export function newSalt(): string {
  return randomHex(16);
}

/** Unique id for one queue occurrence (repeats of a song get distinct ids). */
export function occurrenceId(): string {
  return randomHex(8);
}

/** Generic short random id (toasts, outbox rows, request ids). */
export function shortId(): string {
  return randomHex(6);
}
