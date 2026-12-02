import { describe, expect, test } from 'bun:test';

import { FAILURE_SHORT, FAILURE_TEXT, GATE_TEXT } from '../../downloads/policy';
import {
  buildDownloadSections,
  canRetryRow,
  failureNotes,
  failureShort,
  freeSpaceLine,
  gateBanner,
  joinParts,
  missingIds,
  percentLabel,
  playableOrder,
  queuedNote,
  savedSummary,
  sectionHeading,
  sectionOf,
  storageSegments,
  type DownloadRowLike,
} from './logic';

const row = (songId: string, over: Partial<DownloadRowLike> = {}): DownloadRowLike => ({
  songId,
  status: 'queued',
  bytes: 0,
  totalBytes: null,
  error: null,
  retryAt: null,
  createdAt: 0,
  updatedAt: 0,
  ...over,
});

const GB = 1024 ** 3;

function labels<T extends DownloadRowLike>(items: ReturnType<typeof buildDownloadSections<T>>): string[] {
  return items.map((i) => (i.type === 'section' ? i.title : i.row.songId));
}

describe('sections', () => {
  test('status to section', () => {
    expect(sectionOf('downloading')).toBe('active');
    expect(sectionOf('queued')).toBe('queued');
    expect(sectionOf('paused')).toBe('queued');
    expect(sectionOf('failed')).toBe('failed');
    expect(sectionOf('ready')).toBe('ready');
    expect(sectionOf('cancelled')).toBeNull();
  });

  test('order: Downloading, Queued (enqueue order), Failed (newest), Saved (newest batch); cancelled hidden', () => {
    const items = buildDownloadSections([
      row('r1', { status: 'ready', createdAt: 1 }),
      row('q2', { createdAt: 2 }),
      row('q1', { createdAt: 1 }),
      row('c', { status: 'cancelled' }),
      row('d', { status: 'downloading', createdAt: 3 }),
      row('r2', { status: 'ready', createdAt: 5 }),
      row('f1', { status: 'failed', updatedAt: 1 }),
      row('f2', { status: 'failed', updatedAt: 9 }),
      row('p', { status: 'paused', createdAt: 3 }),
    ]);
    expect(labels(items)).toEqual([
      'Downloading · 1',
      'd',
      'Queued · 3',
      'q1',
      'q2',
      'p',
      'Failed · 2',
      'f2',
      'f1',
      'Saved · 2',
      'r2',
      'r1',
    ]);
  });

  test('an album saved together keeps its requested order', () => {
    const items = buildDownloadSections([
      row('t1', { status: 'ready', createdAt: 10 }),
      row('t2', { status: 'ready', createdAt: 10 }),
      row('t3', { status: 'ready', createdAt: 10 }),
      row('old', { status: 'ready', createdAt: 1 }),
    ]);
    expect(labels(items)).toEqual(['Saved · 4', 't1', 't2', 't3', 'old']);
  });

  test('keys are unique and positions count within a section', () => {
    const items = buildDownloadSections([row('a'), row('b', { createdAt: 1 }), row('c', { status: 'ready' })]);
    const keys = items.map((i) => i.key);
    expect(new Set(keys).size).toBe(keys.length);
    const positions = items.flatMap((i) => (i.type === 'row' ? [`${i.row.songId}:${i.position}`] : []));
    expect(positions).toEqual(['a:0', 'b:1', 'c:0']);
  });

  test('empty input gives no items', () => {
    expect(buildDownloadSections([])).toEqual([]);
    expect(buildDownloadSections([row('x', { status: 'cancelled' })])).toEqual([]);
  });

  test('only the failed section carries failure notes', () => {
    const items = buildDownloadSections([
      row('f1', { status: 'failed', error: 'missing' }),
      row('f2', { status: 'failed', error: 'missing' }),
      row('f3', { status: 'failed', error: null }),
      row('q', {}),
    ]);
    const sections = items.filter((i) => i.type === 'section');
    const failed = sections.find((s) => s.type === 'section' && s.section === 'failed');
    const queued = sections.find((s) => s.type === 'section' && s.section === 'queued');
    expect(failed?.type === 'section' ? failed.notes : null).toEqual([
      { kind: 'missing', text: FAILURE_TEXT.missing, count: 2 },
      { kind: 'interrupted', text: FAILURE_TEXT.interrupted, count: 1 },
    ]);
    expect(queued?.type === 'section' ? queued.notes : null).toEqual([]);
  });

  test('heading uses grouped numbers', () => {
    expect(sectionHeading('ready', 1204)).toBe('Saved · 1,204');
  });

  test('playable order follows the displayed Saved order and skips unknown songs', () => {
    const items = buildDownloadSections([
      row('old', { status: 'ready', createdAt: 1 }),
      row('new', { status: 'ready', createdAt: 5 }),
      row('gone', { status: 'ready', createdAt: 3 }),
      row('q', {}),
    ]);
    expect(playableOrder(items, (id) => id !== 'gone')).toEqual(['new', 'old']);
  });
});

