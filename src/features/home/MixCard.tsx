import { LinearGradient } from 'expo-linear-gradient';
import { memo } from 'react';
import { ActivityIndicator, StyleSheet, Text, useWindowDimensions, View } from 'react-native';

import type { GradientKey, MixPreset } from '@/mixes';
import { Touchable } from '@/ui/components/Touchable';
import { Icon } from '@/ui/icons';
import { labelFit } from '@/ui/textScale';
import { colors, metrics, radii, spacing } from '@/ui/tokens';
import { typography } from '@/ui/typography';

/** Brand-gradient pairs per preset colour key (mixes have no artwork of their own). */
export const MIX_GRADIENTS: Record<GradientKey, readonly [string, string]> = {
  pink: ['#E35FDF', '#5B2C6E'],
  violet: ['#8D35E5', '#2B1A4F'],
  blue: ['#3F5EFB', '#1D2150'],
  sunset: ['#D83FE4', '#C0563F'],
  mint: ['#2F9E8F', '#2B3370'],
};

interface Props {
  preset: MixPreset;
  busy: boolean;
  onPress(preset: MixPreset): void;
  onLongPress?(preset: MixPreset): void;
}

const SIZE = metrics.squareCard;

export const MixCard = memo(function MixCard({ preset, busy, onPress, onLongPress }: Props) {
  // The title gets the tile's full width; at large text it may take a third line instead of breaking a word.
  const titleFit = labelFit(preset.title, useWindowDimensions().fontScale, 2, 3);
  return (
    <Touchable
      feedback="scale"
      onPress={() => onPress(preset)}
      onLongPress={onLongPress ? () => onLongPress(preset) : undefined}
      disabled={busy}
      accessibilityRole="button"
      accessibilityLabel={`Play ${preset.title}`}
      accessibilityHint={preset.subtitle}
      accessibilityState={{ busy }}
      style={styles.wrap}
    >
      <LinearGradient colors={MIX_GRADIENTS[preset.gradient]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={styles.tile}>
        <View style={styles.top}>
          <Icon name="mix" size={18} color="rgba(255,255,255,0.85)" />
          <View style={styles.play}>
            {busy ? <ActivityIndicator size="small" color={colors.text} /> : <Icon name="play" size={14} color={colors.text} filled />}
          </View>
        </View>
        <Text style={typography.tileLabel} {...titleFit}>
          {preset.title}
        </Text>
      </LinearGradient>
      <Text style={[typography.caption, styles.subtitle]} numberOfLines={2}>
        {preset.subtitle}
      </Text>
    </Touchable>
  );
});

const styles = StyleSheet.create({
  wrap: { width: SIZE },
  tile: {
    width: SIZE,
    height: SIZE,
    borderRadius: radii.card,
    padding: spacing.md,
    justifyContent: 'space-between',
    overflow: 'hidden',
  },
  top: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  play: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0,0,0,0.28)',
  },
  subtitle: { marginTop: spacing.captionTop },
});
