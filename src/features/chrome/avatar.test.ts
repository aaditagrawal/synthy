import { describe, expect, test } from 'bun:test';

import { AVATAR_RECHECK_MS, avatarAvailable, avatarCheckDue, parseAvatarRecord } from './avatar';

describe('avatarAvailable', () => {
  test('Navidrome placeholder (served by the server itself) falls back to initials', () => {
    expect(avatarAvailable('navidrome', 'server')).toBe(false);
    expect(avatarAvailable(' Navidrome ', 'server')).toBe(false);
  });

  test('Navidrome Gravatar redirect is a configured avatar', () => {
    expect(avatarAvailable('navidrome', 'gravatar')).toBe(true);
  });

  test('other servers serve the uploaded image directly', () => {
    expect(avatarAvailable('gonic', 'server')).toBe(true);
  });
});

describe('avatar record', () => {
  test('parses only well-formed records', () => {
    expect(parseAvatarRecord('{"available":true,"checkedAt":5}')).toEqual({ available: true, checkedAt: 5 });
    expect(parseAvatarRecord('{"available":"yes","checkedAt":5}')).toBeNull();
    expect(parseAvatarRecord('nope')).toBeNull();
    expect(parseAvatarRecord(null)).toBeNull();
  });

  test('re-check weekly, or when the clock went backwards', () => {
    const at = 1_000_000;
    expect(avatarCheckDue(null, at)).toBe(true);
    expect(avatarCheckDue({ available: false, checkedAt: at }, at + 1000)).toBe(false);
    expect(avatarCheckDue({ available: false, checkedAt: at }, at + AVATAR_RECHECK_MS)).toBe(true);
    expect(avatarCheckDue({ available: true, checkedAt: at }, at - 1)).toBe(true);
  });
});
