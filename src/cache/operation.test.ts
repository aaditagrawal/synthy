import { expect, test } from 'bun:test';
import { maintainCache, type MaintenanceDeps } from './operation';

function deps(overrides: Partial<MaintenanceDeps> = {}) {
  const calls: string[] = [];
  const record = (name: string) => async () => { calls.push(name); };
  return { calls, value: { check() {}, phase() {}, stop: record('stop'), invalidate: record('invalidate'), sync: record('sync'),
    artwork: record('artwork'), details: record('details'), ...overrides } satisfies MaintenanceDeps };
}
test('refresh keeps cached content and checks covers after refreshed detail ids', async () => {
  const h = deps(); await maintainCache('refresh', h.value);
  expect(h.calls).toEqual(['stop', 'sync', 'details', 'artwork']);
});
test('invalidation does not fetch anything, including while offline', async () => {
  const h = deps(); await maintainCache('invalidate', h.value);
  expect(h.calls).toEqual(['stop', 'invalidate']);
});
test('sync failure never reports success or drops existing artwork', async () => {
  const h = deps({ sync: async () => { throw new Error('unavailable'); } });
  await expect(maintainCache('refresh', h.value)).rejects.toThrow('unavailable');
  expect(h.calls).toEqual(['stop']);
});
test('cancellation after quiescing stops subsequent work', async () => {
  let stopped = false;
  const h = deps({ stop: async () => { stopped = true; }, check: () => { if (stopped) throw new Error('stopped'); } });
  await expect(maintainCache('refresh', h.value)).rejects.toThrow('stopped');
  expect(h.calls).toEqual([]);
});
