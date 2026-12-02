/**
 * Pure: initial Login form state from the route params (beatly://login?mode=demo …), the build-time auth config
 * and the saved servers. No React Native imports.
 */
import type { LoginFields } from './form';

export type LoginMode = 'navidrome' | 'other' | 'demo' | 'saved';

export interface LoginParams {
  mode?: string | string[];
  server?: string | string[];
  username?: string | string[];
}

export interface AuthDefaults {
  defaultServerUrl: string;
  demoServer: { url: string; username: string; password: string } | null;
}

export interface SavedServerLike {
  baseUrl: string;
  username: string;
  lastUsedAt: number;
}

export interface InitialLogin {
  mode: LoginMode;
  fields: LoginFields;
  /** Demo mode signs in straight away. */
  autoSubmit: boolean;
  /** Field to focus first (the first one that still needs input). */
  focus: keyof LoginFields;
}

const MODES: readonly LoginMode[] = ['navidrome', 'other', 'demo', 'saved'];

function one(v: string | string[] | undefined): string | undefined {
  const s = Array.isArray(v) ? v[0] : v;
  return typeof s === 'string' ? s : undefined;
}

export function parseLoginMode(raw: string | string[] | undefined): LoginMode {
  const s = one(raw);
  return MODES.includes(s as LoginMode) ? (s as LoginMode) : 'saved';
}

/** Most recently used first. */
export function sortSavedServers<T extends SavedServerLike>(servers: readonly T[]): T[] {
  return [...servers].sort((a, b) => b.lastUsedAt - a.lastUsedAt);
}

export function initialLogin(params: LoginParams, defaults: AuthDefaults, saved: readonly SavedServerLike[]): InitialLogin {
  let mode = parseLoginMode(params.mode);
  if (mode === 'demo' && !defaults.demoServer) mode = 'navidrome';
  let fields: LoginFields;
  if (mode === 'demo' && defaults.demoServer) {
    const d = defaults.demoServer;
    fields = { server: d.url, username: d.username, password: d.password };
  } else if (mode === 'other') {
    fields = { server: '', username: '', password: '' };
  } else if (mode === 'saved') {
    const last = sortSavedServers(saved)[0];
    fields = last
      ? { server: last.baseUrl, username: last.username, password: '' }
      : { server: defaults.defaultServerUrl, username: '', password: '' };
  } else {
    fields = { server: defaults.defaultServerUrl, username: '', password: '' };
  }
  const server = one(params.server)?.trim();
  const username = one(params.username)?.trim();
  if (server) fields = { ...fields, server };
  if (username) fields = { ...fields, username };
  const focus: keyof LoginFields = !fields.server ? 'server' : !fields.username ? 'username' : 'password';
  return { mode, fields, autoSubmit: mode === 'demo', focus };
}
