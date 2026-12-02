import { useRef, useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, View, type TextInputInstance } from 'react-native';

import type { InternetRadioStation } from '@/api/types';
import { settle } from '@/features/library/settle';
import { AppText, GhostButton, GradientButton, TextField, colors, radii } from '@/ui';

import {
  NAME_MAX,
  RADIO_COPY,
  RadioWriteError,
  createStation,
  draftFrom,
  radioWriteErrorText,
  updateStation,
  validateDraft,
  type DraftErrors,
  type RadioApi,
  type StationDraft,
  type WriteResult,
} from './radio';

/** Mounted fresh for each open (keyed by the screen), so a draft never carries over from a previous edit. */
export function StationForm({
  original,
  api,
  onSaved,
  onUnconfirmed,
  onClose,
}: {
  original: InternetRadioStation | null;
  api: RadioApi | null;
  onSaved: (r: WriteResult, message: string) => void;
  /** The write may have reached the server without confirmation: refresh the list. */
  onUnconfirmed: () => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState<StationDraft>(() => draftFrom(original));
  const [errors, setErrors] = useState<DraftErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const streamRef = useRef<TextInputInstance>(null);
  const homeRef = useRef<TextInputInstance>(null);

  const edit = (key: keyof StationDraft) => (text: string) => {
    setDraft((d) => ({ ...d, [key]: text }));
    if (errors[key]) setErrors((e) => ({ ...e, [key]: undefined }));
  };

  const submit = async () => {
    if (busy) return;
    const v = validateDraft(draft);
    if (!v.ok) {
      setErrors(v.errors);
      return;
    }
    if (!api) {
      setFormError(RADIO_COPY.offline);
      return;
    }
    setErrors({});
    setFormError(null);
    setBusy(true);
    const r = await settle(() => (original ? updateStation(api, original, v.value) : createStation(api, v.value)));
    setBusy(false);
    if (r.ok) {
      onSaved(r.value, original ? 'Station saved' : 'Station added');
      return;
    }
    setFormError(radioWriteErrorText(r.error));
    if (r.error instanceof RadioWriteError && r.error.sent) onUnconfirmed();
  };

  return (
    <Modal visible transparent animationType="fade" onRequestClose={busy ? () => undefined : onClose} statusBarTranslucent navigationBarTranslucent>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.formRoot}>
        <Pressable accessibilityRole="button" accessibilityLabel="Cancel" style={styles.backdrop} onPress={busy ? undefined : onClose} />
        <View style={styles.formCard}>
          <ScrollView bounces={false} keyboardShouldPersistTaps="handled" contentContainerStyle={styles.formBody}>
            <AppText variant="sheetTitle" accessibilityRole="header">
              {original ? 'Edit station' : 'Add station'}
            </AppText>
            <TextField
              icon="radio"
              placeholder="Name"
              accessibilityLabel="Name"
              value={draft.name}
              onChangeText={edit('name')}
              error={errors.name}
              editable={!busy}
              autoFocus={!original}
              maxLength={NAME_MAX}
              returnKeyType="next"
              submitBehavior="submit"
              onSubmitEditing={() => streamRef.current?.focus()}
            />
            <TextField
              icon="server"
              inputRef={streamRef}
              placeholder="Stream address"
              accessibilityLabel="Stream address"
              value={draft.streamUrl}
              onChangeText={edit('streamUrl')}
              error={errors.streamUrl}
              hint={errors.streamUrl ? undefined : 'The direct audio stream, for example https://host/stream'}
              editable={!busy}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              textContentType="URL"
              returnKeyType="next"
              submitBehavior="submit"
              onSubmitEditing={() => homeRef.current?.focus()}
            />
            <TextField
              icon="globe"
              inputRef={homeRef}
              placeholder="Website (optional)"
              accessibilityLabel="Website, optional"
              value={draft.homepageUrl}
              onChangeText={edit('homepageUrl')}
              error={errors.homepageUrl}
              editable={!busy}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              textContentType="URL"
              returnKeyType="done"
              onSubmitEditing={() => void submit()}
            />
            {formError ? (
              <AppText variant="caption" color={colors.danger} accessibilityLiveRegion="polite">
                {formError}
              </AppText>
            ) : null}
            <View style={styles.formButtons}>
              <GhostButton label="Cancel" onPress={onClose} disabled={busy} style={styles.flex} />
              <GradientButton label={busy ? 'Saving…' : 'Save'} loading={busy} onPress={() => void submit()} style={styles.flex} />
            </View>
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  formRoot: { flex: 1, justifyContent: 'center', padding: 20 },
  backdrop: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: colors.backdrop },
  formCard: { backgroundColor: colors.sheet, borderRadius: radii.lg, maxHeight: '90%' },
  formBody: { padding: 20, gap: 14 },
  formButtons: { flexDirection: 'row', gap: 10, marginTop: 4 },
});
