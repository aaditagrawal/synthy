// Server probe and login flows with platform dependencies injected (fetch, CSPRNG salt,
// SHA-256), so they run unchanged under `bun test` and in the app (see auth.ts).
//
// Flow: normalize URL -> unauthenticated ping (identifies type/version/openSubsonic from the
// error envelope) -> Navidrome `POST /auth/login` for subsonicSalt/subsonicToken, or
// md5(password + salt) token auth elsewhere -> verify ping -> extensions -> getUser.
// The password is used only in memory and never stored or logged.

import { SubsonicClient, extensionsMap } from './client';
import { fetchEnvelope, fetchText } from './response';
import {
  SubsonicError,
  friendlyMessage,
  isAbortError,
  registerSecret,
  unregisterSecret,
} from './errors';
import type { Account, NavidromeLoginResponse, ProbeResult } from './types';
import { API_VERSION, CLIENT_NAME, encodePairs } from './urls';
import { md5Hex } from '../lib/md5';
import { assertNetworkAllowed } from './networkPolicy';

export interface AuthDeps {
  fetchImpl: typeof fetch;
  /** Fresh random salt (hex). */
  randomSalt(): string;
  sha256Hex(text: string): Promise<string>;
  clientName?: string;
}

export interface AuthCallOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

const PROBE_TIMEOUT_MS = 10_000;
const LOGIN_TIMEOUT_MS = 15_000;

export const URL_COPY = {
  empty: 'Enter the server address.',
  userinfo: 'Enter credentials in the username and password fields, not the server address.',
  scheme: 'Use an http:// or https:// server address.',
  invalid: 'Check the server address.',
} as const;

export type NormalizeResult = { ok: true; url: string } | { ok: false; error: string };

/**
 * Normalizes a user-typed server address: trims, adds `http://` when no scheme is given,
 * lowercases scheme and host, strips query, fragment, trailing slashes and pasted
 * `/rest/...` or `/app/...` suffixes, and rejects userinfo (`user:pass@host`).
 */
