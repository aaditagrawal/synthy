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
import { outputLabel } from '@/player/devices';
import { sharedPlayback, useDevices } from '@/player/outputs';
import { GlowBackground } from '@/ui/components/GlowBackground';
import { BlurScene } from '@/ui/components/BlurScene';
import { haptics } from '@/ui/haptics';
import { Icon } from '@/ui/icons';
import { radii } from '@/ui/tokens';
import { typography } from '@/ui/typography';

import { openSongActions } from '../actions';
import { Cover } from './Cover';
import { outputStatus, remoteControl, type RemoteTrack } from './deviceUi';
import { FONTS, NP, nowPlayingLayout, PLAYER_COLORS, scaleFor, UPNEXT_MIN_VISIBLE } from './look';
import { LyricsSheet } from './LyricsSheet';
import { Marquee } from './Marquee';
import { coverSwipeDirection, playingFromLabel } from './np-logic';
import { PlayerSeek, RemoteSeek } from './PlayerSeek';
import { PlaybackWaitLabel } from './PlaybackWaitLabel';
import { QualitySheet } from './QualitySheet';
import { QueueSleepSheet } from './QueueSheets';
import { HeartButton, SecondaryRow } from './SecondaryRow';
import { Transport } from './Transport';
import { UpNextSheet } from './UpNextSheet';
import { useLocalTrackGuard, useRemoteTrack } from './useRemoteTrack';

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

