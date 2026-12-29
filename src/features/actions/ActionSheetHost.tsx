import { useThemedStyles } from '@/ui/theme';
// The one action sheet host (mounted by the root layout). Synthy-styled header (cover, title,
// subtitle) and the item list from items.ts; sub-views for rating, renaming and share links.

import { usePathname } from 'expo-router';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View } from 'react-native';

import { getAlbum } from '@/db/repo/albums';
import { getArtist } from '@/db/repo/artists';
import { getPlaylist } from '@/db/repo/playlists';
import { getSong } from '@/db/repo/songs';
import { useCollectionDownloadState, useDownloadState } from '@/downloads/hooks';
import { isOfflineNow, useIsOffline } from '@/downloads/network';
import { usePlayerStore } from '@/player';
import { useDevices } from '@/player/outputs';
import { songRowFromApi } from '@/player/rows';
import { getAccount, getClientOrNull, useSession } from '@/state/session';
import { haptics } from '@/ui/haptics';
import { Icon, type IconName } from '@/ui/icons';
import { Divider } from '@/ui/components/Divider';
import { colors, spacing } from '@/ui/tokens';
import { fonts, typography } from '@/ui/typography';

import { Cover } from '../player/Cover';
import {
  actionsForPlayer,
  albumActionItems,
  artistActionItems,
  isPlaylistEditable,
  playlistActionItems,
  songActionItems,
  type ActionItem,
  type ActionKey,
} from './items';
import { rate, useLikePending, useLiked, useRating, useRatingPending } from './likes';
import { notify } from './notify';
import { OverlaySheet, SheetHandle } from './OverlaySheet';
import { renamePlaylist } from './playlistWrites';
import { copyLink, runCollectionAction, runSongAction, shareLink } from './runners';
import { probeShareSupport, useShareSupport } from './share';
import { useActionSheet, type ActionTarget } from './store';

const ICONS: Record<ActionKey, IconName> = {
  play: 'play',
  shuffle: 'shuffle',
  playNext: 'playNext',
  addToQueue: 'addToQueue',
  addToPlaylist: 'playlistAdd',
  like: 'heart',
  rate: 'star',
  download: 'download',
  removeDownload: 'trash',
  cancelDownload: 'close',
  goAlbum: 'album',
  goArtist: 'artist',
  startRadio: 'radio',
  mixFrom: 'mix',
  share: 'share',
  info: 'info',
  removeFromPlaylist: 'trash',
  removeFromQueue: 'close',
  rename: 'edit',
  delete: 'trash',
  refresh: 'refresh',
};

interface Subject {
  kind: ActionTarget['kind'];
  id: string;
  title: string;
  subtitle: string;
  coverArt: string | null;
  starred: boolean;
  rating: number;
  albumId: string | null;
  artistId: string | null;
  owner: string | null;
  readonly: boolean | null;
  empty: boolean;
}

