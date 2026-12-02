import { describe, expect, test } from 'bun:test';

import { initialLogin, parseLoginMode, sortSavedServers } from './loginParams';

const defaults = {
  defaultServerUrl: 'http://music.example:4533',
  demoServer: { url: 'https://demo.navidrome.org', username: 'demo', password: 'demo' },
};
const saved = [
  { baseUrl: 'http://old.example', username: 'ann', lastUsedAt: 10 },
  { baseUrl: 'http://new.example', username: 'bob', lastUsedAt: 20 },
];

describe('parseLoginMode', () => {
  test('known modes pass through; anything else is "saved"', () => {
    expect(parseLoginMode('demo')).toBe('demo');
    expect(parseLoginMode(['other'])).toBe('other');
    expect(parseLoginMode(undefined)).toBe('saved');
    expect(parseLoginMode('weird')).toBe('saved');
  });
});

describe('initialLogin', () => {
  test('navidrome prefills the default server and focuses the username', () => {
    const r = initialLogin({ mode: 'navidrome' }, defaults, saved);
    expect(r.fields).toEqual({ server: defaults.defaultServerUrl, username: '', password: '' });
    expect(r.focus).toBe('username');
    expect(r.autoSubmit).toBe(false);
  });

  test('other starts blank', () => {
    const r = initialLogin({ mode: 'other' }, defaults, saved);
    expect(r.fields.server).toBe('');
    expect(r.focus).toBe('server');
  });

  test('demo fills the demo account and auto-submits', () => {
    const r = initialLogin({ mode: 'demo' }, defaults, []);
    expect(r.fields).toEqual({ server: 'https://demo.navidrome.org', username: 'demo', password: 'demo' });
    expect(r.autoSubmit).toBe(true);
  });

  test('demo without a configured demo server falls back to navidrome', () => {
    const r = initialLogin({ mode: 'demo' }, { ...defaults, demoServer: null }, []);
    expect(r.mode).toBe('navidrome');
    expect(r.autoSubmit).toBe(false);
  });

  test('saved uses the most recently used server, else the default', () => {
    expect(initialLogin({}, defaults, saved).fields).toEqual({ server: 'http://new.example', username: 'bob', password: '' });
    expect(initialLogin({}, defaults, saved).focus).toBe('password');
    expect(initialLogin({}, defaults, []).fields.server).toBe(defaults.defaultServerUrl);
  });

  test('explicit server/username params win', () => {
    const r = initialLogin({ mode: 'navidrome', server: ' http://x.example ', username: 'cy' }, defaults, saved);
    expect(r.fields).toEqual({ server: 'http://x.example', username: 'cy', password: '' });
  });
});

describe('sortSavedServers', () => {
  test('most recent first, input untouched', () => {
    expect(sortSavedServers(saved).map((s) => s.username)).toEqual(['bob', 'ann']);
    expect(saved[0].username).toBe('ann');
  });
});
