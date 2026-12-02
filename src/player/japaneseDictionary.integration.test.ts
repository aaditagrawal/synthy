import { expect, test } from 'bun:test';

test('pinned Japanese dictionary downloads, integrity recovery, cache reuse, and real readings', async () => {
  const child = Bun.spawn([process.execPath, `${import.meta.dir}/testing/japaneseDictionaryChecks.ts`], { stdout: 'pipe', stderr: 'pipe' });
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  expect({ code, err }).toEqual({ code: 0, err: '' });
  expect(out).toContain('Japanese dictionary checks passed');
}, 30_000);
