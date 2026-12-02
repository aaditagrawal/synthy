import { useThemeGradients } from '@/ui/theme';
// Presentational pieces of the Downloads screen: the saved-music summary card with its storage bar,
// the queue gate card, section headers and the download row. Props in, callbacks out; each row
// subscribes to its own progress so a progress tick re-renders one row only.

import { LinearGradient } from 'expo-linear-gradient';
import { memo, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

import type { SongRow } from '@/db/repo/songs';
import { useDownloadProgress, type DownloadRow } from '@/downloads';
import { RHYTHM, TopBar, useArt } from '@/features/library/kit';
import { useSettings } from '@/state/settings';
import {
  AppText,
  colors,
  CoverArt,
  ExplicitBadge,
  defaultStroke,
  glyphPull,
  hitSlopFor,
  Icon,
  IconButton,
  metrics,
  palette,
  radii,
  spacing,
  Touchable,
  type IconName,
} from '@/ui';

import {
  failureShort,
  formatBytes,
  joinParts,
  percentLabel,
  queuedNote,
  type DownloadSectionKey,
  type FailureNote,
  type GateBanner,
  type StorageSegments,
} from './logic';

const M = spacing.margin;
const THUMB = metrics.songThumb.large;
const ROW_MIN_HEIGHT = metrics.songRowHeight.large;

// ---------------------------------------------------------------------------------------------
// Title bar: the shared pushed-page header (same back button and title position as Settings and History)

export function TitleBar({ title, onBack, right }: { title: string; onBack: () => void; right?: ReactNode }) {
  return <TopBar onBack={onBack} heading={title} right={right} />;
}

/** Trailing icon box of the rows. */
const ACTION_BOX = 40;

/** The board's ⋯ button at the end of the title row; its dots end on the right gutter. */
export function MoreButton({ label, onPress }: { label: string; onPress: () => void }) {
  return <IconButton icon="more" accessibilityLabel={label} variant="plain" size={ACTION_BOX} iconSize={24} alignGlyph="trailing" onPress={onPress} />;
}

// ---------------------------------------------------------------------------------------------
// Summary card

export const SummaryCard = memo(function SummaryCard({
  summary,
  freeLine,
  segments,
}: {
  /** "128 songs · 3.2 GB" or "Nothing saved yet". */
  summary: string;
  freeLine: string | null;
  segments: StorageSegments | null;
}) {
  const gradients = useThemeGradients();
  return (
    <View style={styles.card} accessible accessibilityLabel={joinParts('Saved music', summary, freeLine)}>
      <AppText variant="caption">Saved music</AppText>
      <AppText variant="cardTitle" numberOfLines={1} style={styles.cardValue}>
        {summary}
      </AppText>
      {segments ? (
        <View style={styles.bar}>
          {segments.saved > 0 ? (
            <LinearGradient
              colors={gradients.button.colors}
              start={gradients.button.start}
              end={gradients.button.end}
              style={{ flex: segments.saved }}
            />
          ) : null}
          {segments.other > 0 ? <View style={[styles.barOther, { flex: segments.other }]} /> : null}
          {segments.free > 0 ? <View style={{ flex: segments.free }} /> : null}
        </View>
      ) : null}
      {freeLine ? (
        <AppText variant="captionSmall" numberOfLines={1} style={styles.freeLine}>
          {freeLine}
        </AppText>
      ) : null}
    </View>
  );
});

// ---------------------------------------------------------------------------------------------
// Gate card

const GATE_ICONS: Record<GateBanner['key'], IconName> = {
  ok: 'downloadAlt',
  retrying: 'refresh',
  waitingNetwork: 'wifiOff',
  waitingWifi: 'wifiOff',
  storageLow: 'alert',
  paused: 'pause',
  offlineMode: 'offline',
  signIn: 'lock',
};

export const GateCard = memo(function GateCard({ banner, onAction }: { banner: GateBanner; onAction: () => void }) {
  return (
    <View style={styles.gate} accessibilityLiveRegion="polite">
      <View style={styles.gateIcon}>
        <Icon name={GATE_ICONS[banner.key]} size={18} color={palette.pink} />
      </View>
      <View style={styles.flex}>
        <AppText variant="rowTitle" numberOfLines={2}>
          {banner.text}
        </AppText>
        {banner.hint ? (
          <AppText variant="rowSubtitle" numberOfLines={3} style={styles.gateHint}>
            {banner.hint}
          </AppText>
        ) : null}
      </View>
      {banner.action ? <PillButton label={banner.action.label} onPress={onAction} /> : null}
    </View>
  );
});

/** Small translucent pill used for card and section actions. */
export function PillButton({ label, onPress, tone = 'default' }: { label: string; onPress: () => void; tone?: 'default' | 'accent' }) {
  return (
    <Touchable onPress={onPress} accessibilityLabel={label} hitSlop={hitSlopFor(48, 32, 48)} style={styles.pill}>
      <AppText variant="chip" color={tone === 'accent' ? palette.pink : colors.text} numberOfLines={1}>
        {label}
      </AppText>
    </Touchable>
  );
}

// ---------------------------------------------------------------------------------------------
// Section header

export const SectionHeader = memo(function SectionHeader({
  title,
  notes,
  action,
}: {
  title: string;
  notes: readonly FailureNote[];
  action: { label: string; onPress: () => void } | null;
}) {
  return (
    <View style={styles.section}>
      <View style={styles.sectionLine}>
        <AppText variant="sectionTitle" numberOfLines={1} style={styles.flex} accessibilityRole="header">
          {title}
        </AppText>
        {action ? (
          <Touchable onPress={action.onPress} accessibilityLabel={action.label} hitSlop={hitSlopFor(48, 24, 48)}>
            <AppText variant="seeAll">{action.label}</AppText>
          </Touchable>
        ) : null}
      </View>
      {notes.map((n) => (
        <View key={n.kind} style={styles.note}>
          <Icon name="alert" size={14} color={colors.danger} />
          <AppText variant="caption" style={styles.flex}>
            {n.count > 1 ? `${n.text} (${n.count})` : n.text}
          </AppText>
        </View>
      ))}
    </View>
  );
});

// ---------------------------------------------------------------------------------------------
// Row

export interface DownloadItemProps {
  row: DownloadRow;
  section: DownloadSectionKey;
  song: SongRow | undefined;
  /** False until the library lookup for this id finished. */
  looked: boolean;
  onPress: (songId: string) => void;
  onMore: (songId: string) => void;
  onCancel: (songId: string) => void;
  onRetry: (songId: string) => void;
  onRemove: (songId: string) => void;
}

function ProgressLine({ songId }: { songId: string }) {
  const gradients = useThemeGradients();
  const progress = useDownloadProgress((s) => s.progress[songId] ?? 0);
  const p = Math.max(0, Math.min(1, Number.isFinite(progress) ? progress : 0));
  return (
    <View style={styles.progressRow}>
      <View style={styles.progressTrack}>
        <LinearGradient
          colors={gradients.button.colors}
          start={gradients.button.start}
          end={gradients.button.end}
          style={[styles.progressFill, { width: `${p * 100}%` }]}
        />
      </View>
      <AppText variant="time" style={styles.percent}>
        {percentLabel(p)}
      </AppText>
    </View>
  );
}

function IconAction({
  icon,
  label,
  onPress,
  color = colors.iconTertiary,
  edge,
}: {
  icon: IconName;
  label: string;
  onPress: () => void;
  color?: string;
  /** Last in the row: its glyph ends on the right gutter. */
  edge?: boolean;
}) {
  const size = icon === 'more' ? 24 : 18;
  return (
    <Touchable
      onPress={onPress}
      hitSlop={hitSlopFor(ACTION_BOX, ACTION_BOX, 48)}
      accessibilityLabel={label}
      style={[styles.iconBtn, edge && { marginRight: -glyphPull(icon, 'right', ACTION_BOX, size, defaultStroke(size)) }]}
    >
      <Icon name={icon} size={size} color={color} />
    </Touchable>
  );
}

function DownloadItemImpl({ row, section, song, looked, onPress, onMore, onCancel, onRetry, onRemove }: DownloadItemProps) {
  const showExplicit = useSettings((s) => s.showExplicitBadge);
  const cover = useArt(song?.coverArt, null, THUMB);
  const id = row.songId;
  const title = song?.title || (looked ? 'Song not in your library' : ' ');
  const artist = song ? song.displayArtist || song.artist : looked ? 'Sync your library to see its details' : null;
  let subtitle: string | null = null;
  let subtitleColor: string | undefined;
  if (section === 'ready') subtitle = joinParts(artist, row.bytes > 0 ? formatBytes(row.bytes) : null);
  else if (section === 'queued') subtitle = joinParts(queuedNote(row), artist);
  else if (section === 'failed') {
    subtitle = failureShort(row);
    subtitleColor = colors.danger;
  } else subtitle = artist;

  return (
    <Touchable
      onPress={() => onPress(id)}
      onLongPress={() => onMore(id)}
      delayLongPress={350}
      accessibilityLabel={joinParts(title, subtitle)}
      accessibilityHint={section === 'ready' ? 'Plays your downloads from this song' : undefined}
      style={styles.row}
    >
      <CoverArt
        uri={cover.uri}
        cacheKey={cover.cacheKey}
        localUri={cover.localUri}
        size={THUMB}
        radius={radii.thumb}
        recyclingKey={id}
        style={section === 'queued' ? styles.dim : undefined}
      />
      <View style={styles.text}>
        <View style={styles.titleLine}>
          <AppText variant="rowTitle" numberOfLines={1} style={styles.shrink}>
            {title}
          </AppText>
          {song?.explicit && showExplicit ? <ExplicitBadge /> : null}
        </View>
        {section === 'active' ? <ProgressLine songId={id} /> : null}
        {subtitle ? (
          <AppText variant="rowSubtitle" color={subtitleColor} numberOfLines={1}>
            {subtitle}
          </AppText>
        ) : null}
      </View>
      {section === 'active' || section === 'queued' ? (
        <IconAction icon="close" label={`Cancel download of ${title}`} onPress={() => onCancel(id)} edge />
      ) : section === 'failed' ? (
        <>
          <IconAction icon="refresh" label={`Retry ${title}`} color={colors.icon} onPress={() => onRetry(id)} />
          <IconAction icon="trash" label={`Remove ${title} from downloads`} onPress={() => onRemove(id)} edge />
        </>
      ) : (
        <IconAction icon="more" label={`More options for ${title}`} color={colors.icon} onPress={() => onMore(id)} edge />
      )}
    </Touchable>
  );
}

export const DownloadItem = memo(DownloadItemImpl);

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  shrink: { flexShrink: 1 },
  card: {
    marginHorizontal: M,
    marginTop: spacing.sm,
    padding: spacing.lg,
    borderRadius: radii.lg,
    backgroundColor: colors.fillSubtle,
  },
  cardValue: { marginTop: spacing.xs },
  bar: {
    marginTop: spacing.md,
    height: 6,
    borderRadius: 3,
    overflow: 'hidden',
    flexDirection: 'row',
    backgroundColor: colors.fillChip,
  },
  barOther: { backgroundColor: 'rgba(255,255,255,0.22)' },
  freeLine: { marginTop: spacing.sm },
  gate: {
    marginHorizontal: M,
    marginTop: spacing.md,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.lg,
    borderRadius: radii.lg,
    backgroundColor: colors.fillSubtle,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  gateIcon: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: 'rgba(227,95,223,0.14)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  gateHint: { marginTop: spacing.xxs },
  pill: {
    height: 32,
    paddingHorizontal: spacing.md,
    borderRadius: radii.pill,
    backgroundColor: colors.fillButton,
    alignItems: 'center',
    justifyContent: 'center',
  },
  // Section rhythm shared with the other lists: 24 pt above a title (rows / the header leave 8), 12 pt to the rows.
  section: { paddingHorizontal: M, paddingTop: RHYTHM.sectionTopAfterRows, paddingBottom: RHYTHM.titleToRows },
  sectionLine: { flexDirection: 'row', alignItems: 'center', minHeight: 24, gap: spacing.md },
  note: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.xs, marginTop: spacing.xs },
  // Same metrics as src/ui SongRow (padding, art → text gap, title/subtitle gap).
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: ROW_MIN_HEIGHT,
    paddingHorizontal: M,
    paddingVertical: spacing.rowPadding,
    gap: spacing.rowLead,
  },
  dim: { opacity: 0.55 },
  text: { flex: 1, minWidth: 0, justifyContent: 'center', gap: spacing.textPair },
  titleLine: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  progressRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  progressTrack: { flex: 1, height: 3, borderRadius: 1.5, backgroundColor: colors.fillButton, overflow: 'hidden' },
  progressFill: { height: '100%', borderRadius: 1.5 },
  percent: { minWidth: 30, textAlign: 'right' },
  iconBtn: { width: ACTION_BOX, height: ACTION_BOX, alignItems: 'center', justifyContent: 'center' },
});