describe('row labels', () => {
  test('failure words default to interrupted', () => {
    expect(failureShort({ error: 'signIn' })).toBe(FAILURE_SHORT.signIn);
    expect(failureShort({ error: null })).toBe(FAILURE_SHORT.interrupted);
  });

  test('failure notes limit and ignore non-failed rows', () => {
    const rows = [
      row('a', { status: 'failed', error: 'missing' }),
      row('b', { status: 'failed', error: 'invalid' }),
      row('c', { status: 'failed', error: 'forbidden' }),
      row('d', { status: 'failed', error: 'storage' }),
      row('e', { status: 'ready', error: 'missing' }),
    ];
    expect(failureNotes(rows, 2).map((n) => n.kind)).toEqual(['missing', 'invalid']);
    expect(failureNotes(rows).map((n) => n.count)).toEqual([1, 1, 1]);
    expect(failureNotes(rows, 0)).toEqual([]);
  });

  test('queued note never repeats the gate', () => {
    expect(queuedNote({ status: 'paused', retryAt: null })).toBe('Paused');
    expect(queuedNote({ status: 'queued', retryAt: 123 })).toBe('Retrying');
    expect(queuedNote({ status: 'queued', retryAt: null })).toBeNull();
  });

  test('retry is offered for failed, cancelled and backoff rows', () => {
    expect(canRetryRow({ status: 'failed', retryAt: null })).toBe(true);
    expect(canRetryRow({ status: 'cancelled', retryAt: null })).toBe(true);
    expect(canRetryRow({ status: 'queued', retryAt: 5 })).toBe(true);
    expect(canRetryRow({ status: 'queued', retryAt: null })).toBe(false);
    expect(canRetryRow({ status: 'ready', retryAt: null })).toBe(false);
  });

  test('percent label clamps and floors', () => {
    expect(percentLabel(0)).toBe('0%');
    expect(percentLabel(0.999)).toBe('99%');
    expect(percentLabel(1)).toBe('100%');
    expect(percentLabel(1.7)).toBe('100%');
    expect(percentLabel(-1)).toBe('0%');
    expect(percentLabel(Number.NaN)).toBe('0%');
  });

  test('joinParts drops empty parts', () => {
    expect(joinParts('A', null, '', undefined, false, 'B')).toBe('A · B');
    expect(joinParts()).toBe('');
  });
});

