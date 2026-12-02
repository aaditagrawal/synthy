import { describe, expect, test } from 'bun:test';

import type { Bookmark } from '@/api/types';

import { MSG_BOOKMARK_UNCONFIRMED, bookmarkSubtitle, checkedDeleteBookmark, resumePositionSec, toBookmarkItems } from './bookmarks';

const bm = (id: string, position: number, changed: string, extra: Partial<Bookmark['entry']> = {}): Bookmark => ({
  entry: { id, title: `Song ${id}`, artist: 'Harbor Lights', duration: 3600, ...extra },
  position,
  username: 'mav',
  comment: '',
  created: changed,
  changed,
});

describe('bookmarks (parity W17)', () => {
  test('newest first, one per song, position in seconds', () => {
    const items = toBookmarkItems([bm('a', 12_345, '2026-10-01T10:00:00Z'), bm('b', 60_000, '2026-10-02T10:00:00Z'), bm('a', 1, '2026-09-01T00:00:00Z')]);
    expect(items.map((i) => i.id)).toEqual(['b', 'a']);
    expect(items[1].positionSec).toBeCloseTo(12.345, 3);
  });

  test('resume position is clamped inside the song', () => {
    expect(resumePositionSec(12_345, 600)).toBeCloseTo(12.345, 3);
    expect(resumePositionSec(9_999_000, 600)).toBe(599);
    expect(resumePositionSec(undefined, 600)).toBe(0);
    expect(resumePositionSec(-5, null)).toBe(0);
  });

  test('subtitle', () => {
    expect(bookmarkSubtitle({ artist: 'Harbor Lights', positionSec: 754, durationSec: 2700 })).toBe('Harbor Lights · 12:34 of 45:00');
    expect(bookmarkSubtitle({ artist: '', positionSec: 65, durationSec: 0 })).toBe('1:05');
  });

  test('checked delete confirms disappearance', async () => {
    let list = [bm('a', 1000, '2026-10-01T00:00:00Z'), bm('b', 1000, '2026-10-01T00:00:00Z')];
    const calls: string[] = [];
    const api = {
      async deleteBookmark(id: string) {
        calls.push(`delete:${id}`);
        list = list.filter((b) => b.entry.id !== id);
      },
      async getBookmarks() {
        calls.push('get');
        return list;
      },
    };
    const r = await checkedDeleteBookmark(api, 'a', String);
    expect(r.ok).toBe(true);
    expect(calls).toEqual(['delete:a', 'get']);
  });

  test('still listed after delete is unconfirmed; a failed delete is not retried', async () => {
    const list = [bm('a', 1000, '2026-10-01T00:00:00Z')];
    let deletes = 0;
    const sticky = { deleteBookmark: async () => void deletes++, getBookmarks: async () => list };
    expect(await checkedDeleteBookmark(sticky, 'a', String)).toMatchObject({ ok: false, reason: 'unconfirmed', message: MSG_BOOKMARK_UNCONFIRMED });
    const failing = {
      deleteBookmark: async () => {
        deletes++;
        throw new Error('nope');
      },
      getBookmarks: async () => list,
    };
    expect(await checkedDeleteBookmark(failing, 'a', (e) => (e as Error).message)).toMatchObject({ ok: false, reason: 'rejected', message: 'nope' });
    expect(deletes).toBe(2);
  });
});
