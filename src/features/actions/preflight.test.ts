import { describe, expect, test } from 'bun:test';

import { PAGE_SIZE, PER_SONG_LIMIT, preflightSongIds, type PreflightApi } from './preflight';

function api(server: Set<string>, opts: { failGet?: boolean } = {}) {
  const calls = { get: [] as string[], pages: [] as number[] };
  const all = [...server].map((id) => ({ id }));
  const a: PreflightApi = {
    getSong: async (id) => {
      calls.get.push(id);
      if (opts.failGet) throw new Error('network');
      return server.has(id) ? { id } : null;
    },
    songPage: async (offset, count) => {
      calls.pages.push(offset);
      return all.slice(offset, offset + count);
    },
  };
  return { a, calls };
}

describe('create playlist preflight (W08)', () => {
  test('small sets check every distinct id, even ones the local index knows', async () => {
    const { a, calls } = api(new Set(['a', 'b']));
    expect(await preflightSongIds(a, ['a', 'b', 'a'])).toEqual({ ok: true });
    expect(calls.get.sort()).toEqual(['a', 'b']);
    expect(await preflightSongIds(a, ['a', 'gone'])).toEqual({ ok: false, missing: ['gone'] });
  });
  test('transport failures are errors, not "missing"', async () => {
    const { a } = api(new Set(['a']), { failGet: true });
    const r = await preflightSongIds(a, ['a']);
    expect(r.ok).toBe(false);
    expect('error' in r).toBe(true);
  });
  test('a transport failure stops workers from scheduling further lookups', async () => {
    const ids = Array.from({ length: PER_SONG_LIMIT }, (_, i) => String(i));
    const calls: string[] = [];
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    const result = await preflightSongIds({
      getSong: async id => {
        calls.push(id);
        if (id === '0') throw new Error('Disconnected');
        await pending;
        return { id };
      },
      songPage: async () => [],
    }, ids);
    expect(result.ok).toBe(false);
    const started = calls.length;
    release();
    await Bun.sleep(0);
    expect(calls.length).toBe(started);
  });
  test('large sets page the catalog once and ask only for unseen ids', async () => {
    const server = new Set(Array.from({ length: PAGE_SIZE + 10 }, (_, i) => `s${i}`));
    const { a, calls } = api(server);
    const ids = Array.from({ length: PER_SONG_LIMIT + 5 }, (_, i) => `s${i * 40}`);
    expect(await preflightSongIds(a, [...ids, 'missing-1'])).toEqual({ ok: false, missing: ['missing-1'] });
    expect(calls.pages).toEqual([0]);
    expect(calls.get).toEqual(['missing-1']);
  });
});
