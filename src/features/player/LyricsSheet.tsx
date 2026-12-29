import { useThemedStyles } from '@/ui/theme';
// Lyrics sheet (board3 right phone): synced lines with past/current/upcoming styling, animated
// auto-scroll to the active line, tap-to-seek, supplied reading aids, honest empty/error states,
// and "Share Lyrics" (choose lines → image card → system share sheet).

import { LinearGradient } from 'expo-linear-gradient';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ActivityIndicator,
  BackHandler,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useIsOffline } from '@/downloads/network';
import { player, usePlayerStore, useProgressStore, useLyrics } from '@/player';
import { generateReadings, hasJapanese, hasNonLatin, type ReadingLine } from '@/player/lyricsReadings';
import { GlowBackground } from '@/ui/components/GlowBackground';
import { Icon } from '@/ui/icons';
import { metrics, spacing } from '@/ui/tokens';

import { notify } from '../actions/notify';
import { OverlaySheet } from '../actions/OverlaySheet';
import { LYRICS, FONTS, LYRIC_CAPTION_STYLE, PLAYER_COLORS } from './look';
import { LyricsLines } from './lyrics-lines';
import { LyricsSharePreview } from './lyrics-share-preview';
import {
  activeIndexAt,
  alignLayer,
  defaultShareSelection,
  lineTimeMs,
  lyricsVariants,
  MAX_SHARE_LINES,
  pickLayersWith,
  shareTexts,
  toggleShareLine,
  type LayerChoice,
  type LyricsDocLike,
} from './lyricsView';
import { lyricsPillOffset } from './np-logic';
import { useLocalTrackGuard } from './useRemoteTrack';

const NO_SEEK_HINT = 'Seeking works once Navidrome has finished converting this song.';
/** After the user scrolls, auto-scroll waits this long before following the song again. */
const USER_SCROLL_HOLD_MS = 4000;

export interface LyricsSheetProps {
  visible: boolean;
  onClose(): void;
}

