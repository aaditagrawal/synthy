// App-facing login and probe: binds authCore to fetch + expo-crypto.

import {
  login as loginWith,
  probeServer as probeWith,
  type AuthCallOptions,
  type AuthDeps,
} from './authCore';
import type { Account, ProbeResult } from './types';
import { CLIENT_NAME } from './urls';
import { platformFetch } from './platformFetch';
import { sha256Hex } from '../lib/hash';
import { newSalt } from '../lib/ids';

export { normalizeServerUrl, serverLabel, isValidAccount, URL_COPY } from './authCore';
export type { AuthCallOptions, NormalizeResult } from './authCore';

function deps(): AuthDeps {
  return {
    fetchImpl: platformFetch,
    randomSalt: newSalt,
    sha256Hex,
    clientName: CLIENT_NAME,
  };
}

/** Identifies the server behind `baseUrl` without credentials. Never throws except on abort. */
export function probeServer(baseUrl: string, opts?: AuthCallOptions): Promise<ProbeResult> {
  return probeWith(deps(), baseUrl, opts);
}

/**
 * Signs in: Navidrome `/auth/login` (subsonicSalt/subsonicToken) or md5 token auth, then
 * verifies ping, loads extensions and the user. Throws SubsonicError; show friendlyMessage(e).
 */
export function login(baseUrl: string, username: string, password: string, opts?: AuthCallOptions): Promise<Account> {
  return loginWith(deps(), baseUrl, username, password, opts);
}
