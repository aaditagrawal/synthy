import { useThemedStyles } from '@/ui/theme';
// Queue screen dialogs: sleep timer and playback speed sheets, and the centered "Save as playlist"
// name prompt (centered so the keyboard never covers the field). All state shown is confirmed
// player/server state; the save result is reported honestly with a retry.

import { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import { player, sleepRemainingSec, usePlayerStore } from '@/player';
import { canEditQueue, useDevices } from '@/player/outputs';
import type { SleepTimerState } from '@/player/types';
import { haptics } from '@/ui/haptics';
import { Icon } from '@/ui/icons';
import { colors, spacing } from '@/ui/tokens';
import { fonts, typography } from '@/ui/typography';

import { confirmAction } from '../actions/confirm';
import { notify } from '../actions/notify';
import { OverlaySheet } from '../actions/OverlaySheet';
import { createPlaylistFrom } from '../actions/playlistWrites';
import { plural } from './format';
import { formatCountdown, formatRate, PLAYLIST_WRITE_CAP, SLEEP_PRESETS, sleepPresetLabel, SPEED_STEPS } from './queueOps';

/** Wall clock that ticks every `ms` only while `enabled` (keeps re-renders local to the caller). */
export function useQueueTicker(ms: number, enabled: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!enabled) return;
    const first = setTimeout(() => setNow(Date.now()), 0);
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => {
      clearTimeout(first);
      clearInterval(t);
    };
  }, [ms, enabled]);
  return now;
}

/** Live label for the sleep chip: "12:30", "End of song" or null when off. */
export function useSleepLabel(timer: SleepTimerState): string | null {
  const now = useQueueTicker(1_000, timer.endsAt != null);
  if (timer.endOfTrack) return 'End of song';
  const sec = sleepRemainingSec(timer, now);
  return sec == null ? null : formatCountdown(sec);
}

// ---------------------------------------------------------------------------------------------

export function QueueSleepSheet({ visible, onClose }: { visible: boolean; onClose(): void }) {
  const themedStyles = useThemedStyles(styles);
  const version = useDevices(s => s.outputVersion);
  const timer = usePlayerStore((s) => s.sleepTimer);
  const label = useSleepLabel(timer);
  const active = timer.endOfTrack || timer.endsAt != null;
  const set = (v: number | 'endOfTrack' | null) => {
    if (!canEditQueue(version)) return;
    haptics.selection();
    player.setSleepTimer(v);
    notify(v == null ? 'Sleep timer off' : v === 'endOfTrack' ? 'Playback stops after this song' : `Playback stops in ${sleepPresetLabel(v)}`);
    onClose();
  };
  return (
    <OverlaySheet visible={visible} onClose={onClose} sheetStyle={themedStyles.sheet} accessibilityLabel="Sleep timer">
      <View style={themedStyles.sheetBody}>
        <Text style={themedStyles.sheetTitle}>Sleep timer</Text>
        <Text style={themedStyles.sheetNote} accessibilityLiveRegion="polite">
          {timer.endOfTrack ? 'Playback stops when this song ends.' : label ? `Playback stops in ${label}.` : 'Off'}
        </Text>
        {SLEEP_PRESETS.map((m) => (
          <Pressable key={m} onPress={() => set(m)} style={({ pressed }) => [themedStyles.option, pressed && themedStyles.pressed]} accessibilityRole="button">
            <Text style={themedStyles.optionText}>{sleepPresetLabel(m)}</Text>
          </Pressable>
        ))}
        <Pressable
          onPress={() => set('endOfTrack')}
          style={({ pressed }) => [themedStyles.option, pressed && themedStyles.pressed]}
          accessibilityRole="button"
          accessibilityState={{ selected: timer.endOfTrack }}
        >
          <Text style={themedStyles.optionText}>End of this song</Text>
          {timer.endOfTrack ? <Icon name="check" size={18} color={colors.accent} /> : null}
        </Pressable>
        {active ? (
          <Pressable onPress={() => set(null)} style={({ pressed }) => [themedStyles.option, pressed && themedStyles.pressed]} accessibilityRole="button">
            <Text style={[themedStyles.optionText, themedStyles.optionDanger]}>Turn off timer</Text>
          </Pressable>
        ) : null}
      </View>
    </OverlaySheet>
  );
}

