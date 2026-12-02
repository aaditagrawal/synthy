// Transport row (board1): shuffle · previous · gradient play/pause · next · repeat.
// Internet radio (W14): only play/pause and Stop; queue controls never act as station controls.

import { PlayPauseButton } from '@/ui/components/PlayPauseButton';
import { memo } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { player, usePlayerStore } from '@/player';
import { haptics } from '@/ui/haptics';
import { Icon } from '@/ui/icons';

import { NP, PLAYER_COLORS } from './look';

const tap = () => haptics.tap();

function ShuffleButton() {
  const shuffle = usePlayerStore((s) => s.shuffle);
  return (
    <Pressable
      onPress={() => {
        tap();
        player.setShuffle(!shuffle);
      }}
      hitSlop={12}
      style={styles.side}
      accessibilityRole="switch"
      accessibilityLabel="Shuffle"
      accessibilityState={{ checked: shuffle }}
    >
      <Icon name="shuffle" size={NP.sideIcon} color={shuffle ? PLAYER_COLORS.accent : PLAYER_COLORS.iconMuted} />
    </Pressable>
  );
}

function RepeatButton() {
  const repeat = usePlayerStore((s) => s.repeat);
  const label = repeat === 'off' ? 'Repeat off' : repeat === 'all' ? 'Repeat all' : 'Repeat one';
  return (
    <Pressable
      onPress={() => {
        tap();
        player.cycleRepeat();
      }}
      hitSlop={12}
      style={[styles.side, styles.sideRight]}
      accessibilityRole="button"
      accessibilityLabel={label}
    >
      <Icon
        name={repeat === 'one' ? 'repeatOne' : 'repeat'}
        size={NP.sideIcon}
        color={repeat === 'off' ? PLAYER_COLORS.iconMuted : PLAYER_COLORS.accent}
      />
    </Pressable>
  );
}

function SkipButton({ dir, disabled }: { dir: 'previous' | 'next'; disabled: boolean }) {
  return (
    <Pressable
      onPress={() => {
        tap();
        if (dir === 'next') player.next();
        else player.previous();
      }}
      hitSlop={12}
      style={styles.skip}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={dir === 'next' ? 'Next' : 'Previous'}
    >
      <Icon name={dir} size={NP.skipIcon} color={PLAYER_COLORS.text} filled />
    </Pressable>
  );
}

function StopRadioButton() {
  return (
    <Pressable
      onPress={() => {
        tap();
        player.stopStream();
      }}
      hitSlop={12}
      style={styles.skip}
      accessibilityRole="button"
      accessibilityLabel="Stop radio"
      accessibilityHint="Your music queue stays as it was"
    >
      <Icon name="stop" size={NP.skipIcon - 6} color={PLAYER_COLORS.text} filled />
    </Pressable>
  );
}

function TransportImpl({ scale = 1 }: { scale?: number }) {
  const playIntent = usePlayerStore((s) => s.playIntent);
  const buffering = usePlayerStore((s) => s.buffering);
  const live = usePlayerStore((s) => s.liveStream != null);
  const hasCurrent = usePlayerStore((s) => s.current != null || s.liveStream != null);

  const play = NP.playSize * scale;
  const playLabel = live ? (playIntent ? 'Pause radio' : 'Play radio') : playIntent ? 'Pause' : 'Play';

  return (
    <View style={[styles.row, { height: play }]}>
      {live ? <View style={styles.side} /> : <ShuffleButton />}

      <View style={styles.center}>
        {live ? <View style={styles.skip} /> : <SkipButton dir="previous" disabled={!hasCurrent} />}

        <PlayPauseButton
          size={play}
          iconSize={NP.playGlyph * scale}
          color="#111111"
          playing={playIntent}
          buffering={buffering && playIntent}
          disabled={!hasCurrent}
          accessibilityLabel={playLabel}
          onPress={() => player.toggle()}
        />

        {live ? <StopRadioButton /> : <SkipButton dir="next" disabled={!hasCurrent} />}
      </View>

      {live ? <View style={[styles.side, styles.sideRight]} /> : <RepeatButton />}
    </View>
  );
}

export const Transport = memo(TransportImpl);

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  side: { width: 44, height: 44, justifyContent: 'center', alignItems: 'flex-start' },
  sideRight: { alignItems: 'flex-end' },
  // Skip buttons (44 pt) centred NP.transportSpacing from the play button centre.
  center: { flexDirection: 'row', alignItems: 'center', gap: NP.transportSpacing - NP.playSize / 2 - 22 },
  skip: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
});
