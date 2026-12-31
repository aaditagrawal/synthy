import { expect, test } from 'bun:test';
test('boot trusts sized READY files, defers the deep check, and skips no-op reconcile publishes', async () => {
  const child = Bun.spawn([process.execPath, `${import.meta.dir}/testing/bootChecks.ts`], { stdout: 'pipe', stderr: 'pipe' });
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  expect({ code, err }).toEqual({ code: 0, err: '' });
  expect(out).toContain('boot regressions passed');
}, 20_000);
