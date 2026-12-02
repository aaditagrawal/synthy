import { useThemedStyles } from '@/ui/theme';
// Saved mix rules (parity W20): each card shows the recipe in plain words (rule, filters, order,
// limit) with Start, Edit, Rename and Delete. Start is the only action that evaluates a rule; the
// resulting queue is a fixed snapshot. Saving the songs as a playlist stays a separate action.
// The cards are rows of the Mixes FlashList (PERF-09): memoized, with stable callbacks.

import { memo, useCallback, useState, type ReactElement } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Modal, Platform, Pressable, StyleSheet, View } from 'react-native';

import { confirmAction } from '@/features/actions/confirm';
import { notify } from '@/features/actions/notify';
import { describeRule, type MixRule } from '@/mixes';
import { AppText, Chip, colors, GhostButton, GradientButton, Icon, IconButton, palette, radii, spacing, TextField } from '@/ui';

import { checkRuleName, editableHere, RULE_NAME_MAX } from './savedRules';
import type { RuleWrite, SavedRules } from './useMixes';

function safeDescription(rule: MixRule): string {
  try {
    return describeRule(rule);
  } catch {
    return 'This saved mix could not be read.';
  }
}

export interface RuleNameDialogProps {
  title: string;
  initialName: string;
  confirmLabel: string;
  taken: readonly { id: string; name: string }[];
  editingId?: string | null;
  onCancel(): void;
  /** Resolves with the write result; the dialog closes only after a confirmed save. */
  onSubmit(name: string): Promise<RuleWrite>;
}

