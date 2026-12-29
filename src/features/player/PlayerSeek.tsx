import { useColorTheme, useThemedStyles } from '@/ui/theme';
// Pink seek bar with elapsed / total labels (board1: 3 pt track, 12 pt thumb).
// Position comes from useProgressStore (~4 Hz) and is interpolated on the UI thread; drags
// preview locally (the time label crosses to JS only when the whole second changes, at most
// 10 times a second: PERF-10) and seek once on release. Transcodes that cannot seek say so honestly instead of faking a jump.

import { memo, useEffect, useState } from 'react';
import { StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { scheduleOnRN, scheduleOnUI } from 'react-native-worklets';

import { player, usePlayerStore, useProgressStore } from '@/player';
import type { Live } from '@/player/devices';
import { sharedPlayback } from '@/player/outputs';
import { SeekSlider } from '@/ui/components/SeekSlider';
import { shouldEmitScrubLabel } from '@/ui/seekModel';

import { notify } from '../actions/notify';
import { remoteControl } from './deviceUi';
import { formatClock } from './format';
import { FONTS, NP, PLAYER_COLORS } from './look';
import { scrubSecond, seekFraction } from './np-logic';
import { PlaybackWaitLabel } from './PlaybackWaitLabel';
import { useLocalTrackGuard, useRemoteClock } from './useRemoteTrack';

/** Wall-clock ms on the UI runtime (gesture callbacks run there at event time, never during render). */
function nowMs(): number {
  'worklet';
  return Date.now();
}

const NO_SEEK_HINT = 'Seeking works once Navidrome has finished converting this song.';

function PlayerSeekImpl() {
  const themedStyles = useThemedStyles(styles);
  const theme = useColorTheme();
  const durationSec = usePlayerStore((s) => s.durationSec);
  const canSeek = usePlayerStore((s) => s.canSeek);
  const stillLocal = useLocalTrackGuard();
  const playing = usePlayerStore((s) => s.isPlaying);
  const positionSec = useProgressStore((s) => Math.floor(s.positionSec));
  const [width, setWidth] = useState(0);
  /** Whole second under the finger while scrubbing (null when not scrubbing). */
  const [preview, setPreview] = useState<number | null>(null);

  const frac = useSharedValue(0);
  const playbackFraction = useSharedValue(0);
  const dragging = useSharedValue(false);
  const w = useSharedValue(0);
  const dur = useSharedValue(durationSec);
  const lastSec = useSharedValue(-1);
  const lastEmit = useSharedValue(0);

  useEffect(() => {
    dur.value = durationSec;
  }, [durationSec, dur]);

  useEffect(() => {
    const follow = (seconds: number) => {
      'worklet';
      const target = durationSec > 0 ? Math.min(1, Math.max(0, seconds / durationSec)) : 0;
      playbackFraction.set(target);
      if (dragging.get()) return;
      const distance = target - frac.get();
      frac.set(playing && distance >= 0 && distance < 0.05
        ? withTiming(target, { duration: 260, easing: Easing.linear })
        : target);
    };
    scheduleOnUI(follow, useProgressStore.getState().positionSec);
    return useProgressStore.subscribe((next, previous) => {
      if (next.positionSec !== previous.positionSec) scheduleOnUI(follow, next.positionSec);
    });
  }, [durationSec, playing, frac, dragging, playbackFraction]);

  const commit = (f: number) => {
    if (!stillLocal()) return;
    setPreview(null);
    const d = usePlayerStore.getState().durationSec;
    if (d > 0 && usePlayerStore.getState().canSeek) void player.seekTo(f * d);
  };
  const explainNoSeek = () => notify(NO_SEEK_HINT);

  const pan = Gesture.Pan()
    .enabled(canSeek && durationSec > 0)
    .minDistance(0)
    .hitSlop({ top: 16, bottom: 16 })
    .onBegin((e) => {
      dragging.set(true);
      const f = seekFraction(e.x, w.value);
      frac.set(f);
      const sec = scrubSecond(f, dur.value);
      lastSec.set(sec);
      lastEmit.set(nowMs());
      scheduleOnRN(setPreview, sec);
    })
    .onUpdate((e) => {
      const f = seekFraction(e.x, w.value);
      frac.set(f);
      const sec = scrubSecond(f, dur.value);
      const now = nowMs();
      // A fast sweep crosses several seconds per frame; the label is bounded by wall-clock time.
      if (shouldEmitScrubLabel(sec, lastSec.value, now, lastEmit.value)) {
        lastSec.set(sec);
        lastEmit.set(now);
        scheduleOnRN(setPreview, sec);
      }
    })
    .onFinalize((_e, success) => {
      dragging.set(false);
      lastSec.set(-1);
      if (success) scheduleOnRN(commit, frac.value);
      else {
        frac.set(playbackFraction.get());
        scheduleOnRN(setPreview, null);
      }
    });

  const blockedTap = Gesture.Tap()
    .enabled(!canSeek && durationSec > 0)
    .onEnd(() => {
      scheduleOnRN(explainNoSeek);
    });

  // Reveal a full-width fill with a transform, keeping drag frames off the layout path.
  const fill = useAnimatedStyle(() => ({ transform: [{ translateX: (frac.value - 1) * w.value }] }));
  const thumb = useAnimatedStyle(() => ({ transform: [{ translateX: frac.value * w.value - NP.thumb / 2 }] }));

  const onLayout = (e: LayoutChangeEvent) => {
    const lw = e.nativeEvent.layout.width;
    w.set(lw);
    setWidth(lw);
  };

  // A position past the reported duration (metadata shorter than the file) never reads "3:57 / 3:22".
  const shownSec = preview != null ? preview : durationSec > 0 ? Math.min(positionSec, durationSec) : positionSec;

  return (
    <View>
      <GestureDetector gesture={Gesture.Exclusive(pan, blockedTap)}>
        <View
          style={themedStyles.touch}
          onLayout={onLayout}
          accessible
          accessibilityRole="adjustable"
          accessibilityLabel="Seek"
          accessibilityHint={canSeek ? undefined : NO_SEEK_HINT}
          accessibilityState={{ disabled: !canSeek }}
          accessibilityValue={{ min: 0, max: Math.round(durationSec), now: Math.round(shownSec), text: `${formatClock(shownSec)} of ${formatClock(durationSec)}` }}
          accessibilityActions={canSeek ? [{ name: 'increment' }, { name: 'decrement' }] : []}
          onAccessibilityAction={(e) => {
            if (!canSeek || !stillLocal()) return;
            const step = 10;
            if (e.nativeEvent.actionName === 'increment') void player.seekTo(Math.min(durationSec, useProgressStore.getState().positionSec + step));
            if (e.nativeEvent.actionName === 'decrement') void player.seekTo(Math.max(0, useProgressStore.getState().positionSec - step));
          }}
        >
          <View style={themedStyles.track}>
            <Animated.View style={[themedStyles.fill, !canSeek && themedStyles.fillDisabled, fill]} />
          </View>
          {width > 0 ? <Animated.View style={[themedStyles.thumb, { backgroundColor: theme.accent }, !canSeek && themedStyles.thumbDisabled, thumb]} /> : null}
        </View>
      </GestureDetector>
      <View style={themedStyles.times}>
        <Text style={themedStyles.time}>{formatClock(shownSec)}</Text>
        <PlaybackWaitLabel />
        <Text style={[themedStyles.time, themedStyles.totalTime]}>{durationSec > 0 ? formatClock(durationSec) : '–:––'}</Text>
      </View>
    </View>
  );
}

export const PlayerSeek = memo(PlayerSeekImpl);

// The shared slider holds a released thumb until the coordinator acknowledges the
// seek, including when the output is paused. Ticks only render this small subtree.
export function RemoteSeek({ state }: { state: Live }) {
  const [position, setPosition] = useState(state.position);
  useRemoteClock(state, setPosition);
  return (
    <SeekSlider
      positionSec={(state.playing ? position : state.position) / 1000}
      durationSec={state.duration / 1000}
      onSeek={seconds => void remoteControl(sharedPlayback(), state, 'seek', seconds)}
      style={styles.remote}
      testID="shared-position"
    />
  );
}

const styles = StyleSheet.create({
  // Match PlayerSeek's 12 pt rail and 14 pt time row, preserving the slider's touch area.
  remote: { marginTop: -10, marginBottom: -4 },
  touch: { height: NP.sliderHeight, justifyContent: 'center' },
  track: { height: NP.trackHeight, borderRadius: NP.trackHeight, backgroundColor: PLAYER_COLORS.track, overflow: 'hidden' },
  fill: { height: '100%', width: '100%', backgroundColor: PLAYER_COLORS.accentDeep, borderRadius: NP.trackHeight },
  thumb: {
    position: 'absolute',
    left: 0,
    top: (NP.sliderHeight - NP.thumb) / 2,
    width: NP.thumb,
    height: NP.thumb,
    borderRadius: NP.thumb / 2,
    backgroundColor: PLAYER_COLORS.accent,
  },
  thumbDisabled: { backgroundColor: 'rgba(255,255,255,0.5)' },
  fillDisabled: { opacity: 0.6 },
  times: { flexDirection: 'row', justifyContent: 'space-between', marginTop: NP.timeGap, minHeight: NP.timeLine },
  time: { flex: 1, fontFamily: FONTS.regular, fontSize: NP.timeSize, lineHeight: NP.timeLine, color: PLAYER_COLORS.textTertiary, fontVariant: ['tabular-nums'] },
  totalTime: { textAlign: 'right' },
});
