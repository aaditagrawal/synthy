import { expect, test } from 'bun:test';

import { secure } from './storage.web';

test('web credentials stay in the page session and can be removed', async () => {
  await secure.set('beatly.account', 'test-token-record');
  expect(await secure.get('beatly.account')).toBe('test-token-record');
  await secure.remove('beatly.account');
  expect(await secure.get('beatly.account')).toBeNull();
});
