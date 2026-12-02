/**
 * Keeps scrolled content from running under the status bar text on tab screens. The screen's glow is fixed to the
 * window, so redrawing it clipped to the status-bar height matches the background pixel for pixel: at rest the
 * scrim is invisible (the board), and scrolled rows slide under it instead of colliding with the clock and icons.
 */
import { memo } from 'react';
import { StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { GlowVariant } from '@/ui/glow';
import { GlowBackground } from '@/ui/components/GlowBackground';

export const StatusBarScrim = memo(function StatusBarScrim({ variant }: { variant: GlowVariant }) {
  const { top } = useSafeAreaInsets();
  if (top <= 0) return null;
  return (
    <View pointerEvents="none" style={[styles.bar, { height: top }]}>
      <GlowBackground variant={variant} />
    </View>
  );
});

const styles = StyleSheet.create({
  bar: { position: 'absolute', top: 0, left: 0, right: 0, overflow: 'hidden' },
});
