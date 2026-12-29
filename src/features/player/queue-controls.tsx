import { Pressable, StyleSheet, Text, View } from 'react-native';

import { player, usePlayerStore } from '@/player';
import { canEditQueue, useDevices } from '@/player/outputs';
import { useSettings } from '@/state/settings';
import { haptics } from '@/ui/haptics';
import { Icon, type IconName } from '@/ui/icons';
import { useThemedStyles } from '@/ui/theme';
import { colors, metrics, radii, spacing } from '@/ui/tokens';
import { fonts } from '@/ui/typography';

import { QUEUE_PAD_X } from './QueueDragRow';
import { useSleepLabel } from './QueueSheets';
import { formatRate, repeatLabel } from './queueOps';

function ControlChip({ icon, label, active, onPress, a11y }: { icon: IconName; label: string; active?: boolean; onPress(): void; a11y?: string }) {
  const themedStyles = useThemedStyles(styles);
  const version = useDevices(s => s.outputVersion);
  return (
    <Pressable
      onPress={() => {
        if (!canEditQueue(version)) return;
        haptics.selection();
        onPress();
      }}
      style={({ pressed }) => [themedStyles.chip, active && themedStyles.chipOn, pressed && themedStyles.pressed]}
      accessibilityRole="button"
      accessibilityLabel={a11y ?? label}
      accessibilityState={active != null ? { selected: active } : undefined}
    >
      <Icon name={icon} size={16} color={active ? colors.text : colors.textSecondary} />
      <Text style={[themedStyles.chipText, active && themedStyles.chipTextOn]} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
}

/** Own component so the 1 s countdown re-renders only this chip. */
function SleepChip({ onPress }: { onPress(): void }) {
  const timer = usePlayerStore((s) => s.sleepTimer);
  const label = useSleepLabel(timer);
  return (
    <ControlChip
      icon="sleep"
      label={label ?? 'Sleep'}
      active={label != null}
      onPress={onPress}
      a11y={label ? `Sleep timer, ${timer.endOfTrack ? 'stops at the end of this song' : `${label} left`}` : 'Sleep timer, off'}
    />
  );
}

export function QueueControls({ onSleep, onSpeed }: { onSleep(): void; onSpeed(): void }) {
  const themedStyles = useThemedStyles(styles);
  const shuffle = usePlayerStore((s) => s.shuffle);
  const repeat = usePlayerStore((s) => s.repeat);
  const rate = usePlayerStore((s) => s.rate);
  const autoplay = useSettings((s) => s.autoplaySimilar);
  const setSetting = useSettings((s) => s.set);

  return (
    <View style={themedStyles.controls}>
      <ControlChip icon="shuffle" label="Shuffle" active={shuffle} onPress={() => player.setShuffle(!shuffle)} a11y={shuffle ? 'Shuffle, on' : 'Shuffle, off'} />
      <ControlChip
        icon={repeat === 'one' ? 'repeatOne' : 'repeat'}
        label={repeat === 'off' ? 'Repeat' : repeatLabel(repeat)}
        active={repeat !== 'off'}
        onPress={() => player.cycleRepeat()}
        a11y={repeatLabel(repeat)}
      />
      <ControlChip
        icon="radio"
        label="Autoplay"
        active={autoplay}
        onPress={() => setSetting('autoplaySimilar', !autoplay)}
        a11y={`Autoplay similar songs when the queue ends, ${autoplay ? 'on' : 'off'}`}
      />
      <SleepChip onPress={onSleep} />
      <ControlChip
        icon="speed"
        label={formatRate(rate)}
        active={Math.abs(rate - 1) > 0.001}
        onPress={onSpeed}
        a11y={`Playback speed, ${formatRate(rate)}`}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  pressed: { opacity: 0.7 },
  controls: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, paddingHorizontal: QUEUE_PAD_X, paddingTop: spacing.lg },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.iconLabel,
    // minHeight like the shared Chip: the pill grows with large text instead of clipping it.
    minHeight: metrics.chipHeight,
    paddingHorizontal: spacing.md,
    borderRadius: radii.pill,
    backgroundColor: colors.fillChip,
  },
  chipOn: { backgroundColor: colors.accent },
  chipText: { fontFamily: fonts.medium, fontSize: 13, color: colors.textSecondary, fontVariant: ['tabular-nums'] },
  chipTextOn: { color: colors.text },
});
