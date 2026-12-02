import { expect, test } from 'bun:test';
import type { ArtworkRecord } from './repository';
import { artworkViewPatch, type ArtworkViewState } from './viewState';

const record = (id: string, revision = 'revision'): ArtworkRecord => ({ coverArt: id, revision,
  fileName: `${id}.img`, digest: 'digest', etag: 'etag', lastModified: null, checkedAt: 1, usedAt: 1 });
const resolve = (_account: string, name: string | null) => name ? `file:///${name}` : null;

test('observed batches produce one immutable patch containing every newly visible cover', () => {
  const state: ArtworkViewState = { accountId: 'a', revisions: { older: 'old' }, files: { older: 'file:///old.img' } };
  const patch = artworkViewPatch(state, [record('first'), record('second')], 'a', true, resolve);
  expect(patch).toEqual({ revisions: { older: 'old', first: 'revision', second: 'revision' },
    files: { older: 'file:///old.img', first: 'file:///first.img', second: 'file:///second.img' } });
  expect(state.revisions).toEqual({ older: 'old' });
  expect(state.files).toEqual({ older: 'file:///old.img' });
});
test('unchanged records preserve references and need no store notification', () => {
  const state: ArtworkViewState = { accountId: 'a', revisions: { first: 'revision' }, files: { first: 'file:///first.img' } };
  expect(artworkViewPatch(state, [record('first')], 'a', true, resolve)).toBeNull();
});
test('file eviction still removes stale local URIs on the next observation', () => {
  const state: ArtworkViewState = { accountId: 'a', revisions: { first: 'revision' }, files: { first: 'file:///first.img' } };
  expect(artworkViewPatch(state, [record('first')], 'a', true, () => null)?.files.first).toBeNull();
});
test('manual checks keep unobserved disk entries out of the UI store and reject other accounts', () => {
  const state: ArtworkViewState = { accountId: 'a', revisions: {}, files: {} };
  let fileReads = 0;
  const read = () => { fileReads++; return 'file:///unused.img'; };
  expect(artworkViewPatch(state, [record('unobserved')], 'a', false, read)).toBeNull();
  expect(artworkViewPatch(state, [record('other')], 'b', true, read)).toBeNull();
  expect(fileReads).toBe(0);
});
