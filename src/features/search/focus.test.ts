import { expect, test } from 'bun:test';
import { onSearchFocus, requestSearchFocus } from './focus';

test('repeated Search presses focus only the currently mounted search input', () => {
  let calls = 0;
  const release = onSearchFocus(() => { calls++; });
  requestSearchFocus();
  requestSearchFocus();
  expect(calls).toBe(2);
  release();
  requestSearchFocus();
  expect(calls).toBe(2);
});
