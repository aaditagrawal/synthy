import { useThemedStyles, useThemeGradients } from '@/ui/theme';
// Play / pause control. 'gradient' is the 62 pt Now Playing circle (vertical #E260DE -> #8E2689, rounded white pause
// bars); 'plain' is a bare glyph for compact surfaces (mini player); 'light' is a white circle with a dark glyph
// (Liked Songs / playlist headers).

import { LinearGradient } from 'expo-linear-gradient';
import { memo, useEffect } from 'react';
import { Platform, StyleSheet, type StyleProp, type ViewStyle } from 'react-native';
import Animated, { Easing, useAnimatedProps, useSharedValue, withTiming } from 'react-native-reanimated';
import Svg, { Path } from 'react-native-svg';

import { hitSlopFor } from '../hitSlop';
import { colors, metrics, palette } from '../tokens';
import { Touchable } from './Touchable';

export interface PlayPauseButtonProps {
  /** Show the pause glyph (the player intends to play). */
  playing: boolean;
  onPress?: () => void;
  /** Circle diameter (default 62); for 'plain' it is the touch box. */
  size?: number;
  /** Glyph size; defaults to 40 % of the circle (pause bars ~18 pt tall at 62). */
  iconSize?: number;
  variant?: 'gradient' | 'plain' | 'light';
  /** Expose the busy state to assistive technology. */
  buffering?: boolean;
  disabled?: boolean;
  /** Soft pink halo under the gradient circle (iOS shadow; Android draws none). */
  glow?: boolean;
  /** Overrides "Play" / "Pause". */
  accessibilityLabel?: string;
  color?: string;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

const AnimatedPath = Animated.createAnimatedComponent(Path);

// Split the triangle down its middle. Each piece straightens into its own pause bar.
const PlaybackGlyph = memo(function PlaybackGlyph({ playing, size, color }: {
  playing: boolean; size: number; color: string;
}) {
  const phase = useSharedValue(playing ? 1 : 0);
  useEffect(() => {
    phase.set(withTiming(playing ? 1 : 0, { duration: 165, easing: Easing.out(Easing.cubic) }));
  }, [playing, phase]);
  const left = useAnimatedProps(() => {
    const p = phase.get();
    return { d: `M5 3 L${12 - 3*p} ${7 - 4*p} V${17 + 4*p} L5 21 Z` };
  });
  const right = useAnimatedProps(() => {
    const p = phase.get();
    return { d: `M${12 + 3*p} ${7 - 4*p} L${21 - 2*p} ${12 - 9*p} V${12 + 9*p} L${12 + 3*p} ${17 + 4*p} Z` };
  });
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" accessible={false}>
      <AnimatedPath animatedProps={left} fill={color} stroke={color} strokeWidth={1} strokeLinejoin="round" />
      <AnimatedPath animatedProps={right} fill={color} stroke={color} strokeWidth={1} strokeLinejoin="round" />
    </Svg>
  );
});

function PlayPauseButtonImpl({
  playing,
  onPress,
  size = metrics.playButton,
  iconSize,
  variant = 'gradient',
  buffering = false,
  disabled = false,
  glow = false,
  accessibilityLabel,
  color,
  style,
  testID,
}: PlayPauseButtonProps) {
  const themedStyles = useThemedStyles(styles);
  const gradients = useThemeGradients();
  const glyph = iconSize ?? Math.round(size * 0.4);
  const glyphColor = color ?? (variant === 'plain' ? colors.icon : colors.bg);
  const circle = { width: size, height: size, borderRadius: size / 2 };
  const g = gradients.play;
  return (
    <Touchable
      onPress={onPress}
      disabled={disabled}
      haptic="tap"
      feedback={variant === 'plain' ? 'opacity' : 'scale'}
      hitSlop={hitSlopFor(size)}
      accessibilityLabel={accessibilityLabel ?? (playing ? 'Pause' : 'Play')}
      accessibilityState={{ disabled, busy: buffering }}
      style={[themedStyles.center, circle, variant === 'gradient' && glow && themedStyles.glow, variant === 'light' && themedStyles.light, style]}
      testID={testID}
    >
      {variant === 'gradient' ? <LinearGradient colors={g.colors} start={g.start} end={g.end} style={[StyleSheet.absoluteFill, circle]} /> : null}
      <PlaybackGlyph playing={playing} color={glyphColor} size={glyph} />
    </Touchable>
  );
}

export const PlayPauseButton = memo(PlayPauseButtonImpl);

const styles = StyleSheet.create({
  center: { alignItems: 'center', justifyContent: 'center' },
  light: { backgroundColor: '#FFFFFF' },
  glow: Platform.select({
    ios: { shadowColor: palette.pink, shadowOpacity: 0.35, shadowRadius: 14, shadowOffset: { width: 0, height: 6 } },
    default: {},
  }),
});
