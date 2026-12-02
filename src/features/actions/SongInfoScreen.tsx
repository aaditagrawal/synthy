import { useThemedStyles } from '@/ui/theme';
// Song info (route /song-info?id=…). Renders the local SQLite facts immediately, then refreshes
// from the server's getSong when online. Only reported fields are shown (prior-art §0 rule 18).
// Tap a copyable value (path, ids) or long-press any row to copy it.

import * as Clipboard from 'expo-clipboard';
import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';

import { friendlyMessage } from '@/api/errors';
import { getSongInfo } from '@/db/repo/songs';
import { useIsOffline } from '@/downloads/network';
import { getClientOrNull } from '@/state/session';
import { haptics } from '@/ui/haptics';
import { PageHeader } from '@/ui/components/PageHeader';
import { Screen } from '@/ui/components/Screen';
import { colors, spacing } from '@/ui/tokens';
import { fonts, typography } from '@/ui/typography';

import { Cover } from '../player/Cover';
import { buildSongInfo, factsFromInfoRow, factsFromSong, mergeFacts, type InfoRow, type SongFacts } from '../player/songInfo';
import { notify } from './notify';

interface Loaded {
  facts: SongFacts;
  coverArt: string | null;
}

function goBack() {
  if (router.canGoBack()) router.back();
  else router.replace('/');
}

export function SongInfoScreen() {
  const themedStyles = useThemedStyles(styles);
  const params = useLocalSearchParams<{ id?: string | string[] }>();
  const id = (Array.isArray(params.id) ? params.id[0] : params.id)?.trim() || null;
  const offline = useIsOffline();
  const [data, setData] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshNote, setRefreshNote] = useState<string | null>(null);
  const [loading, setLoading] = useState(id != null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!id) return;
    let alive = true;
    void (async () => {
      setError(null);
      setRefreshNote(null);
      setLoading(true);
      const row = await getSongInfo(id).catch(() => null);
      const local = row ? factsFromInfoRow(row) : null;
      if (!alive) return;
      if (row && local) setData({ facts: local, coverArt: row.coverArt || null });
      const client = getClientOrNull();
      if (offline || !client) {
        if (!row) setError('This song is not in your offline library. Connect to load its details.');
        setLoading(false);
        return;
      }
      const fetched = await client.getSong(id).then(
        (song) => ({ ok: true as const, song }),
        (error: unknown) => ({ ok: false as const, error }),
      );
      if (!alive) return;
      setLoading(false);
      if (fetched.ok) {
        const merged = mergeFacts(local, factsFromSong(fetched.song));
        if (merged) setData({ facts: merged, coverArt: fetched.song.coverArt || row?.coverArt || null });
      } else if (row) setRefreshNote(`Showing saved details. ${friendlyMessage(fetched.error)}`);
      else setError(friendlyMessage(fetched.error));
    })();
    return () => {
      alive = false;
    };
  }, [id, offline, attempt]);

  const copy = useCallback(async (row: InfoRow) => {
    try {
      await Clipboard.setStringAsync(row.value);
      haptics.selection();
      notify(`${row.label} copied`);
    } catch {
      notify('Could not copy.', 'error');
    }
  }, []);

  const header = (
    <PageHeader
      compactTitle="Song info"
      onBack={goBack}
      right={<View style={themedStyles.topSpacer}>{loading && data ? <ActivityIndicator size="small" color="rgba(255,255,255,0.5)" /> : null}</View>}
    />
  );

  const shownError = id ? error : 'No song was selected.';

  if (!data) {
    return (
      <Screen header={header} scroll={false}>
        <View style={themedStyles.center}>
          {shownError ? (
            <>
              <Text style={themedStyles.message}>{shownError}</Text>
              {id && !offline ? (
                <Pressable onPress={() => setAttempt((n) => n + 1)} style={themedStyles.retry} accessibilityRole="button">
                  <Text style={themedStyles.retryText}>Retry</Text>
                </Pressable>
              ) : null}
            </>
          ) : (
            <ActivityIndicator color="rgba(255,255,255,0.6)" />
          )}
        </View>
      </Screen>
    );
  }

  const { facts } = data;
  const sections = buildSongInfo(facts);
  const artist = facts.displayArtist || facts.artist;

  return (
    <Screen header={header}>
      <View style={themedStyles.hero}>
        <Cover coverArtId={data.coverArt} size={168} radius={20} priority="high" />
        {/* Not `selectable`: Android drops the tail ellipsis on selectable text. The Title row below copies it. */}
        <Text style={themedStyles.title} numberOfLines={2}>
          {facts.title}
        </Text>
        {artist ? (
          <Text style={themedStyles.artist} numberOfLines={1}>
            {artist}
          </Text>
        ) : null}
      </View>
      {refreshNote ? (
        <View style={themedStyles.note}>
          <Text style={themedStyles.noteText}>{refreshNote}</Text>
          <Pressable onPress={() => setAttempt((n) => n + 1)} hitSlop={{ top: 16, bottom: 16, left: 12, right: 12 }} accessibilityRole="button">
            <Text style={themedStyles.noteAction}>Retry</Text>
          </Pressable>
        </View>
      ) : null}
      {sections.map((sec) => (
        <View key={sec.title} style={themedStyles.section}>
          <Text style={themedStyles.sectionTitle} accessibilityRole="header">
            {sec.title}
          </Text>
          <View style={themedStyles.card}>
            {sec.rows.map((row, i) => (
              <Pressable
                key={`${row.label}-${i}`}
                onPress={row.copyable ? () => void copy(row) : undefined}
                onLongPress={() => void copy(row)}
                style={({ pressed }) => [themedStyles.row, i > 0 && themedStyles.rowDivider, pressed && themedStyles.rowPressed]}
                accessibilityLabel={`${row.label}: ${row.value}`}
                accessibilityHint={row.copyable ? 'Copies the value' : 'Long press to copy'}
              >
                <Text style={themedStyles.label}>{row.label}</Text>
                <Text style={[themedStyles.value, row.mono && themedStyles.mono]} numberOfLines={row.mono ? 4 : 3}>
                  {row.value}
                </Text>
              </Pressable>
            ))}
          </View>
        </View>
      ))}
    </Screen>
  );
}

