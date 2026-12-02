// Gradient primitives: token-driven linear gradients (expo-linear-gradient) and the cached glow texture that
// make up the Synthy background. Everything here renders once and never animates.

import { LinearGradient } from 'expo-linear-gradient';
import { memo } from 'react';
import { Image, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { withAlpha } from './color';
import type { GlowVariant } from './glow';
import { colors, layout } from './tokens';
import { useColorTheme } from './theme';
import { THEME_GRADIENTS } from './themeModel';

type NamedGradient = 'button' | 'play' | 'brand' | 'avatar';

export interface GradientViewProps {
  name: NamedGradient;
  style?: StyleProp<ViewStyle>;
  children?: React.ReactNode;
  pointerEvents?: 'auto' | 'none' | 'box-none' | 'box-only';
}

/** A View filled with one of the brand gradients from tokens.ts. */
export const GradientView = memo(function GradientView({ name, style, children, pointerEvents }: GradientViewProps) {
  const g = THEME_GRADIENTS[useColorTheme().id][name];
  return (
    <LinearGradient colors={g.colors} start={g.start} end={g.end} style={style} pointerEvents={pointerEvents}>
      {children}
    </LinearGradient>
  );
});

export interface GlowLayersProps {
  variant: GlowVariant;
  width: number;
  height: number;
}

// All current themes use the same graphite highlight. Its 201 × 195 alpha texture
// samples the original Gaussian stops in 402 × 390 design space and scales with width.
const graphiteGlow = require('../../assets/images/graphite-glow.png');
export const GlowLayers = memo(function GlowLayers({ variant, width, height }: GlowLayersProps) {
  if (width <= 0 || height <= 0) return null;
  return (
    <View pointerEvents="none" style={{ width, height, overflow: 'hidden', backgroundColor: variant === 'lyrics' ? '#202020' : colors.bg }}>
      {variant !== 'none' && <Image accessible={false} source={graphiteGlow} resizeMode="stretch" fadeDuration={0}
        style={{ width, height: width * 390 / layout.referenceWidth }} />}
    </View>
  );
});

export interface BottomFadeProps {
  /** Height of the fade in pt (default 150: transparent ~140 pt above the bottom, ~85 % at the tab bar). */
  height?: number;
  color?: string;
  style?: StyleProp<ViewStyle>;
}

/** Fades scrolling content into the base color under the floating chrome (measured on Home/Favorites). */
export const BottomFade = memo(function BottomFade({ height = 150, color = colors.bg, style }: BottomFadeProps) {
  const transparent = withAlpha(color, 0);
  return (
    <View pointerEvents="none" style={[styles.bottom, { height }, style]}>
      <LinearGradient
        colors={[transparent, withAlpha(color, 0.85), color]}
        locations={[0, 0.42, 1]}
        start={{ x: 0.5, y: 0 }}
        end={{ x: 0.5, y: 1 }}
        style={StyleSheet.absoluteFill}
      />
    </View>
  );
});

const styles = StyleSheet.create({
  bottom: { position: 'absolute', left: 0, right: 0, bottom: 0 },
});
