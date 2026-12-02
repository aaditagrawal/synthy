import { SubsonicError } from './errors';

let offlineMode = false;
let connected = true;
const listeners = new Set<() => void>();
const allowedListeners = new Set<() => void>();

export class OfflineError extends SubsonicError {
  constructor() {
    super('Offline mode is active or there is no connection.', { kind: 'offline' });
    this.name = 'OfflineError';
  }
}

export function networkAllowed(): boolean { return !offlineMode && connected; }
export function assertNetworkAllowed(): void { if (!networkAllowed()) throw new OfflineError(); }

/** Bound synchronously at settings hydration and on native connectivity changes. */
export function updateNetworkPolicy(patch: { offlineMode?: boolean; connected?: boolean }): void {
  const wasAllowed = networkAllowed();
  offlineMode = patch.offlineMode ?? offlineMode;
  connected = patch.connected ?? connected;
  if (!networkAllowed()) for (const listener of listeners) listener();
  if (!wasAllowed && networkAllowed()) for (const listener of allowedListeners) listener();
}

/** Emits only on a blocked-to-allowed transition, not on repeated connectivity readings. */
export function onNetworkAllowed(listener: () => void): () => void {
  allowedListeners.add(listener);
  return () => { allowedListeners.delete(listener); };
}

export function onNetworkBlocked(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
