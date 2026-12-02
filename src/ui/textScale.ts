// Pure model for large-text layouts (parity-r1 W25). Text scales with the OS setting without a ceiling; at large
// scales single-line titles may wrap instead of truncating, and fixed-height pills grow instead of clipping.

import { spacing } from './tokens';
import { typography } from './typography';

/** Font scale from which titles get extra lines (Android "Largest" is 1.3; the 200 % setting is 2). */
export const LARGE_TEXT_SCALE = 1.3;

export function isLargeText(fontScale: number): boolean {
  return Number.isFinite(fontScale) && fontScale >= LARGE_TEXT_SCALE;
}

/** Lines a title may use: `base` at normal sizes, `large` (at least `base`) once the text is large. */
export function linesForScale(fontScale: number, base = 1, large = 2): number {
  return isLargeText(fontScale) ? Math.max(base, large) : base;
}

export interface LabelFit {
  numberOfLines: number;
  adjustsFontSizeToFit?: boolean;
  minimumFontScale?: number;
}

/** Smallest shrink applied to a large-text label that would otherwise break inside a word (half of 200 % = 100 %). */
export const LABEL_MIN_FONT_SCALE = 0.5;

/** Words at least this long may not fit a narrow box at large text, so a phrase containing one may shrink. */
export const LABEL_LONG_WORD = 12;

/**
 * Text props for a label in a narrow box (genre tiles, card titles, page titles). Normal sizes keep `base` lines. At
 * large text a single word stays on one line and shrinks to fit rather than breaking mid-word ("Instrument / al").
 * Several words wrap onto `large` lines and end with an ellipsis at full size: shrinking a long soundtrack title to
 * fit made it smaller than its subtitle (ui-spacing-r1). Only a phrase with a word longer than a line (`fitChars`
 * when the caller knows its width, else LABEL_LONG_WORD) shrinks, and only as far as that word needs.
 */
export function labelFit(text: string, fontScale: number, base = 1, large = 2, fitChars?: number): LabelFit {
  if (!isLargeText(fontScale)) return { numberOfLines: base };
  const words = text.trim().split(/\s+/);
  if (words.length <= 1) return { numberOfLines: 1, adjustsFontSizeToFit: true, minimumFontScale: LABEL_MIN_FONT_SCALE };
  const lines = Math.max(base, large);
  const longest = Math.max(...words.map((w) => w.replace(/[^\p{L}\p{N}]/gu, '').length));
  const limit = fitChars !== undefined && fitChars > 0 ? fitChars + 1 : LABEL_LONG_WORD;
  if (longest < limit) return { numberOfLines: lines };
  // Shrink only as far as the long word needs; the rest of the phrase then ellipsizes at that size.
  const minimumFontScale = fitChars ? Math.min(1, Math.max(LABEL_MIN_FONT_SCALE, Math.floor((fitChars / longest) * 100) / 100)) : LABEL_MIN_FONT_SCALE;
  return { numberOfLines: lines, adjustsFontSizeToFit: true, minimumFontScale };
}

/** Rough characters of `fontSize` text that fit `width` at `fontScale` (DM Sans Medium measures ~0.66 em per letter in long words: "Oppenheimer" did not fit 148 dp at 22.4 pt). */
export function charsThatFit(width: number, fontSize: number, fontScale: number): number {
  const scale = Number.isFinite(fontScale) && fontScale > 0 ? fontScale : 1;
  return Math.max(1, Math.floor(width / (fontSize * scale * 0.66)));
}
/**
 * Height a card caption (CardCaption: title + subtitle under artwork) needs at `fontScale`, derived from the caption
 * roles: Android scales line heights with the font scale, the fixed gaps do not. Both lines may wrap to two at large
 * text. One extra point absorbs pixel rounding so descenders never clip.
 */
export function cardCaptionHeight(fontScale: number): number {
  const scale = Number.isFinite(fontScale) && fontScale > 0 ? fontScale : 1;
  const lines = isLargeText(scale) ? 2 : 1;
  const text = (typography.rowTitle.lineHeight + typography.rowSubtitle.lineHeight) * scale * lines;
  return Math.ceil(spacing.captionTop + spacing.textPair + text) + 1;
}
