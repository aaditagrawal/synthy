/**
 * Global bottom chrome, mounted once by the root layout above the Stack: the mini player above the floating tab
 * bar (ui ChromeStack positions both over the bottom fade). Hidden on full-screen routes (player, auth, dev
 * gallery, playlist picker) and while a full-screen sheet holds a chrome lock.
 */
import { router, usePathname, useSegments } from 'expo-router';
import { memo, useCallback, useEffect, useState } from 'react';
import { QualitySheet } from '@/features/player/QualitySheet';
import { useDevices } from '@/player/outputs';
import { outputLabel } from '@/player/devices';
import { StyleSheet } from 'react-native';
import { Easing, useSharedValue, withTiming } from 'react-native-reanimated';

import { player, usePlayerStore, useProgressStore } from '@/player';
import { requestSearchFocus } from '@/features/search/focus';
import { useSession } from '@/state/session';
import { useUi, type TabKey } from '@/state/ui';
import { ChromeStack } from '@/ui/components/ChromeStack';
import { FloatingTabBar } from '@/ui/components/FloatingTabBar';
import { MiniPlayer } from '@/ui/components/MiniPlayer';
import { GradientView } from '@/ui/gradients';
import { Icon } from '@/ui/icons';
import { colors, MINI_PLAYER_ART_SIZE, radii } from '@/ui/tokens';
import { fractionOf } from '@/ui/seekModel';

import { useCoverSource } from './Cover';
import { activeTab, chromeVisibility, TAB_HREF, tabForPath } from './routes';


function goToTab(tab: TabKey): void {
  useUi.getState().setLastTab(tab);
  // Detail screens live in the root stack above (tabs): pop back to the tabs first, then switch tab.
  if (router.canDismiss()) router.dismissAll();
  router.navigate(TAB_HREF[tab]);
}

function openPlayer(): void {
  router.push('/player');
}

/** The progress bar consumes a shared value so playback ticks skip React and the artwork hooks. */
const NowPlayingMini = memo(function NowPlayingMini() {
  const remote = useDevices(s => s.remote ? s.live : null);
  const [open, setOpen] = useState(false);
  const devices = () => setOpen(true);
  const song = usePlayerStore((s) => s.current);
  const playIntent = usePlayerStore((s) => s.playIntent);
  const audible = usePlayerStore((s) => s.isPlaying);
  const buffering = usePlayerStore((s) => s.buffering);
  const error = usePlayerStore((s) => s.error);
  const durationSec = usePlayerStore((s) => s.durationSec || (s.current?.duration ?? 0));
  const hasNext = usePlayerStore((s) => s.index < s.queue.length - 1 || s.autoplayItems.length > 0 || s.repeat === 'all');
  const progress = useSharedValue(0);
  useEffect(() => {
    progress.set(fractionOf(useProgressStore.getState().positionSec, durationSec));
    return useProgressStore.subscribe((current, previous) => {
      if (current.positionSec === previous.positionSec) return;
      progress.set(withTiming(fractionOf(current.positionSec, durationSec), { duration: 260, easing: Easing.linear }));
    });
  }, [progress, durationSec, song?.id]);
  const cover = useCoverSource(song?.coverArt, MINI_PLAYER_ART_SIZE);
  const sheet = <QualitySheet visible={open} onClose={() => setOpen(false)} modal />;
  if (remote) return (
    <>
      <MiniPlayer
        title={remote.title || 'Loading track…'} status={outputLabel(remote)}
        artwork={<GradientView name="avatar" style={styles.stationArt}><Icon name="speaker" size={22} color={colors.text} /></GradientView>}
        progress={remote.duration ? remote.position / remote.duration : 0}
        playing={remote.playing} onPress={devices} onDevices={devices} onPlayPause={player.toggle}
        onNext={player.next} testID="mini-player-remote" />
      {sheet}
    </>
  );
  if (!song) return null;
  return (
    <>
    <MiniPlayer
      onDevices={devices}
      title={song.title}
      artist={song.displayArtist || song.artist || undefined}
      coverUri={cover.uri}
      coverCacheKey={cover.cacheKey}
      coverLocalUri={cover.localUri}
      recyclingKey={song.id}
      explicit={song.explicit}
      playing={playIntent}
      audible={audible}
      buffering={buffering}
      status={error ?? undefined}
      progress={progress}
      onPress={openPlayer}
      onPlayPause={player.toggle}
      onNext={player.next}
      nextDisabled={!hasNext}
      testID="mini-player"
    />
    {sheet}
    </>
  );
});

