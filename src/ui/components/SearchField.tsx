import { useColorTheme } from "../theme";
import { themeColor } from "../themeModel";
import { memo, type Ref } from 'react';
import { Platform, StyleSheet, TextInput, View, type StyleProp, type TextInputInstance, type TextInputProps, type ViewStyle } from 'react-native';

import { hitSlopFor } from '../hitSlop';
import { Icon } from '../icons';
import { colors, metrics, palette, radii, spacing } from '../tokens';
import { typography } from '../typography';
import { PLACEHOLDER_COLOR } from './TextField';
import { Touchable } from './Touchable';

export interface SearchFieldProps extends Omit<TextInputProps, 'style' | 'placeholderTextColor'> {
  value: string;
  onChangeText: (text: string) => void;
  /** Called by the clear button; defaults to onChangeText(''). */
  onClear?: () => void;
  inputRef?: Ref<TextInputInstance>;
  style?: StyleProp<ViewStyle>;
}

/** Search pill (44 pt, white 6 % fill) with a clear button. Keeps focus while results change. */
function SearchFieldImpl({ value, onChangeText, onClear, inputRef, style, placeholder = 'Artists, songs, albums...', ...input }: SearchFieldProps) {
  const theme = useColorTheme();
  return (
    <View style={[styles.field, style]}>
      <Icon name="search" size={20} color={colors.iconSecondary} strokeWidth={1.6} />
      <TextInput
        ref={inputRef}
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={PLACEHOLDER_COLOR}
        selectionColor="rgba(255,255,255,0.24)"
        cursorColor={themeColor(palette.pink, theme)}
        returnKeyType="search"
        autoCapitalize="none"
        autoCorrect={false}
        clearButtonMode="never"
        accessibilityLabel={input.accessibilityLabel ?? 'Search'}
        {...input}
        style={styles.input}
      />
      {value.length > 0 ? (
        <Touchable onPress={onClear ?? (() => onChangeText(''))} hitSlop={hitSlopFor(26)} accessibilityLabel="Clear search" style={styles.clear}>
          <Icon name="close" size={16} color={colors.iconSecondary} strokeWidth={1.8} />
        </Touchable>
      ) : null}
    </View>
  );
}

export const SearchField = memo(SearchFieldImpl);

const styles = StyleSheet.create({
  // minHeight (not height): the pill grows with large text instead of clipping it (parity-r1 W25).
  field: {
    minHeight: metrics.searchFieldHeight,
    borderRadius: radii.pill,
    backgroundColor: colors.fillSubtle,
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: spacing.lg,
    paddingRight: spacing.md,
    gap: spacing.md,
  },
  input: {
    flex: 1,
    alignSelf: 'stretch',
    minHeight: metrics.searchFieldHeight,
    ...typography.search,
    lineHeight: undefined,
    paddingVertical: 0,
    ...Platform.select({ android: { includeFontPadding: false }, default: {} }),
  },
  clear: { width: 26, height: 26, borderRadius: 13, alignItems: 'center', justifyContent: 'center' },
});
