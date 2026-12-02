import { memo } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { colors } from '../tokens';
import { AppText } from './AppText';

export interface DividerProps {
  /** Centre label ("or"); without it the divider is a plain hairline. */
  label?: string;
  inset?: number;
  style?: StyleProp<ViewStyle>;
}

/** Hairline divider, optionally split by a label like the login "or". */
function DividerImpl({ label, inset = 0, style }: DividerProps) {
  if (!label) return <View style={[styles.line, { marginHorizontal: inset }, style]} accessibilityElementsHidden importantForAccessibility="no" />;
  return (
    <View style={[styles.row, { marginHorizontal: inset }, style]}>
      <View style={[styles.line, styles.flex]} />
      <AppText variant="caption">{label}</AppText>
      <View style={[styles.line, styles.flex]} />
    </View>
  );
}

export const Divider = memo(DividerImpl);

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  line: { height: 0.75, backgroundColor: colors.hairline },
  flex: { flex: 1 },
});
