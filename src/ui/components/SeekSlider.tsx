// Now Playing seek bar: 3 pt track (white 22 %), pink fill, 12 pt pink thumb, times underneath (board1, Now Playing).
// Drag and tap run on the UI thread (gesture-handler 3 + Reanimated); JS only hears about scrub start, whole-second
// label changes (at most 10 per second, PERF-10) and the final seek. After release the chosen position is held until the player reports it, so the
// thumb never snaps back to the old position for a few frames.

import { memo, useEffect, useEffectEvent, useRef, useState } from 'react';
import { StyleSheet, View, type AccessibilityActionEvent, type LayoutChangeEvent, type StyleProp, type ViewStyle } from 'react-native';
import { GestureDetector, useCompetingGestures, usePanGesture, useTapGesture } from 'react-native-gesture-handler';
import Animated, { Easing, useAnimatedStyle, useReducedMotion, useSharedValue, withTiming, type SharedValue } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { haptics } from '../haptics';
import { fractionFromX, fractionOf, holdResolved, seekAccessibilityValue, secondsAt, shouldEmitScrubLabel, stepSeek, timeLabels } from '../seekModel';
import { colors, metrics, palette } from '../tokens';
import { useColorTheme } from '../theme';
import { themeColor } from '../themeModel';
import { AppText } from './AppText';

export interface SeekSliderProps {
  positionSec: number;
  /** 0 or less = unknown (slider disabled, end label shows a dash). */
  durationSec: number;
  bufferedSec?: number;
  /** Final position after a drag or tap. */
  onSeek: (sec: number) => void;
  onScrubStart?: () => void;
  /** After a scrub ends (committed or cancelled). */
  onScrubEnd?: () => void;
  /** e.g. live streams or `canSeek === false`. */
  disabled?: boolean;
  showTimes?: boolean;
  /** 'total' = "3:50" (Now Playing), 'remaining' = "-3:11" (live activity). */
  timeMode?: 'total' | 'remaining';
  trackHeight?: number;
  thumbSize?: number;
  fillColor?: string;
  trackColor?: string;
  thumbColor?: string;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

const SMOOTH_MS = 260;
/** Larger moves (seeks, track changes) snap instead of sliding. */
const SNAP_DELTA = 0.05;
const MAX_HOLD_MS = 2000;
const THUMB_ACTIVE_SCALE = 1.35;

interface TrackProps {
  progress: SharedValue<number>;
  scrubbing: SharedValue<boolean>;
  durationSec: number;
  bufferedFraction: number;
  enabled: boolean;
  trackHeight: number;
  thumbSize: number;
  fillColor: string;
  trackColor: string;
  thumbColor: string;
  onStart: () => void;
  onSecond: (sec: number) => void;
  onCommit: (sec: number) => void;
  onCancel: () => void;
}

/** The interactive part. Memoized separately so ~4 Hz position updates never rebuild the gestures. */
const SeekTrack = memo(function SeekTrack({
  progress,
  scrubbing,
  durationSec,
  bufferedFraction,
  enabled,
  trackHeight,
  thumbSize,
  fillColor,
  trackColor,
  thumbColor,
  onStart,
  onSecond,
  onCommit,
  onCancel,
}: TrackProps) {
  const width = useSharedValue(0);
  const lastSec = useSharedValue(-1);
  const lastEmitMs = useSharedValue(0);
  const reduced = useReducedMotion();

  const pan = usePanGesture({
    enabled,
    // Horizontal intent only: vertical swipes keep dismissing the player / scrolling the sheet.
    activeOffsetX: [-6, 6],
    failOffsetY: [-14, 14],
    onActivate: (e) => {
      'worklet';
      const f = fractionFromX(e.x, width.get());
      scrubbing.set(true);
      progress.set(f);
      const sec = secondsAt(f, durationSec);
      lastSec.set(Math.floor(sec));
      lastEmitMs.set(Date.now());
      scheduleOnRN(onStart);
      scheduleOnRN(onSecond, sec);
    },
    onUpdate: (e) => {
      'worklet';
      const f = fractionFromX(e.x, width.get());
      progress.set(f);
      const sec = secondsAt(f, durationSec);
      const now = Date.now();
      if (shouldEmitScrubLabel(sec, lastSec.get(), now, lastEmitMs.get())) {
        lastSec.set(Math.floor(sec));
        lastEmitMs.set(now);
        scheduleOnRN(onSecond, sec);
      }
    },
    onDeactivate: (e) => {
      'worklet';
      if (e.canceled) {
        scrubbing.set(false);
        scheduleOnRN(onCancel);
        return;
      }
      scheduleOnRN(onCommit, secondsAt(progress.get(), durationSec));
    },
  });

  const tap = useTapGesture({
    enabled,
    onActivate: (e) => {
      'worklet';
      const f = fractionFromX(e.x, width.get());
      progress.set(f);
      scheduleOnRN(onCommit, secondsAt(f, durationSec));
    },
  });

  const gesture = useCompetingGestures(pan, tap);

  // The fill is a full-width bar slid by a transform (no layout per frame); the clipped track hides the rest.
  const fillStyle = useAnimatedStyle(() => {
    const w = width.get();
    return { opacity: w > 0 ? 1 : 0, transform: [{ translateX: (progress.get() - 1) * w }] };
  });
  const thumbStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: progress.get() * width.get() - thumbSize / 2 },
      { scale: scrubbing.get() && !reduced ? THUMB_ACTIVE_SCALE : 1 },
    ],
  }));

  const onLayout = (e: LayoutChangeEvent) => width.set(e.nativeEvent.layout.width);
  const touchHeight = Math.max(metrics.seek.touch, thumbSize * THUMB_ACTIVE_SCALE);

  return (
    <GestureDetector gesture={gesture}>
      <View style={[styles.touch, { height: touchHeight }]} onLayout={onLayout}>
        <View style={[styles.track, { height: trackHeight, borderRadius: trackHeight / 2, backgroundColor: trackColor }]}>
          {bufferedFraction > 0 ? <View style={[styles.buffered, { width: `${bufferedFraction * 100}%` }]} /> : null}
          <Animated.View style={[styles.fill, { backgroundColor: fillColor, borderRadius: trackHeight / 2 }, fillStyle]} />
        </View>
        {enabled ? (
          <Animated.View
            style={[
              styles.thumb,
              { width: thumbSize, height: thumbSize, borderRadius: thumbSize / 2, top: (touchHeight - thumbSize) / 2, backgroundColor: thumbColor },
              thumbStyle,
            ]}
          />
        ) : null}
      </View>
    </GestureDetector>
  );
});

