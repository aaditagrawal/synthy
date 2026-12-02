import { StyleSheet, View } from 'react-native';

import { useSettings } from '@/state/settings';
import { AppText, colors, Icon, metrics, radii, spacing } from '@/ui';

import { SettingsGroup, SettingsSwitch } from '../rows';

export default function AppearanceSection() {
  const blur = useSettings(s => s.surfaceBlur);
  const set = useSettings(s => s.set);
  return (
    <>
      <View style={styles.preview}>
        <View style={styles.sample}>
          <View style={styles.sampleArt}><Icon name="music" size={26} color={colors.textSecondary} /></View>
          <View style={styles.sampleLines}><View style={styles.line} /><View style={[styles.line, styles.short]} /></View>
          <View style={styles.samplePlay}><Icon name="play" size={16} color={colors.bg} filled /></View>
        </View>
        <AppText variant="sectionTitle">Graphite</AppText>
        <AppText variant="caption">Charcoal surfaces. Silver controls.</AppText>
      </View>
      <SettingsGroup title="Surfaces" footer="Uses a solid surface when blur is unavailable or Reduce Transparency is enabled on your device.">
        <SettingsSwitch
          icon="sliders"
          label="Soft blur"
          description="Soften content behind the player, navigation and sheets. Turn off for solid surfaces."
          value={blur}
          onChange={value => set('surfaceBlur', value)}
          testID="settings-surface-blur"
        />
      </SettingsGroup>
      <SettingsGroup title="Typography" footer="Text follows the font size on your device. Album artwork keeps its original colors.">
        <View style={styles.fontRow}>
          <AppText variant="display">Aa</AppText>
          <View style={styles.fontDetail}>
            <AppText variant="rowTitle">DM Sans</AppText>
            <AppText variant="caption">Included with the app. Available offline.</AppText>
          </View>
        </View>
      </SettingsGroup>
    </>
  );
}

const styles = StyleSheet.create({
  // Same card as the settings groups below it; the group spacing (sectionGap) follows.
  preview: {
    marginHorizontal: spacing.margin,
    marginBottom: spacing.sectionGap,
    borderRadius: radii.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.hairline,
    padding: spacing.lg,
    gap: spacing.textPair,
    backgroundColor: colors.fillSubtle,
  },
  sample: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.rowLead,
    padding: spacing.md,
    marginBottom: spacing.md,
    borderRadius: radii.card,
    backgroundColor: 'rgba(255,255,255,0.04)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.hairline,
  },
  sampleArt: { width: metrics.songThumb.compact, height: metrics.songThumb.compact, borderRadius: radii.thumb, backgroundColor: colors.surface, alignItems: 'center', justifyContent: 'center' },
  sampleLines: { flex: 1, gap: spacing.sm },
  line: { height: 5, borderRadius: 3, width: '78%', backgroundColor: '#D3D3D3' },
  short: { width: '48%', backgroundColor: '#696969', height: 4 },
  samplePlay: { width: 34, height: 34, borderRadius: 17, backgroundColor: '#E8E8E8', alignItems: 'center', justifyContent: 'center' },
  // Row padding and icon gap of SettingsRow; the sample glyph takes the leading-icon slot.
  fontRow: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: spacing.lg, paddingVertical: spacing.md, gap: spacing.lg },
  fontDetail: { flex: 1, minWidth: 0, gap: spacing.textPair },
});
