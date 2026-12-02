import { expect, test } from 'bun:test';

test('F10/F12 guarded file lifecycle, pause, cover dedupe and account cancellation', async () => {
  const child = Bun.spawn([process.execPath, `${import.meta.dir}/testing/safeTransferChecks.ts`], { stdout: 'pipe', stderr: 'pipe' });
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  expect({ code, err }).toEqual({ code: 0, err: '' });
  expect(out).toContain('safe transfer and private media regressions passed');
}, 10_000);