/**
 * Clear choices (W15/Q05): keep the current song and drop what follows, or empty the whole queue
 * (playback stops and the queue saved on Navidrome is cleared too), or just stop playback.
 */
export function QueueClearSheet({ visible, onClose, upcomingCount }: { visible: boolean; onClose(): void; upcomingCount: number }) {
  const themedStyles = useThemedStyles(styles);
  const version = useDevices(s => s.outputVersion);
  const hasQueue = usePlayerStore((s) => s.queue.length > 0);
  const run = async (kind: 'upcoming' | 'all' | 'stop') => {
    if (!canEditQueue(version)) return;
    const queue = usePlayerStore.getState().queue;
    haptics.selection();
    onClose();
    if (kind === 'stop') {
      player.stop();
      notify('Playback stopped');
      return;
    }
    const ok = await confirmAction(
      kind === 'upcoming'
        ? {
            title: 'Clear upcoming songs?',
            message: `${plural(upcomingCount, 'song')} will be removed from the queue. The current song keeps playing.`,
            confirm: 'Clear',
            destructive: true,
          }
        : {
            title: 'Clear the whole queue?',
            message: 'Playback stops and every song is removed, including the queue saved on Navidrome for your other devices.',
            confirm: 'Clear queue',
            destructive: true,
          },
    );
    if (!ok) return;
    if (!canEditQueue(version) || queue !== usePlayerStore.getState().queue) {
      notify('The queue changed. Nothing was cleared.');
      return;
    }
    if (kind === 'upcoming') {
      player.clearUpcoming();
      notify('Upcoming songs cleared');
    } else {
      player.clearQueue();
      notify('Queue cleared');
    }
  };
  return (
    <OverlaySheet visible={visible} onClose={onClose} sheetStyle={themedStyles.sheet} accessibilityLabel="Clear or stop">
      <View style={themedStyles.sheetBody}>
        <Text style={themedStyles.sheetTitle}>Queue</Text>
        <Pressable
          onPress={() => void run('upcoming')}
          disabled={upcomingCount === 0}
          style={({ pressed }) => [themedStyles.option, upcomingCount === 0 && themedStyles.optionDisabled, pressed && themedStyles.pressed]}
          accessibilityRole="button"
          accessibilityState={{ disabled: upcomingCount === 0 }}
        >
          <View style={themedStyles.optionTextCol}>
            <Text style={themedStyles.optionText}>Clear upcoming</Text>
            <Text style={themedStyles.optionHint}>Keeps the current song</Text>
          </View>
        </Pressable>
        <Pressable
          onPress={() => void run('stop')}
          disabled={!hasQueue}
          style={({ pressed }) => [themedStyles.option, !hasQueue && themedStyles.optionDisabled, pressed && themedStyles.pressed]}
          accessibilityRole="button"
        >
          <View style={themedStyles.optionTextCol}>
            <Text style={themedStyles.optionText}>Stop playback</Text>
            <Text style={themedStyles.optionHint}>Keeps the queue, back to the start of this song</Text>
          </View>
        </Pressable>
        <Pressable
          onPress={() => void run('all')}
          disabled={!hasQueue}
          style={({ pressed }) => [themedStyles.option, !hasQueue && themedStyles.optionDisabled, pressed && themedStyles.pressed]}
          accessibilityRole="button"
        >
          <View style={themedStyles.optionTextCol}>
            <Text style={[themedStyles.optionText, themedStyles.optionDanger]}>Clear queue</Text>
            <Text style={themedStyles.optionHint}>Stops playback and removes every song</Text>
          </View>
        </Pressable>
      </View>
    </OverlaySheet>
  );
}

