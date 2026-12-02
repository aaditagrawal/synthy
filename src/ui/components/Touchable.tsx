// Shared pressable: pressed feedback (opacity + slight scale), optional haptic and the button role by default. Callers
// pass `hitSlop={hitSlopFor(w, h)}` so small glyph controls reach the 48 dp minimum target (parity-r1 W25).

import { memo, useState } from 'react';
import { Pressable, StyleSheet, type GestureResponderEvent, type Insets, type PressableProps, type StyleProp, type ViewStyle } from 'react-native';

import Animated, { useReducedMotion } from 'react-native-reanimated';

import { haptics } from '../haptics';
import { motion } from '../tokens';
import { useColorTheme } from '../theme';
import { themedValues } from '../themeModel';

export interface TouchableProps extends Omit<PressableProps, 'style' | 'children'> {
  style?: StyleProp<ViewStyle>;
  children?: React.ReactNode;
  /** Pressed feedback: 'scale' (cards, buttons), 'opacity' (rows, icons), 'none'. */
  feedback?: 'scale' | 'opacity' | 'none';
  haptic?: 'selection' | 'tap' | 'impact' | null;
  hitSlop?: Insets | number;
}

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

// Only artwork and button surfaces use a moving press. Scrolling song rows keep their cheap tint.
function SurfacePress({ style, onPressIn, onPressOut, disabled, ...props }: TouchableProps) {
  const [down, setDown] = useState(false);
  const reduced = useReducedMotion();
  const pressed = down && !disabled;
  return (
    <AnimatedPressable
      {...props}
      disabled={disabled}
      onPressIn={event => { setDown(true); onPressIn?.(event); }}
      onPressOut={event => { setDown(false); onPressOut?.(event); }}
      style={[
        style,
        { transitionProperty: ['transform', 'opacity'], transitionDuration: reduced ? 0 : pressed ? 65 : 145,
          transitionTimingFunction: 'ease-out' },
        pressed && (reduced ? styles.dimmed : styles.scaled),
        disabled && styles.disabled,
      ]}
    />
  );
}

function TouchableImpl({ style, children, feedback = 'opacity', haptic = null, onPress, disabled, accessibilityRole = 'button', ...rest }: TouchableProps) {
  const theme = useColorTheme();
  const themedStyle = style && typeof style === 'object' ? themedValues(style, theme) : style;
  const handlePress = onPress
    ? (e: GestureResponderEvent) => {
        if (haptic) haptics[haptic]();
        onPress(e);
      }
    : undefined;
  if (feedback === 'scale') {
    return <SurfacePress {...rest} style={themedStyle} onPress={handlePress} disabled={disabled}
      accessibilityRole={accessibilityRole} accessibilityState={{ disabled: !!disabled, ...rest.accessibilityState }}>
      {children}
    </SurfacePress>;
  }
  return (
    <Pressable
      {...rest}
      disabled={disabled}
      onPress={handlePress}
      accessibilityRole={accessibilityRole}
      accessibilityState={{ disabled: !!disabled, ...(rest.accessibilityState ?? {}) }}
      style={({ pressed }) => [themedStyle, pressed && feedback !== 'none' && styles.dimmed, disabled && styles.disabled]}
    >
      {children}
    </Pressable>
  );
}

export const Touchable = memo(TouchableImpl);

const styles = StyleSheet.create({
  dimmed: { opacity: 0.6 },
  scaled: { opacity: 0.85, transform: [{ scale: motion.pressScale }] },
  disabled: { opacity: 0.4 },
});
