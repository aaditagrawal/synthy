import { expect, test } from 'bun:test';
test('W01/W02 verified native tasks, fallback, READY validation, pins and restart', async () => {
  const child = Bun.spawn([process.execPath, `${import.meta.dir}/testing/managerChecks.ts`], { stdout: 'pipe', stderr: 'pipe' });
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  expect({ code, err }).toEqual({ code: 0, err: '' });
  expect(out).toContain('manager regressions passed');
}, 15_000);
