import { describe, expect, test } from 'bun:test';
import {
  artFileName,
  backoffDelayMs,
  baseName,
  classifyHttpStatus,
  classifySubsonicCode,
  classifyThrown,
  collectionState,
  computeGate,
  decodeFileStem,
  deriveNetwork,
  fileExtension,
  GATE_TEXT,
  hasRoomFor,
  MAX_TRANSIENT_RETRIES,
  musicFileName,
  nextWakeAt,
  normalizePinId,
  onFailure,
  parseArtFileName,
  parseMusicFileName,
  parseHttpStatus,
  parsePinKey,
  parsePinnedBy,
  parseQualityKey,
  pickNext,
  pinIndex,
  pinKey,
  ProgressBatcher,
  progressFraction,
  reconcilePin,
  restoredStatus,
  rowLabel,
  safeFileStem,
  sniff,
  STORAGE_LOW_BYTES,
  summarize,
  unpinPlan,
  validateAudioBody,
  validateImageBody,
  type GateInput,
  type PinRowView,
  type DownloadStatus,
  type QueueCandidate,
} from './policy';

const bytes = (...xs: number[]) => new Uint8Array(xs);
/** Deterministic PRNG (mulberry32) for the randomized equivalence checks. */
function rng(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const STATUSES: DownloadStatus[] = ['queued', 'downloading', 'paused', 'ready', 'failed', 'cancelled'];
const text = (s: string) => new Uint8Array([...s].map((c) => c.charCodeAt(0)));

describe('network', () => {
  test('maps expo-network types and derives metered', () => {
    expect(deriveNetwork({ type: 'WIFI', isConnected: true })).toEqual({ online: true, type: 'wifi', metered: false });
    expect(deriveNetwork({ type: 'CELLULAR', isConnected: true })).toEqual({ online: true, type: 'cellular', metered: true });
    expect(deriveNetwork({ type: 'ETHERNET', isConnected: true })).toEqual({ online: true, type: 'ethernet', metered: false });
    expect(deriveNetwork({ type: 'VPN', isConnected: true })).toEqual({ online: true, type: 'other', metered: null });
    expect(deriveNetwork({ type: 'NONE', isConnected: false })).toEqual({ online: false, type: 'none', metered: null });
  });

  test('unknown connection state is not treated as offline', () => {
    expect(deriveNetwork({}).online).toBe(true);
    expect(deriveNetwork({ type: 'UNKNOWN' }).type).toBe('unknown');
    expect(deriveNetwork({ type: 'WIFI', isConnected: false })).toEqual({ online: false, type: 'none', metered: null });
  });
});

describe('gate', () => {
  const base: GateInput = {
    online: true,
    metered: false,
    downloadOverCellular: true,
    offlineMode: false,
    paused: false,
    availableBytes: 10 * 1024 ** 3,
  };

  test('ok when every condition holds', () => {
    expect(computeGate(base)).toBe('ok');
  });

  test('priority: offline mode > paused > network > sign-in > wifi > storage', () => {
    const all: GateInput = {
      online: false,
      metered: true,
      downloadOverCellular: false,
      offlineMode: true,
      paused: true,
      availableBytes: 0,
      authBlocked: true,
    };
    expect(computeGate(all)).toBe('offlineMode');
    expect(computeGate({ ...all, offlineMode: false })).toBe('paused');
    expect(computeGate({ ...all, offlineMode: false, paused: false })).toBe('waitingNetwork');
    expect(computeGate({ ...all, offlineMode: false, paused: false, online: true })).toBe('signIn');
    expect(computeGate({ ...all, offlineMode: false, paused: false, online: true, authBlocked: false })).toBe('waitingWifi');
    expect(
      computeGate({ ...all, offlineMode: false, paused: false, online: true, authBlocked: false, metered: false }),
    ).toBe('storageLow');
  });

  test('Wi-Fi only blocks only on an observed metered connection', () => {
    expect(computeGate({ ...base, downloadOverCellular: false, metered: true })).toBe('waitingWifi');
    expect(computeGate({ ...base, downloadOverCellular: false, metered: null })).toBe('ok');
    expect(computeGate({ ...base, downloadOverCellular: true, metered: true })).toBe('ok');
  });

  test('storage low under 200 MB; unknown space does not block', () => {
    expect(computeGate({ ...base, availableBytes: STORAGE_LOW_BYTES - 1 })).toBe('storageLow');
    expect(computeGate({ ...base, availableBytes: STORAGE_LOW_BYTES })).toBe('ok');
    expect(computeGate({ ...base, availableBytes: null })).toBe('ok');
  });

  test('per-transfer room check adds headroom to the known size', () => {
    expect(hasRoomFor(null, 1e9)).toBe(true);
    expect(hasRoomFor(STORAGE_LOW_BYTES, 0)).toBe(true);
    expect(hasRoomFor(STORAGE_LOW_BYTES + 1024, 500 * 1024 * 1024)).toBe(false);
    expect(hasRoomFor(2 * 1024 ** 3, 500 * 1024 * 1024)).toBe(true);
  });

  test('gate copy', () => {
    expect(GATE_TEXT.waitingNetwork).toBe('Waiting for connection');
    expect(GATE_TEXT.waitingWifi).toBe('Waiting for Wi-Fi');
    expect(GATE_TEXT.storageLow).toBe('Storage low');
    expect(GATE_TEXT.ok).toBeNull();
  });
});

describe('failure classification', () => {
  test('HTTP statuses', () => {
    for (const s of [408, 429, 500, 502, 503, 504]) expect(classifyHttpStatus(s)).toBe('transient');
    expect(classifyHttpStatus(401)).toBe('signIn');
    expect(classifyHttpStatus(403)).toBe('forbidden');
    expect(classifyHttpStatus(404)).toBe('missing');
    expect(classifyHttpStatus(400)).toBe('invalid');
  });

  test('Subsonic codes', () => {
    expect(classifySubsonicCode(40)).toBe('signIn');
    expect(classifySubsonicCode(41)).toBe('signIn');
    expect(classifySubsonicCode(44)).toBe('signIn');
    expect(classifySubsonicCode(50)).toBe('forbidden');
    expect(classifySubsonicCode(70)).toBe('missing');
    expect(classifySubsonicCode(0)).toBe('invalid');
    expect(classifySubsonicCode(10)).toBe('invalid');
  });

  test('native error messages', () => {
    expect(parseHttpStatus('Unable to download a file: HTTP 503')).toBe(503);
    expect(parseHttpStatus('Unable to download a file: server returned HTTP 404')).toBe(404);
    expect(parseHttpStatus('Unable to download a file: timeout')).toBeNull();
    expect(classifyThrown(new Error('Unable to download a file: HTTP 401'))).toBe('signIn');
    expect(classifyThrown(new Error('Unable to download a file: HTTP 500'))).toBe('transient');
    expect(classifyThrown(new Error('Download was cancelled'))).toBe('cancelled');
    const abort = new Error('The operation was aborted.');
    abort.name = 'AbortError';
    expect(classifyThrown(abort)).toBe('cancelled');
    expect(classifyThrown(new Error('write failed: ENOSPC (No space left on device)'))).toBe('storage');
    expect(classifyThrown(new Error('Unable to download a file: Software caused connection abort'))).toBe('transient');
    expect(classifyThrown('weird')).toBe('transient');
  });
});

describe('sniff', () => {
  test('audio containers', () => {
    expect(sniff(text('ID3\u0004\u0000')).kind).toBe('audio');
    expect(sniff(text('fLaC\u0000\u0000')).kind).toBe('audio');
    expect(sniff(text('OggS\u0000')).kind).toBe('audio');
    expect(sniff(text('RIFF\u0000\u0000\u0000\u0000WAVE')).kind).toBe('audio');
    expect(sniff(text('\u0000\u0000\u0000 ftypM4A ')).kind).toBe('audio');
    expect(sniff(bytes(0xff, 0xfb, 0x90, 0x64)).kind).toBe('audio'); // MP3 frame
    expect(sniff(bytes(0xff, 0xf1, 0x50, 0x80)).kind).toBe('audio'); // ADTS AAC
  });

  test('images', () => {
    expect(sniff(bytes(0xff, 0xd8, 0xff, 0xe0)).kind).toBe('image');
    expect(sniff(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a)).kind).toBe('image');
    expect(sniff(text('RIFF\u0000\u0000\u0000\u0000WEBPVP8 ')).kind).toBe('image');
  });

  test('Subsonic JSON error behind HTTP 200', () => {
    const body = text(
      '{"subsonic-response":{"status":"failed","version":"1.16.1","type":"navidrome","serverVersion":"0.64.2","openSubsonic":true,"error":{"code":70,"message":"data not found"}}}',
    );
    expect(sniff(body)).toEqual({ kind: 'subsonicError', code: 70, message: 'data not found' });
  });

  test('truncated JSON prefix still yields the code', () => {
    const body = text('  {"subsonic-response":{"status":"failed","error":{"code":40,"message":"Wrong username or password"');
    expect(sniff(body)).toEqual({ kind: 'subsonicError', code: 40, message: 'Wrong username or password' });
  });

  test('XML error', () => {
    const body = text(
      '<?xml version="1.0" encoding="UTF-8"?><subsonic-response xmlns="http://subsonic.org/restapi" status="failed"><error code="50" message="downloads are disabled"></error></subsonic-response>',
    );
    expect(sniff(body)).toEqual({ kind: 'subsonicError', code: 50, message: 'downloads are disabled' });
  });

  test('plain text and unknown binary', () => {
    expect(sniff(text('404 page not found\n')).kind).toBe('text');
    expect(sniff(text('<html><body>Bad gateway</body></html>')).kind).toBe('text');
    expect(sniff(bytes(0x00, 0x01, 0x02, 0x9f, 0x10)).kind).toBe('binary');
    expect(sniff(new Uint8Array()).kind).toBe('empty');
  });
});

