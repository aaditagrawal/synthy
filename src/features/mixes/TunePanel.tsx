import { useThemedStyles } from '@/ui/theme';
// "Tune mix" panel (prior-art b.8/b.9): mode and length first, "More options" for genre, years,
// variety, fewer repeats and listening history; six live preview rows with the engine's reasons;
// Play and Save as playlist use the full prepared result. "Save settings" keeps the options as a
// named rule (W20); while a saved rule is loaded, Update writes the changed options back to it.

import { memo, useMemo } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Switch, View } from 'react-native';

import { Cover } from '@/features/player/Cover';
import { useSongsMap } from '@/features/player/useSongs';
import { MIX_LENGTH_CHOICES, MIX_MESSAGES, type MixMode, type PlayedFilter } from '@/mixes';
import { AppText, Chip, colors, GhostButton, GradientButton, Icon, palette, radii, spacing, Touchable } from '@/ui';

import {
  activeFilterCount,
  clearFilters,
  describeOptions,
  HISTORY_MODES,
  MODE_LABELS,
  MODE_ORDER,
  PLAYED_LABELS,
  setAvoidRecent,
  setGenre,
  setLength,
  setMode,
  setPlayed,
  setSeed,
  setVariety,
  setYearRange,
} from './tune';
import type { CatalogFacets, Tuner } from './useMixes';
import { VarietySlider } from './VarietySlider';
import { modeDisabled, PREVIEW_ROWS, previewRows, previewSummary, seedLabel, stepYear, varietyLabels, yearRangeLabel } from './view';

export interface TunePanelProps {
  tuner: Tuner;
  facets: CatalogFacets;
  personalized: boolean;
  /** Song currently loaded in the player (for "Start from: Current song"). */
  currentSongId: string | null;
  currentSongTitle: string | null;
  onSave(): void;
  /** Saves the current options as a new named rule. */
  onSaveRule(): void;
  /** Writes the current options back to the rule being edited (tuner.editing). */
  onUpdateRule(): void;
  ruleSaving: boolean;
}

const PLAYED_ORDER: PlayedFilter[] = ['all', 'unplayed', 'played'];

function Label({ children }: { children: string }) {
  const themedStyles = useThemedStyles(styles);
  return (
    <AppText variant="captionSmall" color={colors.textSecondary} style={themedStyles.label}>
      {children}
    </AppText>
  );
}

function ChipScroller({ children }: { children: React.ReactNode }) {
  const themedStyles = useThemedStyles(styles);
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={themedStyles.chipRow} style={themedStyles.chipScroll}>
      {children}
    </ScrollView>
  );
}

function YearStepper({ label, value, onMinus, onPlus }: { label: string; value: string; onMinus(): void; onPlus(): void }) {
  const themedStyles = useThemedStyles(styles);
  return (
    <View style={themedStyles.stepper}>
      <AppText variant="captionSmall">{label}</AppText>
      <View style={themedStyles.stepperControls}>
        <Touchable onPress={onMinus} haptic="selection" accessibilityLabel={`${label} earlier`} hitSlop={8} style={themedStyles.stepBtn}>
          <AppText variant="button">−</AppText>
        </Touchable>
        <AppText variant="rowTitle" style={themedStyles.stepValue}>
          {value}
        </AppText>
        <Touchable onPress={onPlus} haptic="selection" accessibilityLabel={`${label} later`} hitSlop={8} style={themedStyles.stepBtn}>
          <AppText variant="button">+</AppText>
        </Touchable>
      </View>
    </View>
  );
}

