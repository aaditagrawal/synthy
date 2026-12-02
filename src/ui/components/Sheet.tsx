// Draggable bottom sheet (Up Next, Lyrics, action menus). The visible height lives in a shared value: dragging,
// snapping and the backdrop fade all run on the UI thread (gesture-handler 3 + Reanimated 4). Without snap points the
// sheet sizes to its content (capped at 92 % of the window). Modal presentation renders in a native Modal so it sits
// above the tab bar and every screen; Android back, backdrop tap, drag down and the iOS escape gesture dismiss it.

import { memo, useEffect, useEffectEvent, useRef, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, useWindowDimensions, View, type AccessibilityActionEvent, type LayoutChangeEvent, type StyleProp, type ViewStyle } from 'react-native';
import { GestureDetector, GestureHandlerRootView, usePanGesture } from 'react-native-gesture-handler';
import Animated, { cancelAnimation, useAnimatedStyle, useSharedValue, withSpring, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { scheduleOnRN } from 'react-native-worklets';

import { haptics } from '../haptics';
import { backdropProgress, clampSnapIndex, dragHeight, releaseTarget, resolveSnapPoints, type SnapPoint } from '../sheetModel';
import { colors, metrics, motion, radii, spacing } from '../tokens';
import { AppText, useTitleLines } from './AppText';
import { FrostedSurface } from './FrostedSurface';

export type SheetVariant = 'solid' | 'glass' | 'lyrics';

export interface SheetProps {
  visible: boolean;
  /** Called on backdrop tap, Android back, iOS escape and after a drag-down dismissal. */
  onClose: () => void;
  children?: React.ReactNode;
  /** Heights in pt or "%" of the window; omit to size to content. */
  snapPoints?: readonly SnapPoint[];
  /** Index into the resolved snap points to open at (default 0, the lowest). */
  initialSnap?: number;
  onSnapChange?: (index: number) => void;
  /** After the close animation finished and the sheet unmounted its content. */
  onDismissed?: () => void;
  /** Sheet title row under the handle ("Up Next", "Lyrics"). */
  title?: string;
  /** Trailing element of the title row ("See all"). */
  headerRight?: React.ReactNode;
  /** Custom header (replaces the title row); part of the drag area. */
  header?: React.ReactNode;
  handle?: boolean;
  /** false keeps the sheet open until the owner closes it (no backdrop/back/drag dismissal). */
  dismissible?: boolean;
  backdrop?: boolean;
  /** 'solid' (#242326, action menus), 'glass' (Up Next), 'lyrics' (#333 + rose/blue glow). */
  variant?: SheetVariant;
  /** Wrap children in a ScrollView; dragging is then limited to the handle + header. */
  scrollable?: boolean;
  /** 'modal' (default) renders in a native Modal; 'inline' renders absolutely inside the parent. */
  presentation?: 'modal' | 'inline';
  /** Horizontal inset of the sheet (Up Next floats 16 pt in from the edges). */
  inset?: number;
  /** Fraction of the window the sheet may cover (default 0.92). */
  maxHeightRatio?: number;
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
  contentStyle?: StyleProp<ViewStyle>;
  testID?: string;
}

const CLOSE_MS = 200;
/** Extra body below the screen edge so an upward overdrag never reveals a gap. */
const OVERDRAG = 160;

function SheetImpl({
  visible,
  onClose,
  children,
  snapPoints,
  initialSnap = 0,
  onSnapChange,
  onDismissed,
  title,
  headerRight,
  header,
  handle = true,
  dismissible = true,
  backdrop = true,
  variant = 'solid',
  scrollable = false,
  presentation = 'modal',
  inset = 0,
  maxHeightRatio = 0.92,
  accessibilityLabel,
  style,
  contentStyle,
  testID,
}: SheetProps) {
  const win = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [mounted, setMounted] = useState(visible);
  const [contentHeight, setContentHeight] = useState(0);
  /** Snap index mirrored into state only for the handle's spoken value. */
  const [a11ySnap, setA11ySnap] = useState(0);
  const titleLines = useTitleLines();
  const height = useSharedValue(0);
  const startHeight = useSharedValue(0);
  const opened = useRef(false);
  const snapIndex = useRef(0);

  const maxHeight = Math.round(win.height * maxHeightRatio);
  const auto = !snapPoints || snapPoints.length === 0;
  const snaps = auto ? (contentHeight > 0 ? [Math.min(contentHeight, maxHeight)] : []) : resolveSnapPoints(snapPoints, maxHeight);
  const tallest = snaps.length ? snaps[snaps.length - 1] : 0;
  const snapsKey = snaps.join(',');
  const spring = motion.sheetSpring;

  const finishClose = () => {
    opened.current = false;
    setMounted(false);
    onDismissed?.();
  };

  // Mount as soon as `visible` turns on (state adjusted during render, no extra effect pass).
  if (visible && !mounted) setMounted(true);

  // Close with `visible`: animate out, then unmount. Effect Events read the latest values without re-running the
  // effects on unrelated renders (no hooks-rule suppressions, so the React Compiler optimizes this component).
  const animateOut = useEffectEvent(() => {
    if (!mounted) return;
    height.set(
      withTiming(0, { duration: CLOSE_MS }, (finished) => {
        if (finished) scheduleOnRN(finishClose);
      }),
    );
  });
  useEffect(() => {
    if (!visible) animateOut();
  }, [visible]);

  // Animate in once the snap points are known; follow content/snap changes while open.
  const settle = useEffectEvent(() => {
    if (!visible || !mounted || snaps.length === 0) return;
    if (!opened.current) {
      opened.current = true;
      snapIndex.current = clampSnapIndex(initialSnap, snaps.length);
      setA11ySnap(snapIndex.current);
      height.set(0);
    } else {
      snapIndex.current = clampSnapIndex(snapIndex.current, snaps.length);
    }
    height.set(withSpring(snaps[snapIndex.current], spring));
  });
  useEffect(() => {
    settle();
  }, [visible, mounted, snapsKey]);

  const onSnapped = (index: number) => {
    if (index !== snapIndex.current) haptics.selection();
    snapIndex.current = index;
    onSnapChange?.(index);
  };
  const onDragSnapped = (index: number) => {
    onSnapped(index);
    setA11ySnap(index);
  };
  const onDragDismiss = () => {
    finishClose();
    onClose();
  };
  // Screen-reader equivalent of dragging the handle: step between snap points, or close from the lowest one.
  const snapTo = (index: number) => {
    const i = clampSnapIndex(index, snaps.length);
    if (i < 0) return;
    height.set(withSpring(snaps[i], spring));
    onSnapped(i);
    setA11ySnap(i);
  };
  const onHandleAction = (e: AccessibilityActionEvent) => {
    const name = e.nativeEvent.actionName;
    const current = snapIndex.current;
    if (name === 'increment') snapTo(current + 1);
    else if (name === 'decrement') {
      if (current > 0) snapTo(current - 1);
      else if (dismissible) onClose();
    } else if (name === 'activate' && dismissible) onClose();
  };

  const minHeight = dismissible ? 0 : (snaps[0] ?? 0);
  const pan = usePanGesture({
    enabled: mounted && snaps.length > 0,
    activeOffsetY: [-8, 8],
    failOffsetX: [-24, 24],
    onActivate: () => {
      'worklet';
      cancelAnimation(height);
      startHeight.set(height.get());
    },
    onUpdate: (e) => {
      'worklet';
      height.set(dragHeight(startHeight.get(), e.translationY, tallest, minHeight));
    },
    onDeactivate: (e) => {
      'worklet';
      const index = releaseTarget(height.get(), e.velocityY, snaps, { dismissible });
      if (index < 0) {
        height.set(
          withTiming(0, { duration: CLOSE_MS }, (finished) => {
            if (finished) scheduleOnRN(onDragDismiss);
          }),
        );
        return;
      }
      height.set(withSpring(snaps[index], { ...spring, velocity: -e.velocityY }));
      scheduleOnRN(onDragSnapped, index);
    },
  });

  const bodyStyle = useAnimatedStyle(() => ({ transform: [{ translateY: tallest - height.get() }] }));
  const backdropStyle = useAnimatedStyle(() => ({ opacity: backdropProgress(height.get(), snaps[0] ?? 1) }));

  if (!mounted) return null;

  const onContentLayout = auto
    ? (e: LayoutChangeEvent) => {
        const h = Math.round(e.nativeEvent.layout.height);
        if (Math.abs(h - contentHeight) > 1) setContentHeight(h);
      }
    : undefined;

  const requestClose = dismissible ? onClose : undefined;

  const headerBlock =
    handle || header || title ? (
      <View style={styles.headerArea}>
        {handle ? (
          <View
            style={styles.handleRow}
            accessible={snaps.length > 1 || dismissible}
            accessibilityRole="adjustable"
            accessibilityLabel={`${accessibilityLabel ?? title ?? 'Sheet'} handle`}
            accessibilityValue={{ text: snaps.length > 1 ? (a11ySnap >= snaps.length - 1 ? 'Expanded' : 'Collapsed') : 'Open' }}
            accessibilityHint={dismissible ? 'Swipe up or down to resize. Double tap to close.' : undefined}
            accessibilityActions={[
              ...(snaps.length > 1 ? [{ name: 'increment', label: 'Expand' }] : []),
              ...(snaps.length > 1 || dismissible ? [{ name: 'decrement', label: dismissible ? 'Collapse or close' : 'Collapse' }] : []),
              ...(dismissible ? [{ name: 'activate', label: 'Close' }] : []),
            ]}
            onAccessibilityAction={onHandleAction}
          >
            <View style={styles.handle} />
          </View>
        ) : null}
        {header ??
          (title ? (
            <View style={styles.titleRow}>
              <AppText variant="sheetTitle" accessibilityRole="header" numberOfLines={titleLines} style={styles.title}>
                {title}
              </AppText>
              {headerRight}
            </View>
          ) : null)}
      </View>
    ) : null;

  const bottomPad = insets.bottom + spacing.md;
  const body = scrollable ? (
    <ScrollView
      style={auto ? styles.shrink : styles.flex}
      contentContainerStyle={[{ paddingBottom: bottomPad }, contentStyle]}
      showsVerticalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
    >
      {children}
    </ScrollView>
  ) : (
    <View style={[auto ? null : styles.flex, { paddingBottom: bottomPad }, contentStyle]}>{children}</View>
  );

  const surface = (
    <Animated.View
      style={[
        styles.sheet,
        { left: inset, right: inset, bottom: -OVERDRAG, paddingBottom: OVERDRAG },
        auto ? { maxHeight: maxHeight + OVERDRAG } : { height: tallest + OVERDRAG },
        // Hidden until the first measurement so an auto-height sheet never flashes at full size.
        snaps.length === 0 && styles.measuring,
        bodyStyle,
        style,
      ]}
      accessibilityViewIsModal
      accessibilityLabel={accessibilityLabel ?? title}
      onAccessibilityEscape={requestClose}
      testID={testID}
    >
      <FrostedSurface intensity={80} opacity={variant === 'glass' ? 0.4 : 0.7} enabled={presentation === 'modal'} />
      <View onLayout={onContentLayout} style={auto ? { maxHeight } : styles.flex}>
        {scrollable ? (
          <>
            <GestureDetector gesture={pan}>
              <View>{headerBlock}</View>
            </GestureDetector>
            {body}
          </>
        ) : (
          <GestureDetector gesture={pan}>
            <View style={auto ? null : styles.flex}>
              {headerBlock}
              {body}
            </View>
          </GestureDetector>
        )}
      </View>
    </Animated.View>
  );

  const content = (
    <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
      {backdrop ? (
        <Animated.View style={[StyleSheet.absoluteFill, styles.backdrop, backdropStyle]}>
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={requestClose}
            accessibilityRole="button"
            accessibilityLabel="Close"
            importantForAccessibility={dismissible ? 'yes' : 'no'}
          />
        </Animated.View>
      ) : null}
      {surface}
    </View>
  );

  if (presentation === 'inline') {
    return (
      <View style={[StyleSheet.absoluteFill, styles.inline]} pointerEvents="box-none">
        {content}
      </View>
    );
  }
  return (
    <Modal
      visible
      transparent
      animationType="none"
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={() => requestClose?.()}
    >
      <GestureHandlerRootView style={styles.flex}>{content}</GestureHandlerRootView>
    </Modal>
  );
}

export const Sheet = memo(SheetImpl);

const styles = StyleSheet.create({
  flex: { flex: 1 },
  // Auto height: the list shrinks to fit under maxHeight together with the header.
  shrink: { flexGrow: 0, flexShrink: 1 },
  inline: { zIndex: 900, elevation: 900 },
  backdrop: { backgroundColor: colors.backdrop },
  sheet: {
    position: 'absolute',
    borderTopLeftRadius: radii.sheet,
    borderTopRightRadius: radii.sheet,
    overflow: 'hidden',
  },
  measuring: { opacity: 0 },
  surfaceClip: { borderTopLeftRadius: radii.sheet, borderTopRightRadius: radii.sheet },
  solid: { backgroundColor: colors.sheet },
  // Up Next: white ~5 % glass over the player glow (iOS blur); Android has no live blur, so a near-opaque tint.
  glassFill: { backgroundColor: 'rgba(255,255,255,0.05)' },
  glassSolid: { backgroundColor: 'rgba(40,38,44,0.97)' },
  headerArea: { paddingBottom: spacing.xs },
  // Handle 40 x 4 sits ~11 pt below the sheet top (board1 Up Next).
  handleRow: { height: 26, alignItems: 'center', justifyContent: 'center', paddingTop: spacing.xs },
  handle: { width: metrics.sheetHandle.width, height: metrics.sheetHandle.height, borderRadius: 2, backgroundColor: colors.handle },
  titleRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md, paddingHorizontal: spacing.lg, paddingTop: spacing.xs, paddingBottom: spacing.sm, minHeight: 36 },
  title: { flexShrink: 1 },
});