describe('validation', () => {
  test('audio body', () => {
    expect(validateAudioBody({ kind: 'audio' }, 1000, 1000)).toEqual({ ok: true });
    expect(validateAudioBody({ kind: 'audio' }, 1000, null)).toEqual({ ok: true });
    expect(validateAudioBody({ kind: 'binary' }, 1000, -1)).toEqual({ ok: false, failure: 'invalid' });
    expect(validateAudioBody({ kind: 'audio' }, 0, null)).toEqual({ ok: false, failure: 'invalid' });
    expect(validateAudioBody({ kind: 'audio' }, 900, 1000)).toEqual({ ok: false, failure: 'transient' });
    expect(validateAudioBody({ kind: 'text' }, 20, 20)).toEqual({ ok: false, failure: 'invalid' });
    expect(validateAudioBody({ kind: 'image' }, 20, 20)).toEqual({ ok: false, failure: 'invalid' });
    expect(validateAudioBody({ kind: 'subsonicError', code: 70, message: '' }, 120, 120)).toEqual({ ok: false, failure: 'missing' });
    expect(validateAudioBody({ kind: 'subsonicError', code: 40, message: '' }, 120, 120)).toEqual({ ok: false, failure: 'signIn' });
  });

  test('image body', () => {
    expect(validateImageBody({ kind: 'image' }, 50_000)).toBe(true);
    expect(validateImageBody({ kind: 'image' }, 0)).toBe(false);
    expect(validateImageBody({ kind: 'image' }, 9 * 1024 * 1024)).toBe(false);
    expect(validateImageBody({ kind: 'subsonicError', code: 70, message: '' }, 100)).toBe(false);
  });
});

