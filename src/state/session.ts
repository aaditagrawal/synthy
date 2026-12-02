import { setCarArtworkAccount } from '../auto/artworkAccount';
import { extensionsMap, SubsonicClient } from '../api/client';
import { SubsonicError, friendlyMessage, isAbortError } from '../api/errors';
import { networkAllowed, onNetworkAllowed, onNetworkBlocked } from '../api/networkPolicy';
import type { Account } from '../api/types';
import { bindAccountSettings } from './settings';
import { createSessionStore, type AccountPatch } from './sessionStore';
import { secure } from './storage';

export type { AccountPatch, SavedServer, SessionState, SessionStatus } from './sessionStore';
export { CredentialStorageError, accountCredentialKey } from './accountVault';
export type { RetainedAccount } from './accountVault';

const session = createSessionStore({ secure, bindSettings: bindAccountSettings,
  closeDb: async () => (await import('../db/database')).closeAccountDb(),
  openDb: async id => (await import('../db/database')).openAccountDb(id),
});
export const useSession = session.store;
export const hydrateSession = session.hydrate;

let validation: { client: SubsonicClient; promise: Promise<void>; signal?: AbortSignal } | null = null;
let pendingValidation: { accountId: string; signal?: AbortSignal } | null = null;

/** Offline calls defer one validation to reconnect, scoped to the originating account. */
export function revalidateSession(signal?: AbortSignal): Promise<void> {
  const { client, account } = useSession.getState();
  if (!client || !account || signal?.aborted) return Promise.resolve();
  if (!networkAllowed()) { pendingValidation = { accountId: account.id, signal }; return Promise.resolve(); }
  if (validation?.client === client) return validation.promise;
  pendingValidation = null;
  const entry = { client, promise: Promise.resolve(), signal };
  entry.promise = (async () => {
    try {
      const pong = await client.ping({ signal });
      const serverVersion = typeof pong.serverVersion === 'string' ? pong.serverVersion : account.serverVersion;
      const patch: AccountPatch = {};
      if (serverVersion !== account.serverVersion || Object.keys(account.extensions).length === 0) {
        patch.serverVersion = serverVersion;
        if (pong.openSubsonic === true) {
          patch.openSubsonic = true;
          try { patch.extensions = extensionsMap(await client.getOpenSubsonicExtensions({ signal })); }
          catch (e) { if (e instanceof SubsonicError && e.kind === 'auth') throw e; }
        }
      }
      if (useSession.getState().client !== client) return;
      if (Object.keys(patch).length) await useSession.getState().updateAccount(patch, account.id);
      if (useSession.getState().account?.id === account.id) useSession.getState().setAuthError(null);
    } catch (e) {
      if (isAbortError(e)) return;
      if (!networkAllowed() && useSession.getState().client === client) pendingValidation = { accountId: account.id, signal };
      if (e instanceof SubsonicError && e.kind === 'auth' && useSession.getState().client === client) {
        useSession.getState().setAuthError(friendlyMessage(e));
      }
    } finally {
      if (validation === entry) validation = null;
      queueMicrotask(resumeValidation);
    }
  })();
  validation = entry;
  return entry.promise;
}
function resumeValidation(): void {
  if (!networkAllowed() || validation) return;
  const pending = pendingValidation;
  pendingValidation = null;
  if (pending && !pending.signal?.aborted && useSession.getState().account?.id === pending.accountId) void revalidateSession(pending.signal);
}
onNetworkAllowed(() => { queueMicrotask(resumeValidation); });
onNetworkBlocked(() => {
  if (validation && validation.client === useSession.getState().client) pendingValidation = { accountId: validation.client.account.id, signal: validation.signal };
});
useSession.subscribe((s, previous) => {
  if (s.account?.id !== previous.account?.id) {
    pendingValidation = null;
    setCarArtworkAccount(s.account?.id ?? null);
  }
});

export function getClient(): SubsonicClient {
  const client = useSession.getState().client;
  if (!client) throw new SubsonicError('Not signed in', { kind: 'auth' });
  return client;
}
export function getClientOrNull(): SubsonicClient | null { return useSession.getState().client; }
export function getAccount(): Account | null { return useSession.getState().account; }
