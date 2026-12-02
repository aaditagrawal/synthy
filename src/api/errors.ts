// Error model for Subsonic/OpenSubsonic calls plus user-facing copy (prior-art a.3).
// Messages carried by SubsonicError are always redacted: they never contain URLs,
// passwords, tokens or salts, so they are safe to log or show.

export type SubsonicErrorKind =
  | 'offline'
  | 'expired' // stale negotiated transcode parameters: request a new decision
  | 'auth' // 401, Subsonic 40–44: sign-in rejected
  | 'forbidden' // 403, Subsonic 50/60: signed in but not allowed
  | 'notFound' // Subsonic 70
  | 'unsupported' // 404/405/410/501, Subsonic 20/30: endpoint or feature missing
  | 'network' // unreachable, DNS, TLS, timeout
  | 'server' // 5xx, 429, Subsonic 0
  | 'invalid'; // malformed response, missing parameter (10), request too large

/** Subsonic error code meaning "no Subsonic code" (HTTP-level or transport failure). */
export const NO_CODE = -1;

export interface SubsonicErrorInit {
  code?: number;
  httpStatus?: number;
  kind: SubsonicErrorKind;
  method?: string;
  retryAfterSec?: number;
  timedOut?: boolean;
}

export class SubsonicError extends Error {
  readonly code: number;
  readonly httpStatus?: number;
  readonly kind: SubsonicErrorKind;
  /** REST method name (never a URL). */
  readonly method?: string;
  /** Parsed `Retry-After` header, seconds. */
  readonly retryAfterSec?: number;
  readonly timedOut: boolean;

  constructor(message: string, init: SubsonicErrorInit) {
    super(redact(message));
    this.name = 'SubsonicError';
    this.code = init.code ?? NO_CODE;
    this.httpStatus = init.httpStatus;
    this.kind = init.kind;
    this.method = init.method;
    this.retryAfterSec = init.retryAfterSec;
    this.timedOut = init.timedOut ?? false;
  }
}

export function isSubsonicError(e: unknown): e is SubsonicError {
  return e instanceof SubsonicError;
}

/** True for a caller-initiated abort (not a timeout). Callers usually ignore these. */
export function isAbortError(e: unknown): boolean {
  return typeof e === 'object' && e !== null && (e as { name?: unknown }).name === 'AbortError';
}

/** Transient failures worth retrying with backoff (network, timeouts, 408/429/5xx). */
export function isTransient(e: unknown): boolean {
  if (!(e instanceof SubsonicError)) return false;
  if (e.kind === 'network') return true;
  if (e.httpStatus === 408 || e.httpStatus === 429) return true;
  return e.httpStatus !== undefined && e.httpStatus >= 500 && e.httpStatus !== 501;
}

export function kindForSubsonicCode(code: number): SubsonicErrorKind {
  if (code >= 40 && code <= 44) return 'auth';
  if (code === 50 || code === 60) return 'forbidden';
  if (code === 70) return 'notFound';
  if (code === 20 || code === 30) return 'unsupported';
  if (code === 10) return 'invalid';
  return 'server';
}

export function kindForHttpStatus(status: number): SubsonicErrorKind {
  if (status === 401) return 'auth';
  if (status === 403) return 'forbidden';
  if (status === 404 || status === 405 || status === 410 || status === 501) return 'unsupported';
  if (status === 408) return 'network';
  if (status === 429 || status >= 500) return 'server';
  return 'invalid';
}

export function httpError(status: number, method?: string, retryAfter?: string | null): SubsonicError {
  if (status === 410 && method === 'getTranscodeStream') return new TranscodeExpiredError();
  const retryAfterSec = parseRetryAfter(retryAfter);
  return new SubsonicError(`HTTP ${status}`, {
    httpStatus: status,
    kind: kindForHttpStatus(status),
    method,
    retryAfterSec,
  });
}

export class TranscodeExpiredError extends SubsonicError {
  readonly recovery = 'renegotiate';
  constructor() {
    super('The playback decision expired. Request a new decision and retry.', {
      kind: 'expired', httpStatus: 410, method: 'getTranscodeStream',
    });
    this.name = 'TranscodeExpiredError';
  }
}

