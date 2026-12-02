import { describe, expect, test } from 'bun:test';

import {
  formatAudioSpec,
  formatBitrate,
  formatBytes,
  formatCompact,
  formatCount,
  formatCountdown,
  formatDuration,
  formatItemDate,
  formatNumber,
  formatRelative,
  formatRemaining,
  formatSampleRate,
  formatShortDate,
  formatTotalDuration,
  parseServerDate,
} from './format';

describe('durations', () => {
  test('formatDuration', () => {
    expect(formatDuration(0)).toBe('0:00');
    expect(formatDuration(7.9)).toBe('0:07');
    expect(formatDuration(187)).toBe('3:07');
    expect(formatDuration(3723)).toBe('1:02:03');
    expect(formatDuration(NaN)).toBe('0:00');
    expect(formatDuration(-5)).toBe('0:00');
    expect(formatDuration(undefined)).toBe('0:00');
  });

  test('formatRemaining', () => {
    expect(formatRemaining(60, 143)).toBe('-1:23');
    expect(formatRemaining(200, 100)).toBe('-0:00');
    expect(formatRemaining(10.4, 20)).toBe('-0:10');
  });

  test('formatTotalDuration', () => {
    expect(formatTotalDuration(0)).toBe('');
    expect(formatTotalDuration(42)).toBe('Under a minute');
    expect(formatTotalDuration(45 * 60)).toBe('45 min');
    expect(formatTotalDuration(72 * 60 + 10)).toBe('1 hr 12 min');
    expect(formatTotalDuration(2 * 3600)).toBe('2 hr');
  });

  test('formatCountdown', () => {
    expect(formatCountdown(725_000)).toBe('12:05');
    expect(formatCountdown(500)).toBe('0:01');
    expect(formatCountdown(-1)).toBe('0:00');
  });
});

describe('counts and sizes', () => {
  test('formatNumber', () => {
    expect(formatNumber(0)).toBe('0');
    expect(formatNumber(999)).toBe('999');
    expect(formatNumber(2044)).toBe('2,044');
    expect(formatNumber(1234567.5)).toBe('1,234,567.5');
    expect(formatNumber(-1000)).toBe('-1,000');
  });

  test('formatCount', () => {
    expect(formatCount(1, 'song')).toBe('1 song');
    expect(formatCount(0, 'song')).toBe('0 songs');
    expect(formatCount(2044, 'song')).toBe('2,044 songs');
    expect(formatCount(3, 'library', 'libraries')).toBe('3 libraries');
  });

  test('formatCompact', () => {
    expect(formatCompact(999)).toBe('999');
    expect(formatCompact(1000)).toBe('1K');
    expect(formatCompact(1250)).toBe('1.2K');
    expect(formatCompact(12_900)).toBe('12K');
    expect(formatCompact(3_400_000)).toBe('3.4M');
  });

  test('formatBytes', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(20 * 1024)).toBe('20 KB');
    expect(formatBytes(100 * 1024 * 1024)).toBe('100 MB');
    expect(formatBytes(10 * 1024 * 1024)).toBe('10 MB');
    expect(formatBytes(2 * 1024 * 1024)).toBe('2 MB');
    expect(formatBytes(5_853_946)).toBe('5.58 MB');
    expect(formatBytes(512 * 1024 * 1024)).toBe('512 MB');
    expect(formatBytes(1.25 * 1024 ** 3)).toBe('1.25 GB');
  });
});

describe('audio facts', () => {
  test('bitrate and sample rate', () => {
    expect(formatBitrate(320)).toBe('320 kbps');
    expect(formatBitrate(0)).toBe('');
    expect(formatSampleRate(44100)).toBe('44.1 kHz');
    expect(formatSampleRate(96000)).toBe('96 kHz');
    expect(formatSampleRate(undefined)).toBe('');
  });

  test('formatAudioSpec shows only supplied facts', () => {
    expect(formatAudioSpec({ suffix: 'flac', bitDepth: 24, samplingRate: 96000, bitRate: 2304 })).toBe(
      'FLAC · 24-bit · 96 kHz',
    );
    expect(formatAudioSpec({ suffix: 'mp3', bitDepth: 0, samplingRate: 44100, bitRate: 320 })).toBe(
      'MP3 · 44.1 kHz · 320 kbps',
    );
    expect(formatAudioSpec({})).toBe('');
  });
});

describe('dates', () => {
  test('parseServerDate handles nanoseconds and Go zero time', () => {
    expect(parseServerDate('2026-10-25T10:44:05.61180503Z')).toBe(Date.UTC(2026, 9, 25, 10, 44, 5, 611));
    expect(parseServerDate('2026-10-25T10:42:48Z')).toBe(Date.UTC(2026, 9, 25, 10, 42, 48));
    expect(parseServerDate('0001-01-01T00:00:00Z')).toBeNull();
    expect(parseServerDate('')).toBeNull();
    expect(parseServerDate(undefined)).toBeNull();
    expect(parseServerDate('garbage')).toBeNull();
  });

  test('formatRelative', () => {
    const now = new Date(2026, 9, 25, 15, 0, 0).getTime();
    expect(formatRelative(now - 10_000, now)).toBe('Just now');
    expect(formatRelative(now + 60_000, now)).toBe('Just now');
    expect(formatRelative(now - 5 * 60_000, now)).toBe('5 min ago');
    expect(formatRelative(now - 3 * 3600_000, now)).toBe('3 hr ago');
    expect(formatRelative(new Date(2026, 9, 24, 23, 0).getTime(), now)).toBe('Yesterday');
    expect(formatRelative(new Date(2026, 9, 21, 12, 0).getTime(), now)).toBe('4 days ago');
    expect(formatRelative(new Date(2026, 2, 4, 12, 0).getTime(), now)).toBe('Mar 4');
    expect(formatRelative(new Date(2024, 2, 4, 12, 0).getTime(), now)).toBe('Mar 4, 2024');
    expect(formatRelative(null, now)).toBe('');
  });

  test('formatShortDate', () => {
    const now = new Date(2026, 0, 1).getTime();
    expect(formatShortDate(new Date(2026, 11, 31).getTime(), now)).toBe('Dec 31');
    expect(formatShortDate(new Date(2025, 11, 31).getTime(), now)).toBe('Dec 31, 2025');
  });

  test('formatItemDate', () => {
    expect(formatItemDate({})).toBe('');
    expect(formatItemDate({ year: 2015 })).toBe('2015');
    expect(formatItemDate({ year: 2015, month: 3 })).toBe('Mar 2015');
    expect(formatItemDate({ year: 2015, month: 3, day: 4 })).toBe('Mar 4, 2015');
    expect(formatItemDate(null)).toBe('');
  });
});