const StationArt = memo(function StationArt() {
  return (
    <GradientView name="avatar" style={styles.stationArt}>
      <Icon name="radio" size={22} color={colors.text} />
    </GradientView>
  );
});

/**
 * Internet radio replaces the queue's mini player while a station is on (parity W14): station name, "Internet
 * radio", play/pause and Stop. No seek line, no Next and none of the paused queue song's artwork, so nothing from
 * the music queue masquerades as a station control; Stop keeps the music queue (player.stopStream).
 */
const LiveNowPlaying = memo(function LiveNowPlaying() {
  const station = usePlayerStore((s) => s.liveStream?.name ?? null);
  const playIntent = usePlayerStore((s) => s.playIntent);
  const audible = usePlayerStore((s) => s.isPlaying);
  const buffering = usePlayerStore((s) => s.buffering);
  const error = usePlayerStore((s) => s.error);
  if (station === null) return null;
  return (
    <MiniPlayer
      title={station}
      artist="Internet radio"
      artwork={<StationArt />}
      playing={playIntent}
      audible={audible}
      buffering={buffering}
      status={error ?? undefined}
      progress={null}
      onPress={openPlayer}
      onPlayPause={player.toggle}
      playPauseLabel={playIntent ? 'Pause radio' : 'Play radio'}
      onNext={player.stopStream}
      trailingIcon="close"
      trailingLabel="Stop radio"
      accessibilityLabel={['Internet radio', station, playIntent ? null : 'Paused', error].filter(Boolean).join(', ')}
      testID="mini-player-live"
    />
  );
});

export const BottomChrome = memo(function BottomChrome() {
  const pathname = usePathname();
  const segments = useSegments();
  const signedIn = useSession((s) => s.status === 'signedIn');
  const locked = useUi((s) => s.chromeLocks > 0);
  const lastTab = useUi((s) => s.lastTab);
  const hasSong = usePlayerStore((s) => s.current !== null);
  const remote = useDevices(s => s.remote);
  const live = usePlayerStore((s) => s.liveStream !== null);

  const tabRoot = tabForPath(pathname);
  useEffect(() => {
    if (tabRoot) useUi.getState().setLastTab(tabRoot);
  }, [tabRoot]);

  const onTab = useCallback((tab: TabKey) => {
    if (tab === 'search' && tabRoot === 'search') requestSearchFocus();
    else goToTab(tab);
  }, [tabRoot]);

  if (!signedIn) return null;
  const visibility = chromeVisibility(pathname, segments, signedIn);
  return (
    <ChromeStack
      hidden={locked || !visibility.tabBar}
      // The song mini player's progress line is the seam; the live variant has none, so it keeps the hairline.
      separator={live}
      miniPlayer={!visibility.miniPlayer ? null : live ? <LiveNowPlaying /> : hasSong || remote ? <NowPlayingMini /> : null}
      tabBar={<FloatingTabBar activeTab={activeTab(pathname, lastTab)} onPress={onTab} testID="tab-bar" />}
    />
  );
});

const styles = StyleSheet.create({
  // Same footprint as the mini player's 46 pt cover.
  stationArt: { width: MINI_PLAYER_ART_SIZE, height: MINI_PLAYER_ART_SIZE, borderRadius: radii.miniArt, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
});
