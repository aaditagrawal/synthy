import { useThemedStyles } from '@/ui/theme';
import { memo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { hitSlopFor } from '@/ui/hitSlop';
import { Icon, type IconName } from '@/ui/icons';
import { colors, radii, spacing } from '@/ui/tokens';
import { typography } from '@/ui/typography';

export interface BannerAction {
  label: string;
  onPress(): void;
  primary?: boolean;
}

interface Props {
  icon: IconName;
  title: string;
  message?: string;
  actions?: readonly BannerAction[];
  tone?: 'default' | 'warning';
  /** Optional determinate progress 0..1 (first sync). */
  progress?: number | null;
}

/**
 * Inline notice card used on Home for: continue from another device, first sync progress,
 * rejected credentials and offline state. Messages persist until resolved (prior-art a.3).
 */
export const HomeBanner = memo(function HomeBanner({ icon, title, message, actions, tone = 'default', progress }: Props) {
  const themedStyles = useThemedStyles(styles);
  return (
    <View style={[themedStyles.card, tone === 'warning' && themedStyles.warning]} accessibilityRole="summary">
      <View style={themedStyles.top}>
        <View style={themedStyles.iconWrap}>
          <Icon name={icon} size={18} color={tone === 'warning' ? colors.danger : colors.text} />
        </View>
        <View style={themedStyles.text}>
          <Text style={typography.rowTitle}>{title}</Text>
          {message ? (
            <Text style={[typography.caption, themedStyles.message]}>
              {message}
            </Text>
          ) : null}
        </View>
      </View>
      {progress !== undefined && progress !== null ? (
        <View style={themedStyles.track} accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: 100, now: Math.round(progress * 100) }}>
          <View style={[themedStyles.fill, { width: `${Math.max(2, Math.min(100, progress * 100))}%` }]} />
        </View>
      ) : null}
      {actions?.length ? (
        <View style={themedStyles.actions}>
          {actions.map((a) => (
            <Pressable
              key={a.label}
              onPress={a.onPress}
              accessibilityRole="button"
              hitSlop={ACTION_SLOP}
              style={({ pressed }) => [themedStyles.action, a.primary && themedStyles.actionPrimary, pressed && themedStyles.pressed]}
            >
              <Text style={[typography.chip, !a.primary && themedStyles.actionSecondaryText]}>{a.label}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
    </View>
  );
});

/** 34 pt action pills reach a 48 pt touch target (parity W25). */
const ACTION_SLOP = hitSlopFor(64, 34);
const ICON_WRAP = 32;

const styles = StyleSheet.create({
  card: {
    marginHorizontal: spacing.margin,
    // Banners stack under the greeting row, above the library shelves.
    marginTop: spacing.md,
    padding: spacing.md,
    borderRadius: radii.lg,
    backgroundColor: colors.fillButton,
  },
  warning: { borderWidth: StyleSheet.hairlineWidth, borderColor: 'rgba(255,107,107,0.5)' },
  top: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.md },
  iconWrap: {
    width: ICON_WRAP,
    height: ICON_WRAP,
    borderRadius: ICON_WRAP / 2,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.fillChip,
  },
  // The title's first line is centred on the icon bubble; the message follows at the shared pair gap.
  text: { flex: 1, paddingTop: (ICON_WRAP - typography.rowTitle.lineHeight) / 2 },
  message: { marginTop: spacing.textPair },
  track: {
    height: 3,
    borderRadius: 2,
    marginTop: spacing.md,
    backgroundColor: colors.track,
    overflow: 'hidden',
  },
  fill: { height: 3, borderRadius: 2, backgroundColor: colors.pink },
  actions: { flexDirection: 'row', justifyContent: 'flex-end', gap: spacing.sm, marginTop: spacing.md },
  action: {
    minHeight: 34,
    paddingHorizontal: spacing.lg,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.fillChip,
  },
  actionPrimary: { backgroundColor: colors.magenta },
  actionSecondaryText: { color: colors.textSecondary },
  pressed: { opacity: 0.7 },
});
