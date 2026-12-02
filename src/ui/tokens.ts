// Synthy design tokens. Every value is measured from the Behance boards (design/reference/*.png)
// on a 402 x 874 pt iPhone 16 Pro screen.
// Pure module: no react-native imports, so it can be used from tests and non-UI code.

/** Brand palette (Typography & Color board). */
export const palette = {
  // Legacy token names retained for callers; the palette now uses purple and warm orange.
  pink: '#E8E8E8',
  magenta: '#535353',
  violet: '#353535',
  blue: '#BDBDBD',
  /** Liked Songs tile fill (flat, measured). */
  orchid: '#414141',
  /** Notification dot on the bell. */
  red: '#E5141B',
} as const;

export const colors = {
  /** Screen base under the glow (sampled flat everywhere below ~500 pt). */
  bg: '#111111',
  /** Deep surface for the live-activity style mini player and the dynamic-island look. */
  bgDeep: '#151515',
  /** Opaque placeholder behind artwork while it loads. */
  surface: '#232323',
  /** Slightly lighter opaque surface (skeletons, pressed rows). */
  surfaceRaised: '#2E2E2E',
  /** Floating tab bar pill (opaque reading of rgba(255,255,255,0.11) over bg). */
  tabBar: '#333333',
  /** Solid sheet body used for action sheets and generic bottom sheets. */
  sheet: '#232323',
  /** Lyrics sheet base (glows are drawn on top). */
  sheetLyrics: '#333333',
  /** Translucent fills measured over the glow. */
  fillSubtle: 'rgba(255,255,255,0.06)', // search field, inactive chips, up-next sheet glass
  fillChip: 'rgba(255,255,255,0.06)', // inactive chips: +7..12 levels over the glow (board1 Favorites)
  fillButton: 'rgba(255,255,255,0.12)', // ghost buttons, round bubble buttons, bell
  fillField: 'rgba(255,255,255,0.14)', // login text fields
  fillPressed: 'rgba(255,255,255,0.08)',
  hairline: 'rgba(255,255,255,0.12)', // "or" divider lines
  handle: 'rgba(255,255,255,0.26)', // sheet drag handle
  backdrop: 'rgba(0,0,0,0.55)',
  track: 'rgba(255,255,255,0.22)', // seek track
  seekFill: '#D6D6D6',
  trackDeep: '#2C2C2E', // progress track on the deep mini-player surface

  /** Text */
  text: '#FFFFFF',
  textPrimary: '#F2F2F2', // row titles
  textSection: 'rgba(255,255,255,0.80)', // section titles ("Trending now")
  textSecondary: 'rgba(255,255,255,0.66)', // "See all", placeholders, "Lyrics"
  textTertiary: 'rgba(255,255,255,0.58)', // subtitles, durations, counts
  textDisabled: 'rgba(255,255,255,0.28)',
  link: '#DCDCDC',
  danger: '#FF6B6B',
  success: '#5BD69A',

  /** Icons */
  icon: '#FFFFFF',
  iconMuted: '#8A8A8A', // inactive tab icons
  iconSecondary: 'rgba(255,255,255,0.66)', // field icons, chevrons
  iconTertiary: 'rgba(255,255,255,0.45)', // row "x", filter

  accent: palette.pink,
  explicitBg: '#7C7A7D',
  explicitFg: '#1C1B1E',

  ...palette,
} as const;

export type ColorToken = keyof typeof colors;

/** Gradient stops (expo-linear-gradient / react-native-svg). */
export const gradients = {
  /** Primary pill buttons ("Log In", "Continue with Apple"): horizontal, measured #D73EE3 -> #8D35E5. */
  button: { colors: [palette.magenta, palette.violet] as const, start: { x: 0, y: 0.5 }, end: { x: 1, y: 0.5 } },
  /** Play/pause circle on Now Playing: vertical pink -> deep magenta (#DD5CDB top, #92288D bottom). */
  play: { colors: [palette.pink, palette.orchid] as const, start: { x: 0.5, y: 0 }, end: { x: 0.5, y: 1 } },
  /** Full brand ribbon (palette board). */
  brand: { colors: [palette.pink, palette.magenta, palette.violet, palette.blue] as const, start: { x: 0, y: 0.5 }, end: { x: 1, y: 0.5 } },
  /** Avatar initials / onboarding accents. */
  avatar: { colors: [palette.pink, palette.violet, palette.blue] as const, start: { x: 0, y: 0 }, end: { x: 1, y: 1 } },
  /** Equalizer bars (live activity): hot pink -> lavender, left to right. */
  equalizer: ['#EE4FA6', '#E655B0', '#D561B8', '#C979BC', '#C49CD8', '#C6B4EE'] as const,
} as const;

/**
 * Spacing scale and layout roles in points. Base steps: 2 4 8 12 16 20 24 32.
 */
export const spacing = {
  xxs: 2,
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  xxl: 24,
  xxxl: 32,
  /** Screen gutter: left and right edge of all content, headers, rows, chips and the first carousel item. */
  margin: 16,
  /** Column gap of the board grid (two-column tiles). */
  gutter: 20,
  /** Gap between cards in a carousel or grid. */
  cardGap: 12,
  /** Space from the safe-area top (or a back-button header) to the first page element. */
  pageTop: 12,
  /** Page title (28 pt) to the first content below it. */
  titleGap: 16,
  /** Space above every section after the first (section to section). */
  sectionGap: 24,
  /** Section header to the section's first row or card (header-to-content). */
  sectionContent: 12,
  /** Vertical padding inside a list row; consecutive rows sit 2 x rowPadding apart. */
  rowPadding: 8,
  /** Leading artwork / icon to the text column inside a row. */
  rowLead: 12,
  /** Title to subtitle in every stacked text pair (rows, cards, headers, sheets, mini player). */
  textPair: 4,
  /** Artwork to its caption block (cards). */
  captionTop: 8,
  /** Leading glyph to its label inside buttons, chips and fields. */
  iconLabel: 8,
} as const;

