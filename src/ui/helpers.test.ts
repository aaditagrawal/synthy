import { describe, expect, test } from 'bun:test';

import { mixHex, parseHex, withAlpha } from './color';
import { barMotions, restProfile } from './equalizerModel';
import { blobCenterY, gaussianStops, GLOWS, referenceHeightFor } from './glow';
import { hitSlopFor, MIN_TOUCH_TARGET } from './hitSlop';
import { formatClock, initialsFor } from './text';
import { charsThatFit, isLargeText, LABEL_MIN_FONT_SCALE, labelFit, LARGE_TEXT_SCALE, linesForScale } from './textScale';
import { columnWidth, scaleFor, stableIndex } from './tokens';

describe('color', () => {
  test('parseHex short and long forms', () => {
    expect(parseHex('#fff')).toEqual([255, 255, 255]);
    expect(parseHex('#E35FDF')).toEqual([227, 95, 223]);
    expect(parseHex('rgba(0,0,0,1)')).toBeNull();
  });

  test('withAlpha clamps and passes through non-hex', () => {
    expect(withAlpha('#181818', 0.5)).toBe('rgba(24,24,24,0.5)');
    expect(withAlpha('#000000', 3)).toBe('rgba(0,0,0,1)');
    expect(withAlpha('red', 0.5)).toBe('red');
  });

  test('mixHex interpolates', () => {
    expect(mixHex('#000000', '#FFFFFF', 0.5)).toBe('#808080');
    expect(mixHex('#E35FDF', '#3F5EFB', 0)).toBe('#E35FDF');
  });
});

describe('glow', () => {
  test('gaussian stops fall to zero at 3 sigma', () => {
    const stops = gaussianStops('#6464FC', 0.4);
    expect(stops[0].opacity).toBe(0.4);
    expect(stops[stops.length - 1].opacity).toBe(0);
    for (let i = 1; i < stops.length; i++) expect(stops[i].opacity).toBeLessThanOrEqual(stops[i - 1].opacity);
  });

  test('bottom-anchored blobs follow the screen bottom', () => {
    const blob = GLOWS.player.blobs[2];
    expect(blobCenterY(blob, 874)).toBe(874 - blob.cy);
    expect(blobCenterY(GLOWS.player.blobs[0], 874)).toBe(GLOWS.player.blobs[0].cy);
  });

  test('reference height scales with aspect ratio', () => {
    expect(referenceHeightFor(402, 874)).toBe(874);
    expect(referenceHeightFor(411, 914)).toBe(894);
    expect(referenceHeightFor(0, 100)).toBe(874);
  });
});

describe('hitSlop', () => {
  test('grows small controls to the 48 dp minimum', () => {
    expect(MIN_TOUCH_TARGET).toBe(48);
    expect(hitSlopFor(24)).toEqual({ top: 12, bottom: 12, left: 12, right: 12 });
    expect(hitSlopFor(64, 24)).toEqual({ top: 12, bottom: 12, left: 0, right: 0 });
    expect(hitSlopFor(50)).toEqual({ top: 0, bottom: 0, left: 0, right: 0 });
    // Odd differences round up so the effective target never falls below the minimum.
    expect(hitSlopFor(33)).toEqual({ top: 8, bottom: 8, left: 8, right: 8 });
    expect(hitSlopFor(28, 20, 44)).toEqual({ top: 12, bottom: 12, left: 8, right: 8 });
  });
});

describe('text scale', () => {
  test('titles wrap only once the text is large', () => {
    expect(LARGE_TEXT_SCALE).toBe(1.3);
    expect(isLargeText(1)).toBe(false);
    expect(isLargeText(1.3)).toBe(true);
    expect(isLargeText(Number.NaN)).toBe(false);
    expect(linesForScale(1)).toBe(1);
    expect(linesForScale(2)).toBe(2);
    expect(linesForScale(2, 2, 3)).toBe(3);
    expect(linesForScale(2, 2, 1)).toBe(2);
  });
});

