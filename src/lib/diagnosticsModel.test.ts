import { expect, test } from 'bun:test';

import { errorReport, readErrorReports, redactErrorText } from './diagnosticsModel';

test('error reports remove authenticated URLs and authorization values', () => {
  const text = redactErrorText('Failed https://user:pass@server/rest/stream?id=1&t=abc Authorization: Bearer hidden-token token=secret-value');
  expect(text).not.toContain('user:pass');
  expect(text).not.toContain('server');
  expect(text).not.toContain('hidden-token');
  expect(text).not.toContain('secret-value');
  expect(text).toContain('[URL]');
  expect(redactErrorText('{"password": "a secret with spaces", "token": "private"}')).not.toContain('secret with spaces');
  expect(redactErrorText("password='another secret'")).not.toContain('another secret');
  expect(redactErrorText('Authorization: Basic hidden-token')).not.toContain('hidden-token');
});

test('error reports retain the stack within a fixed size budget', () => {
  const error = Error('Lyrics render failed');
  error.stack = 'at LyricsBody\n'.repeat(1000);
  const report = errorReport(error, 'screen', false, '2026-10-26T00:00:00Z');
  expect(report.message).toBe('Lyrics render failed');
  expect(report.stack).toContain('LyricsBody');
  expect(report.stack.length).toBeLessThanOrEqual(6000);
});

test('invalid or oversized report histories do not block recovery', () => {
  expect(readErrorReports('{broken')).toEqual([]);
  expect(readErrorReports('[null,{"message":"partial"}]')).toEqual([]);
  const report = errorReport(Error('failed'), 'javascript', true, '2026-10-26T00:00:00Z');
  expect(readErrorReports(JSON.stringify(Array(20).fill(report)))).toHaveLength(10);
});
