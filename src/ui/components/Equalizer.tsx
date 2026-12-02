import { useThemeGradients } from '@/ui/theme';
import { memo } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import Animated, { useReducedMotion } from 'react-native-reanimated';

import { mixHex } from '../color';
import { barMotions } from '../equalizerModel';

export interface EqualizerProps {
  /** Animates only while audio is actually playing (confirmed state). */
  playing: boolean;
  bars?: number;
  height?: number;
  barWidth?: number;
  gap?: number;
  /** Single color; defaults to the measured pink -> lavender ramp. */
  color?: string;
  /**
   * Standalone use only: makes the bars a focusable image with this label. By default they are decorative because
   * every host (song row, mini player) already announces the playing state.
   */
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
}

/**
 * "Now playing" bars like the live-activity waveform. A state indicator, not a visualiser: it never claims audio
 * levels. Runs as a Reanimated CSS animation on the UI thread; static with reduced motion or when paused.
 */
function EqualizerImpl({ playing, bars = 6, height = 22, barWidth = 2, gap = 1.7, color, accessibilityLabel, style }: EqualizerProps) {
  const gradients = useThemeGradients();
  const reduced = useReducedMotion();
  const motions = barMotions(bars);
  const ramp = gradients.equalizer;
  const animate = playing && !reduced;
  return (
    <View
      style={[styles.row, { height, gap }, style]}
      accessible={!!accessibilityLabel}
      accessibilityRole={accessibilityLabel ? 'image' : undefined}
      accessibilityLabel={accessibilityLabel}
      importantForAccessibility={accessibilityLabel ? 'auto' : 'no-hide-descendants'}
      accessibilityElementsHidden={!accessibilityLabel}
      pointerEvents="none"
    >
      {motions.map((m, i) => {
        const barColor = color ?? mixHex(ramp[0], ramp[ramp.length - 1], bars === 1 ? 0 : i / (bars - 1));
        return (
          <Animated.View
            key={i}
            style={[
              styles.bar,
              { width: barWidth, height, borderRadius: barWidth / 2, backgroundColor: barColor, transform: [{ scaleY: m.rest }] },
              animate && {
                animationName: { from: { transform: [{ scaleY: m.low }] }, to: { transform: [{ scaleY: m.high }] } },
                animationDuration: m.durationMs,
                animationDelay: m.delayMs,
                animationIterationCount: 'infinite',
                animationDirection: 'alternate',
                animationTimingFunction: 'ease-in-out',
              },
            ]}
          />
        );
      })}
    </View>
  );
}

export const Equalizer = memo(EqualizerImpl);

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center' },
  bar: { transformOrigin: 'center' },
});
