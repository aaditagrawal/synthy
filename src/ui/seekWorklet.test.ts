import { expect, test } from 'bun:test';

test('seek label helper runs in the serialized UI runtime with no module globals', () => {
  const result = Bun.spawnSync([process.execPath, `${import.meta.dir}/../../scripts/check-seek-worklet.cjs`]);
  expect(new TextDecoder().decode(result.stderr)).toBe('');
  expect(result.exitCode).toBe(0);
});
