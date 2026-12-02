import { memo } from 'react';
import { StyleSheet, useWindowDimensions, View, type StyleProp, type ViewStyle } from 'react-native';

import type { GlowVariant } from '../glow';
import { GlowLayers } from '../gradients';
import { colors } from '../tokens';

export interface GlowBackgroundProps {
  /** 'home' (vivid aurora), 'soft' (other tabs/detail), 'auth', 'player', 'lyrics', 'none'. */
  variant?: GlowVariant;
  style?: StyleProp<ViewStyle>;
  /** Explicit size; defaults to the window (the glow is fixed to the screen, not the scroll content). */
  width?: number;
  height?: number;
}

/** Static Synthy background: #181818 base with the measured glow from a shared raster texture. */
function GlowBackgroundImpl({ variant = 'soft', style, width, height }: GlowBackgroundProps) {
  const win = useWindowDimensions();
  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.base, style]}>
      {variant !== 'none' ? <GlowLayers variant={variant} width={width ?? win.width} height={height ?? win.height} /> : null}
    </View>
  );
}

export const GlowBackground = memo(GlowBackgroundImpl);

const styles = StyleSheet.create({
  base: { backgroundColor: colors.bg, overflow: 'hidden' },
});
