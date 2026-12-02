// Native glue only. Lazy import keeps the pure barrel and all engine tests runnable in Bun.
// Verified against Expo SDK 58 docs and installed expo-sqlite/build/Storage.d.ts + src/Storage.ts.
import { createRuleStore } from './ruleStore';

const store = createRuleStore({
  async getItemAsync(key) {
    const { default: storage } = await import('expo-sqlite/kv-store');
    return storage.getItemAsync(key);
  },
  async setItemAsync(key, update) {
    const { default: storage } = await import('expo-sqlite/kv-store');
    await storage.setItemAsync(key, update);
  },
});

export const { listRules, saveRule, deleteRule, renameRule } = store;
