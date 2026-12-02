import { useThemedStyles, useThemeGradients } from '@/ui/theme';
import { LinearGradient } from 'expo-linear-gradient';
import { memo } from 'react';
import { StyleSheet, View, type AccessibilityActionEvent, type StyleProp, type ViewStyle } from 'react-native';

import { glyphPull } from '../glyphInset';
import { hitSlopFor } from '../hitSlop';
import { Icon } from '../icons';
import { colors, metrics, radii, spacing } from '../tokens';
import { AppText, useTitleLines } from './AppText';
import { LikedCover } from './LikedCover';
import { Touchable } from './Touchable';

export interface LikedSongsCardProps {
  /** Starred song count (confirmed); undefined while unknown, rendered as nothing rather than "0". */
  count?: number;
  title?: string;
  /**
   * 'chevron' = Favorites row (55 pt tile like a large SongRow, chevron right, no card).
   * 'play' = Profile / callout card (gradient card, 49 pt tile, round play button).
   */
  variant?: 'chevron' | 'play';
  onPress?: () => void;
  onPlay?: () => void;
  style?: StyleProp<ViewStyle>;
}

const PLAY_ACTIONS = [{ name: 'play', label: 'Play' }];
const CHEVRON_PULL = glyphPull('chevronRight', 'right', 18, 18, 1.6);

function formatCount(n: number): string {
  return n.toLocaleString();
}

/** "Liked Songs" entry: silver heart cover + title + count. */
function LikedSongsCardImpl({ count, title = 'Liked Songs', variant = 'chevron', onPress, onPlay, style }: LikedSongsCardProps) {
  const themedStyles = useThemedStyles(styles);
  const gradients = useThemeGradients();
  const tile = variant === 'play' ? 49 : metrics.likedTile;
  const countText = count === undefined ? '' : formatCount(count);
  const label = count === undefined ? title : `${title}, ${countText} ${count === 1 ? 'song' : 'songs'}`;
  const lines = useTitleLines();
  const body = (
    <>
      <LikedCover size={tile} radius={variant === 'play' ? radii.sm : radii.thumb} />
      <View style={themedStyles.text}>
        <AppText variant={variant === 'play' ? 'rowTitleLarge' : 'cardTitle'} color={variant === 'play' ? colors.text : undefined} numberOfLines={lines}>
          {title}
        </AppText>
        {countText ? (
          <AppText variant="rowSubtitle" numberOfLines={1}>
            {countText}
          </AppText>
        ) : null}
      </View>
      {variant === 'chevron' ? (
        <View style={themedStyles.chevron}>
          <Icon name="chevronRight" size={18} color={colors.iconTertiary} strokeWidth={1.6} />
        </View>
      ) : (
        <Touchable onPress={onPlay} hitSlop={hitSlopFor(24)} accessibilityLabel={`Play ${title}`} haptic="tap" style={themedStyles.play}>
          <Icon name="play" size={11} color="#FFFFFF" filled />
        </Touchable>
      )}
    </>
  );
  if (variant === 'play') {
    return (
      <Touchable
        feedback="scale"
        onPress={onPress}
        accessibilityLabel={label}
        accessibilityActions={onPlay ? PLAY_ACTIONS : undefined}
        onAccessibilityAction={onPlay ? (e: AccessibilityActionEvent) => e.nativeEvent.actionName === 'play' && onPlay() : undefined}
        style={[themedStyles.card, style]}
      >
        <LinearGradient
          colors={gradients.liked.colors}
          locations={[0, 0.5, 1]}
          start={{ x: 0, y: 0.5 }}
          end={{ x: 1, y: 0.5 }}
          style={StyleSheet.absoluteFill}
        />
        {body}
      </Touchable>
    );
  }
  return (
    <Touchable onPress={onPress} accessibilityLabel={label} style={[themedStyles.row, style]}>
      {body}
    </Touchable>
  );
}

export const LikedSongsCard = memo(LikedSongsCardImpl);

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.rowLead, minHeight: metrics.songRowHeight.large, paddingVertical: spacing.rowPadding },
  card: { flexDirection: 'row', alignItems: 'center', gap: spacing.rowLead, minHeight: 65, padding: spacing.sm, borderRadius: radii.tile, overflow: 'hidden' },
  text: { flex: 1, minWidth: 0, gap: spacing.textPair },
  chevron: { marginRight: -CHEVRON_PULL },
  play: { width: 24, height: 24, borderRadius: 12, backgroundColor: 'rgba(255,255,255,0.3)', alignItems: 'center', justifyContent: 'center', paddingLeft: 1.5 },
});
