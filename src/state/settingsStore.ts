import { create } from 'zustand';
import { DEFAULT_SETTINGS, addRecent, pickSettings, removeRecent, sanitizeSettings, sanitizeValue,
  type RecentSearch, type Settings } from './settingsModel';

export interface SettingsStorage {
  getSync(key: string): string | null;
  setSync(key: string, value: string): void;
  removeSync(key: string): void;
}

export interface SettingsActions {
  set<K extends keyof Settings>(key: K, value: Settings[K]): void;
  update(patch: Partial<Settings>): void;
  reset(): void;
  addRecentSearch(item: RecentSearch): void;
  removeRecentSearch(key: string): void;
  clearRecentSearches(): void;
}
export type SettingsState = Settings & SettingsActions;

export function settingsKey(accountId: string): string { return `beatly.settings.${accountId}`; }

export function createSettingsStore(kv: SettingsStorage) {
  let activeId: string | null = null;
  const defaults = () => ({ ...DEFAULT_SETTINGS, recentSearches: [] });
  const persist = (state: Settings) => {
    if (activeId) kv.setSync(settingsKey(activeId), JSON.stringify(pickSettings(state)));
  };
  const store = create<SettingsState>()((set, get) => ({
    ...defaults(),
    set(key, value) {
      const next = sanitizeValue(key, value);
      if (Object.is(get()[key], next)) return;
      set({ [key]: next } as Pick<Settings, typeof key>);
      persist(get());
    },
    update(patch) { set(sanitizeSettings({ ...pickSettings(get()), ...patch })); persist(get()); },
    reset() { set({ ...defaults(), recentSearches: get().recentSearches }); persist(get()); },
    addRecentSearch(item) { set({ recentSearches: addRecent(get().recentSearches, item) }); persist(get()); },
    removeRecentSearch(key) { set({ recentSearches: removeRecent(get().recentSearches, key) }); persist(get()); },
    clearRecentSearches() { set({ recentSearches: [] }); persist(get()); },
  }));

  function bindAccount(accountId: string | null, migrateLegacy = false): void {
    if (accountId === activeId) return;
    let raw = accountId ? kv.getSync(settingsKey(accountId)) : null;
    if (accountId && !raw && (migrateLegacy || kv.getSync('beatly.lastAccountId') === accountId)) {
      raw = kv.getSync('beatly.settings');
      if (raw) {
        kv.setSync(settingsKey(accountId), raw);
        kv.removeSync('beatly.settings');
      }
    }
    activeId = accountId;
    let next: Settings = defaults();
    if (raw) { try { next = sanitizeSettings(JSON.parse(raw)); } catch { /* corrupt settings use defaults */ } }
    store.setState(next);
  }
  return { store, bindAccount };
}
