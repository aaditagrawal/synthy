// One upcoming queue row on the Queue screen: long-press drag to reorder (UI-thread only; JS is
// called once at drag start, on each slot change for a haptic tick, and once at release), swipe left
// to remove, tap to play, ⋯ for song actions, and screen-reader Move up / Move down / Remove actions.

import { memo, useEffect, useMemo } from 'react';
import { StyleSheet, Text, useWindowDimensions, View, type AccessibilityActionEvent } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, useSharedValue, withSpring, withTiming, type SharedValue } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import type { SongRow } from '@/db/repo/songs';
import type { QueueItem } from '@/player/types';
import { haptics } from '@/ui/haptics';
import { Icon } from '@/ui/icons';
import { colors } from '@/ui/tokens';
import { fonts } from '@/ui/typography';

import { QueueRow } from './QueueRow';
import { dragTarget, shiftForRow } from './queueOps';

export const QUEUE_ROW_H = 68;
export const QUEUE_PAD_X = 16;
const LONG_PRESS_MS = 260;
const SWIPE_REMOVE_PX = 110;

/** Drag state shared by every upcoming row and the screen (all UI-thread values). */
export interface QueueDragState {
  /** Dragged upcoming position, -1 when idle. */
  pos: SharedValue<number>;
  /** Slot the dragged row would drop into. */
  to: SharedValue<number>;
  /** Number of upcoming rows when the drag started (bounds the target slot). */
  count: SharedValue<number>;
  /** Finger translation since the drag started (drives the floating row). */
  dy: SharedValue<number>;
  /** List scroll applied by auto-scroll during this drag. */
  scroll: SharedValue<number>;
  /** Finger y inside the list viewport. */
  fingerY: SharedValue<number>;
  /** Dragged row top inside the list viewport when the drag started. */
  grabTop: SharedValue<number>;
  /** List viewport top in window coordinates. */
  viewTop: SharedValue<number>;
  /** The floating copy is mounted (hide the original slot only then, no blank frame). */
  ghostReady: SharedValue<boolean>;
  /** Finger lifted; the floating row is settling. */
  releasing: SharedValue<boolean>;
}

export function useQueueDragState(): QueueDragState {
  const pos = useSharedValue(-1);
  const to = useSharedValue(-1);
  const count = useSharedValue(0);
  const dy = useSharedValue(0);
  const scroll = useSharedValue(0);
  const fingerY = useSharedValue(0);
  const grabTop = useSharedValue(0);
  const viewTop = useSharedValue(0);
  const ghostReady = useSharedValue(false);
  const releasing = useSharedValue(false);
  return useMemo(
    () => ({ pos, to, count, dy, scroll, fingerY, grabTop, viewTop, ghostReady, releasing }),
    [pos, to, count, dy, scroll, fingerY, grabTop, viewTop, ghostReady, releasing],
  );
}

function tick() {
  haptics.selection();
}

export interface QueueDragRowProps {
  item: QueueItem;
  /** Absolute queue index. */
  index: number;
  /** Position among upcoming rows. */
  pos: number;
  count: number;
  song: SongRow | undefined;
  drag: QueueDragState;
  onDragStart(pos: number): void;
  /** Called once the floating row settled: `to === pos` means no move. */
  onDragRelease(pos: number, to: number): void;
  /** Removes the occurrence; false when it is no longer removable (row springs back). */
  onRemove(occurrenceId: string): boolean;
  onStep(occurrenceId: string, dir: -1 | 1): void;
  onPress(index: number): void;
  onMore(index: number): void;
}

