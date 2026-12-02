import { BlurView } from 'expo-blur';
import { memo } from 'react';
import { Platform, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { glyphPull } from '../glyphInset';
import { hitSlopFor } from '../hitSlop';
import { defaultStroke, Icon, type IconName } from '../icons';
import { colors, metrics, palette } from '../tokens';
import { Touchable } from './Touchable';

export interface IconButtonProps {
  /** Glyph name; omit when passing a custom glyph as `children`. */
  icon?: IconName;
  /** Custom glyph (stateful / filled marks) drawn instead of `icon`. */
  children?: React.ReactNode;
  /** Required: describes the action ("Notifications", "More options"). */
  accessibilityLabel: string;
  accessibilityHint?: string;
  onPress?: () => void;
  onLongPress?: () => void;
  /** Circle diameter (default 46, the bell bubble). */
  size?: number;
  iconSize?: number;
  /** 'glass' = translucent white over the glow (bell); 'solid' = dark bubble (#1F1F1F) with a hairline rim; 'plain' = icon only. */
  variant?: 'glass' | 'solid' | 'plain';
  color?: string;
  filled?: boolean;
  strokeWidth?: number;
  /** Red notification dot (bell). Announced as part of the label. */
  badge?: boolean;
  disabled?: boolean;
  /** Toggle state (e.g. Like): announced as checked / not checked. */
  checked?: boolean;
  /** Selection state (current choice in a group). */
  selected?: boolean;
  haptic?: 'selection' | 'tap' | 'impact' | null;
  /**
   * Optical alignment for 'plain' buttons at a container edge: pulls the button so the visible glyph (not the circle
   * or its padding) sits on the left ('leading', e.g. Back) or right ('trailing', e.g. More) gutter.
   */
  alignGlyph?: 'leading' | 'trailing';
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

/** Circular icon button (bell, round bubble buttons, header actions). Always at least a 48 dp target. */
function IconButtonImpl({
  icon,
  children,
  accessibilityLabel,
  accessibilityHint,
  onPress,
  onLongPress,
  size = metrics.iconButton,
  iconSize,
  variant = 'glass',
  color = colors.icon,
  filled,
  strokeWidth,
  badge = false,
  disabled,
  checked,
  selected,
  haptic = null,
  alignGlyph,
  style,
  testID,
}: IconButtonProps) {
  const glyph = iconSize ?? Math.round(size * 0.44);
  const circle = { width: size, height: size, borderRadius: size / 2 };
  const stroke = strokeWidth ?? defaultStroke(glyph);
  const pull =
    alignGlyph === 'leading'
      ? { marginLeft: -glyphPull(icon ?? '', 'left', size, glyph, stroke) }
      : alignGlyph === 'trailing'
        ? { marginRight: -glyphPull(icon ?? '', 'right', size, glyph, stroke) }
        : null;
  return (
    <Touchable
      onPress={onPress}
      onLongPress={onLongPress}
      disabled={disabled}
      haptic={haptic}
      hitSlop={hitSlopFor(size)}
      accessibilityRole={checked !== undefined ? 'togglebutton' : 'button'}
      accessibilityLabel={badge ? `${accessibilityLabel}, new activity` : accessibilityLabel}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: !!disabled, ...(checked !== undefined ? { checked } : null), ...(selected !== undefined ? { selected } : null) }}
      style={[styles.center, circle, variant === 'solid' && styles.solid, pull, style]}
      testID={testID}
    >
      {variant === 'glass' ? (
        <View style={[StyleSheet.absoluteFill, circle, styles.glassClip]} pointerEvents="none">
          {/* Live blur only on iOS; Android composites the same tint without the per-frame blur pass. */}
          {Platform.OS === 'ios' ? <BlurView intensity={24} tint="dark" style={StyleSheet.absoluteFill} /> : null}
          <View style={[StyleSheet.absoluteFill, styles.glassFill]} />
        </View>
      ) : null}
      {children ?? (icon ? <Icon name={icon} size={glyph} color={color} filled={filled} strokeWidth={strokeWidth} /> : null)}
      {badge ? (
        <View
          pointerEvents="none"
          style={[styles.badge, { top: size / 2 - glyph * 0.53, left: size / 2 + glyph * 0.14 }]}
          accessibilityElementsHidden
          importantForAccessibility="no"
        />
      ) : null}
    </Touchable>
  );
}

export const IconButton = memo(IconButtonImpl);

const styles = StyleSheet.create({
  center: { alignItems: 'center', justifyContent: 'center' },
  glassClip: { overflow: 'hidden' },
  // Bell bubble: white ~10 % over the glow (board1 Home, sampled against the aurora behind it).
  glassFill: { backgroundColor: 'rgba(255,255,255,0.10)' },
  solid: { backgroundColor: '#1F1F1F', borderWidth: StyleSheet.hairlineWidth, borderColor: 'rgba(255,255,255,0.10)' },
  badge: { position: 'absolute', width: 7, height: 7, borderRadius: 3.5, backgroundColor: palette.red },
});