describe('equalizer model', () => {
  test('rest profile keeps the measured six-bar shape', () => {
    expect(restProfile(6)).toEqual([0.24, 0.62, 1, 0.52, 0.78, 0.3]);
    expect(restProfile(0)).toEqual([]);
    expect(restProfile(1)).toEqual([1]);
  });

  test('motions are deterministic and bounded', () => {
    const a = barMotions(4);
    expect(a).toEqual(barMotions(4));
    for (const m of a) {
      expect(m.low).toBeGreaterThan(0);
      expect(m.high).toBeLessThanOrEqual(1);
      expect(m.low).toBeLessThan(m.high);
    }
  });
});

describe('text', () => {
  test('initials', () => {
    expect(initialsFor('Riley Morgan')).toBe('RM');
    expect(initialsFor('@riley')).toBe('R');
    expect(initialsFor('mira.vale')).toBe('MV');
    expect(initialsFor('  ')).toBe('?');
    expect(initialsFor(null)).toBe('?');
  });

  test('formatClock', () => {
    expect(formatClock(0)).toBe('0:00');
    expect(formatClock(272)).toBe('4:32');
    expect(formatClock(3725)).toBe('1:02:05');
    expect(formatClock(-191)).toBe('-3:11');
    expect(formatClock(Number.NaN)).toBe('0:00');
  });
});

describe('tokens helpers', () => {
  test('columnWidth for the two-column genre grid', () => {
    expect(columnWidth(402, 2)).toBe(175);
    // 1080 px / 2.625: the right column must end within 0.1 dp of the gutter.
    expect(columnWidth(1080 / 2.625, 2)).toBe(179.7);
  });

  test('scaleFor never upscales', () => {
    expect(scaleFor(430)(20)).toBe(20);
    expect(scaleFor(375)(20)).toBe(18.5);
  });

  test('stableIndex is stable and in range', () => {
    expect(stableIndex('pop', 8)).toBe(stableIndex('pop', 8));
    for (const k of ['a', 'rock', 'hip-hop', 'chill']) {
      const i = stableIndex(k, 8);
      expect(i).toBeGreaterThanOrEqual(0);
      expect(i).toBeLessThan(8);
    }
  });
});

describe('label fit (W25 narrow labels)', () => {
  test('normal text keeps the base lines and never shrinks', () => {
    expect(labelFit('Instrumental', 1)).toEqual({ numberOfLines: 1 });
    expect(labelFit('Drum and Bass', 1.15, 1, 2)).toEqual({ numberOfLines: 1 });
  });
  test('a single word at large text stays on one line and shrinks instead of breaking', () => {
    expect(labelFit('Instrumental', 2)).toEqual({ numberOfLines: 1, adjustsFontSizeToFit: true, minimumFontScale: LABEL_MIN_FONT_SCALE });
    expect(labelFit('  Ambient ', 1.3).numberOfLines).toBe(1);
  });
  test('several words wrap at large text and ellipsize at full size', () => {
    expect(labelFit('Drum and Bass', 2)).toEqual({ numberOfLines: 2 });
    expect(labelFit('Loki: Season 2 (Original Soundtrack)', 1.6)).toEqual({ numberOfLines: 2 });
    expect(labelFit('Late Night Drive', 2, 2, 3).numberOfLines).toBe(3);
  });
  test('with a known width, only a word longer than a line shrinks, and only as far as it needs', () => {
    // 148 dp card at 160 %: 148 / (14 * 1.6 * 0.66) = 10 letters per line.
    expect(charsThatFit(148, 14, 1.6)).toBe(10);
    expect(labelFit('Loki: Season 2 (Original Soundtrack)', 1.6, 1, 2, 10)).toEqual({ numberOfLines: 2 });
    expect(labelFit('Oppenheimer (Original Motion Picture Soundtrack)', 1.6, 1, 2, 10)).toEqual({ numberOfLines: 2, adjustsFontSizeToFit: true, minimumFontScale: 0.9 });
  });
  test('a phrase with a word too long for the box may still shrink', () => {
    expect(labelFit('Instrumental Hits', 2)).toEqual({ numberOfLines: 2, adjustsFontSizeToFit: true, minimumFontScale: LABEL_MIN_FONT_SCALE });
  });
});
