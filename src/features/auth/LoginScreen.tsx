/**
 * "Welcome back!" (board3 Login phone). Measured on the 402 x 874 reference: title cap top 267, tagline ~317,
 * 282 x 48 fields at y 354/412, "Forgot password ?" right-aligned at 467, Log In 503-550, "or" ~575, ghost pill
 * at 600 and the footer line at 726, 102 pt above the home-indicator inset. Email → Server + Username fields,
 * Google/Email → demo server + saved servers, "Sign Up" → ask the server admin (Navidrome has no sign-up).
 */
import * as WebBrowser from 'expo-web-browser';
import { router, useLocalSearchParams } from 'expo-router';
import { memo, useEffect, useRef, useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, useWindowDimensions, View, type TextInputInstance } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { confirmAction } from '@/features/actions/confirm';
import { useSession, type RetainedAccount, type SavedServer } from '@/state/session';
import { AppText, useTitleLines } from '@/ui/components/AppText';
import { Divider } from '@/ui/components/Divider';
import { GhostButton } from '@/ui/components/GhostButton';
import { GlowBackground } from '@/ui/components/GlowBackground';
import { GradientButton } from '@/ui/components/GradientButton';
import { IconButton } from '@/ui/components/IconButton';
import { PAGE_BACK_BOX, PAGE_BACK_ICON } from '@/ui/components/PageHeader';
import { TextField } from '@/ui/components/TextField';
import { Touchable } from '@/ui/components/Touchable';
import { hitSlopFor } from '@/ui/hitSlop';
import { Icon } from '@/ui/icons';
import { colors, metrics, radii, spacing } from '@/ui/tokens';

import { endAddAccount, useAddAccount } from './addAccount';
import { authConfig } from './config';
import { ForgotPasswordSheet } from './ForgotPasswordSheet';
import { savedServerLabel, webUiUrl } from './form';
import { stageLabel } from './loginFlow';
import { initialLogin, sortSavedServers, type LoginParams } from './loginParams';
import { useLogin } from './useLogin';

const FORM_WIDTH = 282;
/** Room for the back button under the status bar (same metrics as the shared PageHeader). */
const TOP_BAR = spacing.pageTop + PAGE_BACK_BOX;
/**
 * Free space above the title (below the back-button bar) vs below the footer on the board
 * ((259 - 62 - 44) : (136 - 34) pt), kept on every screen height.
 */
const SPACE_ABOVE = 153;
const SPACE_BELOW = 102;

function goBack(): void {
  if (router.canGoBack()) router.back();
  else router.replace('/(auth)/welcome');
}