function TunePanelImpl({ tuner, facets, personalized, currentSongId, currentSongTitle, onSave, onSaveRule, onUpdateRule, ruleSaving }: TunePanelProps) {
  const themedStyles = useThemedStyles(styles);
  const { state, message, seed, moreOptions, change } = tuner;
  const o = state.options;
  const prepared = state.prepared;
  const rows = useMemo(() => previewRows(prepared?.result ?? null), [prepared]);
  const coverIds = useMemo(() => {
    const ids = rows.map((r) => r.trackId);
    if (o.seedTrackId) ids.push(o.seedTrackId);
    return ids;
  }, [rows, o.seedTrackId]);
  const songs = useSongsMap(coverIds);
  const filters = activeFilterCount(o);
  const summary = previewSummary(prepared?.result ?? null);
  const pending = !message && (state.generating || !prepared);
  const hasResult = !!prepared && prepared.result.tracks.length > 0 && !state.generating;
  const isError = message === MIX_MESSAGES.error;
  const historyLocked = !personalized || HISTORY_MODES.has(o.mode);
  const yr = yearRangeLabel(o);
  const isDecade = (d: number) => o.fromYear === d && o.toYear === d + 9;
  const seedRow = seed ? songs.get(seed.id) : undefined;

  return (
    <View style={themedStyles.panel}>
      <View style={themedStyles.headRow}>
        <View style={themedStyles.flex}>
          <AppText variant="sheetTitle" accessibilityRole="header">
            Tune mix
          </AppText>
          <AppText variant="captionSmall" numberOfLines={1} style={themedStyles.describe}>
            {describeOptions(o)}
          </AppText>
        </View>
        {filters > 0 ? (
          <Touchable onPress={() => change(clearFilters)} haptic="selection" accessibilityLabel="Clear filters" hitSlop={10}>
            <AppText variant="seeAllSmall" color={colors.link}>
              Clear filters
            </AppText>
          </Touchable>
        ) : null}
      </View>

      {tuner.editing ? (
        <View style={themedStyles.editing} accessibilityLiveRegion="polite">
          <Icon name="edit" size={16} color={palette.pink} />
          <AppText variant="caption" color={colors.text} numberOfLines={2} style={themedStyles.flex}>
            {`Editing saved mix “${tuner.editing.name}”`}
          </AppText>
          <Chip label="Update" icon="check" accessibilityRole="button" disabled={ruleSaving} onPress={onUpdateRule} />
          <Chip label="Done" accessibilityRole="button" disabled={ruleSaving} onPress={() => tuner.setEditing(null)} />
        </View>
      ) : null}

      <Label>Mode</Label>
      <ChipScroller>
        {MODE_ORDER.map((m: MixMode) => (
          <Chip key={m} label={MODE_LABELS[m]} active={o.mode === m} disabled={modeDisabled(m, personalized)} onPress={() => change((s) => setMode(s, m))} />
        ))}
      </ChipScroller>
      {!personalized ? (
        <AppText variant="captionSmall" style={themedStyles.hint}>
          {MIX_MESSAGES.learningOffHint}
        </AppText>
      ) : null}

      {o.mode === 'similar' ? (
        <View style={themedStyles.seed}>
          {seed ? (
            <>
              <Cover coverArtId={seedRow?.coverArt} size={44} radius={radii.thumb} recyclingKey={seed.id} />
              <View style={themedStyles.flex}>
                <AppText variant="rowTitle" numberOfLines={1}>
                  {seedLabel(seed)}
                </AppText>
                <AppText variant="rowSubtitle" numberOfLines={1}>
                  {seed.artist || seed.albumArtist}
                </AppText>
              </View>
            </>
          ) : (
            <AppText variant="caption" style={themedStyles.flex}>
              {o.seedTrackId ? 'This song is not in your synced library yet.' : 'No song chosen yet.'}
            </AppText>
          )}
          {currentSongId && currentSongId !== o.seedTrackId ? (
            <Chip label="Use current song" icon="music" onPress={() => change((s) => setSeed(s, currentSongId))} />
          ) : null}
        </View>
      ) : null}
      {o.mode === 'similar' && currentSongId && currentSongId !== o.seedTrackId && currentSongTitle ? (
        <AppText variant="captionSmall" numberOfLines={1} style={themedStyles.hint}>
          {`Now playing: ${currentSongTitle}`}
        </AppText>
      ) : null}

      <Label>Length</Label>
      <View style={themedStyles.fillRow}>
        {MIX_LENGTH_CHOICES.map((n) => (
          <Chip key={n} fill label={`${n} songs`} active={o.limit === n} onPress={() => change((s) => setLength(s, n))} />
        ))}
      </View>

      <Touchable
        onPress={() => tuner.setMoreOptions(!moreOptions)}
        haptic="selection"
        accessibilityRole="button"
        accessibilityLabel={moreOptions ? 'Fewer options' : 'More options'}
        accessibilityState={{ expanded: moreOptions }}
        style={themedStyles.moreRow}
      >
        <Icon name="sliders" size={16} color={colors.textSecondary} />
        <AppText variant="toggle" style={themedStyles.flex}>
          {moreOptions ? 'Fewer options' : 'More options'}
        </AppText>
        {filters > 0 ? (
          <View style={themedStyles.badge}>
            <AppText variant="captionSmall" color={colors.text}>
              {String(filters)}
            </AppText>
          </View>
        ) : null}
        <Icon name={moreOptions ? 'chevronUp' : 'chevronDown'} size={16} color={colors.textSecondary} />
      </Touchable>

      {moreOptions ? (
        <View>
          <Label>Genre</Label>
          {facets.genres.length ? (
            <ChipScroller>
              <Chip label="Any genre" active={!o.genre} onPress={() => change((s) => setGenre(s, null))} />
              {facets.genres.map((g) => (
                <Chip key={g.value} label={g.value} active={o.genre?.toLowerCase() === g.value.toLowerCase()} onPress={() => change((s) => setGenre(s, g.value))} />
              ))}
            </ChipScroller>
          ) : (
            <AppText variant="captionSmall" style={themedStyles.hint}>
              No genre tags in your library.
            </AppText>
          )}

          <Label>Release years</Label>
          {facets.years ? (
            <>
              <ChipScroller>
                <Chip label="Any year" active={yr == null} onPress={() => change((s) => setYearRange(s, null, null))} />
                {facets.decades.map((d) => (
                  <Chip key={d.decade} label={d.label} active={isDecade(d.decade)} onPress={() => change((s) => setYearRange(s, d.decade, d.decade + 9))} />
                ))}
              </ChipScroller>
              <View style={themedStyles.steppers}>
                <YearStepper
                  label="From"
                  value={String(o.fromYear ?? facets.years.min)}
                  onMinus={() => {
                    const r = stepYear(o, 'from', -1, facets.years!);
                    change((s) => setYearRange(s, r.from, r.to));
                  }}
                  onPlus={() => {
                    const r = stepYear(o, 'from', 1, facets.years!);
                    change((s) => setYearRange(s, r.from, r.to));
                  }}
                />
                <YearStepper
                  label="Until"
                  value={String(o.toYear ?? facets.years.max)}
                  onMinus={() => {
                    const r = stepYear(o, 'to', -1, facets.years!);
                    change((s) => setYearRange(s, r.from, r.to));
                  }}
                  onPlus={() => {
                    const r = stepYear(o, 'to', 1, facets.years!);
                    change((s) => setYearRange(s, r.from, r.to));
                  }}
                />
              </View>
            </>
          ) : (
            <AppText variant="captionSmall" style={themedStyles.hint}>
              No release years in your library.
            </AppText>
          )}

          <Label>Variety</Label>
          <VarietySlider value={o.variety} labels={varietyLabels(o.mode)} onChange={(v) => change((s) => setVariety(s, v))} />

          <View style={themedStyles.switchRow}>
            <View style={themedStyles.flex}>
              <AppText variant="rowTitle">Fewer repeats</AppText>
              <AppText variant="captionSmall">Skip songs you heard in the last hour</AppText>
            </View>
            <Switch
              value={o.avoidRecent}
              onValueChange={(on) => change((s) => setAvoidRecent(s, on))}
              trackColor={{ false: colors.fillButton, true: palette.magenta }}
              thumbColor={colors.text}
              ios_backgroundColor={colors.fillButton}
              accessibilityLabel="Fewer repeats"
            />
          </View>

          <Label>Listening history</Label>
          <View style={themedStyles.fillRow}>
            {PLAYED_ORDER.map((p) => (
              <Chip
                key={p}
                fill
                label={PLAYED_LABELS[p]}
                active={o.played === p}
                disabled={p !== 'all' && historyLocked}
                onPress={() => change((s) => setPlayed(s, p))}
              />
            ))}
          </View>
        </View>
      ) : null}

      <View style={themedStyles.previewHead}>
        <AppText variant="sectionTitle">Preview</AppText>
        {summary && !state.generating ? <AppText variant="captionSmall">{summary}</AppText> : null}
      </View>

      {message ? (
        <View style={themedStyles.message} accessibilityLiveRegion="polite">
          <AppText variant="caption" style={themedStyles.flex}>
            {message}
          </AppText>
          {isError ? <Chip label="Retry" icon="refresh" onPress={tuner.retry} /> : null}
        </View>
      ) : pending ? (
        <View style={themedStyles.pending} accessibilityLiveRegion="polite" accessibilityLabel="Making your mix">
          <ActivityIndicator size="small" color={palette.pink} />
          <AppText variant="caption">Making your mix…</AppText>
        </View>
      ) : (
        <View>
          {rows.map((r, i) => (
            <View key={r.key} style={themedStyles.row}>
              <AppText variant="rowMeta" style={themedStyles.index}>
                {String(i + 1)}
              </AppText>
              <Cover coverArtId={songs.get(r.trackId)?.coverArt} size={44} radius={radii.thumb} recyclingKey={r.trackId} />
              <View style={themedStyles.flex}>
                <AppText variant="rowTitle" numberOfLines={1}>
                  {r.title}
                </AppText>
                <AppText variant="rowSubtitle" numberOfLines={1}>
                  {r.artist}
                </AppText>
              </View>
              <View style={themedStyles.reasonCol}>
                {r.reason ? (
                  <View style={themedStyles.reason} accessible accessibilityLabel={r.reason}>
                    <AppText variant="captionSmall" color={colors.text} numberOfLines={1}>
                      {r.pill}
                    </AppText>
                  </View>
                ) : null}
                {r.match ? (
                  <AppText variant="captionSmall" numberOfLines={1}>
                    {r.match}
                  </AppText>
                ) : null}
              </View>
            </View>
          ))}
          {prepared && prepared.result.tracks.length > PREVIEW_ROWS ? (
            <AppText variant="captionSmall" style={themedStyles.more}>
              {`+ ${(prepared.result.tracks.length - PREVIEW_ROWS).toLocaleString('en-US')} more in this mix`}
            </AppText>
          ) : null}
        </View>
      )}

      <View style={themedStyles.actions}>
        <GradientButton
          label="Play"
          icon="play"
          loading={tuner.playing}
          disabled={!hasResult || tuner.playing}
          onPress={() => void tuner.play()}
          accessibilityLabel="Play this mix"
          style={themedStyles.flex}
        />
        <GhostButton
          label="Save as playlist"
          icon="playlistAdd"
          loading={tuner.saving}
          disabled={!hasResult || tuner.saving}
          onPress={onSave}
          style={themedStyles.flex}
        />
      </View>
      <Touchable
        onPress={onSaveRule}
        disabled={ruleSaving}
        haptic="selection"
        accessibilityRole="button"
        accessibilityLabel="Save settings as a mix"
        accessibilityHint="Keeps these options under a name. Each Start picks songs again."
        style={themedStyles.ruleRow}
      >
        {ruleSaving ? <ActivityIndicator size="small" color={colors.textSecondary} /> : <Icon name="plus" size={16} color={colors.textSecondary} />}
        <AppText variant="toggle" style={themedStyles.flex}>
          {tuner.editing ? 'Save settings as a new mix' : 'Save settings as a mix'}
        </AppText>
      </Touchable>
    </View>
  );
}

