// Haptic feedback that follows the user's "Haptics" setting. Fire-and-forget: failures (web, unsupported
// devices) are ignored because feedback is never essential to an action.

import * as Haptics from 'expo-haptics';
import { Platform } from 'react-native';

import { getSettings } from '@/state/settings';

function enabled(): boolean {
  if (Platform.OS === 'web') return false;
  try {
    return getSettings().haptics;
  } catch {
    return true;
  }
}

function swallow(p: Promise<void>): void {
  p.catch(() => undefined);
}

export const haptics = {
  /** Selection change: chips, tabs, segmented controls, seek snapping. */
  selection(): void {
    if (enabled()) swallow(Haptics.selectionAsync());
  },
  /** Light tap: play/pause, like, small toggles. */
  tap(): void {
    if (enabled()) swallow(Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light));
  },
  /** Medium impact: sheet snaps, long-press menus. */
  impact(): void {
    if (enabled()) swallow(Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium));
  },
  success(): void {
    if (enabled()) swallow(Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success));
  },
  warning(): void {
    if (enabled()) swallow(Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning));
  },
  error(): void {
    if (enabled()) swallow(Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error));
  },
};
