// Single-line text that scrolls when it does not fit (prior-art f.1 "Scroll title and artist").
// Scrolls only while `active` (playing). Paused shows the start, ellipsized. With reduced motion
// or large OS text the text never moves and wraps to two lines so long names stay readable (W25).

import { memo, useEffect, useState } from 'react';
import { StyleSheet, Text, useWindowDimensions, View, type LayoutChangeEvent, type StyleProp, type TextStyle } from 'react-native';
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withTiming,
} from 'react-native-reanimated';

import { isLargeText } from '@/ui/textScale';

const GAP = 40;
const SPEED_PT_PER_S = 32;
const PAUSE_MS = 1800;

export interface MarqueeProps {
  text: string;
  style: StyleProp<TextStyle>;
  active: boolean;
  accessibilityLabel?: string;
}

function MarqueeImpl({ text, style, active, accessibilityLabel }: MarqueeProps) {
  const { fontScale } = useWindowDimensions();
  const motionOff = useReducedMotion() || isLargeText(fontScale);
  const [boxW, setBoxW] = useState(0);
  const [textW, setTextW] = useState(0);
  const x = useSharedValue(0);
  const overflow = boxW > 0 && textW > boxW + 1;
  const scrolling = overflow && active && !motionOff;

  useEffect(() => {
    cancelAnimation(x);
    x.value = 0;
    if (!scrolling) return;
    const distance = textW + GAP;
    x.value = withRepeat(
      withSequence(
        withDelay(PAUSE_MS, withTiming(-distance, { duration: (distance / SPEED_PT_PER_S) * 1000, easing: Easing.linear })),
        withTiming(0, { duration: 0 }),
      ),
      -1,
      false,
    );
    return () => cancelAnimation(x);
  }, [scrolling, textW, text, x]);

  const animated = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }] }));

  const onBox = (e: LayoutChangeEvent) => setBoxW(Math.round(e.nativeEvent.layout.width));
  const onMeasure = (e: LayoutChangeEvent) => setTextW(Math.ceil(e.nativeEvent.layout.width));

  if (motionOff) {
    return (
      <Text style={style} numberOfLines={2} accessibilityLabel={accessibilityLabel}>
        {text}
      </Text>
    );
  }

  return (
    <View style={styles.box} onLayout={onBox} accessible accessibilityRole="text" accessibilityLabel={accessibilityLabel ?? text}>
      {/* Off-screen measurer: unconstrained width. */}
      <View style={styles.measure} pointerEvents="none" importantForAccessibility="no-hide-descendants">
        <Text style={style} numberOfLines={1} onLayout={onMeasure}>
          {text}
        </Text>
      </View>
      {scrolling ? (
        <Animated.View style={[styles.row, animated]}>
          <Text style={style} numberOfLines={1}>
            {text}
          </Text>
          <View style={{ width: GAP }} />
          <Text style={style} numberOfLines={1}>
            {text}
          </Text>
        </Animated.View>
      ) : (
        <Text style={style} numberOfLines={1}>
          {text}
        </Text>
      )}
    </View>
  );
}

export const Marquee = memo(MarqueeImpl);

const styles = StyleSheet.create({
  box: { overflow: 'hidden', alignSelf: 'stretch' },
  row: { flexDirection: 'row', width: 10_000 },
  measure: { position: 'absolute', opacity: 0, left: 0, top: 0, width: 10_000, flexDirection: 'row' },
});
