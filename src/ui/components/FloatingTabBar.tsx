import { useThemedStyles } from '@/ui/theme';
// Floating tab bar pill (Home / Favorites boards): four icon slots on a 60 pt pitch inside a translucent pill.
// Active tab is white, inactive tabs gray; the boards show no other active indicator. Live blur on iOS only;
// Android and web get a near-opaque fill that reads #333333 over the base. Renders only the pill (ChromeStack
// positions it).

import { memo } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import Animated, { useReducedMotion } from 'react-native-reanimated';

import type { TabKey } from '@/state/ui';

import { Icon, type IconName } from '../icons';
import { colors, palette, radii, spacing, TAB_BAR_HEIGHT } from '../tokens';
import { AppText } from './AppText';
import { Touchable } from './Touchable';

export interface FloatingTabBarProps {
  activeTab: TabKey | null;
  onPress: (tab: TabKey) => void;
  onLongPress?: (tab: TabKey) => void;
  /** Small pink dot on the icon. */
  badges?: Partial<Record<TabKey, boolean>>;
  /** Accessibility labels; defaults Home / Search / Library / Profile. */
  labels?: Partial<Record<TabKey, string>>;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

export const TAB_ORDER: readonly TabKey[] = ['home', 'search', 'library', 'profile'];

const DEFAULT_LABELS: Record<TabKey, string> = { home: 'Home', search: 'Search', library: 'Library', profile: 'Settings' };
const TAB_ICON: Record<TabKey, IconName> = { home: 'home', search: 'search', library: 'library', profile: 'settings' };

const BADGE_SIZE = 7;

interface TabSlotProps {
  tab: TabKey;
  active: boolean;
  badge: boolean;
  label: string;
  onPress: (tab: TabKey) => void;
  onLongPress?: (tab: TabKey) => void;
  testID?: string;
}

function TabSlotImpl({ tab, active, badge, label, onPress, onLongPress, testID }: TabSlotProps) {
  const themedStyles = useThemedStyles(styles);
  const reduced = useReducedMotion();
  return (
    <Touchable
      onPress={() => onPress(tab)}
      onLongPress={onLongPress ? () => onLongPress(tab) : undefined}
      delayLongPress={350}
      haptic="selection"
      feedback="opacity"
      accessibilityRole="tab"
      accessibilityLabel={badge ? `${label}, new activity` : label}
      accessibilityState={{ selected: active }}
      style={themedStyles.slot}
      testID={testID}
    >
      <Animated.View style={{
        transform: [{ translateY: active && !reduced ? -1.5 : 0 }, { scale: active && !reduced ? 1.07 : 1 }],
        transitionProperty: 'transform', transitionDuration: reduced ? 0 : 155, transitionTimingFunction: 'ease-out',
      }}>
        <Icon name={TAB_ICON[tab]} size={22} color={active ? colors.icon : colors.iconMuted} strokeWidth={active ? 2 : 1.6} />
        {badge ? <View pointerEvents="none" style={themedStyles.badge} accessibilityElementsHidden importantForAccessibility="no" /> : null}
      </Animated.View>
      <AppText variant="tabLabel" color={active ? colors.text : colors.iconMuted} numberOfLines={1}>
        {label}
      </AppText>
    </Touchable>
  );
}

const TabSlot = memo(TabSlotImpl);

/** The floating tab bar pill. Not positioned: place it with ChromeStack (or alignSelf it yourself). */
function FloatingTabBarImpl({ activeTab, onPress, onLongPress, badges, labels, style, testID }: FloatingTabBarProps) {
  const themedStyles = useThemedStyles(styles);
  return (
    <View style={[themedStyles.pill, style]} accessibilityRole="tablist" testID={testID}>
      {TAB_ORDER.map((tab) => (
        <TabSlot
          key={tab}
          tab={tab}
          active={activeTab === tab}
          badge={!!badges?.[tab]}
          label={labels?.[tab] ?? DEFAULT_LABELS[tab]}
          onPress={onPress}
          onLongPress={onLongPress}
          testID={testID ? `${testID}-${tab}` : undefined}
        />
      ))}
    </View>
  );
}

export const FloatingTabBar = memo(FloatingTabBarImpl);

const styles = StyleSheet.create({
  pill: {
    width: '100%',
    height: TAB_BAR_HEIGHT,
    borderRadius: radii.pill,
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
  },
  slot: { flex: 1, height: TAB_BAR_HEIGHT, gap: spacing.xs, alignItems: 'center', justifyContent: 'center' },
  badge: {
    position: 'absolute',
    top: 0,
    right: -1,
    width: BADGE_SIZE,
    height: BADGE_SIZE,
    borderRadius: BADGE_SIZE / 2,
    backgroundColor: palette.pink,
    borderWidth: 1,
    borderColor: colors.tabBar,
  },
});
