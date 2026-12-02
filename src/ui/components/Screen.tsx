import { memo, type ReactElement, type Ref } from 'react';
import { ScrollView, StyleSheet, View, type RefreshControlProps, type ScrollViewInstance, type ScrollViewProps, type StyleProp, type ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useUi } from '@/state/ui';

import type { GlowVariant } from '../glow';
import { BOTTOM_CHROME_HEIGHT, BOTTOM_TAB_ONLY_HEIGHT, TAB_BAR_BOTTOM_GAP, spacing } from '../tokens';
import { GlowBackground } from './GlowBackground';

export type BottomInset = 'chrome' | 'tabs' | 'safe' | 'none';

/** Bottom padding for scroll content so it clears the floating MiniPlayer + tab bar (includes the safe-area inset). */
export function useBottomInset(kind: BottomInset = 'chrome'): number {
  const insets = useSafeAreaInsets();
  const measured = useUi(s => kind === 'chrome' || kind === 'tabs' ? s.dockHeights[kind] : null);
  if (measured !== null) return insets.bottom + TAB_BAR_BOTTOM_GAP + measured + spacing.lg;
  switch (kind) {
    case 'chrome':
      return insets.bottom + BOTTOM_CHROME_HEIGHT;
    case 'tabs':
      return insets.bottom + BOTTOM_TAB_ONLY_HEIGHT;
    case 'safe':
      return insets.bottom + spacing.lg;
    case 'none':
      return 0;
  }
}

export interface ScreenProps {
  children?: React.ReactNode;
  /** Background glow variant (default 'soft'; Home uses 'home', Now Playing 'player'). */
  glow?: GlowVariant;
  /** Wrap children in a vertical ScrollView (default true). Use false when the screen renders its own FlashList. */
  scroll?: boolean;
  /** Apply the 16 pt screen margin horizontally (default true). */
  padded?: boolean;
  /** Pad below the status bar / Dynamic Island (default true). */
  safeTop?: boolean;
  /** Space reserved for floating chrome at the bottom (default 'chrome'). */
  bottom?: BottomInset;
  /** Rendered above the scroll area (not scrolled). */
  header?: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  contentContainerStyle?: StyleProp<ViewStyle>;
  refreshControl?: ReactElement<RefreshControlProps>;
  scrollRef?: Ref<ScrollViewInstance>;
  scrollProps?: Omit<ScrollViewProps, 'contentContainerStyle' | 'refreshControl' | 'children'>;
  testID?: string;
}

/** Full-screen container: glow background, safe area, optional scroll, bottom padding for the floating chrome. */
function ScreenImpl({
  children,
  glow = 'soft',
  scroll = true,
  padded = true,
  safeTop = true,
  bottom = 'chrome',
  header,
  style,
  contentContainerStyle,
  refreshControl,
  scrollRef,
  scrollProps,
  testID,
}: ScreenProps) {
  const insets = useSafeAreaInsets();
  const bottomPad = useBottomInset(bottom);
  const top = safeTop ? insets.top : 0;
  const horizontal = padded ? spacing.margin : 0;
  return (
    <View style={[styles.root, style]} testID={testID}>
      <GlowBackground variant={glow} />
      {header ? <View style={{ paddingTop: top, paddingHorizontal: horizontal }}>{header}</View> : null}
      {scroll ? (
        <ScrollView
          ref={scrollRef}
          style={styles.flex}
          contentContainerStyle={[{ paddingTop: header ? 0 : top, paddingBottom: bottomPad, paddingHorizontal: horizontal }, contentContainerStyle]}
          refreshControl={refreshControl}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          {...scrollProps}
        >
          {children}
        </ScrollView>
      ) : (
        <View style={[styles.flex, { paddingTop: header ? 0 : top, paddingHorizontal: horizontal }, contentContainerStyle]}>{children}</View>
      )}
    </View>
  );
}

export const Screen = memo(ScreenImpl);

const styles = StyleSheet.create({
  root: { flex: 1 },
  flex: { flex: 1 },
});
