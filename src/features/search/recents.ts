// Recent searches per account (parity W03). Entity recents name ids that only mean something on
// the server they came from, so each account keeps its own list in kv storage
// (`beatly.recentSearches.<accountId>`); switching accounts shows that account's list and never
// another's. The legacy unscoped `settings.recentSearches` cannot be attributed to an account and is
// not read. List bookkeeping (dedupe, cap, validation) is the shared pure settingsModel code.

import { create } from 'zustand';

import { useSession } from '@/state/session';
import { LIMITS, addRecent, isRecentSearch, removeRecent, type RecentSearch } from '@/state/settingsModel';
import { kv } from '@/state/storage';

const EMPTY: readonly RecentSearch[] = Object.freeze([]);
const keyFor = (accountId: string) => `beatly.recentSearches.${accountId}`;

/** Loaded lists by account id; `version` bumps on every change so subscribers re-read. */
const lists = new Map<string, RecentSearch[]>();
const useVersion = create<{ version: number }>(() => ({ version: 0 }));

function read(accountId: string): RecentSearch[] {
  const loaded = lists.get(accountId);
  if (loaded) return loaded;
  let items: RecentSearch[] = [];
  try {
    const raw = kv.getSync(keyFor(accountId));
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    if (Array.isArray(parsed)) items = parsed.filter(isRecentSearch).slice(0, LIMITS.recentSearches);
  } catch {
    items = [];
  }
  lists.set(accountId, items);
  return items;
}

function write(accountId: string, items: RecentSearch[]): void {
  lists.set(accountId, items);
  kv.setSync(keyFor(accountId), JSON.stringify(items));
  useVersion.setState((s) => ({ version: s.version + 1 }));
}

function currentAccountId(): string | null {
  return useSession.getState().account?.id ?? null;
}

/** The signed-in account's recent searches, newest first (empty when signed out). */
export function useRecentSearches(): readonly RecentSearch[] {
  const accountId = useSession((s) => s.account?.id ?? null);
  useVersion((s) => s.version);
  return accountId ? read(accountId) : EMPTY;
}

/** A recent search before it is stamped (`at` is set when it is recorded). */
export type RecentInput = RecentSearch extends infer R ? (R extends RecentSearch ? Omit<R, 'at'> & { at?: number } : never) : never;

/** Records `item` (newest first) for the account that is signed in now (the caller's account at tap time). */
export function addRecentSearch(item: RecentInput, accountId: string | null = currentAccountId()): void {
  if (!accountId) return;
  write(accountId, addRecent(read(accountId), { ...item, at: Date.now() } as RecentSearch));
}

/** `key` from settingsModel recentKey(). */
export function removeRecentSearch(key: string, accountId: string | null = currentAccountId()): void {
  if (!accountId) return;
  const before = read(accountId);
  const after = removeRecent(before, key);
  if (after.length !== before.length) write(accountId, after);
}

export function clearRecentSearches(accountId: string | null = currentAccountId()): void {
  if (!accountId || read(accountId).length === 0) return;
  write(accountId, []);
}
