// Shimmer-free loading placeholders: flat surface blocks shaped like the real rows and cards, so first paint has the
// final layout and nothing animates per frame. Wrap a group in SkeletonGroup to announce "Loading" once.

import { memo } from 'react';
import { StyleSheet, View, type DimensionValue, type StyleProp, type ViewStyle } from 'react-native';

import { colors, metrics, radii, spacing } from '../tokens';
import { typography } from '../typography';
import type { SongRowSize } from './SongRow';

export interface SkeletonProps {
  width?: DimensionValue;
  height?: number;
  radius?: number;
  round?: boolean;
  style?: StyleProp<ViewStyle>;
}

/** One placeholder block. */
export const Skeleton = memo(function Skeleton({ width = '100%', height = 12, radius = radii.xs, round = false, style }: SkeletonProps) {
  return (
    <View
      style={[styles.block, { width, height, borderRadius: round ? height / 2 : radius }, style]}
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
    />
  );
});

export interface SkeletonGroupProps {
  children?: React.ReactNode;
  /** Spoken once for the whole group. */
  label?: string;
  style?: StyleProp<ViewStyle>;
}

export const SkeletonGroup = memo(function SkeletonGroup({ children, label = 'Loading', style }: SkeletonGroupProps) {
  return (
    <View style={style} accessible accessibilityRole="progressbar" accessibilityLabel={label} accessibilityState={{ busy: true }}>
      {children}
    </View>
  );
});

/** A text bar centred in the line box of the role it stands in for, so placeholder and text stack identically. */
function SkeletonLine({ width, lineHeight, bar, centered = false }: { width: DimensionValue; lineHeight: number; bar: number; centered?: boolean }) {
  return (
    <View style={{ height: lineHeight, justifyContent: 'center', alignItems: centered ? 'center' : 'flex-start' }}>
      <Skeleton width={width} height={bar} />
    </View>
  );
}

const TITLE_LINE = typography.rowTitle.lineHeight;
const SUBTITLE_LINE = typography.rowSubtitle.lineHeight;

/** Matches SongRow geometry (thumb, title line, subtitle line). */
export const SkeletonSongRow = memo(function SkeletonSongRow({ size = 'large', style }: { size?: SongRowSize; style?: StyleProp<ViewStyle> }) {
  const thumb = metrics.songThumb[size];
  return (
    <View style={[styles.row, { minHeight: metrics.songRowHeight[size] }, style]}>
      <Skeleton width={thumb} height={thumb} radius={radii.thumb} />
      <View style={styles.lines}>
        <SkeletonLine width="62%" lineHeight={TITLE_LINE} bar={11} />
        <SkeletonLine width="38%" lineHeight={SUBTITLE_LINE} bar={10} />
      </View>
    </View>
  );
});

/** Matches AlbumCard / SquareCard art (optionally with a caption). */
export const SkeletonCard = memo(function SkeletonCard({
  width = metrics.albumCard.width,
  height = metrics.albumCard.height,
  caption = false,
  round = false,
  style,
}: {
  width?: number;
  height?: number;
  caption?: boolean;
  round?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <View style={[{ width }, style]}>
      <Skeleton width={width} height={height} radius={round ? height / 2 : radii.card} />
      {caption ? (
        <View style={styles.caption}>
          <SkeletonLine width="70%" lineHeight={TITLE_LINE} bar={11} centered={round} />
          <SkeletonLine width="45%" lineHeight={SUBTITLE_LINE} bar={10} centered={round} />
        </View>
      ) : null}
    </View>
  );
});

/** `count` song-row placeholders inside a SkeletonGroup. */
export const SkeletonList = memo(function SkeletonList({ count = 6, size = 'large', style }: { count?: number; size?: SongRowSize; style?: StyleProp<ViewStyle> }) {
  return (
    <SkeletonGroup style={style}>
      {Array.from({ length: count }, (_, i) => (
        <SkeletonSongRow key={i} size={size} />
      ))}
    </SkeletonGroup>
  );
});

const styles = StyleSheet.create({
  block: { backgroundColor: colors.surface },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.rowLead, paddingVertical: spacing.rowPadding },
  lines: { flex: 1, gap: spacing.textPair },
  caption: { marginTop: spacing.captionTop, gap: spacing.textPair },
});