describe('retry state machine', () => {
  test('backoff 30/60/120 s then exhausted', () => {
    expect(backoffDelayMs(1)).toBe(30_000);
    expect(backoffDelayMs(2)).toBe(60_000);
    expect(backoffDelayMs(3)).toBe(120_000);
    expect(backoffDelayMs(4)).toBeNull();
    expect(backoffDelayMs(0)).toBeNull();
  });

  test('transient failures re-queue with a stored deadline and hold the drain', () => {
    const now = 1_000_000;
    let attempts = 0;
    const delays: number[] = [];
    for (let i = 0; i < MAX_TRANSIENT_RETRIES; i++) {
      const o = onFailure(attempts, 'transient', now);
      expect(o.status).toBe('queued');
      if (o.status !== 'queued' || o.retryAt === null) throw new Error('expected retry');
      expect(o.holdDrainUntil).toBe(o.retryAt);
      delays.push(o.retryAt - now);
      attempts = o.attempts;
    }
    expect(delays).toEqual([30_000, 60_000, 120_000]);
    const last = onFailure(attempts, 'transient', now);
    expect(last).toEqual({ status: 'failed', attempts: 4, retryAt: null, error: 'interrupted', holdDrainUntil: null });
  });

  test('sign-in and missing fail immediately without spending retries', () => {
    expect(onFailure(1, 'signIn', 0)).toEqual({ status: 'failed', attempts: 1, retryAt: null, error: 'signIn', holdDrainUntil: null });
    expect(onFailure(0, 'missing', 0)).toEqual({ status: 'failed', attempts: 0, retryAt: null, error: 'missing', holdDrainUntil: null });
  });

  test('storage is a constraint stop that keeps the budget', () => {
    expect(onFailure(2, 'storage', 0)).toEqual({ status: 'queued', attempts: 2, retryAt: null, error: null, holdDrainUntil: null });
  });

  test('cold start restores in-flight rows to queued', () => {
    expect(restoredStatus('downloading')).toBe('queued');
    expect(restoredStatus('paused')).toBe('queued');
    expect(restoredStatus('ready')).toBe('ready');
    expect(restoredStatus('failed')).toBe('failed');
    expect(restoredStatus('cancelled')).toBe('cancelled');
  });
});

