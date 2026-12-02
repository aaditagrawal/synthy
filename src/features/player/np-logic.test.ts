import { describe, expect, test } from 'bun:test';

import { nowPlayingLayout, UPNEXT_MIN_VISIBLE } from './look';
import {
  autoplayHeader,
  clamp01,
  coverSwipeDirection,
  lyricsPillOffset,
  playingFromLabel,
  scrubSecond,
  seekFraction,
  sheetOpenness,
  snapOpen,
  isLongTrack,
  bookmarkPositionMs,
  LONG_TRACK_SEC,
} from './np-logic';

describe('np-logic', () => {
  test('clamp and seek fraction', () => {
    expect(clamp01(-1)).toBe(0);
    expect(clamp01(2)).toBe(1);
    expect(clamp01(Number.NaN)).toBe(0);
    expect(seekFraction(50, 200)).toBe(0.25);
    expect(seekFraction(-5, 200)).toBe(0);
    expect(seekFraction(500, 200)).toBe(1);
    expect(seekFraction(10, 0)).toBe(0);
  });

  test('scrub second only changes per whole second', () => {
    expect(scrubSecond(0.5, 230)).toBe(115);
    expect(scrubSecond(0.5001, 230)).toBe(115);
    expect(scrubSecond(1, 230)).toBe(230);
    expect(scrubSecond(0.5, 0)).toBe(0);
    expect(scrubSecond(0.5, Number.NaN)).toBe(0);
  });

  test('lyrics pill offset matches board3 and keeps a margin without an inset', () => {
    expect(lyricsPillOffset(34)).toBe(-2);
    expect(lyricsPillOffset(0)).toBe(16);
    expect(lyricsPillOffset(48)).toBe(-2);
  });

  test('sheet openness and snapping', () => {
    expect(sheetOpenness(300, 300)).toBe(0);
    expect(sheetOpenness(0, 300)).toBe(1);
    expect(sheetOpenness(150, 300)).toBe(0.5);
    expect(sheetOpenness(10, 0)).toBe(1);
    expect(snapOpen(250, 300, -900)).toBe(true);
    expect(snapOpen(10, 300, 900)).toBe(false);
    expect(snapOpen(100, 300, 0)).toBe(true);
    expect(snapOpen(200, 300, 0)).toBe(false);
  });

  test('labels never invent context', () => {
    expect(playingFromLabel('Starboy', false)).toBe('Playing from Starboy');
    expect(playingFromLabel('  ', false)).toBeNull();
    expect(playingFromLabel(undefined, false)).toBeNull();
    expect(playingFromLabel('Starboy', true)).toBe('Internet radio');
    expect(autoplayHeader('Get Lucky')).toBe('Autoplay · similar to Get Lucky');
    expect(autoplayHeader(null)).toBe('Autoplay');
  });

  test('cover swipe direction', () => {
    expect(coverSwipeDirection(-120, 0, 326)).toBe(1);
    expect(coverSwipeDirection(120, 0, 326)).toBe(-1);
    expect(coverSwipeDirection(20, 0, 326)).toBe(0);
    expect(coverSwipeDirection(-20, -1200, 326)).toBe(1);
  });
});

describe('long-track bookmarks (W17)', () => {
  test('threshold and position', () => {
    expect(isLongTrack(LONG_TRACK_SEC)).toBe(true);
    expect(isLongTrack(LONG_TRACK_SEC - 1)).toBe(false);
    expect(isLongTrack(null)).toBe(false);
    expect(bookmarkPositionMs(12.3456)).toBe(12346);
    expect(bookmarkPositionMs(-3)).toBe(0);
    expect(bookmarkPositionMs(Number.NaN)).toBe(0);
  });
});

describe('nowPlayingLayout (W25 large text)', () => {
  test('wrapping song metadata reserves its measured height before the secondary controls and Up Next', () => {
    const short = nowPlayingLayout(402, 1000, 62, 1, 55);
    const wrapped = nowPlayingLayout(402, 1000, 62, 1, 99);
    expect(wrapped.cover).toBe(short.cover);
    expect(wrapped.sheetTop - short.sheetTop).toBe(44);
    const compact = nowPlayingLayout(360, 740, 24, 1, 99);
    expect(compact.cover).toBeLessThan(wrapped.cover);
    expect(compact.sheetTop).toBeLessThanOrEqual(740 - UPNEXT_MIN_VISIBLE);
  });
  test('reference phone at normal text keeps the full-width cover and the token rhythm', () => {
    const l = nowPlayingLayout(402, 874, 62);
    expect(l.cover).toBe(326);
    expect(l.sheetTop).toBe(734);
    expect(l.titleLines).toBe(1);
  });
  test('200 % text shrinks the cover first and keeps the sheet header on screen', () => {
    const normal = nowPlayingLayout(360, 780, 24);
    const large = nowPlayingLayout(360, 780, 24, 2);
    expect(large.titleLines).toBe(2);
    expect(large.cover).toBeLessThan(normal.cover);
    expect(large.cover).toBeGreaterThanOrEqual(112);
    expect(large.sheetTop).toBeLessThanOrEqual(780 - UPNEXT_MIN_VISIBLE);
  });
  test('320 dp at 200 % text never pushes Up Next off screen', () => {
    const l = nowPlayingLayout(320, 640, 24, 2);
    expect(l.sheetTop).toBeLessThanOrEqual(640 - UPNEXT_MIN_VISIBLE);
    expect(l.cover).toBeGreaterThan(0);
  });
});
