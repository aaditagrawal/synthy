import { Text, StyleSheet } from 'react-native';

import { usePlayerStore } from '@/player';
import { useThemedStyles } from '@/ui/theme';
import { usePlaybackWait } from '@/ui/usePlaybackWait';

import { FONTS, NP, PLAYER_COLORS } from './look';

export function PlaybackWaitLabel({ live = false }: { live?: boolean }) {
  const styles = useThemedStyles(waitStyles);
  const waiting = usePlayerStore(s => s.playIntent && s.buffering && !s.isPlaying && !s.error);
  const showWait = usePlaybackWait(waiting);

  return (
    <Text
      style={styles.label}
      numberOfLines={1}
      accessibilityLiveRegion="polite"
    >
      {showWait ? (live ? 'Connecting…' : 'Buffering…') : null}
    </Text>
  );
}

const waitStyles = StyleSheet.create({
  label: {
    flexShrink: 1,
    textAlign: 'center',
    color: PLAYER_COLORS.textSecondary,
    fontFamily: FONTS.regular,
    fontSize: NP.timeSize,
    lineHeight: NP.timeLine,
  },
});
