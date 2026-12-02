import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { notify } from '@/features/actions/notify';
import { player } from '@/player';
import { haptics } from '@/ui/haptics';
import { Icon } from '@/ui/icons';
import { colors } from '@/ui/tokens';

const COMMIT_DISTANCE = 64;
const MAX_REVEAL = 84;

function queueSong(id: string, next: boolean) {
  if (next) player.playNext([id]);
  else player.addToQueue([id]);
  haptics.selection();
  notify(next ? 'Playing next' : 'Added to queue');
}

export function SearchSongSwipe({ id, children }: { id: string; children: ReactNode }) {
  const offset = useSharedValue(0);
  const pan = Gesture.Pan()
    .activeOffsetX([-16, 16])
    .failOffsetY([-10, 10])
    .onUpdate(({ translationX }) => {
      offset.set(Math.max(-MAX_REVEAL, Math.min(MAX_REVEAL, translationX)));
    })
    .onEnd(({ translationX }, success) => {
      if (success && Math.abs(translationX) >= COMMIT_DISTANCE) {
        scheduleOnRN(queueSong, id, translationX > 0);
      }
    })
    .onFinalize(() => {
      offset.set(withTiming(0, { duration: 160 }));
    });

  const row = useAnimatedStyle(() => ({ transform: [{ translateX: offset.value }] }));
  const next = useAnimatedStyle(() => {
    const reveal = Math.max(0, offset.value);
    return { transform: [{ translateX: (reveal - MAX_REVEAL) / 2 }], opacity: Math.min(1, reveal / COMMIT_DISTANCE) };
  });
  const append = useAnimatedStyle(() => {
    const reveal = Math.max(0, -offset.value);
    return { transform: [{ translateX: (MAX_REVEAL - reveal) / 2 }], opacity: Math.min(1, reveal / COMMIT_DISTANCE) };
  });

  return (
    <View style={styles.clip}>
      <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={StyleSheet.absoluteFill}>
        <Animated.View style={[styles.action, styles.left, next]}>
          <Icon name="playNext" size={22} color={colors.text} />
        </Animated.View>
        <Animated.View style={[styles.action, styles.right, append]}>
          <Icon name="addToQueue" size={22} color={colors.text} />
        </Animated.View>
      </View>
      <GestureDetector gesture={pan} touchAction="pan-y">
        <Animated.View style={row}>{children}</Animated.View>
      </GestureDetector>
    </View>
  );
}

const styles = StyleSheet.create({
  clip: { overflow: 'hidden' },
  action: { position: 'absolute', width: MAX_REVEAL, top: 0, bottom: 0, alignItems: 'center', justifyContent: 'center' },
  left: { left: 0 },
  right: { right: 0 },
});
