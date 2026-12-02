import { memo } from 'react';
import { StyleSheet, type StyleProp, type ViewStyle } from 'react-native';

import { Icon, type IconName } from '../icons';
import { colors, metrics, radii, spacing } from '../tokens';
import { AppText, useTitleLines } from './AppText';
import { ButtonContent } from './ButtonContent';
import { Touchable } from './Touchable';

export interface GhostButtonProps {
  label: string;
  onPress?: () => void;
  icon?: IconName;
  /** Custom leading element (e.g. a brand mark) instead of an icon name. */
  leading?: React.ReactNode;
  loading?: boolean;
  disabled?: boolean;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  /** Minimum height (default 48); the pill grows with large text instead of clipping it. */
  height?: number;
  /** 'ghost' = translucent white fill (default); 'outline' = hairline border only; 'danger' = red label. */
  tone?: 'ghost' | 'outline' | 'danger';
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

/** Secondary pill: dark translucent fill with an icon ("Continue with Google" / "Continue with Email"). */
function GhostButtonImpl({
  label,
  onPress,
  icon,
  leading,
  loading = false,
  disabled = false,
  accessibilityLabel,
  accessibilityHint,
  height = metrics.buttonHeight,
  tone = 'ghost',
  style,
  testID,
}: GhostButtonProps) {
  const textColor = tone === 'danger' ? colors.danger : colors.text;
  const lines = useTitleLines();
  return (
    <Touchable
      feedback="scale"
      onPress={loading ? undefined : onPress}
      disabled={disabled}
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled, busy: loading }}
      style={[styles.btn, styles.content, { minHeight: height }, tone === 'outline' ? styles.outline : styles.ghost, style]}
      testID={testID}
    >
      <ButtonContent busy={loading} color={textColor}>
        {leading ?? (icon ? <Icon name={icon} size={18} color={textColor} strokeWidth={1.6} /> : null)}
        <AppText variant="button" color={textColor} numberOfLines={lines} align="center" style={styles.label}>
          {label}
        </AppText>
      </ButtonContent>
    </Touchable>
  );
}

export const GhostButton = memo(GhostButtonImpl);

const styles = StyleSheet.create({
  btn: { borderRadius: radii.pill, overflow: 'hidden', justifyContent: 'center' },
  content: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: spacing.iconLabel, paddingHorizontal: spacing.xl, paddingVertical: spacing.sm },
  label: { flexShrink: 1 },
  // White ~12 % fill with a faint lighter rim (board3 login: edge ~+6 levels over the fill).
  ghost: { backgroundColor: colors.fillButton, borderWidth: 1, borderColor: 'rgba(255,255,255,0.05)' },
  outline: { borderWidth: 1, borderColor: colors.hairline },
});
