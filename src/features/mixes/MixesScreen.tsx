// Mixes screen (/mixes, /mixes?seed=<songId> for "Mix from this song"): gradient preset tiles that
// generate a mix from the local catalog and play it in order, saved mix rules (W20: Start, Edit,
// Rename, Delete) and the Tune mix panel.
// The page is one FlashList (PERF-09): status notices, the bounded preset sections and the tuner are
// typed rows, and saved rules are keyed, memoized rows, so a long rule collection never mounts at once.

import { FlashList, type FlashListRef } from '@shopify/flash-list';
import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';

import { notify } from '@/features/actions/notify';
import { type MixPreset, type MixRule } from '@/mixes';
import { useCurrentSong } from '@/player';
import { useSettings } from '@/state/settings';
import { AppText, Chip, colors, IconButton, PageHeader, palette, radii, Screen, spacing, useBottomInset } from '@/ui';

import { MixTile } from './MixTile';
import { RuleCard, RuleNameDialog, SavedMixesTitle, useRuleEditor } from './SavedMixes';
import { SaveMixDialog } from './SaveMixDialog';
import { TunePanel } from './TunePanel';
import { useCatalogFacets, useMixCatalog, usePresetPlayer, usePresets, useSavedRules, useTuner } from './useMixes';
import { presetLocked, presetSections, type PresetSection } from './view';

const GRID_GAP = spacing.cardGap;
const CORE_TILE_HEIGHT = 136;
const ROW_TILE = { width: 148, height: 96 } as const;

type Row =
  | { kind: 'loading' }
  | { kind: 'notice'; key: string; text: string; retry?: () => void }
  | { kind: 'scope'; text: string }
  | { kind: 'section'; section: PresetSection }
  | { kind: 'tune' }
  | { kind: 'savedTitle' }
  | { kind: 'rule'; rule: MixRule };

function rowKey(r: Row): string {
  switch (r.kind) {
    case 'notice':
      return `notice:${r.key}`;
    case 'section':
      return `section:${r.section.key}`;
    case 'rule':
      return `rule:${r.rule.id}`;
    default:
      return r.kind;
  }
}

function Header() {
  const back = () => (router.canGoBack() ? router.back() : router.replace('/'));
  // Shared pushed-page header (SC-7): left-aligned 28 pt title after the back chevron, as on Settings and Library.
  return <PageHeader title="Mixes" onBack={back} />;
}

function Notice({ text, onRetry, onDismiss }: { text: string; onRetry?: () => void; onDismiss?: () => void }) {
  return (
    <View style={styles.notice} accessibilityLiveRegion="polite">
      <AppText variant="caption" color={colors.textSecondary} style={styles.flex}>
        {text}
      </AppText>
      {onRetry ? <Chip label="Retry" icon="refresh" onPress={onRetry} /> : null}
      {onDismiss ? <IconButton icon="close" accessibilityLabel="Dismiss" variant="plain" size={32} iconSize={16} onPress={onDismiss} /> : null}
    </View>
  );
}

