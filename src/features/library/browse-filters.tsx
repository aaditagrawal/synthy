import type { ComponentRef, Ref } from 'react';
import { ScrollView, StyleSheet, View, useWindowDimensions, type StyleProp, type TextInput, type ViewStyle } from 'react-native';

import { Chip, SearchField, isLargeText, spacing } from '@/ui';

export interface ChipItem<K extends string> {
  key: K;
  label: string;
}

/**
 * Filter chips rendered with the src/ui Chip. The row itself stays local because the search screen
 * needs keyboardShouldPersistTaps on the horizontal ScrollView (src/ui ChipRow does not expose it),
 * otherwise the first tap on a chip only dismisses the keyboard.
 */
export function ChipRow<K extends string>({
  items,
  value,
  onChange,
  layout = 'scroll',
  style,
}: {
  items: readonly ChipItem<K>[];
  value: K;
  onChange: (k: K) => void;
  /** 'scroll' hugs labels (Search); 'fill' stretches chips across the row. */
  layout?: 'scroll' | 'fill';
  style?: StyleProp<ViewStyle>;
}) {
  // Like src/ui ChipRow: at large text a 'fill' row scrolls instead of squeezing its labels.
  const { fontScale } = useWindowDimensions();
  const fill = layout === 'fill' && !isLargeText(fontScale);
  const chips = items.map((it) => (
    <Chip
      key={it.key}
      label={it.label}
      active={it.key === value}
      fill={fill}
      style={fill ? undefined : styles.chipHug}
      onPress={() => onChange(it.key)}
    />
  ));
  if (fill) {
    return (
      <View style={[styles.chipFill, style]} accessibilityRole="tablist">
        {chips}
      </View>
    );
  }
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={styles.chipRow}
      style={style}
      accessibilityRole="tablist"
    >
      {chips}
    </ScrollView>
  );
}

export function SearchInput({
  value,
  onChangeText,
  placeholder,
  onSubmit,
  inputRef,
  autoFocus,
  style,
}: {
  value: string;
  onChangeText: (t: string) => void;
  placeholder: string;
  onSubmit?: () => void;
  inputRef?: Ref<ComponentRef<typeof TextInput>>;
  autoFocus?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <SearchField
      value={value}
      onChangeText={onChangeText}
      placeholder={placeholder}
      inputRef={inputRef}
      onSubmitEditing={onSubmit}
      submitBehavior="submit"
      autoFocus={autoFocus}
      style={[styles.field, style]}
    />
  );
}

const styles = StyleSheet.create({
  // Hugging chips use 12 pt side padding so all five Search filters fit one row at 402 pt; one 8 pt gap for both layouts.
  chipRow: { paddingHorizontal: spacing.margin, gap: spacing.sm },
  chipHug: { paddingHorizontal: spacing.md },
  chipFill: { flexDirection: 'row', paddingHorizontal: spacing.margin, gap: spacing.sm },
  field: { marginHorizontal: spacing.margin },
});