describe('gate banner', () => {
  test('nothing to explain when the queue can drain', () => {
    expect(gateBanner('ok', { pending: 3 }, null)).toBeNull();
    expect(gateBanner('ok', { pending: 0 }, 123)).toBeNull();
  });

  test('backoff hold offers Retry now', () => {
    const b = gateBanner('ok', { pending: 2 }, 123);
    expect(b?.text).toBe('Retrying');
    expect(b?.action?.kind).toBe('retryNow');
  });

  test('network and storage constraints only show while something waits', () => {
    expect(gateBanner('waitingWifi', { pending: 0 }, null)).toBeNull();
    expect(gateBanner('waitingNetwork', { pending: 0 }, null)).toBeNull();
    expect(gateBanner('storageLow', { pending: 0 }, null)).toBeNull();
    const wifi = gateBanner('waitingWifi', { pending: 4 }, null);
    expect(wifi?.text).toBe(GATE_TEXT.waitingWifi as string);
    expect(wifi?.action).toEqual({ kind: 'settings', label: 'Settings' });
    expect(gateBanner('waitingNetwork', { pending: 1 }, null)?.action).toBeNull();
    expect(gateBanner('storageLow', { pending: 1 }, null)?.text).toBe('Storage low');
  });

  test('paused and sign-in stay visible with their action', () => {
    const idle = gateBanner('paused', { pending: 0 }, null);
    expect(idle?.text).toBe('Paused');
    expect(idle?.hint).toBeNull();
    expect(idle?.action?.kind).toBe('resume');
    expect(gateBanner('paused', { pending: 3 }, null)?.hint).toBe('3 songs waiting');
    expect(gateBanner('signIn', { pending: 0 }, null)?.action?.kind).toBe('account');
    expect(gateBanner('offlineMode', { pending: 2 }, null)?.action).toEqual({ kind: 'goOnline', label: 'Go online' });
  });

  test('negative counts are treated as zero', () => {
    expect(gateBanner('waitingWifi', { pending: -2 }, null)).toBeNull();
  });
});

describe('summary and storage bar', () => {
  test('saved summary', () => {
    expect(savedSummary(0, 0)).toBe('Nothing saved yet');
    expect(savedSummary(1, 5 * 1024 * 1024)).toBe('1 song · 5 MB');
    expect(savedSummary(2, 1536)).toBe('2 songs · 1.5 KB');
  });

  test('segments with a known disk size sum to one', () => {
    const s = storageSegments(10 * GB, 40 * GB, 100 * GB);
    expect(s).not.toBeNull();
    if (!s) return;
    expect(s.saved).toBeCloseTo(0.1);
    expect(s.other).toBeCloseTo(0.5);
    expect(s.free).toBeCloseTo(0.4);
    expect(s.saved + s.other + s.free).toBeCloseTo(1);
  });

  test('without a disk size saved music is compared with free space', () => {
    const s = storageSegments(25, 75, null);
    expect(s).toEqual({ saved: 0.25, other: 0, free: 0.75 });
    expect(storageSegments(0, 0, null)).toEqual({ saved: 0, other: 0, free: 1 });
  });

  test('unknown free space gives no bar', () => {
    expect(storageSegments(10, null, 100)).toBeNull();
    expect(storageSegments(10, Number.NaN, 100)).toBeNull();
    expect(storageSegments(10, -1, 100)).toBeNull();
  });

  test('a few saved songs on a large disk stay visible', () => {
    const s = storageSegments(1024 * 1024, 50 * GB, 256 * GB, 0.02);
    expect(s?.saved).toBeCloseTo(0.02);
    expect((s?.saved ?? 0) + (s?.other ?? 0) + (s?.free ?? 0)).toBeCloseTo(1);
    // Nothing saved draws no saved share.
    expect(storageSegments(0, 50 * GB, 256 * GB)?.saved).toBe(0);
  });

  test('a total smaller than saved + free is widened', () => {
    const s = storageSegments(60, 60, 100);
    expect(s).toEqual({ saved: 0.5, other: 0, free: 0.5 });
  });

  test('free space line', () => {
    expect(freeSpaceLine(null, 100)).toBeNull();
    expect(freeSpaceLine(48 * GB, null)).toBe('48 GB free');
    expect(freeSpaceLine(48.5 * GB, 128 * GB)).toBe('48.5 GB free of 128 GB');
  });
});

describe('song lookup', () => {
  test('missing ids skip resolved, in-flight, empty and duplicate ids', () => {
    expect(missingIds(['a', 'b', 'a', '', 'c', 'd'], new Set(['b']), new Set(['c']))).toEqual(['a', 'd']);
    expect(missingIds([], new Set(), new Set())).toEqual([]);
  });
});
