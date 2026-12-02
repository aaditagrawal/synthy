// Live checks of the download validation rules against a real Navidrome (0.64.2) server.
// Runs only when ND_TEST_URL / ND_TEST_USER / ND_TEST_PASSWORD are set (e.g. `source` a local env
// file first); otherwise every test is skipped. Credentials are never printed or stored.
import { describe, expect, test } from 'bun:test';

import { coverArtUrl, downloadUrl, restUrl, streamUrl, type AuthAccount } from '../api/urls';

import { classifySubsonicCode, sniff, SNIFF_BYTES, validateAudioBody, validateImageBody } from './policy';
import { validAudioSample } from './audioValidation';

const BASE = process.env.ND_TEST_URL?.replace(/\/+$/, '');
const USER = process.env.ND_TEST_USER;
const PASSWORD = process.env.ND_TEST_PASSWORD;
const enabled = Boolean(BASE && USER && PASSWORD);
const live = enabled ? describe : describe.skip;

async function login(): Promise<AuthAccount> {
  // One authentication per suite, rather than one per test (Navidrome limits /auth/login).
  return accountPromise ??= authenticate();
}

let accountPromise: Promise<AuthAccount> | null = null;
async function authenticate(): Promise<AuthAccount> {
  if (BASE !== 'http://127.0.0.1:4545') throw new Error('Live tests require the disposable localhost:4545 fixture.');
  const r = await fetch(`${BASE}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: USER, password: PASSWORD }),
  });
  if (!r.ok) throw new Error(`login failed with HTTP ${r.status}`);
  const body = (await r.json()) as { subsonicSalt: string; subsonicToken: string };
  return { baseUrl: BASE as string, username: USER as string, salt: body.subsonicSalt, token: body.subsonicToken };
}

async function prefix(url: string): Promise<{ status: number; type: string; bytes: Uint8Array; length: number | null; audioValid: boolean }> {
  const r = await fetch(url);
  const buf = new Uint8Array(await r.arrayBuffer());
  const len = r.headers.get('content-length');
  return {
    audioValid: await validAudioSample(async (offset, length) => buf.slice(offset, offset + length), buf.length),
    status: r.status,
    type: r.headers.get('content-type') ?? '',
    bytes: buf.subarray(0, SNIFF_BYTES),
    length: len ? Number(len) : buf.length,
  };
}

async function firstSong(a: AuthAccount): Promise<{ id: string; coverArt?: string; suffix?: string; size?: number }> {
  const r = await fetch(restUrl(a, 'search3', { query: '', songCount: 1, artistCount: 0, albumCount: 0 }));
  const body = (await r.json()) as {
    'subsonic-response': { searchResult3?: { song?: { id: string; coverArt?: string; suffix?: string; size?: number }[] } };
  };
  const song = body['subsonic-response'].searchResult3?.song?.[0];
  if (!song) throw new Error('test library is empty');
  return song;
}

live('download validation against Navidrome', () => {
  test('original download is recognised audio of the announced length', async () => {
    const a = await login();
    const song = await firstSong(a);
    const res = await prefix(downloadUrl(a, song.id, { kind: 'original' }));
    expect(res.status).toBe(200);
    const s = sniff(res.bytes);
    expect(s.kind).toBe('audio');
    expect(res.audioValid).toBe(true);
    expect(validateAudioBody(s, res.length ?? 0, res.length)).toEqual({ ok: true });
  }, 60_000);

  test('opus and mp3 transcodes are recognised audio', async () => {
    const a = await login();
    const song = await firstSong(a);
    const opus = await prefix(streamUrl(a, song.id, { kind: 'transcode', format: 'opus', maxBitRate: 128 }));
    expect(opus.audioValid).toBe(true);
    expect(sniff(opus.bytes).kind).toBe('audio');
    const mp3 = await prefix(streamUrl(a, song.id, { kind: 'transcode', format: 'mp3', maxBitRate: 128 }));
    expect(mp3.audioValid).toBe(true);
    expect(sniff(mp3.bytes).kind).toBe('audio');
  }, 120_000);

  test('unknown song id is a Subsonic 70 behind HTTP 200 and classifies as missing', async () => {
    const a = await login();
    const res = await prefix(downloadUrl(a, 'does-not-exist-0000', { kind: 'original' }));
    expect(res.status).toBe(200);
    const s = sniff(res.bytes);
    expect(s.kind).toBe('subsonicError');
    if (s.kind === 'subsonicError') expect(classifySubsonicCode(s.code)).toBe('missing');
    expect(validateAudioBody(s, res.length ?? 0, res.length)).toEqual({ ok: false, failure: 'missing' });
  }, 30_000);

  test('rejected credentials classify as sign-in', async () => {
    const a = await login();
    const bad: AuthAccount = { ...a, token: '0'.repeat(32) };
    const song = await firstSong(a);
    const res = await prefix(downloadUrl(bad, song.id, { kind: 'original' }));
    const s = sniff(res.bytes);
    expect(s.kind).toBe('subsonicError');
    expect(validateAudioBody(s, res.length ?? 0, res.length)).toEqual({ ok: false, failure: 'signIn' });
  }, 30_000);

  test('600 px cover art is a valid image', async () => {
    const a = await login();
    const song = await firstSong(a);
    if (!song.coverArt) return;
    const res = await prefix(coverArtUrl(a, song.coverArt, 600));
    expect(res.status).toBe(200);
    expect(validateImageBody(sniff(res.bytes), res.length ?? 0)).toBe(true);
  }, 30_000);
});
