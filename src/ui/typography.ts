// DM Sans text roles preserve the Synthy type hierarchy. This module can run outside React Native.

import { colors } from './tokens';

/** Font family names embedded by the expo-font config plugin (and loaded with the same keys on web). */
export const fonts = {
  light: process.env.EXPO_OS === 'ios' ? 'DMSans-Light' : 'DMSans_300Light',
  regular: process.env.EXPO_OS === 'ios' ? 'DMSans-Regular' : 'DMSans_400Regular',
  medium: process.env.EXPO_OS === 'ios' ? 'DMSans-Medium' : 'DMSans_500Medium',
  semibold: process.env.EXPO_OS === 'ios' ? 'DMSans-SemiBold' : 'DMSans_600SemiBold',
  bold: process.env.EXPO_OS === 'ios' ? 'DMSans-Bold' : 'DMSans_700Bold',
} as const;

export type FontFamily = (typeof fonts)[keyof typeof fonts];

export interface TypeStyle {
  fontFamily: FontFamily;
  fontSize: number;
  lineHeight: number;
  letterSpacing?: number;
  color: string;
  fontVariant?: ('tabular-nums')[];
  /** Android only: drop the extra font padding so raw `Text` spreading a role measures like AppText. */
  includeFontPadding?: boolean;
}

/** Android adds top/bottom font padding unless disabled; every role disables it so line boxes equal lineHeight. */
const ANDROID_TEXT = process.env.EXPO_OS === 'android' ? { includeFontPadding: false } : null;

function role(fontFamily: FontFamily, fontSize: number, color: string, extra?: Partial<TypeStyle>): TypeStyle {
  // 1.25 x size. DM Sans ascent 0.992 + descent 0.310 em (1.302 em box): Android keeps the descent and trims the
  // ascent, which leaves the cap-height centre within 0.04 em of the line-box centre, so text centres optically
  // against artwork and icons without per-component nudges. Larger explicit line heights stay within 1.2-1.35 x.
  return { fontFamily, fontSize, lineHeight: Math.round(fontSize * 1.25), color, ...ANDROID_TEXT, ...extra };
}

export const typography = {
  /** "Welcome back!", "Good music brighter days." */
  display: role(fonts.semibold, 32, colors.text, { lineHeight: 38, letterSpacing: -0.3 }),
  /** "Favorites", "Search", "Profile" */
  screenTitle: role(fonts.semibold, 28, colors.text, { lineHeight: 34, letterSpacing: -0.7 }),
  /** "Hello, Abby" */
  greeting: role(fonts.semibold, 19, colors.text),
  /** "Trending now", "Recently played", "Your favorites", "Up Next" */
  sectionTitle: role(fonts.semibold, 18, colors.textPrimary, { lineHeight: 24, letterSpacing: -0.2 }),
  /** Sheet titles ("Up Next", "Lyrics") in full white. */
  sheetTitle: role(fonts.semibold, 16, colors.text),
  /** "See all", "Clear all" */
  seeAll: role(fonts.regular, 13.5, colors.textSecondary),
  /** "See all" inside sheets / "Recently added" sort label */
  seeAllSmall: role(fonts.regular, 12, colors.textSecondary),
  /** Now Playing song title */
  playerTitle: role(fonts.medium, 20, colors.text),
  /** Now Playing artists */
  playerArtist: role(fonts.regular, 16, colors.textTertiary),
  /** "Now Playing" header */
  headerTitle: role(fonts.medium, 13, 'rgba(255,255,255,0.86)'),
  /** "Playing from Starboy" */
  headerSubtitle: role(fonts.regular, 13, colors.textTertiary),
  /** "Liked Songs" card title */
  cardTitle: role(fonts.medium, 16, colors.text),
  /** Song / artist row title */
  rowTitle: role(fonts.medium, 14, colors.textPrimary),
  /** Action-sheet rows and callout card titles (one step above a list row). */
  rowTitleLarge: role(fonts.medium, 15, colors.textPrimary),
  /** Song row subtitle (artists) */
  rowSubtitle: role(fonts.regular, 13, colors.textTertiary),
  /** Duration / meta at the end of a row */
  rowMeta: role(fonts.regular, 13, colors.textTertiary, { fontVariant: ['tabular-nums'] }),
  /** Chip labels */
  chip: role(fonts.medium, 13, colors.text),
  /** Pill button labels */
  button: role(fonts.medium, 14, colors.text),
  /** Text field input + placeholder */
  field: role(fonts.regular, 14, colors.text),
  /** "Artists, songs, albums..." */
  search: role(fonts.regular, 14, colors.text),
  body: role(fonts.regular, 14, colors.textSecondary, { lineHeight: 20 }),
  /** "Discover. Listen. Feel" */
  tagline: role(fonts.regular, 16, colors.textTertiary),
  caption: role(fonts.regular, 13, colors.textTertiary),
  captionSmall: role(fonts.regular, 12, colors.textTertiary),
  /** Seek times "1:24" / "3:50" */
  time: role(fonts.regular, 11, colors.textTertiary, { fontVariant: ['tabular-nums'] }),
  /** Genre tile label ("Pop") */
  tileLabel: role(fonts.semibold, 14, colors.text),
  /** "Lyrics ^" toggle on Now Playing */
  toggle: role(fonts.medium, 13, colors.textSecondary),
  /** Dock tab labels under the icons. */
  tabLabel: role(fonts.regular, 10, colors.iconMuted, { lineHeight: 13 }),
  /** Mini player */
  miniTitle: role(fonts.semibold, 15, colors.text),
  miniArtist: role(fonts.regular, 13, 'rgba(255,255,255,0.55)'),
  /** Profile stats ("342" / "Liked Songs") */
  statValue: role(fonts.semibold, 20, colors.text, { lineHeight: 26 }),
  statLabel: role(fonts.regular, 12, colors.textSecondary),
  /** Lyrics lines (current = white, others dimmed by the screen) */
  lyric: role(fonts.semibold, 17, colors.text, { lineHeight: 23 }),
  /** Explicit badge glyph */
  badge: role(fonts.bold, 8.5, colors.explicitFg, { lineHeight: 10 }),
  /** Avatar initials */
  initials: role(fonts.semibold, 16, colors.text),
  /** Toasts */
  toast: role(fonts.medium, 14, colors.text, { lineHeight: 19 }),
  /** Empty state */
  emptyTitle: role(fonts.semibold, 17, colors.text),
  emptyBody: role(fonts.regular, 14, colors.textTertiary, { lineHeight: 20 }),
  link: role(fonts.regular, 13, colors.link),
} as const satisfies Record<string, TypeStyle>;

export type TypographyRole = keyof typeof typography;
