import { Stack } from 'expo-router';

import { colors } from '@/ui/tokens';

/** beatly://login opens with Welcome underneath, so Back returns to onboarding. */
export const unstable_settings = { anchor: 'welcome' };

/** Signed-in users are moved out of this stack by the root layout's auth gate (useAuthGate). */
export default function AuthLayout() {
  return (
    <Stack
      screenOptions={{
        headerShown: false,
        contentStyle: { backgroundColor: colors.bg },
        animation: 'fade',
      }}
    >
      <Stack.Screen name="welcome" />
      <Stack.Screen name="login" />
    </Stack>
  );
}