export function normalizeServerUrl(input: string): NormalizeResult {
  let s = input.trim();
  if (!s) return { ok: false, error: URL_COPY.empty };
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) {
    // `host:port` without a scheme would parse "host" as a scheme; any non-URL scheme is rejected below.
    if (/^[a-z][a-z0-9+.-]*:(?!\d)/i.test(s) && !/^[^/:]+:\d/.test(s)) return { ok: false, error: URL_COPY.scheme };
    s = `http://${s}`;
  }
  const m = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]*)([^?#]*)/i.exec(s);
  if (!m) return { ok: false, error: URL_COPY.invalid };
  const scheme = m[1].toLowerCase();
  if (scheme !== 'http' && scheme !== 'https') return { ok: false, error: URL_COPY.scheme };
  const authority = m[2];
  if (authority.includes('@')) return { ok: false, error: URL_COPY.userinfo };

  const hostPort = /^(\[[0-9a-f:.]+\]|[^:]+)(?::(\d{1,5}))?$/i.exec(authority);
  if (!hostPort) return { ok: false, error: URL_COPY.invalid };
  const host = hostPort[1].toLowerCase();
  if (!/^\[[0-9a-f:.]+\]$/.test(host) && !/^[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?(\.[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?)*\.?$/.test(host)) {
    return { ok: false, error: URL_COPY.invalid };
  }
  const port = hostPort[2];
  if (port !== undefined) {
    const n = Number(port);
    if (n < 1 || n > 65535) return { ok: false, error: URL_COPY.invalid };
  }
  const defaultPort = (scheme === 'http' && port === '80') || (scheme === 'https' && port === '443');
  const portPart = port && !defaultPort ? `:${port}` : '';

  let path = m[3].replace(/\/{2,}/g, '/');
  // Pasted API or web-UI URLs: keep only the base path in front of them.
  path = path.replace(/\/rest(\/.*)?$/i, '').replace(/\/app(\/.*)?$/i, '');
  path = path.replace(/\/+$/, '');

  return { ok: true, url: `${scheme}://${host.replace(/\.$/, '')}${portPart}${path}` };
}

/** Short, credential-free label for messages ("darkstar.example.net:4533"). */
export function serverLabel(baseUrl: string): string {
  const m = /^[a-z]+:\/\/([^/]+)/i.exec(baseUrl);
  return m ? m[1] : baseUrl;
}

interface ProbeOutcome {
  result: ProbeResult;
  /** Original error, preserved so login() can rethrow it with its kind/status. */
  error?: unknown;
}

async function probe(deps: AuthDeps, baseUrl: string, opts: AuthCallOptions = {}): Promise<ProbeOutcome> {
  const norm = normalizeServerUrl(baseUrl);
  if (!norm.ok) {
    const error = new SubsonicError(norm.error, { kind: 'invalid', method: 'ping' });
    return { result: { ok: false, normalizedUrl: baseUrl.trim(), error: norm.error }, error };
  }
  let base = norm.url;
  const query = encodePairs([
    ['v', API_VERSION],
    ['c', deps.clientName ?? CLIENT_NAME],
    ['f', 'json'],
  ]);
  try {
    const env = await fetchEnvelope(
      deps.fetchImpl,
      `${base}/rest/ping?${query}`,
      { headers: { Accept: 'application/json' } },
      {
        method: 'ping',
        unauthenticatedProbe: true,
        timeoutMs: opts.timeoutMs ?? PROBE_TIMEOUT_MS,
        signal: opts.signal,
        onResponse: (res) => {
          // Adopt a redirect (typically http -> https) before any credential is sent. Compare
          // URLs rather than trusting `res.redirected` (not set by every fetch polyfill).
          if (!res.url) return;
          const at = res.url.search(/\/rest\/ping(\.view)?(\?|$)/);
          if (at <= 0) return;
          const adopted = normalizeServerUrl(res.url.slice(0, at));
          if (adopted.ok && adopted.url !== base) base = adopted.url;
        },
      },
    );
    // Any Subsonic envelope (usually error 10 "missing parameter u") proves a reachable server.
    return {
      result: {
        ok: true,
        type: typeof env.type === 'string' ? env.type : undefined,
        serverVersion: typeof env.serverVersion === 'string' ? env.serverVersion : undefined,
        openSubsonic: env.openSubsonic === true,
        normalizedUrl: base,
      },
    };
  } catch (e) {
    if (isAbortError(e)) throw e;
    return {
      result: { ok: false, normalizedUrl: base, error: friendlyMessage(e, serverLabel(base)) },
      error: e,
    };
  }
}

/** Unauthenticated identity probe. Never throws except for caller aborts. */
export async function probeServer(deps: AuthDeps, baseUrl: string, opts?: AuthCallOptions): Promise<ProbeResult> {
  return (await probe(deps, baseUrl, opts)).result;
}

/** Navidrome native login. Returns null when the endpoint is not available (fall back to md5). */
async function navidromeLogin(
  deps: AuthDeps,
  base: string,
  username: string,
  password: string,
  opts: AuthCallOptions,
): Promise<NavidromeLoginResponse | null> {
  const { res, text } = await fetchText(
    deps.fetchImpl,
    `${base}/auth/login`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ username, password }),
    },
    { method: 'auth/login', timeoutMs: opts.timeoutMs ?? LOGIN_TIMEOUT_MS, signal: opts.signal },
  );
  if (res.status === 401 || res.status === 403) {
    throw new SubsonicError('Sign-in was rejected.', { kind: 'auth', httpStatus: 401, code: 40, method: 'auth/login' });
  }
  if (res.status === 429) {
    throw new SubsonicError('Too many sign-in attempts.', {
      kind: 'server',
      httpStatus: 429,
      method: 'auth/login',
    });
  }
  if (!res.ok) return null; // e.g. a proxy that only forwards /rest
  try {
    const body = JSON.parse(text) as NavidromeLoginResponse;
    if (typeof body.subsonicSalt === 'string' && /^[0-9a-f]{32}$/i.test(body.subsonicToken ?? '')) return body;
  } catch {
    // not JSON: fall back
  }
  return null;
}

/** Account id: first 16 hex chars of sha256(baseUrl + "\0" + username). */
export async function accountIdFor(deps: Pick<AuthDeps, 'sha256Hex'>, baseUrl: string, username: string): Promise<string> {
  return (await deps.sha256Hex(`${baseUrl}\u0000${username}`)).slice(0, 16);
}

/**
 * Full sign-in. Throws SubsonicError (use friendlyMessage for UI copy). Auth failures are
 * never swallowed; optional calls (extensions, getUser) degrade on unsupported/not-found.
 */
