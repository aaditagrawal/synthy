import { expect, test } from 'bun:test';
import type { ArtworkRecord } from './repository';
import { applyArtworkBatch, type ArtworkViewState } from './viewState';

const record = (id: string, revision = 'revision', fileName: string | null = `${id}.img`): ArtworkRecord => ({ coverArt: id, revision,
  fileName, digest: 'digest', etag: 'etag', lastModified: null, checkedAt: 1, usedAt: 1 });
const uncached = (id: string) => record(id, '', null);
const resolve = (_account: string, name: string | null) => name ? `file:///${name}` : null;
const view = (revisions: Record<string, string> = {}, files: Record<string, string | null> = {}): ArtworkViewState =>
  ({ accountId: 'a', revisions: new Map(Object.entries(revisions)), files: new Map(Object.entries(files)) });
/** What useArtwork reads for a cover: a missing key and an uncached entry look the same. */
const read = (state: ArtworkViewState, id: string) => ({ revision: state.revisions.get(id) ?? '', file: state.files.get(id) ?? null });

test('observed batches add every newly visible cover in place and report the change', () => {
  const state = view({ older: 'old' }, { older: 'file:///old.img' });
  const { revisions, files } = state;
  expect(applyArtworkBatch(state, [record('first'), record('second')], 'a', true, resolve)).toBe(true);
  expect(Object.fromEntries(state.revisions)).toEqual({ older: 'old', first: 'revision', second: 'revision' });
  expect(Object.fromEntries(state.files)).toEqual({ older: 'file:///old.img', first: 'file:///first.img', second: 'file:///second.img' });
  // No copy of the session-sized maps per batch.
  expect(state.revisions).toBe(revisions);
  expect(state.files).toBe(files);
});
test('unchanged records need no store notification', () => {
  const state = view({ first: 'revision' }, { first: 'file:///first.img' });
  expect(applyArtworkBatch(state, [record('first')], 'a', true, resolve)).toBe(false);
});
test('newly observed uncached covers join the working set without notifying', () => {
  const state = view();
  expect(applyArtworkBatch(state, [uncached('x'), uncached('y')], 'a', true, resolve)).toBe(false);
  expect(state.revisions.has('x') && state.revisions.has('y')).toBe(true);
  expect(read(state, 'x')).toEqual({ revision: '', file: null });
  // Observing them again is still a no-op.
  expect(applyArtworkBatch(state, [uncached('x')], 'a', true, resolve)).toBe(false);
});
test('a mixed batch notifies when any visible value changed', () => {
  const state = view();
  expect(applyArtworkBatch(state, [uncached('x'), record('cached')], 'a', true, resolve)).toBe(true);
  expect(read(state, 'cached')).toEqual({ revision: 'revision', file: 'file:///cached.img' });
});
test('a cover observed while uncached updates once a manual check caches it', () => {
  const state = view();
  applyArtworkBatch(state, [uncached('later')], 'a', true, resolve);
  expect(applyArtworkBatch(state, [record('later', 'r2')], 'a', false, resolve)).toBe(true);
  expect(read(state, 'later')).toEqual({ revision: 'r2', file: 'file:///later.img' });
});
test('file eviction still removes stale local URIs on the next observation', () => {
  const state = view({ first: 'revision' }, { first: 'file:///first.img' });
  expect(applyArtworkBatch(state, [record('first')], 'a', true, () => null)).toBe(true);
  expect(state.files.get('first')).toBeNull();
});
test('manual checks keep unobserved disk entries out of the UI store and reject other accounts', () => {
  const state = view();
  let fileReads = 0;
  const readFile = () => { fileReads++; return 'file:///unused.img'; };
  expect(applyArtworkBatch(state, [record('unobserved')], 'a', false, readFile)).toBe(false);
  expect(applyArtworkBatch(state, [record('other')], 'b', true, readFile)).toBe(false);
  expect(fileReads).toBe(0);
  expect(state.revisions.size).toBe(0);
});
test('a long scroll of uncached covers stays linear', () => {
  const state = view();
  const start = performance.now();
  for (let b = 0; b < 20_000; b += 20) {
    applyArtworkBatch(state, Array.from({ length: 20 }, (_, i) => uncached(`c${b + i}`)), 'a', true, resolve);
  }
  expect(state.revisions.size).toBe(20_000);
  // The copying version took about 2.5 s here; in-place updates take about 10 ms. The bound is loose for a loaded machine.
  expect(performance.now() - start).toBeLessThan(1500);
});
