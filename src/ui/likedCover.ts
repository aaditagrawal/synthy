// Liked Songs cover: a brushed-silver heart medallion on a graphite tile. The heart carries the
// same pair of engraved parallel grooves as the Synthy "S" app icon, and sits on a dark extruded
// edge like the icon's raised letter. Everything stays in the grayscale palette.
//
// Pure module (no react-native imports): the in-app <LikedCover> and the Android Auto drawable
// generator (scripts/build-liked-cover.ts) both draw from these numbers, so every surface matches.

/** Heart outline in its own 100 x 100 box (x 0..100, y 8..92). */
export const LIKED_HEART_PATH =
  'M50 92C46.5 92 43.5 90.3 40.6 87.6L12.5 60.8C4.8 53.4 0 46 0 35.5C0 19.6 12.3 8 27.2 8C36.3 8 44 12.6 50 20.4C56 12.6 63.7 8 72.8 8C87.7 8 100 19.6 100 35.5C100 46 95.2 53.4 87.5 60.8L59.4 87.6C56.5 90.3 53.5 92 50 92Z';

/** Heart placement inside the 100 x 100 tile (half the tile wide, optically centred). */
export const LIKED_HEART_TRANSFORM = { x: 25, y: 24.5, scale: 0.5 } as const;

/** Extruded edge: the dark copy of the heart sits this far below the face (heart units). */
export const LIKED_EDGE_OFFSET = 6;

/** Engraved groove line width (heart units). */
export const LIKED_GROOVE_WIDTH = 2;

export const likedCoverColors = {
  /** Tile: lit from the top left like the dock glass, falling to the charcoal base. */
  tile: [
    { offset: 0, color: '#3D3D3D' },
    { offset: 0.55, color: '#252525' },
    { offset: 1, color: '#171717' },
  ],
  /** Soft graphite glow behind the heart. */
  glow: '#FFFFFF',
  glowOpacity: 0.1,
  /** Brushed silver face (same family as the silver play button). */
  metal: [
    { offset: 0, color: '#FFFFFF' },
    { offset: 0.4, color: '#E2E2E2' },
    { offset: 0.75, color: '#B9B9B9' },
    { offset: 1, color: '#9A9A9A' },
  ],
  /** Extruded edge under the face. */
  edge: [
    { offset: 0, color: '#6A6A6A' },
    { offset: 1, color: '#202020' },
  ],
  groove: '#6E6E6E',
  grooveOpacity: 0.75,
  /** 1 pt inner hairline, like the dock border. */
  hairline: '#FFFFFF',
  hairlineOpacity: 0.09,
} as const;

/**
 * Inset distances (heart units) of the engraved grooves for a tile `size` pt wide. Two grooves read
 * from a hero header down to ~96 pt, one on list tiles, and none on tiny tiles where they would blur.
 */
export function likedGrooveOffsets(size: number): readonly number[] {
  if (size >= 96) return [9, 15];
  if (size >= 48) return [11];
  return [];
}

function stops(list: readonly { offset: number; color: string }[]): string {
  return list.map((s) => `<stop offset="${s.offset}" stop-color="${s.color}"/>`).join('');
}

/**
 * Standalone SVG markup of the cover at `size` px with corner `radius` px. Used to rasterize the
 * Android Auto tile; the app renders the same layers with react-native-svg.
 */
export function likedCoverSvg(size: number, radius = 0, grooveSize = size): string {
  const c = likedCoverColors;
  const r = (radius * 100) / size;
  const t = LIKED_HEART_TRANSFORM;
  const grooves = [...likedGrooveOffsets(grooveSize)]
    .reverse()
    .map(
      (d) =>
        `<path d="${LIKED_HEART_PATH}" fill="none" stroke="${c.groove}" stroke-opacity="${c.grooveOpacity}" stroke-width="${2 * d + LIKED_GROOVE_WIDTH}"/>` +
        `<path d="${LIKED_HEART_PATH}" fill="none" stroke="url(#m)" stroke-width="${2 * d}"/>`,
    )
    .join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 100 100">
<defs>
<linearGradient id="b" x1="0" y1="0" x2="1" y2="1">${stops(c.tile)}</linearGradient>
<radialGradient id="g" cx="0.5" cy="0.47" r="0.5"><stop offset="0" stop-color="${c.glow}" stop-opacity="${c.glowOpacity}"/><stop offset="1" stop-color="${c.glow}" stop-opacity="0"/></radialGradient>
<linearGradient id="m" gradientUnits="userSpaceOnUse" x1="0" y1="8" x2="100" y2="92">${stops(c.metal)}</linearGradient>
<linearGradient id="s" gradientUnits="userSpaceOnUse" x1="0" y1="8" x2="0" y2="100">${stops(c.edge)}</linearGradient>
<clipPath id="k"><path d="${LIKED_HEART_PATH}"/></clipPath>
</defs>
<rect width="100" height="100" rx="${r}" fill="url(#b)"/>
<rect width="100" height="100" rx="${r}" fill="url(#g)"/>
<g transform="translate(${t.x} ${t.y}) scale(${t.scale})">
<path d="${LIKED_HEART_PATH}" fill="url(#s)" transform="translate(0 ${LIKED_EDGE_OFFSET})"/>
<path d="${LIKED_HEART_PATH}" fill="url(#m)"/>
<g clip-path="url(#k)">${grooves}</g>
</g>
${radius > 0 ? `<rect x="0.5" y="0.5" width="99" height="99" rx="${Math.max(0, r - 0.5)}" fill="none" stroke="${c.hairline}" stroke-opacity="${c.hairlineOpacity}" stroke-width="${100 / size}"/>` : ''}
</svg>`;
}

/**
 * White-on-black glyph of the same heart and groove for monochrome surfaces (the Android Auto
 * Liked tab, which the car host requires to be a single-colour icon). The generator turns
 * luminance into alpha, so the groove becomes a transparent cut through a white heart.
 */
export function likedGlyphSvg(size: number, grooveInset = 12, grooveWidth = 4.5): string {
  const scale = 0.84;
  const x = 50 - 50 * scale;
  const y = 50 - 50 * scale;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 100 100">
<defs><clipPath id="k"><path d="${LIKED_HEART_PATH}"/></clipPath></defs>
<rect width="100" height="100" fill="#000"/>
<g transform="translate(${x} ${y}) scale(${scale})">
<path d="${LIKED_HEART_PATH}" fill="#FFF"/>
<g clip-path="url(#k)">
<path d="${LIKED_HEART_PATH}" fill="none" stroke="#000" stroke-width="${2 * grooveInset + grooveWidth}"/>
<path d="${LIKED_HEART_PATH}" fill="none" stroke="#FFF" stroke-width="${2 * grooveInset}"/>
</g>
</g>
</svg>`;
}