export const TunePanel = memo(TunePanelImpl);

const styles = StyleSheet.create({
  flex: { flex: 1 },
  panel: {
    marginTop: spacing.xxl,
    padding: spacing.lg,
    borderRadius: radii.lg,
    backgroundColor: colors.fillSubtle,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.hairline,
  },
  headRow: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.md },
  describe: { marginTop: spacing.textPair },
  label: { marginTop: spacing.lg, marginBottom: spacing.sm },
  chipScroll: { marginHorizontal: -spacing.lg },
  chipRow: { gap: spacing.sm, paddingHorizontal: spacing.lg },
  fillRow: { flexDirection: 'row', gap: spacing.sm },
  hint: { marginTop: spacing.sm },
  seed: {
    marginTop: spacing.md,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    padding: spacing.sm,
    borderRadius: radii.card,
    backgroundColor: colors.fillChip,
  },
  moreRow: {
    marginTop: spacing.lg,
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.hairline,
    paddingTop: spacing.sm,
  },
  badge: {
    minWidth: 20,
    height: 20,
    borderRadius: 10,
    paddingHorizontal: 6,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: palette.pink,
  },
  steppers: { flexDirection: 'row', gap: spacing.md, marginTop: spacing.md },
  stepper: { flex: 1, padding: spacing.sm, borderRadius: radii.card, backgroundColor: colors.fillChip, gap: spacing.xs },
  stepperControls: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  stepBtn: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.fillButton },
  stepValue: { fontVariant: ['tabular-nums'] },
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, marginTop: spacing.lg },
  previewHead: {
    marginTop: spacing.xl,
    marginBottom: spacing.sm,
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
  },
  message: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingVertical: spacing.md },
  pending: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingVertical: spacing.lg },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, height: 60 },
  index: { width: 16, textAlign: 'center' },
  reasonCol: { alignItems: 'flex-end', gap: 2, maxWidth: 130 },
  reason: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: radii.pill, backgroundColor: 'rgba(227,95,223,0.22)' },
  more: { marginTop: spacing.xs },
  actions: { flexDirection: 'row', gap: spacing.md, marginTop: spacing.lg },
  editing: {
    marginTop: spacing.md,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingVertical: spacing.xs,
    paddingLeft: spacing.md,
    paddingRight: spacing.xs,
    borderRadius: radii.card,
    backgroundColor: colors.fillChip,
  },
  ruleRow: { marginTop: spacing.md, minHeight: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: spacing.sm },
});
