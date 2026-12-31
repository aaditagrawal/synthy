// Pure download policy: gates, failure classification, retry/backoff state machine, body sniffing,
// file naming, pin reconciliation and summaries. No React Native or Expo imports so it runs under
// `bun test`. Behaviour follows prior-art §c (Side A) adapted to Expo; copy strings are the
// accepted ones from prior-art §c.2 / §f.3.

import type { StreamQuality } from '../api/urls';

export type DownloadStatus = 'queued' | 'downloading' | 'ready' | 'failed' | 'cancelled' | 'paused';
export type DownloadGate =
  | 'ok'
  | 'waitingNetwork'
  | 'waitingWifi'
  | 'storageLow'
  | 'paused'
  | 'offlineMode'
  /** The server rejected the stored credentials; the drain stops until the user signs in again. */
  | 'signIn';
export type NetworkType = 'wifi' | 'cellular' | 'ethernet' | 'other' | 'none' | 'unknown';
export type PinKind = 'album' | 'playlist' | 'liked';

/**
 * Why a transfer stopped. `transient` is retried with backoff; `storage` is a constraint stop that
 * does not use the retry budget; everything else is terminal until the user retries.
 */
export type FailureKind =
  | 'transient'
  | 'interrupted'
  | 'signIn'
  | 'forbidden'
  | 'missing'
  | 'invalid'
  | 'storage'
  | 'fileMissing'
  | 'notRetryable'
  | 'sourceUnavailable';

export const DOWNLOAD_CONCURRENCY = 3;
export const MAX_TRANSIENT_RETRIES = 3;
export const RETRY_BACKOFF_MS: readonly number[] = [30_000, 60_000, 120_000];
/** Below this much free space the queue stops with "Storage low". */
export const STORAGE_LOW_BYTES = 200 * 1024 * 1024;
/** Extra free space required on top of a known file size before a transfer starts. */
export const STORAGE_HEADROOM_BYTES = 8 * 1024 * 1024;
/** Progress is published at most this often (≤ 4 updates per second). */
export const PROGRESS_INTERVAL_MS = 250;
/** Bytes read from the start of a finished transfer to validate it. */
export const SNIFF_BYTES = 4096;
export const ART_SIZE = 600;
export const MAX_ART_BYTES = 8 * 1024 * 1024;
/** Download rows tagged with this key were requested directly, not through a pinned collection. */
export const MANUAL_PIN = 'manual';

// ---------------------------------------------------------------------------------------------
// Copy

export const GATE_TEXT: Record<DownloadGate, string | null> = {
  ok: null,
  waitingNetwork: 'Waiting for connection',
  waitingWifi: 'Waiting for Wi-Fi',
  storageLow: 'Storage low',
  paused: 'Paused',
  offlineMode: 'Offline mode is on',
  signIn: 'Sign in again to continue downloads',
};

export const FAILURE_TEXT: Record<FailureKind, string> = {
  transient: 'Retrying',
  interrupted: 'Transfer interrupted. Check source, connection and storage, then retry.',
  signIn: 'Sign-in was rejected. Sign in to your server again, then retry.',
  forbidden: 'This account is not allowed to download this music.',
  missing: 'This song is no longer on the server.',
  invalid: 'The server did not send playable audio. Check the server, then retry.',
  storage: 'Storage low. Free up space, then retry.',
  fileMissing: 'The downloaded file is missing. Add it again from your library.',
  notRetryable: 'This download cannot be retried. Download it again from your library.',
  sourceUnavailable: 'Original source unavailable. Reconnect and sync that source, then retry.',
};

/** Short badge words for compact rows (prior-art "SIGN-IN · EDIT SOURCE", "NOT ON SERVER"). */
export const FAILURE_SHORT: Record<FailureKind, string> = {
  transient: 'Retrying',
  interrupted: 'Interrupted',
  signIn: 'Sign-in needed',
  forbidden: 'Not allowed',
  missing: 'Not on server',
  invalid: 'Not playable audio',
  storage: 'Storage low',
  fileMissing: 'File missing',
  notRetryable: 'Download again',
  sourceUnavailable: 'Source unavailable',
};

export function isFailureKind(value: unknown): value is FailureKind {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(FAILURE_TEXT, value);
}

// ---------------------------------------------------------------------------------------------
// Network