export function QueueSpeedSheet({ visible, onClose }: { visible: boolean; onClose(): void }) {
  const themedStyles = useThemedStyles(styles);
  const version = useDevices(s => s.outputVersion);
  const rate = usePlayerStore((s) => s.rate);
  return (
    <OverlaySheet visible={visible} onClose={onClose} sheetStyle={themedStyles.sheet} accessibilityLabel="Playback speed">
      <View style={themedStyles.sheetBody}>
        <View style={themedStyles.titleRow}>
          <Text style={themedStyles.sheetTitle}>Playback speed</Text>
          <Text style={themedStyles.titleValue}>{formatRate(rate)}</Text>
        </View>
        <View style={themedStyles.speedGrid}>
          {SPEED_STEPS.map((r) => {
            const on = Math.abs(rate - r) < 0.001;
            return (
              <Pressable
                key={r}
                onPress={() => {
                  if (!canEditQueue(version)) return;
                  haptics.selection();
                  player.setRate(r);
                }}
                style={({ pressed }) => [themedStyles.speed, on && themedStyles.speedOn, pressed && themedStyles.pressed]}
                accessibilityRole="button"
                accessibilityLabel={`${formatRate(r)} speed`}
                accessibilityState={{ selected: on }}
              >
                <Text style={themedStyles.speedText}>{formatRate(r)}</Text>
              </Pressable>
            );
          })}
        </View>
        <Text style={themedStyles.sheetNote}>Applies to every song until you change it.</Text>
      </View>
    </OverlaySheet>
  );
}

// ---------------------------------------------------------------------------------------------

export interface SaveQueueDialogProps {
  visible: boolean;
  onClose(): void;
  /** Whole queue from its head, in traversal order (prior-art a.13.8). */
  songIds: string[];
  defaultName: string;
}

export function SaveQueueDialog({ visible, onClose, songIds, defaultName }: SaveQueueDialogProps) {
  const [saving, setSaving] = useState(false);
  const close = () => {
    if (!saving) onClose();
  };
  return (
    <Modal visible={visible} transparent animationType="fade" statusBarTranslucent navigationBarTranslucent onRequestClose={close}>
      {/* Mounted per opening so the name and error start fresh every time. */}
      {visible ? <SaveQueueForm songIds={songIds} defaultName={defaultName} saving={saving} setSaving={setSaving} onClose={onClose} close={close} /> : null}
    </Modal>
  );
}

