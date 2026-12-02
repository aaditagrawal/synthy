// Small centered text prompt (rename playlist, playlist description). Keeps the typed value on
// failure; the caller shows the error and decides when to close.

import { useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, StyleSheet, TextInput, View } from 'react-native';

import { C, GhostButton, GradientButton, Txt } from '@/features/library/kit';
import { colors, radii } from '@/ui/tokens';
import { typography } from '@/ui/typography';

export function PromptModal({
  visible,
  title,
  initial,
  confirmLabel,
  busy,
  error,
  onSubmit,
  onClose,
  placeholder = 'Playlist name',
  multiline = false,
  allowEmpty = false,
  maxLength = 200,
}: {
  visible: boolean;
  title: string;
  initial: string;
  confirmLabel: string;
  busy?: boolean;
  error?: string | null;
  onSubmit: (value: string) => void;
  onClose: () => void;
  placeholder?: string;
  /** Several lines (descriptions); Return inserts a line break instead of submitting. */
  multiline?: boolean;
  /** An empty value is a valid answer (clears a description). */
  allowEmpty?: boolean;
  maxLength?: number;
}) {
  const [value, setValue] = useState(initial);
  // Start from the current name each time the prompt opens (state adjusted during render).
  const [shown, setShown] = useState(visible);
  if (visible !== shown) {
    setShown(visible);
    if (visible) setValue(initial);
  }
  const trimmed = value.trim();
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.root}>
        <Pressable accessibilityRole="button" accessibilityLabel="Cancel" style={styles.backdrop} onPress={busy ? undefined : onClose} />
        <View style={styles.card}>
          <Txt variant="sheetTitle">{title}</Txt>
          <TextInput
            value={value}
            onChangeText={setValue}
            autoFocus
            editable={!busy}
            selectTextOnFocus
            returnKeyType={multiline ? 'default' : 'done'}
            multiline={multiline}
            onSubmitEditing={multiline ? undefined : () => (trimmed || allowEmpty) && !busy && onSubmit(trimmed)}
            style={[styles.input, multiline ? styles.multiline : null]}
            placeholder={placeholder}
            placeholderTextColor={C.placeholder}
            maxLength={maxLength}
            accessibilityLabel={title}
          />
          {error ? (
            <Txt variant="caption" color={C.danger}>
              {error}
            </Txt>
          ) : null}
          <View style={styles.buttons}>
            <GhostButton label="Cancel" onPress={onClose} disabled={busy} style={{ flex: 1 }} />
            <GradientButton
              label={busy ? 'Saving…' : confirmLabel}
              onPress={() => onSubmit(trimmed)}
              disabled={busy || (!trimmed && !allowEmpty) || trimmed === initial.trim()}
              style={{ flex: 1 }}
            />
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, justifyContent: 'center', padding: 24 },
  backdrop: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: colors.backdrop },
  card: { backgroundColor: colors.sheet, borderRadius: radii.lg, padding: 20, gap: 14 },
  input: {
    height: 48,
    borderRadius: 12,
    backgroundColor: colors.fillField,
    paddingHorizontal: 14,
    ...typography.field,
    lineHeight: undefined,
  },
  multiline: { height: 120, paddingTop: 12, textAlignVertical: 'top' },
  buttons: { flexDirection: 'row', gap: 10 },
});
