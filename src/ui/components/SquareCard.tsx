import { memo } from 'react';
import { StyleSheet, View, type AccessibilityActionEvent, type StyleProp, type ViewStyle } from 'react-native';

import { glyphPull } from '../glyphInset';
import { hitSlopFor } from '../hitSlop';
import { Icon, type IconName } from '../icons';
import { colors, metrics, radii, spacing } from '../tokens';
import { typography } from '../typography';
import { AppText } from './AppText';
import { CardCaption } from './CardCaption';
import { CoverArt } from './CoverArt';
import { Touchable } from './Touchable';

export interface SquareCardProps {
  title: string;
  /** "12 songs", "Album · 2016" ... */
  subtitle?: string;
  coverUri?: string | null;
  coverCacheKey?: string | null;
  coverLocalUri?: string | null;
  recyclingKey?: string;
  width?: number;
  /** Image width / height (1 = square; Profile playlist cards are ~0.84). */
  aspect?: number;
  round?: boolean;
  fallbackIcon?: IconName;
  onPress?: () => void;
  onLongPress?: () => void;
  /** Shows the "..." button next to the title. */
  onMore?: () => void;
  /** Small badge text over the art corner (e.g. "Smart"). */
  badge?: string;
  style?: StyleProp<ViewStyle>;
}

const MORE_W = 28;
/** One title line tall, so the dots centre on the first caption line. */
const MORE_H = typography.rowTitle.lineHeight;
/** Puts the visible dots (not the box) on the artwork's right edge. */
const MORE_PULL = glyphPull('more', 'right', MORE_W, 22);
const MORE_SLOP = hitSlopFor(MORE_W, MORE_H);
const MORE_ACTIONS = [{ name: 'more', label: 'More options' }];

/** Artwork + title + subtitle card (playlists carousel, recently played, mixes, artists). */
function SquareCardImpl({
  title,
  subtitle,
  coverUri,
  coverCacheKey,
  coverLocalUri,
  recyclingKey,
  width = metrics.squareCard,
  aspect = 1,
  round = false,
  fallbackIcon = 'music',
  onPress,
  onLongPress,
  onMore,
  badge,
  style,
}: SquareCardProps) {
  const height = Math.round(width / aspect);
  return (
    <View style={[{ width }, style]}>
      <Touchable
        feedback="scale"
        onPress={onPress}
        onLongPress={onLongPress}
        delayLongPress={350}
        accessibilityLabel={[title, subtitle, badge].filter(Boolean).join(', ')}
        accessibilityActions={onMore ? MORE_ACTIONS : undefined}
        onAccessibilityAction={onMore ? (e: AccessibilityActionEvent) => e.nativeEvent.actionName === 'more' && onMore() : undefined}
      >
        <CoverArt uri={coverUri} cacheKey={coverCacheKey} localUri={coverLocalUri} width={width} height={height} radius={radii.card} round={round} recyclingKey={recyclingKey} fallbackIcon={fallbackIcon} />
        {badge ? (
          <View style={styles.badge}>
            <AppText variant="captionSmall" color={colors.text}>
              {badge}
            </AppText>
          </View>
        ) : null}
      </Touchable>
      <View style={[styles.captionRow, round && styles.centered]}>
        {/* The artwork button already speaks title and subtitle. */}
        <View style={styles.caption} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
          <CardCaption title={title} subtitle={subtitle} width={onMore ? width - MORE_W - spacing.xs + MORE_PULL : width} centered={round} />
        </View>
        {onMore ? (
          <Touchable onPress={onMore} hitSlop={MORE_SLOP} accessibilityLabel={`More options for ${title}`} style={styles.more}>
            <Icon name="more" size={22} color={colors.icon} />
          </Touchable>
        ) : null}
      </View>
    </View>
  );
}

export const SquareCard = memo(SquareCardImpl);

/** Playlist card used by the Profile "Playlists" carousel (portrait art, title, song count, "..."). */
export const PlaylistCard = memo(function PlaylistCard(props: SquareCardProps) {
  return <SquareCard aspect={0.84} width={136} fallbackIcon="queue" {...props} />;
});

const styles = StyleSheet.create({
  captionRow: { flexDirection: 'row', alignItems: 'flex-start', marginTop: spacing.captionTop, gap: spacing.xs },
  centered: { justifyContent: 'center' },
  caption: { flex: 1, minWidth: 0 },
  more: { width: MORE_W, height: MORE_H, alignItems: 'center', justifyContent: 'center', marginRight: -MORE_PULL },
  badge: {
    position: 'absolute',
    top: spacing.sm,
    left: spacing.sm,
    paddingHorizontal: 6,
    paddingVertical: spacing.xxs,
    borderRadius: radii.xs,
    backgroundColor: 'rgba(0,0,0,0.55)',
  },
});
