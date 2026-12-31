// Only send the final app gain. A vertical swipe must scroll the sheet without
// changing the volume of a speaker under the finger.
import { useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { GestureDetector, useCompetingGestures, usePanGesture, useTapGesture } from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, useSharedValue } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import type { Device, Live } from '@/player/devices';
import { sharedPlayback } from '@/player/outputs';
import { volumeKeys } from '@/player/volumeKeys';
import { Icon } from '@/ui/icons';
import { fractionFromX } from '@/ui/seekModel';
import { typography } from '@/ui/typography';

import { adjustVolume, deviceName } from './deviceUi';
import { PLAYER_COLORS as c } from './look';

const RADIUS = 5;

export function DeviceVolume({ state, item }: { state: Live; item: Device }) {
  const width = useSharedValue(0);
  const pos = useSharedValue(item.volume);
  const dragging = useSharedValue(false);
  const [requested, setRequested] = useState<number | null>(null);
  const seq = useRef(0);
  const value = requested ?? item.volume;

  useEffect(() => {
    if (!dragging.get()) pos.set(value);
  }, [value, pos, dragging]);

  const commit = (level: number) => {
    const request = adjustVolume(sharedPlayback(), state, item, level, requested);
    if (!request) {
      pos.set(value);
      return;
    }
    volumeKeys.cancel();
    const latest = ++seq.current;
    setRequested(level);
    void request.finally(() => {
      if (seq.current === latest) setRequested(null);
    });
  };
  const levelAt = (x: number) => {
    'worklet';
    return Math.round(fractionFromX(x - RADIUS, width.get()) * 100);
  };
  const pan = usePanGesture({
    activeOffsetX: [-5, 5],
    failOffsetY: [-10, 10],
    onActivate: e => {
      'worklet';
      dragging.set(true);
      pos.set(levelAt(e.x));
    },
    onUpdate: e => {
      'worklet';
      pos.set(levelAt(e.x));
    },
    onDeactivate: e => {
      'worklet';
      dragging.set(false);
      if (e.canceled) pos.set(value);
      else scheduleOnRN(commit, pos.get());
    },
  });
  const tap = useTapGesture({
    onActivate: e => {
      'worklet';
      scheduleOnRN(commit, levelAt(e.x));
    },
  });
  const gestures = useCompetingGestures(pan, tap);
  const fill = useAnimatedStyle(() => ({ transform: [{ translateX: (pos.get() / 100 - 1) * width.get() }] }));
  const thumb = useAnimatedStyle(() => ({
    transform: [{ translateX: pos.get() / 100 * width.get() - RADIUS }, { scale: dragging.get() ? 1.35 : 1 }],
  }));
  return (
    <View style={styles.row} accessible accessibilityRole="adjustable"
      accessibilityLabel={'Volume on ' + deviceName(state, item.id)}
      accessibilityValue={{ min: 0, max: 100, now: value, text: value + '%' }}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={e => {
        const op = e.nativeEvent.actionName;
        if (op === 'increment') commit(Math.min(100, value + 5));
        if (op === 'decrement') commit(Math.max(0, value - 5));
      }}>
      <View style={styles.icon}><Icon name="volume" size={16} color={c.iconSoft} /></View>
      <GestureDetector gesture={gestures}>
        <View style={styles.touch}>
          <View style={styles.rail} onLayout={e => width.set(e.nativeEvent.layout.width)}>
            <View style={styles.track}>
              <Animated.View style={[styles.fill, fill]} />
            </View>
            <Animated.View style={[styles.thumb, thumb]} />
          </View>
        </View>
      </GestureDetector>
      <Text style={styles.level}>{value}%</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 8 },
  icon: { width: 24, alignItems: 'center' },
  touch: { flex: 1, height: 48, justifyContent: 'center', paddingHorizontal: RADIUS },
  rail: { height: 4, justifyContent: 'center' },
  track: { height: 4, borderRadius: 2, backgroundColor: c.track, overflow: 'hidden' },
  fill: { ...StyleSheet.absoluteFill, backgroundColor: c.accent },
  thumb: { position: 'absolute', left: 0, width: 2 * RADIUS, height: 2 * RADIUS, borderRadius: RADIUS, backgroundColor: c.text },
  level: { ...typography.rowMeta, minWidth: 38, textAlign: 'right', color: c.textSecondary },
});
