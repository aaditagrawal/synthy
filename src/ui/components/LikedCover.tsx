import { memo, useId } from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';
import Svg, { ClipPath, Defs, G, LinearGradient, Path, RadialGradient, Rect, Stop } from 'react-native-svg';

import {
  LIKED_EDGE_OFFSET,
  LIKED_GROOVE_WIDTH,
  LIKED_HEART_PATH,
  LIKED_HEART_TRANSFORM,
  likedCoverColors as C,
  likedGrooveOffsets,
} from '../likedCover';
import { radii } from '../tokens';

export interface LikedCoverProps {
  /** Square size in pt. */
  size: number;
  /** Corner radius in pt (defaults to the song-row thumbnail radius). */
  radius?: number;
  style?: StyleProp<ViewStyle>;
}

/**
 * The Liked Songs cover: brushed-silver heart medallion with the app icon's engraved grooves on a
 * graphite tile. Vector, so it stays crisp from the 49 pt card tile to the hero header. Decorative:
 * the surrounding row or header carries the "Liked Songs" label.
 */
function LikedCoverImpl({ size, radius = radii.thumb, style }: LikedCoverProps) {
  // Gradient ids are document-global on web; keep them unique per instance.
  const id = `lc${useId().replace(/[^a-zA-Z0-9]/g, '')}`;
  const r = (radius * 100) / size;
  const t = LIKED_HEART_TRANSFORM;
  const grooves = [...likedGrooveOffsets(size)].reverse();
  return (
    <View
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      style={[{ width: size, height: size, borderRadius: radius, overflow: 'hidden' }, style]}
    >
      <Svg width={size} height={size} viewBox="0 0 100 100">
        <Defs>
          <LinearGradient id={`${id}b`} x1="0" y1="0" x2="1" y2="1">
            {C.tile.map((s) => (
              <Stop key={s.offset} offset={s.offset} stopColor={s.color} />
            ))}
          </LinearGradient>
          <RadialGradient id={`${id}g`} cx="0.5" cy="0.47" r="0.5">
            <Stop offset={0} stopColor={C.glow} stopOpacity={C.glowOpacity} />
            <Stop offset={1} stopColor={C.glow} stopOpacity={0} />
          </RadialGradient>
          <LinearGradient id={`${id}m`} gradientUnits="userSpaceOnUse" x1="0" y1="8" x2="100" y2="92">
            {C.metal.map((s) => (
              <Stop key={s.offset} offset={s.offset} stopColor={s.color} />
            ))}
          </LinearGradient>
          <LinearGradient id={`${id}s`} gradientUnits="userSpaceOnUse" x1="0" y1="8" x2="0" y2="100">
            {C.edge.map((s) => (
              <Stop key={s.offset} offset={s.offset} stopColor={s.color} />
            ))}
          </LinearGradient>
          <ClipPath id={`${id}k`}>
            <Path d={LIKED_HEART_PATH} />
          </ClipPath>
        </Defs>
        <Rect width={100} height={100} rx={r} fill={`url(#${id}b)`} />
        <Rect width={100} height={100} rx={r} fill={`url(#${id}g)`} />
        <G transform={`translate(${t.x} ${t.y}) scale(${t.scale})`}>
          <Path d={LIKED_HEART_PATH} fill={`url(#${id}s)`} transform={`translate(0 ${LIKED_EDGE_OFFSET})`} />
          <Path d={LIKED_HEART_PATH} fill={`url(#${id}m)`} />
          {grooves.length ? (
            <G clipPath={`url(#${id}k)`}>
              {grooves.map((d) => (
                <G key={d}>
                  <Path
                    d={LIKED_HEART_PATH}
                    fill="none"
                    stroke={C.groove}
                    strokeOpacity={C.grooveOpacity}
                    strokeWidth={2 * d + LIKED_GROOVE_WIDTH}
                  />
                  <Path d={LIKED_HEART_PATH} fill="none" stroke={`url(#${id}m)`} strokeWidth={2 * d} />
                </G>
              ))}
            </G>
          ) : null}
        </G>
        <Rect
          x={0.5}
          y={0.5}
          width={99}
          height={99}
          rx={Math.max(0, r - 0.5)}
          fill="none"
          stroke={C.hairline}
          strokeOpacity={C.hairlineOpacity}
          strokeWidth={100 / size}
        />
      </Svg>
    </View>
  );
}

export const LikedCover = memo(LikedCoverImpl);
