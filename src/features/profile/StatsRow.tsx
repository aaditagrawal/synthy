import { memo } from 'react';
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';

import { labelFit } from '@/ui/textScale';
import { colors, spacing } from '@/ui/tokens';
import { typography } from '@/ui/typography';

import { formatStat } from './format';

export interface Stat {
  key: string;
  value: number | null;
  label: string;
  onPress?: () => void;
}

/** Four evenly spread stats under the profile header (board2: "342 / Liked Songs" …). */
export const StatsRow = memo(function StatsRow({ stats }: { stats: readonly Stat[] }) {
  const { fontScale } = useWindowDimensions();
  return (
    <View style={styles.row}>
      {stats.map((s) => (
        <Pressable
          key={s.key}
          onPress={s.onPress}
          disabled={!s.onPress}
          accessibilityRole={s.onPress ? 'button' : 'text'}
          accessibilityLabel={`${s.value ?? 'Unknown'} ${s.label}`}
          style={({ pressed }) => [styles.cell, pressed && styles.pressed]}
          hitSlop={6}
        >
          <Text style={[typography.statValue, styles.value]} numberOfLines={1}>
            {s.value === null ? '–' : formatStat(s.value)}
          </Text>
          <Text style={[typography.statLabel, styles.label]} {...labelFit(s.label, fontScale)}>
            {s.label}
          </Text>
        </Pressable>
      ))}
    </View>
  );
});

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.margin,
    // Cells pad `rowPadding` above their values, so the values sit `xl` under the header.
    marginTop: spacing.xl - spacing.rowPadding,
  },
  // Cells hug their label and spread edge to edge (board: "Liked Songs" starts at the margin).
  cell: { flex: 1, minWidth: 0, alignItems: 'center', paddingVertical: spacing.rowPadding, paddingHorizontal: spacing.xs },
  value: {},
  label: { marginTop: spacing.textPair, color: colors.textSecondary, textAlign: 'center' },
  pressed: { opacity: 0.6 },
});
