import { expect, test } from 'bun:test';
test('one music listing at boot; storage usage can skip the music walk', async () => {
  const child = Bun.spawn([process.execPath, `${import.meta.dir}/testing/storageChecks.ts`], { stdout: 'pipe', stderr: 'pipe' });
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  expect({ code, err }).toEqual({ code: 0, err: '' });
  expect(out).toContain('storage regressions passed');
}, 10_000);
