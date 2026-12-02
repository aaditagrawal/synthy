// Honest empty / error state: glass icon well, title, explanation and up to two actions (gradient primary, ghost
// secondary). Copy comes from the caller; this component never invents content.

import { memo } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { Icon, type IconName } from '../icons';
import { colors, spacing } from '../tokens';
import { AppText } from './AppText';
import { GhostButton } from './GhostButton';
import { GradientButton } from './GradientButton';

export interface EmptyStateProps {
  title: string;
  message?: string;
  icon?: IconName;
  /** 'error' tints the icon red and announces politely. */
  tone?: 'default' | 'error';
  actionLabel?: string;
  onAction?: () => void;
  actionLoading?: boolean;
  secondaryLabel?: string;
  onSecondary?: () => void;
  /** Tighter spacing for inline use inside lists and sheets. */
  compact?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

function EmptyStateImpl({
  title,
  message,
  icon = 'music',
  tone = 'default',
  actionLabel,
  onAction,
  actionLoading = false,
  secondaryLabel,
  onSecondary,
  compact = false,
  style,
  testID,
}: EmptyStateProps) {
  const well = compact ? 52 : 68;
  return (
    <View style={[styles.root, compact ? styles.compact : styles.full, style]} testID={testID} accessibilityLiveRegion={tone === 'error' ? 'polite' : 'none'}>
      <View style={[styles.well, { width: well, height: well, borderRadius: well / 2 }, tone === 'error' && styles.wellError]}>
        <Icon name={icon} size={compact ? 22 : 28} color={tone === 'error' ? colors.danger : colors.iconSecondary} strokeWidth={1.7} />
      </View>
      <AppText variant="emptyTitle" align="center" accessibilityRole="header" style={styles.title}>
        {title}
      </AppText>
      {message ? (
        <AppText variant="emptyBody" align="center" style={styles.message}>
          {message}
        </AppText>
      ) : null}
      {actionLabel && onAction ? (
        <GradientButton label={actionLabel} onPress={onAction} loading={actionLoading} height={44} style={styles.action} />
      ) : null}
      {secondaryLabel && onSecondary ? <GhostButton label={secondaryLabel} onPress={onSecondary} height={44} style={styles.action} /> : null}
    </View>
  );
}

export const EmptyState = memo(EmptyStateImpl);

const styles = StyleSheet.create({
  root: { alignItems: 'center', paddingHorizontal: spacing.xxl },
  full: { paddingVertical: spacing.xxxl + spacing.lg },
  compact: { paddingVertical: spacing.xxl },
  well: { alignItems: 'center', justifyContent: 'center', backgroundColor: colors.fillButton, marginBottom: spacing.lg },
  wellError: { backgroundColor: 'rgba(255,107,107,0.12)' },
  title: { maxWidth: 320 },
  message: { marginTop: spacing.sm, maxWidth: 320 },
  action: { marginTop: spacing.lg, minWidth: 180, alignSelf: 'center' },
});
