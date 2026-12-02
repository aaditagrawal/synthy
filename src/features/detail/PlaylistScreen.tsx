// Playlist detail: owner, read-only / smart badges, Play / Shuffle / Like / Download pin, and checked
// writes (prior-art a.10: every edit re-reads first, sends once, then verifies). The owner may always
// rename, describe and publish a playlist; songs can be added, removed and reordered only when the
// playlist is not read-only (parity W09: metadata rights are separate from track rights).

import { FlashList } from '@shopify/flash-list';
import { useLocalSearchParams } from 'expo-router';
import ArrowDown from 'lucide-react-native/icons/arrow-down';
import ArrowUp from 'lucide-react-native/icons/arrow-up';
import Globe from 'lucide-react-native/icons/globe';
import Lock from 'lucide-react-native/icons/lock';
import Pencil from 'lucide-react-native/icons/pencil';
import Plus from 'lucide-react-native/icons/plus';
import Text from 'lucide-react-native/icons/text-align-start';
import Trash2 from 'lucide-react-native/icons/trash';
import X from 'lucide-react-native/icons/x';
import { useState, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

import { getPlaylist, playlistSongIds, playlistSongs } from '@/db/repo/playlists';
import { refreshPlaylist } from '@/db/sync';
import type { PlaylistSongRow } from '@/db/types';
import { downloads, useCollectionDownloadState, useIsOffline } from '@/downloads';
import { openPlaylistActions, openSongActions, useRating } from '@/features/actions';
import { confirmAction } from '@/features/actions/confirm';
import { C, EmptyState, ErrorLine, IconBtn, Loading, M, ScreenFrame, TextAction, TopBar, Txt, useBottomInset } from '@/features/library/kit';
import { goBack } from '@/features/library/nav';
import { SongItem } from '@/features/library/rows';
import { useLive } from '@/features/library/useLive';
import { useRefresh } from '@/features/library/useRefresh';
import { player, type PlayContext } from '@/player';
import { useSession } from '@/state/session';
import { radii, spacing } from '@/ui/tokens';

import { AddSongsSheet } from './AddSongsSheet';
import { countLabel, formatTotalDuration, joinMeta, songCountLabel } from './logic';
import { ActionRow, DetailHero, DetailMissing, StatusNote, mixtapeOrder, runOrToast, toggleCollectionDownload } from './parts';
import {
  MSG_CHANGED,
  PLAYLIST_COMMENT_MAX,
  canEditPlaylist,
  canEditPlaylistMetadata,
  moveOpFor,
  playlistBadges,
  removeOpFor,
  rowsMatchOccurrences,
} from './playlistEdit';
import { PromptModal } from './PromptModal';
import { usePlaylistEditor } from './usePlaylistEditor';

/**
 * Rendered occurrences plus the full ordered id list (entries whose song is not in the local index
 * are not rendered but still count for server positions). Re-read once if a sync landed between the
 * two reads, so edits always start from one consistent snapshot.
 */
async function loadEntries(id: string): Promise<{ rows: PlaylistSongRow[]; ids: string[] }> {
  let rows = await playlistSongs(id);
  let ids = await playlistSongIds(id);
  if (!rowsMatchOccurrences(rows, ids)) {
    rows = await playlistSongs(id);
    ids = await playlistSongIds(id);
  }
  return { rows, ids };
}

const PENDING_TEXT: Record<string, string> = {
  rename: 'Renaming…',
  comment: 'Saving description…',
  public: 'Saving…',
  remove: 'Removing…',
  add: 'Adding…',
  reorder: 'Saving order…',
  move: 'Saving order…',
  delete: 'Deleting…',
};

export default function PlaylistScreen() {
  const params = useLocalSearchParams<{ id: string }>();
  const id = String(params.id ?? '');
  const bottom = useBottomInset();
  const username = useSession((s) => s.account?.username);
  const offline = useIsOffline();

  const playlist = useLive(`playlist:${id}`, ['playlists', 'starred'], () => getPlaylist(id), !!id);
  const entries = useLive(`playlistSongs:${id}`, ['playlist_entries', 'songs', 'starred'], () => loadEntries(id), !!id);
  const refresh = useRefresh(id || null, () => refreshPlaylist(id));
  const dl = useCollectionDownloadState('playlist', id);

  const p = playlist.data ?? null;
  const rows: PlaylistSongRow[] = entries.data?.rows ?? [];
  // Every stored occurrence in server order: the revision edits are checked against.
  const occurrences = entries.data?.ids ?? [];
  // Playable songs in the shown order (row index == play index).
  const playIds = rows.map((r) => r.id);
  const editor = usePlaylistEditor(p, occurrences);
  const [editing, setEditing] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [describing, setDescribing] = useState(false);
  const [adding, setAdding] = useState(false);
  // Playlist Like/rating have no server readback: the confirmed values live in this account's DB
  // (playlists.local_*, written by actions/likes after the server accepted them).
  const rating = useRating('playlist', id, playlist.data?.userRating ?? 0);

  if (!p) {
    return (
      <DetailMissing
        noun="playlist"
        loading={playlist.loading || refresh.refreshing}
        offline={offline}
        error={refresh.error ?? (playlist.error ? 'Could not read this playlist on this device.' : null)}
        onRetry={() => {
          playlist.reload();
          refresh.retry();
        }}
      />
    );
  }

  // Track edits need a writable playlist; name, description and public belong to the owner.
  const editable = canEditPlaylist({ owner: p.owner, readonly: p.readonly }, username);
  const metaEditable = canEditPlaylistMetadata({ owner: p.owner }, username);
  // Edits are checked against the server, so they need a connection.
  const canEditNow = editable && !offline;
  const canEditMetaNow = metaEditable && !offline;
  const isEditing = editing && canEditMetaNow;
  const isEditingTracks = isEditing && canEditNow;
  const ctx: PlayContext = { kind: 'playlist', id: p.id, title: p.name };
  const busy = editor.pending !== null;

  const play = (index = 0) => {
    if (playIds.length) void runOrToast(() => player.playSongs(playIds, index, ctx), 'Could not start playback.');
  };
  const shuffle = () => {
    if (rows.length) void runOrToast(() => player.playMix({ songIds: mixtapeOrder(rows) }, ctx), 'Could not start playback.');
  };

  // Edits address the server occurrence (`position`), never the list index: rows whose song is not
  // in the local index are hidden, so the two can differ.
  const removeAt = async (row: PlaylistSongRow) => {
    const op = removeOpFor(occurrences, row);
    if (!op) {
      editor.report(MSG_CHANGED);
      return;
    }
    const ok = await confirmAction({
      title: `Remove “${row.title}”?`,
      message: `It is removed from ${p.name} in Navidrome.`,
      confirm: 'Remove',
      cancel: 'Cancel',
      destructive: true,
    });
    if (ok) await editor.run(op);
  };
  const move = (rowIndex: number, step: -1 | 1) => {
    const row = rows[rowIndex];
    const neighbour = rows[rowIndex + step];
    if (!row || !neighbour || busy) return;
    const op = moveOpFor(occurrences, row, neighbour);
    if (!op) editor.report(MSG_CHANGED);
    else void editor.run(op);
  };
  const deletePlaylist = async () => {
    const ok = await confirmAction({
      title: 'Delete playlist?',
      message: `“${p.name}” is deleted from Navidrome on every device. This cannot be undone.`,
      confirm: 'Delete',
      cancel: 'Cancel',
      destructive: true,
    });
    if (ok && (await editor.remove())) goBack();
  };

  const badges = playlistBadges({ readonly: p.readonly, validUntil: p.validUntil, isPublic: p.isPublic });
  const meta = joinMeta([
    songCountLabel(p.entriesSyncedAt ? occurrences.length : p.songCount),
    formatTotalDuration(p.duration),
    rating > 0 ? `Rated ${rating} of 5` : '',
  ]);
  const comment = p.comment && !/^Auto-imported from/i.test(p.comment) ? p.comment : '';

  const header = (
    <DetailHero
      coverArt={p.coverArt}
      title={p.name}
      subtitle={p.owner ? (p.owner === username ? 'Your playlist' : `By ${p.owner}`) : undefined}
      meta={meta}
      badges={badges}
    >
      {comment ? (
        <Txt variant="body" style={styles.comment} numberOfLines={3}>
          {comment}
        </Txt>
      ) : null}
      <ActionRow
        onPlay={() => play(0)}
        onShuffle={shuffle}
        disabled={playIds.length === 0}
        like={{ kind: 'playlist', id: p.id, known: !!p.starredAt }}
        download={{
          state: dl,
          onToggle: () =>
            void toggleCollectionDownload(
              dl,
              () => downloads.pin('playlist', p.id),
              (removeFiles) => downloads.unpin('playlist', p.id, removeFiles),
            ),
        }}
        onMore={() => openPlaylistActions(p.id)}
      />
      {metaEditable && offline ? <StatusNote text="Editing needs a connection to Navidrome." /> : null}
      {isEditing ? (
        <View style={styles.editBars}>
          <View style={styles.editBar}>
            <EditAction label="Rename" onPress={() => setRenaming(true)} icon={<Pencil size={16} color={C.text} strokeWidth={2} />} disabled={busy} />
            <EditAction label="Description" onPress={() => setDescribing(true)} icon={<Text size={16} color={C.text} strokeWidth={2} />} disabled={busy} />
            <EditAction
              label={p.isPublic ? 'Make private' : 'Make public'}
              onPress={() => void editor.run({ kind: 'public', isPublic: !p.isPublic })}
              icon={p.isPublic ? <Lock size={16} color={C.text} strokeWidth={2} /> : <Globe size={16} color={C.text} strokeWidth={2} />}
              disabled={busy}
            />
          </View>
          {isEditingTracks ? (
            <View style={styles.editBar}>
              <EditAction label="Add songs" onPress={() => setAdding(true)} icon={<Plus size={16} color={C.text} strokeWidth={2} />} disabled={busy} />
              <EditAction label="Delete" onPress={() => void deletePlaylist()} icon={<Trash2 size={16} color={C.danger} strokeWidth={2} />} disabled={busy} danger />
            </View>
          ) : null}
        </View>
      ) : null}
      {editor.pending ? <StatusNote text={PENDING_TEXT[editor.pending] ?? 'Saving…'} /> : null}
      {editor.error && !renaming && !describing && !adding ? (
        <ErrorLine
          message={editor.error}
          retryLabel="Refresh"
          onRetry={() => {
            editor.clearError();
            refresh.retry();
          }}
        />
      ) : null}
      {refresh.error && !offline ? <ErrorLine message={refresh.error} onRetry={refresh.retry} /> : null}
      {offline && !p.entriesSyncedAt ? <StatusNote text="You're offline. Songs appear after this playlist syncs." /> : null}
      {p.entriesSyncedAt && occurrences.length > rows.length ? (
        <StatusNote
          text={`${countLabel(occurrences.length - rows.length, 'song is', 'songs are')} not in your library on this device and not shown.`}
        />
      ) : null}
      {!editable && metaEditable && p.readonly ? (
        <StatusNote
          text={
            p.validUntil
              ? 'Smart playlist: its songs come from rules in Navidrome. You can still rename or describe it.'
              : 'Synced from a file: its songs are read-only. You can still rename or describe it.'
          }
        />
      ) : null}
    </DetailHero>
  );

  return (
    <ScreenFrame glow={false}>
      <FlashList
        data={rows}
        extraData={isEditingTracks}
        keyExtractor={(r) => `${r.position}:${r.id}`}
        renderItem={({ item, index }) => (
          <SongItem
            song={item}
            index={index}
            onPress={isEditingTracks ? () => undefined : (_s, i) => play(i)}
            onMore={
              isEditingTracks
                ? undefined
                : (s) =>
                    openSongActions(s.id, {
                      context: ctx,
                      playlistId: canEditNow ? p.id : undefined,
                      playlistIndex: canEditNow ? item.position : undefined,
                    })
            }
            trailing={
              isEditingTracks ? (
                <View style={styles.editControls}>
                  <IconBtn label={`Move ${item.title} up`} onPress={() => move(index, -1)} disabled={busy || index === 0} size={40}>
                    <ArrowUp size={18} color={C.text} strokeWidth={2} />
                  </IconBtn>
                  <IconBtn label={`Move ${item.title} down`} onPress={() => move(index, 1)} disabled={busy || index === rows.length - 1} size={40}>
                    <ArrowDown size={18} color={C.text} strokeWidth={2} />
                  </IconBtn>
                  <IconBtn label={`Remove ${item.title}`} onPress={() => void removeAt(item)} disabled={busy} size={40}>
                    <X size={18} color={C.danger} strokeWidth={2} />
                  </IconBtn>
                </View>
              ) : undefined
            }
          />
        )}
        ListHeaderComponent={header}
        ListEmptyComponent={
          entries.loading || refresh.refreshing ? (
            <Loading />
          ) : (
            <EmptyState
              title="No songs yet"
              body={
                offline && !p.entriesSyncedAt
                  ? 'Connect to load the songs of this playlist.'
                  : editable
                    ? 'Add songs from your library.'
                    : 'This playlist is empty on your server.'
              }
              action={canEditNow ? { label: 'Add songs', onPress: () => setAdding(true) } : undefined}
            />
          )
        }
        contentContainerStyle={{ paddingBottom: bottom }}
      />
      <View style={styles.topBar}>
        <TopBar
          onBack={goBack}
          // Edit lives in the top bar (not a sixth round button), so Play keeps the album row layout.
          right={
            metaEditable ? (
              <TextAction
                label={isEditing ? 'Done' : 'Edit'}
                accessibilityLabel={isEditing ? 'Done editing' : 'Edit playlist'}
                active={isEditing}
                disabled={!canEditMetaNow}
                onPress={() => setEditing((v) => !v)}
              />
            ) : undefined
          }
        />
      </View>
      <PromptModal
        visible={renaming}
        title="Rename playlist"
        initial={p.name}
        confirmLabel="Rename"
        busy={editor.pending === 'rename'}
        error={renaming ? editor.error : null}
        onClose={() => {
          editor.clearError();
          setRenaming(false);
        }}
        onSubmit={async (name) => {
          if (await editor.run({ kind: 'rename', name })) setRenaming(false);
        }}
      />
      <PromptModal
        visible={describing}
        title="Playlist description"
        initial={p.comment ?? ''}
        confirmLabel="Save"
        placeholder="Add a description"
        multiline
        allowEmpty
        maxLength={PLAYLIST_COMMENT_MAX}
        busy={editor.pending === 'comment'}
        error={describing ? editor.error : null}
        onClose={() => {
          editor.clearError();
          setDescribing(false);
        }}
        onSubmit={async (comment) => {
          if (await editor.run({ kind: 'comment', comment })) setDescribing(false);
        }}
      />
      <AddSongsSheet
        visible={adding}
        busy={editor.pending === 'add'}
        error={adding ? editor.error : null}
        onClose={() => {
          editor.clearError();
          setAdding(false);
        }}
        onAdd={async (songIds) => {
          if (await editor.run({ kind: 'add', songIds })) setAdding(false);
        }}
      />
    </ScreenFrame>
  );
}

function EditAction({
  label,
  icon,
  onPress,
  disabled,
  danger,
}: {
  label: string;
  icon: ReactNode;
  onPress: () => void;
  disabled?: boolean;
  danger?: boolean;
}) {
  return (
    <IconBtn label={label} onPress={onPress} disabled={disabled} size={40} style={styles.editAction}>
      <View style={styles.editActionInner}>
        {icon}
        <Txt variant="chip" color={danger ? C.danger : C.text}>
          {label}
        </Txt>
      </View>
    </IconBtn>
  );
}

const styles = StyleSheet.create({
  // Same text box as the hero stack above it (screen gutter).
  comment: { paddingHorizontal: M, textAlign: 'center', marginTop: spacing.md },
  editBars: { gap: spacing.sm, paddingBottom: spacing.sm },
  editBar: { flexDirection: 'row', gap: spacing.sm, paddingHorizontal: M },
  editAction: { width: undefined, flex: 1, borderRadius: radii.pill, backgroundColor: 'rgba(255,255,255,0.08)' },
  editActionInner: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  editControls: { flexDirection: 'row', alignItems: 'center' },
  topBar: { position: 'absolute', top: 0, left: 0, right: 0 },
});