function SeekSliderImpl({
  positionSec,
  durationSec,
  bufferedSec,
  onSeek,
  onScrubStart,
  onScrubEnd,
  disabled = false,
  showTimes = true,
  timeMode = 'total',
  trackHeight = metrics.seek.track,
  thumbSize = metrics.seek.thumb,
  fillColor = colors.seekFill,
  trackColor = colors.track,
  thumbColor = palette.pink,
  style,
  testID,
}: SeekSliderProps) {
  const theme = useColorTheme();
  const reduced = useReducedMotion();
  const progress = useSharedValue(fractionOf(positionSec, durationSec));
  const scrubbing = useSharedValue(false);
  // Label override while scrubbing and while holding the released position.
  const [scrubSec, setScrubSec] = useState<number | null>(null);
  const hold = useRef<{ target: number; since: number } | null>(null);
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef({ positionSec, durationSec });
  useEffect(() => {
    latest.current = { positionSec, durationSec };
  }, [positionSec, durationSec]);

  const syncTo = (pos: number, dur: number, animate: boolean) => {
    const next = fractionOf(pos, dur);
    const cur = progress.get();
    if (!animate || reduced || next < cur || next - cur > SNAP_DELTA) progress.set(next);
    else progress.set(withTiming(next, { duration: SMOOTH_MS, easing: Easing.linear }));
  };

  const releaseHold = () => {
    if (holdTimer.current) clearTimeout(holdTimer.current);
    holdTimer.current = null;
    hold.current = null;
    setScrubSec(null);
    syncTo(latest.current.positionSec, latest.current.durationSec, false);
  };

  // Follow player position reports (an Effect Event: syncTo/releaseHold read refs and shared values, not deps).
  const onReported = useEffectEvent((pos: number, dur: number) => {
    if (scrubbing.get()) return;
    const h = hold.current;
    if (h) {
      if (!holdResolved(h.target, pos, Date.now() - h.since, { maxHoldMs: MAX_HOLD_MS })) return;
      releaseHold();
      return;
    }
    syncTo(pos, dur, true);
  });
  useEffect(() => {
    onReported(positionSec, durationSec);
  }, [positionSec, durationSec]);

  useEffect(
    () => () => {
      if (holdTimer.current) clearTimeout(holdTimer.current);
    },
    [],
  );

  const onStart = () => {
    haptics.selection();
    onScrubStart?.();
  };
  const onSecond = (sec: number) => setScrubSec(sec);
  const onCommit = (sec: number) => {
    scrubbing.set(false);
    hold.current = { target: sec, since: Date.now() };
    if (holdTimer.current) clearTimeout(holdTimer.current);
    // A failed seek on a paused player never reports a new position; stop holding anyway.
    holdTimer.current = setTimeout(releaseHold, MAX_HOLD_MS);
    setScrubSec(sec);
    onSeek(sec);
    onScrubEnd?.();
  };
  const onCancel = () => {
    setScrubSec(null);
    syncTo(latest.current.positionSec, latest.current.durationSec, false);
    onScrubEnd?.();
  };

  const enabled = !disabled && durationSec > 0;
  const shownSec = scrubSec ?? positionSec;
  const labels = timeLabels(shownSec, durationSec, timeMode);
  const bufferedFraction = bufferedSec !== undefined ? fractionOf(bufferedSec, durationSec) : 0;

  const onAccessibilityAction = (e: AccessibilityActionEvent) => {
    if (!enabled) return;
    const name = e.nativeEvent.actionName;
    if (name !== 'increment' && name !== 'decrement') return;
    const next = stepSeek(shownSec, durationSec, name === 'increment' ? 1 : -1);
    progress.set(fractionOf(next, durationSec));
    onCommit(next);
  };

  return (
    <View
      style={style}
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel="Playback position"
      accessibilityValue={{ text: seekAccessibilityValue(shownSec, durationSec) }}
      accessibilityState={{ disabled: !enabled }}
      accessibilityActions={enabled ? [{ name: 'increment' }, { name: 'decrement' }] : undefined}
      onAccessibilityAction={onAccessibilityAction}
      testID={testID}
    >
      <SeekTrack
        progress={progress}
        scrubbing={scrubbing}
        durationSec={durationSec}
        bufferedFraction={bufferedFraction}
        enabled={enabled}
        trackHeight={trackHeight}
        thumbSize={thumbSize}
        fillColor={themeColor(fillColor, theme)}
        trackColor={trackColor}
        thumbColor={themeColor(thumbColor, theme)}
        onStart={onStart}
        onSecond={onSecond}
        onCommit={onCommit}
        onCancel={onCancel}
      />
      {showTimes ? (
        <View style={styles.times} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
          <AppText variant="time">{labels.elapsed}</AppText>
          <AppText variant="time">{labels.end}</AppText>
        </View>
      ) : null}
    </View>
  );
}

export const SeekSlider = memo(SeekSliderImpl);

const styles = StyleSheet.create({
  touch: { justifyContent: 'center' },
  track: { width: '100%', overflow: 'hidden' },
  buffered: { position: 'absolute', left: 0, top: 0, bottom: 0, backgroundColor: 'rgba(255,255,255,0.14)' },
  fill: { position: 'absolute', left: 0, top: 0, bottom: 0, width: '100%' },
  thumb: { position: 'absolute', left: 0 },
  // Times sit ~7 pt under the track centre on the board (track y 539, time cap top ~548).
  times: { flexDirection: 'row', justifyContent: 'space-between', marginTop: -6 },
});
