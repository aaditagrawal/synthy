// Pure, synchronous URL and cache-key builders. URLs built here carry u/t/s and are
// credentials: build them at the last moment and never persist or log them.
// Cache keys never contain credentials.

import type { Account, Params } from './types';

export const API_VERSION = '1.16.1';
export const CLIENT_NAME = 'Synthy';

export type CoverSize = 96 | 160 | 300 | 600 | 1200;
export const COVER_SIZES: readonly CoverSize[] = [96, 160, 300, 600, 1200];

export type TranscodeFormat = 'opus' | 'mp3' | 'aac';
export type StreamQuality =
  | { kind: 'original' }
  | { kind: 'transcode'; format: TranscodeFormat; maxBitRate: number };

/** Minimal account shape needed to sign a request. */
export type AuthAccount = Pick<Account, 'baseUrl' | 'username' | 'salt' | 'token'>;

/** Encodes a value the same way on every platform (no reliance on RN's URLSearchParams). */
function enc(value: string): string {
  return encodeURIComponent(value);
}

/** Appends `params` to `pairs`, repeating keys for arrays and skipping null/undefined. */
export function appendParams(pairs: [string, string][], params?: Params): [string, string][] {
  if (!params) return pairs;
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue;
    if (Array.isArray(value)) {
      for (const item of value) pairs.push([key, String(item)]);
    } else {
      pairs.push([key, String(value)]);
    }
  }
  return pairs;
}

export function authPairs(a: AuthAccount, clientName = CLIENT_NAME): [string, string][] {
  return [
    ['u', a.username],
    ['t', a.token],
    ['s', a.salt],
    ['v', API_VERSION],
    ['c', clientName],
    ['f', 'json'],
  ];
}

export function encodePairs(pairs: readonly [string, string][]): string {
  return pairs.map(([k, v]) => `${enc(k)}=${enc(v)}`).join('&');
}

/** `{base}/rest/{method}` without a query string. */
export function restEndpoint(baseUrl: string, method: string): string {
  return `${baseUrl}/rest/${method}`;
}

/** Fully signed REST URL. Auth params first, then method params, in insertion order (byte-stable). */
export function restUrl(a: AuthAccount, method: string, params?: Params, clientName = CLIENT_NAME): string {
  const pairs = appendParams(authPairs(a, clientName), params);
  return `${restEndpoint(a.baseUrl, method)}?${encodePairs(pairs)}`;
}

/** Stable short id for a quality, used in cache keys and download rows. */
export function qualityKey(q: StreamQuality): string {
  return q.kind === 'original' ? 'original' : `${q.format}-${q.maxBitRate}`;
}

export function isOriginal(q: StreamQuality): q is { kind: 'original' } {
  return q.kind === 'original';
}

/**
 * Stream URL. Original = `format=raw&maxBitRate=0` (maxBitRate=0 alone does not disable a
 * player-level transcode). `timeOffset` only works when transcoding (transcodeOffset ext);
 * raw files seek with HTTP Range instead, so it is never sent for original.
 */
export function streamUrl(
  a: AuthAccount,
  songId: string,
  q: StreamQuality,
  opts?: { timeOffsetSec?: number; clientName?: string },
): string {
  const params: Params =
    q.kind === 'original'
      ? { id: songId, format: 'raw', maxBitRate: 0 }
      : {
          id: songId,
          format: q.format,
          maxBitRate: Math.max(0, Math.round(q.maxBitRate)),
          timeOffset:
            opts?.timeOffsetSec && opts.timeOffsetSec > 0 ? Math.floor(opts.timeOffsetSec) : undefined,
        };
  return restUrl(a, 'stream', params, opts?.clientName);
}

/**
 * Download URL. Original uses `/rest/download?id` (raw file, Range-resumable, unaffected by
 * player transcoding unless the server forces AutoTranscodeDownload); transcodes use `stream`.
 */
export function downloadUrl(a: AuthAccount, songId: string, q: StreamQuality, clientName?: string): string {
  if (q.kind === 'original') return restUrl(a, 'download', { id: songId }, clientName);
  return restUrl(a, 'stream', { id: songId, format: q.format, maxBitRate: Math.round(q.maxBitRate) }, clientName);
}

export function coverArtUrl(a: AuthAccount, coverArtId: string, size: CoverSize, clientName?: string, revision?: string): string {
  return restUrl(a, 'getCoverArt', { id: coverArtId, size, _rill: revision || undefined }, clientName);
}

/** Account-scoped, credential-free image cache key. */
export function coverCacheKey(a: Pick<Account, 'id'>, coverArtId: string, size: CoverSize): string {
  return `${a.id}:cover:${coverArtId}:${size}`;
}

/** Account-scoped, credential-free stream cache key. */
export function streamCacheKey(a: Pick<Account, 'id'>, songId: string, q: StreamQuality): string {
  return `${a.id}:stream:${songId}:${qualityKey(q)}`;
}

export function avatarUrl(a: AuthAccount, username = a.username, clientName?: string): string {
  return restUrl(a, 'getAvatar', { username }, clientName);
}

export function avatarCacheKey(a: Pick<Account, 'id' | 'username'>, username = a.username): string {
  return `${a.id}:avatar:${username}`;
}

/** Negotiated token is opaque and short-lived; never persist this URL or use it as a cache key. */
export function transcodeStreamUrl(a: AuthAccount, mediaId: string, transcodeParams: string,
  opts: { offsetSec?: number; clientName?: string } = {}): string {
  return restUrl(a, 'getTranscodeStream', { mediaId, mediaType: 'song', transcodeParams,
    offset: typeof opts.offsetSec === 'number' && Number.isFinite(opts.offsetSec) ? Math.max(0, opts.offsetSec) : undefined }, opts.clientName);
}

/** Smallest bucket at least `factor` x the display size in points (default 2.5x). */
export function pickCoverSize(displayPt: number, factor = 2.5): CoverSize {
  const wanted = displayPt * factor;
  for (const size of COVER_SIZES) if (size >= wanted) return size;
  return 1200;
}

const CREDENTIAL_KEYS = new Set(['u', 't', 's', 'p', 'jwt', 'apikey', 'api_key', 'token', 'password', 'transcodeparams']);

/** Removes credential query params (u,t,s,p,jwt,apiKey,token) and userinfo from a URL. */
export function stripCredentials(url: string): string {
  const hashAt = url.indexOf('#');
  const noHash = hashAt >= 0 ? url.slice(0, hashAt) : url;
  const q = noHash.indexOf('?');
  const base = (q >= 0 ? noHash.slice(0, q) : noHash).replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@]*@/i, '$1');
  if (q < 0) return base;
  const kept = noHash
    .slice(q + 1)
    .split('&')
    .filter((part) => {
      if (!part) return false;
      const eq = part.indexOf('=');
      const rawKey = eq >= 0 ? part.slice(0, eq) : part;
      let key = rawKey;
      try {
        key = decodeURIComponent(rawKey);
      } catch {
        // keep the raw key
      }
      return !CREDENTIAL_KEYS.has(key.toLowerCase());
    });
  return kept.length ? `${base}?${kept.join('&')}` : base;
}