export function LoginScreen() {
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const params = useLocalSearchParams<LoginParams & Record<string, string>>();
  const savedServers = useSession((s) => s.savedServers);
  const retained = useSession((s) => s.retainedAccounts);
  const currentId = useSession((s) => s.account?.id ?? null);
  const forgetServer = useSession((s) => s.forgetServer);
  const adding = useAddAccount((s) => s.adding);
  // Computed once: later param or saved-server changes must not overwrite what the user typed.
  const [initial] = useState(() => initialLogin(params, authConfig, useSession.getState().savedServers));
  const form = useLogin(initial.fields);
  const [forgotOpen, setForgotOpen] = useState(false);
  const [footerNote, setFooterNote] = useState<string | null>(null);
  const usernameRef = useRef<TextInputInstance>(null);
  const passwordRef = useRef<TextInputInstance>(null);
  const autoSubmitted = useRef(false);
  const formWidth = Math.min(FORM_WIDTH, width - spacing.xxl * 2);
  const { submit } = form;

  // Backing out of "Add another account" (or finishing it) closes the flow.
  useEffect(() => endAddAccount, []);

  useEffect(() => {
    if (!initial.autoSubmit || autoSubmitted.current) return;
    autoSubmitted.current = true;
    void submit(initial.fields);
  }, [initial, submit]);

  const demo = authConfig.demoServer;
  // While adding an account, the one already in use is not offered again.
  const saved = sortSavedServers(savedServers).filter((s) => !(currentId && retainedFor(s, retained)?.id === currentId));
  const busy = form.busy;

  const useSaved = (s: SavedServer) => {
    // The session kept this account's credentials: sign straight in (parity W22), else prefill and ask for the password.
    const account = retainedFor(s, retained);
    if (account && account.id !== currentId) {
      void form.resume(account.id);
      return;
    }
    form.setFields({ server: s.baseUrl, username: s.username, password: '' });
    passwordRef.current?.focus();
  };

  const forget = async (s: SavedServer) => {
    const ok = await confirmAction({
      title: 'Forget this server?',
      message: retainedFor(s, retained)
        ? `${savedServerLabel(s)} will be removed from this list and its saved sign-in deleted from this device. Downloads stay on this device.`
        : `${savedServerLabel(s)} will be removed from this list. Downloads stay on this device.`,
      confirm: 'Forget',
      destructive: true,
    });
    if (ok) await forgetServer(s.baseUrl, s.username);
  };

  const askAdmin = () => {
    const url = webUiUrl(form.fields.server);
    if (!url) {
      setFooterNote('Accounts are created by the admin of your Navidrome server. Enter its address to open it.');
      return;
    }
    setFooterNote(null);
    void WebBrowser.openBrowserAsync(url).catch(() => {});
  };

  return (
    <View style={styles.root}>
      <GlowBackground variant="auth" />
      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView
          style={styles.flex}
          contentContainerStyle={[styles.content, { paddingTop: insets.top + TOP_BAR, paddingBottom: insets.bottom }]}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="interactive"
          showsVerticalScrollIndicator={false}
        >
          <View style={styles.above} />
          <AppText variant="display" align="center" accessibilityRole="header">
            {adding ? 'Add an account' : 'Welcome back!'}
          </AppText>
          <AppText variant="tagline" align="center" style={styles.tagline}>
            {adding ? 'Switch back any time from Profile.' : 'Discover. Listen. Feel'}
          </AppText>

          <View style={[styles.form, { width: formWidth }]}>
            <TextField
              icon="server"
              placeholder="Server"
              accessibilityLabel="Server address"
              value={form.fields.server}
              onChangeText={(v) => form.setField('server', v)}
              error={form.fieldErrors.server}
              editable={!busy}
              keyboardType="url"
              autoCapitalize="none"
              autoCorrect={false}
              // Android has no URL autofill hint; keep this out of credential matching.
              autoComplete={Platform.OS === 'android' ? 'off' : 'url'}
              importantForAutofill="no"
              returnKeyType="next"
              submitBehavior="submit"
              onSubmitEditing={() => usernameRef.current?.focus()}
              testID="login-server"
            />
            <TextField
              icon="user"
              placeholder="Username"
              inputRef={usernameRef}
              value={form.fields.username}
              onChangeText={(v) => form.setField('username', v)}
              error={form.fieldErrors.username}
              editable={!busy}
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="username"
              importantForAutofill="yes"
              returnKeyType="next"
              submitBehavior="submit"
              onSubmitEditing={() => passwordRef.current?.focus()}
              testID="login-username"
            />
            <TextField
              icon="lock"
              placeholder="Password"
              secure
              inputRef={passwordRef}
              value={form.fields.password}
              onChangeText={(v) => form.setField('password', v)}
              error={form.fieldErrors.password}
              editable={!busy}
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="current-password"
              importantForAutofill="yes"
              returnKeyType="go"
              onSubmitEditing={() => void form.submit()}
              testID="login-password"
            />
            <Touchable
              onPress={() => setForgotOpen(true)}
              hitSlop={LINK_SLOP}
              accessibilityRole="button"
              accessibilityLabel="Forgot password?"
              style={styles.forgot}
            >
              <AppText variant="captionSmall" color={colors.link}>
                Forgot password ?
              </AppText>
            </Touchable>

            {form.error ? <LoginError message={form.error} busy={busy} onRetry={() => void form.submit()} /> : null}

            <GradientButton
              label={stageLabel(form.stage)}
              loading={busy}
              disabled={busy}
              onPress={() => void form.submit()}
              accessibilityLabel={busy ? stageLabel(form.stage) : 'Log In'}
              style={styles.login}
              testID="login-submit"
            />
          </View>

          {demo || saved.length ? (
            <>
              <Divider label="or" style={[styles.divider, { width: formWidth }]} />
              <View style={[styles.alternatives, { width: formWidth }]}>
                {demo ? (
                  <GhostButton
                    label="Continue with demo server"
                    icon="play"
                    disabled={busy}
                    onPress={() => void form.submit({ server: demo.url, username: demo.username, password: demo.password })}
                    testID="login-demo"
                  />
                ) : null}
                {saved.length ? (
                  <View style={styles.chips} accessibilityLabel="Saved servers">
                    {saved.map((s) => (
                      <SavedServerChip
                        key={`${s.baseUrl}\u0000${s.username}`}
                        server={s}
                        signedIn={retainedFor(s, retained) !== undefined}
                        disabled={busy}
                        onPress={useSaved}
                        onLongPress={(x) => void forget(x)}
                      />
                    ))}
                  </View>
                ) : null}
              </View>
            </>
          ) : null}

          <View style={styles.footer}>
            <AppText variant="caption" color={colors.textTertiary}>
              Don&apos;t have an account?{' '}
            </AppText>
            <Touchable onPress={askAdmin} hitSlop={LINK_SLOP} accessibilityRole="link" accessibilityLabel="Ask your server admin">
              <AppText variant="caption" color={colors.link}>
                Ask your server admin
              </AppText>
            </Touchable>
          </View>
          {footerNote ? (
            <AppText variant="captionSmall" align="center" style={[styles.note, { width: formWidth }]}>
              {footerNote}
            </AppText>
          ) : null}
          <View style={styles.below} />
        </ScrollView>
      </KeyboardAvoidingView>

      <IconButton
        icon="chevronLeft"
        variant="plain"
        size={PAGE_BACK_BOX}
        iconSize={PAGE_BACK_ICON}
        alignGlyph="leading"
        accessibilityLabel="Back"
        onPress={goBack}
        style={[styles.back, { top: insets.top + spacing.pageTop }]}
      />
      <ForgotPasswordSheet visible={forgotOpen} server={form.fields.server} onClose={() => setForgotOpen(false)} />
    </View>
  );
}

