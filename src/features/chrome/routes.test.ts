import { describe, expect, test } from 'bun:test';

import { activeTab, chromeVisibility, normalizePath, tabForPath } from './routes';

describe('tabForPath', () => {
  test('maps tab roots', () => {
    expect(tabForPath('/')).toBe('home');
    expect(tabForPath('/search')).toBe('search');
    expect(tabForPath('/library/')).toBe('library');
    expect(tabForPath('/profile?x=1')).toBe('profile');
  });
  test('detail screens are not tabs', () => {
    expect(tabForPath('/album/123')).toBeNull();
    expect(tabForPath('/queue')).toBeNull();
  });
});

describe('normalizePath', () => {
  test('strips query, hash and trailing slash', () => {
    expect(normalizePath('')).toBe('/');
    expect(normalizePath('/a/b/?q=1#x')).toBe('/a/b');
  });
});

describe('chromeVisibility', () => {
  const shown = { tabBar: true, miniPlayer: true };
  const hidden = { tabBar: false, miniPlayer: false };
  test('visible on tabs, details and queue', () => {
    expect(chromeVisibility('/', ['(tabs)'], true)).toEqual(shown);
    expect(chromeVisibility('/album/1', ['album', '[id]'], true)).toEqual(shown);
    expect(chromeVisibility('/queue', ['queue'], true)).toEqual(shown);
  });
  test('hidden on player, auth, playlist picker and when signed out', () => {
    expect(chromeVisibility('/player', ['player'], true)).toEqual(hidden);
    expect(chromeVisibility('/welcome', ['(auth)', 'welcome'], true)).toEqual(hidden);
    expect(chromeVisibility('/playlist-picker', ['playlist-picker'], true)).toEqual(hidden);
    expect(chromeVisibility('/', ['(tabs)'], false)).toEqual(hidden);
    expect(chromeVisibility('/nope', ['+not-found'], true)).toEqual(hidden);
  });
});

describe('activeTab', () => {
  test('falls back to the last tab on detail screens', () => {
    expect(activeTab('/album/1', 'library')).toBe('library');
    expect(activeTab('/search', 'library')).toBe('search');
  });
});
