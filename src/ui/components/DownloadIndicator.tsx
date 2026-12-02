import { useColorTheme } from "../theme";
import { themeColor } from "../themeModel";
import { memo } from 'react';
import { StyleSheet, View } from 'react-native';
import Svg, { Circle } from 'react-native-svg';

import { Icon } from '../icons';
import { colors, palette } from '../tokens';

export type DownloadIndicatorStatus = 'queued' | 'downloading' | 'ready' | 'failed' | 'cancelled' | 'paused' | null;

export interface DownloadIndicatorProps {
  status: DownloadIndicatorStatus;
  /** 0..1 while downloading. */
  progress?: number;
  size?: number;
  /** Hidden from screen readers when the parent row already announces the status. */
  decorative?: boolean;
}

export const DOWNLOAD_STATUS_LABELS: Record<Exclude<DownloadIndicatorStatus, null>, string> = {
  queued: 'Waiting to download',
  downloading: 'Downloading',
  ready: 'Saved offline',
  failed: 'Download failed',
  cancelled: 'Download cancelled',
  paused: 'Download paused',
};

/** Small status glyph for a song's offline state. Shows nothing when the song is not saved or queued. */
function DownloadIndicatorImpl({ status, progress = 0, size = 15, decorative = false }: DownloadIndicatorProps) {
  if (!status || status === 'cancelled') return null;
  const label = status === 'downloading' ? `${DOWNLOAD_STATUS_LABELS.downloading} ${Math.round(progress * 100)}%` : DOWNLOAD_STATUS_LABELS[status];
  return (
    <View
      style={[styles.box, { width: size, height: size }]}
      accessible={!decorative}
      accessibilityRole={decorative ? undefined : 'image'}
      accessibilityLabel={decorative ? undefined : label}
      importantForAccessibility={decorative ? 'no-hide-descendants' : 'auto'}
      accessibilityElementsHidden={decorative}
    >
      {status === 'downloading' ? (
        <ProgressRing size={size} progress={progress} />
      ) : status === 'ready' ? (
        <Icon name="downloaded" size={size} color={palette.pink} strokeWidth={1.6} />
      ) : status === 'failed' ? (
        <Icon name="alert" size={size} color={colors.danger} strokeWidth={1.6} />
      ) : (
        <Icon name="clock" size={size} color={colors.iconTertiary} strokeWidth={1.6} />
      )}
    </View>
  );
}

export const DownloadIndicator = memo(DownloadIndicatorImpl);

export const ProgressRing = memo(function ProgressRing({ size, progress, color = palette.pink, stroke = 1.8 }: { size: number; progress: number; color?: string; stroke?: number }) {
  const theme = useColorTheme();
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const p = Math.max(0, Math.min(1, progress));
  return (
    <Svg width={size} height={size}>
      <Circle cx={size / 2} cy={size / 2} r={r} stroke={colors.track} strokeWidth={stroke} fill="none" />
      <Circle
        cx={size / 2}
        cy={size / 2}
        r={r}
        stroke={themeColor(color, theme)}
        strokeWidth={stroke}
        fill="none"
        strokeDasharray={`${c} ${c}`}
        strokeDashoffset={c * (1 - p)}
        strokeLinecap="round"
        transform={`rotate(-90 ${size / 2} ${size / 2})`}
      />
    </Svg>
  );
});

const styles = StyleSheet.create({
  box: { alignItems: 'center', justifyContent: 'center' },
});
