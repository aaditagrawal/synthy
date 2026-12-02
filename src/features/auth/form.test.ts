import { describe, expect, test } from 'bun:test';

import { URL_COPY } from '@/api/authCore';

import { savedServerLabel, serverDisplayName, validateLoginFields, webUiUrl } from './form';

describe('validateLoginFields', () => {
  test('accepts a complete form', () => {
    expect(validateLoginFields({ server: 'darkstar:4533', username: 'me', password: 'x' })).toBeNull();
  });
  test('reports each missing field', () => {
    expect(validateLoginFields({ server: ' ', username: '', password: '' })).toEqual({
      server: URL_COPY.empty,
      username: 'Enter your username.',
      password: 'Enter your password.',
    });
  });
  test('rejects credentials in the address', () => {
    expect(validateLoginFields({ server: 'http://a:b@host', username: 'u', password: 'p' })?.server).toBe(
      URL_COPY.userinfo,
    );
  });
  test('rejects garbage addresses', () => {
    expect(validateLoginFields({ server: 'http://', username: 'u', password: 'p' })?.server).toBeDefined();
    expect(validateLoginFields({ server: 'has space', username: 'u', password: 'p' })?.server).toBeDefined();
  });
});

describe('server helpers', () => {
  test('serverDisplayName', () => {
    expect(serverDisplayName('http://music.example.test:4533')).toBe(
      'music.example.test:4533',
    );
    expect(serverDisplayName('https://demo.navidrome.org/')).toBe('demo.navidrome.org');
    expect(serverDisplayName('')).toBe('the server');
  });
  test('webUiUrl strips pasted API paths and adds /app/', () => {
    expect(webUiUrl('demo.navidrome.org/rest/ping')).toBe('http://demo.navidrome.org/app/');
    expect(webUiUrl('https://h:1/music/')).toBe('https://h:1/music/app/');
    expect(webUiUrl('')).toBeNull();
  });
  test('savedServerLabel', () => {
    expect(savedServerLabel({ baseUrl: 'https://demo.navidrome.org', username: 'demo' })).toBe(
      'demo · demo.navidrome.org',
    );
  });
});
