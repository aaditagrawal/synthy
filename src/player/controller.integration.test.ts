// Run native-boundary mocks in a child process so they cannot change other modules' bun tests.
import { expect, test } from 'bun:test';

test('playback controller, account boundaries and scrobble delivery regressions', async () => {
  const child = Bun.spawn([process.execPath, `${import.meta.dir}/testing/runtimeChecks.ts`], {
    stdout: 'pipe', stderr: 'pipe',
  });
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
  ]);
  expect({ code, err }).toEqual({ code: 0, err: '' });
  expect(out).toContain('runtime regressions passed');
}, 40_000);