/** Maps expo-network's NetworkStateType string to the app's coarse type. */
export function mapNetworkType(raw: string | undefined | null): NetworkType {
  switch (raw) {
    case 'WIFI':
      return 'wifi';
    case 'CELLULAR':
      return 'cellular';
    case 'ETHERNET':
      return 'ethernet';
    case 'NONE':
      return 'none';
    case 'BLUETOOTH':
    case 'WIMAX':
    case 'VPN':
    case 'OTHER':
      return 'other';
    default:
      return 'unknown';
  }
}

export interface NetworkSnapshot {
  online: boolean;
  type: NetworkType;
  /** null when the transport cannot tell (expo-network exposes no metered flag). */
  metered: boolean | null;
}

/**
 * `online` follows `isConnected`, not `isInternetReachable`: a Tailscale/LAN server stays reachable
 * on networks the OS has not validated for the public internet. An unknown connection state is
 * treated as online so an unobservable value never blocks the queue.
 */
export function deriveNetwork(state: { type?: string | null; isConnected?: boolean | null }): NetworkSnapshot {
  const type = mapNetworkType(state.type);
  const online = type === 'none' ? false : state.isConnected !== false;
  const metered = type === 'cellular' ? true : type === 'wifi' || type === 'ethernet' ? false : null;
  return { online, type: online ? type : 'none', metered: online ? metered : null };
}

// ---------------------------------------------------------------------------------------------
// Gate

export interface GateInput {
  online: boolean;
  metered: boolean | null;
  downloadOverCellular: boolean;
  offlineMode: boolean;
  paused: boolean;
  /** null when free space cannot be read. */
  availableBytes: number | null;
  /** The server rejected the current credentials during a transfer. */
  authBlocked?: boolean;
}

/**
 * The observed reason the queue cannot drain, in priority order. Wi-Fi-only blocks only on an
 * observed metered connection: an unknown transport is not guessed to be cellular.
 */
export function computeGate(i: GateInput): DownloadGate {
  if (i.offlineMode) return 'offlineMode';
  if (i.paused) return 'paused';
  if (!i.online) return 'waitingNetwork';
  if (i.authBlocked) return 'signIn';
  if (!i.downloadOverCellular && i.metered === true) return 'waitingWifi';
  if (i.availableBytes !== null && i.availableBytes < STORAGE_LOW_BYTES) return 'storageLow';
  return 'ok';
}

/** Space check before a single transfer starts (known size + headroom, never below the low mark). */
export function hasRoomFor(availableBytes: number | null, expectedBytes: number | null | undefined): boolean {
  if (availableBytes === null) return true;
  const need = Math.max(STORAGE_LOW_BYTES, STORAGE_HEADROOM_BYTES + (expectedBytes && expectedBytes > 0 ? expectedBytes : 0));
  return availableBytes >= need;
}

// ---------------------------------------------------------------------------------------------
// Failure classification

export function classifyHttpStatus(status: number): FailureKind {
  if (status === 408 || status === 429 || (status >= 500 && status <= 599)) return 'transient';
  if (status === 401) return 'signIn';
  if (status === 403) return 'forbidden';
  if (status === 404 || status === 410) return 'missing';
  return 'invalid';
}

export function classifySubsonicCode(code: number): FailureKind {
  if (code >= 40 && code <= 44) return 'signIn';
  if (code === 50 || code === 60) return 'forbidden';
  if (code === 70) return 'missing';
  return 'invalid';
}

/** Native download errors carry the status as "HTTP <code>" (Android and iOS). */
export function parseHttpStatus(message: string): number | null {
  const m = /\bHTTP\s+(\d{3})\b/i.exec(message);
  return m ? Number(m[1]) : null;
}

/** Classifies an error thrown by a native download task. */
export function classifyThrown(err: unknown): FailureKind | 'cancelled' {
  const name = typeof err === 'object' && err !== null ? String((err as { name?: unknown }).name ?? '') : '';
  const message = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  if (name === 'AbortError' || /\bcancel(?:l)?ed\b/i.test(message)) return 'cancelled';
  const status = parseHttpStatus(message);
  if (status !== null) return classifyHttpStatus(status);
  if (/ENOSPC|no space left|not enough (?:free )?space|disk (?:is )?full|insufficient storage|out of space/i.test(message)) {
    return 'storage';
  }
  // Connection resets, timeouts, DNS failures and other IO errors.
  return 'transient';
}

