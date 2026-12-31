import { DarkTheme, Stack, ThemeProvider, type Theme } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';
import { StyleSheet } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';

import { ActionSheetHost } from '@/features/actions';
import { BootErrorView } from '@/features/boot/BootErrorView';
import { bootApp, useBoot } from '@/features/boot/boot';
import { useAppFonts } from '@/features/boot/useAppFonts';
import { useAuthGate } from '@/features/boot/useSignedOutRedirect';
import { BottomChrome } from '@/features/chrome/BottomChrome';
import { VolumeHint } from '@/features/player/VolumeHint';
import { ToastHost } from '@/ui/components/Toast';
import { BlurScene } from '@/ui/components/BlurScene';
import { colors } from '@/ui/tokens';
import { installErrorReporting } from '@/lib/diagnostics';
import { ScreenErrorView } from '@/features/boot/ScreenErrorView';

installErrorReporting();
export { ScreenErrorView as ErrorBoundary } from '@/features/boot/ScreenErrorView';

void SplashScreen.preventAutoHideAsync().catch(() => {});

/** Deep links into a detail screen (beatly://album/1) open with the tabs underneath, so Back lands on Home. */
export const unstable_settings = { anchor: '(tabs)' };

const navTheme: Theme = {
  ...DarkTheme,
  colors: { ...DarkTheme.colors, background: colors.bg, card: colors.bg, primary: colors.accent },
};

const sheetModal = {
  presentation: 'transparentModal',
  animation: 'slide_from_bottom',
  gestureEnabled: true,
  gestureDirection: 'vertical',
  contentStyle: { backgroundColor: 'transparent' },
} as const;

export default function RootLayout() {
  const fontsReady = useAppFonts();
  const phase = useBoot((s) => s.phase);
  const ready = fontsReady && phase !== 'booting';
  const settled = useAuthGate(ready && phase === 'ready');

  useEffect(() => {
    void bootApp();
  }, []);

  // Keep the splash up until boot settles and any auth redirect has landed (no flash of the wrong screen).
  const revealed = ready && (phase === 'error' || settled);
  useEffect(() => {
    if (revealed) void SplashScreen.hideAsync().catch(() => {});
  }, [revealed]);

  return (
    <GestureHandlerRootView style={styles.root}>
      <ThemeProvider value={navTheme}>
        <StatusBar style="light" />
        {!ready ? null : phase === 'error' ? (
          <BootErrorView />
        ) : (
          <BlurScene overlay={<><BottomChrome /><ActionSheetHost /><ToastHost /><VolumeHint /></>}>
            <Stack unstable_screenErrorBoundary={ScreenErrorView} screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.bg } }}>
              <Stack.Screen name="(tabs)" options={{ animation: 'fade' }} />
              <Stack.Screen name="(auth)" options={{ animation: 'fade' }} />
              <Stack.Screen name="player" options={{ ...sheetModal, fullScreenGestureEnabled: true }} />
              <Stack.Screen name="playlist-picker" options={sheetModal} />
            </Stack>
          </BlurScene>
        )}
      </ThemeProvider>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
});
