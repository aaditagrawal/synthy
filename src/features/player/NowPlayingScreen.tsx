import { useThemeGradients } from '@/ui/theme';
// Now Playing (board1 slice 03, left phone): header, large rounded cover, title + artists,
// pink seek bar, transport, output · Lyrics · Like row, and the Up Next sheet peeking below.
// Gestures: swipe the page down to close; swipe the cover left/right for next/previous.
// Internet radio (W14) shows the station (name, neutral artwork, play/pause/Stop) and none of
// the paused song's art, seek, Like, Lyrics, Next or Up Next.

import { LinearGradient } from 'expo-linear-gradient';
import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { BackHandler, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { cancelAnimation, Easing, useAnimatedStyle, useSharedValue, withSpring, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { player, usePlayerStore } from '@/player';
import { GlowBackground } from '@/ui/components/GlowBackground';
import { BlurScene } from '@/ui/components/BlurScene';
import { haptics } from '@/ui/haptics';
import { Icon } from '@/ui/icons';
import { radii } from '@/ui/tokens';
import { typography } from '@/ui/typography';

import { openSongActions } from '../actions';
import { Cover } from './Cover';
import { FONTS, NP, nowPlayingLayout, PLAYER_COLORS, scaleFor } from './look';
import { LyricsSheet } from './LyricsSheet';
import { Marquee } from './Marquee';
import { coverSwipeDirection, playingFromLabel } from './np-logic';
import { PlayerSeek } from './PlayerSeek';
import { PlaybackWaitLabel } from './PlaybackWaitLabel';
import { QualitySheet } from './QualitySheet';
import { DevicesPanel } from './DevicesPanel';
import { useDevices } from '@/player/outputs';
import { QueueSleepSheet } from './QueueSheets';
import { SecondaryRow } from './SecondaryRow';
import { Transport } from './Transport';
import { UpNextSheet } from './UpNextSheet';

const DISMISS_DISTANCE = 120;
const DISMISS_VELOCITY = 900;

function close() {
  if (router.canGoBack()) router.back();
  else router.replace('/');
}

function goToArtist(artistId: string) {
  close();
  router.push({ pathname: '/artist/[id]', params: { id: artistId } });
}

function goToAlbum(albumId: string) {
  close();
  router.push({ pathname: '/album/[id]', params: { id: albumId } });
}

function Header() {
  const context = usePlayerStore((s) => s.context);
  const songId = usePlayerStore((s) => s.current?.id ?? null);
  const index = usePlayerStore((s) => s.index);
  const live = usePlayerStore((s) => s.liveStream);
  const subtitle = playingFromLabel(context?.title, !!live);
  return (
    <View style={styles.header}>
      <Pressable onPress={close} hitSlop={8} style={styles.headerButton} accessibilityRole="button" accessibilityLabel="Close player">
        <Icon name="chevronDown" size={NP.header.iconSize} color={PLAYER_COLORS.icon} />
      </Pressable>
      <View style={styles.headerText} accessibilityRole="header">
        <Text style={typography.headerTitle} numberOfLines={1}>
          Now Playing
        </Text>
        {subtitle ? (
          <Text style={typography.headerSubtitle} numberOfLines={1}>
            {subtitle}
          </Text>
        ) : null}
      </View>
      <Pressable
        onPress={() => songId && openSongActions(songId, { context: context ?? undefined, queueIndex: index >= 0 ? index : undefined })}
        disabled={!songId || !!live}
        hitSlop={8}
        style={[styles.headerButton, styles.headerButtonRight]}
        accessibilityRole="button"
        accessibilityLabel="More actions"
      >
        <Icon name="moreVertical" size={NP.header.iconSize} color={PLAYER_COLORS.icon} />
      </Pressable>
    </View>
  );
}

/** Stations have no artwork: a neutral tile, never the paused song's cover. */
function StationArt({ size, name }: { size: number; name: string }) {
  const gradients = useThemeGradients();
  return (
    <View
      style={[styles.artwork, styles.station, { width: size, height: size }]}
      accessible
      accessibilityRole="image"
      accessibilityLabel={`Internet radio station ${name}`}
    >
      <LinearGradient colors={gradients.play.colors} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={StyleSheet.absoluteFill} />
      <Icon name="radio" size={Math.round(size * 0.28)} color="rgba(255,255,255,0.9)" />
    </View>
  );
}

function Artwork({ size }: { size: number }) {
  const coverArt = usePlayerStore((s) => s.current?.coverArt ?? null);
  const title = usePlayerStore((s) => s.current?.title ?? '');
  const x = useSharedValue(0);
  const startX = useSharedValue(0);

  const skip = (dir: 1 | -1) => {
    haptics.selection();
    if (dir > 0) player.next();
    else player.previous();
  };

  const swipe = Gesture.Pan()
    .activeOffsetX([-14, 14])
    .failOffsetY([-18, 18])
    .onStart(() => {
      cancelAnimation(x);
      startX.set(x.get());
    })
    .onUpdate((e) => {
      x.set(startX.get() + e.translationX);
    })
    .onEnd((e, success) => {
      const dir = success ? coverSwipeDirection(x.get(), e.velocityX, size) : 0;
      if (dir === 0) {
        x.value = withSpring(0, { damping: 20, stiffness: 240 });
        return;
      }
      x.value = withTiming(-dir * size * 1.15, { duration: 160, easing: Easing.out(Easing.quad) }, (finished) => {
        if (!finished) return;
        scheduleOnRN(skip, dir);
        x.value = dir * size * 0.6;
        x.value = withTiming(0, { duration: 220, easing: Easing.out(Easing.cubic) });
      });
    });

  const style = useAnimatedStyle(() => ({
    transform: [{ translateX: x.value }],
    opacity: 1 - Math.min(0.5, Math.abs(x.value) / (size * 2.2)),
  }));

  return (
    <GestureDetector gesture={swipe}>
      <Animated.View
        style={[styles.artwork, { width: size, height: size }, style]}
        accessible
        accessibilityRole="image"
        accessibilityLabel={title ? `Artwork for ${title}` : 'Artwork'}
        accessibilityHint="Swipe left for the next song, right for the previous one"
        accessibilityActions={[
          { name: 'next', label: 'Next song' },
          { name: 'previous', label: 'Previous song' },
        ]}
        onAccessibilityAction={(e) => (e.nativeEvent.actionName === 'next' ? player.next() : player.previous())}
      >
        <Cover coverArtId={coverArt} size={size} radius={radii.card} priority="high" />
      </Animated.View>
    </GestureDetector>
  );
}

function stationHost(url: string | undefined): string {
  if (!url) return '';
  const m = /^https?:\/\/([^/?#]+)/i.exec(url.trim());
  return m ? m[1].replace(/^www\./i, '') : '';
}

function TrackMeta() {
  const title = usePlayerStore((s) => s.liveStream?.name ?? s.current?.title ?? '');
  const artist = usePlayerStore((s) => (s.liveStream ? '' : (s.current?.displayArtist || s.current?.artist || '')));
  const host = usePlayerStore((s) => stationHost(s.liveStream?.homePageUrl));
  const artistId = usePlayerStore((s) => s.current?.artistId || s.current?.artists[0]?.id || null);
  const album = usePlayerStore((s) => (s.liveStream ? '' : (s.current?.album.trim() ?? '')));
  const albumId = usePlayerStore((s) => s.current?.albumId || null);
  const playing = usePlayerStore((s) => s.isPlaying);
  const live = usePlayerStore((s) => !!s.liveStream);
  return (
    <View style={styles.meta}>
      <Marquee text={title || 'Nothing playing'} style={styles.title} active={playing} accessibilityLabel={title || 'Nothing playing'} />
      <Pressable
        onPress={artistId && !live ? () => goToArtist(artistId) : undefined}
        disabled={!artistId || live}
        style={styles.artistTap}
        accessibilityRole={artistId && !live ? 'link' : 'text'}
        accessibilityLabel={artist ? `Artist: ${artist}` : undefined}
      >
        <Marquee text={live ? (host ? `Internet radio · ${host}` : 'Internet radio') : artist} style={styles.artist} active={playing} />
      </Pressable>
      {album ? (
        <Pressable
          onPress={albumId ? () => goToAlbum(albumId) : undefined}
          disabled={!albumId}
          style={styles.albumTap}
          accessibilityRole={albumId ? 'link' : 'text'}
          accessibilityLabel={`Album: ${album}`}
        >
          <Marquee text={album} style={styles.album} active={playing} />
        </Pressable>
      ) : null}
    </View>
  );
}

function PlayerError() {
  const error = usePlayerStore((s) => s.error);
  const notice = usePlayerStore((s) => s.mediaNotice);
  if (error) {
    return (
      <Text style={styles.error} numberOfLines={2} accessibilityLiveRegion="polite">
        {error}
      </Text>
    );
  }
  if (!notice) return null;
  return (
    <Pressable
      onPress={() => usePlayerStore.setState({ mediaNotice: null })}
      accessibilityRole="button"
      accessibilityHint="Dismisses this note"
      hitSlop={6}
    >
      <Text style={styles.notice} numberOfLines={2} accessibilityLiveRegion="polite">
        {notice}
      </Text>
    </Pressable>
  );
}

export function NowPlayingScreen() {
  const { width, height, fontScale } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const hasSong = usePlayerStore((s) => s.current != null || s.liveStream != null);
  const live = usePlayerStore((s) => !!s.liveStream);
  const [metadataHeight, setMetadataHeight] = useState<number | undefined>();
  const layout = nowPlayingLayout(width, height, insets.top, fontScale, metadataHeight);
  const s = scaleFor(width);
  const [lyricsOpen, setLyricsOpen] = useState(false);
  const [qualityOpen, setQualityOpen] = useState(false);
  const remote = useDevices(state => state.remote);
  const [sleepOpen, setSleepOpen] = useState(false);
  const liveName = usePlayerStore((s) => s.liveStream?.name ?? '');

  // The lyrics / quality sheets render inside this screen (not in a native Modal), so Android back
  // closes the open sheet first instead of dismissing the whole player.
  const sheetOpen = (!remote || live) && (lyricsOpen || qualityOpen || sleepOpen);
  useEffect(() => {
    if (!sheetOpen) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      setLyricsOpen(false);
      setQualityOpen(false);
      setSleepOpen(false);
      return true;
    });
    return () => sub.remove();
  }, [sheetOpen]);

  const y = useSharedValue(0);
  const startY = useSharedValue(0);
  const dismiss = Gesture.Pan()
    .activeOffsetY(12)
    .failOffsetX([-20, 20])
    .onStart(() => {
      cancelAnimation(y);
      startY.set(y.get());
    })
    .onUpdate((e) => {
      y.set(Math.max(0, startY.get() + e.translationY));
    })
    .onEnd((e, success) => {
      if (success && (y.get() > DISMISS_DISTANCE || e.velocityY > DISMISS_VELOCITY)) {
        y.value = withTiming(height, { duration: 200, easing: Easing.in(Easing.quad) }, (finished) => {
          if (finished) scheduleOnRN(close);
        });
      } else {
        y.value = withSpring(0, { damping: 24, stiffness: 260 });
      }
    });
  const pageStyle = useAnimatedStyle(() => ({ transform: [{ translateY: y.value }] }));

  if (remote && !live) return (
    <View style={[styles.root, { paddingTop: insets.top + 6 }]}>
      <GlowBackground variant="player" />
      <Header />
      <ScrollView contentContainerStyle={{ paddingHorizontal: 24, paddingTop: 12, paddingBottom: insets.bottom + 26 }}>
        <DevicesPanel />
      </ScrollView>
    </View>
  );

  return (
    <View style={styles.root}>
      <Animated.View style={[styles.root, pageStyle]}>
        <BlurScene overlay={<>
          {hasSong && !live ? <UpNextSheet restingTop={layout.sheetTop} /> : null}
          <LyricsSheet visible={lyricsOpen} onClose={() => setLyricsOpen(false)} />
          <QualitySheet visible={qualityOpen} onClose={() => setQualityOpen(false)} />
          <QueueSleepSheet visible={sleepOpen} onClose={() => setSleepOpen(false)} />
        </>}>
        <GlowBackground variant="player" />
        <GestureDetector gesture={dismiss}>
          <View collapsable={false} style={{ paddingTop: insets.top + NP.header.topGap }}>
            <Header />
            <View style={{ height: s(NP.coverTop) }} />
            <View style={styles.center}>
              {live ? <StationArt size={layout.cover} name={liveName} /> : <Artwork size={layout.cover} />}
            </View>
            <View style={{ paddingHorizontal: layout.inset, paddingTop: s(NP.titleGap) }}>
              <View onLayout={event => {
                const next = Math.ceil(event.nativeEvent.layout.height);
                setMetadataHeight(current => current === next ? current : next);
              }}>
                <TrackMeta />
              </View>
            </View>
          </View>
        </GestureDetector>
        <View style={{ paddingHorizontal: layout.inset }}>
          <View style={{ height: s(NP.sliderGap) }} />
          {live ? <View style={styles.radioStatus}><PlaybackWaitLabel live /></View> : <PlayerSeek />}
          <View style={{ height: NP.transportGap }} />
          <Transport scale={s(NP.playSize) / NP.playSize} />
          <View style={{ height: s(NP.secondaryGap) }} />
          <SecondaryRow onQuality={() => setQualityOpen(true)} onLyrics={() => setLyricsOpen(true)} onSleep={() => setSleepOpen(true)} />
          <PlayerError />
        </View>
        </BlurScene>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  radioStatus: { minHeight: NP.sliderHeight + NP.timeGap + NP.timeLine, justifyContent: 'flex-end' },
  // board1: the chevron and kebab line up with "Now Playing", not with the two-line block centre.
  header: { minHeight: NP.header.height, flexDirection: 'row', alignItems: 'flex-start', paddingHorizontal: NP.header.padX },
  headerButton: {
    width: NP.header.sideHit,
    height: NP.header.sideHit,
    marginTop: NP.header.iconCenter - NP.header.sideHit / 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerButtonRight: { marginRight: -NP.header.kebabPull },
  headerText: { flex: 1, alignItems: 'center', gap: 2, marginTop: NP.header.textTop },
  center: { alignItems: 'center' },
  artwork: { borderRadius: radii.card, overflow: 'hidden' },
  station: { alignItems: 'center', justifyContent: 'center' },
  meta: { gap: NP.titleArtistGap },
  title: { fontFamily: FONTS.medium, fontSize: NP.titleSize, lineHeight: NP.titleLine, color: PLAYER_COLORS.text },
  artistTap: { alignSelf: 'stretch' },
  artist: { fontFamily: FONTS.regular, fontSize: NP.artistSize, lineHeight: NP.artistLine, color: PLAYER_COLORS.textTertiary },
  albumTap: { alignSelf: 'stretch', minHeight: NP.albumHit, justifyContent: 'center' },
  album: { fontFamily: FONTS.regular, fontSize: NP.albumSize, lineHeight: NP.albumLine, color: PLAYER_COLORS.textSecondary },
  error: { fontFamily: FONTS.regular, fontSize: 12, color: PLAYER_COLORS.danger, textAlign: 'center', marginTop: 4 },
  notice: { fontFamily: FONTS.regular, fontSize: 12, color: PLAYER_COLORS.textTertiary, textAlign: 'center', marginTop: 4 },
});
