import { create } from 'zustand';

import { offlineView, type DeviceView, type Devices } from './devices';

// A queued gesture or async library lookup belongs to the player on screen when it began.
// Progress reports keep the same version. Switching away and back invalidates the old gesture.
export const useDevices = create<DeviceView & { outputVersion: number }>()(() => ({ ...offlineView, outputVersion: 0 }));

export function presentDevices(view: DeviceView) {
  const { live, outputVersion } = useDevices.getState();
  const changed = live?.me !== view.live?.me || live?.owner !== view.live?.owner || live?.epoch !== view.live?.epoch;
  useDevices.setState({ ...view, outputVersion: changed ? outputVersion + 1 : outputVersion });
  return changed;
}

let active: Devices | null = null;
interface TransportEvents {
  onCommand(): void;
  onFailure(message: string): void;
}
let transport: TransportEvents | undefined;
export function sharedPlayback(): Devices | null { return active; }
export function bindDevices(next: Devices | null, events?: TransportEvents) {
  active?.close();
  active = next;
  transport = events;
  presentDevices(offlineView);
  if (active) void active.start();
}
export function canReportPlayback() { return active?.canWrite ?? true; }

export function canEditQueue(version?: number) {
  const view = useDevices.getState();
  return !view.remote && !active?.controller && (version === undefined || version === view.outputVersion);
}

export function sharedSeekPosition(seconds: number, durationMs: number): number | null {
  if (!Number.isFinite(seconds) || !Number.isFinite(durationMs) || durationMs < 1) return null;
  return Math.max(0, Math.min(Math.floor(durationMs) - 1, Math.round(seconds * 1000)));
}

// Transport is also available with Devices closed. A failed command must never fall
// through to the local player or leave its only explanation inside the device sheet.
export async function sendTransport(client: Pick<Devices, 'command'>, op: string, fields?: Record<string, string | number>) {
  if (client === active) transport?.onCommand();
  const accepted = await (fields ? client.command(op, fields) : client.command(op)).catch(() => false);
  if (!accepted && client === active) {
    transport?.onFailure(op === 'pause' ? 'Pause not confirmed. Check Devices.' :
      op === 'seek' ? 'Seek not confirmed. Try again.' : 'Playback change not confirmed. Check Devices.');
  }
  return accepted;
}