export function parseRetryAfter(value: string | null | undefined, now = Date.now()): number | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) return Number(trimmed);
  const at = Date.parse(trimmed);
  if (Number.isNaN(at)) return undefined;
  return Math.max(0, Math.round((at - now) / 1000));
}

// ---------------------------------------------------------------------------
// Redaction

const MAX_MESSAGE = 500;
const secrets = new Set<string>();

/**
 * Registers a value that must never appear in user-visible or logged text
 * (password during login, token, salt, `token:salt`). Short values are ignored
 * to avoid mangling ordinary words.
 */
export function registerSecret(value: string | null | undefined): void {
  if (value && value.length >= 4) secrets.add(value);
}

export function unregisterSecret(value: string | null | undefined): void {
  if (value) secrets.delete(value);
}

const URL_RE = /\b(?:https?|wss?|file):\/\/\S+/gi;
const CRED_PARAM_RE = /([?&\s]|^)(u|t|s|p|jwt|apiKey|api_key|token|password)=[^&\s]*/gi;

/** Removes URLs, credential query params and registered secrets; caps the length. */
export function redact(text: string, extraSecrets: readonly string[] = []): string {
  let out = String(text);
  const all = [...secrets, ...extraSecrets.filter((s) => s && s.length >= 4)];
  // Longest first so `token:salt` is removed before its halves.
  all.sort((a, b) => b.length - a.length);
  for (const s of all) out = out.split(s).join('•••');
  out = out.replace(URL_RE, '[address]').replace(CRED_PARAM_RE, '$1$2=•••');
  if (out.length > MAX_MESSAGE) out = `${out.slice(0, MAX_MESSAGE - 1)}…`;
  return out;
}

// ---------------------------------------------------------------------------
// User-facing copy (prior-art a.3; HTTP strings are the accepted Side A copy)

export function friendlyMessage(e: unknown, serverName?: string): string {
  const name = serverName?.trim() || 'the server';
  const Name = capitalize(name);

  if (e instanceof SubsonicError) {
    switch (e.httpStatus) {
      case 401:
        return 'Sign-in was rejected. Check your username and password.';
      case 403:
        return 'This account is not allowed to access the requested music.';
      case 404:
        return 'The server endpoint was not found. Check the server address.';
      case 429:
        return `${Name} is busy. Try again in a moment.`;
      default:
        break;
    }
    switch (e.kind) {
      case 'expired':
        return 'The playback decision expired. Try playing again.';
      case 'offline':
        return 'You are offline. Turn off Offline mode and check your connection.';
      case 'auth':
        return 'Sign-in was rejected. Check your username and password.';
      case 'forbidden':
        return 'This account is not allowed to access the requested music.';
      case 'network':
        return `Unable to reach ${name}. Check the server address and connection.`;
      case 'notFound':
        return `This item is no longer on ${name}.`;
      case 'unsupported':
        return `${Name} does not support this feature.`;
      case 'invalid':
        if (e.code === NO_CODE && e.message === INVALID_JSON) {
          return `${Name} returned invalid JSON. Check that this address points to the music server.`;
        }
        if (e.message === TOO_LARGE) return 'Too many songs for one request. Nothing was sent.';
        return e.message ? redact(e.message) : `${Name} rejected the request.`;
      case 'server':
        if (e.httpStatus && e.httpStatus >= 500) return `${Name} had a problem (HTTP ${e.httpStatus}). Try again later.`;
        return e.message ? redact(e.message) : `${Name} had a problem. Try again later.`;
    }
  }
  if (isAbortError(e)) return 'Cancelled.';
  if (e instanceof Error && e.message) return redact(e.message);
  return 'Something went wrong. Try again.';
}

/** Message used for bodies that are not a Subsonic JSON envelope. */
export const INVALID_JSON = 'Invalid JSON response';
/** Message used when a GET would exceed the safe URL length and formPost is unavailable. */
export const TOO_LARGE = 'Request too large';

function capitalize(s: string): string {
  return s.length ? s[0].toUpperCase() + s.slice(1) : s;
}