export default function MixesScreen() {
  const params = useLocalSearchParams<{ seed?: string | string[] }>();
  const seedParam = (Array.isArray(params.seed) ? params.seed[0] : params.seed) || null;
  const personalized = useSettings((s) => s.personalizedMixes);
  const current = useCurrentSong();
  const { width } = useWindowDimensions();
  const bottomPad = useBottomInset('chrome');

  const catalog = useMixCatalog();
  const presets = usePresets(catalog.input);
  const facets = useCatalogFacets(catalog.input);
  const presetPlayer = usePresetPlayer(catalog.input);
  const tuner = useTuner(catalog.input, catalog.byId, seedParam);
  const saved = useSavedRules();
  const editor = useRuleEditor(saved, tuner.editing?.id ?? null, tuner.setEditing);

  const [save, setSave] = useState<{ name: string; count: number; error: string | null } | null>(null);
  const [naming, setNaming] = useState(false);
  const [ruleSaving, setRuleSaving] = useState(false);
  const list = useRef<FlashListRef<Row>>(null);
  const { start: startRule } = saved;
  const onStart = useCallback((rule: MixRule) => void startRule(rule), [startRule]);

  const updateRule = useCallback(async () => {
    const editing = tuner.editing;
    if (!editing || ruleSaving) return;
    setRuleSaving(true);
    const res = await saved.save(editing.name, tuner.state.options, editing.id);
    setRuleSaving(false);
    if (res.ok) notify(`Updated “${res.rule.name}”`, 'success');
    else notify(res.message, 'error');
  }, [ruleSaving, saved, tuner]);

  const openSave = useCallback(() => {
    const r = tuner.prepareSave();
    if (!r.ok) {
      notify(r.message, 'error');
      return;
    }
    setSave({ name: r.name, count: r.count, error: null });
  }, [tuner]);

  const confirmSave = useCallback(
    async (name: string) => {
      const r = await tuner.save(name);
      if (r.ok) {
        setSave(null);
        notify(r.message, 'success');
      } else {
        setSave((s) => (s ? { ...s, error: r.message } : s));
      }
    },
    [tuner],
  );

  const tileWidth = Math.floor((width - spacing.margin * 2 - GRID_GAP) / 2);
  const ready = catalog.status === 'ready' && !!catalog.input;
  const empty = ready && !!catalog.emptyMessage;
  const msg = presetPlayer.message;

  // Rows: notices → (seeded: tuner) → presets → saved rules → (unseeded: tuner). "Mix from this song"
  // opens with the tuner first (b.9: expanded and in view).
  const rows: Row[] = [];
  if (catalog.status === 'loading' && !catalog.input) rows.push({ kind: 'loading' });
  if (catalog.status === 'error' && !catalog.input) {
    rows.push({ kind: 'notice', key: 'catalog', text: 'Your library could not be read on this device.', retry: catalog.reload });
  }
  if (catalog.scope) rows.push({ kind: 'scope', text: catalog.scope });
  if (empty && catalog.emptyMessage) rows.push({ kind: 'notice', key: 'empty', text: catalog.emptyMessage });
  const canMix = ready && !empty;
  if (canMix && seedParam) rows.push({ kind: 'tune' });
  if (canMix) for (const section of presetSections(presets)) rows.push({ kind: 'section', section });
  if (canMix && (saved.rules.length > 0 || saved.status === 'error')) {
    rows.push({ kind: 'savedTitle' });
    for (const rule of saved.rules) rows.push({ kind: 'rule', rule });
  }
  if (canMix && !seedParam) rows.push({ kind: 'tune' });
  const tuneIndex = rows.findIndex((r) => r.kind === 'tune');

  const { load } = tuner;
  const editRule = useCallback(
    (rule: MixRule) => {
      load(rule);
      // The panel sits below the presets; bring its top into view so the loaded options are visible.
      if (tuneIndex >= 0) requestAnimationFrame(() => void list.current?.scrollToIndex({ index: tuneIndex, animated: true, viewOffset: -spacing.md }));
    },
    [load, tuneIndex],
  );

  const renderSection = (section: PresetSection, first: boolean) => {
    const tiles = section.presets.map((p: MixPreset) => (
      <MixTile
        key={p.id}
        preset={p}
        width={section.key === 'core' ? tileWidth : ROW_TILE.width}
        height={section.key === 'core' ? CORE_TILE_HEIGHT : ROW_TILE.height}
        showSubtitle={section.key === 'core'}
        busy={presetPlayer.busyId === p.id}
        locked={presetLocked(p, personalized)}
        onPress={presetPlayer.play}
      />
    ));
    const notice = msg && section.presets.some((p) => p.id === msg.presetId) ? msg.text : null;
    return (
      <View style={first ? null : styles.section}>
        <AppText variant="sectionTitle" accessibilityRole="header" style={styles.sectionTitle}>
          {section.title}
        </AppText>
        {section.key === 'core' ? (
          <View style={styles.grid}>{tiles}</View>
        ) : (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.rowScroll} contentContainerStyle={styles.rowContent}>
            {tiles}
          </ScrollView>
        )}
        {notice ? <Notice text={notice} onDismiss={presetPlayer.dismiss} /> : null}
      </View>
    );
  };

  const renderItem = ({ item, index }: { item: Row; index: number }) => {
    switch (item.kind) {
      case 'loading':
        return (
          <View style={styles.loading} accessibilityLiveRegion="polite">
            <ActivityIndicator color={palette.pink} />
            <AppText variant="caption">Reading your library…</AppText>
          </View>
        );
      case 'notice':
        return <Notice text={item.text} onRetry={item.retry} />;
      case 'scope':
        return (
          <AppText variant="caption" color={colors.textTertiary} accessibilityLiveRegion="polite">
            {item.text}
          </AppText>
        );
      case 'section':
        return renderSection(item.section, index === 0);
      case 'tune':
        return (
          <TunePanel
            tuner={tuner}
            facets={facets}
            personalized={personalized}
            currentSongId={current?.id ?? null}
            currentSongTitle={current?.title ?? null}
            onSave={openSave}
            onSaveRule={() => setNaming(true)}
            onUpdateRule={() => void updateRule()}
            ruleSaving={ruleSaving}
          />
        );
      case 'savedTitle':
        return <SavedMixesTitle saved={saved} />;
      case 'rule':
        return (
          <RuleCard
            rule={item.rule}
            starting={saved.startingId === item.rule.id}
            busy={saved.startingId !== null}
            editing={item.rule.id === tuner.editing?.id}
            notice={saved.message?.ruleId === item.rule.id ? saved.message.text : null}
            onStart={onStart}
            onEdit={editRule}
            onRename={editor.rename}
            onDelete={editor.remove}
            onDismiss={saved.dismiss}
          />
        );
    }
  };

  return (
    <Screen glow="soft" header={<Header />} bottom="chrome" scroll={false} padded={false}>
      <FlashList
        ref={list}
        data={rows}
        renderItem={renderItem}
        keyExtractor={rowKey}
        getItemType={(r) => r.kind}
        // The tuner, preset busy state and rule notices live outside `rows`; re-render visible cells
        // when they change (memoized rule cards skip unchanged props).
        extraData={[tuner, presetPlayer.busyId, msg, saved, ruleSaving, tileWidth, current?.id]}
        contentContainerStyle={{ paddingHorizontal: spacing.margin, paddingBottom: bottomPad }}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
      />
      {save ? (
        <SaveMixDialog
          visible
          defaultName={save.name}
          songCount={save.count}
          saving={tuner.saving}
          error={save.error}
          onCancel={() => setSave(null)}
          onSave={(name) => void confirmSave(name)}
        />
      ) : null}
      {naming ? (
        <RuleNameDialog
          title="Save mix settings"
          initialName={tuner.editing ? '' : tuner.prepareName()}
          confirmLabel="Save"
          taken={saved.rules}
          onCancel={() => setNaming(false)}
          onSubmit={async (name) => {
            setRuleSaving(true);
            const res = await saved.save(name, tuner.state.options);
            setRuleSaving(false);
            if (res.ok) {
              setNaming(false);
              tuner.setEditing({ id: res.rule.id, name: res.rule.name });
              notify(`Saved “${res.rule.name}”`, 'success');
            }
            return res;
          }}
        />
      ) : null}
      {editor.dialog}
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  loading: { alignItems: 'center', gap: spacing.sm, paddingVertical: spacing.xxxl },
  notice: {
    marginTop: spacing.md,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.md,
    borderRadius: radii.card,
    backgroundColor: colors.fillSubtle,
  },
  section: { marginTop: spacing.sectionGap },
  sectionTitle: { marginBottom: spacing.sectionContent },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: GRID_GAP },
  rowScroll: { marginHorizontal: -spacing.margin },
  rowContent: { gap: GRID_GAP, paddingHorizontal: spacing.margin },
});