// ---------------------------------------------------------------------------------------------
// Body sniffing (DownloadTask exposes no response headers, so validate the bytes)

export type SniffResult =
  | { kind: 'empty' }
  | { kind: 'audio' }
  | { kind: 'image' }
  | { kind: 'subsonicError'; code: number; message: string }
  | { kind: 'text' }
  | { kind: 'binary' };

function ascii(bytes: Uint8Array, start: number, length: number): string {
  let out = '';
  const end = Math.min(bytes.length, start + length);
  for (let i = start; i < end; i++) out += String.fromCharCode(bytes[i]);
  return out;
}

function latin1(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]);
  return out;
}

function parseSubsonicError(text: string): { code: number; message: string } | null {
  try {
    const parsed = JSON.parse(text) as { 'subsonic-response'?: { status?: string; error?: { code?: unknown; message?: unknown } } };
    const err = parsed?.['subsonic-response']?.error;
    if (err && typeof err.code === 'number') {
      return { code: err.code, message: typeof err.message === 'string' ? err.message : '' };
    }
  } catch {
    // Truncated prefix or XML: fall through to pattern matching.
  }
  const json = /"code"\s*:\s*(\d+)/.exec(text);
  if (json) {
    const msg = /"message"\s*:\s*"([^"]*)"/.exec(text);
    return { code: Number(json[1]), message: msg ? msg[1] : '' };
  }
  const xml = /<error\b[^>]*\bcode\s*=\s*["'](\d+)["']/i.exec(text);
  if (xml) {
    const msg = /<error\b[^>]*\bmessage\s*=\s*["']([^"']*)["']/i.exec(text);
    return { code: Number(xml[1]), message: msg ? msg[1] : '' };
  }
  return null;
}

function isMostlyText(bytes: Uint8Array): boolean {
  const n = Math.min(bytes.length, 512);
  if (n === 0) return false;
  let printable = 0;
  for (let i = 0; i < n; i++) {
    const b = bytes[i];
    if (b === 0x09 || b === 0x0a || b === 0x0d || (b >= 0x20 && b <= 0x7e)) printable++;
    else if (b === 0) return false;
  }
  return printable / n >= 0.95;
}

