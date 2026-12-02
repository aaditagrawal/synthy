import { Tabs } from 'expo-router/js-tabs';

import { colors } from '@/ui/tokens';

/**
 * The four tab screens. The visible tab bar is the global floating pill rendered by BottomChrome in
 * the root layout (so it also floats above detail screens); the navigator's own bar is disabled.
 */
export default function TabsLayout() {
  return (
    <Tabs
      tabBar={() => null}
      screenOptions={{
        headerShown: false,
        lazy: true,
        animation: 'none',
        sceneStyle: { backgroundColor: colors.bg },
      }}
    >
      <Tabs.Screen name="index" />
      <Tabs.Screen name="search" />
      <Tabs.Screen name="library" />
      <Tabs.Screen name="profile" />
    </Tabs>
  );
}
