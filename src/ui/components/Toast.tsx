// Toast + ToastHost. Styled like the Synthy live activity (deep #0B0B0C rounded card under the Dynamic Island), so
// it drops in at the top and never collides with the MiniPlayer + tab bar stack. Errors stay until dismissed
// (src/state/ui.ts decides durations); the host only renders the current toast.

import { memo, useEffect } from 'react';
import { AccessibilityInfo, Platform, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import Animated, { Easing, FadeInUp, FadeOutUp, ReduceMotion } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { FullWindowOverlay } from 'react-native-screens';

import { useUi, type ToastKind } from '@/state/ui';

import { hitSlopFor } from '../hitSlop';
import { Icon, type IconName } from '../icons';
import { colors, motion, palette, radii, shadows, spacing } from '../tokens';
import { AppText } from './AppText';
import { Touchable } from './Touchable';

export interface ToastProps {
  message: string;
  kind?: ToastKind;
  /** Optional inline action ("Undo", "Retry"). */
  actionLabel?: string;
  onAction?: () => void;
  /** Tap on the toast body or the close button. */
  onDismiss?: () => void;
  /** Shows a close button (sticky toasts such as errors). */
  closable?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

const enterToast = FadeInUp.duration(motion.toastMs).easing(Easing.out(Easing.cubic))
  .withInitialValues({ opacity: 0, transform: [{ translateY: -8 }] }).reduceMotion(ReduceMotion.System);
const exitToast = FadeOutUp.duration(125).reduceMotion(ReduceMotion.System);

const KIND_ICON: Record<ToastKind, { name: IconName; color: string }> = {
  info: { name: 'info', color: colors.iconSecondary },
  success: { name: 'check', color: palette.pink },
  error: { name: 'alert', color: colors.danger },
};

/** Presentational toast card. */
function ToastImpl({ message, kind = 'info', actionLabel, onAction, onDismiss, closable = false, style, testID }: ToastProps) {
  const icon = KIND_ICON[kind];
  return (
    <View style={[styles.card, style]} testID={testID} accessibilityLiveRegion={kind === 'error' ? 'assertive' : 'polite'}>
      <Touchable
        onPress={onDismiss}
        feedback={onDismiss ? 'opacity' : 'none'}
        accessibilityRole={onDismiss ? 'button' : 'text'}
        accessibilityLabel={kind === 'error' ? `Error: ${message}` : message}
        accessibilityHint={onDismiss ? 'Dismisses the message' : undefined}
        style={styles.body}
      >
        <View style={[styles.iconWell, kind === 'success' && styles.iconWellSuccess]}>
          <Icon name={icon.name} size={16} color={icon.color} strokeWidth={2} />
        </View>
        <AppText variant="toast" numberOfLines={6} style={styles.message}>
          {message}
        </AppText>
      </Touchable>
      {actionLabel && onAction ? (
        <Touchable onPress={onAction} haptic="tap" hitSlop={hitSlopFor(64, 32)} accessibilityLabel={actionLabel} style={styles.action}>
          <AppText variant="button" color={palette.pink} numberOfLines={1}>
            {actionLabel}
          </AppText>
        </Touchable>
      ) : null}
      {closable && onDismiss ? (
        <Touchable onPress={onDismiss} hitSlop={hitSlopFor(28)} accessibilityLabel="Dismiss message" style={styles.close}>
          <Icon name="close" size={16} color={colors.iconTertiary} strokeWidth={1.8} />
        </Touchable>
      ) : null}
    </View>
  );
}

export const Toast = memo(ToastImpl);

export interface ToastHostProps {
  /** Extra offset below the safe-area top (default 8). */
  topOffset?: number;
}

/** Renders `useUi().toast` once, at the root. Mount after the navigator so it floats above every screen. */
function ToastHostImpl({ topOffset = spacing.sm }: ToastHostProps) {
  const toast = useUi((s) => s.toast);
  const hideToast = useUi((s) => s.hideToast);
  const insets = useSafeAreaInsets();

  const id = toast?.id;
  const message = toast?.message;
  useEffect(() => {
    // Android announces through accessibilityLiveRegion; iOS needs an explicit announcement.
    if (Platform.OS === 'ios' && message) AccessibilityInfo.announceForAccessibility(message);
  }, [id, message]);

  const action = toast?.action;
  const content = (
    <View collapsable={false} pointerEvents={toast ? "box-none" : "none"} style={[styles.host, { top: insets.top + topOffset }]}>
      {toast && <Animated.View
        key={toast.id}
        entering={enterToast}
        exiting={exitToast}
        style={styles.slot}
      >
        <Toast
          message={toast.message}
          kind={toast.kind}
          actionLabel={action?.label}
          onAction={
            action
              ? () => {
                  hideToast(toast.id);
                  action.onPress();
                }
              : undefined
          }
          onDismiss={() => hideToast(toast.id)}
          closable={toast.durationMs === null}
        />
      </Animated.View>}
    </View>
  );
  // Now Playing is presented above the root stack on iOS. Keep errors visible
  // over that native modal without trapping VoiceOver on the toast.
  if (Platform.OS === 'ios' && toast?.kind === 'error') {
    return <FullWindowOverlay unstable_accessibilityContainerViewIsModal={false}>{content}</FullWindowOverlay>;
  }
  return content;
}

export const ToastHost = memo(ToastHostImpl);

const styles = StyleSheet.create({
  host: { position: 'absolute', left: spacing.margin, right: spacing.margin, alignItems: 'center', zIndex: 1000, elevation: 1000 },
  slot: { width: '100%', maxWidth: 440 },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 52,
    paddingLeft: 10,
    paddingRight: 14,
    paddingVertical: 8,
    gap: 6,
    borderRadius: radii.miniPlayer + 6,
    backgroundColor: colors.bgDeep,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.10)',
    ...shadows.floating,
  },
  body: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 36 },
  iconWell: { width: 30, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(255,255,255,0.08)' },
  iconWellSuccess: { backgroundColor: 'rgba(227,95,223,0.16)' },
  message: { flex: 1, minWidth: 0 },
  action: { paddingHorizontal: 8, height: 32, justifyContent: 'center' },
  close: { width: 28, height: 28, alignItems: 'center', justifyContent: 'center', marginRight: -6 },
});
