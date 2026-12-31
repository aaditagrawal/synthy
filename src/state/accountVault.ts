import { isValidAccount } from '../api/authCore';
import type { Account } from '../api/types';

export interface CredentialStorage {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

export type CredentialOperation = 'read' | 'save' | 'remove';

/** Deliberately excludes platform error text, which can contain keychain data. */
export class CredentialStorageError extends Error {
  readonly kind = 'credentialStorage';
  readonly recovery = 'retry';
  constructor(readonly operation: CredentialOperation) {
    super(operation === 'read' ? 'Saved accounts could not be read. Unlock your device and retry.'
      : operation === 'save' ? 'The account could not be saved securely. Retry before leaving this screen.'
        : 'Sign-out could not remove the saved credentials. Unlock your device and retry.');
    this.name = 'CredentialStorageError';
  }
}

export interface RetainedAccount {
  id: string;
  baseUrl: string;
  username: string;
  displayName?: string;
  lastUsedAt: number;
}

export interface AccountManifest {
  version: 1;
  activeAccountId: string | null;
  accounts: RetainedAccount[];
  /**
   * Set once the single-account key is known to be gone, so later launches skip reading it.
   * Older builds ignore the field and drop it on their next write, which only costs one extra
   * legacy read afterwards.
   */
  legacyMigrated?: true;
}

export const LEGACY_ACCOUNT_KEY = 'beatly.account';
export const ACCOUNT_MANIFEST_KEY = 'beatly.accounts.v1';

export function accountCredentialKey(id: string): string {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw new Error('Invalid account identifier.');
  return `beatly.account.${id}`;
}

function parseAccount(raw: string | null): Account | null {
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    return isValidAccount(value) ? value : null;
  } catch { return null; }
}

function parseManifest(raw: string): AccountManifest {
  try {
    const value = JSON.parse(raw);
    if (value.version !== 1 || !Array.isArray(value.accounts) ||
      !(value.activeAccountId === null || typeof value.activeAccountId === 'string')) throw new Error();
    const accounts: RetainedAccount[] = value.accounts;
    if (accounts.some(a => !a || typeof a.id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(a.id) ||
      typeof a.baseUrl !== 'string' || typeof a.username !== 'string' || typeof a.lastUsedAt !== 'number')) throw new Error();
    return { version: 1, activeAccountId: value.activeAccountId, accounts: accounts.map(a => ({
      id: a.id, baseUrl: a.baseUrl, username: a.username,
      displayName: typeof a.displayName === 'string' ? a.displayName : undefined, lastUsedAt: a.lastUsedAt,
    })), ...migratedMarker(value) };
  } catch { throw new CredentialStorageError('read'); }
}

function migratedMarker(manifest: { legacyMigrated?: unknown }): Pick<AccountManifest, 'legacyMigrated'> {
  return manifest.legacyMigrated === true ? { legacyMigrated: true } : {};
}

/** Settles quietly for an early exit; the caller still awaits the original promise and sees its error. */
function started<T>(promise: Promise<T>): Promise<T> {
  promise.catch(() => undefined);
  return promise;
}

export class AccountVault {
  constructor(private readonly storage: CredentialStorage) {}

  private async perform<T>(operation: CredentialOperation, fn: () => Promise<T>): Promise<T> {
    try { return await fn(); } catch (e) {
      if (e instanceof CredentialStorageError) throw e;
      throw new CredentialStorageError(operation);
    }
  }

  async load(): Promise<{ manifest: AccountManifest; account: Account | null; migratedAccountId?: string }> {
    return this.perform('read', async () => {
      const raw = await this.storage.get(ACCOUNT_MANIFEST_KEY);
      let manifest: AccountManifest;
      let migratedAccountId: string | undefined;
      let activeRead: Promise<Account> | null = null;
      if (raw) {
        manifest = parseManifest(raw);
        // The active credential does not depend on the legacy key, so both reads run together.
        // It is still awaited after the legacy cleanup, so errors surface in the same order as before.
        if (manifest.activeAccountId) activeRead = started(this.read(manifest.activeAccountId));
        if (!manifest.legacyMigrated) {
          const legacy = parseAccount(await this.storage.get(LEGACY_ACCOUNT_KEY));
          if (legacy && manifest.accounts.some(a => a.id === legacy.id)) migratedAccountId = legacy.id;
          // Finish a migration whose final deletion failed on a previous attempt.
          if (legacy) await this.perform('remove', () => this.storage.remove(LEGACY_ACCOUNT_KEY));
          // Only now is the legacy key known to be gone. Recording that is best effort: if the write
          // fails, the next launch reads the (absent) legacy key once more and retries.
          const marked: AccountManifest = { ...manifest, legacyMigrated: true };
          await this.storage.set(ACCOUNT_MANIFEST_KEY, JSON.stringify(marked)).catch(() => undefined);
          manifest = marked;
        }
      }
      else {
        const legacy = parseAccount(await this.storage.get(LEGACY_ACCOUNT_KEY));
        manifest = { version: 1, activeAccountId: null, accounts: [] };
        if (legacy) {
          migratedAccountId = legacy.id;
          manifest = await this.save(legacy, manifest);
          // Remove only after both the new credential and active selection are durable.
          await this.perform('remove', () => this.storage.remove(LEGACY_ACCOUNT_KEY));
        }
      }
      const account = activeRead ? await activeRead
        : manifest.activeAccountId ? await this.read(manifest.activeAccountId) : null;
      return { manifest, account, migratedAccountId };
    });
  }

  async read(id: string): Promise<Account> {
    return this.perform('read', async () => {
      const account = parseAccount(await this.storage.get(accountCredentialKey(id)));
      if (!account || account.id !== id) throw new Error();
      return account;
    });
  }

  async save(account: Account, manifest: AccountManifest): Promise<AccountManifest> {
    return this.perform('save', async () => {
      if (!isValidAccount(account)) throw new Error();
      const { id, baseUrl, username, displayName } = account;
      const next: AccountManifest = { version: 1, activeAccountId: id, accounts: [
        { id, baseUrl, username, displayName, lastUsedAt: Date.now() }, ...manifest.accounts.filter(a => a.id !== id),
      ], ...migratedMarker(manifest) };
      const { salt, token, serverType, serverVersion, openSubsonic, extensions, isAdmin } = account;
      await this.storage.set(accountCredentialKey(id), JSON.stringify({ id, baseUrl, username, displayName,
        salt, token, serverType, serverVersion, openSubsonic, extensions, isAdmin }));
      await this.storage.set(ACCOUNT_MANIFEST_KEY, JSON.stringify(next));
      return next;
    });
  }

  async select(id: string, manifest: AccountManifest): Promise<AccountManifest> {
    return this.perform('save', async () => {
      if (!manifest.accounts.some(a => a.id === id)) throw new Error();
      const next = { ...manifest, activeAccountId: id };
      await this.storage.set(ACCOUNT_MANIFEST_KEY, JSON.stringify(next));
      return next;
    });
  }

  async remove(id: string, manifest: AccountManifest): Promise<AccountManifest> {
    return this.perform('remove', async () => {
      const next: AccountManifest = { version: 1,
        activeAccountId: manifest.activeAccountId === id ? null : manifest.activeAccountId,
        accounts: manifest.accounts.filter(a => a.id !== id), ...migratedMarker(manifest) };
      // A failed removal must never report a successful sign-out.
      await this.storage.remove(accountCredentialKey(id));
      await this.storage.set(ACCOUNT_MANIFEST_KEY, JSON.stringify(next));
      await this.storage.remove(LEGACY_ACCOUNT_KEY);
      return next;
    });
  }
}
