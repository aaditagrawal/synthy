import { themeColor } from "../themeModel";
import { useColorTheme, useThemeGradients } from '@/ui/theme';
// Thin progress line (mini player, download rows, live-activity style cards). The fill is a full-width bar slid in
// from the left with a translateX transform (no per-frame layout). A number progress is smoothed between discrete
// store updates (~4 Hz) with a Reanimated CSS transition on the UI thread; a SharedValue progress is mapped straight
// into an animated style, so neither path re-renders or runs JS per frame.

import { LinearGradient } from 'expo-linear-gradient';
import { memo, useState, type ComponentProps } from 'react';
import { StyleSheet, View, type LayoutChangeEvent, type StyleProp, type ViewStyle } from 'react-native';
import Animated, { isSharedValue, useAnimatedStyle, useReducedMotion, useSharedValue, type SharedValue } from 'react-native-reanimated';

import { clamp01 } from '../seekModel';
import { colors, palette } from '../tokens';

export interface ProgressBarProps {
  /** 0..1, as a number (smoothed between updates) or a SharedValue (follows it exactly). */
  progress: number | SharedValue<number>;
  /** Optional buffered fraction drawn between fill and track. */
  buffered?: number;
  /** Bar thickness (default 3, the Now Playing track). */
  height?: number;
  trackColor?: string;
  fillColor?: string;
  /** Fill with the brand pink -> violet button gradient instead of `fillColor`. */
  gradient?: boolean;
  /** Corner radius; defaults to fully rounded. */
  radius?: number;
  /** Transition between number updates; 0 disables smoothing (default 260 ms, slightly over the 4 Hz tick). */
  smoothingMs?: number;
  /** When set the bar is exposed as a progress bar with this label. */
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

interface FillProps {
  color: string;
  gradient: boolean;
  radius: number;
}

/**
 * Gradient fills reveal the brand gradient across the whole track: the gradient layer is counter-translated so it
 * stays fixed to the track while the bar slides (magenta at the start, violet at the end).
 */
function GradientLayer({ style }: { style?: ComponentProps<typeof Animated.View>['style'] }) {
  const gradients = useThemeGradients();
  const g = gradients.button;
  return (
    <Animated.View style={[StyleSheet.absoluteFill, style]}>
      <LinearGradient colors={g.colors} start={g.start} end={g.end} style={StyleSheet.absoluteFill} />
    </Animated.View>
  );
}

const StaticFill = memo(function StaticFill({ fraction, width, smoothingMs, ...fill }: FillProps & { fraction: number; width: number; smoothingMs: number }) {
  const reduced = useReducedMotion();
  const transition = { transitionProperty: 'transform', transitionDuration: reduced ? 0 : smoothingMs, transitionTimingFunction: 'linear' } as const;
  return (
    <Animated.View
      style={[
        styles.fill,
        { borderRadius: fill.radius, backgroundColor: fill.gradient ? undefined : fill.color },
        { transform: [{ translateX: (fraction - 1) * width }], ...transition },
      ]}
    >
      {fill.gradient ? <GradientLayer style={{ transform: [{ translateX: (1 - fraction) * width }], ...transition }} /> : null}
    </Animated.View>
  );
});

const SharedFill = memo(function SharedFill({ progress, width, ...fill }: FillProps & { progress: SharedValue<number>; width: SharedValue<number> }) {
  const animated = useAnimatedStyle(() => {
    const w = width.get();
    // Hidden until the track is measured so the full-width bar never flashes.
    return { opacity: w > 0 ? 1 : 0, transform: [{ translateX: (clamp01(progress.get()) - 1) * w }] };
  });
  const counter = useAnimatedStyle(() => ({ transform: [{ translateX: (1 - clamp01(progress.get())) * width.get() }] }));
  return (
    <Animated.View style={[styles.fill, { borderRadius: fill.radius, backgroundColor: fill.gradient ? undefined : fill.color }, animated]}>
      {fill.gradient ? <GradientLayer style={counter} /> : null}
    </Animated.View>
  );
});

function ProgressBarImpl({
  progress,
  buffered,
  height = 3,
  trackColor = colors.track,
  fillColor = palette.pink,
  gradient = false,
  radius,
  smoothingMs = 260,
  accessibilityLabel,
  style,
  testID,
}: ProgressBarProps) {
  const theme = useColorTheme();
  const r = radius ?? height / 2;
  const shared = isSharedValue<number>(progress) ? (progress as SharedValue<number>) : null;
  const fraction = shared ? 0 : clamp01(progress as number);
  const fill: FillProps = { color: themeColor(fillColor, theme), gradient, radius: r };
  // Track width: state for the CSS-transition path (changes only on layout), shared value for the worklet path.
  const [width, setWidth] = useState(0);
  const widthSV = useSharedValue(0);
  const onLayout = (e: LayoutChangeEvent) => {
    const w = e.nativeEvent.layout.width;
    widthSV.set(w);
    if (!shared) setWidth(w);
  };
  return (
    <View
      style={[styles.track, { height, borderRadius: r, backgroundColor: trackColor }, style]}
      onLayout={onLayout}
      accessible={!!accessibilityLabel}
      accessibilityRole={accessibilityLabel ? 'progressbar' : undefined}
      accessibilityLabel={accessibilityLabel}
      accessibilityValue={accessibilityLabel && !shared ? { min: 0, max: 100, now: Math.round(fraction * 100) } : undefined}
      pointerEvents="none"
      testID={testID}
    >
      {buffered !== undefined && buffered > 0 ? (
        <View style={[styles.buffered, { width: `${clamp01(buffered) * 100}%`, borderRadius: r }]} />
      ) : null}
      {shared ? (
        <SharedFill progress={shared} width={widthSV} {...fill} />
      ) : width > 0 ? (
        <StaticFill fraction={fraction} width={width} smoothingMs={smoothingMs} {...fill} />
      ) : null}
    </View>
  );
}

export const ProgressBar = memo(ProgressBarImpl);

const styles = StyleSheet.create({
  track: { width: '100%', overflow: 'hidden' },
  // Full-width bar; the transform slides it so only `fraction` of it shows inside the clipped track.
  fill: { position: 'absolute', left: 0, top: 0, bottom: 0, width: '100%', overflow: 'hidden' },
  buffered: { position: 'absolute', left: 0, top: 0, bottom: 0, backgroundColor: 'rgba(255,255,255,0.18)' },
});
