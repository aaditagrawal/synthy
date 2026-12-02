import { describe, expect, test } from 'bun:test';

import { runWhenOnline } from './onlineGate';

function gate(offline: boolean) {
  let isOffline = offline;
  const listeners = new Set<() => void>();
  return {
    deps: {
      isOffline: () => isOffline,
      subscribe(l: () => void) {
        listeners.add(l);
        return () => listeners.delete(l);
      },
    },
    set(v: boolean) {
      isOffline = v;
      for (const l of [...listeners]) l();
    },
    count: () => listeners.size,
  };
}

describe('runWhenOnline', () => {
  test('online: runs immediately and does not subscribe', () => {
    const g = gate(false);
    let runs = 0;
    runWhenOnline(g.deps, () => runs++);
    expect(runs).toBe(1);
    expect(g.count()).toBe(0);
  });

  test('offline: waits, then runs exactly once when back online', () => {
    const g = gate(true);
    let runs = 0;
    runWhenOnline(g.deps, () => runs++);
    expect(runs).toBe(0);
    g.set(true);
    expect(runs).toBe(0);
    g.set(false);
    g.set(true);
    g.set(false);
    expect(runs).toBe(1);
    expect(g.count()).toBe(0);
  });

  test('cancel before coming online: never runs', () => {
    const g = gate(true);
    let runs = 0;
    const cancel = runWhenOnline(g.deps, () => runs++);
    cancel();
    g.set(false);
    expect(runs).toBe(0);
    expect(g.count()).toBe(0);
  });
});
