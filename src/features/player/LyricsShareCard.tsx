// The image shared by "Share Lyrics": cover, chosen lines, title/artist and the Synthy mark.
// Rendered natively (no bundled bitmaps) and captured with react-native-view-shot.

import { LinearGradient } from 'expo-linear-gradient';
import { forwardRef, type ComponentRef } from 'react';
import { Image, StyleSheet, Text, View } from 'react-native';

import { Cover } from './Cover';
import { FONTS } from './look';

export interface LyricsShareCardProps {
  lines: string[];
  attribution?: string;
  title: string;
  artist: string;
  coverArtId: string | null | undefined;
  width: number;
}

export const LyricsShareCard = forwardRef<ComponentRef<typeof View>, LyricsShareCardProps>(function LyricsShareCard(
  { lines, attribution, title, artist, coverArtId, width },
  ref,
) {
  const long = lines.join(' ').length > 160;
  return (
    <View ref={ref} collapsable={false} style={[styles.card, { width }]}>
      <LinearGradient
        colors={['#7A3A93', '#B8409F', '#3B2A74']}
        locations={[0, 0.55, 1]}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={StyleSheet.absoluteFill}
      />
      <View style={styles.header}>
        <Cover coverArtId={coverArtId} size={52} radius={8} priority="high" />
        <View style={styles.meta}>
          <Text style={styles.title} numberOfLines={1}>
            {title}
          </Text>
          {artist ? (
            <Text style={styles.artist} numberOfLines={1}>
              {artist}
            </Text>
          ) : null}
        </View>
      </View>
      <View style={styles.lines}>
        {lines.map((l, i) => (
          <Text key={`${i}:${l}`} style={[styles.line, long && styles.lineSmall]}>
            {l}
          </Text>
        ))}
      </View>
      <View style={styles.footer}>
        <Image source={require('../../../assets/images/splash-icon.png')} style={styles.mark} resizeMode="contain" />
        <Text style={styles.brand}>Synthy</Text>
      </View>
      {attribution ? <Text style={styles.attribution}>{attribution}</Text> : null}
    </View>
  );
});

const styles = StyleSheet.create({
  card: { borderRadius: 24, overflow: 'hidden', padding: 24, backgroundColor: '#5B2C79' },
  header: { flexDirection: 'row', alignItems: 'center' },
  meta: { flex: 1, marginLeft: 12 },
  title: { fontFamily: FONTS.semibold, fontSize: 16, color: '#FFFFFF' },
  artist: { fontFamily: FONTS.regular, fontSize: 14, color: 'rgba(255,255,255,0.75)', marginTop: 2 },
  lines: { marginTop: 28, marginBottom: 32, gap: 6 },
  line: { fontFamily: FONTS.bold, fontSize: 24, lineHeight: 31, color: '#FFFFFF' },
  lineSmall: { fontSize: 20, lineHeight: 27 },
  footer: { flexDirection: 'row', alignItems: 'center' },
  mark: { width: 24, height: 24, marginRight: 6 },
  brand: { fontFamily: FONTS.semibold, fontSize: 15, color: 'rgba(255,255,255,0.92)', letterSpacing: 0.2 },
  attribution: { fontFamily: FONTS.regular, fontSize: 11, lineHeight: 16, color: 'rgba(255,255,255,0.75)', marginTop: 12 },
});