function QueueDragRowImpl({ item, index, pos, count, song, drag, onDragStart, onDragRelease, onRemove, onStep, onPress, onMore }: QueueDragRowProps) {
  const { width } = useWindowDimensions();
  const x = useSharedValue(0);
  /**
   * This cell owns the running drag. Tied to the component instance, not the item: FlashList may
   * recycle the cell for another item while auto-scroll moves the dragged slot off screen, and the
   * native gesture keeps running on the same view. Everything else comes from the shared drag state.
   */
  const owner = useSharedValue(false);
  const occ = item.occurrenceId;

  // FlashList recycles cells: a recycled cell must not keep a previous row's swipe offset.
  useEffect(() => {
    x.set(0);
  }, [occ, x]);

  const remove = () => {
    if (!onRemove(occ)) x.set(withSpring(0, { damping: 20, stiffness: 260 }));
  };

  const longPan = Gesture.Pan()
    .activateAfterLongPress(LONG_PRESS_MS)
    .onStart((e) => {
      if (drag.pos.value >= 0) return; // another finger is already dragging
      owner.set(true);
      drag.releasing.set(false);
      drag.ghostReady.set(false);
      drag.scroll.set(0);
      drag.dy.set(0);
      drag.to.set(pos);
      drag.count.set(count);
      drag.fingerY.set(e.absoluteY - drag.viewTop.value);
      drag.grabTop.set(e.absoluteY - e.y - drag.viewTop.value);
      drag.pos.set(pos);
      scheduleOnRN(onDragStart, pos);
    })
    .onUpdate((e) => {
      const from = drag.pos.value;
      if (!owner.value || from < 0 || drag.releasing.value) return;
      drag.dy.set(e.translationY);
      drag.fingerY.set(e.absoluteY - drag.viewTop.value);
      const t = dragTarget(from, e.translationY + drag.scroll.value, QUEUE_ROW_H, 0, drag.count.value - 1);
      if (t !== drag.to.value) {
        drag.to.set(t);
        scheduleOnRN(tick);
      }
    })
    .onEnd((_e, success) => {
      if (!owner.value) return;
      owner.set(false);
      const from = drag.pos.value;
      if (from < 0 || drag.releasing.value) return; // drag was voided meanwhile
      drag.releasing.set(true);
      const to = success ? drag.to.value : from;
      drag.to.set(to);
      const settle = (to - from) * QUEUE_ROW_H - drag.scroll.value;
      drag.dy.set(
        withTiming(settle, { duration: 150 }, () => {
          scheduleOnRN(onDragRelease, from, to);
        }),
      );
    });

  const swipe = Gesture.Pan()
    .activeOffsetX([-18, 100_000])
    .failOffsetY([-12, 12])
    .onUpdate((e) => {
      if (drag.pos.value >= 0) return;
      x.set(Math.min(0, e.translationX));
    })
    .onEnd((e, success) => {
      if (success && drag.pos.value < 0 && (e.translationX < -SWIPE_REMOVE_PX || e.velocityX < -900)) {
        x.set(
          withTiming(-width, { duration: 160 }, (finished) => {
            if (finished) scheduleOnRN(remove);
          }),
        );
      } else {
        x.set(withSpring(0, { damping: 20, stiffness: 260 }));
      }
    });

  const cellStyle = useAnimatedStyle(() => {
    const from = drag.pos.value;
    if (from < 0) return { opacity: 1, transform: [{ translateY: 0 }] };
    const shift = shiftForRow(pos, from, drag.to.value) * QUEUE_ROW_H;
    return {
      opacity: from === pos && drag.ghostReady.value ? 0 : 1,
      transform: [{ translateY: withTiming(shift, { duration: 160 }) }],
    };
  });
  const rowStyle = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }] }));
  const revealStyle = useAnimatedStyle(() => ({ opacity: Math.min(1, -x.value / 80) }));

  const actions = [
    ...(pos > 0 ? [{ name: 'moveUp', label: 'Move up' }] : []),
    ...(pos < count - 1 ? [{ name: 'moveDown', label: 'Move down' }] : []),
    { name: 'remove', label: 'Remove from queue' },
  ];
  const onAction = (e: AccessibilityActionEvent) => {
    const name = e.nativeEvent.actionName;
    if (name === 'moveUp') onStep(occ, -1);
    else if (name === 'moveDown') onStep(occ, 1);
    else if (name === 'remove') onRemove(occ);
  };

  return (
    <Animated.View style={[styles.cell, cellStyle]}>
      <Animated.View style={[styles.removeReveal, revealStyle]} pointerEvents="none" importantForAccessibility="no-hide-descendants">
        <Icon name="trash" size={20} color={colors.danger} />
        <Text style={styles.removeText}>Remove</Text>
      </Animated.View>
      <GestureDetector gesture={Gesture.Race(longPan, swipe)}>
        <Animated.View style={[styles.rowInner, rowStyle]}>
          <QueueRow
            song={song}
            index={index}
            recyclingKey={occ}
            onPress={onPress}
            onMore={onMore}
            showLike
            accessibilityActions={actions}
            onAccessibilityAction={onAction}
            accessibilityHint="Plays this song. Hold to drag, or use actions to move or remove it."
            trailing={
              <View style={styles.grip} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
                <Icon name="grip" size={18} color={colors.iconTertiary} />
              </View>
            }
          />
        </Animated.View>
      </GestureDetector>
    </Animated.View>
  );
}

export const QueueDragRow = memo(QueueDragRowImpl);

/** Floating copy that follows the finger (rendered by the screen above the list). */
export function QueueDragGhost({ song, occurrenceId, index, drag, viewportH }: { song: SongRow | undefined; occurrenceId: string; index: number; drag: QueueDragState; viewportH: SharedValue<number> }) {
  const style = useAnimatedStyle(() => {
    const top = drag.grabTop.value + drag.dy.value;
    const max = Math.max(0, viewportH.value - QUEUE_ROW_H);
    const y = top < 0 ? 0 : top > max ? max : top;
    return { transform: [{ translateY: y }, { scale: 1.02 }] };
  });
  return (
    <Animated.View pointerEvents="none" style={[styles.ghost, style]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <QueueRow
        song={song}
        index={index}
        recyclingKey={`ghost:${occurrenceId}`}
        trailing={
          <View style={styles.grip}>
            <Icon name="grip" size={18} color={colors.textSecondary} />
          </View>
        }
      />
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  cell: { height: QUEUE_ROW_H, justifyContent: 'center' },
  rowInner: { paddingHorizontal: QUEUE_PAD_X, height: QUEUE_ROW_H, justifyContent: 'center' },
  removeReveal: {
    position: 'absolute',
    right: QUEUE_PAD_X,
    top: 0,
    bottom: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  removeText: { fontFamily: fonts.medium, fontSize: 13, color: colors.danger },
  grip: { width: 28, alignItems: 'center', justifyContent: 'center' },
  ghost: {
    position: 'absolute',
    top: 0,
    left: 8,
    right: 8,
    height: QUEUE_ROW_H,
    paddingHorizontal: QUEUE_PAD_X - 8,
    justifyContent: 'center',
    borderRadius: 14,
    backgroundColor: colors.surfaceRaised,
    shadowColor: '#000',
    shadowOpacity: 0.45,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 8 },
    elevation: 12,
  },
});
