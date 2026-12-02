import { FlashList, type FlashListRef } from '@shopify/flash-list';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useProgressStore } from '@/player';
import type { ReadingLine, ReadingToken } from '@/player/lyricsReadings';
import { Icon } from '@/ui/icons';
import { useThemedStyles } from '@/ui/theme';

import { FONTS, LYRICS, LYRIC_CAPTION_STYLE, PLAYER_COLORS } from './look';
import { activeIndexAt, lineState, type LineState, type LyricsDocLike } from './lyricsView';

/** Where the active line rests in the viewport (board3: one past line stays visible above it). */
const ACTIVE_ANCHOR = 0.13;

interface LineProps {
  index: number;
  text: string;
  aux?: string;
  ruby?: readonly ReadingToken[];
  state: LineState | 'plain';
  selected: boolean;
  selecting: boolean;
  onPress?: (index: number) => void;
}

const Line = memo(function Line({ index, text, aux, ruby, state, selected, selecting, onPress }: LineProps) {
  const themedStyles = useThemedStyles(styles);
  const blank = !text.trim();
  const color = selecting
    ? selected
      ? PLAYER_COLORS.lyricActive
      : PLAYER_COLORS.lyricDim
    : state === 'current' || state === 'plain'
      ? PLAYER_COLORS.lyricActive
      : PLAYER_COLORS.lyricDim;
  return (
    <Pressable
      onPress={onPress && !blank ? () => onPress(index) : undefined}
      style={[themedStyles.line, state === 'plain' && themedStyles.plainLine, blank && themedStyles.blankLine]}
      accessible={!blank}
      accessibilityRole={onPress && !blank ? 'button' : 'text'}
      accessibilityState={selecting ? { selected } : undefined}
      accessibilityHint={onPress && !selecting ? 'Plays from this line' : undefined}
    >
      {blank ? null : (
        <View style={themedStyles.lineRow}>
          <View style={themedStyles.flex}>
            {ruby ? (
              <View style={themedStyles.rubyRow} accessibilityLabel={text}>
                {ruby.map((token, i) => <View key={i} style={themedStyles.rubyToken}>
                  <Text style={[themedStyles.rubyReading, { color }]}>{token.reading ?? ' '}</Text>
                  <Text style={[themedStyles.lineText, { color }, state === 'plain' && themedStyles.plainText]}>{token.text}</Text>
                </View>)}
              </View>
            ) : <Text style={[themedStyles.lineText, { color }, state === 'plain' && themedStyles.plainText]}>{text}</Text>}
            {aux ? (
              <Text style={[themedStyles.auxText, { color: state === 'current' || selected ? 'rgba(255,255,255,0.7)' : PLAYER_COLORS.lyricDim }]}>
                {aux}
              </Text>
            ) : null}
          </View>
          {selecting ? (
            <View style={[themedStyles.check, selected && themedStyles.checkOn]}>
              {selected ? <Icon name="check" size={14} color="#1B1B1B" strokeWidth={2.4} /> : null}
            </View>
          ) : null}
        </View>
      )}
    </Pressable>
  );
});

type LyricRow = { kind: 'caption'; text: string } | { kind: 'line'; index: number };

function lyricRows(doc: LyricsDocLike, fromLrclib: boolean, stale: boolean): LyricRow[] {
  const out: LyricRow[] = [];
  if (stale && !fromLrclib) out.push({ kind: 'caption', text: 'Saved lyrics. They could not be refreshed from Navidrome just now.' });
  if (!doc.synced) out.push({ kind: 'caption', text: 'These lyrics are not synced.' });
  for (let i = 0; i < doc.lines.length; i++) out.push({ kind: 'line', index: i });
  return out;
}

interface LyricsLinesProps {
  doc: LyricsDocLike;
  fromLrclib: boolean;
  stale: boolean;
  aux: readonly (string | undefined)[] | null;
  ruby?: readonly ReadingLine[];

  selecting: boolean;
  selection: readonly number[];
  onLinePress?: (index: number) => void;
  bottomPad: number;
  /** True while a recent manual scroll holds the auto-scroll. */
  isHeld(): boolean;
  /** Records a manual scroll. */
  onUserScroll(): void;
}

