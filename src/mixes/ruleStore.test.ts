import { describe, expect, test } from 'bun:test';

import { createMixRule, createRuleStore, MixRuleNotFoundError, MixRuleValidationError, ruleStorageKey, startRule, type MixRuleStorage } from './index';
import { syntheticLibrary } from './synthetic';

/** Models KV's atomic updater, including serial updates from separate store instances. */
class MemoryStorage implements MixRuleStorage {
  data = new Map<string, string>();
  failWrites = false;
  private pending: Promise<void> = Promise.resolve();
  async getItemAsync(key: string): Promise<string | null> { return this.data.get(key) ?? null; }
  setItemAsync(key: string, update: (previous: string | null) => string): Promise<void> {
    const operation = this.pending.catch(() => undefined).then(() => {
      if (this.failWrites) throw new Error('Disk full');
      this.data.set(key, update(this.data.get(key) ?? null));
    });
    this.pending = operation;
    return operation;
  }
}

describe('account-scoped saved mix rules', () => {
  test('CRUD survives new store instances and isolates identical ids in different accounts', async () => {
    const storage = new MemoryStorage();
    const store = createRuleStore(storage);
    const a = createMixRule({ id: 'shared-id', name: 'A', filters: { genres: ['Rock'] } });
    const b = createMixRule({ id: 'shared-id', name: 'B', filters: { genres: ['Pop'] } });
    expect(await store.listRules('A')).toEqual([]);
    await store.saveRule('A', a);
    await store.saveRule('B', b);
    const restarted = createRuleStore(storage);
    expect(await restarted.listRules('A')).toEqual([a]);
    expect(await restarted.listRules('B')).toEqual([b]);
    expect(await restarted.renameRule('A', a.id, ' Renamed ')).toMatchObject({ name: 'Renamed', filters: a.filters });
    expect((await restarted.listRules('B'))[0].name).toBe('B');
    expect(await restarted.deleteRule('A', a.id)).toBe(true);
    expect(await restarted.deleteRule('A', a.id)).toBe(false);
    expect(await restarted.listRules('A')).toEqual([]);
    expect(await restarted.listRules('B')).toEqual([b]);
  });

  test('save replaces a rule with the same id, while returned/editor data cannot mutate persisted data', async () => {
    const storage = new MemoryStorage();
    const store = createRuleStore(storage);
    const r = createMixRule({ id: 'rule', name: 'Original' });
    const saved = await store.saveRule('A', r);
    r.name = 'Changed original';
    saved.name = 'Changed return';
    const listed = await store.listRules('A');
    expect(listed[0].name).toBe('Original');
    listed[0].name = 'Changed list';
    await store.saveRule('A', createMixRule({ id: 'rule', name: 'Replacement', limit: 20 }));
    expect(await store.listRules('A')).toHaveLength(1);
    expect((await store.listRules('A'))[0]).toMatchObject({ name: 'Replacement', limit: 20 });
    expect(JSON.parse(storage.data.get(ruleStorageKey('A'))!).version).toBe(1);
  });

  test('simultaneous saves and rename/delete updates cannot overwrite one another', async () => {
    const storage = new MemoryStorage();
    const first = createRuleStore(storage);
    const second = createRuleStore(storage);
    await Promise.all(Array.from({ length: 30 }, (_, i) => (i % 2 ? first : second)
      .saveRule('A', createMixRule({ id: `r${i}`, name: `Rule ${i}` }))));
    await Promise.all([first.renameRule('A', 'r1', 'New name'), second.deleteRule('A', 'r2')]);
    const rules = await first.listRules('A');
    expect(rules).toHaveLength(29);
    expect(rules.find((r) => r.id === 'r1')?.name).toBe('New name');
    expect(rules.some((r) => r.id === 'r2')).toBe(false);
  });

  test('a delayed save stays with its captured account after a switch', async () => {
    const storage = new MemoryStorage();
    const store = createRuleStore(storage);
    let active = 'A';
    const saving = store.saveRule(active, createMixRule({ id: 'r', name: 'A only' }));
    active = 'B';
    await saving;
    expect(await store.listRules(active)).toEqual([]);
    expect(await store.listRules('A')).toHaveLength(1);
  });

  test('invalid/unknown stored formats stay intact and every operation reports the error', async () => {
    const storage = new MemoryStorage();
    const store = createRuleStore(storage);
    const r = createMixRule({ id: 'r', name: 'Valid' });
    for (const raw of ['{', '{"version":2,"rules":[]}', '{"version":1,"rules":[null]}',
      JSON.stringify({ version: 1, rules: [r, r] })]) {
      storage.data.set(ruleStorageKey('A'), raw);
      await expect(store.listRules('A')).rejects.toBeInstanceOf(MixRuleValidationError);
      await expect(store.saveRule('A', r)).rejects.toBeInstanceOf(MixRuleValidationError);
      await expect(store.renameRule('A', 'r', 'New')).rejects.toBeInstanceOf(MixRuleValidationError);
      await expect(store.deleteRule('A', 'r')).rejects.toBeInstanceOf(MixRuleValidationError);
      expect(storage.data.get(ruleStorageKey('A'))).toBe(raw);
    }
  });

  test('write and validation failures never report durable success or erase existing rules', async () => {
    const storage = new MemoryStorage();
    const store = createRuleStore(storage);
    const r = createMixRule({ id: 'r', name: 'Valid' });
    await store.saveRule('A', r);
    const previous = storage.data.get(ruleStorageKey('A'));
    await expect(store.renameRule('A', 'r', '')).rejects.toBeInstanceOf(MixRuleValidationError);
    await expect(store.renameRule('B', 'r', 'Missing')).rejects.toBeInstanceOf(MixRuleNotFoundError);
    storage.failWrites = true;
    await expect(store.saveRule('A', r)).rejects.toThrow('Disk full');
    await expect(store.renameRule('A', 'r', 'New')).rejects.toThrow('Disk full');
    await expect(store.deleteRule('A', 'r')).rejects.toThrow('Disk full');
    expect(storage.data.get(ruleStorageKey('A'))).toBe(previous);
    await expect(store.listRules('')).rejects.toBeInstanceOf(MixRuleValidationError);
    expect(ruleStorageKey('a:b')).not.toBe(ruleStorageKey('a%3Ab'));
  });

  test('editing, listing and deleting rules do not change a queue from an earlier explicit Start', async () => {
    const store = createRuleStore(new MemoryStorage());
    const r = createMixRule({ id: 'r', name: 'First', mode: 'random', sort: 'title', limit: 1 });
    const tracks = syntheticLibrary(5).map((t) => ({ ...t, accountId: 'A' }));
    const started = startRule(r, tracks, [], { learnFromHistory: true,
      scope: { accountId: 'A', offline: false, readyIds: new Set() } });
    const ids = started.result.songIds.slice();
    await store.saveRule('A', r);
    await store.renameRule('A', 'r', 'Renamed');
    await store.saveRule('A', { ...r, limit: 5 });
    await store.listRules('A');
    await store.deleteRule('A', 'r');
    expect(started.result.songIds).toEqual(ids);
    expect(started.result.songIds).toHaveLength(1);
    expect(started.rule.name).toBe('First');
  });
});