describe('queue picking', () => {
  const rows: QueueCandidate[] = [
    { songId: 'c', status: 'queued', retryAt: null, order: 3 },
    { songId: 'a', status: 'queued', retryAt: null, order: 1 },
    { songId: 'b', status: 'queued', retryAt: 5_000, order: 2 },
    { songId: 'd', status: 'ready', retryAt: null, order: 0 },
    { songId: 'e', status: 'queued', retryAt: null, order: 4 },
    { songId: 'f', status: 'failed', retryAt: null, order: 5 },
  ];

  test('enqueue order, skipping active, future deadlines and non-queued rows', () => {
    expect(pickNext(rows, new Set(), 1_000, 3)).toEqual(['a', 'c', 'e']);
    expect(pickNext(rows, new Set(['a']), 1_000, 3)).toEqual(['c', 'e']);
    expect(pickNext(rows, new Set(), 6_000, 2)).toEqual(['a', 'b']);
    expect(pickNext(rows, new Set(), 1_000, 0)).toEqual([]);
  });

  test('single-pass pick matches a full stable sort, ties included', () => {
    const reference = (list: QueueCandidate[], active: Set<string>, now: number, slots: number) =>
      slots <= 0 ? [] : list
        .filter((r) => r.status === 'queued' && !active.has(r.songId) && (r.retryAt === null || r.retryAt <= now))
        .sort((a, b) => a.order - b.order)
        .slice(0, slots)
        .map((r) => r.songId);
    const rand = rng(7);
    for (let round = 0; round < 300; round++) {
      const n = Math.floor(rand() * 60);
      const list: QueueCandidate[] = Array.from({ length: n }, (_, i) => ({
        songId: `s${i}`,
        status: rand() < 0.7 ? 'queued' : STATUSES[Math.floor(rand() * STATUSES.length)],
        retryAt: rand() < 0.2 ? Math.floor(rand() * 2_000) : null,
        order: Math.floor(rand() * 40) - 10, // duplicates and negative (retried) orders
      }));
      const active = new Set(list.filter(() => rand() < 0.1).map((r) => r.songId));
      const slots = Math.floor(rand() * 5);
      expect(pickNext(list, active, 1_000, slots)).toEqual(reference(list, active, 1_000, slots));
    }
  });

  test('wake time is the earliest future deadline or hold', () => {
    expect(nextWakeAt(rows, 1_000, null)).toBe(5_000);
    expect(nextWakeAt(rows, 1_000, 3_000)).toBe(3_000);
    expect(nextWakeAt(rows, 6_000, null)).toBeNull();
    expect(nextWakeAt(rows, 6_000, 4_000)).toBeNull();
  });
});

