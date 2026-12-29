// Compact artwork, metadata and transport over a progress line that doubles as the dock separator.
// Station variant (internet radio, parity W14): pass `artwork`, `trailingIcon="close"` + `trailingLabel="Stop radio"`
// and `progress={null}` (no seek line).

import { memo, type ReactNode } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import type { SharedValue } from 'react-native-reanimated';

import type { IconName } from '../icons';
import { colors, metrics, MINI_PLAYER_ART_SIZE, MINI_PLAYER_INSET, MINI_PLAYER_PROGRESS_HEIGHT, radii, spacing } from '../tokens';
import { usePlaybackWait } from '../usePlaybackWait';
import { AppText } from './AppText';
import { CoverArt } from './CoverArt';
import { Equalizer } from './Equalizer';
import { ExplicitBadge } from './ExplicitBadge';
import { PlayPauseButton } from './PlayPauseButton';
import { ProgressBar } from './ProgressBar';
import { Touchable } from './Touchable';
import { TransportButton } from './TransportButton';

export interface MiniPlayerProps {
  title: string;
  artist?: string;
  explicit?: boolean;
  coverUri?: string | null;
  coverCacheKey?: string | null;
  coverLocalUri?: string | null;
  recyclingKey?: string;
  /** Replaces the cover (e.g. a station glyph tile); use MINI_PLAYER_ART_SIZE. */
  artwork?: ReactNode;
  /** Play intent: shows the pause glyph. */
  playing: boolean;
  /** Audio is actually audible (animates the equalizer). Defaults to `playing`. */
  audible?: boolean;
  buffering?: boolean;
  /** 0..1 playback fraction (number or SharedValue); null hides the line (live streams). */
  progress: number | SharedValue<number> | null;
  /** Replaces the artist line (e.g. "Connecting…", an error) — confirmed state only. */
  status?: string;
  onPress?: () => void;
  onLongPress?: () => void;
  onPlayPause?: () => void;
  onDevices?: () => void;
  /** Overrides the play/pause label ("Play" / "Pause"). */
  playPauseLabel?: string;
  /** Trailing control (default: Next). `onNext` fires it. */
  onNext?: () => void;
  nextDisabled?: boolean;
  /** Reserve the space for the active output label on narrow controllers. */
  hideNext?: boolean;
  trailingIcon?: IconName;
  trailingLabel?: string;
  /** Overrides the composed "Now playing, title, by artist" label of the card. */
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

const CONTROL_GLYPH = 20;

function MiniPlayerImpl({
  title,
  artist,
  explicit = false,
  coverUri,
  coverCacheKey,
  coverLocalUri,
  recyclingKey,
  artwork,
  playing,
  audible,
  buffering = false,
  progress,
  status,
  onPress,
  onLongPress,
  onPlayPause,
  onDevices,
  playPauseLabel,
  onNext,
  nextDisabled = false,
  hideNext = false,
  trailingIcon = 'next',
  trailingLabel = 'Next song',
  accessibilityLabel,
  style,
  testID,
}: MiniPlayerProps) {
  const isAudible = audible ?? playing;
  const showWait = usePlaybackWait(playing && buffering && !isAudible && !status);
  const waitLabel = showWait ? (progress === null ? 'Connecting…' : 'Buffering…') : undefined;
  const secondLine = status ?? waitLabel ?? artist;
  const description = accessibilityLabel ?? [
    playing ? 'Now playing' : 'Paused',
    title,
    artist ? `by ${artist}` : null,
    explicit ? 'Explicit' : null,
    status ?? null,
  ]
    .filter(Boolean)
    .join(', ');
  const label = waitLabel ? `${description}, ${waitLabel}` : description;
  return (
    <View style={style} testID={testID}>
      <View style={styles.row}>
        <Touchable
          onPress={onPress}
          onLongPress={onLongPress}
          delayLongPress={350}
          feedback="opacity"
          accessibilityLabel={label}
          accessibilityHint={onPress ? 'Opens the player' : undefined}
          style={styles.main}
        >
          {artwork ?? (
            <CoverArt
              uri={coverUri}
              cacheKey={coverCacheKey}
              localUri={coverLocalUri}
              size={MINI_PLAYER_ART_SIZE}
              radius={radii.miniArt}
              recyclingKey={recyclingKey}
              priority="high"
            />
          )}
          <View style={styles.text}>
            <View style={styles.titleLine}>
              <AppText variant="miniTitle" numberOfLines={1} style={styles.title}>
                {title}
              </AppText>
              {explicit ? <ExplicitBadge tone="light" size={13} decorative /> : null}
              {isAudible ? <Equalizer playing bars={4} height={12} barWidth={2} gap={spacing.xxs} /> : null}
            </View>
            {secondLine ? (
              <AppText variant="miniArtist" numberOfLines={1} color={status ? colors.textSecondary : undefined}>
                {secondLine}
              </AppText>
            ) : null}
          </View>
        </Touchable>
        <View style={styles.controls}>
          {onDevices && <TransportButton icon="speaker" accessibilityLabel="Devices" onPress={onDevices} size={CONTROL_GLYPH} boxSize={metrics.hitSlop} filled={false} />}
          <PlayPauseButton
            playing={playing}
            buffering={buffering}
            onPress={onPlayPause}
            variant="plain"
            size={metrics.hitSlop}
            iconSize={CONTROL_GLYPH}
            accessibilityLabel={playPauseLabel}
          />
          {!hideNext && <TransportButton
            icon={trailingIcon}
            accessibilityLabel={trailingLabel}
            onPress={onNext}
            disabled={nextDisabled}
            size={CONTROL_GLYPH}
            boxSize={metrics.hitSlop}
            filled={trailingIcon === 'next' ? undefined : false}
          />}
        </View>
      </View>
      {progress !== null ? (
        <View style={styles.progress} pointerEvents="none">
          <ProgressBar progress={progress} height={MINI_PLAYER_PROGRESS_HEIGHT} trackColor={colors.hairline} fillColor="rgba(255,255,255,0.92)" />
        </View>
      ) : null}
    </View>
  );
}

export const MiniPlayer = memo(MiniPlayerImpl);

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: MINI_PLAYER_INSET,
  },
  main: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: MINI_PLAYER_INSET, alignSelf: 'stretch', paddingVertical: MINI_PLAYER_INSET },
  text: { flex: 1, minWidth: 0, gap: spacing.xxs },
  titleLine: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  title: { flexShrink: 1 },
  controls: { flexDirection: 'row', alignItems: 'center' },
  progress: { marginHorizontal: MINI_PLAYER_INSET },
});
