// Single-line text that scrolls when it does not fit (long titles on Now Playing / mini player). Measures the text's
// natural width once, then loops a Reanimated CSS keyframe animation on the UI thread: rest, slide one copy + gap,
// repeat. No JS runs per frame.
// Without motion (reduced-motion setting) or with large text, long names stay readable: the text wraps onto up to
// `maxLines` lines (ellipsis after) instead of scrolling (parity-r1 W25). `paused` keeps a single truncated line so a
// screen that merely loses focus does not change its layout. Screen readers always get the full text once.

import { memo, useState } from 'react';
import { StyleSheet, useWindowDimensions, View, type LayoutChangeEvent, type StyleProp, type TextStyle, type ViewStyle } from 'react-native';
import Animated, { useReducedMotion } from 'react-native-reanimated';

import { marqueeKeyframes, planMarquee } from '../marqueeModel';
import { isLargeText } from '../textScale';
import type { TypographyRole } from '../typography';
import { AppText } from './AppText';

export interface MarqueeProps {
  text: string;
  variant?: TypographyRole;
  color?: string;
  /** Scroll speed in pt/s (default 32). */
  speed?: number;
  /** Space between the repeated copies (default 40). */
  gap?: number;
  /** Rest at the start of every loop (default 1800 ms). */
  pauseMs?: number;
  /** Stop scrolling (e.g. while the screen is not focused); shows one truncated line. */
  paused?: boolean;
  /** Static presentation when motion is off or the text is large: 'wrap' (default) or a single truncated line. */
  fallback?: 'wrap' | 'truncate';
  /** Lines for the 'wrap' fallback (default 2, ellipsis after). */
  maxLines?: number;
  /** Alignment when the text fits. */
  align?: 'left' | 'center';
  /** Header role etc. for the spoken text (default 'text'). */
  accessibilityRole?: 'text' | 'header';
  style?: StyleProp<ViewStyle>;
  textStyle?: StyleProp<TextStyle>;
  testID?: string;
}

function MarqueeImpl({
  text,
  variant = 'playerTitle',
  color,
  speed = 32,
  gap = 40,
  pauseMs = 1800,
  paused = false,
  fallback = 'wrap',
  maxLines = 2,
  align = 'left',
  accessibilityRole = 'text',
  style,
  textStyle,
  testID,
}: MarqueeProps) {
  const reduced = useReducedMotion();
  const { fontScale } = useWindowDimensions();
  const motionOff = reduced || isLargeText(fontScale);
  const [containerWidth, setContainerWidth] = useState(0);
  const [textWidth, setTextWidth] = useState(0);
  const plan = planMarquee({ textWidth, containerWidth, gap, speed, pauseMs });
  const scroll = plan.scroll && !motionOff && !paused;
  const lines = motionOff && !paused && fallback === 'wrap' ? Math.max(1, maxLines) : 1;

  const onContainer = (e: LayoutChangeEvent) => setContainerWidth(Math.round(e.nativeEvent.layout.width));
  const onMeasure = (e: LayoutChangeEvent) => setTextWidth(Math.ceil(e.nativeEvent.layout.width));

  return (
    <View
      style={[styles.clip, style]}
      onLayout={motionOff ? undefined : onContainer}
      accessible
      accessibilityRole={accessibilityRole}
      accessibilityLabel={text}
      testID={testID}
    >
      {motionOff ? null : (
        // Unconstrained copy used only to measure the natural width (skipped when the text never scrolls).
        <View style={styles.measure} pointerEvents="none" importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
          <AppText variant={variant} onLayout={onMeasure} style={textStyle} numberOfLines={1}>
            {text}
          </AppText>
        </View>
      )}
      {scroll ? (
        <Animated.View
          key={`${text}:${plan.distance}`}
          style={[
            styles.row,
            { gap },
            {
              animationName: marqueeKeyframes(plan),
              animationDuration: plan.durationMs,
              animationIterationCount: 'infinite',
              animationTimingFunction: 'linear',
            },
          ]}
          importantForAccessibility="no-hide-descendants"
          accessibilityElementsHidden
        >
          <AppText variant={variant} color={color} style={[textStyle, { width: textWidth }]} numberOfLines={1}>
            {text}
          </AppText>
          <AppText variant={variant} color={color} style={[textStyle, { width: textWidth }]} numberOfLines={1}>
            {text}
          </AppText>
        </Animated.View>
      ) : (
        <AppText
          variant={variant}
          color={color}
          align={align}
          numberOfLines={lines}
          ellipsizeMode="tail"
          style={textStyle}
          importantForAccessibility="no-hide-descendants"
          accessibilityElementsHidden
        >
          {text}
        </AppText>
      )}
    </View>
  );
}

export const Marquee = memo(MarqueeImpl);

const styles = StyleSheet.create({
  clip: { overflow: 'hidden', alignSelf: 'stretch' },
  measure: { position: 'absolute', left: 0, top: 0, width: 4000, flexDirection: 'row', opacity: 0 },
  row: { flexDirection: 'row' },
});
