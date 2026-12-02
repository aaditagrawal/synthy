import { describe, expect, test } from 'bun:test';

import { eligibleForScope } from './index';
import { apiSongToMixTrack, songRowToMixTrack } from './adapters';

describe('eligibleForScope', () => {
  test('READY ids alone cannot admit another account with the same song id', () => {
    const eligible = eligibleForScope({ accountId: 'A', musicFolderId: 'one', offline: true, readyIds: new Set(['same']) });
    expect(eligible({ id: 'same', accountId: 'A', musicFolderId: 'one' })).toBe(true);
    expect(eligible({ id: 'same', accountId: 'B', musicFolderId: 'one' })).toBe(false);
    expect(eligible({ id: 'same', accountId: 'A', musicFolderId: 'two' })).toBe(false);
    expect(eligible({ id: 'same', accountId: 'A' })).toBe(false);
    expect(eligible({ id: 'same', musicFolderId: 'one' })).toBe(false);
  });

  test('offline uses only the supplied READY snapshot, never source flags or partial transfers', () => {
    const readyIds = new Set(['ready']);
    const eligible = eligibleForScope({ accountId: 'A', offline: true, readyIds });
    readyIds.add('queued');
    readyIds.delete('ready');
    for (const id of ['queued', 'paused', 'failed', 'partial']) expect(eligible({ id, accountId: 'A' })).toBe(false);
    expect(eligible({ id: 'ready', accountId: 'A' })).toBe(true);
  });

  test('online removes the download constraint but preserves account/folder checks', () => {
    const eligible = eligibleForScope({ accountId: 'A', musicFolderId: 'one', offline: false, readyIds: new Set() });
    expect(eligible({ id: 'stream', accountId: 'A', musicFolderId: 'one' })).toBe(true);
    expect(eligible({ id: 'stream', accountId: 'B', musicFolderId: 'one' })).toBe(false);
    expect(eligible({ id: 'stream', accountId: 'A', musicFolderId: 'two' })).toBe(false);
  });

  test('all folders still require a known account; missing account is an empty scope', () => {
    const scope = { accountId: 'A', offline: false, readyIds: new Set<string>() };
    const eligible = eligibleForScope(scope);
    expect(eligible({ id: 'x', accountId: 'A' })).toBe(true);
    expect(eligible({ id: 'x' })).toBe(false);
    expect(eligibleForScope({ ...scope, accountId: '' })({ id: 'x', accountId: '' })).toBe(false);
  });

  test('numeric server folder ids match their cached string form without matching another folder', () => {
    const eligible = eligibleForScope({ accountId: 'A', musicFolderId: 7, offline: false, readyIds: new Set() });
    expect(eligible({ id: 'x', accountId: 'A', musicFolderId: '7' })).toBe(true);
    expect(eligible({ id: 'x', accountId: 'A', musicFolderId: 7 })).toBe(true);
    expect(eligible({ id: 'x', accountId: 'A', musicFolderId: 8 })).toBe(false);
    expect(eligible({ id: 'x', accountId: 'A' })).toBe(false);
  });

  test('adapters preserve captured origin, including an explicit all-folder override', () => {
    const row = { id: 'x', title: 'Song', accountId: 'A', musicFolderId: 'one' };
    expect(songRowToMixTrack(row)).toMatchObject({ accountId: 'A', musicFolderId: 'one' });
    expect(songRowToMixTrack(row, { musicFolderId: null })).toMatchObject({ accountId: 'A', musicFolderId: null });
    expect(apiSongToMixTrack({ id: 'x', title: 'Song' }, { accountId: 'B', musicFolderId: 'two' }))
      .toMatchObject({ accountId: 'B', musicFolderId: 'two' });
  });
});
