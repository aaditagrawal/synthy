// Playback: stream quality per connection, autoplay similar, volume, spatial stereo, speed and the
// sleep timer. Every row shows its current, confirmed value; changes apply immediately (the player
// subscribes to settings), the sleep timer and speed go through the player itself. Preload next song,
// gapless and crossfade stay hidden until the player honours them (playbackLogic PLAYER_HONOURS).

import { requireOptionalNativeModule } from 'expo';
import { useEffect, useState } from 'react';
import { Platform } from 'react-native';

import { useNetwork } from '@/downloads/network';
import { QualitySheet } from '@/features/player/QualitySheet';
import { player, usePlaybackQualityInfo, usePlayerStore, useSleepTimer } from '@/player';
import { canEditQueue, useDevices } from '@/player/outputs';
import { useSettings, type QualityPreset, type ReplayGainMode } from '@/state/settings';
import { showToast } from '@/state/ui';

import { REPLAY_GAIN_OPTIONS, rateLabel, type SleepChoice } from '../logic';
import {
  PLAYER_HONOURS,
  activeStreamNetwork,
  effectiveRate,
  nextCountdownTickMs,
  qualityNowLabel,
  rateChoices,
  sleepChoices,
  sleepSheetValue,
  sleepStatus,
  sleepToast,
  sleepValueLabel,
  streamQualityChoices,
  streamQualityFooter,
} from '../playbackLogic';
import { SettingsGroup, SettingsRow, SettingsSelect, SettingsSwitch } from '../rows';
import {
  SPATIAL_STEREO_OPTIONS,
  readSpatialStereo,
  setSpatialStereo,
  type SpatialStereoBridge,
  type SpatialStereoMode,
} from '../spatialStereo';

const stereo = Platform.OS === 'android' ? requireOptionalNativeModule<SpatialStereoBridge>('ExpoAudio') : null;

/** Mirrors player/source.ts OPUS_SUPPORTED (AVPlayer cannot decode Ogg Opus). */
const OPUS_SUPPORTED = Platform.OS !== 'ios';

/**
 * Current time for a live countdown to `endsAt`: re-renders right after each whole-second boundary while
 * a timer runs, and not at all otherwise. State is only set from timer callbacks (no sync setState in
 * the effect body).
 */
function useCountdownNow(endsAt: number | null): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (endsAt === null) return;
    let id: ReturnType<typeof setTimeout> | null = null;
    const tick = () => {
      const t = Date.now();
      setNow(t);
      id = t < endsAt ? setTimeout(tick, nextCountdownTickMs(endsAt, t)) : null;
    };
    id = setTimeout(tick, 0);
    return () => {
      if (id !== null) clearTimeout(id);
    };
  }, [endsAt]);
  return now;
}

function StreamQualityGroup() {
  const wifi = useSettings((s) => s.streamQualityWifi);
  const cellular = useSettings((s) => s.streamQualityCellular);
  const offlineMode = useSettings((s) => s.offlineMode);
  const setSetting = useSettings((s) => s.set);
  const online = useNetwork((s) => s.online);
  const type = useNetwork((s) => s.type);
  const metered = useNetwork((s) => s.metered);
  const known = useNetwork((s) => s.known);
  const quality = usePlaybackQualityInfo();
  const active = activeStreamNetwork({ online, type, metered, known, offlineMode });
  const remote = useDevices(s => s.remote);
  const nowPlaying = remote ? null : qualityNowLabel(quality);
  const choices = streamQualityChoices(OPUS_SUPPORTED);

  return (
    <SettingsGroup title="Stream quality" footer={streamQualityFooter({ opusSupported: OPUS_SUPPORTED, offlineMode })}>
      <SettingsSelect<QualityPreset>
        icon="waveform"
        label="On Wi-Fi"
        description={active === 'wifi' ? 'In use now' : undefined}
        sheetTitle="Stream quality on Wi-Fi"
        options={choices}
        value={wifi}
        onChange={(v) => setSetting('streamQualityWifi', v)}
        testID="settings-stream-wifi"
      />
      <SettingsSelect<QualityPreset>
        icon="waveform"
        label="On mobile data"
        description={active === 'cellular' ? 'In use now' : undefined}
        sheetTitle="Stream quality on mobile data"
        options={choices}
        value={cellular}
        onChange={(v) => setSetting('streamQualityCellular', v)}
        testID="settings-stream-cellular"
      />
      {nowPlaying ? (
        <SettingsRow icon="music" label="Playing now" value={nowPlaying} valuePosition="below" testID="settings-quality-now" />
      ) : null}
    </SettingsGroup>
  );
}

