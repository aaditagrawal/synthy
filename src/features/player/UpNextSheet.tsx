// Up Next sheet peeking under the Now Playing controls (board1 callout + board1_03): drag
// handle, "Up Next" + "See all", upcoming occurrences, then "Autoplay · similar to …" rows.
// At rest the sheet is translucent over the glow (as on the board) and any vertical drag on it
// expands it; expanded it turns opaque, the list scrolls, and the header drags/taps it back down.

import { FlashList } from '@shopify/flash-list';
import { router } from 'expo-router';
import { useEffect, useEffectEvent, useState } from 'react';
import { ActivityIndicator, BackHandler, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { cancelAnimation, useAnimatedStyle, useSharedValue, withSpring } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { player, usePlayerStore } from '@/player';
import { canEditQueue, sharedPlayback, useDevices } from '@/player/outputs';
import type { QueueItem } from '@/player/types';
import { haptics } from '@/ui/haptics';
import { FrostedSurface } from '@/ui/components/FrostedSurface';
import { spacing } from '@/ui/tokens';

import { openSongActions } from '../actions';
import { remoteControl, type RemoteTrack } from './deviceUi';
import { FONTS, PLAYER_COLORS, UPNEXT } from './look';
import { autoplayHeader, sheetOpenness, snapOpen } from './np-logic';
import { QueueRow } from './QueueRow';
import { autoSubtitleText, upcoming } from './queueOps';
import { useSongsMap } from './useSongs';

const MAX_ROWS = 300;
const SPRING = { damping: 26, stiffness: 240, mass: 0.9 };

type Entry =
  | { kind: 'queue'; item: QueueItem; index: number }
  | { kind: 'autoHeader'; title: string }
  | { kind: 'auto'; item: QueueItem; index: number }
  | { kind: 'autoLoading' }
  | { kind: 'empty' };

export interface UpNextSheetProps {
  /** Resting top (from the screen top) computed by nowPlayingLayout. */
  restingTop: number;
  remote?: RemoteTrack | null;
}

export function UpNextSheet({ restingTop, remote }: UpNextSheetProps) {
  const version = useDevices(s => s.outputVersion);
  const { height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const queue = usePlayerStore((s) => s.queue);
  const index = usePlayerStore((s) => s.index);
  const autoplayItems = usePlayerStore((s) => s.autoplayItems);
  const autoplay = remote ? [] : autoplayItems;
  const autoplayLoading = usePlayerStore((s) => !remote && s.autoplayLoading);
  const context = usePlayerStore((s) => s.context);
  const currentTitle = usePlayerStore((s) => s.current?.title ?? null);

  const expandedTop = insets.top + 8;
  const travel = Math.max(0, restingTop - expandedTop);
  const y = useSharedValue(travel);
  const start = useSharedValue(travel);
  const [expanded, setExpanded] = useState(false);

  // Re-seat when the layout changes (rotation, window resize).
  const reseat = useEffectEvent(() => y.set(expanded ? 0 : travel));
  useEffect(() => { reseat(); }, [travel]);

  useEffect(() => {
    if (!expanded) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      y.set(withSpring(travel, SPRING));
      setExpanded(false);
      return true;
    });
    return () => sub.remove();
  }, [expanded, travel, y]);

  const selectSnap = (open: boolean) => {
    if (open !== expanded) haptics.selection();
    setExpanded(open);
  };

  const snap = (open: boolean) => {
    y.set(withSpring(open ? 0 : travel, SPRING));
    selectSnap(open);
  };

  const makeDrag = () =>
    Gesture.Pan()
      .activeOffsetY([-6, 6])
      .failOffsetX([-24, 24])
      .onStart(() => {
        cancelAnimation(y);
        start.set(y.value);
      })
      .onUpdate((e) => {
        y.set(Math.min(travel, Math.max(0, start.value + e.translationY)));
      })
      .onEnd((e) => {
        const open = snapOpen(y.value, travel, e.velocityY);
        y.set(withSpring(open ? 0 : travel, { ...SPRING, velocity: e.velocityY, overshootClamping: true }));
        scheduleOnRN(selectSnap, open);
      });

  const headerDrag = makeDrag();
  const headerTap = Gesture.Tap().onEnd(() => {
    scheduleOnRN(snap, !expanded);
  });
  // While collapsed the whole peeking sheet is a drag target (rows still take taps); once
  // expanded the list scrolls and only the header drags.
  const bodyDrag = makeDrag().enabled(!expanded);

  const sheetStyle = useAnimatedStyle(() => ({ transform: [{ translateY: y.value }] }));
  const solidStyle = useAnimatedStyle(() => ({ opacity: sheetOpenness(y.value, travel) }));

  const nextIndex = remote ? remote.state.index + 1 : 0;
  const next = remote ? remote.ids.slice(nextIndex, nextIndex + MAX_ROWS).map((songId, i) => ({
    item: { songId, occurrenceId: `shared:${nextIndex + i}:${songId}` }, index: nextIndex + i,
  })) : upcoming(queue, index, MAX_ROWS);
  const lastQueued = !remote && queue.length ? queue[queue.length - 1] : null;
  const ids = [...next.map((n) => n.item.songId), ...autoplay.map((a) => a.songId), ...(lastQueued ? [lastQueued.songId] : [])];
  const songs = useSongsMap(ids);

  const data: Entry[] = next.map((n) => ({ kind: 'queue' as const, item: n.item, index: n.index }));
  if (autoplay.length) {
    const seedTitle = (lastQueued && songs.get(lastQueued.songId)?.title) || currentTitle;
    data.push({ kind: 'autoHeader', title: autoplayHeader(seedTitle, autoplay) });
    autoplay.forEach((item, i) => data.push({ kind: 'auto', item, index: i }));
  } else if (autoplayLoading) {
    data.push({ kind: 'autoLoading' });
  }
  if (data.length === 0) data.push({ kind: 'empty' });

  const onRow = (i: number) => {
    if (remote) void remoteControl(sharedPlayback(), remote.state, 'skip', i);
    else if (canEditQueue(version) && queue[i] && queue[i] === usePlayerStore.getState().queue[i]) player.skipTo(i);
  };
  const onRowMore = (i: number) => {
    if (!canEditQueue(version)) return;
    const it = queue[i];
    if (it && it === usePlayerStore.getState().queue[i]) openSongActions(it.songId, { queueIndex: i, context: context ?? undefined });
  };
  const onAuto = (i: number) => {
    const it = autoplay[i];
    if (!canEditQueue(version) || !it || it !== usePlayerStore.getState().autoplayItems[i]) return;
    if (!player.addToQueue([it.songId])) return;
    // Jump to the occurrence just appended (only when the append is confirmed in the store).
    const q = usePlayerStore.getState().queue;
    const last = q.length - 1;
    if (last >= 0 && q[last].songId === it.songId) player.skipTo(last);
  };
  const onAutoMore = (i: number) => {
    if (!canEditQueue(version)) return;
    const it = autoplay[i];
    if (it) openSongActions(it.songId, { context: context ?? undefined });
  };

  const renderItem = ({ item }: { item: Entry }) => {
    switch (item.kind) {
      case 'queue':
        return (
          <View style={styles.rowWrap}>
            <QueueRow
              song={songs.get(item.item.songId)}
              index={item.index}
              recyclingKey={item.item.occurrenceId}
              onPress={onRow}
              onMore={remote ? undefined : onRowMore}
              fallbackTitle={remote ? `Track ${item.index + 1}` : undefined}
            />
          </View>
        );
      case 'auto':
        return (
          <View style={styles.rowWrap}>
            <QueueRow
              song={songs.get(item.item.songId)}
              index={item.index}
              recyclingKey={`auto:${item.item.occurrenceId}`}
              subtitle={autoSubtitleText(item.item, songs.get(item.item.songId)?.displayArtist || songs.get(item.item.songId)?.artist)}
              onPress={onAuto}
              onMore={onAutoMore}
            />
          </View>
        );
      case 'autoHeader':
        return (
          <Text style={styles.autoHeader} numberOfLines={1}>
            {item.title}
          </Text>
        );
      case 'autoLoading':
        return (
          <View style={styles.autoLoading} accessibilityLiveRegion="polite">
            <ActivityIndicator size="small" color={PLAYER_COLORS.textTertiary} />
            <Text style={styles.autoLoadingText}>Finding similar songs…</Text>
          </View>
        );
      case 'empty':
        return <Text style={styles.empty}>Nothing up next</Text>;
    }
  };

  return (
    <Animated.View
      style={[styles.sheet, { top: expandedTop, height: height - expandedTop + 40 }, sheetStyle]}
      accessibilityLabel="Up Next"
    >
      {/* Only the exposed lip needs live blur. The body fades to an opaque surface as it opens. */}
      <View pointerEvents="none" style={[styles.frost, { height: Math.max(0, height - restingTop) + 40 }]}>
        <FrostedSurface intensity={80} opacity={0.36} />
      </View>
      <Animated.View style={[StyleSheet.absoluteFill, styles.solid, solidStyle]} pointerEvents="none" />
      <GestureDetector gesture={Gesture.Exclusive(headerDrag, headerTap)}>
        <View
          collapsable={false}
          accessible
          accessibilityRole="button"
          accessibilityLabel={expanded ? 'Collapse Up Next' : 'Expand Up Next'}
          accessibilityState={{ expanded }}
          // The grouped header hides the nested "See all" from TalkBack, so both are offered as actions
          // (Android double-tap sends `activate`; onAccessibilityTap alone is iOS-only).
          accessibilityActions={[
            { name: 'activate', label: expanded ? 'Collapse Up Next' : 'Expand Up Next' },
            ...(remote ? [] : [{ name: 'seeAll', label: 'See all of the queue' }]),
          ]}
          onAccessibilityAction={(e) => {
            if (!remote && canEditQueue(version) && e.nativeEvent.actionName === 'seeAll') router.push('/queue');
            else snap(!expanded);
          }}
          onAccessibilityTap={() => snap(!expanded)}
        >
          <View style={styles.handleArea}>
            <View style={styles.handle} />
          </View>
          <View style={styles.header}>
            <Text style={styles.title}>Up Next</Text>
            {!remote && <Pressable
              onPress={() => { if (canEditQueue(version)) router.push('/queue'); }}
              hitSlop={12}
              accessibilityRole="button"
              accessibilityLabel="See all of the queue"
            >
              <Text style={styles.seeAll}>See all</Text>
            </Pressable>}
          </View>
        </View>
      </GestureDetector>
      <GestureDetector gesture={bodyDrag}>
        <View collapsable={false} style={styles.flex}>
          <FlashList
            data={data}
            renderItem={renderItem}
            keyExtractor={(e, i) =>
              e.kind === 'queue' ? e.item.occurrenceId : e.kind === 'auto' ? `auto:${e.item.occurrenceId}` : `${e.kind}:${i}`
            }
            getItemType={(e) => e.kind}
            extraData={songs}
            scrollEnabled={expanded}
            contentContainerStyle={{ paddingBottom: insets.bottom + 60 }}
            showsVerticalScrollIndicator={false}
          />
        </View>
      </GestureDetector>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  sheet: {
    position: 'absolute',
    left: UPNEXT.margin,
    right: UPNEXT.margin,
    borderTopLeftRadius: UPNEXT.radius,
    borderTopRightRadius: UPNEXT.radius,
    backgroundColor: PLAYER_COLORS.sheet,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: PLAYER_COLORS.sheetBorder,
    overflow: 'hidden',
  },
  frost: { position: 'absolute', top: 0, left: 0, right: 0, overflow: 'hidden' },
  solid: { backgroundColor: PLAYER_COLORS.sheetExpanded },
  handleArea: { alignItems: 'center', justifyContent: 'center', paddingTop: spacing.xs, height: UPNEXT.handleRow },
  handle: { width: UPNEXT.handleW, height: UPNEXT.handleH, borderRadius: UPNEXT.handleH / 2, backgroundColor: PLAYER_COLORS.handle },
  header: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    paddingHorizontal: UPNEXT.padX,
    paddingBottom: UPNEXT.headerBottom,
  },
  title: { fontFamily: FONTS.semibold, fontSize: UPNEXT.titleSize, lineHeight: UPNEXT.titleLine, color: PLAYER_COLORS.text },
  seeAll: { fontFamily: FONTS.regular, fontSize: UPNEXT.seeAllSize, color: PLAYER_COLORS.textSecondary },
  rowWrap: { paddingHorizontal: UPNEXT.padX, paddingBottom: UPNEXT.rowGap },
  autoHeader: {
    fontFamily: FONTS.medium,
    fontSize: 13,
    color: PLAYER_COLORS.textTertiary,
    paddingHorizontal: UPNEXT.padX,
    paddingTop: spacing.sm,
    paddingBottom: spacing.md,
  },
  autoLoading: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingHorizontal: UPNEXT.padX, paddingVertical: spacing.sm },
  autoLoadingText: { fontFamily: FONTS.regular, fontSize: 13, color: PLAYER_COLORS.textTertiary },
  empty: { fontFamily: FONTS.regular, fontSize: 14, color: PLAYER_COLORS.textTertiary, paddingHorizontal: UPNEXT.padX, paddingVertical: spacing.sm },
});