/** Classifies the first bytes of a downloaded body. */
export function sniff(bytes: Uint8Array): SniffResult {
  if (bytes.length === 0) return { kind: 'empty' };
  const b = bytes;
  const at = (i: number) => (i < b.length ? b[i] : -1);

  // Images first: JPEG's FF D8 must not be mistaken for an MPEG frame sync.
  if (at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff) return { kind: 'image' };
  if (at(0) === 0x89 && ascii(b, 1, 3) === 'PNG') return { kind: 'image' };
  if (ascii(b, 0, 4) === 'GIF8') return { kind: 'image' };
  if (ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WEBP') return { kind: 'image' };

  const head4 = ascii(b, 0, 4);
  if (
    ascii(b, 0, 3) === 'ID3' ||
    head4 === 'fLaC' ||
    head4 === 'OggS' ||
    (head4 === 'RIFF' && ascii(b, 8, 4) === 'WAVE') ||
    (head4 === 'FORM' && ['AIFF', 'AIFC'].includes(ascii(b, 8, 4))) ||
    head4 === 'MAC ' ||
    head4 === 'wvpk' ||
    head4 === 'DSD ' ||
    head4 === 'FRM8' ||
    head4 === 'TTA1' ||
    head4 === 'MPCK' ||
    ascii(b, 0, 3) === 'MP+' ||
    ascii(b, 4, 4) === 'ftyp' ||
    (at(0) === 0x30 && at(1) === 0x26 && at(2) === 0xb2 && at(3) === 0x75) || // ASF / WMA
    (at(0) === 0xff && at(1) >= 0 && (at(1) & 0xe0) === 0xe0) // MPEG audio / ADTS AAC frame sync
  ) {
    return { kind: 'audio' };
  }

  // Skip a UTF-8 BOM and leading whitespace before looking for a JSON/XML document.
  let i = 0;
  if (at(0) === 0xef && at(1) === 0xbb && at(2) === 0xbf) i = 3;
  while (i < b.length && (b[i] === 0x20 || b[i] === 0x09 || b[i] === 0x0a || b[i] === 0x0d)) i++;
  const first = at(i);
  if (first === 0x7b /* { */ || first === 0x5b /* [ */ || first === 0x3c /* < */) {
    const parsed = parseSubsonicError(latin1(b.subarray(i)));
    if (parsed) return { kind: 'subsonicError', code: parsed.code, message: parsed.message };
    return { kind: 'text' };
  }
  if (isMostlyText(b)) return { kind: 'text' };
  return { kind: 'binary' };
}

export type Validation = { ok: true } | { ok: false; failure: FailureKind };

/**
 * Accepts recognised audio containers of non-zero size whose length
 * matches the announced length. JSON/XML/text bodies are rejected; Subsonic error documents are
 * classified by their code.
 */
export function validateAudioBody(s: SniffResult, sizeBytes: number, expectedBytes: number | null, contentType?: string): Validation {
  if (s.kind === 'subsonicError') return { ok: false, failure: classifySubsonicCode(s.code) };
  if (sizeBytes < 32 || s.kind === 'empty') return { ok: false, failure: 'invalid' };
  if (s.kind !== 'audio') return { ok: false, failure: 'invalid' };
  const mime = contentType?.split(';')[0].trim().toLowerCase();
  if (mime && !mime.startsWith('audio/') && !['application/octet-stream', 'binary/octet-stream', 'application/ogg', 'video/mp4', 'video/x-ms-asf'].includes(mime)) {
    return { ok: false, failure: 'invalid' };
  }
  // A short body after a "successful" transfer is a cut connection: retry it.
  if (expectedBytes !== null && expectedBytes > 0 && sizeBytes !== expectedBytes) return { ok: false, failure: 'transient' };
  return { ok: true };
}

export function validateImageBody(s: SniffResult, sizeBytes: number): boolean {
  return s.kind === 'image' && sizeBytes > 0 && sizeBytes <= MAX_ART_BYTES;
}

// ---------------------------------------------------------------------------------------------
// Retry state machine

/** Backoff before retry number `attempt` (1-based), or null when the budget is spent. */
export function backoffDelayMs(attempt: number): number | null {
  if (attempt < 1 || attempt > MAX_TRANSIENT_RETRIES) return null;
  return RETRY_BACKOFF_MS[Math.min(attempt, RETRY_BACKOFF_MS.length) - 1];
}

export type FailureOutcome =
  /** Transient: re-queued with a stored deadline; the drain holds until then. */
  | { status: 'queued'; attempts: number; retryAt: number; error: 'transient'; holdDrainUntil: number }
  /** Constraint stop (storage): re-queued without spending the retry budget. */
  | { status: 'queued'; attempts: number; retryAt: null; error: null; holdDrainUntil: null }
  /** Terminal until the user retries. */
  | { status: 'failed'; attempts: number; retryAt: null; error: FailureKind; holdDrainUntil: null };

export function onFailure(attempts: number, kind: FailureKind, now: number): FailureOutcome {
  if (kind === 'storage') {
    return { status: 'queued', attempts, retryAt: null, error: null, holdDrainUntil: null };
  }
  if (kind === 'transient') {
    const next = attempts + 1;
    const delay = backoffDelayMs(next);
    if (delay === null) {
      return { status: 'failed', attempts: next, retryAt: null, error: 'interrupted', holdDrainUntil: null };
    }
    const retryAt = now + delay;
    return { status: 'queued', attempts: next, retryAt, error: 'transient', holdDrainUntil: retryAt };
  }
  return { status: 'failed', attempts, retryAt: null, error: kind, holdDrainUntil: null };
}

/** Status a persisted row takes on cold start: no partial resume across restarts. */
export function restoredStatus(status: DownloadStatus): DownloadStatus {
  return status === 'downloading' || status === 'paused' ? 'queued' : status;
}

export interface QueueCandidate {
  songId: string;
  status: DownloadStatus;
  retryAt: number | null;
  /** Enqueue order (lower first). */
  order: number;
}

/** Next rows to start: queued, not already active, deadline passed, in enqueue order. */
export function pickNext(
  rows: Iterable<QueueCandidate>,
  active: ReadonlySet<string>,
  now: number,
  slots: number,
): string[] {
  if (slots <= 0) return [];
  // One pass keeping the `slots` earliest entries (ties keep input order, like a stable sort).
  const best: QueueCandidate[] = [];
  for (const r of rows) {
    if (r.status !== 'queued' || active.has(r.songId)) continue;
    if (r.retryAt !== null && r.retryAt > now) continue;
    if (best.length >= slots && r.order >= best[best.length - 1].order) continue;
    let at = best.length;
    while (at > 0 && best[at - 1].order > r.order) at--;
    best.splice(at, 0, r);
    if (best.length > slots) best.pop();
  }
  return best.map((r) => r.songId);
}

/** Earliest future moment something becomes startable (retry deadline or drain hold), or null. */
export function nextWakeAt(rows: Iterable<QueueCandidate>, now: number, holdUntil: number | null): number | null {
  let wake: number | null = holdUntil !== null && holdUntil > now ? holdUntil : null;
  for (const r of rows) {
    if (r.status !== 'queued' || r.retryAt === null || r.retryAt <= now) continue;
    if (wake === null || r.retryAt < wake) wake = r.retryAt;
  }
  return wake;
}

// ---------------------------------------------------------------------------------------------
// Readouts

/**
 * The readable state of one row. Queue words come from the observed gate, never from a
 * preference (prior-art §c.2).
 */
export function rowLabel(
  row: { status: DownloadStatus; retryAt: number | null; error: FailureKind | null },
  gate: DownloadGate,
  now: number,
  anyActive: boolean,
): string {
  switch (row.status) {
    case 'ready':
      return 'Saved';
    case 'downloading':
      return 'Downloading';
    case 'paused':
      return 'Paused';
    case 'cancelled':
      return 'Cancelled';
    case 'failed':
      return FAILURE_TEXT[row.error ?? 'interrupted'];
    case 'queued': {
      const gateText = GATE_TEXT[gate];
      if (gateText) return gateText;
      if (row.retryAt !== null && row.retryAt > now) return 'Retrying';
      return anyActive ? 'Up next' : 'Queued';
    }
  }
}

export interface SummaryCounts {
  readyCount: number;
  readyBytes: number;
  activeCount: number;
  queuedCount: number;
  failedCount: number;
}

export function summarize(rows: Iterable<{ status: DownloadStatus; bytes: number }>): SummaryCounts {
  const s: SummaryCounts = { readyCount: 0, readyBytes: 0, activeCount: 0, queuedCount: 0, failedCount: 0 };
  for (const r of rows) {
    if (r.status === 'ready') {
      s.readyCount++;
      s.readyBytes += r.bytes > 0 ? r.bytes : 0;
    } else if (r.status === 'downloading') s.activeCount++;
    else if (r.status === 'queued' || r.status === 'paused') s.queuedCount++;
    else if (r.status === 'failed') s.failedCount++;
  }
  return s;
}

export function collectionState(
  memberIds: readonly string[] | ReadonlySet<string>,
  statusOf: (songId: string) => DownloadStatus | null,
  pinned: boolean,
): { pinned: boolean; ready: number; total: number; downloading: boolean } {
  let ready = 0;
  let downloading = false;
  const unique = 'size' in memberIds ? memberIds : new Set(memberIds);
  for (const id of unique) {
    const st = statusOf(id);
    if (st === 'ready') ready++;
    else if (st === 'queued' || st === 'downloading' || st === 'paused') downloading = true;
  }
  return { pinned, ready, total: unique.size, downloading };
}

/** 0..1 fraction; falls back to the library's file size when the server sent no length. */
export function progressFraction(bytesWritten: number, totalBytes: number, sizeHint: number | null): number {
  const total = totalBytes > 0 ? totalBytes : sizeHint && sizeHint > 0 ? sizeHint : 0;
  if (total <= 0 || bytesWritten <= 0) return 0;
  const f = bytesWritten / total;
  // Without a real length the estimate may overshoot; never claim completion before validation.
  return Math.max(0, Math.min(totalBytes > 0 ? 1 : 0.99, f));
}

/**
 * Coalesces per-song progress so the store is written at most once per interval for all songs
 * together, and only for values that moved by at least a percent.
 */
export class ProgressBatcher {
  private pending = new Map<string, number>();
  private published = new Map<string, number>();

  push(songId: string, fraction: number): void {
    const q = Math.floor(fraction * 100) / 100;
    if (this.published.get(songId) === q) {
      this.pending.delete(songId);
      return;
    }
    this.pending.set(songId, q);
  }

  /** Removes a song (finished/cancelled) so it is not re-published. */
  forget(songId: string): void {
    this.pending.delete(songId);
    this.published.delete(songId);
  }

  hasPending(): boolean {
    return this.pending.size > 0;
  }

  /** Returns the changed values since the last drain, or null when nothing changed. */
  drain(): Record<string, number> | null {
    if (this.pending.size === 0) return null;
    const out: Record<string, number> = {};
    for (const [id, v] of this.pending) {
      out[id] = v;
      this.published.set(id, v);
    }
    this.pending.clear();
    return out;
  }
}

// ---------------------------------------------------------------------------------------------
// Quality and file naming

/** Inverse of `qualityKey()` from src/api/urls.ts (`original`, `opus-160`, `mp3-192`, `aac-256`). */
export function parseQualityKey(key: string | null | undefined): StreamQuality {
  const m = /^(opus|mp3|aac)-(\d+)$/.exec(key ?? '');
  if (!m) return { kind: 'original' };
  return { kind: 'transcode', format: m[1] as 'opus' | 'mp3' | 'aac', maxBitRate: Number(m[2]) };
}

const MIME_EXT: Record<string, string> = {
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/flac': 'flac',
  'audio/x-flac': 'flac',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/aac': 'aac',
  'audio/ogg': 'ogg',
  'audio/opus': 'opus',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/aiff': 'aiff',
  'audio/x-aiff': 'aiff',
};

/** Extension for the saved file. iOS picks a decoder by extension, so keep the real container. */
export function fileExtension(q: StreamQuality, suffix?: string | null, contentType?: string | null): string {
  if (q.kind === 'transcode') return q.format === 'aac' ? 'aac' : q.format;
  const s = (suffix ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (s && s.length <= 5) return s;
  const fromMime = contentType ? MIME_EXT[contentType.toLowerCase().split(';')[0].trim()] : undefined;
  return fromMime ?? 'audio';
}

const SAFE_CHAR = /[A-Za-z0-9_-]/;

/**
 * Reversible, URI-safe file stem: keeps [A-Za-z0-9_-] and writes every other UTF-8 byte as `~xx`.
 * (`%` would be decoded by URI parsers and `:` is not portable.)
 */
export function safeFileStem(id: string): string {
  let out = '';
  for (const ch of id) {
    if (SAFE_CHAR.test(ch)) {
      out += ch;
      continue;
    }
    const encoded = encodeURIComponent(ch);
    if (encoded.startsWith('%')) {
      out += encoded.toLowerCase().replace(/%/g, '~');
    } else {
      // Unreserved punctuation encodeURIComponent leaves alone (. ! ~ * ' ( )).
      out += '~' + ch.charCodeAt(0).toString(16).padStart(2, '0');
    }
  }
  return out;
}

export function decodeFileStem(stem: string): string | null {
  try {
    return decodeURIComponent(stem.replace(/~/g, '%'));
  } catch {
    return null;
  }
}

export function musicFileName(songId: string, ext: string): string {
  return `${safeFileStem(songId)}.${ext}`;
}

export function artFileName(coverArtId: string): string {
  return `${safeFileStem(coverArtId)}-${ART_SIZE}.jpg`;
}

/** Song id and extension of a saved music file name, or null for `.part` and foreign files. */
export function parseMusicFileName(name: string): { songId: string; ext: string } | null {
  const m = /^([A-Za-z0-9_~-]+)\.([a-z0-9]{1,5})$/.exec(name);
  if (!m) return null;
  const songId = decodeFileStem(m[1]);
  return songId ? { songId, ext: m[2] } : null;
}

const ART_NAME = new RegExp(`^([A-Za-z0-9_~-]+)-${ART_SIZE}\\.jpg$`);

/** coverArt id for an artwork file name, or null for anything else (e.g. `.part` files). */
export function parseArtFileName(name: string): string | null {
  const m = ART_NAME.exec(name);
  return m ? decodeFileStem(m[1]) : null;
}

/** Last path segment of a file URI or path. */
export function baseName(uri: string): string {
  const clean = uri.replace(/[?#].*$/, '').replace(/\/+$/, '');
  return clean.slice(clean.lastIndexOf('/') + 1);
}

// ---------------------------------------------------------------------------------------------
// Pins

export function normalizePinId(kind: PinKind, id: string): string {
  return kind === 'liked' ? 'all' : id;
}

export function pinKey(kind: PinKind, id: string): string {
  return `${kind}:${normalizePinId(kind, id)}`;
}

export function parsePinKey(key: string): { kind: PinKind; id: string } | null {
  const at = key.indexOf(':');
  if (at <= 0) return null;
  const kind = key.slice(0, at);
  if (kind !== 'album' && kind !== 'playlist' && kind !== 'liked') return null;
  return { kind, id: key.slice(at + 1) };
}

export interface PinRowView {
  status: DownloadStatus;
  pinnedBy: readonly string[];
}

export interface PinPlan {
  /** Songs with no download row yet: create queued rows tagged with the pin. */
  enqueue: string[];
  /** Existing rows that gain the pin tag. */
  tag: string[];
  /** Existing failed/cancelled member rows to queue again (explicit pin only). */
  requeue: string[];
  /** Rows that lose the pin tag (no longer members, or the pin was removed). */
  untag: string[];
  /** Untagged rows with no remaining reason to exist: delete row and files. */
  remove: string[];
  /** Untagged rows kept as direct downloads (files stay). */
  keepAsManual: string[];
}

function emptyPlan(): PinPlan {
  return { enqueue: [], tag: [], requeue: [], untag: [], remove: [], keepAsManual: [] };
}

/**
 * Brings the rows of one pinned collection in line with its current members.
 * `requeueInactive` re-queues failed/cancelled members (an explicit pin), while library-sync
 * reconciliation leaves them alone so a song that is gone does not loop.
 */
export function reconcilePin(
  key: string,
  members: readonly string[],
  rows: ReadonlyMap<string, PinRowView>,
  opts: { removeStale: boolean; requeueInactive: boolean },
  /**
   * Ids of the rows tagged with `key`, in `rows` order (from `pinIndex`), so reconciling many pins does
   * not scan every row once per pin. Stale entries (untagged or deleted rows) are skipped.
   */
  tagged?: Iterable<string>,
): PinPlan {
  const plan = emptyPlan();
  const memberSet = new Set<string>();
  for (const id of members) {
    if (memberSet.has(id)) continue;
    memberSet.add(id);
    const row = rows.get(id);
    if (!row) {
      plan.enqueue.push(id);
      continue;
    }
    if (!row.pinnedBy.includes(key)) plan.tag.push(id);
    if (opts.requeueInactive && (row.status === 'failed' || row.status === 'cancelled')) plan.requeue.push(id);
  }
  for (const id of tagged ?? rows.keys()) {
    const row = rows.get(id);
    if (!row || memberSet.has(id) || !row.pinnedBy.includes(key)) continue;
    plan.untag.push(id);
    const others = row.pinnedBy.filter((k) => k !== key);
    if (others.length > 0) continue;
    if (opts.removeStale) plan.remove.push(id);
    else plan.keepAsManual.push(id);
  }
  return plan;
}

/** Row ids by pin tag, each list in `rows` order: one pass for a whole reconciliation. */
export function pinIndex(rows: ReadonlyMap<string, PinRowView>): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const [id, row] of rows) {
    for (const key of row.pinnedBy) {
      const ids = out.get(key);
      if (ids) {
        if (ids[ids.length - 1] !== id) ids.push(id);
      } else out.set(key, [id]);
    }
  }
  return out;
}

/** Removing a pin: drop its tag everywhere; delete rows only it kept alive when asked to. */
export function unpinPlan(key: string, rows: ReadonlyMap<string, PinRowView>, removeFiles: boolean): PinPlan {
  return reconcilePin(key, [], rows, { removeStale: removeFiles, requeueInactive: false });
}

export function parsePinnedBy(json: string | null | undefined): string[] {
  if (!json) return [];
  try {
    const v: unknown = JSON.parse(json);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function addTag(tags: readonly string[], key: string): string[] {
  return tags.includes(key) ? [...tags] : [...tags, key];
}

export function removeTag(tags: readonly string[], key: string): string[] {
  return tags.filter((k) => k !== key);
}
