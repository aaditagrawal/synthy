import { useThemedStyles } from '@/ui/theme';
import { memo } from 'react';
import { ScrollView, StyleSheet, useWindowDimensions, View, type StyleProp, type ViewStyle } from 'react-native';

import { hitSlopFor } from '../hitSlop';
import { Icon, type IconName } from '../icons';
import { isLargeText } from '../textScale';
import { colors, metrics, palette, radii, spacing } from '../tokens';
import { AppText } from './AppText';
import { Touchable } from './Touchable';

export interface ChipProps {
  label: string;
  active?: boolean;
  onPress?: () => void;
  icon?: IconName;
  /** Grow to share the row width (Favorites chips). */
  fill?: boolean;
  disabled?: boolean;
  /** 'tab' inside a ChipRow (default); 'button' / 'togglebutton' for standalone filter chips. */
  accessibilityRole?: 'tab' | 'button' | 'togglebutton';
  style?: StyleProp<ViewStyle>;
}

const CHIP_MIN_WIDTH = 54;
const CHIP_HIT_SLOP = hitSlopFor(CHIP_MIN_WIDTH, metrics.chipHeight);

/** Filter pill: active = solid brand pink, inactive = translucent white. */
function ChipImpl({ label, active = false, onPress, icon, fill = false, disabled, accessibilityRole = 'tab', style }: ChipProps) {
  const themedStyles = useThemedStyles(styles);
  const state =
    accessibilityRole === 'togglebutton' ? { checked: active, disabled: !!disabled } : { selected: active, disabled: !!disabled };
  return (
    <Touchable
      onPress={onPress}
      disabled={disabled}
      feedback="scale"
      haptic="selection"
      accessibilityRole={accessibilityRole}
      accessibilityLabel={label}
      accessibilityState={state}
      hitSlop={CHIP_HIT_SLOP}
      style={[themedStyles.chip, active ? { backgroundColor: '#E5E5E5' } : themedStyles.inactive, fill && themedStyles.fill, style]}
    >
      {icon ? <Icon name={icon} size={14} color={active ? colors.bg : colors.text} strokeWidth={1.6} /> : null}
      <AppText variant="chip" color={active ? colors.bg : colors.text} numberOfLines={1}>
        {label}
      </AppText>
    </Touchable>
  );
}

export const Chip = memo(ChipImpl);

export interface ChipOption<K extends string> {
  key: K;
  label: string;
  icon?: IconName;
}

export interface ChipRowProps<K extends string> {
  options: readonly ChipOption<K>[];
  value: K;
  onChange: (key: K) => void;
  /**
   * 'scroll' hugs labels and scrolls (Search); 'fill' stretches chips across the row (Favorites). With large text a
   * 'fill' row scrolls instead, so labels are never squeezed or pushed off screen.
   */
  layout?: 'scroll' | 'fill';
  style?: StyleProp<ViewStyle>;
  /** Horizontal inset for the scroll variant so chips align with the screen margin while scrolling edge to edge. */
  inset?: number;
  /** Scroll variant: taps on chips land while the keyboard is open (default 'handled', e.g. Search). */
  keyboardShouldPersistTaps?: 'always' | 'never' | 'handled';
  accessibilityLabel?: string;
}

function ChipRowImpl<K extends string>({
  options,
  value,
  onChange,
  layout = 'scroll',
  style,
  inset = 0,
  keyboardShouldPersistTaps = 'handled',
  accessibilityLabel,
}: ChipRowProps<K>) {
  const themedStyles = useThemedStyles(styles);
  const { fontScale } = useWindowDimensions();
  const fill = layout === 'fill' && !isLargeText(fontScale);
  const chips = options.map((o) => <Chip key={o.key} label={o.label} icon={o.icon} active={o.key === value} fill={fill} onPress={() => onChange(o.key)} />);
  if (fill) {
    return (
      <View style={[themedStyles.fillRow, style]} accessibilityRole="tablist" accessibilityLabel={accessibilityLabel}>
        {chips}
      </View>
    );
  }
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps={keyboardShouldPersistTaps}
      style={style}
      contentContainerStyle={[themedStyles.scrollRow, { paddingHorizontal: inset }]}
      accessibilityRole="tablist"
      accessibilityLabel={accessibilityLabel}
    >
      {chips}
    </ScrollView>
  );
}

export const ChipRow = memo(ChipRowImpl) as typeof ChipRowImpl;

const styles = StyleSheet.create({
  // minHeight (not height): the pill grows with large text instead of clipping it (parity-r1 W25).
  chip: {
    minHeight: metrics.chipHeight,
    minWidth: CHIP_MIN_WIDTH,
    paddingHorizontal: metrics.chipPaddingH,
    paddingVertical: spacing.xs,
    borderRadius: radii.pill,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.iconLabel,
  },
  active: { backgroundColor: palette.pink },
  inactive: { backgroundColor: colors.fillChip },
  fill: { flexGrow: 1 },
  fillRow: { flexDirection: 'row', gap: spacing.sm },
  scrollRow: { flexDirection: 'row', gap: spacing.sm },
});
