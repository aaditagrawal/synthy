import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { memo, useEffect, useState } from 'react';
import { StyleSheet, useWindowDimensions, View } from 'react-native';

import { Icon } from '@/ui/icons';

import { findCollageArt } from './collageArt';

/**
 * Tilted cover collage behind the onboarding copy (board2 onboarding phone). Positions are in pt on
 * the 402 pt reference width and scale with the window. Real artwork comes from files saved on this
 * device; without any, abstract brand-gradient tiles are drawn instead (no bundled album art).
 */
// Measured on design/reference/screens/onboarding.png (tile bounding boxes, screen-anchored like the board).
const TILES = [
  { x: -30, y: 138, size: 160, rotate: '-8deg' },
  { x: 246, y: 124, size: 172, rotate: '9deg' },
  { x: -22, y: 372, size: 136, rotate: '5deg' },
  { x: 266, y: 388, size: 148, rotate: '-7deg' },
  { x: -34, y: 590, size: 158, rotate: '-14deg' },
] as const;

/** Brand pairs bright enough to read through the dimming layer like the board's photos (mix card palette). */
const ABSTRACT: readonly (readonly [string, string])[] = [
  ['#F06BEA', '#5B2C6E'],
  ['#5A78FF', '#1D2150'],
  ['#A24BF0', '#2B1A4F'],
  ['#D83FE4', '#C0563F'],
  ['#2F9E8F', '#2B3370'],
  ['#E35FDF', '#3F5EFB'],
];

const REFERENCE_WIDTH = 402;

export const WelcomeCollage = memo(function WelcomeCollage() {
  const { width } = useWindowDimensions();
  const k = Math.min(width, 600) / REFERENCE_WIDTH;
  const [art, setArt] = useState<string[]>([]);

  useEffect(() => {
    // Directory listing is synchronous native work; keep it off the first frame.
    const t = setTimeout(() => setArt(findCollageArt(TILES.length)), 0);
    return () => clearTimeout(t);
  }, []);

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none" importantForAccessibility="no-hide-descendants">
      {TILES.map((tile, i) => {
        const size = tile.size * k;
        const style = {
          left: tile.x * k,
          top: tile.y * k,
          width: size,
          height: size,
          transform: [{ rotate: tile.rotate }],
        };
        const uri = art[i];
        return (
          <View key={i} style={[styles.tile, !uri && styles.tileAbstract, style]}>
            {uri ? (
              <Image source={{ uri }} style={StyleSheet.absoluteFill} contentFit="cover" transition={300} />
            ) : (
              <LinearGradient
                colors={ABSTRACT[i % ABSTRACT.length]}
                start={{ x: 0, y: 0 }}
                end={{ x: 1, y: 1 }}
                style={[StyleSheet.absoluteFill, styles.abstract]}
              >
                <Icon name="album" size={size * 0.62} color="rgba(255,255,255,0.18)" strokeWidth={1} />
              </LinearGradient>
            )}
          </View>
        );
      })}
      {/* Dims the collage so the copy and buttons stay readable (sampled from the board). */}
      <LinearGradient
        colors={['rgba(7,6,11,0.35)', 'rgba(7,6,11,0.55)', 'rgba(12,10,16,0.82)', 'rgba(20,16,24,0.9)']}
        locations={[0, 0.35, 0.6, 1]}
        style={StyleSheet.absoluteFill}
      />
    </View>
  );
});

const styles = StyleSheet.create({
  tile: {
    position: 'absolute',
    borderRadius: 14,
    overflow: 'hidden',
    opacity: 0.6,
  },
  // Brand gradients are darker than the board's photos; show them stronger so the collage reads at the same weight.
  tileAbstract: { opacity: 0.9 },
  // A large faint disc, off-centre like a sleeve photo, so a tile reads as cover art rather than an empty square.
  abstract: { alignItems: 'flex-end', justifyContent: 'flex-end', padding: '6%' },
});
