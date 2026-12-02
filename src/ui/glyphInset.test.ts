import { describe, expect, test } from 'bun:test';

import { glyphInk, glyphPull } from './glyphInset';
import { cardCaptionHeight } from './textScale';
import { spacing } from './tokens';
import { typography } from './typography';

describe('glyph alignment', () => {
  test('ellipsis in a 40 pt box ends on the edge with an 11 pt pull', () => {
    expect(glyphInk('more', 'right', 24)).toBe(3);
    expect(glyphPull('more', 'right', 40, 24)).toBe(11);
  });

  test('stroked glyphs subtract half the stroke', () => {
    // chevron 18 pt, path x 9..15 of 24 => 6.75 pt, minus 0.8 pt half stroke, rounded to 0.5.
    expect(glyphInk('chevronRight', 'right', 18, 1.6)).toBe(6);
    expect(glyphPull('close', 'right', 40, 17, 1.6)).toBe(15);
    expect(glyphPull('chevronLeft', 'left', 44, 26, 2)).toBe(18);
  });

  test('unmeasured glyphs fall back to the box padding', () => {
    expect(glyphInk('bell', 'right', 20)).toBe(0);
    expect(glyphPull('bell', 'right', 46, 20)).toBe(13);
  });
});

describe('card caption height', () => {
  const block = spacing.captionTop + typography.rowTitle.lineHeight + spacing.textPair + typography.rowSubtitle.lineHeight;

  test('reserves the caption block plus one point of rounding at 100 %', () => {
    expect(cardCaptionHeight(1)).toBe(block + 1);
  });

  test('scales line heights but not gaps, and doubles lines at large text', () => {
    expect(cardCaptionHeight(1.15)).toBe(Math.ceil(12 + 34 * 1.15) + 1);
    expect(cardCaptionHeight(1.6)).toBe(Math.ceil(12 + 68 * 1.6) + 1);
    expect(cardCaptionHeight(Number.NaN)).toBe(block + 1);
  });
});
