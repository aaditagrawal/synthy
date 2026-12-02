import { BlurView } from 'expo-blur';
import { memo } from 'react';
import { Platform, StyleSheet, View } from 'react-native';

import { useSettings } from '@/state/settings';

import { useBlurScene } from './BlurScene';

/** A bounded native blur over a shared target. Older Android devices use a solid surface. */
export const FrostedSurface = memo(function FrostedSurface({ intensity = 70, opacity = 0.24, enabled = true }: { intensity?: number; opacity?: number; enabled?: boolean }) {
  const scene = useBlurScene();
  const preference = useSettings(s => s.surfaceBlur);
  const supported = Platform.OS !== 'android' || typeof Platform.Version === 'number' && Platform.Version >= 31 && scene !== null;
  const blur = enabled && preference && !scene?.reducedTransparency && supported;
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {blur ? <BlurView blurTarget={scene?.target} blurMethod="dimezisBlurViewSdk31Plus" blurReductionFactor={2} intensity={intensity} tint="systemThinMaterialDark" style={StyleSheet.absoluteFill} /> : null}
      <View style={[StyleSheet.absoluteFill, { backgroundColor: blur ? `rgba(20,20,20,${opacity})` : '#242424' }]} />
    </View>
  );
});
