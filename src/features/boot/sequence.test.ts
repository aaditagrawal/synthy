import { describe, expect, test } from 'bun:test';

import { runBoot, startAccount, type BootDeps } from './sequence';

function makeDeps(overrides: Partial<BootDeps> = {}) {
  const calls: string[] = [];
  let resolveSync: () => void = () => {};
  const deps: BootDeps = {
    hydrateSession: async () => {
      calls.push('hydrate');
    },
    currentAccountId: () => 'acc1',
    openAccountDb: async (id) => {
      calls.push(`db:${id}`);
    },
    initPlayer: async () => {
      calls.push('player');
    },
    initDownloads: async () => {
      calls.push('downloads');
    },
    syncLibrary: () => {
      calls.push('sync');
      return new Promise<void>((r) => {
        resolveSync = r;
      });
    },
    ...overrides,
  };
  return { deps, calls, finishSync: () => resolveSync() };
}

describe('runBoot', () => {
  test('runs steps in order and does not await sync', async () => {
    const { deps, calls } = makeDeps();
    const result = await runBoot(deps);
    expect(result).toEqual({ status: 'signedIn', accountId: 'acc1', warnings: [] });
    // Sync is scheduled on a microtask; it must not block the result.
    expect(calls.slice(0, 4)).toEqual(['hydrate', 'db:acc1', 'player', 'downloads']);
    await Promise.resolve();
    await Promise.resolve();
    expect(calls).toContain('sync');
  });

  test('signed out skips account services', async () => {
    const { deps, calls } = makeDeps({ currentAccountId: () => null });
    expect(await runBoot(deps)).toEqual({ status: 'signedOut' });
    expect(calls).toEqual(['hydrate']);
  });

  test('unreadable saved credentials stop boot with a retryable session error', async () => {
    const failure = { kind: 'credentialStorage', operation: 'read' };
    const { deps, calls } = makeDeps({
      hydrateSession: async () => {
        calls.push('hydrate');
        throw failure;
      },
      isRetryableSessionError: (e) => e === failure,
    });
    expect(await runBoot(deps)).toEqual({ status: 'error', step: 'session', error: failure });
    expect(calls).toEqual(['hydrate']);
  });

  test('hydrate failure is treated as signed out', async () => {
    const warnings: string[] = [];
    const { deps } = makeDeps({
      hydrateSession: async () => {
        throw new Error('secure store');
      },
      onWarning: (step) => warnings.push(step),
    });
    expect(await runBoot(deps)).toEqual({ status: 'signedOut' });
    expect(warnings).toEqual(['session']);
  });

  test('database failure is fatal for the account', async () => {
    const { deps, calls } = makeDeps({
      openAccountDb: async () => {
        throw new Error('disk');
      },
    });
    const result = await runBoot(deps);
    expect(result.status).toBe('error');
    if (result.status === 'error') expect(result.step).toBe('database');
    expect(calls).toEqual(['hydrate']);
  });

  test('player and downloads failures are warnings', async () => {
    const seen: string[] = [];
    const { deps } = makeDeps({
      initPlayer: async () => {
        throw new Error('audio');
      },
      initDownloads: async () => {
        throw new Error('fs');
      },
      onWarning: (step) => seen.push(step),
    });
    const result = await runBoot(deps);
    expect(result).toEqual({ status: 'signedIn', accountId: 'acc1', warnings: ['player', 'downloads'] });
    expect(seen).toEqual(['player', 'downloads']);
  });

  test('sync rejection is reported, not thrown', async () => {
    const seen: string[] = [];
    const { deps } = makeDeps({
      syncLibrary: async () => {
        throw new Error('offline');
      },
      onWarning: (step) => seen.push(step),
    });
    await startAccount('acc1', deps);
    await new Promise((r) => setTimeout(r, 0));
    expect(seen).toEqual(['sync']);
  });
});
