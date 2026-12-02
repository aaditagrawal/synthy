import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef } from 'react';
import { AppState } from 'react-native';

import { useSession } from '@/state/session';

import type { ActivityItem } from './activity';
import { markActivitySeen, refreshActivity, useNotifications } from './notifications';

const FEED_POLL_MS = 30_000;
const NO_ITEMS: readonly ActivityItem[] = [];
const BELL_POLL_MS = 120_000;

/**
 * Keeps the bell dot current while Home is focused and the app is active (cheap: three small
 * server reads every two minutes, skipped offline).
 */
export function useBellActivity(): boolean {
  const accountId = useSession((s) => s.account?.id ?? null);
  const hasUnseen = useNotifications((s) => s.hasUnseen && s.accountId === accountId);

  useFocusEffect(
    useCallback(() => {
      if (!accountId) return;
      void refreshActivity();
      const timer = setInterval(() => {
        if (AppState.currentState === 'active') void refreshActivity();
      }, BELL_POLL_MS);
      return () => clearInterval(timer);
    }, [accountId]),
  );
  return hasUnseen;
}

/**
 * Notifications screen: "new since" is frozen at the previous visit while the screen is open, and
 * the feed is marked seen once it has loaded and again when the user leaves it.
 */
export function useActivityFeed() {
  const accountId = useSession((s) => s.account?.id ?? null);
  const cutoff = useRef<number | null | undefined>(undefined);
  const ownAccount = useNotifications((s) => s.accountId === accountId);
  const items = useNotifications((s) => s.items);
  const loading = useNotifications((s) => s.loading);
  const refreshing = useNotifications((s) => s.refreshing);
  const error = useNotifications((s) => s.error);
  const refreshedAt = useNotifications((s) => s.refreshedAt);

  useEffect(() => {
    cutoff.current = undefined;
  }, [accountId]);

  const refresh = useCallback(() => {
    if (cutoff.current === undefined) cutoff.current = useNotifications.getState().lastSeenAt;
    return refreshActivity({ newSince: cutoff.current });
  }, []);

  useFocusEffect(
    useCallback(() => {
      if (!accountId) return;
      // The "new since" cutoff is captured before the first read, so the bell clears as soon as
      // the feed is on screen (also if the app is closed from here).
      void refresh().finally(() => markActivitySeen());
      const timer = setInterval(() => {
        if (AppState.currentState === 'active') void refresh();
      }, FEED_POLL_MS);
      return () => {
        clearInterval(timer);
        markActivitySeen();
      };
    }, [accountId, refresh]),
  );

  return {
    items: ownAccount ? items : NO_ITEMS,
    loading,
    refreshing,
    error,
    refreshedAt,
    refresh,
  };
}