export const DOCK_BORDER_WIDTH = 1;
export const MINI_PLAYER_INSET = spacing.md;
export const MINI_PLAYER_ART_SIZE = 44;
export const MINI_PLAYER_PROGRESS_HEIGHT = 2;
const dockRadius = 24;

export const radii = {
  xs: 4,
  sm: 6,
  thumb: 8, // song-row thumbnails (46-56 pt)
  tile: 10, // genre tiles
  card: 12, // trending / recently-played cards, Now Playing artwork
  lg: 16,
  sheet: 24,
  miniPlayer: 18,
  /** Bottom dock (mini player + tab bar). */
  dock: dockRadius,
  /** Mini-player artwork and the station tile that replaces it. */
  miniArt: dockRadius - MINI_PLAYER_INSET - DOCK_BORDER_WIDTH,
  pill: 999,
} as const;

/** Component metrics measured from the boards. */
export const metrics = {
  /** Minimum effective touch target (see hitSlop.ts MIN_TOUCH_TARGET). */
  hitSlop: 48,
  iconButton: 46, // bell / round bubbles
  avatarHeader: 46,
  chipHeight: 34,
  chipPaddingH: 16,
  fieldHeight: 48, // login fields
  searchFieldHeight: 44,
  buttonHeight: 48,
  albumCard: { width: 148, height: 148 },
  squareCard: 144,
  songThumb: { compact: 46, regular: 52, large: 55 },
  songRowHeight: { compact: 64, regular: 68, large: 72 },
  /** Liked Songs tile in lists: the large song-row thumb, so its title starts at the same x as the rows below. */
  likedTile: 55,
  genreTile: { height: 80 },
  playButton: 62,
  seek: { track: 3, thumb: 12, touch: 32 },
  sheetHandle: { width: 40, height: 4 },
  explicitBadge: 12,
} as const;

/**
 * Floating chrome. The tab bar pill bottom edge sits 5 pt above the home-indicator inset. Pill 270 x 64 pt with four
 * icon slots on a 61 pt pitch, centred (board1 Home: pill x 1191..1703 / y 2511..2633 px at 1.8905 px/pt).
 */
export const TAB_BAR_WIDTH = 344;
export const TAB_BAR_HEIGHT = 64;
export const TAB_BAR_BOTTOM_GAP = 5;
export const TAB_ICON_SLOT = 61;
export const MINI_PLAYER_HEIGHT = MINI_PLAYER_ART_SIZE + 2 * MINI_PLAYER_INSET + MINI_PLAYER_PROGRESS_HEIGHT;
export const MINI_PLAYER_GAP = 0;
/**
 * Bottom padding (excluding the safe-area inset) that scroll content needs so the last row clears the
 * MiniPlayer + FloatingTabBar stack. `Screen` adds `insets.bottom` on top of this.
 */
export const BOTTOM_CHROME_HEIGHT = TAB_BAR_HEIGHT + TAB_BAR_BOTTOM_GAP + MINI_PLAYER_HEIGHT + MINI_PLAYER_GAP + 16;
/** Bottom padding when only the tab bar is visible (nothing playing). */
export const BOTTOM_TAB_ONLY_HEIGHT = TAB_BAR_HEIGHT + TAB_BAR_BOTTOM_GAP + 16;

export const layout = {
  referenceWidth: 402,
  referenceHeight: 874,
  margin: spacing.margin,
  gutter: spacing.gutter,
} as const;

/** Proportional size helper for the few places the spec scales with the screen (never upscales). */
export function scaleFor(windowWidth: number): (pt: number) => number {
  const k = Math.min(1, windowWidth / layout.referenceWidth);
  return (pt: number) => Math.round(pt * k * 2) / 2;
}

/**
 * Width of a column in a `count`-column grid with `gap` between columns inside the screen margins. Floored to 0.1 pt,
 * not whole points: whole-point flooring left the last column up to 1.5 dp short of the right gutter on Android
 * widths like 411.4 dp, while 0.1 pt still keeps the row from exceeding its container and wrapping.
 */
export function columnWidth(windowWidth: number, count: number, gap: number = spacing.gutter, margin: number = spacing.margin): number {
  return Math.floor(((windowWidth - margin * 2 - gap * (count - 1)) / count) * 10) / 10;
}

export const shadows = {
  floating: {
    shadowColor: '#000',
    shadowOpacity: 0.35,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 8 },
    elevation: 12,
  },
  card: {
    shadowColor: '#000',
    shadowOpacity: 0.25,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
    elevation: 6,
  },
} as const;

export const motion = {
  /** expo-image fade-in for artwork. */
  imageTransitionMs: 150,
  pressScale: 0.97,
  spring: { damping: 26, stiffness: 260, mass: 1 },
  sheetSpring: { damping: 30, stiffness: 300, mass: 0.9 },
  toastMs: 220,
} as const;

/** Tint colors for genre tiles (artwork tinted with a color, label on top), picked by a stable hash of the name. */
export const genreTints = [
  '#262626', '#2B2B2B', '#303030', '#252525', '#2E2E2E', '#282828', '#333333', '#292929',
] as const;

/** Stable index into a list for a string (genre name, user name). */
export function stableIndex(key: string, modulo: number): number {
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % modulo + modulo) % modulo;
}
