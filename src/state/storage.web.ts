// Web has no SecureStore. Keep credentials in memory for this page session only.
// Public settings can still use localStorage.

function ls(): Storage | null {
  try {
    return typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage : null;
  } catch {
    return null;
  }
}

const sessionValues = new Map<string, string>();
const PUBLIC_METADATA_KEY = 'beatly.savedServers';
// Remove credentials written by earlier builds. Never hydrate tokens from localStorage.
try { ls()?.removeItem('beatly.account'); } catch { /* unavailable storage */ }

export const secure = {
  async get(key: string): Promise<string | null> {
    return key === PUBLIC_METADATA_KEY ? ls()?.getItem(key) ?? null : sessionValues.get(key) ?? null;
  },
  async set(key: string, value: string): Promise<void> {
    if (key === PUBLIC_METADATA_KEY) ls()?.setItem(key, value);
    else sessionValues.set(key, value);
  },
  async remove(key: string): Promise<void> {
    sessionValues.delete(key);
    if (key === PUBLIC_METADATA_KEY) ls()?.removeItem(key);
  },
};

export const kv = {
  getSync(key: string): string | null {
    return ls()?.getItem(key) ?? null;
  },
  setSync(key: string, value: string): void {
    try {
      ls()?.setItem(key, value);
    } catch {
      // quota or privacy mode: keep in-memory state
    }
  },
  removeSync(key: string): void {
    ls()?.removeItem(key);
  },
};
