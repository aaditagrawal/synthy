import { describe, expect, test } from 'bun:test';

import { credentialFailure } from './credentialErrors';

describe('credentialFailure', () => {
  test('recognises the vault error and keeps its copy', () => {
    const e = Object.assign(new Error('The account could not be saved securely. Retry before leaving this screen.'), {
      kind: 'credentialStorage',
      operation: 'save',
    });
    expect(credentialFailure(e)).toEqual({ operation: 'save', message: e.message });
  });

  test('falls back to fixed copy when the message is empty', () => {
    expect(credentialFailure({ kind: 'credentialStorage', operation: 'remove', message: '' })?.message).toBe(
      'Sign-out could not remove the saved credentials. Unlock your device and retry.',
    );
  });

  test('unknown operations are treated as a save', () => {
    expect(credentialFailure({ kind: 'credentialStorage' })?.operation).toBe('save');
  });

  test('other errors are not credential failures', () => {
    expect(credentialFailure(new Error('network'))).toBeNull();
    expect(credentialFailure({ kind: 'network' })).toBeNull();
    expect(credentialFailure(null)).toBeNull();
    expect(credentialFailure('credentialStorage')).toBeNull();
  });
});