describe('readouts', () => {
  test('row labels follow the observed gate', () => {
    const q = { status: 'queued' as const, retryAt: null, error: null };
    expect(rowLabel(q, 'ok', 0, true)).toBe('Up next');
    expect(rowLabel(q, 'ok', 0, false)).toBe('Queued');
    expect(rowLabel(q, 'waitingWifi', 0, true)).toBe('Waiting for Wi-Fi');
    expect(rowLabel({ ...q, retryAt: 10 }, 'ok', 0, true)).toBe('Retrying');
    expect(rowLabel({ status: 'ready', retryAt: null, error: null }, 'ok', 0, false)).toBe('Saved');
    expect(rowLabel({ status: 'failed', retryAt: null, error: 'fileMissing' }, 'ok', 0, false)).toBe(
      'The downloaded file is missing. Add it again from your library.',
    );
    expect(rowLabel({ status: 'failed', retryAt: null, error: null }, 'ok', 0, false)).toBe(
      'Transfer interrupted. Check source, connection and storage, then retry.',
    );
  });

  test('summary counts READY files only for storage', () => {
    expect(
      summarize([
        { status: 'ready', bytes: 100 },
        { status: 'ready', bytes: 50 },
        { status: 'downloading', bytes: 10 },
        { status: 'queued', bytes: 0 },
        { status: 'paused', bytes: 0 },
        { status: 'failed', bytes: 0 },
        { status: 'cancelled', bytes: 0 },
      ]),
    ).toEqual({ readyCount: 2, readyBytes: 150, activeCount: 1, queuedCount: 2, failedCount: 1 });
  });

  test('collection state de-duplicates playlist repeats', () => {
    const st: Record<string, 'ready' | 'queued'> = { a: 'ready', b: 'queued' };
    expect(collectionState(['a', 'b', 'a', 'c'], (id) => st[id] ?? null, true)).toEqual({
      pinned: true,
      ready: 1,
      total: 3,
      downloading: true,
    });
    expect(collectionState([], () => null, false)).toEqual({ pinned: false, ready: 0, total: 0, downloading: false });
  });

  test('progress fraction never claims completion without a real length', () => {
    expect(progressFraction(50, 100, null)).toBe(0.5);
    expect(progressFraction(200, -1, 100)).toBe(0.99);
    expect(progressFraction(10, -1, null)).toBe(0);
    expect(progressFraction(100, 100, null)).toBe(1);
  });

  test('progress batcher publishes changed values once per drain', () => {
    const b = new ProgressBatcher();
    b.push('a', 0.104);
    b.push('a', 0.109);
    b.push('b', 0.5);
    expect(b.drain()).toEqual({ a: 0.1, b: 0.5 });
    expect(b.drain()).toBeNull();
    b.push('a', 0.101); // same percent as published
    expect(b.hasPending()).toBe(false);
    b.push('a', 0.2);
    b.forget('a');
    expect(b.drain()).toBeNull();
  });
});

