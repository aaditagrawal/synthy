import { useThemeGradients } from '@/ui/theme';
import { LinearGradient } from 'expo-linear-gradient';
import { memo } from 'react';
import { StyleSheet, type StyleProp, type ViewStyle } from 'react-native';

import { Icon, type IconName } from '../icons';
import { colors, metrics, radii, spacing } from '../tokens';
import { AppText, useTitleLines } from './AppText';
import { ButtonContent } from './ButtonContent';
import { Touchable } from './Touchable';

export interface GradientButtonProps {
  label: string;
  onPress?: () => void;
  icon?: IconName;
  /** Custom leading element (brand mark, stateful glyph) instead of an icon name. */
  leading?: React.ReactNode;
  loading?: boolean;
  disabled?: boolean;
  /** Visible label differs from what a screen reader should say (e.g. "Log In" -> "Log in to server"). */
  accessibilityLabel?: string;
  accessibilityHint?: string;
  /** Minimum height (default 48); the pill grows with large text instead of clipping it. */
  height?: number;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

/** Primary pill: magenta -> violet gradient ("Log In", "Continue with Apple" -> "Continue with Navidrome"). */
function GradientButtonImpl({
  label,
  onPress,
  icon,
  leading,
  loading = false,
  disabled = false,
  accessibilityLabel,
  accessibilityHint,
  height = metrics.buttonHeight,
  style,
  testID,
}: GradientButtonProps) {
  const gradients = useThemeGradients();
  const g = gradients.button;
  const lines = useTitleLines();
  return (
    <Touchable
      feedback="scale"
      haptic="tap"
      onPress={loading ? undefined : onPress}
      disabled={disabled}
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled, busy: loading }}
      style={[styles.btn, { minHeight: height }, style]}
      testID={testID}
    >
      <LinearGradient colors={g.colors} start={g.start} end={g.end} style={StyleSheet.absoluteFill} />
      <ButtonContent busy={loading} color={colors.text}>
        {leading ?? (icon ? <Icon name={icon} size={18} color={colors.text} strokeWidth={1.8} /> : null)}
        <AppText variant="button" numberOfLines={lines} align="center" style={styles.label}>
          {label}
        </AppText>
      </ButtonContent>
    </Touchable>
  );
}

export const GradientButton = memo(GradientButtonImpl);

const styles = StyleSheet.create({
  btn: { borderRadius: radii.pill, overflow: 'hidden', justifyContent: 'center', paddingHorizontal: spacing.xl, paddingVertical: spacing.sm },
  label: { flexShrink: 1 },
});
