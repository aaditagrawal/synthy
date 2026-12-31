import { NativeModule, requireOptionalNativeModule } from 'expo';
import { create } from 'zustand';

import { isOfflineNow, useNetwork } from '../downloads/network';
import { useSettings } from '../state/settings';
import { sharedPlayback, useDevices } from './outputs';
import { RemoteVolume, type VolumeFeedback } from './remoteVolume';
import { usePlayerStore } from './store';

type VolumeEvent = { route: string; direction: number; expiresAt: number };
type Events = { volumeKey: (event: VolumeEvent) => void };
declare class VolumeModule extends NativeModule<Events> {
  setRoute(route: string | null): void;
}

export const useVolumeHint = create<{ value: VolumeFeedback | null }>(() => ({ value: null }));
let dismiss: ReturnType<typeof setTimeout> | undefined;

export const volumeKeys = new RemoteVolume(() => {
  const { remote, pending } = useDevices.getState();
  const { liveStream, playIntent, isPlaying } = usePlayerStore.getState();
  const client = sharedPlayback();
  return remote && !pending && !liveStream && !playIntent && !isPlaying &&
    client?.connected && !client.receiving && !isOfflineNow() ? client : null;
}, value => {
  clearTimeout(dismiss);
  useVolumeHint.setState({ value });
  if (value) dismiss = setTimeout(() => useVolumeHint.setState({ value: null }), value.failed ? 2400 : 1400);
});

/** The module is Android-only. Other platforms keep the Devices slider. */
export function startVolumeKeys() {
  const native = requireOptionalNativeModule<VolumeModule>('SynthyVolume');
  if (!native) return;
  const listener = native.addListener('volumeKey', ({ route, direction, expiresAt }) => {
    if (expiresAt > Date.now()) volumeKeys.step(route, direction);
  });
  let previous: string | null | undefined;
  const update = () => {
    const route = volumeKeys.sync();
    if (route === previous) return;
    previous = route;
    native.setRoute(route);
  };
  const stops = [useDevices.subscribe(update), usePlayerStore.subscribe(update),
    useNetwork.subscribe(update), useSettings.subscribe(update)];
  update();
  return () => {
    for (const stop of stops) stop();
    native.setRoute(null);
    listener.remove();
    volumeKeys.cancel();
  };
}
