import { describe, expect, test } from 'bun:test';
import type { ArtworkResponse } from '@/api/artwork';
import { checkArtwork, type ArtworkDeps } from './engine';
import type { ArtworkRecord } from './repository';

const row = (id = 'cover'): ArtworkRecord => ({ coverArt: id, revision: 'old', fileName: 'old.img', digest: 'old-bytes',
  etag: 'old-etag', lastModified: null, checkedAt: 0, usedAt: 1 });
const fresh: ArtworkResponse = { unchanged: false, bytes: new Uint8Array([9]), etag: 'new-etag', lastModified: null };
function harness(overrides: Partial<ArtworkDeps> = {}) {
  const saved: ArtworkRecord[] = [], published: ArtworkRecord[] = [], stored: string[] = [];
  const deps: ArtworkDeps = { current: () => true, now: () => 100, revision: () => 'new', hasFile: () => true,
    fetch: async () => fresh, digest: async () => 'new-bytes',
    store: async record => { stored.push(record.coverArt); return 'new.img'; },
    save: async record => { saved.push(record); }, publish: record => { published.push(record); },
    yield: async () => {}, progress: () => {}, ...overrides };
  return { deps, saved, published, stored };
}
const options = (background = false) => ({ background, signal: new AbortController().signal });

describe('artwork revalidation', () => {
  test('304 reuses bytes and revision without hashing or touching files', async () => {
    const h = harness({ fetch: async (_r, cached) => { expect(cached).toBe(true); return { unchanged: true, etag: 'old-etag', lastModified: null }; },
      digest: async () => { throw new Error('must not hash'); } });
    const result = await checkArtwork([row()], h.deps, options());
    expect(result).toMatchObject({ checked: 1, changed: 0, failed: 0, bytes: 0, stopped: false });
    expect(h.stored).toEqual([]);
    expect(h.published).toEqual([]);
    expect(h.saved[0]).toMatchObject({ revision: 'old', fileName: 'old.img', checkedAt: 100 });
  });
  test('same-URL replacement publishes a new local file and revision', async () => {
    const h = harness();
    const result = await checkArtwork([row()], h.deps, options());
    expect(result.changed).toBe(1);
    expect(h.saved[0]).toMatchObject({ revision: 'new', fileName: 'new.img', digest: 'new-bytes', etag: 'new-etag' });
    expect(h.published).toEqual(h.saved);
  });
  test('200 with identical bytes keeps the old image even if its ETag changes', async () => {
    const h = harness({ digest: async () => 'old-bytes' });
    expect((await checkArtwork([row()], h.deps, options())).changed).toBe(0);
    expect(h.stored).toEqual([]);
    expect(h.published).toEqual([]);
    expect(h.saved[0]).toMatchObject({ etag: 'new-etag', revision: 'old', fileName: 'old.img' });
  });
  test('evicted files are fetched unconditionally and restored even for identical bytes', async () => {
    const h = harness({ hasFile: () => false, digest: async () => 'old-bytes', fetch: async (_r, cached) => { expect(cached).toBe(false); return fresh; } });
    expect((await checkArtwork([row()], h.deps, options())).changed).toBe(1);
    expect(h.stored).toEqual(['cover']);
  });
  test.each([true, false])('bounded concurrency, background=%s', async background => {
    let active = 0, peak = 0;
    const h = harness({ fetch: async () => { active++; peak = Math.max(peak, active); await Bun.sleep(2); active--; return fresh; } });
    const result = await checkArtwork(Array.from({ length: 7 }, (_, i) => row(String(i))), h.deps, options(background));
    expect(result.checked).toBe(7); expect(peak).toBe(background ? 1 : 2);
  });
  test('background byte budget stops between images', async () => {
    const h = harness();
    const result = await checkArtwork([row('a'), row('b')], h.deps, { ...options(true), maxBytes: 1 });
    expect(result).toMatchObject({ checked: 1, stopped: true, bytes: 1 });
  });
  test.each(['abort', 'account', 'offline'])('%s during fetch cannot publish or write', async reason => {
    const controller = new AbortController(); let current = true;
    const h = harness({ current: () => current, fetch: async () => { if (reason === 'abort') controller.abort(); else current = false; return fresh; } });
    const result = await checkArtwork([row()], h.deps, { background: true, signal: controller.signal });
    expect(result.stopped).toBe(true); expect(h.saved).toEqual([]); expect(h.stored).toEqual([]); expect(h.published).toEqual([]);
  });
  test('bad images keep the last good file and do not starve later covers', async () => {
    const h = harness({ fetch: async record => { if (record.coverArt === 'bad') throw new Error('invalid image'); return fresh; } });
    const result = await checkArtwork([row('bad'), row('good')], h.deps, options(true));
    expect(result).toMatchObject({ checked: 2, changed: 1, failed: 1 });
    expect(h.saved[0]).toMatchObject({ coverArt: 'bad', checkedAt: 100, fileName: 'old.img', revision: 'old' });
  });
  test('failed file replacement never publishes new metadata', async () => {
    const h = harness({ store: async () => { throw new Error('disk full'); } });
    expect((await checkArtwork([row()], h.deps, options())).changed).toBe(0);
    expect(h.published).toEqual([]); expect(h.saved[0].fileName).toBe('old.img');
  });
});
