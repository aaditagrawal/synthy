// Pure persistence contract. The platform adapter supplies SQLite KV's atomic update function.
import { MIX_RULE_VERSION, MixRuleValidationError, validateRule, type MixRule } from './rules';

export interface MixRuleStorage {
  getItemAsync(key: string): Promise<string | null>;
  /** Must atomically read/update the key. expo-sqlite/kv-store does this in an exclusive transaction. */
  setItemAsync(key: string, update: (previous: string | null) => string): Promise<void>;
}

export interface MixRuleStore {
  listRules(accountId: string): Promise<MixRule[]>;
  saveRule(accountId: string, rule: MixRule): Promise<MixRule>;
  deleteRule(accountId: string, ruleId: string): Promise<boolean>;
  renameRule(accountId: string, ruleId: string, name: string): Promise<MixRule>;
}

export class MixRuleNotFoundError extends Error {
  constructor() {
    super('This saved mix rule no longer exists.');
    this.name = 'MixRuleNotFoundError';
  }
}

export function ruleStorageKey(accountId: string): string {
  if (!accountId.trim() || accountId !== accountId.trim() || /[\u0000-\u001f\u007f]/u.test(accountId)) {
    throw new MixRuleValidationError('Choose an account before using saved mixes.');
  }
  return `beatly.mixRules:${encodeURIComponent(accountId)}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function read(previous: string | null): MixRule[] {
  if (previous === null) return [];
  let value: unknown;
  try { value = JSON.parse(previous); } catch { throw new MixRuleValidationError('Saved mix rules contain invalid JSON.'); }
  if (!isRecord(value) || value.version !== MIX_RULE_VERSION || !Array.isArray(value.rules)) {
    throw new MixRuleValidationError('Unsupported saved mix rules format.');
  }
  const rules = value.rules.map(validateRule);
  if (new Set(rules.map((r) => r.id)).size !== rules.length) throw new MixRuleValidationError('Saved mix rule ids must be unique.');
  return rules;
}

function write(rules: readonly MixRule[]): string {
  return JSON.stringify({ version: MIX_RULE_VERSION, rules: rules.slice().sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0) });
}

/**
 * All calls capture an explicit account. Never consult global session state after awaiting storage.
 * Invalid/unknown stored data is reported, never silently replaced. Storage failures propagate.
 */
export function createRuleStore(storage: MixRuleStorage): MixRuleStore {
  return {
    async listRules(accountId) {
      return read(await storage.getItemAsync(ruleStorageKey(accountId)));
    },
    async saveRule(accountId, value) {
      const key = ruleStorageKey(accountId);
      const rule = validateRule(value);
      await storage.setItemAsync(key, (previous) => {
        const rules = read(previous);
        const index = rules.findIndex((r) => r.id === rule.id);
        if (index === -1) rules.push(rule);
        else rules[index] = rule;
        return write(rules);
      });
      return rule;
    },
    async deleteRule(accountId, ruleId) {
      const key = ruleStorageKey(accountId);
      let deleted = false;
      await storage.setItemAsync(key, (previous) => {
        const rules = read(previous);
        const remaining = rules.filter((r) => r.id !== ruleId);
        deleted = rules.length !== remaining.length;
        return write(remaining);
      });
      return deleted;
    },
    async renameRule(accountId, ruleId, name) {
      const key = ruleStorageKey(accountId);
      let renamed: MixRule | undefined;
      await storage.setItemAsync(key, (previous) => {
        const rules = read(previous);
        const index = rules.findIndex((r) => r.id === ruleId);
        if (index === -1) throw new MixRuleNotFoundError();
        renamed = validateRule({ ...rules[index], name });
        rules[index] = renamed;
        return write(rules);
      });
      if (!renamed) throw new MixRuleNotFoundError();
      return renamed;
    },
  };
}
