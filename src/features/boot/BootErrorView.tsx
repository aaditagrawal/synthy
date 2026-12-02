import { useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { signOutOfAccount } from '@/features/auth/signOut';
import { useSession } from '@/state/session';
import { AppText } from '@/ui/components/AppText';
import { GlowBackground } from '@/ui/components/GlowBackground';
import { Touchable } from '@/ui/components/Touchable';
import { GradientView } from '@/ui/gradients';
import { Icon } from '@/ui/icons';
import { colors, metrics, radii, spacing } from '@/ui/tokens';

import { retryBoot, useBoot } from './boot';

const SESSION_BODY =
  "Synthy keeps your sign-in in this device's secure storage, and it could not be read just now. Unlock your device and try again.";

function libraryBody(server: string): string {
  const name = server ? server.replace(/^https?:\/\//, '') : 'your server';
  return `Synthy keeps a copy of your library on this device. It could not be opened just now. Try again; if it keeps failing, sign out and sign back in to rebuild it from ${name}.`;
}

/** Outside the component: React Compiler cannot optimise a component that contains try/finally (PERF-05). */
async function retryWithSpinner(setBusy: (busy: boolean) => void): Promise<void> {
  setBusy(true);
  try {
    await retryBoot();
  } finally {
    setBusy(false);
  }
}

/**
 * Fatal boot errors: the saved sign-in cannot be read (Try again only; signing out would need the same storage), or
 * the signed-in account's library database cannot be opened (Try again and Sign out, prior-art f.2 "Recovery").
 */
export function BootErrorView() {
  const insets = useSafeAreaInsets();
  const server = useSession((s) => s.account?.baseUrl ?? '');
  const sessionStep = useBoot((s) => s.failedStep === 'session');
  const [busy, setBusy] = useState(false);

  const retry = () => void retryWithSpinner(setBusy);

  return (
    <View style={[styles.root, { paddingTop: insets.top, paddingBottom: insets.bottom + spacing.xxl }]}>
      <GlowBackground variant="auth" />
      <View style={styles.body}>
        <Icon name="alert" size={36} color={colors.textSecondary} />
        <AppText variant="emptyTitle" align="center" style={styles.title}>
          {sessionStep ? 'Your saved sign-in could not be read' : 'Your library could not be opened'}
        </AppText>
        <AppText variant="emptyBody" align="center">
          {sessionStep ? SESSION_BODY : libraryBody(server)}
        </AppText>
      </View>
      <View style={styles.actions}>
        <Touchable onPress={retry} disabled={busy} feedback="scale" haptic="tap" accessibilityLabel="Try again">
          <GradientView name="button" style={styles.primary}>
            {busy ? <ActivityIndicator color={colors.text} /> : <AppText variant="button">Try again</AppText>}
          </GradientView>
        </Touchable>
        {sessionStep ? null : (
          <Touchable
            onPress={() => void signOutOfAccount()}
            disabled={busy}
            feedback="scale"
            accessibilityLabel="Sign out"
            style={styles.secondary}
          >
            <AppText variant="button">Sign out</AppText>
          </Touchable>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg, paddingHorizontal: spacing.xxxl },
  body: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.md },
  title: { marginTop: spacing.sm },
  actions: { gap: spacing.md },
  primary: {
    minHeight: metrics.buttonHeight,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  secondary: {
    minHeight: metrics.buttonHeight,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.fillButton,
  },
});
