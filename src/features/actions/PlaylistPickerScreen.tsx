import { useThemedStyles } from '@/ui/theme';
// "Add to playlist" picker (route /playlist-picker?songIds=a,b). Rendered by a transparentModal
// route as a Synthy bottom sheet over a dim backdrop: tap the backdrop, swipe the header down or
// press back to dismiss. Lists the signed-in user's editable playlists (SQLite first, refreshed
// from the server when online), creates a new playlist with the songs, and warns about songs that
// are already in the chosen playlist (prior-art a.10). Toasts report confirmed writes only.

import { FlashList } from '@shopify/flash-list';
import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, useSharedValue, withSpring, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { scheduleOnRN } from 'react-native-worklets';

import { friendlyMessage } from '@/api/errors';
import type { Playlist } from '@/api/types';
import { listPlaylists, type PlaylistRow } from '@/db/repo/playlists';
import { useIsOffline } from '@/downloads/network';
import { getClientOrNull, useSession } from '@/state/session';
import { haptics } from '@/ui/haptics';
import { Icon } from '@/ui/icons';
import { colors, metrics, radii, spacing } from '@/ui/tokens';
import { fonts } from '@/ui/typography';

import { Cover } from '../player/Cover';
import { notify } from './notify';
import {
  duplicateMessage,
  exceedsPlaylistLimit,
  findDuplicates,
  parseSongIds,
  pickablePlaylists,
  pickerTitle,
  PLAYLIST_NAME_MAX,
  playlistNameError,
  songCountLabel,
  type DuplicateReport,
  type PickablePlaylist,
} from './picker';
import { addSongsToPlaylist, createPlaylistFrom } from './playlistWrites';

interface PickerItem extends PickablePlaylist {
  coverArt: string | null;
}

const ROW_H = 64;

function fromRow(r: PlaylistRow): PickerItem {
  return {
    id: r.id,
    name: r.name,
    owner: r.owner,
    readonly: r.readonly,
    songCount: r.songCount,
    changedAt: r.changedAt,
    validUntil: r.validUntil,
    coverArt: r.coverArt || null,
  };
}

function fromApi(p: Playlist): PickerItem {
  return {
    id: p.id,
    name: p.name,
    owner: p.owner ?? null,
    readonly: p.readonly,
    songCount: p.songCount,
    changedAt: p.changed,
    validUntil: p.validUntil ?? null,
    coverArt: p.coverArt ?? null,
  };
}

type PickerView =
  | { kind: 'list' }
  | { kind: 'create' }
  | { kind: 'duplicates'; playlist: PickerItem; report: DuplicateReport; message: string };

function dismiss() {
  if (router.canGoBack()) router.back();
  else router.replace('/');
}