/** Local rows first; the server is asked only when the item is not cached and we are online (F01). */
async function loadSubject(t: ActionTarget): Promise<Subject | null> {
  const client = isOfflineNow() ? null : getClientOrNull();
  const base = { kind: t.kind, id: t.id, owner: null, readonly: null, albumId: null, artistId: null, empty: false } as const;
  if (t.kind === 'song') {
    let row = await getSong(t.id).catch(() => null);
    if (!row && client) row = await client.getSong(t.id).then(songRowFromApi, () => null);
    if (!row) return null;
    return {
      ...base,
      title: row.title,
      subtitle: [row.displayArtist || row.artist, row.album].filter(Boolean).join(' · '),
      coverArt: row.coverArt || null,
      starred: !!row.starredAt,
      rating: row.userRating,
      albumId: row.albumId || null,
      artistId: row.artistId || row.artists[0]?.id || null,
    };
  }
  if (t.kind === 'album') {
    const row = await getAlbum(t.id).catch(() => null);
    if (row) {
      return {
        ...base,
        title: row.name,
        subtitle: [row.displayArtist || row.artist, row.year ? String(row.year) : null].filter(Boolean).join(' · '),
        coverArt: row.coverArt || null,
        starred: !!row.starredAt,
        rating: row.userRating,
        artistId: row.artistId || null,
        empty: row.songCount === 0,
      };
    }
    if (!client) return null;
    const a = await client.getAlbum(t.id).catch(() => null);
    if (!a) return null;
    return {
      ...base,
      title: a.name,
      subtitle: [a.displayArtist || a.artist, a.year ? String(a.year) : null].filter(Boolean).join(' · '),
      coverArt: a.coverArt ?? null,
      starred: !!a.starred,
      rating: a.userRating ?? 0,
      artistId: a.artistId ?? null,
      empty: a.song.length === 0,
    };
  }
  if (t.kind === 'artist') {
    const row = await getArtist(t.id).catch(() => null);
    const a = row ?? (client ? await client.getArtist(t.id).catch(() => null) : null);
    if (!a) return null;
    const albumCount = 'albumCount' in a ? (a.albumCount ?? 0) : 0;
    return {
      ...base,
      title: a.name,
      subtitle: albumCount === 1 ? '1 album' : `${albumCount} albums`,
      coverArt: a.coverArt || null,
      starred: row ? !!row.starredAt : !!(a as { starred?: string }).starred,
      rating: a.userRating ?? 0,
      empty: albumCount === 0,
    };
  }
  const row = await getPlaylist(t.id).catch(() => null);
  if (row) {
    return {
      ...base,
      title: row.name,
      subtitle: [row.owner ? `By ${row.owner}` : null, row.songCount === 1 ? '1 song' : `${row.songCount} songs`].filter(Boolean).join(' · '),
      coverArt: row.coverArt || null,
      // Device-local confirmed playlist Like/rating (no server readback exists).
      starred: !!row.starredAt,
      rating: row.userRating,
      owner: row.owner || null,
      readonly: row.readonly,
      empty: row.songCount === 0,
    };
  }
  if (!client) return null;
  const p = await client.getPlaylist(t.id).catch(() => null);
  if (!p) return null;
  return {
    ...base,
    title: p.name,
    subtitle: [p.owner ? `By ${p.owner}` : null, `${p.songCount} songs`].filter(Boolean).join(' · '),
    coverArt: p.coverArt ?? null,
    starred: false,
    rating: 0,
    owner: p.owner ?? null,
    readonly: p.readonly ?? null,
    empty: p.songCount === 0,
  };
}

export function ActionSheetHost() {
  const themedStyles = useThemedStyles(styles);
  const target = useActionSheet((s) => s.target);
  const nonce = useActionSheet((s) => s.nonce);
  const close = useActionSheet((s) => s.close);
  const queueUnavailable = useDevices(s => s.remote && target?.kind === 'song' && target.queueIndex != null);
  useEffect(() => {
    if (queueUnavailable) close();
  }, [queueUnavailable, close]);
  // Results are tagged with the open() nonce so a new target never shows the previous subject.
  const [loaded, setLoaded] = useState<{ nonce: number; subject: Subject | null; failed: boolean }>({
    nonce: -1,
    subject: null,
    failed: false,
  });
  const [ctxLoaded, setCtxLoaded] = useState<{ nonce: number; value: { owner: string | null; readonly: boolean | null } } | null>(
    null,
  );
  const subject = loaded.nonce === nonce ? loaded.subject : null;
  const failed = loaded.nonce === nonce && loaded.failed;
  const contextPlaylist = ctxLoaded?.nonce === nonce ? ctxLoaded.value : null;

  useEffect(() => {
    if (!target) return;
    let alive = true;
    // Learn once per account whether the server allows shares (HTTP 501 when EnableSharing is off).
    const client = isOfflineNow() ? null : getClientOrNull();
    if (client) void probeShareSupport(getAccount()?.id, () => client.getShares());
    loadSubject(target).then(
      (s) => {
        if (alive) setLoaded({ nonce, subject: s, failed: !s });
      },
      () => {
        if (alive) setLoaded({ nonce, subject: null, failed: true });
      },
    );
    if (target.kind === 'song' && target.playlistId) {
      const pid = target.playlistId;
      void (async () => {
        const local = await getPlaylist(pid).catch(() => null);
        if (local) return { owner: local.owner || null, readonly: local.readonly };
        if (isOfflineNow()) return null;
        const remote = await getClientOrNull()
          ?.getPlaylist(pid)
          .catch(() => null);
        return remote ? { owner: remote.owner ?? null, readonly: remote.readonly ?? null } : null;
      })().then((p) => {
        if (alive && p) setCtxLoaded({ nonce, value: p });
      });
    }
    return () => {
      alive = false;
    };
  }, [target, nonce]);

  return (
    <OverlaySheet
      visible={!!target}
      onClose={close}
      modal
      sheetStyle={themedStyles.sheet}
      header={
        <View>
          <SheetHandle color={colors.handle} />
          <SheetHeader subject={subject} kind={target?.kind ?? 'song'} />
          <Divider inset={spacing.margin} />
        </View>
      }
      accessibilityLabel="Actions"
    >
      {target && subject ? (
        <SheetBody key={nonce} target={target} subject={subject} contextPlaylist={contextPlaylist} />
      ) : failed ? (
        <Text style={themedStyles.failed}>This item is not available right now.</Text>
      ) : (
        <View style={themedStyles.loading}>
          <ActivityIndicator color="rgba(255,255,255,0.6)" />
        </View>
      )}
    </OverlaySheet>
  );
}

