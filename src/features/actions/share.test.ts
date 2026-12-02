import { describe, expect, test } from 'bun:test';

import { httpError, SubsonicError } from '@/api/errors';

import {
  isSharingDisabledError,
  MSG_SHARING_OFF,
  noteShareOutcome,
  probeShareSupport,
  shareErrorMessage,
  shareSupport,
} from './share';

describe('share support', () => {
  test('HTTP 501 means sharing is disabled; network errors do not', () => {
    expect(isSharingDisabledError(httpError(501, 'createShare'))).toBe(true);
    expect(isSharingDisabledError(new SubsonicError('offline', { kind: 'network' }))).toBe(false);
    expect(isSharingDisabledError(new Error('x'))).toBe(false);
    expect(shareErrorMessage(httpError(501))).toBe(MSG_SHARING_OFF);
    expect(shareErrorMessage(new SubsonicError('offline', { kind: 'network' }))).toStartWith('Could not create a share link.');
  });

  test('probe records yes/no once and ignores transient failures', async () => {
    await probeShareSupport('acc-a', async () => []);
    expect(shareSupport('acc-a')).toBe('yes');
    await probeShareSupport('acc-b', async () => {
      throw httpError(501, 'getShares');
    });
    expect(shareSupport('acc-b')).toBe('no');
    await probeShareSupport('acc-c', async () => {
      throw new SubsonicError('down', { kind: 'network' });
    });
    expect(shareSupport('acc-c')).toBe('unknown');
    let calls = 0;
    await probeShareSupport('acc-a', async () => {
      calls++;
    });
    expect(calls).toBe(0);
    noteShareOutcome('acc-c');
    expect(shareSupport('acc-c')).toBe('yes');
    expect(shareSupport(null)).toBe('unknown');
  });
});
