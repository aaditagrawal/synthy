// GlowBackground renders these gradients with react-native-svg. The renderer scales the 402 pt coordinates by screen width.

export interface LinearStop {
  offset: number;
  color: string;
  opacity: number;
}

export interface GlowBlob {
  /** Centre in reference pt. `anchor: 'bottom'` measures cy from the bottom of an 874 pt screen. */
  cx: number;
  cy: number;
  /** Gaussian sigma (pt) along x / y. The gradient is drawn out to 3 sigma. */
  sx: number;
  sy: number;
  color: string;
  /** Peak opacity of `color` over the base. */
  alpha: number;
  anchor?: 'top' | 'bottom';
}

export interface GlowBand {
  /** Band height in reference pt (fades to the base by ~96 % of it). */
  height: number;
  /** Overall opacity of the colored band (1 = Home, ~0.55 = other screens). */
  opacity: number;
  horizontal: LinearStop[];
  verticalFade: LinearStop[];
}

export interface GlowSpec {
  base: string;
  band?: GlowBand;
  blobs: GlowBlob[];
}

export type GlowVariant = 'home' | 'soft' | 'auth' | 'player' | 'lyrics' | 'none';

const BASE = '#181818';
export const REFERENCE_HEIGHT = 874;

// Peak row of the Home glow at y = 121 pt.
const AURORA_COLORS = ['#5B2C46', '#6B3156', '#793968', '#82407C', '#85458D', '#7F4BA1', '#754DAE', '#684FB2', '#5A4CB3', '#4D48AC', '#42459F', '#363B89', '#2B3370'];
const AURORA_OFFSETS = [0.01, 0.08, 0.157, 0.236, 0.316, 0.415, 0.5, 0.58, 0.657, 0.736, 0.806, 0.896, 0.98];
// Amount of base color laid over the band, top to bottom (home.md §1.3 layer 2).
const FADE_ALPHA = [0.18, 0.05, 0, 0.07, 0.22, 0.41, 0.62, 0.8, 0.91, 0.97, 1];
const FADE_OFFSETS = [0, 0.1, 0.233, 0.306, 0.408, 0.508, 0.61, 0.712, 0.814, 0.915, 0.965];

function aurora(height: number, opacity: number): GlowBand {
  return {
    height,
    opacity,
    horizontal: AURORA_COLORS.map((color, i) => ({ offset: AURORA_OFFSETS[i], color, opacity: 1 })),
    verticalFade: FADE_ALPHA.map((a, i) => ({ offset: FADE_OFFSETS[i], color: BASE, opacity: a })),
  };
}

export const GLOWS: Record<GlowVariant, GlowSpec> = {
  home: { base: BASE, band: aurora(520, 1), blobs: [] },
  soft: { base: BASE, band: aurora(450, 0.55), blobs: [] },
  auth: {
    base: BASE,
    band: aurora(450, 0.55),
    blobs: [{ cx: 290, cy: 74, sx: 140, sy: 150, color: '#89479D', alpha: 0.3, anchor: 'bottom' }],
  },
  player: {
    base: BASE,
    blobs: [
      { cx: 20, cy: 60, sx: 90, sy: 120, color: '#DC3443', alpha: 0.3 },
      { cx: 93, cy: 73, sx: 132, sy: 132, color: '#6464FC', alpha: 0.4 },
      { cx: 375, cy: 187, sx: 124, sy: 138, color: '#A960D7', alpha: 0.25, anchor: 'bottom' },
    ],
  },
  lyrics: {
    base: '#333333',
    blobs: [
      { cx: 241, cy: 222, sx: 105, sy: 137, color: '#C74875', alpha: 0.25 },
      { cx: 382, cy: 248, sx: 115, sy: 143, color: '#5659DA', alpha: 0.3 },
    ],
  },
  none: { base: BASE, blobs: [] },
};

/** Radial stops approximating exp(-r^2 / 2 sigma^2) out to 3 sigma (offset 1 = 3 sigma). */
export function gaussianStops(color: string, alpha: number, count = 9): LinearStop[] {
  const out: LinearStop[] = [];
  for (let i = 0; i < count; i++) {
    const t = i / (count - 1);
    const opacity = t >= 1 ? 0 : alpha * Math.exp(-4.5 * t * t);
    out.push({ offset: round3(t), color, opacity: round3(opacity) });
  }
  return out;
}

/** Blob centre in a viewport of `height` reference pt (bottom-anchored blobs follow the bottom edge). */
export function blobCenterY(blob: GlowBlob, height: number): number {
  return blob.anchor === 'bottom' ? height - blob.cy : blob.cy;
}

/** Height of the drawing in reference pt for a screen of the given size (uniform scale by width). */
export function referenceHeightFor(width: number, height: number, referenceWidth = 402): number {
  if (width <= 0 || height <= 0) return REFERENCE_HEIGHT;
  return Math.round((height * referenceWidth) / width);
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}