describe('quality and files', () => {
  test('quality keys round-trip the saved rendition', () => {
    expect(parseQualityKey('original')).toEqual({ kind: 'original' });
    expect(parseQualityKey('opus-160')).toEqual({ kind: 'transcode', format: 'opus', maxBitRate: 160 });
    expect(parseQualityKey('aac-256')).toEqual({ kind: 'transcode', format: 'aac', maxBitRate: 256 });
    expect(parseQualityKey('')).toEqual({ kind: 'original' });
    expect(parseQualityKey('flac-0')).toEqual({ kind: 'original' });
  });

  test('extensions keep the real container', () => {
    expect(fileExtension({ kind: 'original' }, 'FLAC')).toBe('flac');
    expect(fileExtension({ kind: 'original' }, null, 'audio/mpeg')).toBe('mp3');
    expect(fileExtension({ kind: 'original' }, '', 'application/x-unknown')).toBe('audio');
    expect(fileExtension({ kind: 'transcode', format: 'opus', maxBitRate: 160 }, 'flac')).toBe('opus');
    expect(fileExtension({ kind: 'transcode', format: 'aac', maxBitRate: 256 }, 'flac')).toBe('aac');
  });

  test('file stems are URI-safe and reversible', () => {
    const ids = ['1mDuzHlLuiRUosPK6rNKqN', 'dc-abc:2', 'al-x_3ac239371646e920', 'weird id/ü.~%'];
    for (const id of ids) {
      const stem = safeFileStem(id);
      expect(stem).toMatch(/^[A-Za-z0-9_~-]+$/);
      expect(decodeFileStem(stem)).toBe(id);
    }
    expect(safeFileStem('dc-abc:2')).toBe('dc-abc~3a2');
    expect(musicFileName('abc', 'flac')).toBe('abc.flac');
  });

  test('music file names round-trip to song ids', () => {
    expect(parseMusicFileName(musicFileName('1mDuzHlLuiRUosPK6rNKqN', 'flac'))).toEqual({
      songId: '1mDuzHlLuiRUosPK6rNKqN',
      ext: 'flac',
    });
    expect(parseMusicFileName(musicFileName('a:b', 'opus'))).toEqual({ songId: 'a:b', ext: 'opus' });
    expect(parseMusicFileName('abc.flac.part')).toBeNull();
    expect(parseMusicFileName('.DS_Store')).toBeNull();
  });

  test('art file names round-trip and ignore other files', () => {
    expect(artFileName('dc-abc:2')).toBe('dc-abc~3a2-600.jpg');
    expect(parseArtFileName(artFileName('dc-abc:2'))).toBe('dc-abc:2');
    expect(parseArtFileName('mf-1-600.jpg.part')).toBeNull();
    expect(parseArtFileName('mf-1-300.jpg')).toBeNull();
    expect(baseName('file:///data/user/0/app/files/beatly/a/art/mf-1-600.jpg')).toBe('mf-1-600.jpg');
    expect(baseName('file:///x/y/')).toBe('y');
  });
});

