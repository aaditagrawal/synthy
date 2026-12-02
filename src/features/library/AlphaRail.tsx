import { useThemedStyles } from '@/ui/theme';
// Vertical A–Z index rail for long alphabetical lists. Touch or drag to jump to a letter;
// screen readers swipe up/down on the rail (adjustable) to step through letters.

import { useRef, useState, type ComponentRef } from 'react';
import { StyleSheet, Text, View, type AccessibilityActionEvent, type LayoutChangeEvent } from 'react-native';

import { colors, fonts, haptics, palette } from '@/ui';

import { letterAtOffset } from './logic';

const A11Y_ACTIONS = [{ name: 'increment' }, { name: 'decrement' }] as const;

export function AlphaRail({
  letters,
  onSelect,
  top,
  bottom,
}: {
  letters: readonly { letter: string; index: number }[];
  onSelect: (index: number) => void;
  top: number;
  bottom: number;
}) {
  const themedStyles = useThemedStyles(styles);
  const [active, setActive] = useState<string | null>(null);
  const [a11yPos, setA11yPos] = useState(0);
  const height = useRef(0);
  const railY = useRef(0);
  const viewRef = useRef<ComponentRef<typeof View>>(null);
  const last = useRef<string | null>(null);

  if (letters.length < 4) return null;

  const pick = (y: number) => {
    const hit = letterAtOffset(letters, y, height.current);
    if (!hit || hit.letter === last.current) return;
    last.current = hit.letter;
    setActive(hit.letter);
    haptics.selection();
    onSelect(hit.index);
  };

  const release = () => {
    last.current = null;
    setActive(null);
  };

  const onAccessibilityAction = (e: AccessibilityActionEvent) => {
    const step = e.nativeEvent.actionName === 'increment' ? 1 : e.nativeEvent.actionName === 'decrement' ? -1 : 0;
    if (!step) return;
    const next = Math.max(0, Math.min(letters.length - 1, a11yPos + step));
    setA11yPos(next);
    onSelect(letters[next].index);
  };

  return (
    <View pointerEvents="box-none" style={[themedStyles.slot, { top, bottom }]}>
      <View
        ref={viewRef}
        style={themedStyles.rail}
        onLayout={(e: LayoutChangeEvent) => {
          height.current = e.nativeEvent.layout.height;
          viewRef.current?.measureInWindow((_x, y) => {
            railY.current = y;
          });
        }}
        onStartShouldSetResponder={() => true}
        onMoveShouldSetResponder={() => true}
        // pageY is window-relative; locationY would be relative to whichever letter is touched.
        onResponderGrant={(e) => {
          // Re-measure on touch: the rail can move (keyboard, rotation) after its last layout pass.
          viewRef.current?.measureInWindow((_x, y) => {
            railY.current = y;
          });
          pick(e.nativeEvent.pageY - railY.current);
        }}
        onResponderMove={(e) => pick(e.nativeEvent.pageY - railY.current)}
        onResponderRelease={release}
        onResponderTerminate={release}
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel="Alphabetical index"
        accessibilityValue={{ text: letters[a11yPos]?.letter ?? '' }}
        accessibilityActions={A11Y_ACTIONS}
        onAccessibilityAction={onAccessibilityAction}
      >
        {letters.map((l) => (
          <Text key={l.letter} style={[themedStyles.letter, active === l.letter ? themedStyles.active : null]} allowFontScaling={false}>
            {l.letter}
          </Text>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  slot: { position: 'absolute', right: 2, width: 24, justifyContent: 'center' },
  rail: { alignItems: 'center', paddingVertical: 6 },
  letter: { fontFamily: fonts.semibold, fontSize: 10, lineHeight: 15, color: colors.textSecondary, textAlign: 'center' },
  active: { color: palette.pink },
});
