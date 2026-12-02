// Measured geometry and colours for the Now Playing, Up Next and Lyrics surfaces
// (Behance board1 slice 03 + board3 slices 00/01, 402 pt reference width). Pure data; shared
// colours and fonts come from the design system (src/ui/tokens, src/ui/typography).

import { colors, gradients, metrics, spacing } from '@/ui/tokens';
import { isLargeText } from '@/ui/textScale';
import { fonts } from '@/ui/typography';

export const REF_WIDTH = 402;

/** Proportional size helper for this screen family (never upscales beyond the reference). */
export const scaleFor = (windowWidth: number) => (pt: number) => Math.round(pt * Math.min(1.1, windowWidth / REF_WIDTH) * 2) / 2;

export const NP = {
  /** Horizontal content inset of cover, title, slider and transport. */
  inset: 38,
  /**
   * iconCenter: chevron / kebab centre below the header top (they align with the "Now Playing" line). padX / padRight
   * put the chevron's and the kebab's visible ink on the 16 pt screen gutter (ui-spacing-r1 P7): the 22 pt chevron
   * ink starts 15.6 pt into its 44 pt box, the kebab dots end 20.2 pt before the box edge.
   */
  header: { height: 46, topGap: 6, iconSize: 22, sideHit: 44, iconCenter: 16.5, textTop: 6, padX: 0, kebabPull: 4 },
  /** Vertical rhythm (ui-spacing-r1): ≈20 pt between groups, the `textPair` gap inside the title/artist pair. */
  coverTop: spacing.md,
  coverRadius: 10,
  titleGap: spacing.lg,
  titleSize: 20,
  artistSize: 16,
  albumSize: 14,
  albumLine: 18,
  albumHit: 44,
  titleArtistGap: spacing.textPair,
  titleLine: 24,
  artistLine: 20,
  sliderGap: spacing.md,
  /** Touch row of the seek bar (track centred inside; the gesture adds 16 pt slop above and below). */
  sliderHeight: 12,
  trackHeight: 3,
  thumb: 12,
  timeSize: 11,
  /** Times hang 8 pt under the track and leave 14 pt before the transport (they label the track, not the buttons). */
  timeGap: 0,
  timeLine: 14,
  transportGap: spacing.md,
  playSize: 60,
  /** board1: skip glyphs ~17×19 pt, pause bars 18 pt tall, shuffle/repeat ~16 pt. */
  skipIcon: 26,
  playGlyph: 26,
  sideIcon: 20,
  transportSpacing: 64,
  secondaryGap: spacing.lg,
  secondaryHeight: 28,
  /** Gap between the secondary row and the Up Next sheet top. */
  sheetGap: spacing.lg,
  /** Smallest Up Next peek that still shows the header and one row. */
  minPeek: 132,
} as const;

export const UPNEXT = {
  /** margin + padX = NP.inset, so rows, "Up Next" and "See all" line up with the cover edges. */
  margin: 13,
  radius: 22,
  padX: 25,
  handleW: metrics.sheetHandle.width,
  handleH: metrics.sheetHandle.height,
  /** Shared sheet handle row (src/ui Sheet): 26 pt with 4 pt top padding. */
  handleRow: 26,
  /** Space under the "Up Next" title row before the first thumb (section header → content). */
  headerBottom: spacing.sectionContent,
  titleSize: 17,
  titleLine: 22,
  seeAllSize: 13,
  thumb: 56,
  thumbRadius: 6,
  rowGap: spacing.md,
  rowTitle: 15,
  rowSubtitle: 13,
  textGap: spacing.rowLead,
} as const;

export const LYRICS = {
  /** Sheet top below the safe-area top (board3: 92 pt on a 62 pt inset). */
  sheetTopGap: 30,
  radius: 24,
  padX: 16,
  titleSize: 18,
  lineSize: 22,
  lineHeight: 30,
  lineGap: 16,
  pillHeight: 55,
  pillMarginX: 16,
} as const;

