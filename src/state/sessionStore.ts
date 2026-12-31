import { create } from 'zustand';
import { SubsonicClient } from '../api/client';
import { unregisterSecret } from '../api/errors';
import type { Account } from '../api/types';
import { AccountVault, CredentialStorageError, type AccountManifest, type CredentialStorage, type RetainedAccount } from './accountVault';

export type SessionStatus = 'loading' | 'signedOut' | 'signedIn';
export type AccountPatch = Partial<Omit<Account, 'id' | 'baseUrl' | 'username'>>;
export interface SavedServer { baseUrl: string; username: string; lastUsedAt: number }
export interface SessionState {
  account: Account | null;
  client: SubsonicClient | null;
  status: SessionStatus;
  activeAccountId: string | null;
  retainedAccounts: RetainedAccount[];
  savedServers: SavedServer[];
  authError: string | null;
  storageError: CredentialStorageError | null;
  signIn(account: Account): Promise<void>;
  switchAccount(id: string): Promise<void>;
  removeAccount(id: string): Promise<void>;
  signOut(): Promise<void>;
  updateAccount(patch: AccountPatch, expectedAccountId?: string): Promise<void>;
  forgetServer(baseUrl: string, username: string): Promise<void>;
  setAuthError(message: string | null): void;
  clearStorageError(): void;
}
export interface SessionDeps {
  secure: CredentialStorage;
  closeDb(): Promise<void>;
  openDb(accountId: string): Promise<unknown>;
  bindSettings(accountId: string | null, migrateLegacy?: boolean): void;
}

const SERVERS_KEY = 'beatly.savedServers';
function sameServer(a: SavedServer, b: Pick<SavedServer, 'baseUrl' | 'username'>): boolean {
  return a.baseUrl === b.baseUrl && a.username.toLowerCase() === b.username.toLowerCase();
}
function parseServers(raw: string | null): SavedServer[] {
  try {
    const parsed = JSON.parse(raw ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((s): s is SavedServer => s && typeof s.baseUrl === 'string' &&
      typeof s.username === 'string').map(s => ({ baseUrl: s.baseUrl, username: s.username, lastUsedAt: Number(s.lastUsedAt) || 0 })) : [];
  } catch { return []; }
}
function forgetSecrets(a: Account | null): void {
  if (!a) return;
  unregisterSecret(a.token); unregisterSecret(a.salt); unregisterSecret(`${a.token}:${a.salt}`);
}

export function createSessionStore(deps: SessionDeps) {
  const vault = new AccountVault(deps.secure);
  let manifest: AccountManifest = { version: 1, activeAccountId: null, accounts: [] };
  let tail: Promise<unknown> = Promise.resolve();
  let hydrated = false;
  let activation = 0;
  let hydrating: Promise<void> | null = null;
  function serial(fn: () => Promise<void>): Promise<void> {
    const next = tail.then(fn).catch(e => {
      if (e instanceof CredentialStorageError) store.setState({ storageError: e });
      throw e;
    });
    tail = next.catch(() => undefined);
    return next;
  }
  async function load(): Promise<void> {
    if (hydrated) return;
    // Saved servers are independent of the account vault, so read them alongside it. Await the vault
    // first so a vault failure still wins, as when the reads were sequential.
    const savedRead = deps.secure.get(SERVERS_KEY);
    savedRead.catch(() => undefined);
    const result = await vault.load();
    const saved = await savedRead.catch(() => { throw new CredentialStorageError('read'); });
    manifest = result.manifest;
    store.setState({ retainedAccounts: manifest.accounts, savedServers: parseServers(saved), activeAccountId: manifest.activeAccountId });
    await activate(result.account, result.migratedAccountId === result.account?.id);
    hydrated = true;
  }
  async function activate(account: Account | null, migrateLegacy = false): Promise<void> {
    activation++;
    const previous = store.getState().account;
    // Invalidate old account work before draining/closing its database.
    store.setState({ account: null, client: null, activeAccountId: null, status: 'loading', authError: null });
    forgetSecrets(previous);
    await deps.closeDb();
    deps.bindSettings(account?.id ?? null, migrateLegacy);
    try {
      if (account) await deps.openDb(account.id);
      store.setState({ account, client: account ? new SubsonicClient(account) : null,
        activeAccountId: account?.id ?? null, retainedAccounts: manifest.accounts,
        status: account ? 'signedIn' : 'signedOut', storageError: null });
    } catch (e) {
      deps.bindSettings(null);
      store.setState({ status: 'signedOut', activeAccountId: null });
      throw e;
    }
  }
  async function saveServers(servers: SavedServer[]): Promise<void> {
    try { await deps.secure.set(SERVERS_KEY, JSON.stringify(servers)); }
    catch { throw new CredentialStorageError('save'); }
    store.setState({ savedServers: servers });
  }
  const store = create<SessionState>()((set, get) => ({
    account: null, client: null, activeAccountId: null, retainedAccounts: [], status: 'loading',
    savedServers: [], authError: null, storageError: null,
    signIn: account => serial(async () => {
      await load();
      manifest = await vault.save(account, manifest);
      set({ retainedAccounts: manifest.accounts });
      await saveServers([{ baseUrl: account.baseUrl, username: account.username, lastUsedAt: Date.now() },
        ...get().savedServers.filter(s => !sameServer(s, account))].slice(0, 8));
      await activate(account);
    }),
    switchAccount: id => serial(async () => {
      await load();
      const account = await vault.read(id);
      manifest = await vault.select(id, manifest);
      await activate(account);
    }),
    removeAccount: id => serial(async () => {
      await load();
      manifest = await vault.remove(id, manifest);
      if (get().account?.id === id) await activate(null);
      else set({ retainedAccounts: manifest.accounts, storageError: null });
    }),
    signOut: () => serial(async () => {
      await load();
      const id = get().account?.id ?? manifest.activeAccountId;
      if (id) manifest = await vault.remove(id, manifest);
      await activate(null);
    }),
    updateAccount: (patch, expectedAccountId) => {
      const expected = expectedAccountId ?? get().account?.id;
      const expectedActivation = activation;
      return serial(async () => {
        const current = get().account;
        if (!current || current.id !== expected || activation !== expectedActivation) return;
        const next: Account = { ...current, ...patch };
        manifest = await vault.save(next, manifest);
        forgetSecrets(current);
        set({ account: next, client: new SubsonicClient(next), retainedAccounts: manifest.accounts, storageError: null });
      });
    },
    forgetServer: (baseUrl, username) => serial(async () => {
      await load();
      const account = manifest.accounts.find(a => sameServer(a, { baseUrl, username }));
      if (account) {
        manifest = await vault.remove(account.id, manifest);
        if (get().account?.id === account.id) await activate(null);
      }
      await saveServers(get().savedServers.filter(s => !sameServer(s, { baseUrl, username })));
      set({ retainedAccounts: manifest.accounts });
    }),
    setAuthError: authError => set({ authError }),
    clearStorageError: () => set({ storageError: null }),
  }));
  function hydrate(): Promise<void> {
    if (hydrated) return Promise.resolve();
    hydrating ??= serial(load).finally(() => { hydrating = null; });
    return hydrating;
  }
  return { store, hydrate };
}
