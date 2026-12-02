import { describe, expect, test } from 'bun:test';

import { intentChanged, reserveIntent, type PlaybackIntentFields } from './intentGuard';

type S = PlaybackIntentFields & { index: number; buffering: boolean };

function fakeStore(initial: S) {
  let state = initial;
  const listeners = new Set<(s: S, p: S) => void>();
  return {
    getState: () => state,
    subscribe(l: (s: S, p: S) => void) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    set(patch: Partial<S>) {
      const prev = state;
      state = { ...state, ...patch };
      for (const l of listeners) l(state, prev);
    },
    listenerCount: () => listeners.size,
  };
}

const base: S = { queue: [], context: null, playIntent: false, index: 0, buffering: false };

function setup() {
  const store = fakeStore(base);
  let account: string | null = 'A';
  const reserve = () => reserveIntent({ accountId: () => account, store, superseded: intentChanged });
  return { store, reserve, setAccount: (a: string | null) => (account = a) };
}

describe('reserveIntent', () => {
  test('stays current while nothing happens, and through progress-like changes', () => {
    const { store, reserve } = setup();
    const r = reserve();
    store.set({ buffering: true, index: 3 });
    expect(r.current).toBe(true);
    expect(r.accountId).toBe('A');
  });

  test('a pause, a new queue or a new context supersedes it', () => {
    for (const patch of [{ playIntent: true }, { queue: ['x'] }, { context: { kind: 'album' } }] as Partial<S>[]) {
      const { store, reserve } = setup();
      const r = reserve();
      store.set(patch);
      expect(r.current).toBe(false);
    }
  });

  test('a newer reservation supersedes an older one', () => {
    const { reserve } = setup();
    const older = reserve();
    const newer = reserve();
    expect(older.current).toBe(false);
    expect(newer.current).toBe(true);
  });

  test('an account switch (or sign-out) supersedes it', () => {
    const { reserve, setAccount } = setup();
    const r = reserve();
    setAccount('B');
    expect(r.current).toBe(false);
    setAccount('A');
    const signedOut = reserve();
    setAccount(null);
    expect(signedOut.current).toBe(false);
  });

  test("the player's intent generation catches a skip that leaves queue and context alone (r2 F01)", () => {
    const { store } = setup();
    let gen = 0;
    const fakePlayer = { reserveIntent: () => ++gen, isIntentCurrent: (t: number) => t === gen };
    const r = reserveIntent({ accountId: () => 'A', store, superseded: intentChanged, player: fakePlayer });
    store.set({ index: 1 });
    expect(r.current).toBe(true);
    gen++; // explicit or OS Next
    expect(r.current).toBe(false);
  });

  test('no account means never current', () => {
    const { reserve, setAccount } = setup();
    setAccount(null);
    expect(reserve().current).toBe(false);
  });

  test('release stops watching the store (the player can then change it freely)', () => {
    const { store, reserve } = setup();
    const r = reserve();
    expect(store.listenerCount()).toBe(1);
    r.release();
    r.release();
    expect(store.listenerCount()).toBe(0);
  });
});