export async function login(
  deps: AuthDeps,
  baseUrl: string,
  username: string,
  password: string,
  opts: AuthCallOptions = {},
): Promise<Account> {
  assertNetworkAllowed();
  const user = username.trim();
  if (!user) throw new SubsonicError('Enter your username.', { kind: 'invalid' });
  if (!password) throw new SubsonicError('Enter your password.', { kind: 'invalid' });

  const { result: probed, error: probeError } = await probe(deps, baseUrl, opts);
  if (!probed.ok) {
    throw probeError instanceof SubsonicError
      ? probeError
      : new SubsonicError(probed.error ?? 'Unable to reach the server.', { kind: 'network', method: 'ping' });
  }
  const base = probed.normalizedUrl;

  registerSecret(password);
  try {
    let salt: string | undefined;
    let token: string | undefined;
    let canonicalUser = user;
    let isAdmin: boolean | undefined;
    let displayName: string | undefined;

    if (probed.type === 'navidrome') {
      const nd = await navidromeLogin(deps, base, user, password, opts);
      if (nd) {
        salt = nd.subsonicSalt;
        token = nd.subsonicToken?.toLowerCase();
        if (nd.username) canonicalUser = nd.username;
        isAdmin = nd.isAdmin;
        displayName = nd.name || undefined;
      }
    }
    if (!salt || !token) {
      salt = deps.randomSalt();
      token = md5Hex(password + salt);
    }

    const draft: Account = {
      id: '',
      baseUrl: base,
      username: canonicalUser,
      salt,
      token,
      serverType: probed.type ?? 'subsonic',
      serverVersion: probed.serverVersion ?? '',
      openSubsonic: probed.openSubsonic === true,
      extensions: {},
      isAdmin,
      displayName,
    };
    const client = new SubsonicClient(draft, { fetchImpl: deps.fetchImpl, clientName: deps.clientName });
    const call = { signal: opts.signal, timeoutMs: opts.timeoutMs };

    const pong = await client.ping(call); // verifies the credentials
    if (typeof pong.serverVersion === 'string') draft.serverVersion = pong.serverVersion;
    if (typeof pong.type === 'string') draft.serverType = pong.type;
    if (pong.openSubsonic === true) draft.openSubsonic = true;

    if (draft.openSubsonic) {
      try {
        draft.extensions = extensionsMap(await client.getOpenSubsonicExtensions(call));
      } catch (e) {
        if (!isOptionalFailure(e)) throw e;
      }
    }

    try {
      const u = await client.getUser(call);
      draft.isAdmin = u.adminRole;
      if (u.username) draft.username = u.username;
    } catch (e) {
      if (!isOptionalFailure(e)) throw e;
    }

    draft.displayName = draft.displayName || draft.username;
    draft.id = await accountIdFor(deps, base, draft.username);
    return draft;
  } finally {
    unregisterSecret(password);
  }
}

/** Failures of optional calls that must not abort sign-in (prior-art a.2: 0, 70, 404, 501). */
function isOptionalFailure(e: unknown): boolean {
  if (!(e instanceof SubsonicError)) return false;
  if (e.kind === 'auth' || e.kind === 'network' || e.name === 'RedirectError' || e.kind === 'offline') return false;
  return e.kind === 'unsupported' || e.kind === 'notFound' || e.kind === 'forbidden' || e.code === 0 || e.kind === 'invalid';
}

/** Validates a persisted account record (shape + token format) before trusting it. */
export function isValidAccount(v: unknown): v is Account {
  if (typeof v !== 'object' || v === null) return false;
  const a = v as Record<string, unknown>;
  return (
    typeof a.id === 'string' &&
    /^[0-9a-f]{16}$/.test(a.id) &&
    typeof a.baseUrl === 'string' &&
    /^https?:\/\//.test(a.baseUrl) &&
    typeof a.username === 'string' &&
    a.username.length > 0 &&
    typeof a.salt === 'string' &&
    a.salt.length > 0 &&
    typeof a.token === 'string' &&
    /^[0-9a-f]{32}$/i.test(a.token) &&
    typeof a.serverType === 'string' &&
    typeof a.serverVersion === 'string' &&
    typeof a.openSubsonic === 'boolean' &&
    typeof a.extensions === 'object' &&
    a.extensions !== null
  );
}
