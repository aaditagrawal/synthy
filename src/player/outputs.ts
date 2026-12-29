import { create } from 'zustand';

import { offlineView, type DeviceView, type Devices } from './devices';

export const useDevices = create<DeviceView>()(() => ({ ...offlineView }));

let active: Devices | null = null;
export function sharedPlayback(): Devices | null { return active; }
export function bindDevices(next: Devices | null) {
  active?.close();
  active = next;
  useDevices.setState(offlineView);
  if (active) void active.start();
}
export function canReportPlayback() { return active?.canWrite ?? true; }
