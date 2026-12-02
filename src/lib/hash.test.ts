import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';

import { bytesToHex, utf8Bytes } from './hex';
import { md5Hex } from './md5';
import { sha256HexSync } from './sha256';

const INPUTS = [
  '',
  'a',
  'abc',
  'message digest',
  'x'.repeat(55),
  'y'.repeat(56),
  'z'.repeat(63),
  'w'.repeat(64),
  'v'.repeat(1000),
  'sesame6c1f0b', // password + salt shape
  'Déjà vu – 日本語 🎵 ß',
];

describe('md5Hex', () => {
  test('RFC 1321 vectors', () => {
    expect(md5Hex('')).toBe('d41d8cd98f00b204e9800998ecf8427e');
    expect(md5Hex('abc')).toBe('900150983cd24fb0d6963f7d28e17f72');
    expect(md5Hex('The quick brown fox jumps over the lazy dog')).toBe('9e107d9d372bb6826bd81d3542a419d6');
  });

  test('matches node:crypto across padding boundaries and UTF-8', () => {
    for (const s of INPUTS) expect(md5Hex(s)).toBe(createHash('md5').update(s, 'utf8').digest('hex'));
  });
});

describe('sha256HexSync', () => {
  test('FIPS vectors', () => {
    expect(sha256HexSync('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(sha256HexSync('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });

  test('matches node:crypto', () => {
    for (const s of INPUTS) expect(sha256HexSync(s)).toBe(createHash('sha256').update(s, 'utf8').digest('hex'));
  });

  test('account id input with NUL separator', () => {
    const input = 'http://127.0.0.1:4545\u0000shear';
    expect(sha256HexSync(input)).toBe(createHash('sha256').update(input, 'utf8').digest('hex'));
  });
});

describe('hex helpers', () => {
  test('bytesToHex', () => {
    expect(bytesToHex([0, 15, 16, 255])).toBe('000f10ff');
  });

  test('utf8Bytes matches Buffer for BMP, astral and lone surrogates', () => {
    for (const s of ['héllo', '🎵x', '日本']) expect([...utf8Bytes(s)]).toEqual([...Buffer.from(s, 'utf8')]);
    expect([...utf8Bytes('\ud800')]).toEqual([0xef, 0xbf, 0xbd]);
  });
});
