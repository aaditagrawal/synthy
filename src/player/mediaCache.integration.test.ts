import { expect, test } from 'bun:test';
test('artwork invalidation retains active audio and cancels only image transfers', async () => {
  const child = Bun.spawn([process.execPath, `${import.meta.dir}/testing/mediaCacheChecks.ts`], { stdout: 'pipe', stderr: 'pipe' });
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  expect({ code, err }).toEqual({ code: 0, err: '' });
  expect(out).toContain('image-only cleanup passed');
}, 10_000);