function SaveQueueForm({
  songIds,
  defaultName,
  saving,
  setSaving,
  onClose,
  close,
}: {
  songIds: string[];
  defaultName: string;
  saving: boolean;
  setSaving(v: boolean): void;
  onClose(): void;
  close(): void;
}) {
  const themedStyles = useThemedStyles(styles);
  const [name, setName] = useState(defaultName);
  const [error, setError] = useState<string | null>(null);
  const version = useDevices(s => s.outputVersion);

  const tooMany = songIds.length > PLAYLIST_WRITE_CAP;
  const blocked = saving || tooMany || !name.trim() || songIds.length === 0;

  const save = async () => {
    if (blocked || !canEditQueue(version)) return;
    setSaving(true);
    setError(null);
    const res = await createPlaylistFrom(name, songIds);
    setSaving(false);
    if (res.ok) {
      haptics.success();
      notify(res.message, 'success');
      onClose();
    } else {
      setError(res.message);
    }
  };

  return (
    <KeyboardAvoidingView behavior="padding" style={themedStyles.dialogRoot}>
      <Pressable style={StyleSheet.absoluteFill} onPress={close} accessibilityRole="button" accessibilityLabel="Cancel" />
      <View style={themedStyles.dialog} accessibilityViewIsModal>
        <Text style={themedStyles.sheetTitle}>Save queue as playlist</Text>
        <Text style={themedStyles.dialogNote}>
          {tooMany
            ? `Playlists are limited to ${PLAYLIST_WRITE_CAP.toLocaleString('en-US')} songs. This queue has ${songIds.length.toLocaleString('en-US')}.`
            : `Saves all ${plural(songIds.length, 'song')} in queue order to your Navidrome account.`}
        </Text>
        <TextInput
          value={name}
          onChangeText={setName}
          style={themedStyles.input}
          placeholder="Playlist name"
          placeholderTextColor={colors.textDisabled}
          maxLength={200}
          autoFocus
          selectTextOnFocus
          editable={!saving}
          returnKeyType="done"
          onSubmitEditing={() => void save()}
          accessibilityLabel="Playlist name"
        />
        {error ? (
          <Text style={themedStyles.error} accessibilityLiveRegion="polite">
            {error}
          </Text>
        ) : null}
        <View style={themedStyles.dialogButtons}>
          <Pressable onPress={close} disabled={saving} style={({ pressed }) => [themedStyles.secondary, pressed && themedStyles.pressed]} accessibilityRole="button">
            <Text style={themedStyles.secondaryText}>Cancel</Text>
          </Pressable>
          <Pressable
            onPress={() => void save()}
            disabled={blocked}
            style={({ pressed }) => [themedStyles.primary, blocked && themedStyles.primaryDisabled, pressed && themedStyles.pressed]}
            accessibilityRole="button"
            accessibilityState={{ disabled: blocked, busy: saving }}
          >
            {saving ? <ActivityIndicator color={colors.text} /> : <Text style={themedStyles.primaryText}>{error ? 'Try again' : 'Save'}</Text>}
          </Pressable>
        </View>
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  pressed: { opacity: 0.7 },
  sheet: { backgroundColor: colors.sheet },
  sheetBody: { paddingHorizontal: spacing.margin, paddingBottom: spacing.md },
  titleRow: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between' },
  sheetTitle: { fontFamily: fonts.semibold, fontSize: 17, color: colors.text, marginBottom: 4 },
  titleValue: { fontFamily: fonts.semibold, fontSize: 15, color: colors.accent },
  sheetNote: { ...typography.caption, marginTop: 4, marginBottom: 8 },
  option: { minHeight: 50, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  optionText: { fontFamily: fonts.medium, fontSize: 15, color: colors.text },
  optionDanger: { color: colors.danger },
  optionDisabled: { opacity: 0.4 },
  optionTextCol: { flex: 1, paddingVertical: 8 },
  optionHint: { ...typography.caption, marginTop: 2 },
  speedGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 12 },
  speed: { width: 72, height: 42, borderRadius: 21, backgroundColor: colors.fillChip, alignItems: 'center', justifyContent: 'center' },
  speedOn: { backgroundColor: colors.accent },
  speedText: { fontFamily: fonts.semibold, fontSize: 14, color: colors.text },
  dialogRoot: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 24, backgroundColor: 'rgba(0,0,0,0.6)' },
  dialog: { alignSelf: 'stretch', maxWidth: 420, borderRadius: 24, backgroundColor: colors.sheet, padding: spacing.xl },
  dialogNote: { ...typography.caption, marginTop: 4 },
  input: {
    height: 48,
    borderRadius: 24,
    backgroundColor: colors.fillField,
    paddingHorizontal: 18,
    fontFamily: fonts.regular,
    fontSize: 15,
    color: colors.text,
    marginTop: 14,
  },
  error: { fontFamily: fonts.regular, fontSize: 13, lineHeight: 18, color: colors.danger, marginTop: 10 },
  dialogButtons: { flexDirection: 'row', gap: 12, marginTop: 18 },
  secondary: { flex: 1, height: 46, borderRadius: 23, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.fillChip },
  secondaryText: { fontFamily: fonts.semibold, fontSize: 15, color: colors.text },
  primary: { flex: 1, height: 46, borderRadius: 23, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.magenta },
  primaryDisabled: { opacity: 0.45 },
  primaryText: { fontFamily: fonts.semibold, fontSize: 15, color: colors.text },
});