function PlaybackGroup() {
  const preloadNext = useSettings((s) => s.preloadNext);
  const gapless = useSettings((s) => s.gapless);
  const autoplaySimilar = useSettings((s) => s.autoplaySimilar);
  const setSetting = useSettings((s) => s.set);

  return (
    <SettingsGroup title="Playback">
      {PLAYER_HONOURS.preloadNext ? (
        <SettingsSwitch
          icon="downloadAlt"
          label="Preload next song"
          description="On Wi-Fi and mobile data."
          value={preloadNext}
          onChange={(v) => setSetting('preloadNext', v)}
          testID="settings-preload-next"
        />
      ) : null}
      {PLAYER_HONOURS.gapless ? (
        <SettingsSwitch
          icon="queue"
          label="Gapless playback"
          description="No pause between songs."
          value={gapless}
          onChange={(v) => setSetting('gapless', v)}
          testID="settings-gapless"
        />
      ) : null}
      <SettingsSwitch
        icon="radio"
        label="Autoplay similar songs"
        description="When the queue ends, keep playing similar songs from your server."
        value={autoplaySimilar}
        onChange={(v) => setSetting('autoplaySimilar', v)}
        testID="settings-autoplay-similar"
      />
    </SettingsGroup>
  );
}

function SoundGroup() {
  const remote = useDevices(s => s.remote);
  const version = useDevices(s => s.outputVersion);
  const replayGain = useSettings((s) => s.replayGain);
  const [spatialMode, setSpatialMode] = useState(() => readSpatialStereo(stereo));
  // Show the speed the player really uses (it clamps to 0.5x-2x; settings allow a persisted 3x).
  const rate = effectiveRate(useSettings((s) => s.playbackRate));
  const setSetting = useSettings((s) => s.set);

  return (
    <SettingsGroup title="Sound">
      <SettingsSelect<ReplayGainMode>
        icon="sliders"
        label="Match song volume"
        description="Uses ReplayGain tags when the file has them."
        options={REPLAY_GAIN_OPTIONS}
        value={replayGain}
        onChange={(v) => setSetting('replayGain', v)}
        testID="settings-replay-gain"
      />
      {spatialMode !== null ? (
        <SettingsSelect<SpatialStereoMode>
          icon="waveform"
          label="Spatial stereo"
          description="Widen stereo playback on this device only."
          options={SPATIAL_STEREO_OPTIONS}
          value={spatialMode}
          onChange={(next) => {
            const applied = setSpatialStereo(stereo, next);
            setSpatialMode(applied);
            if (applied !== next) showToast({ kind: 'error', message: 'Could not change spatial stereo.' });
          }}
          testID="settings-spatial-stereo"
        />
      ) : null}
      <SettingsSelect<number>
        key={version}
        icon="speed"
        label="Playback speed"
        disabled={remote}
        description={remote ? 'Set on the playing device' : undefined}
        options={rateChoices(rate)}
        value={rate}
        valueLabel={rateLabel(rate)}
        onChange={(v) => { if (canEditQueue(version)) player.setRate(v); }}
        testID="settings-playback-speed"
      />
    </SettingsGroup>
  );
}

function SleepTimerGroup() {
  const radio = usePlayerStore(s => s.liveStream);
  const version = useDevices(s => s.outputVersion);
  const remote = useDevices(s => s.remote) && !radio;
  const timer = useSleepTimer();
  const now = useCountdownNow(timer.endsAt);
  const status = sleepStatus(timer, now);

  const choose = (choice: SleepChoice) => {
    if (radio !== usePlayerStore.getState().liveStream || (!radio && !canEditQueue(version))) return;
    player.setSleepTimer(choice);
    showToast({ kind: 'info', message: sleepToast(choice) });
  };

  return (
    <SettingsGroup
      title="Sleep timer"
      footer={status === 'off' ? undefined : 'The queue is kept when the timer stops playback.'}
    >
      <SettingsSelect<SleepChoice>
        key={version}
        icon={status === 'off' ? 'sleep' : 'timer'}
        label="Sleep timer"
        disabled={remote}
        description={remote ? 'Set on the playing device' : undefined}
        options={sleepChoices(status)}
        value={sleepSheetValue(timer, now)}
        valueLabel={sleepValueLabel(timer, now)}
        onChange={choose}
        testID="settings-sleep-timer"
      />
    </SettingsGroup>
  );
}

export default function PlaybackSection() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <SettingsGroup title="Output">
        <SettingsRow label="Devices" icon="speaker" description="Move playback or play together" onPress={() => setOpen(true)} testID="settings-devices" />
      </SettingsGroup>
      <QualitySheet modal visible={open} onClose={() => setOpen(false)} />
      <StreamQualityGroup />
      <PlaybackGroup />
      <SoundGroup />
      <SleepTimerGroup />
    </>
  );
}
