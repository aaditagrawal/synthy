import type { ReactNode } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import Animated, { useReducedMotion } from 'react-native-reanimated';

import { spacing } from '../tokens';

/** Keep the label's footprint while the action is pending, including at large text sizes. */
export function ButtonContent({ busy, color, children }: { busy: boolean; color: string; children: ReactNode }) {
  const reduced = useReducedMotion();
  return (
    <View pointerEvents="none" style={styles.frame}>
      <Animated.View style={[styles.row, {
        opacity: busy ? 0 : 1,
        transform: [{ translateY: busy && !reduced ? -3 : 0 }],
        transitionProperty: ['opacity', 'transform'], transitionDuration: reduced ? 0 : 110,
        transitionTimingFunction: 'ease-out',
      }]}>{children}</Animated.View>
      {busy && <View style={[StyleSheet.absoluteFill, styles.indicator]}><ActivityIndicator size="small" color={color} /></View>}
    </View>
  );
}

const styles = StyleSheet.create({
  frame: { alignSelf: 'stretch', flexShrink: 1, justifyContent: 'center' },
  row: { alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: spacing.iconLabel },
  indicator: { justifyContent: 'center', alignItems: 'center' },
});
