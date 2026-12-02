import { describe, expect, test } from 'bun:test';

import type { Share } from '@/api/types';

import { EXPIRY_CHOICES, MSG_SHARE_UNCONFIRMED, checkedRevokeShare, checkedUpdateShare, expiryLabel, shareSubtitle, toShareItems } from './shares';

const DAY = 86_400_000;
const NOW = Date.parse('2026-10-25T12:00:00Z');

const share = (id: string, over: Partial<Share> = {}): Share => ({
  id,
  url: `http://example.test/share/${id}`,
  description: 'Weekend picks',
  username: 'mav',
  created: '2026-10-20T00:00:00Z',
  expires: '2026-11-01T12:00:00Z',
  visitCount: 0,
  entry: [{ id: 's1', title: 'One' }],
  ...over,
});

/** Fake Navidrome: expires=0 keeps the old date, empty description becomes a default name. */
function fakeApi(initial: Share[], opts: { ignoreDelete?: boolean } = {}) {
  let list = initial.map((s) => ({ ...s }));
  const calls: string[] = [];
  return {
    calls,
    api: {
      async updateShare(id: string, description?: string, expiresMs?: number) {
        calls.push('update');
        list = list.map((s) =>
          s.id !== id
            ? s
            : {
                ...s,
                description: description === undefined ? s.description : description || 'Default name',
                expires: expiresMs ? new Date(expiresMs).toISOString() : s.expires,
              },
        );
      },
      async deleteShare(id: string) {
        calls.push('delete');
        if (!opts.ignoreDelete) list = list.filter((s) => s.id !== id);
      },
      async getShares() {
        calls.push('get');
        return list;
      },
    },
  };
}

describe('shared links (parity W18)', () => {
  test('labels', () => {
    expect(expiryLabel(null, NOW)).toBe('No expiry date');
    expect(expiryLabel(NOW - 1, NOW)).toBe('Expired');
    expect(expiryLabel(NOW + DAY / 2, NOW)).toBe('Expires today');
    expect(expiryLabel(NOW + 7 * DAY, NOW)).toBe('Expires in 7 days');
    expect(expiryLabel(NOW + 365 * DAY, NOW)).toBe('Expires in 12 months');
    const [item] = toShareItems([share('a', { visitCount: 3 })]);
    expect(shareSubtitle(item, NOW)).toBe('1 song · Expires in 7 days · 3 visits');
  });

  test('no "never expires" choice (expires=0 cannot remove an expiry)', () => {
    expect(EXPIRY_CHOICES.every((c) => c.ms > 0)).toBe(true);
  });

  test('description and expiry update verify through a re-read', async () => {
    const { api, calls } = fakeApi([share('a')]);
    const at = NOW + 30 * DAY;
    const r = await checkedUpdateShare(api, 'a', { description: ' Road songs ', expiresMs: at }, String);
    expect(r.ok).toBe(true);
    expect(calls).toEqual(['update', 'get']);
  });

  test('an empty description accepts the server default name', async () => {
    const { api } = fakeApi([share('a')]);
    expect((await checkedUpdateShare(api, 'a', { description: '' }, String)).ok).toBe(true);
  });

  test('expires=0 is not a removal: a kept old date is unconfirmed', async () => {
    const { api } = fakeApi([share('a')]);
    const r = await checkedUpdateShare(api, 'a', { expiresMs: 0 }, String);
    expect(r).toMatchObject({ ok: false, reason: 'unconfirmed', message: MSG_SHARE_UNCONFIRMED });
  });

  test('revoke confirms the link is gone; a still-listed link is unconfirmed', async () => {
    const ok = fakeApi([share('a'), share('b')]);
    expect((await checkedRevokeShare(ok.api, 'a', String)).ok).toBe(true);
    const sticky = fakeApi([share('a')], { ignoreDelete: true });
    expect(await checkedRevokeShare(sticky.api, 'a', String)).toMatchObject({ ok: false, reason: 'unconfirmed' });
    expect(sticky.calls.filter((c) => c === 'delete')).toHaveLength(1);
  });
});
