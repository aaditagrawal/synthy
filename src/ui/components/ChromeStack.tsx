// Positioned bottom chrome: optional MiniPlayer above the FloatingTabBar, pinned to the screen bottom with the tab
// bar's bottom edge TAB_BAR_BOTTOM_GAP above the home-indicator inset, over a BottomFade so content dims into the
// base like the boards. Hiding slides + fades on the UI thread (Reanimated CSS transition) and drops touches.

import { memo } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import Animated, { FadeInDown, FadeOutDown, LayoutAnimationConfig, useReducedMotion } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useUi } from '@/state/ui';

import { BottomFade } from '../gradients';
import { FrostedSurface } from './FrostedSurface';
import { DOCK_BORDER_WIDTH, MINI_PLAYER_GAP, MINI_PLAYER_HEIGHT, MINI_PLAYER_INSET, motion, radii, spacing, TAB_BAR_BOTTOM_GAP, TAB_BAR_HEIGHT } from '../tokens';

export interface ChromeStackProps {
  /** Rendered above the tab bar, MINI_PLAYER_GAP apart. */
  miniPlayer?: React.ReactNode;
  tabBar?: React.ReactNode;
  /**
   * Default true: hairline between the mini player and the tab bar. Pass false when the mini player draws its own
   * progress line on that seam (a second parallel line there reads as clutter).
   */
  separator?: boolean;
  /** Default true: BottomFade behind the stack so content under it dims like the boards. */
  fade?: boolean;
  /** Slide/fade out (UI thread) and ignore touches. */
  hidden?: boolean;
  style?: StyleProp<ViewStyle>;
}

/** The fade starts ~35 pt above the pill top (Home board: transparent at y 734, pill top at y 769). */
const FADE_ABOVE_CHROME = 35;
const HIDE_MS = 240;
const SHOW_MS = 280;
const ENTER_MS = 260;

function ChromeStackImpl({ miniPlayer, tabBar, separator = true, fade = true, hidden = false, style }: ChromeStackProps) {
  const insets = useSafeAreaInsets();
  const reduced = useReducedMotion();
  const hasMini = miniPlayer != null && miniPlayer !== false;
  const hasTabBar = tabBar != null && tabBar !== false;
  const chromeHeight =
    TAB_BAR_BOTTOM_GAP + (hasTabBar ? TAB_BAR_HEIGHT : 0) + (hasMini ? MINI_PLAYER_HEIGHT + (hasTabBar ? MINI_PLAYER_GAP : 0) : 0);
  const fadeHeight = insets.bottom + chromeHeight + FADE_ABOVE_CHROME;
  // Slide far enough to clear the stack (and its fade) entirely.
  const offscreen = reduced ? 0 : insets.bottom + chromeHeight + spacing.xxl;
  return (
    <Animated.View
      pointerEvents={hidden ? 'none' : 'box-none'}
      accessibilityElementsHidden={hidden}
      importantForAccessibility={hidden ? 'no-hide-descendants' : 'auto'}
      style={[
        styles.root,
        { paddingBottom: insets.bottom + TAB_BAR_BOTTOM_GAP },
        {
          opacity: hidden ? 0 : 1,
          transform: [{ translateY: hidden ? offscreen : 0 }],
          transitionProperty: ['opacity', 'transform'],
          transitionDuration: reduced ? 0 : hidden ? HIDE_MS : SHOW_MS,
          transitionTimingFunction: hidden ? 'ease-in' : 'ease-out',
        },
        style,
      ]}
    >
      {fade ? <BottomFade height={fadeHeight} /> : null}
      <View style={styles.dock} onLayout={event => {
        if (hidden) return;
        const h = Math.ceil(event.nativeEvent.layout.height);
        const ui = useUi.getState();
        // 'chrome' means "whatever dock is showing": with nothing playing it is the tab-only dock, so screens never
        // reserve a mini player that is not there.
        ui.setDockHeight('chrome', h);
        if (!hasMini) ui.setDockHeight('tabs', h);
      }}>
      <FrostedSurface intensity={76} enabled={!hidden} />
      {/* A mini player that is already there when the dock mounts (cold start with a restored queue) just appears: an
          entering animation that starts during startup could leave it at opacity 0, an empty band in the dock
          (ui-spacing-r1 S21). Later mounts still animate unless the system asks for reduced motion. */}
      <LayoutAnimationConfig skipEntering>
        {hasMini ? (
          <Animated.View
            entering={reduced ? undefined : FadeInDown.duration(ENTER_MS)}
            exiting={reduced ? undefined : FadeOutDown.duration(motion.toastMs)}
            style={styles.mini}
            pointerEvents="box-none"
          >
            {miniPlayer}
          </Animated.View>
        ) : null}
      </LayoutAnimationConfig>
      {hasMini && hasTabBar && separator ? <View style={styles.divider} /> : null}
      {hasTabBar ? (
        <View style={styles.tabBar} pointerEvents="box-none">
          {tabBar}
        </View>
      ) : null}
      </View>
    </Animated.View>
  );
}

export const ChromeStack = memo(ChromeStackImpl);

const styles = StyleSheet.create({
  root: { position: 'absolute', left: 0, right: 0, bottom: 0 },
  dock: { marginHorizontal: spacing.margin, borderRadius: radii.dock, overflow: 'hidden', borderWidth: DOCK_BORDER_WIDTH, borderColor: 'rgba(255,255,255,0.12)', boxShadow: '0 10px 30px rgba(0,0,0,0.38)' },
  mini: {},
  // Spans the mini player's content (artwork inset on both sides), like its progress line.
  divider: { marginHorizontal: MINI_PLAYER_INSET, height: StyleSheet.hairlineWidth, backgroundColor: 'rgba(255,255,255,0.12)' },
  tabBar: { alignItems: 'stretch' },
});