export function PlaylistPickerScreen() {
  const themedStyles = useThemedStyles(styles);
  const params = useLocalSearchParams<{ songIds?: string | string[] }>();
  const songIds = useMemo(() => parseSongIds(params.songIds), [params.songIds]);
  const username = useSession((s) => s.account?.username ?? null);
  const offline = useIsOffline();
  const insets = useSafeAreaInsets();
  const { height: winH } = useWindowDimensions();

  const [items, setItems] = useState<PickerItem[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [view, setView] = useState<PickerView>({ kind: 'list' });
  const [attempt, setAttempt] = useState(0);
  const leaving = useRef(false);

  // Local list first (offline-first), then the server's current list when online.
  useEffect(() => {
    let alive = true;
    void (async () => {
      setLoadError(null);
      const local = await listPlaylists({ owner: username ?? undefined }).catch(() => null);
      if (!alive) return;
      if (local) setItems(pickablePlaylists(local.map(fromRow), username));
      const client = getClientOrNull();
      if (offline || !client) {
        if (!local) setLoadError('Your playlists are not available offline yet.');
        return;
      }
      setRefreshing(true);
      const remote = await client.getPlaylists().then(
        (list) => ({ ok: true as const, list }),
        (error: unknown) => ({ ok: false as const, error }),
      );
      if (!alive) return;
      setRefreshing(false);
      if (remote.ok) setItems(pickablePlaylists(remote.list.map(fromApi), username));
      else if (!local?.length) {
        // With nothing cached, an empty list would be a guess: show the error with Retry instead.
        setItems(null);
        setLoadError(friendlyMessage(remote.error));
      }
    })();
    return () => {
      alive = false;
    };
  }, [username, offline, attempt]);

  const close = useCallback(() => {
    if (leaving.current) return;
    leaving.current = true;
    dismiss();
  }, []);

  const finishAdd = useCallback(
    async (p: PickerItem, ids: string[]) => {
      setBusyId(p.id);
      const res = await addSongsToPlaylist(p.id, ids, p.name);
      setBusyId(null);
      if (res.ok) {
        haptics.success();
        notify(res.message, 'success');
        close();
      } else {
        notify(res.message, 'error');
        setView({ kind: 'list' });
      }
    },
    [close],
  );

  const choose = useCallback(
    async (p: PickerItem) => {
      if (busyId || offline || !songIds.length) return;
      haptics.selection();
      const client = getClientOrNull();
      if (!client) {
        notify('Sign in to edit playlists.', 'error');
        return;
      }
      setBusyId(p.id);
      let existing: string[];
      let count = p.songCount;
      try {
        const full = await client.getPlaylist(p.id);
        existing = full.entry.map((e) => e.id);
        count = full.entry.length;
      } catch (e) {
        setBusyId(null);
        notify(`Could not open “${p.name}”. ${friendlyMessage(e)}`, 'error');
        return;
      }
      if (exceedsPlaylistLimit(count, songIds.length)) {
        setBusyId(null);
        notify(`“${p.name}” would go over Navidrome's 2,000-song limit. Nothing was sent.`, 'error');
        return;
      }
      const report = findDuplicates(existing, songIds);
      const message = duplicateMessage(report, songIds.length, p.name);
      if (message) {
        setBusyId(null);
        haptics.warning();
        setView({ kind: 'duplicates', playlist: p, report, message });
        return;
      }
      await finishAdd(p, songIds);
    },
    [busyId, offline, songIds, finishAdd],
  );

  // Swipe-down to dismiss from the header (UI thread), plus a backdrop fade-in.
  const y = useSharedValue(0);
  const fade = useSharedValue(0);
  useEffect(() => {
    fade.set(withTiming(1, { duration: 280 }));
  }, [fade]);
  const drag = usePanGesture({
    activeOffsetY: [-6, 6],
    failOffsetX: [-24, 24],
    onUpdate: (e) => {
      'worklet';
      y.set(Math.max(0, e.translationY));
    },
    onDeactivate: (e) => {
      'worklet';
      if (e.translationY > 120 || e.velocityY > 900) scheduleOnRN(close);
      else y.set(withSpring(0, { damping: 22, stiffness: 260 }));
    },
  });
  const sheetAnim = useAnimatedStyle(() => ({ transform: [{ translateY: y.get() }] }));
  const backdropAnim = useAnimatedStyle(() => ({ opacity: fade.get() }));

  const listH = Math.min(Math.max(1, items?.length ?? 0) * ROW_H, winH * 0.48);
  const title = pickerTitle(songIds.length);

  let body: ReactNode;
  if (!songIds.length) {
    body = <Message text="Nothing to add. Choose songs first." action="Close" onAction={close} />;
  } else if (view.kind === 'create') {
    body = <CreateView songIds={songIds} offline={offline} onBack={() => setView({ kind: 'list' })} onDone={close} />;
  } else if (view.kind === 'duplicates') {
    body = (
      <DuplicateView
        state={view}
        busy={busyId === view.playlist.id}
        onAddAll={() => void finishAdd(view.playlist, songIds)}
        onSkip={() => void finishAdd(view.playlist, view.report.fresh)}
        onCancel={() => setView({ kind: 'list' })}
      />
    );
  } else {
    body = (
      <View>
        {offline ? (
          <View style={themedStyles.banner} accessibilityRole="alert">
            <Icon name="wifiOff" size={16} color={colors.textSecondary} />
            <Text style={themedStyles.bannerText}>You{'’'}re offline. Adding to a playlist needs a connection.</Text>
          </View>
        ) : null}
        <NewPlaylistRow disabled={offline} onPress={() => setView({ kind: 'create' })} />
        {items == null ? (
          loadError ? (
            <Message text={loadError} action={offline ? undefined : 'Retry'} onAction={() => setAttempt((n) => n + 1)} />
          ) : (
            <View style={themedStyles.loading}>
              <ActivityIndicator color="rgba(255,255,255,0.6)" />
            </View>
          )
        ) : items.length === 0 ? (
          <Text style={themedStyles.empty}>
            {refreshing ? 'Checking Navidrome for your playlists…' : 'You have no playlists you can add to yet. Create one above.'}
          </Text>
        ) : (
          <View style={{ height: listH }}>
            <FlashList
              data={items}
              keyExtractor={(p) => p.id}
              extraData={busyId}
              renderItem={({ item }) => (
                <PlaylistRowView item={item} busy={busyId === item.id} disabled={offline || (!!busyId && busyId !== item.id)} onPress={choose} />
              )}
              showsVerticalScrollIndicator={false}
              bounces={false}
            />
          </View>
        )}
      </View>
    );
  }

  return (
    <KeyboardAvoidingView behavior="padding" style={themedStyles.root}>
      <Animated.View style={[themedStyles.backdrop, backdropAnim]}>
        <Pressable style={StyleSheet.absoluteFill} onPress={close} accessibilityRole="button" accessibilityLabel="Close" />
      </Animated.View>
      <Animated.View
        style={[themedStyles.sheet, { paddingBottom: insets.bottom + 12, maxHeight: winH * 0.9 }, sheetAnim]}
        accessibilityViewIsModal
        accessibilityLabel={title}
      >
        <GestureDetector gesture={drag}>
          <View collapsable={false}>
            <View style={themedStyles.handleArea}>
              <View style={themedStyles.handle} />
            </View>
            <View style={themedStyles.header}>
              <Text style={themedStyles.title} numberOfLines={1} accessibilityRole="header">
                {title}
              </Text>
              {refreshing && items ? <ActivityIndicator size="small" color="rgba(255,255,255,0.5)" /> : null}
            </View>
          </View>
        </GestureDetector>
        {body}
      </Animated.View>
    </KeyboardAvoidingView>
  );
}

function NewPlaylistRow({ disabled, onPress }: { disabled: boolean; onPress(): void }) {
  const themedStyles = useThemedStyles(styles);
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [themedStyles.row, pressed && themedStyles.rowPressed, disabled && themedStyles.rowDisabled]}
      accessibilityRole="button"
      accessibilityLabel="New playlist"
      accessibilityState={{ disabled }}
    >
      <View style={themedStyles.newTile}>
        <Icon name="plus" size={22} color={colors.text} />
      </View>
      <Text style={themedStyles.rowTitle}>New playlist</Text>
    </Pressable>
  );
}

