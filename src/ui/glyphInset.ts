// Pure helper: optical alignment of icon buttons to the screen gutter (ui-spacing-r1 rubric 1). A glyph's visible ink
// is inset from its square box, and the touch box is larger still; aligning the box to the gutter leaves the ink
// visibly short of it. These insets are measured from the 24-unit SVG paths in icons.tsx / lucide.

/** Left / right ink inset of a glyph in 24-unit viewBox coordinates (path extent, before the stroke). */
const INK = {
  more: { left: 3, right: 3, stroked: false }, // filled dots, cx 4.6 / 19.4, r 1.6
  chevronRight: { left: 9, right: 9, stroked: true }, // lucide "m9 18 6-6-6-6"
  chevronLeft: { left: 9, right: 9, stroked: true }, // lucide "m15 18-6-6 6-6"
  close: { left: 6, right: 6, stroked: true }, // lucide X: 6..18
  check: { left: 4, right: 4, stroked: true }, // lucide check: x 4..20
  next: { left: 5, right: 5, stroked: true }, // lucide skip-forward: polygon x 5..15, bar x 19
} as const satisfies Record<string, { left: number; right: number; stroked: boolean }>;

export type AlignedGlyph = keyof typeof INK;

function isMeasured(glyph: string): glyph is AlignedGlyph {
  return Object.prototype.hasOwnProperty.call(INK, glyph);
}

/**
 * Visible ink inset (pt) of `glyph` drawn at `size` with `strokeWidth` (pt) from the side of its own square.
 * Unmeasured glyphs return 0 (their box edge is used), which is close for full-bleed icons.
 */
export function glyphInk(glyph: string, side: 'left' | 'right', size: number, strokeWidth = 0): number {
  if (!isMeasured(glyph)) return 0;
  const ink = INK[glyph];
  const inset = (ink[side] * size) / 24 - (ink.stroked ? strokeWidth / 2 : 0);
  return Math.max(0, Math.round(inset * 2) / 2);
}

/**
 * Negative margin (pt, returned as a positive number) that puts the ink edge of a glyph centred in a `box`-wide button
 * exactly on its container edge: use as `marginRight: -pull` (trailing) or `marginLeft: -pull` (leading).
 */
export function glyphPull(glyph: string, side: 'left' | 'right', box: number, size: number, strokeWidth = 0): number {
  return Math.max(0, (box - size) / 2) + glyphInk(glyph, side, size, strokeWidth);
}
