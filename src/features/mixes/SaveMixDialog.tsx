// Centered "Save as playlist" dialog for a prepared mix. The write itself is the checked
// createPlaylistFrom (features/actions); this only collects the name and shows the outcome.

import { memo, useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, StyleSheet, View } from 'react-native';

import { AppText, colors, GhostButton, GradientButton, radii, spacing, TextField } from '@/ui';

export interface SaveMixDialogProps {
  visible: boolean;
  defaultName: string;
  songCount: number;
  saving: boolean;
  error: string | null;
  onCancel(): void;
  onSave(name: string): void;
}

function SaveMixDialogImpl({ visible, defaultName, songCount, saving, error, onCancel, onSave }: SaveMixDialogProps) {
  // Mounted per save (MixesScreen renders it only while a save is open), so the name starts fresh.
  const [name, setName] = useState(defaultName);
  const trimmed = name.trim();
  const submit = () => {
    if (trimmed && !saving) onSave(trimmed);
  };
  return (
    <Modal visible={visible} transparent animationType="fade" statusBarTranslucent navigationBarTranslucent onRequestClose={saving ? undefined : onCancel}>
      <KeyboardAvoidingView style={styles.root} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <Pressable style={StyleSheet.absoluteFill} onPress={saving ? undefined : onCancel} accessibilityLabel="Close" accessibilityRole="button" />
        <View style={styles.card} accessibilityViewIsModal>
          <AppText variant="sheetTitle" accessibilityRole="header">
            Save as playlist
          </AppText>
          <AppText variant="caption" style={styles.sub}>
            {songCount === 1 ? '1 song, in this order.' : `${songCount.toLocaleString('en-US')} songs, in this order.`}
          </AppText>
          <TextField
            value={name}
            onChangeText={setName}
            placeholder="Playlist name"
            autoFocus
            maxLength={120}
            returnKeyType="done"
            onSubmitEditing={submit}
            editable={!saving}
            error={error}
            accessibilityLabel="Playlist name"
            style={styles.field}
          />
          <View style={styles.actions}>
            <GhostButton label="Cancel" onPress={onCancel} disabled={saving} style={styles.flex} />
            <GradientButton label="Save" onPress={submit} loading={saving} disabled={!trimmed || saving} style={styles.flex} />
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

export const SaveMixDialog = memo(SaveMixDialogImpl);

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.backdrop, justifyContent: 'center', paddingHorizontal: spacing.xxl },
  card: { borderRadius: radii.sheet, backgroundColor: colors.sheet, padding: spacing.xl, gap: spacing.sm },
  sub: { marginBottom: spacing.sm },
  field: { marginTop: spacing.xs },
  actions: { flexDirection: 'row', gap: spacing.md, marginTop: spacing.md },
  flex: { flex: 1 },
});
