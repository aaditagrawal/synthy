import { useThemedStyles } from '@/ui/theme';
// Variety fader ("Familiar ↔ Explore", Similar: "Close ↔ Wide"), prior-art b.8. Drag and tap run on
// the UI thread (gesture-handler 3 hooks + Reanimated); JS hears only the final value.

import { memo, useEffect } from 'react';
import { StyleSheet, View, type AccessibilityActionEvent, type LayoutChangeEvent } from 'react-native';
import { GestureDetector, useCompetingGestures, usePanGesture, useTapGesture } from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, useSharedValue } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { AppText, colors, haptics, palette } from '@/ui';

import { varietyFromX } from './view';

export interface VarietySliderProps {
  value: number;
  labels: readonly [string, string];
  onChange(value: number): void;
  disabled?: boolean;
}

const TRACK = 4;
const THUMB = 18;
const STEP = 5;

function VarietySliderImpl({ value, labels, onChange, disabled = false }: VarietySliderProps) {
  const themedStyles = useThemedStyles(styles);
  const width = useSharedValue(0);
  const pos = useSharedValue(value);
  const dragging = useSharedValue(false);

  useEffect(() => {
    if (!dragging.get()) pos.set(value);
  }, [dragging, pos, value]);

  const commit = (v: number) => {
    if (v !== value) {
      haptics.selection();
      onChange(v);
    }
  };

  const pan = usePanGesture({
    enabled: !disabled,
    activeOffsetX: [-4, 4],
    failOffsetY: [-12, 12],
    onActivate: (e) => {
      'worklet';
      dragging.set(true);
      pos.set(varietyFromX(e.x - THUMB / 2, width.get(), STEP));
    },
    onUpdate: (e) => {
      'worklet';
      pos.set(varietyFromX(e.x - THUMB / 2, width.get(), STEP));
    },
    onDeactivate: () => {
      'worklet';
      dragging.set(false);
      scheduleOnRN(commit, pos.get());
    },
  });

  const tap = useTapGesture({
    enabled: !disabled,
    onActivate: (e) => {
      'worklet';
      const v = varietyFromX(e.x - THUMB / 2, width.get(), STEP);
      pos.set(v);
      scheduleOnRN(commit, v);
    },
  });

  const gesture = useCompetingGestures(pan, tap);

  const fill = useAnimatedStyle(() => ({ width: (pos.get() / 100) * width.get() }));
  const thumb = useAnimatedStyle(() => ({
    transform: [{ translateX: (pos.get() / 100) * width.get() - THUMB / 2 }, { scale: dragging.get() ? 1.2 : 1 }],
  }));

  const onLayout = (e: LayoutChangeEvent) => width.set(e.nativeEvent.layout.width);

  const onAction = (e: AccessibilityActionEvent) => {
    const delta = e.nativeEvent.actionName === 'increment' ? 10 : e.nativeEvent.actionName === 'decrement' ? -10 : 0;
    if (delta) commit(Math.max(0, Math.min(100, value + delta)));
  };

  return (
    <View style={disabled && themedStyles.disabled}>
      <GestureDetector gesture={gesture}>
        <View
          style={themedStyles.touch}
          accessible
          accessibilityRole="adjustable"
          accessibilityLabel={`Variety, ${labels[0]} to ${labels[1]}`}
          accessibilityValue={{ min: 0, max: 100, now: value }}
          accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
          onAccessibilityAction={onAction}
        >
          <View style={themedStyles.track} onLayout={onLayout}>
            <Animated.View style={[themedStyles.fill, fill]} />
            <Animated.View style={[themedStyles.thumb, thumb]} />
          </View>
        </View>
      </GestureDetector>
      <View style={themedStyles.labels}>
        <AppText variant="captionSmall">{labels[0]}</AppText>
        <AppText variant="captionSmall">{labels[1]}</AppText>
      </View>
    </View>
  );
}

export const VarietySlider = memo(VarietySliderImpl);

const styles = StyleSheet.create({
  disabled: { opacity: 0.45 },
  touch: { height: 32, justifyContent: 'center', paddingHorizontal: THUMB / 2 },
  track: { height: TRACK, borderRadius: TRACK / 2, backgroundColor: colors.track, justifyContent: 'center' },
  fill: { position: 'absolute', left: 0, top: 0, bottom: 0, borderRadius: TRACK / 2, backgroundColor: palette.pink },
  thumb: {
    position: 'absolute',
    left: 0,
    top: (TRACK - THUMB) / 2,
    width: THUMB,
    height: THUMB,
    borderRadius: THUMB / 2,
    backgroundColor: colors.text,
    borderWidth: 3,
    borderColor: palette.pink,
  },
  labels: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 2 },
});