describe('pins', () => {
  test('keys normalise liked', () => {
    expect(pinKey('album', 'al1')).toBe('album:al1');
    expect(pinKey('liked', 'whatever')).toBe('liked:all');
    expect(normalizePinId('liked', '')).toBe('all');
    expect(parsePinKey('playlist:p:1')).toEqual({ kind: 'playlist', id: 'p:1' });
    expect(parsePinKey('bogus:1')).toBeNull();
    expect(parsePinnedBy('["album:a","manual"]')).toEqual(['album:a', 'manual']);
    expect(parsePinnedBy('not json')).toEqual([]);
    expect(parsePinnedBy(null)).toEqual([]);
  });

  const rows = new Map<string, PinRowView>([
    ['s1', { status: 'ready', pinnedBy: ['album:a'] }],
    ['s2', { status: 'failed', pinnedBy: ['album:a'] }],
    ['s3', { status: 'ready', pinnedBy: ['album:a', 'manual'] }],
    ['s4', { status: 'ready', pinnedBy: ['album:a'] }],
    ['s5', { status: 'cancelled', pinnedBy: ['manual'] }],
  ]);

  test('explicit pin enqueues new members, tags existing, re-queues inactive', () => {
    const plan = reconcilePin('album:a', ['s1', 's2', 's5', 's6', 's6'], rows, { removeStale: false, requeueInactive: true });
    expect(plan.enqueue).toEqual(['s6']);
    expect(plan.tag).toEqual(['s5']);
    expect(plan.requeue).toEqual(['s2', 's5']);
    expect(plan.untag.sort()).toEqual(['s3', 's4']);
    expect(plan.keepAsManual).toEqual(['s4']); // s3 still has 'manual'
    expect(plan.remove).toEqual([]);
  });

  test('sync reconciliation removes stale songs only it kept alive', () => {
    const plan = reconcilePin('album:a', ['s1', 's2'], rows, { removeStale: true, requeueInactive: false });
    expect(plan.requeue).toEqual([]);
    expect(plan.untag.sort()).toEqual(['s3', 's4']);
    expect(plan.remove).toEqual(['s4']);
  });

  test('pin index lists tagged rows once each, in row order', () => {
    const idx = pinIndex(new Map<string, PinRowView>([...rows, ['s7', { status: 'ready', pinnedBy: ['album:a', 'album:a'] }]]));
    expect(idx.get('album:a')).toEqual(['s1', 's2', 's3', 's4', 's7']);
    expect(idx.get('manual')).toEqual(['s3', 's5']);
    expect(idx.get('album:zzz')).toBeUndefined();
  });

  test('indexed reconcile gives the same plan as scanning every row', () => {
    const rand = rng(42);
    const keys = ['album:a', 'album:b', 'playlist:p', 'liked:all', 'manual'];
    for (let round = 0; round < 200; round++) {
      const view = new Map<string, PinRowView>();
      const n = Math.floor(rand() * 80);
      for (let i = 0; i < n; i++) {
        const tags = keys.filter(() => rand() < 0.3);
        view.set(`s${Math.floor(rand() * 100)}`, { status: STATUSES[Math.floor(rand() * STATUSES.length)], pinnedBy: tags });
      }
      const idx = pinIndex(view);
      for (const key of keys) {
        const memberList = Array.from({ length: Math.floor(rand() * 30) }, () => `s${Math.floor(rand() * 120)}`);
        for (const removeStale of [true, false]) {
          for (const requeueInactive of [true, false]) {
            const opts = { removeStale, requeueInactive };
            expect(reconcilePin(key, memberList, view, opts, idx.get(key) ?? [])).toEqual(reconcilePin(key, memberList, view, opts));
          }
        }
      }
    }
  });

  test('indexed reconcile skips index entries that went stale', () => {
    const view = new Map<string, PinRowView>([
      ['s1', { status: 'ready', pinnedBy: ['album:a'] }],
      ['s2', { status: 'ready', pinnedBy: [] }],
    ]);
    const plan = reconcilePin('album:a', [], view, { removeStale: true, requeueInactive: false }, ['gone', 's2', 's1']);
    expect(plan.untag).toEqual(['s1']);
    expect(plan.remove).toEqual(['s1']);
  });

  test('unpin with and without removing files', () => {
    const keep = unpinPlan('album:a', rows, false);
    expect(keep.untag.sort()).toEqual(['s1', 's2', 's3', 's4']);
    expect(keep.remove).toEqual([]);
    expect(keep.keepAsManual.sort()).toEqual(['s1', 's2', 's4']);
    const drop = unpinPlan('album:a', rows, true);
    expect(drop.remove.sort()).toEqual(['s1', 's2', 's4']);
    expect(drop.keepAsManual).toEqual([]);
  });
});
