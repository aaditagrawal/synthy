import { useThemedStyles } from '@/ui/theme';
// Full queue ("See all" from Up Next): the current item highlighted, upcoming occurrences with
// long-press drag reorder (UI thread, auto-scroll at the edges, scroll locked while dragging) and
// swipe-to-remove, autoplay suggestions, earlier items, and queue controls (shuffle, repeat,
// autoplay similar, sleep timer, playback speed, clear upcoming, save as playlist).
//
// Index rules: every action resolves the live absolute queue index from the occurrence id at the
// moment it runs (queueOps.resolveDragMove / occurrenceIndex), so a track change during a drag or
// swipe never moves or removes the wrong slot. In shuffle mode the store queue is the shuffled
// traversal, which is exactly what is shown and what player.move() edits.

import { FlashList, type FlashListRef, type ListRenderItemInfo } from '@shopify/flash-list';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentRef, type Ref } from 'react';
import { AccessibilityInfo, Pressable, StyleSheet, Text, View, type ScrollViewProps } from 'react-native';
import Animated, {
  scrollTo,
  useAnimatedRef,
  useFrameCallback,
  useScrollOffset,
  useSharedValue,
  type AnimatedRef,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { scheduleOnRN } from 'react-native-worklets';

import { player, usePlayerStore } from '@/player';
import { canEditQueue, useDevices } from '@/player/outputs';
import type { QueueItem } from '@/player/types';
import { useSettings } from '@/state/settings';
import { Equalizer } from '@/ui/components/Equalizer';
import { GlowBackground } from '@/ui/components/GlowBackground';
import { IconButton } from '@/ui/components/IconButton';
import { useBottomInset } from '@/ui/components/Screen';
import { haptics } from '@/ui/haptics';
import { Icon } from '@/ui/icons';
import { colors, metrics, radii, spacing } from '@/ui/tokens';
import { fonts, typography } from '@/ui/typography';

import { openSongActions } from '../actions';
import { notify } from '../actions/notify';
import { formatLongDuration, plural } from './format';
import { QUEUE_PAD_X, QUEUE_ROW_H, QueueDragGhost, QueueDragRow, useQueueDragState, type QueueDragState } from './QueueDragRow';
import { QueueRow } from './QueueRow';
import { QueueControls } from './queue-controls';
import { QueueClearSheet, QueueSleepSheet, QueueSpeedSheet, SaveQueueDialog } from './QueueSheets';
import {
  autoScrollStep,
  autoSubtitleText,
  clamp,
  defaultQueuePlaylistName,
  dragTarget,
  occurrenceIndex,
  planDrag,
  previous,
  queueSongIds,
  resolveDragMove,
  stepMove,
  upcoming,
} from './queueOps';
import { INITIAL_VISIBLE, rowWindow, visibleRange, windowSongIds, type RowRange } from './queueWindow';
import { cachedSong, useSongsMap, useUpcomingDuration } from './useSongs';

const EDGE_PX = 84;
/** "Clear" is one 24 pt line tall; the slop makes the target 48 pt. */
const CLEAR_SLOP = { top: 12, bottom: 12, left: 8, right: 12 };
const MAX_SCROLL_STEP = 14;

type Row =
  | { kind: 'upHeader' }
  | { kind: 'up'; item: QueueItem; index: number; pos: number }
  | { kind: 'nothingNext' }
  | { kind: 'autoHeader' }
  | { kind: 'auto'; item: QueueItem; i: number }
  | { kind: 'earlierHeader'; count: number }
  | { kind: 'earlier'; item: QueueItem; index: number };

function rowSongId(r: Row): string | null {
  return r.kind === 'up' || r.kind === 'auto' || r.kind === 'earlier' ? r.item.songId : null;
}

const VIEWABILITY = { itemVisiblePercentThreshold: 1, minimumViewTime: 0 };

function rowKey(r: Row): string {
  switch (r.kind) {
    case 'up':
      return r.item.occurrenceId;
    case 'auto':
      return `auto:${r.item.occurrenceId}`;
    case 'earlier':
      return `prev:${r.item.occurrenceId}`;
    default:
      return r.kind;
  }
}

function tick() {
  haptics.selection();
}

/**
 * FlashList calls `renderScrollComponent` as a plain function with `{...props, ref}`; this renders
 * a Reanimated ScrollView whose ref feeds both FlashList and our animated ref (UI-thread scrollTo).
 * The merged ref is cached so it stays stable across FlashList re-renders.
 */
function makeScrollRenderer(animatedRef: AnimatedRef<Animated.ScrollView>) {
  let inner: unknown = undefined;
  let merged: ((node: unknown) => void) | null = null;
  let attached = false;
  const render = function renderQueueScroll(props: ScrollViewProps) {
    const { ref, ...rest } = props as ScrollViewProps & { ref?: Ref<unknown> };
    if (!merged || ref !== inner) {
      inner = ref;
      const target = ref;
      merged = (node: unknown) => {
        attached = node != null;
        animatedRef(node as Parameters<typeof animatedRef>[0]);
        if (typeof target === 'function') target(node);
        else if (target && typeof target === 'object') (target as { current: unknown }).current = node;
      };
    }
    return <Animated.ScrollView {...rest} ref={merged} />;
  };
  /** True while the animated ref points at the mounted scroll view (UI-thread scrollTo works). */
  return { render, isAttached: () => attached };
}

/** Idle drag values (no row lifted, no shifts). Module-level so effects can depend on `drag` only. */
function resetDragValues(drag: QueueDragState) {
  drag.pos.set(-1);
  drag.to.set(-1);
  drag.dy.set(0);
  drag.scroll.set(0);
  drag.ghostReady.set(false);
  drag.releasing.set(false);
}

export function QueueScreen() {
  const version = useDevices(s => s.remote ? null : s.outputVersion);
  // Unmount the editor immediately, including any gesture and dialog. A covered
  // queue route may only pop itself once it is in focus again.
  useFocusEffect(useCallback(() => {
    if (version !== null) return;
    if (router.canGoBack()) router.back();
    else router.replace('/player');
  }, [version]));
  return version === null ? null : <LocalQueue key={version} version={version} />;
}

function LocalQueue({ version }: { version: number }) {
  const themedStyles = useThemedStyles(styles);
  const insets = useSafeAreaInsets();
  const bottomPad = useBottomInset('chrome');
  const queue = usePlayerStore((s) => s.queue);
  const index = usePlayerStore((s) => s.index);
  const context = usePlayerStore((s) => s.context);
  const repeat = usePlayerStore((s) => s.repeat);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const autoplayItems = usePlayerStore((s) => s.autoplayItems);
  const autoplay = useSettings((s) => s.autoplaySimilar);

  const [sheet, setSheet] = useState<'sleep' | 'speed' | 'save' | 'clear' | null>(null);
  const [showEarlier, setShowEarlier] = useState(false);
  const [dragging, setDragging] = useState<{ pos: number; occurrenceId: string; songId: string; index: number } | null>(null);
  // Block-aligned window of rows whose metadata is read (visible rows plus a margin), see queueWindow.ts.
  const [win, setWin] = useState<RowRange>(() => rowWindow(INITIAL_VISIBLE, Number.MAX_SAFE_INTEGER));

  // --- drag machinery (UI thread) ---
  const drag = useQueueDragState();
  const viewportH = useSharedValue(0);
  const contentH = useSharedValue(0);
  const scrollAtStart = useSharedValue(0);
  const scrollRef = useAnimatedRef<Animated.ScrollView>();
  const scrollOffset = useScrollOffset(scrollRef);
  const [scroller] = useState(() => makeScrollRenderer(scrollRef));
  const container = useRef<ComponentRef<typeof View>>(null);
  const listRef = useRef<FlashListRef<Row>>(null);
  /** Upcoming occurrence ids as last rendered (what the user sees when a drag starts). */
  const rendered = useRef<string[]>([]);
  const snapshot = useRef<string[]>([]);

  const next = upcoming(queue, index);
  const earlier = previous(queue, index);
  const current = index >= 0 ? queue[index] : undefined;

  useLayoutEffect(() => {
    rendered.current = next.map((n) => n.item.occurrenceId);
  });

  const autoScroll = useFrameCallback(() => {
    'worklet';
    if (drag.pos.value < 0 || drag.releasing.value) return;
    const step = autoScrollStep(drag.fingerY.value, viewportH.value, EDGE_PX, MAX_SCROLL_STEP);
    if (step === 0) return;
    const base = scrollAtStart.value + drag.scroll.value;
    const max = Math.max(0, contentH.value - viewportH.value);
    const target = clamp(base + step, 0, max);
    if (Math.abs(target - base) < 0.5) return;
    drag.scroll.set(drag.scroll.get() + target - base);
    scrollTo(scrollRef, 0, target, false);
    const t = dragTarget(drag.pos.value, drag.dy.value + drag.scroll.value, QUEUE_ROW_H, 0, drag.count.value - 1);
    if (t !== drag.to.value) {
      drag.to.set(t);
      scheduleOnRN(tick);
    }
  }, false);

  // A drag whose row left "Up next" meanwhile (it started playing, or the queue was replaced) is void.
  const activeDrag = dragging && occurrenceIndex(queue, dragging.occurrenceId) > index ? dragging : null;

  // Show the floating copy before hiding the original slot (no blank frame).
  useEffect(() => {
    if (activeDrag) drag.ghostReady.set(true);
  }, [activeDrag, drag]);

  // After a drop the list re-renders in the new order in the same commit; then clear the shifts.
  useLayoutEffect(() => {
    if (activeDrag) return;
    resetDragValues(drag);
    autoScroll.setActive(false);
  }, [activeDrag, autoScroll, drag]);

  // Never leave the auto-scroll frame callback running.
  useEffect(() => () => autoScroll.setActive(false), [autoScroll]);

  const measure = () => {
    container.current?.measureInWindow((_x, y, _w, h) => {
      drag.viewTop.set(y);
      viewportH.set(h);
    });
  };

  const onDragStart = (pos: number) => {
    snapshot.current = rendered.current.slice();
    const occ = snapshot.current[pos];
    const st = usePlayerStore.getState();
    const i = occ ? occurrenceIndex(st.queue, occ) : -1;
    if (!canEditQueue(version) || !occ || i <= st.index) {
      resetDragValues(drag);
      return;
    }
    haptics.impact();
    // FlashList's own offset is the source of truth at the start; during the drag only auto-scroll moves it.
    scrollAtStart.set(listRef.current?.getAbsoluteLastScrollOffset() ?? scrollOffset.get());
    setDragging({ pos, occurrenceId: occ, songId: st.queue[i].songId, index: i });
    if (scroller.isAttached()) autoScroll.setActive(true);
  };

  const onDragRelease = (pos: number, to: number) => {
    autoScroll.setActive(false);
    if (to !== pos && canEditQueue(version)) {
      const plan = planDrag(snapshot.current, pos, to);
      const st = usePlayerStore.getState();
      const m = plan ? resolveDragMove(st.queue.map((q) => q.occurrenceId), st.index, plan) : null;
      if (m) {
        player.move(m.from, m.to);
        haptics.tap();
      } else if (plan) {
        notify('The queue changed while you were dragging. Nothing was moved.');
      }
    }
    setDragging(null);
  };

  const onRemove = (occ: string): boolean => {
    if (!canEditQueue(version)) return false;
    const st = usePlayerStore.getState();
    const i = occurrenceIndex(st.queue, occ);
    if (i < 0 || i <= st.index || !player.removeAt(i)) return false;
    haptics.tap();
    AccessibilityInfo.announceForAccessibility('Removed from queue');
    return true;
  };

  const onStep = (occ: string, dir: -1 | 1) => {
    if (!canEditQueue(version)) return;
    const st = usePlayerStore.getState();
    const m = stepMove(st.queue.length, st.index, occurrenceIndex(st.queue, occ), dir);
    if (!m) return;
    player.move(m.from, m.to);
    AccessibilityInfo.announceForAccessibility(`Moved to position ${m.to - st.index} of ${st.queue.length - st.index - 1} in Up next`);
  };

  const onPress = (i: number) => {
    if (canEditQueue(version) && queue[i] && queue[i] === usePlayerStore.getState().queue[i]) player.skipTo(i);
  };
  const onMore = (i: number) => {
    if (!canEditQueue(version)) return;
    const it = queue[i];
    if (it && it === usePlayerStore.getState().queue[i]) openSongActions(it.songId, { queueIndex: i, context: context ?? undefined });
  };
  const onAutoMore = (k: number) => {
    if (!canEditQueue(version)) return;
    const it = autoplayItems[k];
    if (it) openSongActions(it.songId, { context: context ?? undefined });
  };

  // --- rows ---
  const showAuto = autoplay && autoplayItems.length > 0;
  const allIds = useMemo(() => queueSongIds(queue), [queue]);
  // Up Next total: duration sums read in SQL once per queue edit, not a metadata read of every upcoming row.
  const upcomingSec = useUpcomingDuration(allIds, index);

  const rows: Row[] = [{ kind: 'upHeader' }];
  if (next.length) for (const n of next) rows.push({ kind: 'up', item: n.item, index: n.index, pos: rows.length - 1 });
  else rows.push({ kind: 'nothingNext' });
  if (showAuto) {
    rows.push({ kind: 'autoHeader' });
    autoplayItems.forEach((item, i) => rows.push({ kind: 'auto', item, i }));
  }
  if (earlier.length) {
    rows.push({ kind: 'earlierHeader', count: earlier.length });
    if (showEarlier) for (const e of earlier) rows.push({ kind: 'earlier', item: e.item, index: e.index });
  }

  // Metadata only for the rows on screen plus a margin (and the current and dragged songs). Rows outside the
  // window fall back to the shared cache, then a skeleton, until they scroll into it.
  const ids = windowSongIds(rows, win, rowSongId, [current?.songId, dragging?.songId]);
  const fetched = useSongsMap(ids);
  const songs = {
    get: (id: string) => fetched.get(id) ?? cachedSong(id),
  };
  const onViewableItemsChanged = ({ viewableItems }: { viewableItems: { index: number | null; isViewable: boolean }[] }) => {
    const visible = visibleRange(viewableItems);
    if (!visible) return;
    const want = rowWindow(visible, Number.MAX_SAFE_INTEGER);
    setWin((w) => (w.first === want.first && w.last === want.last ? w : want));
  };

  const renderItem = ({ item: r }: ListRenderItemInfo<Row>) => {
    switch (r.kind) {
      case 'upHeader':
        return (
          <View>
            <View style={themedStyles.upHeader}>
              <View style={themedStyles.upTitleRow}>
                <Text style={[themedStyles.sectionTitle, themedStyles.flex]}>Up Next</Text>
              <Pressable
                onPress={() => setSheet('clear')}
                hitSlop={CLEAR_SLOP}
                style={themedStyles.clearHit}
                accessibilityRole="button"
                accessibilityLabel="Clear or stop"
                accessibilityHint="Clear upcoming songs, stop playback, or clear the whole queue"
              >
                <Text style={themedStyles.link}>Clear</Text>
              </Pressable>
              </View>
              <Text style={themedStyles.upMeta}>
                {next.length ? `${plural(next.length, 'song')}${upcomingSec > 0 ? ` · ${formatLongDuration(upcomingSec)}` : ''}` : 'Nothing queued'}
              </Text>
            </View>
            {next.length > 1 ? <Text style={themedStyles.hint}>Hold a song to drag it. Swipe left to remove.</Text> : <View style={themedStyles.hintGap} />}
          </View>
        );
      case 'up':
        return (
          <QueueDragRow
            item={r.item}
            index={r.index}
            pos={r.pos}
            count={next.length}
            song={songs.get(r.item.songId)}
            drag={drag}
            onDragStart={onDragStart}
            onDragRelease={onDragRelease}
            onRemove={onRemove}
            onStep={onStep}
            onPress={onPress}
            onMore={onMore}
          />
        );
      case 'nothingNext':
        return (
          <Text style={themedStyles.nothing}>
            {autoplay
              ? 'Autoplay is on: similar songs from your Navidrome library play when this song ends.'
              : repeat === 'one'
                ? 'This song repeats.'
                : 'Nothing plays after this song. Add songs with Play next or Add to queue.'}
          </Text>
        );
      case 'autoHeader':
        return (
          <View style={themedStyles.subHeader}>
            <Text style={themedStyles.subTitle}>Autoplay</Text>
            <Text style={themedStyles.upMeta}>Similar songs play after your queue ends</Text>
          </View>
        );
      case 'auto':
        return (
          <View style={themedStyles.plainRow}>
            <QueueRow song={songs.get(r.item.songId)} index={r.i} recyclingKey={`auto:${r.item.occurrenceId}`} subtitle={autoSubtitleText(r.item, songs.get(r.item.songId)?.displayArtist || songs.get(r.item.songId)?.artist)} onMore={onAutoMore} showLike />
          </View>
        );
      case 'earlierHeader':
        return (
          <Pressable
            onPress={() => setShowEarlier((v) => !v)}
            style={({ pressed }) => [themedStyles.earlierToggle, pressed && themedStyles.pressed]}
            accessibilityRole="button"
            accessibilityState={{ expanded: showEarlier }}
            accessibilityLabel={`Earlier in this queue, ${plural(r.count, 'song')}`}
          >
            <Text style={themedStyles.subTitle}>Earlier in this queue</Text>
            <Text style={themedStyles.earlierCount}>{r.count}</Text>
            <Icon name={showEarlier ? 'chevronUp' : 'chevronDown'} size={16} color={colors.textTertiary} />
          </Pressable>
        );
      case 'earlier':
        return (
          <View style={[themedStyles.plainRow, themedStyles.played]}>
            <QueueRow song={songs.get(r.item.songId)} index={r.index} recyclingKey={`prev:${r.item.occurrenceId}`} onPress={onPress} onMore={onMore} showLike />
          </View>
        );
    }
  };

  const header = (
    <View>
      {current ? (
        <View style={themedStyles.nowBlock}>
          <View style={themedStyles.nowLabelRow}>
            <Text style={themedStyles.sectionLabel}>Now playing</Text>
            <Equalizer playing={isPlaying} height={12} bars={3} />
          </View>
          <View style={themedStyles.currentRow}>
            <QueueRow song={songs.get(current.songId)} index={index} recyclingKey={`cur:${current.occurrenceId}`} current onMore={onMore} showLike />
          </View>
        </View>
      ) : null}
      <QueueControls onSleep={() => setSheet('sleep')} onSpeed={() => setSheet('speed')} />
    </View>
  );

  const ghostSong = activeDrag ? songs.get(activeDrag.songId) : undefined;

  return (
    <View style={themedStyles.root}>
      <GlowBackground variant="soft" />
      <View style={[themedStyles.topBar, { paddingTop: insets.top + spacing.pageTop }]}>
        <IconButton icon="chevronLeft" accessibilityLabel="Back" variant="plain" size={44} iconSize={26} alignGlyph="leading" onPress={() => router.back()} style={themedStyles.backOnTitle} />
        <View style={themedStyles.topTitle}>
          <Text style={typography.screenTitle} accessibilityRole="header">
            Queue
          </Text>
          {context?.title ? (
            <Text style={[typography.caption, themedStyles.topSubtitle]} numberOfLines={1}>
              Playing from {context.title}
            </Text>
          ) : null}
        </View>
        <Pressable
          onPress={() => setSheet('save')}
          disabled={!allIds.length}
          hitSlop={8}
          style={({ pressed }) => [themedStyles.saveButton, !allIds.length && themedStyles.disabled, pressed && themedStyles.pressed]}
          accessibilityRole="button"
          accessibilityLabel="Save queue as playlist"
          accessibilityState={{ disabled: !allIds.length }}
        >
          <Icon name="playlistAdd" size={16} color={colors.text} />
          <Text style={themedStyles.saveText}>Save</Text>
        </Pressable>
      </View>
      {queue.length === 0 ? (
        <View style={themedStyles.empty}>
          <Icon name="queue" size={40} color={colors.iconTertiary} />
          <Text style={[typography.emptyTitle, themedStyles.emptyTitle]}>Your queue is empty</Text>
          <Text style={[typography.emptyBody, themedStyles.emptyBody]}>Play an album, playlist or mix and its songs show up here.</Text>
        </View>
      ) : (
        <View ref={container} style={themedStyles.flex} onLayout={measure} collapsable={false}>
          <FlashList
            ref={listRef}
            data={rows}
            keyExtractor={rowKey}
            getItemType={(r) => r.kind}
            renderItem={renderItem}
            extraData={fetched}
            viewabilityConfig={VIEWABILITY}
            onViewableItemsChanged={onViewableItemsChanged}
            ListHeaderComponent={header}
            ListFooterComponent={<View style={{ height: bottomPad + 16 }} />}
            renderScrollComponent={scroller.render}
            onContentSizeChange={(_w, h) => {
              contentH.set(h);
            }}
            scrollEnabled={!activeDrag}
            showsVerticalScrollIndicator={false}
          />
          {activeDrag ? (
            <QueueDragGhost song={ghostSong} occurrenceId={activeDrag.occurrenceId} index={activeDrag.index} drag={drag} viewportH={viewportH} />
          ) : null}
        </View>
      )}
      <QueueSleepSheet visible={sheet === 'sleep'} onClose={() => setSheet(null)} />
      <QueueSpeedSheet visible={sheet === 'speed'} onClose={() => setSheet(null)} />
      <QueueClearSheet visible={sheet === 'clear'} onClose={() => setSheet(null)} upcomingCount={next.length} />
      <SaveQueueDialog
        visible={sheet === 'save'}
        onClose={() => setSheet(null)}
        songIds={allIds}
        defaultName={defaultQueuePlaylistName(new Date(), context?.title)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  flex: { flex: 1 },
  pressed: { opacity: 0.7 },
  disabled: { opacity: 0.35 },
  played: { opacity: 0.55 },
  // Same metrics as the shared PageHeader (SC-7): back chevron ink on the gutter, title right after it, the
  // Save pill ending on the right gutter, `titleGap` before the first content.
  // flex-start + centring offsets keep the back chevron and Save on the "Queue" line, not the two-line block centre.
  topBar: { flexDirection: 'row', alignItems: 'flex-start', paddingHorizontal: spacing.margin, paddingBottom: spacing.titleGap, gap: spacing.xs },
  backOnTitle: { marginTop: (typography.screenTitle.lineHeight - 44) / 2 },
  topTitle: { flex: 1, minWidth: 0 },
  topSubtitle: { marginTop: spacing.textPair },
  saveButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.iconLabel,
    minHeight: metrics.chipHeight,
    paddingHorizontal: spacing.md,
    borderRadius: radii.pill,
    backgroundColor: colors.fillButton,
    marginLeft: spacing.sm,
    marginTop: (typography.screenTitle.lineHeight - metrics.chipHeight) / 2,
  },
  saveText: { fontFamily: fonts.medium, fontSize: 13, color: colors.text },
  nowBlock: { paddingHorizontal: spacing.sm },
  nowLabelRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingHorizontal: spacing.sm, paddingBottom: spacing.sm },
  sectionLabel: { fontFamily: fonts.medium, fontSize: 13, color: colors.textTertiary },
  currentRow: { paddingHorizontal: spacing.sm, paddingVertical: 6, borderRadius: 16, backgroundColor: 'rgba(255,255,255,0.06)' },
  upHeader: { paddingHorizontal: QUEUE_PAD_X, paddingTop: spacing.sectionGap },
  upTitleRow: { flexDirection: 'row', alignItems: 'center' },
  sectionTitle: { ...typography.sectionTitle },
  upMeta: { ...typography.caption, marginTop: spacing.textPair },
  link: { fontFamily: fonts.medium, fontSize: 14, color: colors.link },
  // One title line tall so "Clear" sits on the "Up Next" line; CLEAR_SLOP restores a 48 pt target.
  clearHit: { height: typography.sectionTitle.lineHeight, justifyContent: 'center', paddingLeft: spacing.md },
  hint: { ...typography.captionSmall, paddingHorizontal: QUEUE_PAD_X, paddingTop: spacing.xs, paddingBottom: spacing.sm },
  hintGap: { height: spacing.sm },
  // Follows the header's `hintGap`; the next section brings its own `sectionGap`.
  nothing: { ...typography.caption, paddingHorizontal: QUEUE_PAD_X },
  subHeader: { paddingHorizontal: QUEUE_PAD_X, paddingTop: spacing.sectionGap, paddingBottom: spacing.sm },
  subTitle: { fontFamily: fonts.semibold, fontSize: 15, color: colors.text },
  plainRow: { paddingHorizontal: QUEUE_PAD_X, height: QUEUE_ROW_H, justifyContent: 'center' },
  earlierToggle: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingHorizontal: QUEUE_PAD_X, paddingTop: spacing.sectionGap, paddingBottom: spacing.sm },
  earlierCount: { ...typography.caption, flex: 1 },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 32 },
  emptyTitle: { marginTop: 16 },
  emptyBody: { textAlign: 'center', marginTop: 8 },
});
