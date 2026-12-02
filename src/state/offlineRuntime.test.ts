import { expect, test } from 'bun:test';

test('W04 session/sync offline zero-fetch, single reconnect and W22 DB switching regressions', async () => {
  const child = Bun.spawn([process.execPath, `${import.meta.dir}/testing/offlineRuntime.ts`], { stdout: 'pipe', stderr: 'pipe' });
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  expect({ code, err }).toEqual({ code: 0, err: '' });
  expect(out).toContain('offline/session runtime regressions passed');
}, 15000);