function SheetHeader({ subject, kind }: { subject: Subject | null; kind: ActionTarget['kind'] }) {
  const themedStyles = useThemedStyles(styles);
  return (
    <View style={themedStyles.header}>
      <Cover coverArtId={subject?.coverArt} size={52} radius={kind === 'artist' ? 26 : 8} priority="high" />
      <View style={themedStyles.headerText}>
        <Text style={themedStyles.headerTitle} numberOfLines={1}>
          {subject?.title ?? ' '}
        </Text>
        {subject?.subtitle ? (
          <Text style={themedStyles.headerSubtitle} numberOfLines={1}>
            {subject.subtitle}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

function SheetBody({
  target,
  subject,
  contextPlaylist,
}: {
  target: ActionTarget;
  subject: Subject;
  contextPlaylist: { owner: string | null; readonly: boolean | null } | null;
}) {
  const themedStyles = useThemedStyles(styles);
  const view = useActionSheet((s) => s.view);
  const setView = useActionSheet((s) => s.setView);
  const shareUrl = useActionSheet((s) => s.shareUrl);
  const close = useActionSheet((s) => s.close);
  const username = useSession((s) => s.account?.username ?? null);
  const accountId = useSession((s) => s.account?.id ?? null);
  const shareOff = useShareSupport(accountId) === 'no';
  const pathname = usePathname();
  const offline = useIsOffline();
  const { height } = useWindowDimensions();
  const starKind = target.kind;
  const liked = useLiked(starKind, subject.id, subject.starred);
  const likePending = useLikePending(starKind, subject.id);
  const rating = useRating(starKind, subject.id, subject.rating);
  const songDownload = useDownloadState(target.kind === 'song' ? subject.id : null);
  const pinKind = target.kind === 'album' || target.kind === 'playlist' ? target.kind : 'album';
  const collection = useCollectionDownloadState(pinKind, target.kind === 'album' || target.kind === 'playlist' ? subject.id : null);
  const [busy, setBusy] = useState<ActionKey | null>(null);
  const currentIndex = usePlayerStore((s) => s.index);
  const remote = useDevices(s => s.remote);
  const outputVersion = useDevices(s => s.outputVersion);

  const online = !offline;
  let items: ActionItem[];
  if (target.kind === 'song') {
    items = songActionItems({
      starred: liked,
      likePending,
      rating,
      download: songDownload.status,
      hasAlbum: !!subject.albumId,
      hasArtist: !!subject.artistId,
      playlistEditable: !!target.playlistId && isPlaylistEditable(contextPlaylist, username),
      queueIndex: target.queueIndex,
      isCurrent: target.queueIndex != null && target.queueIndex === currentIndex,
      online,
      shareEnabled: true,
      shareOff,
      hideGoAlbum: target.hide?.includes('goAlbum'),
      hideGoArtist: target.hide?.includes('goArtist'),
    });
  } else if (target.kind === 'album') {
    items = albumActionItems({
      starred: liked,
      likePending,
      rating,
      pinned: collection.pinned,
      downloading: collection.downloading,
      online,
      shareEnabled: true,
      shareOff,
      empty: subject.empty,
      hasArtist: !!subject.artistId,
    });
  } else if (target.kind === 'artist') {
    items = artistActionItems({ starred: liked, likePending, rating, online, shareEnabled: true, empty: subject.empty });
  } else {
    items = playlistActionItems({
      starred: liked,
      likePending,
      rating,
      pinned: collection.pinned,
      downloading: collection.downloading,
      online,
      shareEnabled: true,
      shareOff,
      empty: subject.empty,
      editable: isPlaylistEditable({ owner: subject.owner, readonly: subject.readonly }, username),
    });
  }

  const onItem = async (item: ActionItem) => {
    if (item.disabled || busy || useDevices.getState().outputVersion !== outputVersion) return;
    haptics.selection();
    setBusy(item.key);
    // Settled without try/finally so the React Compiler keeps optimizing this component (PERF-05).
    const run =
      target.kind === 'song'
        ? runSongAction(
            item.key,
            { id: subject.id, title: subject.title, albumId: subject.albumId, artistId: subject.artistId, starred: liked },
            target,
          )
        : runCollectionAction(
            item.key,
            { kind: target.kind, id: subject.id, title: subject.title, artistId: subject.artistId, starred: liked },
            pathname,
          );
    const result = await run.catch((e: unknown) => {
      notify(e instanceof Error && e.message ? e.message : 'Something went wrong. Try again.', 'error');
      return null;
    });
    setBusy(null);
    if (result === 'close') close();
  };

  if (view === 'rate') {
    return <RateView kind={starKind} id={subject.id} rating={rating} onBack={() => setView('menu')} />;
  }
  if (view === 'rename' && target.kind === 'playlist') {
    return <RenameView id={subject.id} name={subject.title} onBack={() => setView('menu')} onDone={close} />;
  }
  if (view === 'share' && shareUrl) {
    return <ShareView url={shareUrl} title={subject.title} onBack={() => setView('menu')} />;
  }

  return (
    <ScrollView style={{ maxHeight: height * 0.62 }} contentContainerStyle={themedStyles.list} bounces={false}>
      {actionsForPlayer(items, remote).map((item) => (
        <Pressable
          key={`${outputVersion}:${item.key}`}
          onPress={() => void onItem(item)}
          disabled={item.disabled}
          style={({ pressed }) => [themedStyles.item, pressed && themedStyles.itemPressed, item.disabled && themedStyles.itemDisabled]}
          accessibilityRole="button"
          accessibilityLabel={item.label}
          accessibilityHint={item.hint}
          accessibilityState={{ disabled: !!item.disabled, busy: busy === item.key, selected: item.active }}
        >
          <View style={themedStyles.itemIcon}>
            {busy === item.key ? (
              <ActivityIndicator size="small" color="rgba(255,255,255,0.7)" />
            ) : (
              <Icon
                name={ICONS[item.key]}
                size={22}
                color={item.destructive ? colors.danger : item.active ? colors.accent : colors.text}
                filled={!!item.active}
              />
            )}
          </View>
          <Text style={[themedStyles.itemLabel, item.destructive && themedStyles.itemDanger]} numberOfLines={1}>
            {item.label}
          </Text>
          {item.hint ? <Text style={themedStyles.itemHint}>{item.hint}</Text> : null}
        </Pressable>
      ))}
    </ScrollView>
  );
}

function BackRow({ title, onBack }: { title: string; onBack(): void }) {
  const themedStyles = useThemedStyles(styles);
  return (
    <View style={themedStyles.backRow}>
      <Pressable onPress={onBack} hitSlop={12} accessibilityRole="button" accessibilityLabel="Back" style={themedStyles.backButton}>
        <Icon name="chevronLeft" size={22} color={colors.text} />
      </Pressable>
      <Text style={themedStyles.backTitle}>{title}</Text>
    </View>
  );
}

function RateView({ kind, id, rating, onBack }: { kind: ActionTarget['kind']; id: string; rating: number; onBack(): void }) {
  const themedStyles = useThemedStyles(styles);
  const pending = useRatingPending(kind, id);
  const set = (n: number) => {
    if (pending) return;
    haptics.selection();
    void rate(kind, id, n === rating ? 0 : n);
  };
  return (
    <View style={themedStyles.sub}>
      <BackRow title="Rate" onBack={onBack} />
      <View style={themedStyles.stars}>
        {[1, 2, 3, 4, 5].map((n) => (
          <Pressable key={n} onPress={() => set(n)} hitSlop={6} style={themedStyles.star} accessibilityRole="button" accessibilityLabel={`${n} star${n > 1 ? 's' : ''}`} accessibilityState={{ selected: n === rating, busy: pending }}>
            <Icon name="star" size={34} color={n <= rating ? colors.accent : 'rgba(255,255,255,0.35)'} filled={n <= rating} />
          </Pressable>
        ))}
      </View>
      <Text style={themedStyles.subNote}>{pending ? 'Saving…' : rating > 0 ? 'Tap the same star to clear the rating.' : 'Ratings are separate from Like.'}</Text>
    </View>
  );
}

function RenameView({ id, name, onBack, onDone }: { id: string; name: string; onBack(): void; onDone(): void }) {
  const themedStyles = useThemedStyles(styles);
  const [value, setValue] = useState(name);
  const [saving, setSaving] = useState(false);
  const save = async () => {
    const next = value.trim();
    if (!next || next === name || saving) return;
    setSaving(true);
    const res = await renamePlaylist(id, next);
    setSaving(false);
    notify(res.message, res.ok ? 'success' : 'error');
    if (res.ok) onDone();
  };
  return (
    <View style={themedStyles.sub}>
      <BackRow title="Rename playlist" onBack={onBack} />
      <TextInput
        value={value}
        onChangeText={setValue}
        autoFocus
        selectTextOnFocus
        maxLength={200}
        returnKeyType="done"
        onSubmitEditing={() => void save()}
        style={themedStyles.input}
        placeholder="Playlist name"
        placeholderTextColor="rgba(255,255,255,0.35)"
        accessibilityLabel="Playlist name"
      />
      <Pressable
        onPress={() => void save()}
        disabled={saving || !value.trim() || value.trim() === name}
        style={[themedStyles.primary, (saving || !value.trim() || value.trim() === name) && themedStyles.primaryDisabled]}
        accessibilityRole="button"
      >
        {saving ? <ActivityIndicator color="#fff" /> : <Text style={themedStyles.primaryText}>Save</Text>}
      </Pressable>
    </View>
  );
}

function ShareView({ url, title, onBack }: { url: string; title: string; onBack(): void }) {
  const themedStyles = useThemedStyles(styles);
  return (
    <View style={themedStyles.sub}>
      <BackRow title="Share link" onBack={onBack} />
      <Text selectable style={themedStyles.link} numberOfLines={2}>
        {url}
      </Text>
      <Text style={themedStyles.subNote}>Anyone with this link can listen in a browser until it expires (one year by default).</Text>
      <View style={themedStyles.shareRow}>
        <Pressable onPress={() => void copyLink(url)} style={[themedStyles.primary, themedStyles.ghost, themedStyles.flex]} accessibilityRole="button">
          <Text style={themedStyles.primaryText}>Copy link</Text>
        </Pressable>
        <Pressable onPress={() => void shareLink(url, title)} style={[themedStyles.primary, themedStyles.flex]} accessibilityRole="button">
          <Text style={themedStyles.primaryText}>Share{'…'}</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  sheet: { backgroundColor: colors.sheet },
  // Same metrics as the shared src/ui ActionSheet (system-changes SC-4), so every menu in the app lines up.
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: spacing.margin, paddingTop: spacing.xs, paddingBottom: spacing.md },
  headerText: { flex: 1, minWidth: 0, marginLeft: spacing.rowLead },
  headerTitle: { ...typography.cardTitle },
  headerSubtitle: { ...typography.rowSubtitle, marginTop: spacing.textPair },
  loading: { height: 120, alignItems: 'center', justifyContent: 'center' },
  failed: { ...typography.body, padding: spacing.margin },
  list: { paddingTop: spacing.xs, paddingBottom: spacing.sm },
  item: { flexDirection: 'row', alignItems: 'center', minHeight: 52, paddingHorizontal: spacing.margin, paddingVertical: spacing.sm },
  itemPressed: { backgroundColor: colors.fillPressed },
  itemDisabled: { opacity: 0.4 },
  itemIcon: { width: 24, alignItems: 'center', marginRight: spacing.rowLead },
  itemLabel: { ...typography.rowTitleLarge, flex: 1, color: colors.text },
  itemDanger: { color: colors.danger },
  itemHint: { ...typography.captionSmall, marginLeft: spacing.sm },
  sub: { paddingHorizontal: spacing.margin, paddingBottom: spacing.lg },
  backRow: { flexDirection: 'row', alignItems: 'center', height: 44, marginBottom: 8 },
  backButton: { width: 32, height: 44, justifyContent: 'center' },
  backTitle: { fontFamily: fonts.semibold, fontSize: 16, color: colors.text },
  stars: { flexDirection: 'row', justifyContent: 'center', gap: 10, paddingVertical: 12 },
  star: { padding: 4 },
  subNote: { fontFamily: fonts.regular, fontSize: 13, color: colors.textTertiary, textAlign: 'center', marginTop: 8 },
  input: {
    height: 48,
    borderRadius: 24,
    backgroundColor: colors.fillField,
    paddingHorizontal: 18,
    fontFamily: fonts.regular,
    fontSize: 15,
    color: colors.text,
  },
  primary: {
    height: 48,
    borderRadius: 24,
    marginTop: 16,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.magenta,
    paddingHorizontal: 20,
  },
  primaryDisabled: { opacity: 0.45 },
  ghost: { backgroundColor: colors.fillButton },
  primaryText: { fontFamily: fonts.semibold, fontSize: 15, color: colors.text },
  link: {
    fontFamily: fonts.medium,
    fontSize: 14,
    color: colors.text,
    backgroundColor: colors.fillSubtle,
    borderRadius: 12,
    padding: 14,
  },
  shareRow: { flexDirection: 'row', gap: 12 },
});
