import { useThemedStyles } from '@/ui/theme';
// Row under the transport (board1): output/quality icon · "Lyrics ⌃" · subtle Like heart.
// Beside the board's three controls, kept just as quiet: the sleep timer (with its live
// countdown) next to the speaker, and Mix (or, on long tracks, "save my place") next to the
// heart (W15/W17). While a song plays with synced lyrics, the centre label shows the current
// line (W16). For internet radio only the output control remains (W14).

import { router } from 'expo-router';
import { memo, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';

import { friendlyMessage } from '@/api/errors';
import { isOfflineNow } from '@/downloads/network';
import { useLyrics, usePlayerStore, useProgressStore } from '@/player';
import { getClientOrNull } from '@/state/session';
import { haptics } from '@/ui/haptics';
import { Icon } from '@/ui/icons';

import { toggleLike, useLikePending, useLiked } from '../actions/likes';
import { notify } from '../actions/notify';
import { formatClock } from './format';
import { FONTS, NP, PLAYER_COLORS } from './look';
import { bookmarkPositionMs, isLongTrack } from './np-logic';
import { inlineLyric, pickLayers, type LyricsDocLike } from './lyricsView';
import { useSleepLabel } from './QueueSheets';

export interface SecondaryRowProps {
  onQuality(): void;
  onLyrics(): void;
  onSleep(): void;
}

const ICON = 19;
/** Both side clusters are the same width so "Lyrics" stays centred as on the board. */
const CLUSTER_W = 96;
/** 38 × 44 pt icons reach the 48 pt minimum target (W25) without covering the Lyrics label. */
const SIDE_SLOP = { top: 10, bottom: 10, left: 5, right: 5 };
/** Left ink inset of the 20 pt lucide speaker (rect x 4 of 24, minus half the stroke), measured 4.1 dp on device. */
const SPEAKER_INK = 4;

function SleepButton({ onPress }: { onPress(): void }) {
  const themedStyles = useThemedStyles(styles);
  const timer = usePlayerStore((s) => s.sleepTimer);
  const label = useSleepLabel(timer);
  const active = label != null;
  return (
    <Pressable
      onPress={onPress}
      hitSlop={SIDE_SLOP}
      style={themedStyles.sleep}
      accessibilityRole="button"
      accessibilityLabel={
        active ? `Sleep timer, ${timer.endOfTrack ? 'stops at the end of this song' : `${label} left`}. Change or turn off` : 'Sleep timer, off'
      }
    >
      <Icon name="sleep" size={ICON - 1} color={active ? PLAYER_COLORS.accent : PLAYER_COLORS.iconMuted} />
      {active ? (
        <Text style={themedStyles.sleepText} numberOfLines={1}>
          {timer.endOfTrack ? 'End' : label}
        </Text>
      ) : null}
    </Pressable>
  );
}

/** "Lyrics ⌃", or the current synced line while one is active. */
function LyricsButton({ songId, onPress }: { songId: string | null; onPress(): void }) {
  const themedStyles = useThemedStyles(styles);
  const { docs } = useLyrics(songId ?? undefined);
  const main = pickLayers(docs as LyricsDocLike[]).main;
  // Re-renders only when the visible line changes (progress ticks ~4 Hz).
  const line = useProgressStore((s) => inlineLyric(main, s.positionSec * 1000));
  return (
    <Pressable
      onPress={onPress}
      hitSlop={{ top: 10, bottom: 10 }}
      style={themedStyles.lyrics}
      accessibilityRole="button"
      accessibilityLabel="Show lyrics"
      accessibilityHint={line ? `Current line: ${line}` : undefined}
    >
      <Text style={[themedStyles.lyricsText, line ? themedStyles.lyricsLine : null]} numberOfLines={1}>
        {line ?? 'Lyrics'}
      </Text>
      <Icon name="chevronUp" size={14} color={PLAYER_COLORS.textSecondary} strokeWidth={1.8} />
    </Pressable>
  );
}

function MixButton({ songId }: { songId: string }) {
  const themedStyles = useThemedStyles(styles);
  return (
    <Pressable
      onPress={() => {
        haptics.selection();
        router.push({ pathname: '/mixes', params: { seed: songId } });
      }}
      hitSlop={SIDE_SLOP}
      style={themedStyles.icon}
      accessibilityRole="button"
      accessibilityLabel="Mixes"
      accessibilityHint="Opens mixes, starting from this song"
    >
      <Icon name="mix" size={ICON} color={PLAYER_COLORS.iconMuted} />
    </Pressable>
  );
}

/** createBookmark at the current position; resolves with the toast to show (kept outside render). */
async function saveBookmark(songId: string): Promise<{ text: string; kind: 'success' | 'error' } | null> {
  const client = getClientOrNull();
  if (!client) return null;
  const positionSec = useProgressStore.getState().positionSec;
  try {
    await client.createBookmark(songId, bookmarkPositionMs(positionSec));
    return { text: `Saved your place at ${formatClock(positionSec)}`, kind: 'success' };
  } catch (e) {
    return { text: `Could not save your place. ${friendlyMessage(e)}`, kind: 'error' };
  }
}

/** Saves the playback position on the server for long tracks (OpenSubsonic createBookmark). */
function BookmarkButton({ songId }: { songId: string }) {
  const themedStyles = useThemedStyles(styles);
  const [saving, setSaving] = useState(false);
  const save = async () => {
    if (saving) return;
    if (isOfflineNow()) {
      notify("You're offline. Your place can be saved when you're back online.");
      return;
    }
    haptics.selection();
    setSaving(true);
    const result = await saveBookmark(songId);
    setSaving(false);
    if (result) notify(result.text, result.kind);
  };
  return (
    <Pressable
      onPress={() => void save()}
      disabled={saving}
      hitSlop={SIDE_SLOP}
      style={themedStyles.icon}
      accessibilityRole="button"
      accessibilityLabel="Save my place"
      accessibilityHint="Saves the current position in this track on Navidrome"
      accessibilityState={{ busy: saving }}
    >
      {saving ? (
        <ActivityIndicator size="small" color={PLAYER_COLORS.iconMuted} />
      ) : (
        <Icon name="bookmarkAdd" size={ICON} color={PLAYER_COLORS.iconMuted} />
      )}
    </Pressable>
  );
}

export function HeartButton({ songId, knownStarred, centered }: { songId: string; knownStarred: boolean; centered?: boolean }) {
  const themedStyles = useThemedStyles(styles);
  const liked = useLiked('song', songId, knownStarred);
  const pending = useLikePending('song', songId);
  return (
    <Pressable
      onPress={() => {
        haptics.tap();
        void toggleLike('song', songId, knownStarred);
      }}
      disabled={pending}
      hitSlop={SIDE_SLOP}
      style={[themedStyles.icon, centered ? themedStyles.headerIcon : themedStyles.iconRight]}
      accessibilityRole="button"
      accessibilityLabel={liked ? 'Unlike' : 'Like'}
      accessibilityState={{ selected: liked, busy: pending }}
      accessibilityHint={pending ? 'Saving' : undefined}
    >
      <View style={pending ? themedStyles.pending : undefined}>
        <Icon name="heart" size={ICON} color={liked ? PLAYER_COLORS.accent : PLAYER_COLORS.iconMuted} filled={liked} />
      </View>
    </Pressable>
  );
}

function SecondaryRowImpl({ onQuality, onLyrics, onSleep }: SecondaryRowProps) {
  const themedStyles = useThemedStyles(styles);
  const live = usePlayerStore((s) => s.liveStream != null);
  const songId = usePlayerStore((s) => s.current?.id ?? null);
  const knownStarred = usePlayerStore((s) => !!s.current?.starredAt);
  const long = usePlayerStore((s) => isLongTrack(s.current?.duration));
  const song = !live && songId ? songId : null;

  return (
    <View style={themedStyles.row}>
      <View style={themedStyles.cluster}>
        <Pressable
          onPress={onQuality}
          hitSlop={SIDE_SLOP}
          style={[themedStyles.icon, themedStyles.iconLeft]}
          accessibilityRole="button"
          accessibilityLabel="Devices and playback quality"
        >
          <Icon name="speaker" size={20} color={PLAYER_COLORS.iconSoft} />
        </Pressable>
        <SleepButton onPress={onSleep} />
      </View>
      {song ? <LyricsButton songId={song} onPress={onLyrics} /> : <View style={themedStyles.lyrics} />}
      <View style={[themedStyles.cluster, themedStyles.clusterRight]}>
        {song ? long ? <BookmarkButton songId={song} /> : <MixButton songId={song} /> : null}
        {song ? <HeartButton songId={song} knownStarred={knownStarred} /> : null}
      </View>
    </View>
  );
}

export const SecondaryRow = memo(SecondaryRowImpl);

const styles = StyleSheet.create({
  row: { height: NP.secondaryHeight, flexDirection: 'row', alignItems: 'center' },
  cluster: { width: CLUSTER_W, height: 44, flexDirection: 'row', alignItems: 'center', gap: 6 },
  clusterRight: { justifyContent: 'flex-end' },
  icon: { width: 38, height: 44, justifyContent: 'center', alignItems: 'center' },
  // The speaker's ink starts 4 pt into its 20 pt glyph; pull it onto the inset like the shuffle glyph above it.
  iconLeft: { alignItems: 'flex-start', marginLeft: -SPEAKER_INK },
  iconRight: { alignItems: 'flex-end' },
  headerIcon: { width: 48, height: 48 },
  sleep: { height: 44, minWidth: 38, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4 },
  sleepText: { fontFamily: FONTS.medium, fontSize: 11, color: PLAYER_COLORS.accent, fontVariant: ['tabular-nums'] },
  lyrics: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, height: 44, paddingHorizontal: 4 },
  lyricsText: { flexShrink: 1, fontFamily: FONTS.regular, fontSize: 14, color: PLAYER_COLORS.textSecondary },
  lyricsLine: { color: 'rgba(255,255,255,0.86)' },
  pending: { opacity: 0.45 },
});
