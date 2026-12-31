import { describe, expect, test } from 'bun:test';
import type { Account } from '../api/types';
import { ACCOUNT_MANIFEST_KEY, accountCredentialKey, CredentialStorageError, LEGACY_ACCOUNT_KEY } from './accountVault';
import { createSessionStore } from './sessionStore';
import { createSettingsStore, settingsKey } from './settingsStore';

const a: Account = { id: 'aaaaaaaaaaaaaaaa', baseUrl: 'https://a.test', username: 'A', salt: 'salt-a', token: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  serverType: 'navidrome', serverVersion: '0.64.2', openSubsonic: true, extensions: { formPost: [1] } };
const b: Account = { ...a, id: 'bbbbbbbbbbbbbbbb', baseUrl: 'https://b.test', username: 'B', token: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' };
function setup() {
  const values = new Map<string, string>();
  let fail: 'get' | 'set' | 'remove' | null = null;
  // Read log and the read "rounds": a read issued while another is pending joins its round.
  const reads: string[] = [];
  let pending = 0;
  let rounds = 0;
  const secure = {
    async get(k: string) {
      reads.push(k);
      if (pending++ === 0) rounds++;
      try {
        await Bun.sleep(1);
        if (fail === 'get') throw new Error('PRIVATE PLATFORM DATA');
        return values.get(k) ?? null;
      } finally { pending--; }
    },
    async set(k: string, v: string) { if (fail === 'set') throw new Error('PRIVATE PLATFORM DATA'); values.set(k, v); },
    async remove(k: string) { if (fail === 'remove') throw new Error('PRIVATE PLATFORM DATA'); values.delete(k); },
  };
  const publicValues = new Map<string, string>();
  const settings = createSettingsStore({ getSync: k => publicValues.get(k) ?? null,
    setSync: (k, v) => { publicValues.set(k, v); }, removeSync: k => { publicValues.delete(k); } });
  let database: string | null = null;
  const events: string[] = [];
  const deps = { secure, bindSettings: settings.bindAccount,
    async closeDb() { events.push(`close:${database}`); database = null; },
    async openDb(id: string) { expect(database).toBeNull(); events.push(`open:${id}`); database = id; },
  };
  const session = createSessionStore(deps);
  return { ...session, values, publicValues, settings, events, deps, fail: (op: typeof fail) => { fail = op; }, database: () => database,
    reads, rounds: () => rounds, resetReads: () => { reads.length = 0; rounds = 0; } };
}

describe('W22 retained accounts and W03 settings isolation', () => {
  test('A/B switch retains separate credentials and closes/opens the right DB before publication', async () => {
    const s = setup();
    s.store.subscribe(state => {
      if (state.status === 'signedIn') expect(s.database()).toBe(state.account?.id ?? null);
    });
    await s.store.getState().signIn(a);
    s.settings.store.getState().addRecentSearch({ kind: 'query', query: 'only A', at: 1 });
    s.settings.store.getState().set('musicFolderId', 42);
    s.settings.store.getState().set('playbackRate', 1.5);
    await s.store.getState().signIn(b);
    expect(s.settings.store.getState().recentSearches).toEqual([]);
    expect(s.settings.store.getState().musicFolderId).toBeNull();
    expect(s.settings.store.getState().playbackRate).toBe(1);
    s.settings.store.getState().addRecentSearch({ kind: 'album', id: 'same-id', title: 'B only', at: 2 });
    await s.store.getState().switchAccount(a.id);
    expect(s.settings.store.getState().recentSearches).toEqual([{ kind: 'query', query: 'only A', at: 1 }]);
    expect(s.settings.store.getState().musicFolderId).toBe(42);
    expect(s.settings.store.getState().playbackRate).toBe(1.5);
    expect(s.values.has(accountCredentialKey(a.id))).toBe(true);
    expect(s.values.has(accountCredentialKey(b.id))).toBe(true);
    expect(s.store.getState().retainedAccounts).toHaveLength(2);
    expect(JSON.stringify(s.store.getState().retainedAccounts)).not.toContain(a.token);
    expect(s.events.slice(-4)).toEqual(['close:aaaaaaaaaaaaaaaa', 'open:bbbbbbbbbbbbbbbb', 'close:bbbbbbbbbbbbbbbb', 'open:aaaaaaaaaaaaaaaa']);
    const reboot = createSessionStore(s.deps);
    await reboot.hydrate();
    expect(reboot.store.getState().account?.id).toBe(a.id);
    await reboot.store.getState().switchAccount(b.id);
    expect(s.settings.store.getState().recentSearches[0]).toMatchObject({ title: 'B only' });
    await reboot.store.getState().signOut();
    expect(s.values.has(accountCredentialKey(b.id))).toBe(false);
    expect(s.values.has(accountCredentialKey(a.id))).toBe(true);
    expect(reboot.store.getState().retainedAccounts.map(x => x.id)).toEqual([a.id]);
    expect(s.settings.store.getState().recentSearches).toEqual([]);
  });

  test('single-account credentials/settings migrate once, without leaking to a new account', async () => {
    const s = setup();
    s.values.set(LEGACY_ACCOUNT_KEY, JSON.stringify(a));
    s.publicValues.set('beatly.settings', JSON.stringify({ recentSearches: [{ kind: 'query', query: 'legacy A', at: 1 }], musicFolderId: 7 }));
    await s.hydrate();
    expect(s.values.has(LEGACY_ACCOUNT_KEY)).toBe(false);
    expect(s.values.has(accountCredentialKey(a.id))).toBe(true);
    expect(JSON.parse(s.values.get(ACCOUNT_MANIFEST_KEY)!).activeAccountId).toBe(a.id);
    expect(s.publicValues.has(settingsKey(a.id))).toBe(true);
    expect(s.settings.store.getState().musicFolderId).toBe(7);
    await s.store.getState().signIn(b);
    expect(s.settings.store.getState().recentSearches).toEqual([]);
    expect(s.settings.store.getState().musicFolderId).toBeNull();
    await s.store.getState().switchAccount(a.id);
    expect(s.settings.store.getState().recentSearches[0]).toMatchObject({ query: 'legacy A' });
  });

  test('SecureStore read/write/removal errors reject with recovery and never report durable success', async () => {
    const s = setup();
    s.fail('get');
    await expect(s.hydrate()).rejects.toBeInstanceOf(CredentialStorageError);
    expect(s.store.getState().storageError).toMatchObject({ operation: 'read', recovery: 'retry' });
    expect(s.store.getState().storageError?.message).not.toContain('PRIVATE');
    s.fail(null); await s.hydrate();
    s.fail('set');
    await expect(s.store.getState().signIn(a)).rejects.toMatchObject({ operation: 'save' });
    expect(s.store.getState().account).toBeNull();
    s.fail(null); await s.store.getState().signIn(a);
    s.fail('remove');
    await expect(s.store.getState().signOut()).rejects.toMatchObject({ operation: 'remove' });
    expect(s.store.getState().status).toBe('signedIn');
    expect(s.values.has(accountCredentialKey(a.id))).toBe(true);
    s.fail(null); await s.store.getState().signOut();
    expect(s.store.getState().storageError).toBeNull();
    expect(s.store.getState().status).toBe('signedOut');
    await s.store.getState().signIn(b); // a failed queued operation does not poison the chain
    expect(s.store.getState().account?.id).toBe(b.id);
  });

  test('queued switching and stale metadata updates cannot patch another account', async () => {
    const s = setup();
    await s.store.getState().signIn(a);
    await s.store.getState().signIn(b);
    await s.store.getState().switchAccount(a.id);
    const switching = s.store.getState().switchAccount(b.id);
    const stalePatch = s.store.getState().updateAccount({ displayName: 'A only' });
    await Promise.all([switching, stalePatch]);
    expect(s.store.getState().account?.id).toBe(b.id);
    expect(s.store.getState().account?.displayName).toBeUndefined();
    await s.store.getState().removeAccount(a.id);
    expect(s.store.getState().account?.id).toBe(b.id);
    expect(s.values.has(accountCredentialKey(a.id))).toBe(false);
    await expect(s.store.getState().switchAccount(a.id)).rejects.toBeInstanceOf(CredentialStorageError);
    expect(s.store.getState().account?.id).toBe(b.id);
  });

  test('migration deletion failure can retry without losing the legacy account settings', async () => {
    const s = setup();
    s.values.set(LEGACY_ACCOUNT_KEY, JSON.stringify(a));
    s.publicValues.set('beatly.settings', JSON.stringify({ musicFolderId: 9 }));
    s.fail('remove');
    await expect(s.hydrate()).rejects.toMatchObject({ operation: 'remove' });
    expect(s.values.has(LEGACY_ACCOUNT_KEY)).toBe(true);
    expect(s.values.has(accountCredentialKey(a.id))).toBe(true);
    s.fail(null); await s.hydrate();
    expect(s.values.has(LEGACY_ACCOUNT_KEY)).toBe(false);
    expect(s.settings.store.getState().musicFolderId).toBe(9);
  });

  test('migration deletion failure leaves the legacy key to be read again; success records the marker', async () => {
    const s = setup();
    s.values.set(LEGACY_ACCOUNT_KEY, JSON.stringify(a));
    s.fail('remove');
    await expect(s.hydrate()).rejects.toMatchObject({ operation: 'remove' });
    expect(JSON.parse(s.values.get(ACCOUNT_MANIFEST_KEY)!).legacyMigrated).toBeUndefined();
    s.fail(null);
    await s.hydrate();
    expect(s.values.has(LEGACY_ACCOUNT_KEY)).toBe(false);
    expect(JSON.parse(s.values.get(ACCOUNT_MANIFEST_KEY)!).legacyMigrated).toBe(true);
  });
});

describe('launch secure-storage reads', () => {
  const reboot = async (s: ReturnType<typeof setup>) => {
    s.resetReads();
    const next = createSessionStore(s.deps);
    await next.hydrate();
    return next;
  };

  test('a manifest without the marker (upgrade) reads the legacy key once, then records the marker', async () => {
    const s = setup();
    await s.store.getState().signIn(a);
    // A manifest written by the previous release has no marker.
    const { legacyMigrated: _, ...previous } = JSON.parse(s.values.get(ACCOUNT_MANIFEST_KEY)!);
    s.values.set(ACCOUNT_MANIFEST_KEY, JSON.stringify(previous));
    const first = await reboot(s);
    expect(first.store.getState().account?.id).toBe(a.id);
    expect(s.reads).toContain(LEGACY_ACCOUNT_KEY);
    expect(JSON.parse(s.values.get(ACCOUNT_MANIFEST_KEY)!)).toMatchObject({ legacyMigrated: true, activeAccountId: a.id });
    const second = await reboot(s);
    expect(second.store.getState().account?.id).toBe(a.id);
    expect(s.reads).not.toContain(LEGACY_ACCOUNT_KEY);
    expect(s.reads.sort()).toEqual([ACCOUNT_MANIFEST_KEY, accountCredentialKey(a.id), 'beatly.savedServers'].sort());
    // Manifest and saved servers together, then the active credential: two rounds instead of four.
    expect(s.rounds()).toBe(2);
  });

  test('a legacy-only install still migrates, and the marker survives later manifest writes', async () => {
    const s = setup();
    s.values.set(LEGACY_ACCOUNT_KEY, JSON.stringify(a));
    await s.hydrate();
    expect(s.store.getState().account?.id).toBe(a.id);
    expect(s.values.has(LEGACY_ACCOUNT_KEY)).toBe(false);
    // The marker is written only after deletion, by the next launch that finds the key gone.
    const next = await reboot(s);
    expect(s.reads).toContain(LEGACY_ACCOUNT_KEY);
    expect(JSON.parse(s.values.get(ACCOUNT_MANIFEST_KEY)!).legacyMigrated).toBe(true);
    await next.store.getState().signIn(b);
    await next.store.getState().switchAccount(a.id);
    await next.store.getState().removeAccount(b.id);
    expect(JSON.parse(s.values.get(ACCOUNT_MANIFEST_KEY)!).legacyMigrated).toBe(true);
    const later = await reboot(s);
    expect(later.store.getState().account?.id).toBe(a.id);
    expect(s.reads).not.toContain(LEGACY_ACCOUNT_KEY);
  });

  test('with the marker set, a stray legacy key is ignored and an unreadable credential still fails the launch', async () => {
    const s = setup();
    await s.store.getState().signIn(a);
    await reboot(s); // records the marker
    s.values.set(LEGACY_ACCOUNT_KEY, JSON.stringify(b));
    s.values.delete(accountCredentialKey(a.id));
    const next = createSessionStore(s.deps);
    await expect(next.hydrate()).rejects.toMatchObject({ operation: 'read' });
    expect(s.values.has(LEGACY_ACCOUNT_KEY)).toBe(true);
  });

  test('a failing marker write does not fail the launch', async () => {
    const s = setup();
    await s.store.getState().signIn(a);
    const { legacyMigrated: _, ...previous } = JSON.parse(s.values.get(ACCOUNT_MANIFEST_KEY)!);
    s.values.set(ACCOUNT_MANIFEST_KEY, JSON.stringify(previous));
    s.fail('set');
    const next = createSessionStore(s.deps);
    await next.hydrate();
    expect(next.store.getState().account?.id).toBe(a.id);
    expect(JSON.parse(s.values.get(ACCOUNT_MANIFEST_KEY)!).legacyMigrated).toBeUndefined();
  });
});
