import { updateNetworkPolicy } from '../api/networkPolicy';
import { createSettingsStore } from './settingsStore';
import type { Settings } from './settingsModel';
import { kv } from './storage';

export * from './settingsModel';
export type { SettingsActions, SettingsState } from './settingsStore';

const settings = createSettingsStore(kv);
export const useSettings = settings.store;
export const bindAccountSettings = settings.bindAccount;

export function getSettings(): Settings { return useSettings.getState(); }

updateNetworkPolicy({ offlineMode: useSettings.getState().offlineMode });
useSettings.subscribe(s => updateNetworkPolicy({ offlineMode: s.offlineMode }));