/**
 * The lyric lines as a FlashList (PERF-03: a 4,096-line document mounts only the visible rows).
 * Opens at the active line (initialScrollIndex) and follows it by index; a manual scroll holds
 * the auto-scroll for a few seconds.
 */
export function LyricsLines({ doc, fromLrclib, stale, aux, ruby, selecting, selection, onLinePress, bottomPad, isHeld, onUserScroll }: LyricsLinesProps) {
  const { lines, synced } = doc;
  const rows = useMemo(() => lyricRows(doc, fromLrclib, stale), [doc, fromLrclib, stale]);
  const active = useProgressStore((s) => activeIndexAt(doc, s.positionSec * 1000));
  const themedStyles = useThemedStyles(styles);
  const list = useRef<FlashListRef<LyricRow>>(null);
  const { height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [viewport, setViewport] = useState(0);
  const firstLine = rows.findIndex((r) => r.kind === 'line');
  // Captured at mount: the sheet opens on the line being sung, not at the top.
  const [initial] = useState(() => (synced && active >= 0 && firstLine >= 0 ? firstLine + active : undefined));
  const estimatedViewport = height - insets.top - LYRICS.sheetTopGap - 70;

  useEffect(() => {
    if (!synced || active < 0 || selecting || viewport === 0 || firstLine < 0) return;
    if (isHeld()) return;
    void list.current?.scrollToIndex({ index: firstLine + active, animated: true, viewOffset: -viewport * ACTIVE_ANCHOR });
  }, [active, synced, selecting, viewport, firstLine, isHeld]);

  const renderItem = ({ item }: { item: LyricRow }) =>
    item.kind === 'caption' ? (
      <Text style={themedStyles.caption}>{item.text}</Text>
    ) : (
      <Line
        index={item.index}
        text={lines[item.index]?.text ?? ''}
        aux={aux?.[item.index]}
        ruby={ruby?.[item.index]?.tokens}
        state={synced ? lineState(item.index, active) : 'plain'}
        selected={selection.includes(item.index)}
        selecting={selecting}
        onPress={onLinePress}
      />
    );

  return (
    <FlashList
      ref={list}
      data={rows}
      renderItem={renderItem}
      keyExtractor={(r) => (r.kind === 'line' ? `l${r.index}` : `c:${r.text}`)}
      getItemType={(r) => r.kind}
      extraData={[active, selecting, selection, aux, ruby, onLinePress]}
      initialScrollIndex={initial}
      initialScrollIndexParams={{ viewOffset: -estimatedViewport * ACTIVE_ANCHOR }}
      style={themedStyles.flex}
      contentContainerStyle={{ paddingBottom: bottomPad, paddingTop: 4 }}
      showsVerticalScrollIndicator={false}
      onLayout={(e) => setViewport(e.nativeEvent.layout.height)}
      onScrollBeginDrag={onUserScroll}
      onMomentumScrollEnd={onUserScroll}
    />
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  line: { paddingHorizontal: LYRICS.padX, paddingVertical: LYRICS.lineGap / 2, minHeight: 48, justifyContent: 'center' },
  plainLine: { minHeight: 0, paddingVertical: 4 },
  blankLine: { minHeight: 0, height: 20, paddingVertical: 0 },
  lineRow: { flexDirection: 'row', alignItems: 'center' },
  lineText: { fontFamily: FONTS.semibold, fontSize: LYRICS.lineSize, lineHeight: LYRICS.lineHeight },
  plainText: { fontFamily: FONTS.medium, fontSize: 20, lineHeight: 28, color: 'rgba(255,255,255,0.86)' },
  auxText: { fontFamily: FONTS.regular, fontSize: 15, lineHeight: 21, marginTop: 6 },
  rubyRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-end' },
  rubyToken: { alignItems: 'center' },
  rubyReading: { fontFamily: FONTS.regular, fontSize: 12, lineHeight: 18 },
  caption: LYRIC_CAPTION_STYLE,
  check: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 1.5,
    borderColor: 'rgba(255,255,255,0.4)',
    marginLeft: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkOn: { backgroundColor: '#FFFFFF', borderColor: '#FFFFFF' },
});
