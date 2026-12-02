import { memo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { useTitleLines } from '@/ui/components/AppText';
import { Icon, type IconName } from '@/ui/icons';
import { typography } from '@/ui/typography';
import { colors, radii, spacing } from '@/ui/tokens';

export interface SettingsEntry {
  key: string;
  icon: IconName;
  label: string;
  /** One useful value (prior-art f.2: "Each entry shows one useful value"). */
  value?: string;
  destructive?: boolean;
  onPress(): void;
}

/** Compact directory of account entries below the profile content. */
export const SettingsEntries = memo(function SettingsEntries({ entries }: { entries: readonly SettingsEntry[] }) {
  const lines = useTitleLines();
  return (
    <View style={styles.card}>
      {entries.map((e, i) => (
        <Pressable
          key={e.key}
          onPress={e.onPress}
          accessibilityRole="button"
          accessibilityLabel={e.value ? `${e.label}, ${e.value}` : e.label}
          style={({ pressed }) => [styles.row, i > 0 && styles.divider, pressed && styles.pressed]}
        >
          <Icon name={e.icon} size={20} color={e.destructive ? colors.danger : colors.iconSecondary} />
          <Text style={[typography.rowTitle, styles.label, e.destructive && styles.destructive]} numberOfLines={lines}>
            {e.label}
          </Text>
          {e.value ? (
            <Text style={[typography.caption, styles.value]} numberOfLines={lines}>
              {e.value}
            </Text>
          ) : null}
          {e.destructive ? null : <Icon name="chevronRight" size={18} color={colors.iconTertiary} />}
        </Pressable>
      ))}
    </View>
  );
});

const styles = StyleSheet.create({
  card: {
    marginHorizontal: spacing.margin,
    borderRadius: radii.lg,
    backgroundColor: colors.fillSubtle,
    overflow: 'hidden',
  },
  row: {
    minHeight: 52,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.lg,
    gap: spacing.md,
  },
  divider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.hairline },
  label: { flex: 1 },
  value: { maxWidth: '45%' },
  destructive: { color: colors.danger },
  pressed: { backgroundColor: colors.fillPressed },
});
