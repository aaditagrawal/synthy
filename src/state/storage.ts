// Native persistence adapters for app-wide state.
// - `secure`: Keychain/Keystore via expo-secure-store (account credentials). Readable after
//   first unlock so background playback/scrobble tasks work while the device is locked.
// - `kv`: expo-sqlite/kv-store with synchronous reads (settings hydrate at module load).
// Web uses storage.web.ts (localStorage).

import * as SecureStore from 'expo-secure-store';
import { Storage } from 'expo-sqlite/kv-store';

const SECURE_OPTS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK,
};

export const secure = {
  async get(key: string): Promise<string | null> {
    return SecureStore.getItemAsync(key, SECURE_OPTS);
  },
  async set(key: string, value: string): Promise<void> {
    await SecureStore.setItemAsync(key, value, SECURE_OPTS);
  },
  async remove(key: string): Promise<void> {
    await SecureStore.deleteItemAsync(key, SECURE_OPTS);
  },
};

export const kv = {
  getSync(key: string): string | null {
    try {
      return Storage.getItemSync(key);
    } catch {
      return null;
    }
  },
  setSync(key: string, value: string): void {
    try {
      Storage.setItemSync(key, value);
    } catch {
      // Persistence is best-effort; in-memory state stays authoritative for this run.
    }
  },
  removeSync(key: string): void {
    try {
      Storage.removeItemSync(key);
    } catch {
      // ignore
    }
  },
};
