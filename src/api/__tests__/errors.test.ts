import { describe, expect, test } from 'bun:test';

import {
  INVALID_JSON,
  SubsonicError,
  TOO_LARGE,
  friendlyMessage,
  httpError,
  isAbortError,
  isTransient,
  kindForHttpStatus,
  kindForSubsonicCode,
  parseRetryAfter,
  redact,
  registerSecret,
  unregisterSecret,
} from '../errors';

describe('kinds', () => {
  test('Subsonic codes', () => {
    expect(kindForSubsonicCode(40)).toBe('auth');
    expect(kindForSubsonicCode(44)).toBe('auth');
    expect(kindForSubsonicCode(50)).toBe('forbidden');
    expect(kindForSubsonicCode(70)).toBe('notFound');
    expect(kindForSubsonicCode(10)).toBe('invalid');
    expect(kindForSubsonicCode(30)).toBe('unsupported');
    expect(kindForSubsonicCode(0)).toBe('server');
  });

  test('HTTP statuses', () => {
    expect(kindForHttpStatus(401)).toBe('auth');
    expect(kindForHttpStatus(403)).toBe('forbidden');
    expect(kindForHttpStatus(404)).toBe('unsupported');
    expect(kindForHttpStatus(410)).toBe('unsupported');
    expect(kindForHttpStatus(501)).toBe('unsupported');
    expect(kindForHttpStatus(408)).toBe('network');
    expect(kindForHttpStatus(429)).toBe('server');
    expect(kindForHttpStatus(503)).toBe('server');
    expect(kindForHttpStatus(400)).toBe('invalid');
  });

  test('isTransient', () => {
    expect(isTransient(new SubsonicError('x', { kind: 'network' }))).toBe(true);
    expect(isTransient(httpError(503))).toBe(true);
    expect(isTransient(httpError(429))).toBe(true);
    expect(isTransient(httpError(501))).toBe(false);
    expect(isTransient(httpError(401))).toBe(false);
    expect(isTransient(new SubsonicError('x', { kind: 'notFound', code: 70 }))).toBe(false);
    expect(isTransient(new Error('x'))).toBe(false);
  });

  test('isAbortError', () => {
    const e = new Error('a');
    e.name = 'AbortError';
    expect(isAbortError(e)).toBe(true);
    expect(isAbortError(new Error('a'))).toBe(false);
    expect(isAbortError(null)).toBe(false);
  });

  test('parseRetryAfter', () => {
    expect(parseRetryAfter('120')).toBe(120);
    expect(parseRetryAfter(null)).toBeUndefined();
    const now = Date.parse('2026-10-25T10:00:00Z');
    expect(parseRetryAfter('Sun, 25 Oct 2026 10:00:30 GMT', now)).toBe(30);
    expect(parseRetryAfter('soon')).toBeUndefined();
    expect(httpError(429, 'stream', '7').retryAfterSec).toBe(7);
  });
});

describe('redaction', () => {
  test('removes URLs, credential params and registered secrets; caps length', () => {
    registerSecret('hunter22');
    try {
      expect(redact('bad password hunter22 for http://h/rest/ping?u=a&t=b')).toBe('bad password ••• for [address]');
      expect(redact('query u=me&t=abc&s=xyz done')).toBe('query u=•••&t=•••&s=••• done');
      expect(redact('x'.repeat(600)).length).toBe(500);
    } finally {
      unregisterSecret('hunter22');
    }
    expect(redact('hunter22')).toBe('hunter22');
  });

  test('SubsonicError messages are redacted at construction', () => {
    const e = new SubsonicError('failed at https://host/rest/stream?u=x&t=y&s=z', { kind: 'server', code: 0 });
    expect(e.message).toBe('failed at [address]');
  });

  test('longest secret first so token:salt disappears entirely', () => {
    const token = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const salt = 'bbbbbb';
    expect(redact(`pair ${token}:${salt}`, [token, salt, `${token}:${salt}`])).toBe('pair •••');
  });
});

describe('friendlyMessage (prior-art a.3 copy)', () => {
  test('HTTP statuses', () => {
    expect(friendlyMessage(httpError(401))).toBe('Sign-in was rejected. Check your username and password.');
    expect(friendlyMessage(httpError(403))).toBe('This account is not allowed to access the requested music.');
    expect(friendlyMessage(httpError(404))).toBe('The server endpoint was not found. Check the server address.');
    expect(friendlyMessage(httpError(503), 'darkstar')).toBe('Darkstar had a problem (HTTP 503). Try again later.');
    expect(friendlyMessage(httpError(429), 'darkstar')).toBe('Darkstar is busy. Try again in a moment.');
  });

  test('network and invalid JSON use the server name', () => {
    expect(friendlyMessage(new SubsonicError('x', { kind: 'network' }), 'darkstar:4533')).toBe(
      'Unable to reach darkstar:4533. Check the server address and connection.',
    );
    expect(friendlyMessage(new SubsonicError('x', { kind: 'network' }))).toBe(
      'Unable to reach the server. Check the server address and connection.',
    );
    expect(friendlyMessage(new SubsonicError(INVALID_JSON, { kind: 'invalid' }), 'example.com')).toBe(
      'Example.com returned invalid JSON. Check that this address points to the music server.',
    );
  });

  test('Subsonic codes', () => {
    expect(friendlyMessage(new SubsonicError('Wrong username or password', { kind: 'auth', code: 40 }))).toBe(
      'Sign-in was rejected. Check your username and password.',
    );
    expect(friendlyMessage(new SubsonicError('nope', { kind: 'forbidden', code: 50 }))).toBe(
      'This account is not allowed to access the requested music.',
    );
    expect(friendlyMessage(new SubsonicError('Song not found', { kind: 'notFound', code: 70 }))).toBe(
      'This item is no longer on the server.',
    );
    expect(friendlyMessage(new SubsonicError(TOO_LARGE, { kind: 'invalid' }))).toBe(
      'Too many songs for one request. Nothing was sent.',
    );
    expect(friendlyMessage(new SubsonicError("missing parameter: 'id'", { kind: 'invalid', code: 10 }))).toBe(
      "missing parameter: 'id'",
    );
  });

  test('other errors', () => {
    const abort = new Error('x');
    abort.name = 'AbortError';
    expect(friendlyMessage(abort)).toBe('Cancelled.');
    expect(friendlyMessage(new Error('see https://h/?t=1'))).toBe('see [address]');
    expect(friendlyMessage('weird')).toBe('Something went wrong. Try again.');
  });
});
