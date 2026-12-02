// Icon-only transport control (Now Playing row: shuffle 20 pink when on, previous/next filled 26, repeat 18 gray when
// off). 'primary' buttons are white; 'toggle' buttons are pink when active and gray when not, announced as toggle
// buttons with a checked state. Always a 48 dp target.

import { memo } from 'react';
import { StyleSheet, type StyleProp, type ViewStyle } from 'react-native';

import { hitSlopFor } from '../hitSlop';
import { Icon, type IconName } from '../icons';
import { colors, palette } from '../tokens';
import { Touchable } from './Touchable';

export interface TransportButtonProps {
  icon: IconName;
  accessibilityLabel: string;
  onPress?: () => void;
  onLongPress?: () => void;
  /** Glyph size (default 26 for previous/next). */
  size?: number;
  /** Sets the button box independently of the glyph size. */
  boxSize?: number;
  /** 'toggle' exposes `active` as the checked state of a toggle button (shuffle, repeat). */
  tone?: 'primary' | 'toggle';
  active?: boolean;
  /** Fill the glyph (previous/next triangles). Defaults to true for 'primary'. */
  filled?: boolean;
  strokeWidth?: number;
  color?: string;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

/** Inactive toggles read ~#9A9A9A on the player glow (repeat icon). */
const TOGGLE_OFF = 'rgba(255,255,255,0.6)';

function TransportButtonImpl({
  icon,
  accessibilityLabel,
  onPress,
  onLongPress,
  size = 26,
  boxSize,
  tone = 'primary',
  active = false,
  filled,
  strokeWidth,
  color,
  disabled = false,
  style,
  testID,
}: TransportButtonProps) {
  const tint = color ?? (tone === 'toggle' ? (active ? palette.pink : TOGGLE_OFF) : colors.icon);
  const box = boxSize ?? Math.max(size + 12, 36);
  return (
    <Touchable
      onPress={onPress}
      onLongPress={onLongPress}
      disabled={disabled}
      haptic={tone === 'toggle' ? 'selection' : 'tap'}
      hitSlop={hitSlopFor(box)}
      accessibilityLabel={accessibilityLabel}
      accessibilityRole={tone === 'toggle' ? 'togglebutton' : 'button'}
      accessibilityState={tone === 'toggle' ? { checked: active, disabled } : { disabled }}
      style={[styles.box, { width: box, height: box }, style]}
      testID={testID}
    >
      <Icon name={icon} size={size} color={tint} filled={filled ?? tone === 'primary'} strokeWidth={strokeWidth} />
    </Touchable>
  );
}

export const TransportButton = memo(TransportButtonImpl);

const styles = StyleSheet.create({
  box: { alignItems: 'center', justifyContent: 'center' },
});
