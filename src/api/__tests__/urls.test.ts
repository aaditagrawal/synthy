import { describe, expect, test } from 'bun:test';

import type { Account } from '../types';
import {
  appendParams,
  avatarUrl,
  coverArtUrl,
  coverCacheKey,
  downloadUrl,
  pickCoverSize,
  qualityKey,
  restUrl,
  streamCacheKey,
  streamUrl,
  stripCredentials,
} from '../urls';

const account: Account = {
  id: '0123456789abcdef',
  baseUrl: 'https://music.example.com/nd',
  username: 'shear time',
  salt: 'abc123',
  token: '0123456789abcdef0123456789abcdef',
  serverType: 'navidrome',
  serverVersion: '0.64.2',
  openSubsonic: true,
  extensions: {},
};

const AUTH = 'u=shear%20time&t=0123456789abcdef0123456789abcdef&s=abc123&v=1.16.1&c=Synthy&f=json';

describe('restUrl', () => {
  test('auth first, then params; arrays repeat keys; null/undefined skipped', () => {
    expect(restUrl(account, 'createPlaylist', { name: 'A & B', songId: ['1', '2'], comment: undefined, x: null })).toBe(
      `https://music.example.com/nd/rest/createPlaylist?${AUTH}&name=A%20%26%20B&songId=1&songId=2`,
    );
  });

  test('booleans and numbers stringify', () => {
    expect(appendParams([], { a: true, b: 0, c: false })).toEqual([
      ['a', 'true'],
      ['b', '0'],
      ['c', 'false'],
    ]);
  });

  test('is byte-stable', () => {
    expect(coverArtUrl(account, 'al-1_ab', 300)).toBe(coverArtUrl(account, 'al-1_ab', 300));
  });
});

describe('stream and download', () => {
  test('original stream forces raw and never sends timeOffset', () => {
    const url = streamUrl(account, 's1', { kind: 'original' }, { timeOffsetSec: 40 });
    expect(url).toBe(`https://music.example.com/nd/rest/stream?${AUTH}&id=s1&format=raw&maxBitRate=0`);
  });

  test('transcode sends format, maxBitRate and an integer timeOffset', () => {
    const q = { kind: 'transcode', format: 'opus', maxBitRate: 160 } as const;
    expect(streamUrl(account, 's1', q)).toBe(
      `https://music.example.com/nd/rest/stream?${AUTH}&id=s1&format=opus&maxBitRate=160`,
    );
    expect(streamUrl(account, 's1', q, { timeOffsetSec: 40.7 })).toEndWith('&timeOffset=40');
    expect(streamUrl(account, 's1', q, { timeOffsetSec: 0 })).not.toContain('timeOffset');
  });

  test('original download uses /rest/download; transcodes use stream', () => {
    expect(downloadUrl(account, 's1', { kind: 'original' })).toBe(
      `https://music.example.com/nd/rest/download?${AUTH}&id=s1`,
    );
    expect(downloadUrl(account, 's1', { kind: 'transcode', format: 'mp3', maxBitRate: 192 })).toBe(
      `https://music.example.com/nd/rest/stream?${AUTH}&id=s1&format=mp3&maxBitRate=192`,
    );
  });

  test('cover and avatar URLs', () => {
    expect(coverArtUrl(account, 'dc-al1:2', 600)).toBe(
      `https://music.example.com/nd/rest/getCoverArt?${AUTH}&id=dc-al1%3A2&size=600`,
    );
    expect(avatarUrl(account)).toBe(`https://music.example.com/nd/rest/getAvatar?${AUTH}&username=shear%20time`);
  });
});

describe('cache keys', () => {
  test('invalidated cover URLs bypass HTTP caches while credentials stay out of image keys', () => {
    const initial = coverArtUrl(account, 'same-cover-id', 600);
    const fresh = coverArtUrl(account, 'same-cover-id', 600, undefined, 'new:revision');
    expect(new URL(initial).searchParams.has('_rill')).toBe(false);
    expect(new URL(fresh).searchParams.get('_rill')).toBe('new:revision');
    expect(fresh).not.toBe(initial);
    expect(new URL(fresh).searchParams.get('id')).toBe('same-cover-id');
    expect(`${coverCacheKey(account, 'same-cover-id', 600)}:new:revision`).not.toContain(account.token);
  });
  test('never contain credentials', () => {
    const k = coverCacheKey(account, 'al-1_ab', 300);
    expect(k).toBe('0123456789abcdef:cover:al-1_ab:300');
    expect(k).not.toContain(account.token);
    expect(streamCacheKey(account, 's1', { kind: 'original' })).toBe('0123456789abcdef:stream:s1:original');
    expect(qualityKey({ kind: 'transcode', format: 'mp3', maxBitRate: 320 })).toBe('mp3-320');
  });

  test('pickCoverSize picks the bucket >= 2.5x display points', () => {
    expect(pickCoverSize(24)).toBe(96); // 60
    expect(pickCoverSize(48)).toBe(160); // 120
    expect(pickCoverSize(64)).toBe(160); // 160 exactly
    expect(pickCoverSize(65)).toBe(300); // 162.5
    expect(pickCoverSize(150)).toBe(600); // 375
    expect(pickCoverSize(240)).toBe(600); // 600 exactly
    expect(pickCoverSize(241)).toBe(1200);
    expect(pickCoverSize(1000)).toBe(1200);
  });

  test('stripCredentials removes u,t,s,p,jwt,apiKey and userinfo', () => {
    const url = restUrl(account, 'stream', { id: 's1', format: 'raw' });
    expect(stripCredentials(url)).toBe('https://music.example.com/nd/rest/stream?v=1.16.1&c=Synthy&f=json&id=s1&format=raw');
    expect(stripCredentials('https://x:y@h/a?p=pw&jwt=j&apiKey=k&id=1#frag')).toBe('https://h/a?id=1');
    expect(stripCredentials('https://h/a?t=1&s=2')).toBe('https://h/a');
    expect(stripCredentials('https://h/a')).toBe('https://h/a');
  });
});
