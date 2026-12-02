import { INVALID_JSON, SubsonicError, httpError, kindForSubsonicCode } from './errors';
import { assertNetworkAllowed, onNetworkBlocked } from './networkPolicy';
import { checkRedirect, guardedFetch, manualFetch } from './transport';
import type { SubsonicEnvelope } from './types';

export const DEFAULT_TIMEOUT_MS = 15_000;

/** The `subsonic-response` object: envelope fields plus one payload key. */
export type ResponseObject = SubsonicEnvelope & Record<string, unknown>;

export function abortError(): Error {
  const e = new Error('Aborted');
  e.name = 'AbortError';
  return e;
}

export interface FetchOptions {
  /** Only the credential-free identity probe may discover a canonical server address. */
  unauthenticatedProbe?: boolean;
  conditional?: boolean;
  /** REST method name, for error context only. */
  method?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

/**
 * fetch + body read under one timeout. Transport failures become SubsonicError('network')
 * with a fixed message (platform messages can contain the credentialed URL); a caller abort
 * rethrows an AbortError. HTTP status is NOT checked here.
 */
export async function fetchText(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  opts: FetchOptions = {},
): Promise<{ res: Response; text: string }> {
  const { method, timeoutMs = DEFAULT_TIMEOUT_MS, signal } = opts;
  assertNetworkAllowed();
  if (signal?.aborted) throw abortError();

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const onAbort = () => controller.abort();
  const unsubscribe = onNetworkBlocked(onAbort);
  signal?.addEventListener('abort', onAbort);

  try {
    const res = opts.unauthenticatedProbe
      ? await fetchImpl(url, { ...init, redirect: 'follow', credentials: 'omit', signal: controller.signal })
      : opts.conditional
        ? await manualFetch(url, { ...init, signal: controller.signal }, fetchImpl)
        : await guardedFetch(url, { ...init, signal: controller.signal }, fetchImpl);
    if (opts.conditional && res.status !== 304) {
      try { checkRedirect(res, url); } catch (error) { await res.body?.cancel().catch(() => undefined); throw error; }
    }
    assertNetworkAllowed();
    const text = await res.text();
    assertNetworkAllowed();
    if (controller.signal.aborted) throw abortError();
    return { res, text };
  } catch (e) {
    if (e instanceof SubsonicError) throw e;
    assertNetworkAllowed();
    if (signal?.aborted) throw abortError();
    if (timedOut) throw new SubsonicError('Request timed out', { kind: 'network', method, timedOut: true });
    throw new SubsonicError('Network request failed', { kind: 'network', method });
  } finally {
    clearTimeout(timer);
    unsubscribe();
    signal?.removeEventListener('abort', onAbort);
  }
}

/**
 * Fetches a Subsonic JSON endpoint and returns the `subsonic-response` object WITHOUT checking
 * `status` (the probe needs to read failed envelopes). Throws SubsonicError on transport,
 * HTTP and parse failures, or an AbortError if `signal` aborted.
 */
export async function fetchEnvelope(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  opts: FetchOptions & { onResponse?: (res: Response) => void } = {},
): Promise<ResponseObject> {
  const { res, text } = await fetchText(fetchImpl, url, init, opts);
  opts.onResponse?.(res);
  return readEnvelope(res, text, opts.method);
}

/** Reads and checks the HTTP response before returning the unchecked Subsonic envelope. */
export function readEnvelope(res: Response, text: string, method?: string): ResponseObject {
  const parsed = parseEnvelope(text);
  if (!res.ok) {
    // A proxy may answer with HTML; a Subsonic error body (rare off-200) is still informative.
    if (parsed?.status === 'failed' && parsed.error) throw envelopeError(parsed, method, res.status);
    throw httpError(res.status, method, res.headers.get('retry-after'));
  }
  if (!parsed) throw new SubsonicError(INVALID_JSON, { kind: 'invalid', method });
  return parsed;
}

/** Extracts `subsonic-response` from a JSON body, or null when the body is not an envelope. */
export function parseEnvelope(text: string): ResponseObject | null {
  try {
    const json: unknown = JSON.parse(text);
    if (typeof json !== 'object' || json === null) return null;
    const body = (json as Record<string, unknown>)['subsonic-response'];
    if (typeof body !== 'object' || body === null) return null;
    return body as ResponseObject;
  } catch {
    return null;
  }
}

function envelopeError(env: ResponseObject, method?: string, httpStatus?: number): SubsonicError {
  const code = typeof env.error?.code === 'number' ? env.error.code : 0;
  const message = env.error?.message || `Server error ${code}`;
  return new SubsonicError(message, { code, kind: kindForSubsonicCode(code), method, httpStatus });
}

/** Throws a SubsonicError unless `status` is "ok". */
export function checkEnvelope(env: ResponseObject, method?: string): ResponseObject {
  if (env.status !== 'ok') throw envelopeError(env, method);
  return env;
}