export const PLAYER_COLORS = {
  base: '#1D1B1E',
  glowTopLeft: 'rgb(110, 58, 138)',
  glowTop: 'rgb(56, 52, 112)',
  glowBottomRight: 'rgb(78, 52, 108)',
  text: colors.text,
  textSecondary: colors.textSecondary,
  textTertiary: colors.textTertiary,
  icon: 'rgba(255, 255, 255, 0.92)',
  /** Output/quality speaker icon (board1 ≈ #C2C2C2). */
  iconSoft: 'rgba(255, 255, 255, 0.76)',
  iconMuted: 'rgba(255, 255, 255, 0.45)',
  accent: colors.accent,
  accentDeep: '#D6D6D6',
  playTop: gradients.play.colors[0],
  playBottom: gradients.play.colors[1],
  track: colors.track,
  /** Up Next at rest: translucent white over the glow (board1: #262626 over #181818). */
  sheet: 'rgba(255, 255, 255, 0.06)',
  /** Up Next expanded: opaque so the cover/controls never show through the list. */
  sheetExpanded: '#222222',
  sheetSolid: '#262626',
  sheetBorder: 'rgba(255, 255, 255, 0.06)',
  handle: colors.handle,
  lyricsSheet: colors.sheetLyrics,
  lyricsGlow: 'rgb(76, 76, 76)',
  lyricsGlowRight: 'rgb(56, 56, 56)',
  lyricsBackdrop: '#111111',
  lyricActive: '#FFFFFF',
  lyricDim: 'rgba(255, 255, 255, 0.48)',
  lyricsTitle: 'rgba(255, 255, 255, 0.76)',
  /** board3: an opaque #333 + 10 % white pill; lines scrolling under it are hidden, not seen through. */
  pill: '#494949',
  /** Lyrics sheet bottom (the glow fades to plain #333 there): the fade behind the Share pill ends here. */
  lyricsFadeFrom: 'rgba(51, 51, 51, 0)',
  lyricsFadeTo: '#333333',
  pillText: '#DCDCDC',
  danger: colors.danger,
} as const;

export const FONTS = fonts;

export const LYRIC_CAPTION_STYLE = {
  fontFamily: fonts.regular,
  fontSize: 12,
  color: 'rgba(255,255,255,0.45)',
  paddingHorizontal: LYRICS.padX,
  marginBottom: 8,
};

export interface NowPlayingLayout {
  /** Horizontal inset for title, slider, transport and secondary row. */
  inset: number;
  /** Cover edge (square); centred, narrower than width − 2·inset only on short windows or large text. */
  cover: number;
  /** y (from screen top) where the Up Next sheet rests. */
  sheetTop: number;
  /** Lines song metadata may use (2 once the OS text size is large, W25). */
  titleLines: number;
}

/** Up Next keeps at least its handle and "Up Next" header on screen, whatever the text size. */
export const UPNEXT_MIN_VISIBLE = 64;
/** Smallest cover once large text needs the room (normal text keeps 160). */
const MIN_COVER = 160;
const MIN_COVER_LARGE_TEXT = 112;

/**
 * Lays out the Now Playing column for a window. The cover keeps the reference proportion
 * (width − 2·inset) unless the window is too short to leave `minPeek` for Up Next.
 * Text rows are budgeted at the OS font scale (RN scales font size and line height), and with
 * large text the title, artist and album may wrap onto two lines, so the cover shrinks first and the
 * controls never slide under the sheet (W25).
 * Reference (402×874, top inset 62, scale 1): see the np-logic test for the current cover and sheet top.
 */
export function nowPlayingLayout(width: number, height: number, insetTop: number, fontScale = 1, metadataHeight?: number): NowPlayingLayout {
  const s = scaleFor(width);
  const fs = Number.isFinite(fontScale) && fontScale > 1 ? fontScale : 1;
  const large = isLargeText(fs);
  const titleLines = large ? 2 : 1;
  const line = (pt: number) => Math.ceil(pt * fs);
  const inset = s(NP.inset);
  const header = NP.header.topGap + Math.max(NP.header.height, line(NP.header.height)) + s(NP.coverTop);
  const meta = metadataHeight !== undefined && Number.isFinite(metadataHeight) && metadataHeight > 0
    ? metadataHeight
    : line(NP.titleLine) * titleLines + NP.titleArtistGap + line(NP.artistLine) * titleLines +
      NP.titleArtistGap + Math.max(NP.albumHit, line(NP.albumLine) * titleLines);
  const belowCover =
    s(NP.titleGap) + meta + s(NP.sliderGap) +
    NP.sliderHeight + NP.timeGap + line(NP.timeLine) + NP.transportGap + s(NP.playSize) + s(NP.secondaryGap) +
    Math.max(NP.secondaryHeight, line(20)) + s(NP.sheetGap);
  const ideal = width - inset * 2;
  const room = height - insetTop - header - belowCover - NP.minPeek;
  const cover = Math.max(Math.min(ideal, large ? MIN_COVER_LARGE_TEXT : MIN_COVER), Math.min(ideal, Math.floor(room)));
  const sheetTop = Math.min(insetTop + header + cover + belowCover, height - UPNEXT_MIN_VISIBLE);
  return { inset, cover, sheetTop, titleLines };
}