/** Persistent sign-in error under the form (never auto-dismissed, prior-art a.3) with Retry. */
const LoginError = memo(function LoginError({ message, busy, onRetry }: { message: string; busy: boolean; onRetry(): void }) {
  return (
    <View style={styles.error} accessibilityLiveRegion="polite" accessibilityRole="alert">
      <Icon name="alert" size={18} color={colors.danger} />
      <AppText variant="caption" color={colors.textPrimary} style={styles.errorText}>
        {message}
      </AppText>
      <Touchable onPress={onRetry} disabled={busy} hitSlop={LINK_SLOP} accessibilityLabel="Retry sign in">
        <AppText variant="button" color={colors.link}>
          Retry
        </AppText>
      </Touchable>
    </View>
  );
});

function retainedFor(s: SavedServer, accounts: readonly RetainedAccount[]): RetainedAccount | undefined {
  return accounts.find((a) => a.baseUrl === s.baseUrl && a.username.toLowerCase() === s.username.toLowerCase());
}

interface ChipProps {
  server: SavedServer;
  /** The session still holds this account's credentials (one tap signs in). */
  signedIn: boolean;
  disabled: boolean;
  onPress(server: SavedServer): void;
  onLongPress(server: SavedServer): void;
}

const SavedServerChip = memo(function SavedServerChip({ server, signedIn, disabled, onPress, onLongPress }: ChipProps) {
  const label = savedServerLabel(server);
  const lines = useTitleLines();
  return (
    <Touchable
      onPress={() => onPress(server)}
      onLongPress={() => onLongPress(server)}
      delayLongPress={400}
      disabled={disabled}
      feedback="scale"
      accessibilityLabel={signedIn ? `Sign in as ${label}` : `Use saved server ${label}`}
      accessibilityHint="Long press to forget it"
      hitSlop={CHIP_SLOP}
      style={styles.chip}
    >
      <Icon name={signedIn ? 'user' : 'server'} size={14} color={colors.iconSecondary} />
      <AppText variant="chip" numberOfLines={lines} style={styles.chipLabel}>
        {label}
      </AppText>
    </Touchable>
  );
});

/** Text links and chips keep their board size; only the touch area grows to 48 pt (parity W25). */
const MIN_CHIP_WIDTH = 48;
const LINK_SLOP = hitSlopFor(0, 18);
const CHIP_SLOP = hitSlopFor(MIN_CHIP_WIDTH, metrics.chipHeight);

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  flex: { flex: 1 },
  content: { flexGrow: 1, alignItems: 'center' },
  above: { flexGrow: SPACE_ABOVE },
  below: { flexGrow: SPACE_BELOW, minHeight: spacing.xxl },
  // Welcome and Login share these: title → tagline `md`, tagline → first control `xxxl`, controls `md` apart.
  tagline: { marginTop: spacing.md },
  form: { marginTop: spacing.xxxl, gap: spacing.md },
  // The link's text ends on the fields' right edge; it sits a pair gap under the password field.
  forgot: { alignSelf: 'flex-end', marginTop: spacing.textPair - spacing.md },
  login: { marginTop: spacing.md },
  error: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.md,
    borderRadius: radii.lg,
    backgroundColor: 'rgba(255,107,107,0.10)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,107,107,0.35)',
  },
  errorText: { flex: 1 },
  divider: { marginTop: spacing.xl },
  alternatives: { marginTop: spacing.xl, gap: spacing.md },
  chips: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: spacing.sm },
  chip: {
    minHeight: metrics.chipHeight,
    maxWidth: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.iconLabel,
    paddingHorizontal: metrics.chipPaddingH,
    borderRadius: radii.pill,
    backgroundColor: colors.fillChip,
  },
  chipLabel: { flexShrink: 1 },
  footer: { flexDirection: 'row', alignItems: 'center', marginTop: spacing.xxl },
  note: { marginTop: spacing.sm },
  back: { position: 'absolute', left: spacing.margin },
});