function Header({ remote, onDevices }: { remote: RemoteTrack | null; onDevices(): void }) {
  const context = usePlayerStore((s) => s.context);
  const songId = usePlayerStore((s) => s.current?.id ?? null);
  const index = usePlayerStore((s) => s.index);
  const live = usePlayerStore((s) => s.liveStream);
  const group = useDevices(s => !live && !remote && s.live && s.live.outputs.length > 1 ? s.live : null);
  const subtitle = remote ? `Track ${remote.state.index + 1} of ${remote.ids.length}` : playingFromLabel(context?.title, !!live);
  return (
    <View style={styles.header}>
      <Pressable onPress={close} hitSlop={8} style={styles.headerButton} accessibilityRole="button" accessibilityLabel="Close player">
        <Icon name="chevronDown" size={NP.header.iconSize} color={PLAYER_COLORS.icon} />
      </Pressable>
      <Pressable
        style={styles.headerText}
        accessibilityRole={group ? 'button' : 'header'}
        accessibilityLabel={group ? outputLabel(group) : undefined}
        accessibilityHint={group ? 'Choose devices' : undefined}
        disabled={!group}
        onPress={onDevices}
      >
        <Text style={typography.headerTitle} numberOfLines={1}>
          Now Playing
        </Text>
        {group ? (
          <View style={styles.route}>
            <Icon name="speaker" size={14} color={PLAYER_COLORS.accent} />
            <Text style={[typography.headerSubtitle, styles.routeLabel]} numberOfLines={1}>{outputStatus(group)}</Text>
          </View>
        ) : subtitle ? (
          <Text style={typography.headerSubtitle} numberOfLines={1}>
            {subtitle}
          </Text>
        ) : null}
      </Pressable>
      {remote ? (
        <View style={[styles.headerButton, styles.favorite]}>
          {remote.row && <HeartButton centered songId={remote.id} knownStarred={!!remote.row.starredAt} />}
        </View>
      ) : (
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
      )}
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

function Artwork({ size, remote }: { size: number; remote: RemoteTrack | null }) {
  const stillLocal = useLocalTrackGuard();
  const hasNext = !remote || remote.hasNext;
  const coverArt = usePlayerStore((s) => remote ? remote.row?.coverArt : s.current?.coverArt);
  const title = usePlayerStore((s) => remote ? remote.title : s.current?.title ?? '');
  const x = useSharedValue(0);
  const startX = useSharedValue(0);

  const skip = (dir: 1 | -1) => {
    if ((!remote && !stillLocal()) || (dir > 0 && !hasNext)) return;
    haptics.selection();
    if (remote) {
      void remoteControl(sharedPlayback(), remote.state, dir > 0 ? 'next' : 'previous');
    } else if (dir > 0) player.next();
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
      if (dir === 0 || (dir > 0 && !hasNext)) {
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
        accessibilityHint={hasNext ? 'Swipe left for the next song, right for the previous one' : 'Swipe right for the previous song'}
        accessibilityActions={[
          ...(hasNext ? [{ name: 'next', label: 'Next song' }] : []),
          { name: 'previous', label: 'Previous song' },
        ]}
        onAccessibilityAction={(e) => skip(e.nativeEvent.actionName === 'next' ? 1 : -1)}
      >
        <Cover coverArtId={coverArt} size={size} radius={radii.card} priority="high" recyclingKey={remote?.id} />
      </Animated.View>
    </GestureDetector>
  );
}

function stationHost(url: string | undefined): string {
  if (!url) return '';
  const m = /^https?:\/\/([^/?#]+)/i.exec(url.trim());
  return m ? m[1].replace(/^www\./i, '') : '';
}

function TrackMeta({ remote }: { remote: RemoteTrack | null }) {
  const song = usePlayerStore(s => remote ? remote.row : s.current);
  const live = usePlayerStore(s => s.liveStream);
  const playing = usePlayerStore(s => remote ? remote.state.playing : s.isPlaying);
  const title = live?.name ?? remote?.title ?? song?.title ?? '';
  const artist = live ? '' : remote ? remote.artist : song?.displayArtist || song?.artist || '';
  const host = stationHost(live?.homePageUrl);
  const artistId = song?.artistId || song?.artists[0]?.id;
  const album = live ? '' : song?.album.trim();
  const albumId = song?.albumId;
  return (
    <View style={styles.meta}>
      <Marquee text={title || 'Nothing playing'} style={styles.title} active={playing} accessibilityLabel={title || 'Nothing playing'} />
      <Pressable
        onPress={artistId && !live ? () => goToArtist(artistId) : undefined}
        disabled={!artistId || !!live}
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
  const remote = useRemoteTrack();
  const version = useDevices(s => s.outputVersion);
  const localId = usePlayerStore(s => s.queue[s.index]?.occurrenceId);
  const occurrence = remote ? [version, remote.state.playId, remote.state.index, remote.id].join(':') : `${version}:${localId}`;
  // Once Up Next is down to its header, let extra-large text or a short
  // landscape window scroll without losing the output control underneath it.
  const constrained = !!remote && layout.sheetTop >= height - UPNEXT_MIN_VISIBLE;
  const Column = constrained ? ScrollView : View;
  const cover = constrained ? Math.min(80, layout.cover) : layout.cover;
  const [sleepOpen, setSleepOpen] = useState(false);
  const liveName = usePlayerStore((s) => s.liveStream?.name ?? '');

  // The lyrics / quality sheets render inside this screen (not in a native Modal), so Android back
  // closes the open sheet first instead of dismissing the whole player.
  const sheetOpen = qualityOpen || lyricsOpen || sleepOpen;
  // A transfer can arrive while the local lyrics or sleep controls are open.
  // Discard those sheets so they cannot reappear for an unrelated queue.
  if (remote && lyricsOpen) setLyricsOpen(false);
  if (remote && sleepOpen) setSleepOpen(false);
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
    .enabled(!constrained)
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

  const openDevices = () => setQualityOpen(true);

  return (
    <View style={styles.root}>
      <Animated.View style={[styles.root, pageStyle]}>
        <BlurScene overlay={<>
          {(remote || hasSong) && !live ? <UpNextSheet key={version} restingTop={layout.sheetTop} remote={remote} /> : null}
          {!remote && <LyricsSheet visible={lyricsOpen} onClose={() => setLyricsOpen(false)} />}
          <QualitySheet visible={qualityOpen} onClose={() => setQualityOpen(false)} />
          {!remote && <QueueSleepSheet visible={sleepOpen} onClose={() => setSleepOpen(false)} />}
        </>}>
        <GlowBackground variant="player" />
        <Column style={constrained ? { height: layout.sheetTop, flexGrow: 0 } : undefined}>
          <GestureDetector gesture={dismiss}>
            <View collapsable={false} style={{ paddingTop: insets.top + NP.header.topGap }}>
              <Header remote={remote} onDevices={openDevices} />
              <View style={{ height: s(NP.coverTop) }} />
              <View style={styles.center}>
                {live ? <StationArt size={cover} name={liveName} /> : <Artwork key={occurrence} size={cover} remote={remote} />}
              </View>
              <View style={{ paddingHorizontal: layout.inset, paddingTop: s(NP.titleGap) }}>
                <View onLayout={event => {
                  const next = Math.ceil(event.nativeEvent.layout.height);
                  setMetadataHeight(current => current === next ? current : next);
                }}>
                  <TrackMeta remote={remote} />
                </View>
              </View>
            </View>
          </GestureDetector>
          <View style={{ paddingHorizontal: layout.inset }}>
            <View style={{ height: s(NP.sliderGap) }} />
            {live ? <View style={styles.radioStatus}><PlaybackWaitLabel live /></View> :
              remote ? <RemoteSeek key={occurrence} state={remote.state} /> : <PlayerSeek key={occurrence} />}
            <View style={{ height: NP.transportGap }} />
            <Transport key={version} scale={s(NP.playSize) / NP.playSize} remote={remote} />
            <View style={{ height: s(NP.secondaryGap) }} />
            {remote ? (
              <Pressable onPress={openDevices} style={({ pressed }) => [styles.route, styles.output, pressed && styles.pressed]}
                accessibilityRole="button" accessibilityLabel={outputLabel(remote.state)} accessibilityHint="Choose devices"
                testID="player-output">
                <Icon name="speaker" size={19} color={PLAYER_COLORS.accent} />
                <Text style={[typography.rowTitleLarge, styles.routeLabel]} numberOfLines={1} ellipsizeMode="middle">
                  {outputStatus(remote.state, width / fontScale < 210)}
                </Text>
                <Icon name="chevronRight" size={16} color={PLAYER_COLORS.iconSoft} />
              </Pressable>
            ) : (
              <>
                <SecondaryRow onQuality={openDevices} onLyrics={() => setLyricsOpen(true)} onSleep={() => setSleepOpen(true)} />
                <PlayerError />
              </>
            )}
          </View>
        </Column>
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
  favorite: { width: 48, height: 48, marginTop: NP.header.iconCenter - 24 },
  route: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 },
  routeLabel: { flexShrink: 1, color: PLAYER_COLORS.accent },
  output: { minHeight: 48, marginVertical: (NP.secondaryHeight - 48) / 2 },
  pressed: { opacity: 0.62 },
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