/** Name prompt for saving or renaming a rule (mounted per use, so it starts fresh). */
export function RuleNameDialog({ title, initialName, confirmLabel, taken, editingId, onCancel, onSubmit }: RuleNameDialogProps) {
  const themedStyles = useThemedStyles(styles);
  const [name, setName] = useState(initialName);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const submit = async () => {
    if (saving) return;
    const check = checkRuleName(name, taken, editingId);
    if (!check.ok) {
      setError(check.message);
      return;
    }
    setSaving(true);
    const res = await onSubmit(check.name);
    setSaving(false);
    if (!res.ok) setError(res.message);
  };
  return (
    <Modal visible transparent animationType="fade" statusBarTranslucent navigationBarTranslucent onRequestClose={saving ? undefined : onCancel}>
      <KeyboardAvoidingView style={themedStyles.root} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <Pressable style={StyleSheet.absoluteFill} onPress={saving ? undefined : onCancel} accessibilityLabel="Close" accessibilityRole="button" />
        <View style={themedStyles.card} accessibilityViewIsModal>
          <AppText variant="sheetTitle" accessibilityRole="header">
            {title}
          </AppText>
          <AppText variant="caption" style={themedStyles.sub}>
            Saves the rules, not the songs. Each Start picks songs again.
          </AppText>
          <TextField
            value={name}
            onChangeText={(v) => {
              setName(v);
              setError(null);
            }}
            placeholder="Mix name"
            autoFocus
            maxLength={RULE_NAME_MAX}
            returnKeyType="done"
            onSubmitEditing={() => void submit()}
            editable={!saving}
            error={error}
            accessibilityLabel="Mix name"
            style={themedStyles.field}
          />
          <View style={themedStyles.actions}>
            <GhostButton label="Cancel" onPress={onCancel} disabled={saving} style={themedStyles.flex} />
            <GradientButton label={confirmLabel} onPress={() => void submit()} loading={saving} disabled={!name.trim() || saving} style={themedStyles.flex} />
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

export interface RuleCardProps {
  rule: MixRule;
  starting: boolean;
  busy: boolean;
  editing: boolean;
  notice: string | null;
  onStart(rule: MixRule): void;
  onEdit(rule: MixRule): void;
  onRename(rule: MixRule): void;
  onDelete(rule: MixRule): void;
  onDismiss(): void;
}

export const RuleCard = memo(function RuleCard({ rule, starting, busy, editing, notice, onStart, onEdit, onRename, onDelete, onDismiss }: RuleCardProps) {
  const themedStyles = useThemedStyles(styles);
  const description = safeDescription(rule);
  return (
    <View style={[themedStyles.rule, editing && themedStyles.ruleEditing]}>
      <View style={themedStyles.ruleHead}>
        <View style={themedStyles.flex}>
          <AppText variant="rowTitle" numberOfLines={2}>
            {rule.name}
          </AppText>
          <AppText variant="caption" color={colors.textSecondary} style={themedStyles.ruleDesc}>
            {description}
          </AppText>
        </View>
        <Pressable
          onPress={() => onStart(rule)}
          disabled={busy}
          style={({ pressed }) => [themedStyles.start, pressed && themedStyles.pressed, busy && !starting && themedStyles.dim]}
          accessibilityRole="button"
          accessibilityLabel={`Start ${rule.name}`}
          accessibilityHint="Picks songs with these rules now and plays them"
          accessibilityState={{ busy: starting, disabled: busy }}
          hitSlop={4}
        >
          {starting ? <ActivityIndicator color={colors.text} /> : <Icon name="play" size={20} color={colors.text} filled />}
        </Pressable>
      </View>
      <View style={themedStyles.ruleActions}>
        <Chip label={editing ? 'Editing below' : 'Edit'} icon="sliders" active={editing} accessibilityRole="button" onPress={() => onEdit(rule)} disabled={!editableHere(rule) && !editing} />
        <Chip label="Rename" icon="edit" accessibilityRole="button" onPress={() => onRename(rule)} />
        <Chip label="Delete" icon="trash" accessibilityRole="button" onPress={() => onDelete(rule)} />
      </View>
      {!editableHere(rule) ? (
        <AppText variant="captionSmall" color={colors.textTertiary} style={themedStyles.ruleNote}>
          Uses several genres or decades, which the Tune panel cannot edit. Start still uses all of them.
        </AppText>
      ) : null}
      {notice ? (
        <View style={themedStyles.notice} accessibilityLiveRegion="polite">
          <AppText variant="caption" color={colors.textSecondary} style={themedStyles.flex}>
            {notice}
          </AppText>
          <IconButton icon="close" accessibilityLabel="Dismiss" variant="plain" size={44} iconSize={16} onPress={onDismiss} />
        </View>
      ) : null}
    </View>
  );
});

/** "Saved mixes" title row; with a read error and nothing cached, the honest failure and Retry. */
export function SavedMixesTitle({ saved }: { saved: Pick<SavedRules, 'status' | 'rules' | 'reload'> }) {
  const themedStyles = useThemedStyles(styles);
  return (
    <View style={themedStyles.section}>
      <AppText variant="sectionTitle" accessibilityRole="header" style={themedStyles.title}>
        Saved mixes
      </AppText>
      {saved.status === 'error' && saved.rules.length === 0 ? (
        <View style={themedStyles.notice}>
          <AppText variant="caption" color={colors.textSecondary} style={themedStyles.flex}>
            Your saved mixes could not be read on this device.
          </AppText>
          <Chip label="Retry" icon="refresh" accessibilityRole="button" onPress={saved.reload} />
        </View>
      ) : null}
    </View>
  );
}

export interface RuleEditor {
  rename(rule: MixRule): void;
  remove(rule: MixRule): void;
  /** The rename dialog while one is open. */
  dialog: ReactElement | null;
}

/** Rename (dialog) and Delete (confirmation) for saved rules, with stable callbacks for the rows. */
export function useRuleEditor(saved: SavedRules, editingId: string | null, onEditingChanged: (rule: { id: string; name: string } | null) => void): RuleEditor {
  const [renaming, setRenaming] = useState<MixRule | null>(null);
  const { remove: removeRule, rename: renameRule } = saved;

  const remove = useCallback(
    (rule: MixRule) => {
      void (async () => {
        const ok = await confirmAction({
          title: `Delete “${rule.name}”?`,
          message: 'Only the saved rules are deleted. Songs and playlists stay as they are.',
          confirm: 'Delete',
          cancel: 'Keep',
          destructive: true,
        });
        if (!ok) return;
        const res = await removeRule(rule.id);
        notify(res.message, res.ok ? 'success' : 'error');
        if (res.ok && rule.id === editingId) onEditingChanged(null);
      })();
    },
    [editingId, onEditingChanged, removeRule],
  );

  const dialog = renaming ? (
    <RuleNameDialog
      title="Rename saved mix"
      initialName={renaming.name}
      confirmLabel="Rename"
      taken={saved.rules}
      editingId={renaming.id}
      onCancel={() => setRenaming(null)}
      onSubmit={async (name) => {
        const res = await renameRule(renaming.id, name);
        if (res.ok) {
          notify(`Renamed to “${res.rule.name}”`, 'success');
          if (res.rule.id === editingId) onEditingChanged({ id: res.rule.id, name: res.rule.name });
          setRenaming(null);
        }
        return res;
      }}
    />
  ) : null;

  return { rename: setRenaming, remove, dialog };
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  pressed: { opacity: 0.7 },
  dim: { opacity: 0.4 },
  section: { marginTop: spacing.xl },
  title: { marginBottom: spacing.md },
  rule: {
    padding: spacing.lg,
    borderRadius: radii.card,
    backgroundColor: colors.fillSubtle,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.hairline,
    marginBottom: spacing.md,
  },
  ruleEditing: { borderColor: palette.pink },
  ruleHead: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.md },
  ruleDesc: { marginTop: spacing.xs },
  start: { width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center', backgroundColor: palette.pink },
  ruleActions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.md },
  ruleNote: { marginTop: spacing.sm },
  notice: {
    marginTop: spacing.md,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingVertical: spacing.xs,
    paddingLeft: spacing.md,
    borderRadius: radii.card,
    backgroundColor: colors.fillSubtle,
  },
  root: { flex: 1, backgroundColor: colors.backdrop, justifyContent: 'center', paddingHorizontal: spacing.xxl },
  card: { borderRadius: radii.sheet, backgroundColor: colors.sheet, padding: spacing.xl, gap: spacing.sm },
  sub: { marginBottom: spacing.sm },
  field: { marginTop: spacing.xs },
  actions: { flexDirection: 'row', gap: spacing.md, marginTop: spacing.md },
});
