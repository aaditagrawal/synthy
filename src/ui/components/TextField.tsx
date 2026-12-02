import { useColorTheme } from "../theme";
import { themeColor } from "../themeModel";
import { memo, useState, type Ref } from 'react';
import { Platform, StyleSheet, TextInput, View, type StyleProp, type TextInputInstance, type TextInputProps, type ViewStyle } from 'react-native';

import { hitSlopFor } from '../hitSlop';
import { Icon, type IconName } from '../icons';
import { colors, metrics, palette, radii, spacing } from '../tokens';
import { typography } from '../typography';
import { AppText } from './AppText';
import { Touchable } from './Touchable';

export const PLACEHOLDER_COLOR = 'rgba(255,255,255,0.7)';

export interface TextFieldProps extends Omit<TextInputProps, 'style' | 'secureTextEntry' | 'placeholderTextColor'> {
  icon?: IconName;
  /** Password field: hides input and shows the eye toggle. */
  secure?: boolean;
  /** Persistent error text under the field (errors never auto-dismiss). */
  error?: string | null;
  /** Helper text when there is no error. */
  hint?: string;
  inputRef?: Ref<TextInputInstance>;
  style?: StyleProp<ViewStyle>;
}

/** Login-style pill input: leading icon, text, optional eye toggle (48 pt, white 14 % fill). */
function TextFieldImpl({ icon, secure = false, error, hint, inputRef, style, placeholder, accessibilityLabel, editable = true, ...input }: TextFieldProps) {
  const theme = useColorTheme();
  const [hidden, setHidden] = useState(true);
  const message = error ?? hint;
  return (
    <View style={style}>
      <View style={[styles.field, error ? styles.fieldError : null, !editable && styles.disabled]}>
        {icon ? <Icon name={icon} size={20} color={colors.iconSecondary} strokeWidth={1.5} /> : null}
        <TextInput
          ref={inputRef}
          {...input}
          editable={editable}
          placeholder={placeholder}
          placeholderTextColor={PLACEHOLDER_COLOR}
          secureTextEntry={secure && hidden}
          selectionColor="rgba(255,255,255,0.24)"
          cursorColor={themeColor(palette.pink, theme)}
          accessibilityLabel={accessibilityLabel ?? placeholder}
          accessibilityHint={error ?? undefined}
          style={styles.input}
        />
        {secure ? (
          <Touchable
            onPress={() => setHidden((h) => !h)}
            hitSlop={hitSlopFor(28)}
            accessibilityLabel={hidden ? 'Show password' : 'Hide password'}
            accessibilityHint={hidden ? 'The password is hidden' : 'The password is visible'}
            style={styles.eye}
          >
            <Icon name={hidden ? 'eyeOff' : 'eye'} size={18} color={colors.iconSecondary} strokeWidth={1.5} />
          </Touchable>
        ) : null}
      </View>
      {message ? (
        <AppText variant="captionSmall" color={error ? colors.danger : undefined} style={styles.message} accessibilityLiveRegion={error ? 'polite' : 'none'}>
          {message}
        </AppText>
      ) : null}
    </View>
  );
}

export const TextField = memo(TextFieldImpl);

const styles = StyleSheet.create({
  // minHeight (not height): the pill grows with large text instead of clipping it (parity-r1 W25).
  field: {
    minHeight: metrics.fieldHeight,
    borderRadius: radii.pill,
    backgroundColor: colors.fillField,
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: spacing.lg,
    paddingRight: spacing.md,
    gap: spacing.md,
  },
  fieldError: { borderWidth: 1, borderColor: 'rgba(255,107,107,0.6)' },
  disabled: { opacity: 0.5 },
  // Stretched to the pill so a tap anywhere on it focuses; single-line inputs centre their text vertically.
  input: {
    flex: 1,
    alignSelf: 'stretch',
    minHeight: metrics.fieldHeight,
    ...typography.field,
    lineHeight: undefined,
    paddingVertical: 0,
    ...Platform.select({ android: { includeFontPadding: false }, default: {} }),
  },
  eye: { width: 28, height: 28, alignItems: 'center', justifyContent: 'center' },
  message: { marginTop: spacing.sm, marginHorizontal: spacing.lg },
});