const styles = StyleSheet.create({
  // Same width as PageHeader's back button so the centred title stays centred.
  topSpacer: { width: 44 - 18, alignItems: 'flex-end' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 32 },
  message: { fontFamily: fonts.regular, fontSize: 15, color: colors.textSecondary, textAlign: 'center', lineHeight: 21 },
  retry: { marginTop: 16, height: 44, paddingHorizontal: 28, borderRadius: 22, backgroundColor: colors.fillButton, justifyContent: 'center' },
  retryText: { fontFamily: fonts.semibold, fontSize: 15, color: colors.text },
  hero: { alignItems: 'center' },
  title: { fontFamily: fonts.bold, fontSize: 22, lineHeight: 28, color: colors.text, textAlign: 'center', marginTop: spacing.lg },
  artist: { fontFamily: fonts.regular, fontSize: 15, lineHeight: 20, color: colors.textSecondary, textAlign: 'center', marginTop: spacing.textPair },
  note: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 14,
    backgroundColor: colors.fillSubtle,
    marginTop: spacing.sectionGap,
  },
  noteText: { flex: 1, fontFamily: fonts.regular, fontSize: 13, color: colors.textSecondary },
  noteAction: { fontFamily: fonts.semibold, fontSize: 13, color: colors.link },
  section: { marginTop: spacing.sectionGap },
  sectionTitle: { ...typography.sectionTitle, marginBottom: spacing.sectionContent },
  card: { borderRadius: 18, backgroundColor: colors.fillSubtle, overflow: 'hidden' },
  row: { paddingHorizontal: spacing.lg, paddingVertical: spacing.md },
  rowDivider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.hairline },
  rowPressed: { backgroundColor: colors.fillPressed },
  label: { fontFamily: fonts.regular, fontSize: 12, color: colors.textTertiary },
  value: { fontFamily: fonts.medium, fontSize: 15, lineHeight: 20, color: colors.textPrimary, marginTop: spacing.textPair },
  mono: { fontFamily: fonts.regular, fontSize: 13, color: colors.textSecondary },
});
