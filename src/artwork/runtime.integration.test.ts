import { expect, test } from 'bun:test';

test('launch artwork checks, manual single-flight, offline cancellation and account isolation', async () => {
  const child = Bun.spawn([process.execPath, `${import.meta.dir}/testing/runtimeChecks.ts`], { stdout: 'pipe', stderr: 'pipe' });
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  expect({ code, err }).toEqual({ code: 0, err: '' });
  expect(out).toContain('artwork runtime regressions passed');
}, 15_000);