function PlaylistRowView({
  item,
  busy,
  disabled,
  onPress,
}: {
  item: PickerItem;
  busy: boolean;
  disabled: boolean;
  onPress(p: PickerItem): void;
}) {
  const themedStyles = useThemedStyles(styles);
  return (
    <Pressable
      onPress={() => onPress(item)}
      disabled={disabled || busy}
      style={({ pressed }) => [themedStyles.row, pressed && themedStyles.rowPressed, disabled && themedStyles.rowDisabled]}
      accessibilityRole="button"
      accessibilityLabel={`${item.name}, ${songCountLabel(item.songCount)}`}
      accessibilityState={{ disabled, busy }}
    >
      <Cover coverArtId={item.coverArt} size={46} radius={8} recyclingKey={item.id} />
      <View style={themedStyles.rowText}>
        <Text style={themedStyles.rowTitle} numberOfLines={1}>
          {item.name}
        </Text>
        <Text style={themedStyles.rowSub} numberOfLines={1}>
          {songCountLabel(item.songCount)}
        </Text>
      </View>
      {busy ? <ActivityIndicator size="small" color="rgba(255,255,255,0.7)" /> : null}
    </Pressable>
  );
}

function Message({ text, action, onAction }: { text: string; action?: string; onAction?(): void }) {
  const themedStyles = useThemedStyles(styles);
  return (
    <View style={themedStyles.message}>
      <Text style={themedStyles.messageText}>{text}</Text>
      {action && onAction ? (
        <Pressable onPress={onAction} style={[themedStyles.button, themedStyles.ghost]} accessibilityRole="button">
          <Text style={themedStyles.buttonText}>{action}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

function DuplicateView({
  state,
  busy,
  onAddAll,
  onSkip,
  onCancel,
}: {
  state: { playlist: PickerItem; report: DuplicateReport; message: string };
  busy: boolean;
  onAddAll(): void;
  onSkip(): void;
  onCancel(): void;
}) {
  const themedStyles = useThemedStyles(styles);
  const canSkip = state.report.fresh.length > 0;
  return (
    <View style={themedStyles.sub} accessibilityLiveRegion="polite">
      <View style={themedStyles.dupHead}>
        <Icon name="alert" size={20} color={colors.accent} />
        <Text style={themedStyles.dupTitle}>Already added</Text>
      </View>
      <Text style={themedStyles.dupText}>{state.message}</Text>
      {canSkip ? (
        <Pressable onPress={onSkip} disabled={busy} style={[themedStyles.button, busy && themedStyles.buttonDisabled]} accessibilityRole="button">
          {busy ? <ActivityIndicator color="#fff" /> : <Text style={themedStyles.buttonText}>Add new songs only</Text>}
        </Pressable>
      ) : null}
      <Pressable
        onPress={onAddAll}
        disabled={busy}
        style={[themedStyles.button, canSkip && themedStyles.ghost, busy && themedStyles.buttonDisabled]}
        accessibilityRole="button"
      >
        {busy && !canSkip ? <ActivityIndicator color="#fff" /> : <Text style={themedStyles.buttonText}>Add anyway</Text>}
      </Pressable>
      <Pressable onPress={onCancel} disabled={busy} style={themedStyles.textButton} accessibilityRole="button">
        <Text style={themedStyles.textButtonLabel}>Cancel</Text>
      </Pressable>
    </View>
  );
}

function CreateView({ songIds, offline, onBack, onDone }: { songIds: string[]; offline: boolean; onBack(): void; onDone(): void }) {
  const themedStyles = useThemedStyles(styles);
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const invalid = playlistNameError(name);

  const save = async () => {
    if (saving || offline) return;
    const problem = playlistNameError(name);
    if (problem) {
      setError(problem);
      return;
    }
    setSaving(true);
    setError(null);
    const res = await createPlaylistFrom(name, songIds);
    setSaving(false);
    if (res.ok) {
      haptics.success();
      notify(res.message, 'success');
      onDone();
    } else {
      setError(res.message);
    }
  };

  return (
    <View style={themedStyles.sub}>
      <View style={themedStyles.backRow}>
        <Pressable onPress={onBack} hitSlop={12} accessibilityRole="button" accessibilityLabel="Back" style={themedStyles.backButton}>
          <Icon name="chevronLeft" size={22} color={colors.text} />
        </Pressable>
        <Text style={themedStyles.backTitle}>New playlist</Text>
      </View>
      <TextInput
        value={name}
        onChangeText={(t) => {
          setName(t);
          if (error) setError(null);
        }}
        autoFocus
        maxLength={PLAYLIST_NAME_MAX}
        returnKeyType="done"
        onSubmitEditing={() => void save()}
        style={themedStyles.input}
        placeholder="Playlist name"
        placeholderTextColor="rgba(255,255,255,0.4)"
        accessibilityLabel="Playlist name"
        editable={!saving}
      />
      <Text style={[themedStyles.note, error ? themedStyles.noteError : null]} accessibilityLiveRegion="polite">
        {error ?? (offline ? 'Creating a playlist needs a connection.' : `${songCountLabel(songIds.length)} will be added.`)}
      </Text>
      <Pressable
        onPress={() => void save()}
        disabled={saving || !!invalid || offline}
        style={[themedStyles.button, (saving || !!invalid || offline) && themedStyles.buttonDisabled]}
        accessibilityRole="button"
        accessibilityLabel="Create playlist"
      >
        {saving ? <ActivityIndicator color="#fff" /> : <Text style={themedStyles.buttonText}>Create</Text>}
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, justifyContent: 'flex-end' },
  backdrop: { ...StyleSheet.absoluteFill, backgroundColor: colors.backdrop },
  sheet: {
    backgroundColor: colors.sheet,
    borderTopLeftRadius: radii.sheet,
    borderTopRightRadius: radii.sheet,
    overflow: 'hidden',
  },
  // Shared sheet handle row (src/ui Sheet): 26 pt, 40 × 4 handle.
  handleArea: { height: 26, paddingTop: spacing.xs, alignItems: 'center', justifyContent: 'center' },
  handle: { width: metrics.sheetHandle.width, height: metrics.sheetHandle.height, borderRadius: 2, backgroundColor: colors.handle },
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: spacing.margin, paddingTop: spacing.xs, paddingBottom: spacing.sm, gap: spacing.sm },
  title: { flex: 1, fontFamily: fonts.semibold, fontSize: 18, color: colors.text },
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginHorizontal: spacing.margin,
    marginBottom: 8,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 14,
    backgroundColor: colors.fillSubtle,
  },
  bannerText: { flex: 1, fontFamily: fonts.regular, fontSize: 13, color: colors.textSecondary },
  loading: { height: 120, alignItems: 'center', justifyContent: 'center' },
  empty: { fontFamily: fonts.regular, fontSize: 14, color: colors.textTertiary, paddingHorizontal: spacing.margin, paddingVertical: spacing.xl, lineHeight: 20 },
  row: { flexDirection: 'row', alignItems: 'center', height: ROW_H, paddingHorizontal: spacing.margin },
  rowPressed: { backgroundColor: colors.fillPressed },
  rowDisabled: { opacity: 0.4 },
  rowText: { flex: 1, marginLeft: spacing.rowLead, marginRight: spacing.sm },
  rowTitle: { fontFamily: fonts.medium, fontSize: 15, color: colors.textPrimary, flexShrink: 1 },
  rowSub: { fontFamily: fonts.regular, fontSize: 13, color: colors.textTertiary, marginTop: spacing.textPair },
  newTile: {
    width: 46,
    height: 46,
    borderRadius: 8,
    marginRight: spacing.rowLead,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.fillButton,
  },
  message: { paddingHorizontal: spacing.margin, paddingVertical: spacing.xl, alignItems: 'center' },
  messageText: { fontFamily: fonts.regular, fontSize: 14, color: colors.textSecondary, textAlign: 'center', lineHeight: 20 },
  sub: { paddingHorizontal: spacing.margin, paddingBottom: spacing.sm },
  backRow: { flexDirection: 'row', alignItems: 'center', height: 44, marginBottom: 8 },
  backButton: { width: 32, height: 44, justifyContent: 'center' },
  backTitle: { fontFamily: fonts.semibold, fontSize: 16, color: colors.text },
  input: {
    height: 48,
    borderRadius: 24,
    backgroundColor: colors.fillField,
    paddingHorizontal: 18,
    fontFamily: fonts.regular,
    fontSize: 15,
    color: colors.text,
  },
  note: { fontFamily: fonts.regular, fontSize: 13, color: colors.textTertiary, marginTop: 10, marginHorizontal: 4 },
  noteError: { color: colors.danger },
  dupHead: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 4 },
  dupTitle: { fontFamily: fonts.semibold, fontSize: 16, color: colors.text },
  dupText: { fontFamily: fonts.regular, fontSize: 14, color: colors.textSecondary, marginTop: 8, lineHeight: 20 },
  button: {
    height: 48,
    borderRadius: 24,
    marginTop: 14,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.magenta,
    paddingHorizontal: 20,
    alignSelf: 'stretch',
  },
  ghost: { backgroundColor: colors.fillButton },
  buttonDisabled: { opacity: 0.45 },
  buttonText: { fontFamily: fonts.semibold, fontSize: 15, color: colors.text },
  textButton: { height: 44, alignItems: 'center', justifyContent: 'center', marginTop: 6 },
  textButtonLabel: { fontFamily: fonts.medium, fontSize: 15, color: colors.textSecondary },
});
