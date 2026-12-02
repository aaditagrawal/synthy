import { describe, expect, test } from 'bun:test';

import { firstSyncCopy } from './syncCopy';

describe('firstSyncCopy', () => {
  test('hidden once the library has content', () => {
    expect(firstSyncCopy({ phase: 'songs', running: true, done: 1 }, false, 'nd')).toBeNull();
  });
  test('determinate progress with real counts', () => {
    expect(firstSyncCopy({ phase: 'songs', running: true, done: 500, total: 2000 }, true, 'nd')).toEqual({
      title: 'Syncing your library',
      message: 'Indexing songs · 500 of 2,000',
      progress: 0.25,
      failed: false,
    });
  });
  test('indeterminate when the total is unknown', () => {
    const c = firstSyncCopy({ phase: 'songs', running: true, done: 1500 }, true, 'nd');
    expect(c?.message).toBe('Indexing songs · 1,500 so far');
    expect(c?.progress).toBeNull();
    expect(firstSyncCopy({ phase: 'checking', running: true, done: 0 }, true, 'nd')?.message).toBe('Checking your server…');
  });
  test('errors and empty servers are explained', () => {
    expect(firstSyncCopy({ phase: 'error', running: false, done: 0, error: 'Sign-in was rejected.' }, true, 'nd')?.message).toBe(
      'Sign-in was rejected.',
    );
    expect(firstSyncCopy({ phase: 'done', running: false, done: 0 }, true, 'nd')?.title).toBe('No music on this server yet');
    expect(firstSyncCopy({ phase: 'idle', running: false, done: 0 }, true, 'nd')).toBeNull();
  });
});
