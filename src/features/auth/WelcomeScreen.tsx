/**
 * Onboarding (board2 left phone). Measured on the 402 x 874 reference: title cap tops at 309/348, tagline ~400,
 * three 270 x 48 pills at y 463/521/579 (10 pt apart), "or" at ~651 and the footer line at 681; the block sits
 * 145 pt above the home-indicator inset. Apple/Google/Email map to Navidrome / another server / the demo server.
 */
import { router } from 'expo-router';
import { StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useSession } from '@/state/session';
import { AppText } from '@/ui/components/AppText';
import { Divider } from '@/ui/components/Divider';
import { GhostButton } from '@/ui/components/GhostButton';
import { GlowBackground } from '@/ui/components/GlowBackground';
import { GradientButton } from '@/ui/components/GradientButton';
import { Touchable } from '@/ui/components/Touchable';
import { hitSlopFor } from '@/ui/hitSlop';
import { colors, metrics, spacing } from '@/ui/tokens';

import { authConfig } from './config';
import type { LoginMode } from './loginParams';
import { WelcomeCollage } from './WelcomeCollage';

const BUTTON_WIDTH = 270;
/** "Log In" keeps its caption size; the touch area grows to 48 pt (parity W25). */
const LOGIN_LINK_SLOP = hitSlopFor(40, 18);
/**
 * Free space inside the safe area above the title vs below the footer on the board ((301 - 62) : (179 - 34) pt),
 * kept on every screen height so the block sits where the board puts it.
 */
const SPACE_ABOVE = 239;
const SPACE_BELOW = 145;

function openLogin(mode: LoginMode): void {
  router.push({ pathname: '/(auth)/login', params: { mode } });
}

export function WelcomeScreen() {
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const hasSaved = useSession((s) => s.savedServers.length > 0);
  const buttonWidth = Math.min(BUTTON_WIDTH, width - spacing.xxl * 2);

  return (
    <View style={styles.root}>
      <GlowBackground variant="auth" />
      <WelcomeCollage />
      <View style={[styles.content, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
        <View style={styles.above} />
        <AppText variant="display" align="center" accessibilityRole="header">
          {'Good music\nbrighter days.'}
        </AppText>
        <AppText variant="tagline" align="center" style={styles.tagline}>
          Discover. Listen. Feel
        </AppText>

        <View style={[styles.buttons, { width: buttonWidth }]}>
          <GradientButton
            label="Continue with Navidrome"
            icon="server"
            onPress={() => openLogin('navidrome')}
            accessibilityLabel="Continue with Navidrome"
            testID="welcome-navidrome"
          />
          <GhostButton
            label="Continue with another server"
            icon="globe"
            onPress={() => openLogin('other')}
            testID="welcome-other"
          />
          {authConfig.demoServer ? (
            <GhostButton label="Try the demo server" icon="play" onPress={() => openLogin('demo')} testID="welcome-demo" />
          ) : null}
        </View>

        <Divider label="or" style={[styles.divider, { width: buttonWidth }]} />

        <View style={styles.footer}>
          <AppText variant="caption" color={colors.textTertiary}>
            Already have an account?{' '}
          </AppText>
          <Touchable
            onPress={() => openLogin(hasSaved ? 'saved' : 'navidrome')}
            hitSlop={LOGIN_LINK_SLOP}
            accessibilityRole="link"
            accessibilityLabel="Log In"
          >
            <AppText variant="caption" color={colors.link}>
              Log In
            </AppText>
          </Touchable>
        </View>
        <View style={styles.below} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  content: { flex: 1, alignItems: 'center' },
  above: { flexGrow: SPACE_ABOVE, minHeight: spacing.xxl },
  below: { flexGrow: SPACE_BELOW, minHeight: spacing.xxl },
  // Same stack as Login (title → tagline `md`, controls `md` apart, the divider `xl` from its neighbours); the hero keeps a
  // wider tagline → buttons gap than Login's form.
  tagline: { marginTop: spacing.md },
  buttons: { marginTop: spacing.xxl * 2, gap: spacing.md, minHeight: metrics.buttonHeight },
  divider: { marginTop: spacing.xl },
  footer: { flexDirection: 'row', alignItems: 'center', marginTop: spacing.xl },
});
