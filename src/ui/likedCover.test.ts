import { describe, expect, test } from 'bun:test';

import { LIKED_HEART_PATH, likedCoverSvg, likedGlyphSvg, likedGrooveOffsets } from './likedCover';

describe('Liked Songs cover', () => {
  test('groove detail steps down with size so small tiles stay crisp', () => {
    expect(likedGrooveOffsets(300)).toEqual([9, 15]);
    expect(likedGrooveOffsets(96)).toEqual([9, 15]);
    expect(likedGrooveOffsets(58)).toEqual([11]);
    expect(likedGrooveOffsets(48)).toEqual([11]);
    expect(likedGrooveOffsets(32)).toEqual([]);
  });

  test('every groove stays inside the heart (inset less than half its narrowest lobe)', () => {
    for (const d of likedGrooveOffsets(300)) expect(d * 2 + 2).toBeLessThan(40);
  });

  test('standalone SVG draws the heart, scales the radius and only adds the hairline when rounded', () => {
    const svg = likedCoverSvg(200, 24);
    expect(svg).toContain(LIKED_HEART_PATH);
    expect(svg).toContain('rx="12"');
    expect(svg.match(/stroke-opacity="0.09"/g)).toHaveLength(1);
    expect(likedCoverSvg(200, 0)).not.toContain('stroke-opacity="0.09"');
  });

  test('monochrome glyph is pure black and white (alpha comes from luminance)', () => {
    const colors = new Set(likedGlyphSvg(192).match(/#[0-9A-Fa-f]{3,6}/g));
    expect([...colors].sort()).toEqual(['#000', '#FFF']);
  });
});