export function LyricsSheet({ visible, onClose }: LyricsSheetProps) {
  const themedStyles = useThemedStyles(styles);
  const { height, width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const songId = usePlayerStore((s) => s.current?.id);
  const current = usePlayerStore((s) => s.current);
  const [attempt, setAttempt] = useState(0);
  /** Lines chosen for the share card, tagged with their song (the preview is open while shown). */
  const [share, setShare] = useState<{ songId: string; lines: string[]; attribution: string } | null>(null);
  /** Bumped after a successful share so the body leaves line-selection mode. */
  const [sharedTick, setSharedTick] = useState(0);
  const sheetH = height - insets.top - LYRICS.sheetTopGap;
  // The preview belongs to the open sheet and its song; closing the sheet or changing song drops it.
  const shareLines = visible && songId && share?.songId === songId ? share.lines : null;
  const setShareLines = (lines: string[] | null, attribution = '') => setShare(lines && songId ? { songId, lines, attribution } : null);

  return (
    <>
      <OverlaySheet
        visible={visible}
        onClose={onClose}
        height={sheetH}
        backdropOpacity={0.6}
        sheetStyle={themedStyles.sheet}
        background={<GlowBackground variant="lyrics" height={sheetH} />}
        header={
          <View style={themedStyles.handleArea}>
            <View style={themedStyles.handle} />
          </View>
        }
        accessibilityLabel="Lyrics"
      >
        {visible && songId ? (
          <LyricsBody
            key={`${songId}:${attempt}`}
            songId={songId}
            force={attempt > 0}
            onRetry={() => setAttempt((a) => a + 1)}
            onPreview={setShareLines}
            previewOpen={shareLines != null}
            sharedTick={sharedTick}
          />
        ) : (
          <View style={themedStyles.flex}>
            <View style={themedStyles.titleRow}>
              <Text style={themedStyles.title}>Lyrics</Text>
            </View>
            {!songId ? <Text style={themedStyles.state}>Nothing is playing.</Text> : null}
          </View>
        )}
      </OverlaySheet>
      {current ? (
        <LyricsSharePreview
          visible={visible && shareLines != null}
          onClose={() => setShareLines(null)}
          onShared={() => {
            setShareLines(null);
            setSharedTick((t) => t + 1);
          }}
          lines={shareLines ?? []}
          attribution={share?.attribution ?? ''}
          title={current.title}
          artist={current.displayArtist || current.artist}
          coverArtId={current.coverArt}
          width={Math.min(360, width - 48)}
        />
      ) : null}
    </>
  );
}

interface LyricsBodyProps {
  songId: string;
  force: boolean;
  onRetry(): void;
  onPreview(lines: string[], attribution: string): void;
  previewOpen: boolean;
  sharedTick: number;
}

function LyricsBody({ songId, force, onRetry, onPreview, previewOpen, sharedTick }: LyricsBodyProps) {
  const themedStyles = useThemedStyles(styles);
  const { docs, loading, error, stale, source, instrumental } = useLyrics(songId, { fallback: true, force });
  const canSeek = usePlayerStore((s) => s.canSeek);
  const stillLocal = useLocalTrackGuard();
  const insets = useSafeAreaInsets();
  const offline = useIsOffline();
  const fromLrclib = source === 'lrclib';
  const all: LyricsDocLike[] = docs;

  // Every supplied language/version is selectable; aids show only when chosen (W16).
  const [choice, setChoice] = useState<LayerChoice>({});
  const variants = lyricsVariants(all);
  const layers = pickLayersWith(all, choice);
  const main = layers.main;
  const mainIndex = main ? all.indexOf(main) : -1;
  const auxDoc = layers.translation ?? layers.pronunciation;
  const auxLines = main && auxDoc ? alignLayer(main, auxDoc) : null;
  const synced = !!main?.synced;
  const attribution = fromLrclib ? 'Lyrics from LRCLIB · lrclib.net' : 'Lyrics from your Navidrome server';
  const [readingSelection, setReadingSelection] = useState<{ doc: LyricsDocLike; mode: 'romanization' | 'furigana' } | null>(null);
  const [readings, setReadings] = useState<{ doc: LyricsDocLike; lines: ReadingLine[] } | null>(null);
  const [readingController, setReadingController] = useState<AbortController | null>(null);
  useEffect(() => () => { readingController?.abort(); }, [main, readingController]);
  const readingBusy = readingController !== null;
  const readingMode = readingSelection?.doc === main ? readingSelection.mode : null;
  const generated = readings?.doc === main ? readings.lines : null;
  const japanese = !!main && hasJapanese(main);
  const stopReading = () => {
    readingController?.abort();
    setReadingController(null);
    setReadingSelection(null);
  };
  const requestReading = async (mode: 'romanization' | 'furigana') => {
    if (!main) return;
    if (readingMode === mode) { stopReading(); return; }
    setReadingSelection({ doc: main, mode });
    setChoice(c => ({ ...c, translation: undefined, pronunciation: undefined }));
    if (generated || readingController && !readingController.signal.aborted) return;
    readingController?.abort();
    const controller = new AbortController();
    setReadingController(controller);
    await generateReadings(main, controller.signal).then(lines => {
      if (!controller.signal.aborted) setReadings({ doc: main, lines });
    }, (error: unknown) => {
      if (!controller.signal.aborted) {
        setReadingSelection(null);
        notify(error instanceof Error ? error.message : 'Could not generate reading aids.', 'error');
      }
    });
    setReadingController(current => current === controller ? null : current);
  };
  const readingAux = generated && readingMode === 'romanization' ? generated.map(l => l.romanized) : auxLines;

  const userScrollAt = useRef(0);
  const isHeld = useCallback(() => Date.now() - userScrollAt.current < USER_SCROLL_HOLD_MS, []);
  const noteUserScroll = useCallback(() => {
    userScrollAt.current = Date.now();
  }, []);
  // Line selection belongs to the share round it started in; a finished share (new tick) ends it.
  const [selectingTick, setSelectingTick] = useState<number | null>(null);
  const selecting = selectingTick === sharedTick;
  const setSelecting = (on: boolean) => setSelectingTick(on ? sharedTick : null);
  const [selection, setSelection] = useState<number[]>([]);

  // Android back leaves line selection before it closes the sheet (the preview handles its own).
  useEffect(() => {
    if (!selecting || previewOpen) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      setSelectingTick(null);
      return true;
    });
    return () => sub.remove();
  }, [selecting, previewOpen]);

  const onLinePress = (i: number) => {
    if (!main) return;
    if (selecting) {
      const next = toggleShareLine(selection, i, main.lines);
      if (next === selection && !selection.includes(i) && selection.length >= MAX_SHARE_LINES) {
        notify(`Choose up to ${MAX_SHARE_LINES} lines.`);
      }
      setSelection(next);
      return;
    }
    if (!synced || !stillLocal()) return;
    const t = lineTimeMs(main, i);
    if (t == null) return;
    if (!canSeek) {
      notify(NO_SEEK_HINT);
      return;
    }
    void player.seekTo(Math.max(0, t / 1000) + 0.01);
    userScrollAt.current = 0;
  };

  const startShare = () => {
    if (!main) return;
    const active = activeIndexAt(main, useProgressStore.getState().positionSec * 1000);
    setSelection(defaultShareSelection(main.lines, active));
    setSelecting(true);
  };

  const pillOffset = lyricsPillOffset(insets.bottom);
  const chosen = main ? shareTexts(main.lines, selection) : [];

  let content: ReactNode;
  if (loading && !main) {
    content = (
      <View style={themedStyles.center} accessibilityLabel="Loading lyrics">
        <ActivityIndicator color="rgba(255,255,255,0.7)" />
        <Text style={themedStyles.stateNote}>Finding lyrics…</Text>
      </View>
    );
  } else if (error && !main) {
    content = (
      <View style={themedStyles.center}>
        <Text style={themedStyles.state} accessibilityLiveRegion="polite">
          {error}
        </Text>
        <Pressable onPress={onRetry} style={themedStyles.retry} accessibilityRole="button" accessibilityLabel="Retry loading lyrics">
          <Text style={themedStyles.retryText}>Retry</Text>
        </Pressable>
      </View>
    );
  } else if (!main) {
    content = (
      <View style={themedStyles.center} accessibilityLiveRegion="polite">
        <Text style={themedStyles.state}>{instrumental ? 'Instrumental track' : 'No lyrics found'}</Text>
        <Text style={themedStyles.stateNote}>
          {instrumental ? 'This recording has no sung lyrics.' : offline ? 'No saved lyrics on this device. Reconnect to look them up.' : 'Checked Navidrome and LRCLIB for this recording.'}
        </Text>
      </View>
    );
  } else {
    content = (
      <LyricsLines
        key={mainIndex}
        doc={main}
        fromLrclib={fromLrclib}
        stale={!!stale}
        aux={readingAux}
        ruby={generated && readingMode === 'furigana' ? generated : undefined}
        selecting={selecting}
        selection={selection}
        onLinePress={synced || selecting ? onLinePress : undefined}
        bottomPad={LYRICS.pillHeight + Math.max(0, pillOffset) + 40}
        isHeld={isHeld}
        onUserScroll={noteUserScroll}
      />
    );
  }

  const chips: { key: string; label: string; on: boolean; radio: boolean; onPress(): void }[] = [];
  if (variants.mains.length > 1) {
    for (const v of variants.mains) {
      chips.push({ key: `m${v.index}`, label: v.label, on: v.index === mainIndex, radio: true, onPress: () => {
        stopReading();
        setChoice((c) => ({ ...c, main: v.index }));
      } });
    }
  }
  const aidChips = (list: typeof variants.translations, kind: 'translation' | 'pronunciation', name: string) => {
    for (const v of list) {
      const on = choice[kind] === v.index;
      const label = list.length === 1 || v.label === name ? name : `${name} · ${v.label}`;
      chips.push({
        key: `${kind[0]}${v.index}`,
        label,
        on,
        radio: false,
        // One reading aid at a time, under the original lines (which are never altered).
        onPress: () => {
          stopReading();
          setChoice((c) => ({ ...c, translation: undefined, pronunciation: undefined, [kind]: on ? undefined : v.index }));
        },
      });
    }
  };
  aidChips(variants.translations, 'translation', 'Translation');
  aidChips(variants.pronunciations, 'pronunciation', 'Pronunciation');
  if (main?.lines.some(line => hasNonLatin(line.text))) {
    chips.push({ key: 'romanization', label: japanese ? 'Romaji' : 'Romanization', on: readingMode === 'romanization', radio: false,
      onPress: () => { void requestReading('romanization'); } });
    if (japanese) chips.push({ key: 'furigana', label: 'Furigana', on: readingMode === 'furigana', radio: false,
      onPress: () => { void requestReading('furigana'); } });
  }

  return (
    <View style={themedStyles.flex}>
      <View style={themedStyles.titleRow}>
        <Text style={themedStyles.title} accessibilityRole="header">
          {selecting ? 'Choose lines' : 'Lyrics'}
        </Text>
        {selecting ? (
          <Pressable onPress={() => setSelecting(false)} hitSlop={{ top: 14, bottom: 14, left: 12, right: 12 }} accessibilityRole="button">
            <Text style={themedStyles.cancel}>Cancel</Text>
          </Pressable>
        ) : null}
      </View>
      {main ? <Text style={themedStyles.caption}>{attribution}</Text> : null}
      {japanese && !generated ? <Text style={themedStyles.caption} accessibilityLiveRegion="polite">{readingBusy && readingMode ? 'Preparing Japanese readings… Tap the selected aid to cancel.' : 'Japanese reading aids download an 18 MB dictionary on first use. Lyrics stay on your device.'}</Text> : null}
      {readingMode && generated ? <Text style={themedStyles.caption}>Automatic readings may differ from the sung pronunciation.</Text> : null}
      {chips.length && !selecting ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={themedStyles.chipScroll} contentContainerStyle={themedStyles.chips}>
          {chips.map((c) => (
            <Pressable
              key={c.key}
              onPress={c.onPress}
              style={[themedStyles.chip, c.on && themedStyles.chipOn]}
              accessibilityRole={c.radio ? 'radio' : 'switch'}
              accessibilityLabel={c.radio ? `Lyrics version ${c.label}` : c.label}
              accessibilityState={c.radio ? { selected: c.on } : { checked: c.on }}
            >
              <Text style={[themedStyles.chipText, c.on && themedStyles.chipTextOn]}>{c.label}</Text>
            </Pressable>
          ))}
        </ScrollView>
      ) : null}
      {content}
      {main ? (
        // Lines fade out above the pill instead of running under it (board3).
        <View style={[themedStyles.fade, { height: LYRICS.pillHeight + Math.max(0, pillOffset) + 36 }]} pointerEvents="none">
          <LinearGradient colors={[PLAYER_COLORS.lyricsFadeFrom, PLAYER_COLORS.lyricsFadeTo]} locations={[0, 0.42]} style={StyleSheet.absoluteFill} />
        </View>
      ) : null}
      {main ? (
        <View style={[themedStyles.pillWrap, { bottom: pillOffset }]} pointerEvents="box-none">
          <Pressable
            onPress={selecting ? () => (chosen.length ? onPreview(chosen, attribution) : notify('Choose at least one line.')) : startShare}
            style={({ pressed }) => [themedStyles.pill, pressed && themedStyles.pillPressed]}
            accessibilityRole="button"
          >
            <Icon name="share" size={18} color={PLAYER_COLORS.pillText} />
            <Text style={themedStyles.pillText}>
              {selecting ? (chosen.length === 1 ? 'Share 1 line' : `Share ${chosen.length} lines`) : 'Share Lyrics'}
            </Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  sheet: { backgroundColor: PLAYER_COLORS.lyricsSheet, borderTopLeftRadius: LYRICS.radius, borderTopRightRadius: LYRICS.radius },
  // Shared sheet handle row (src/ui Sheet): 26 pt, 40 × 4 handle.
  handleArea: { height: 26, paddingTop: spacing.xs, alignItems: 'center', justifyContent: 'center', zIndex: 1 },
  handle: { width: metrics.sheetHandle.width, height: metrics.sheetHandle.height, borderRadius: 2, backgroundColor: 'rgba(255,255,255,0.32)' },
  titleRow: {
    zIndex: 1,
    flexShrink: 0,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: LYRICS.padX,
    paddingTop: spacing.xs,
    paddingBottom: spacing.md,
    minHeight: 44,
  },
  title: { fontFamily: FONTS.semibold, fontSize: LYRICS.titleSize, color: PLAYER_COLORS.lyricsTitle },
  cancel: { fontFamily: FONTS.medium, fontSize: 15, color: PLAYER_COLORS.lyricsTitle },
  chipScroll: { flexGrow: 0, marginBottom: spacing.xs },
  chips: { flexDirection: 'row', gap: spacing.sm, paddingHorizontal: LYRICS.padX },
  chip: { paddingHorizontal: 12, height: 30, borderRadius: 15, backgroundColor: 'rgba(255,255,255,0.10)', justifyContent: 'center' },
  chipOn: { backgroundColor: PLAYER_COLORS.accent },
  chipText: { fontFamily: FONTS.medium, fontSize: 12, color: 'rgba(255,255,255,0.8)' },
  chipTextOn: { color: '#FFFFFF' },
  caption: LYRIC_CAPTION_STYLE,
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 24, paddingBottom: 48, gap: 12 },
  state: { fontFamily: FONTS.medium, fontSize: 17, lineHeight: 24, color: 'rgba(255,255,255,0.8)', textAlign: 'center' },
  retry: { marginTop: 16, paddingHorizontal: 22, height: 40, borderRadius: 20, backgroundColor: 'rgba(255,255,255,0.12)', justifyContent: 'center' },
  retryText: { fontFamily: FONTS.semibold, fontSize: 14, color: '#FFFFFF' },
  stateNote: { fontFamily: FONTS.regular, fontSize: 14, lineHeight: 20, color: 'rgba(255,255,255,0.58)', textAlign: 'center' },
  pillWrap: { position: 'absolute', left: LYRICS.pillMarginX, right: LYRICS.pillMarginX },
  fade: { position: 'absolute', left: 0, right: 0, bottom: 0 },
  pill: {
    height: LYRICS.pillHeight,
    borderRadius: LYRICS.pillHeight / 2,
    backgroundColor: PLAYER_COLORS.pill,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  pillPressed: { opacity: 0.8 },
  pillText: { fontFamily: FONTS.medium, fontSize: 17, color: PLAYER_COLORS.pillText },
});
