// Connectivity store backed by expo-network. Initialised at import: one async read plus a native
// change listener, so `useNetwork.getState()` is usable synchronously from non-React code.
import * as Network from 'expo-network';
import { create } from 'zustand';
import { updateNetworkPolicy } from '../api/networkPolicy';

import { useSettings } from '@/state/settings';

import { deriveNetwork, type NetworkSnapshot, type NetworkType } from './policy';

export type { NetworkType } from './policy';

export interface NetworkState extends NetworkSnapshot {
  /** False until the first native reading arrives (values are optimistic defaults until then). */
  known: boolean;
}

export const useNetwork = create<NetworkState>()(() => ({
  online: true,
  type: 'unknown' as NetworkType,
  metered: null,
  known: false,
}));
useNetwork.subscribe(s => updateNetworkPolicy({ connected: s.online }));

function apply(state: Network.NetworkState): void {
  const next = deriveNetwork({ type: state.type, isConnected: state.isConnected });
  const prev = useNetwork.getState();
  if (prev.known && prev.online === next.online && prev.type === next.type && prev.metered === next.metered) return;
  useNetwork.setState({ ...next, known: true });
}

let started = false;

function start(): void {
  if (started) return;
  started = true;
  try {
    Network.addNetworkStateListener(apply);
  } catch {
    // Native module unavailable (tests/unsupported platform): stay with optimistic defaults.
  }
  refreshNetwork();
}

/** Re-reads the connection (e.g. when the app returns to the foreground). */
export function refreshNetwork(): void {
  Network.getNetworkStateAsync().then(apply, () => undefined);
}

/** Reads the connection now (bypassing the listener's debounce) and returns the stored snapshot. */
export async function readNetworkNow(): Promise<NetworkState> {
  try {
    apply(await Network.getNetworkStateAsync());
  } catch {
    // Keep the last known state.
  }
  return useNetwork.getState();
}

start();

/** True when the app must not touch the network: Offline mode is on or there is no connection. */
export function isOfflineNow(): boolean {
  return useSettings.getState().offlineMode || !useNetwork.getState().online;
}

export function useIsOffline(): boolean {
  const offlineMode = useSettings((s) => s.offlineMode);
  const online = useNetwork((s) => s.online);
  return offlineMode || !online;
}
