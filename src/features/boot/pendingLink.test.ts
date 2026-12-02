import { describe, expect, test } from 'bun:test';

import { freshPending, PENDING_LINK_TTL_MS, pendingHref } from './pendingLink';

describe('pendingHref', () => {
  test('detail routes keep their id', () => {
    expect(pendingHref('/playlist/abc123')).toBe('/playlist/abc123');
    expect(pendingHref('/album/al-1/')).toBe('/album/al-1');
    expect(pendingHref('/browse/newest')).toBe('/browse/newest');
  });

  test('names are re-encoded safely', () => {
    expect(pendingHref('/genre/Drum & Bass')).toBe('/genre/Drum%20%26%20Bass');
    expect(pendingHref('/genre/Drum%20%26%20Bass')).toBe('/genre/Drum%20%26%20Bass');
  });

  test('pages, tabs and settings sections', () => {
    expect(pendingHref('/liked')).toBe('/liked');
    expect(pendingHref('/search')).toBe('/search');
    expect(pendingHref('/settings')).toBe('/settings');
    expect(pendingHref('/settings/playback')).toBe('/settings/playback');
  });

  test('home, auth, modals, utilities and unknown paths are not remembered', () => {
    for (const p of ['/', '', '/welcome', '/login', '/player', '/playlist-picker', '/dev-gallery', '/song-info', '/nope/1']) {
      expect(pendingHref(p)).toBeNull();
    }
  });

  test('malformed shapes are rejected', () => {
    expect(pendingHref('/album')).toBeNull();
    expect(pendingHref('/album/1/2')).toBeNull();
    expect(pendingHref('/liked/1')).toBeNull();
    expect(pendingHref('/settings/a/b')).toBeNull();
    expect(pendingHref('/album/%E0%A4%A')).toBeNull();
    expect(pendingHref('/album/%0A')).toBeNull();
    expect(pendingHref(`/album/${'x'.repeat(201)}`)).toBeNull();
  });

  test('query and hash are ignored', () => {
    expect(pendingHref('/album/7?x=1#y')).toBe('/album/7');
  });
});

describe('freshPending', () => {
  test('expires after the TTL', () => {
    const at = 1_000_000;
    expect(freshPending({ href: '/liked', at }, at + 1000)).toBe('/liked');
    expect(freshPending({ href: '/liked', at }, at + PENDING_LINK_TTL_MS + 1)).toBeNull();
    expect(freshPending({ href: '/liked', at }, at - 1)).toBeNull();
    expect(freshPending(null, at)).toBeNull();
  });
});
