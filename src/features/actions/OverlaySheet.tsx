// Bottom sheet used by the action menus and the player sheets (lyrics, quality, share).
// Slides up on the UI thread, drags down to dismiss from the handle/header, closes on backdrop
// tap and Android back. `modal` renders it in a native Modal so it sits above every screen.

import { memo, useEffect, useState, type ReactNode } from 'react';
import { Modal, Pressable, StyleSheet, useWindowDimensions, View, type StyleProp, type ViewStyle } from 'react-native';
import { GestureDetector, GestureHandlerRootView, usePanGesture } from 'react-native-gesture-handler';
import Animated, { cancelAnimation, Easing, useAnimatedStyle, useSharedValue, withSpring, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { metrics, radii, spacing } from '@/ui/tokens';

export interface OverlaySheetProps {
  visible: boolean;
  onClose(): void;
  children: ReactNode;
  /** Draggable top area (handle + title). Defaults to a plain handle. */
  header?: ReactNode;
  /** Fixed sheet height; content-sized when omitted (capped at 92% of the window). */
  height?: number;
  modal?: boolean;
  /** Sheet surface (background, radius overrides, …). */
  sheetStyle?: StyleProp<ViewStyle>;
  /** Rendered behind the content inside the sheet (e.g. gradient glows). */
  background?: ReactNode;
  backdropOpacity?: number;
  /** Extra bottom padding beyond the safe area. */
  bottomPadding?: number;
  accessibilityLabel?: string;
  /** Ignore presses on moving rows until the entrance transition has finished. */
  waitForOpen?: boolean;
}

const OPEN_MS = 260;
const CLOSE_MS = 200;

// The owner can clear its subject as soon as it closes. Keep the last rendered
// contents during the exit so the sheet does not collapse or flash a loading spinner.
const SheetContents = memo(function SheetContents({ children }: { visible: boolean; children: ReactNode }) {
  return <>{children}</>;
}, (previous, next) => !next.visible || (previous.visible && previous.children === next.children));

export function SheetHandle({ color = 'rgba(255,255,255,0.28)' }: { color?: string }) {
  return (
    <View style={styles.handleArea}>
      <View style={[styles.handle, { backgroundColor: color }]} />
    </View>
  );
}

export function OverlaySheet({
  visible,
  onClose,
  children,
  header,
  height,
  modal = false,
  sheetStyle,
  background,
  backdropOpacity = 0.55,
  bottomPadding = 0,
  accessibilityLabel,
  waitForOpen = false,
}: OverlaySheetProps) {
  const { height: winH } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [mounted, setMounted] = useState(visible);
  const [ready, setReady] = useState(!waitForOpen);
  // Mount as soon as `visible` turns on (state adjusted during render, not in an effect).
  if (visible && !mounted) setMounted(true);
  if (!visible && waitForOpen && ready) setReady(false);
  const closed = useSharedValue(1);
  const dragStart = useSharedValue(0);
  const sheetH = useSharedValue(height ?? winH);

  useEffect(() => {
    if (visible) {
      closed.set(withTiming(0, { duration: OPEN_MS, easing: Easing.out(Easing.cubic) }, (done) => {
        if (done && waitForOpen) scheduleOnRN(setReady, true);
      }));
    } else if (mounted) {
      closed.set(
        withTiming(1, { duration: CLOSE_MS, easing: Easing.in(Easing.cubic) }, (done) => {
          if (done) scheduleOnRN(setMounted, false);
        }),
      );
    }
  }, [visible, mounted, closed, waitForOpen]);

  const drag = usePanGesture({
    activeOffsetY: [-6, 6],
    enabled: visible && (!waitForOpen || ready),
    onActivate: () => {
      'worklet';
      cancelAnimation(closed);
      dragStart.set(closed.get());
    },
    onUpdate: (e) => {
      'worklet';
      closed.set(Math.min(1, Math.max(0, dragStart.get() + e.translationY / Math.max(1, sheetH.get()))));
    },
    onDeactivate: (e) => {
      'worklet';
      if (!e.canceled && (e.translationY > Math.min(140, sheetH.get() * 0.3) || e.velocityY > 900)) {
        scheduleOnRN(onClose);
      } else {
        closed.set(withSpring(0, { damping: 28, stiffness: 320, overshootClamping: true }));
      }
    },
  });

  const sheetAnim = useAnimatedStyle(() => ({ transform: [{ translateY: closed.get() * sheetH.get() }] }));
  const backdropAnim = useAnimatedStyle(() => ({ opacity: (1 - closed.get()) * backdropOpacity }));

  if (!mounted) return null;

  const maxH = winH * 0.92;
  const body = (
    <View style={StyleSheet.absoluteFill} pointerEvents={visible ? "box-none" : "none"} importantForAccessibility={visible ? "auto" : "no-hide-descendants"} accessibilityElementsHidden={!visible}>
      <Animated.View style={[styles.backdrop, backdropAnim]}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityRole="button" accessibilityLabel="Close" />
      </Animated.View>
      <Animated.View
        pointerEvents={waitForOpen && !ready ? 'box-only' : 'auto'}
        accessibilityElementsHidden={waitForOpen && !ready}
        importantForAccessibility={waitForOpen && !ready ? 'no-hide-descendants' : 'auto'}
        style={[
          styles.sheet,
          height != null ? { height } : { maxHeight: maxH },
          { paddingBottom: insets.bottom + bottomPadding },
          sheetStyle,
          sheetAnim,
        ]}
        onLayout={(e) => {
          sheetH.set(e.nativeEvent.layout.height);
        }}
        accessibilityViewIsModal
        accessibilityLabel={accessibilityLabel}
      >
        {background}
        <GestureDetector gesture={drag}>
          <View collapsable={false} style={styles.header}><SheetContents visible={visible}>{header ?? <SheetHandle />}</SheetContents></View>
        </GestureDetector>
        <SheetContents visible={visible}>{children}</SheetContents>
      </Animated.View>
    </View>
  );

  if (!modal) return body;
  return (
    <Modal visible transparent animationType="none" statusBarTranslucent navigationBarTranslucent onRequestClose={onClose}>
      <GestureHandlerRootView style={styles.root}>{body}</GestureHandlerRootView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  backdrop: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: '#000' },
  sheet: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    borderTopLeftRadius: radii.sheet,
    borderTopRightRadius: radii.sheet,
    backgroundColor: '#211E22',
    overflow: 'hidden',
  },
  // Same handle row as the shared src/ui Sheet (26 pt row, 40 × 4 handle).
  handleArea: { height: 26, paddingTop: spacing.xs, alignItems: 'center', justifyContent: 'center' },
  header: { zIndex: 1, flexShrink: 0 },
  handle: { width: metrics.sheetHandle.width, height: metrics.sheetHandle.height, borderRadius: 2 },
});
