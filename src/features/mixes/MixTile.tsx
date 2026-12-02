// Gradient preset tile (mixes have no artwork of their own): brand gradient, mix glyph, title,
// honest subtitle and a play bubble that turns into a spinner while the mix is generated.

import { LinearGradient } from 'expo-linear-gradient';
import { memo } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';

import type { MixPreset } from '@/mixes';
import { AppText, colors, Icon, radii, spacing, Touchable } from '@/ui';

import { gradientFor } from './view';

export interface MixTileProps {
  preset: MixPreset;
  width: number;
  height: number;
  busy: boolean;
  /** Personal preset while Personalized mixes is off: dimmed, still tappable for the honest message. */
  locked: boolean;
  /** Show the subtitle inside the tile (large tiles only). */
  showSubtitle?: boolean;
  onPress(preset: MixPreset): void;
}

function MixTileImpl({ preset, width, height, busy, locked, showSubtitle = true, onPress }: MixTileProps) {
  const [from, to] = gradientFor(preset.gradient);
  return (
    <Touchable
      feedback="scale"
      haptic="tap"
      onPress={() => onPress(preset)}
      accessibilityLabel={`${preset.title}. ${preset.subtitle}`}
      accessibilityHint={locked ? 'Needs Personalized mixes' : 'Makes this mix and plays it'}
      accessibilityState={{ busy, disabled: locked }}
      style={[styles.wrap, { width, height }, locked && styles.locked]}
    >
      <LinearGradient colors={[from, to]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={styles.tile}>
        <View style={styles.top}>
          <Icon name="mix" size={18} color="rgba(255,255,255,0.88)" />
          {locked ? <Icon name="lock" size={15} color="rgba(255,255,255,0.8)" /> : null}
        </View>
        <View style={styles.bottom}>
          <View style={styles.text}>
            <AppText variant="tileLabel" numberOfLines={2} maxFontSizeMultiplier={1.3}>
              {preset.title}
            </AppText>
            {showSubtitle ? (
              <AppText variant="captionSmall" color="rgba(255,255,255,0.72)" numberOfLines={2} maxFontSizeMultiplier={1.2} style={styles.subtitle}>
                {preset.subtitle}
              </AppText>
            ) : null}
          </View>
          <View style={styles.play}>
            {busy ? <ActivityIndicator size="small" color={colors.text} /> : <Icon name="play" size={13} color={colors.text} filled />}
          </View>
        </View>
      </LinearGradient>
    </Touchable>
  );
}

export const MixTile = memo(MixTileImpl);

const styles = StyleSheet.create({
  wrap: { borderRadius: radii.card, overflow: 'hidden' },
  locked: { opacity: 0.55 },
  tile: { flex: 1, padding: spacing.md, justifyContent: 'space-between' },
  top: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  bottom: { flexDirection: 'row', alignItems: 'flex-end', gap: spacing.sm },
  text: { flex: 1 },
  subtitle: { marginTop: spacing.textPair },
  play: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0,0,0,0.28)',
  },
});
