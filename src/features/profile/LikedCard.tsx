import { useThemedStyles, useThemeGradients } from '@/ui/theme';
import { LinearGradient } from 'expo-linear-gradient';
import { memo } from 'react';
import { StyleSheet, View } from 'react-native';

import { formatNumber } from '@/lib/format';
import { AppText, useTitleLines } from '@/ui/components/AppText';
import { LikedCover } from '@/ui/components/LikedCover';
import { Touchable } from '@/ui/components/Touchable';
import { hitSlopFor } from '@/ui/hitSlop';
import { Icon } from '@/ui/icons';
import { radii, spacing } from '@/ui/tokens';

// Card: 58 pt heart tile inset `md` on every side (82 pt tall), title/count at the shared pair gap, round play 30.
const TILE = 58;
const PLAY = 30;
const A11Y_ACTIONS = [{ name: 'activate' }, { name: 'play', label: 'Play Liked Songs' }] as const;

interface LikedCardProps {
  count: number;
  onPress(): void;
  /** Omitted when there is nothing to play (the card then shows `emptyHint`). */
  onPlay?: () => void;
  emptyHint?: string;
}

/** Profile "Liked songs" card: silver heart cover, title + count, and a round play button. */
export const LikedCard = memo(function LikedCard({ count, onPress, onPlay, emptyHint }: LikedCardProps) {
  const themedStyles = useThemedStyles(styles);
  const gradients = useThemeGradients();
  const lines = useTitleLines();
  const countText = count === 0 && emptyHint ? emptyHint : formatNumber(count);
  return (
    <Touchable
      feedback="scale"
      onPress={onPress}
      accessibilityLabel={`Liked Songs, ${countText} ${count === 1 ? 'song' : 'songs'}`}
      // The card is one accessible element, so the nested play button is offered as an action.
      accessibilityActions={onPlay ? A11Y_ACTIONS : undefined}
      onAccessibilityAction={(e) => {
        if (e.nativeEvent.actionName === 'play') onPlay?.();
        else if (e.nativeEvent.actionName === 'activate') onPress();
      }}
      style={themedStyles.card}
    >
      <LinearGradient
        colors={gradients.liked.colors}
        locations={[0, 0.5, 1]}
        start={{ x: 0, y: 0.5 }}
        end={{ x: 1, y: 0.5 }}
        style={StyleSheet.absoluteFill}
      />
      <LikedCover size={TILE} radius={radii.thumb} />
      <View style={themedStyles.text}>
        <AppText variant="cardTitle" numberOfLines={lines}>
          Liked Songs
        </AppText>
        <AppText variant="caption" numberOfLines={lines}>
          {countText}
        </AppText>
      </View>
      {onPlay ? (
        <Touchable onPress={onPlay} hitSlop={hitSlopFor(PLAY)} accessibilityLabel="Play Liked Songs" haptic="tap" style={themedStyles.play}>
          <Icon name="play" size={13} color="#FFFFFF" filled />
        </Touchable>
      ) : null}
    </Touchable>
  );
});

const styles = StyleSheet.create({
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: spacing.md,
    gap: spacing.rowLead,
    borderRadius: radii.card,
    overflow: 'hidden',
  },
  text: { flex: 1, minWidth: 0, gap: spacing.textPair },
  play: {
    width: PLAY,
    height: PLAY,
    borderRadius: PLAY / 2,
    backgroundColor: 'rgba(255,255,255,0.2)',
    alignItems: 'center',
    justifyContent: 'center',
    paddingLeft: 2,
  },
});
