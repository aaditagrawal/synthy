// Shared state is authoritative on a controller. Local player state may still describe
// an unrelated song, or no song at all.
import type { SongRow } from '@/db/types';
import { canSkipNext, outputName, type Device, type Devices, type Live } from '@/player/devices';
import { sendTransport, sharedSeekPosition } from '@/player/outputs';

function localType(state: Live) {
  const icon = deviceIcon(state.devices.find(item => item.id === state.me)?.app ?? '');
  return icon === 'phone' ? 'phone' : icon === 'globe' ? 'browser' : 'device';
}

export function outputStatus(state: Live, compact = false): string {
  const place = state.outputs.length > 1
    ? state.outputs.length + ' devices'
    : state.outputs[0] === state.me ? 'this ' + localType(state) : outputName(state, state.outputs[0]);
  return (compact ? 'On ' : state.playing ? 'Playing on ' : 'Paused on ') + place;
}

export function deviceName(state: Live, id: string) {
  return id === state.me ? 'This ' + localType(state) : outputName(state, id);
}

export function deviceIcon(app: string) {
  if (/android|ios/i.test(app)) return 'phone';
  if (/crinkle|desktop/i.test(app)) return 'monitor';
  if (/web|browser/i.test(app)) return 'globe';
  return 'speaker';
}

// Give this phone and the current outputs priority only when the sheet opens.
// New discoveries append. Group edits must not reorder controls under the finger.
export function deviceOrder(state: Live, previous?: string[]) {
  const ids = new Set(previous ?? [state.me, ...state.outputs]);
  for (const item of state.devices) ids.add(item.id);
  return [...ids];
}

export function deviceStatus(state: Live, item: Device) {
  if (state.move && state.target === item.id) return state.joining ? 'Joining…' : 'Moving…';
  if (state.outputs.includes(item.id)) return state.playing ? 'Playing' : 'Paused';
  return state.owner && !state.move ? 'Move here' : item.app;
}

export function playingSeparately(state: Live, localIntent: boolean) {
  return localIntent && !!state.owner && state.owner !== state.me && !state.outputs.includes(state.me) &&
    state.target !== state.me;
}

// Keep every device's slot the same height when it joins, leaves or starts
// reporting gain. With large text the volume rail gets the full width.
export function deviceRowLayout(width: number, fontScale: number) {
  const scale = Math.max(1, fontScale);
  const stacked = width / scale < 285;
  const wrap = width / scale < 225;
  const nameHeight = Math.max(52, Math.ceil((wrap ? 62 : 41) * scale));
  return { stacked, wrap, rowHeight: nameHeight + (stacked ? 96 : 48) + 4 };
}

export type Choice = 'move' | 'join' | 'leave' | 'solo' | 'cancel';

export function choices(state: Live, id: string): Choice[] {
  if (!state.owner || !state.devices.some(d => d.id === id)) return [];
  if (state.move) return id === state.target ? ['cancel'] : [];
  if (!state.outputs.includes(id)) return ['move', 'join'];
  if (state.outputs.length <= 1) return [];
  return state.outputs.length === 2 ? ['leave'] : ['solo', 'leave'];
}

type Client = Pick<Devices, 'live' | 'command'>;

function sameRoom(client: Client | null, seen: Live) {
  const now = client?.live;
  return now && now.me === seen.me && now.epoch === seen.epoch && now.owner === seen.owner ? now : null;
}

// A press may finish after a new owner, new group, cancelled connection or account
// change. Never turn a stale tap on a destination into "play only here".
export function chooseDevice(client: Client | null, seen: Live, choice: Choice, id: string) {
  const now = sameRoom(client, seen);
  if (!client || !now || seen.move !== now.move || !choices(seen, id).includes(choice) || !choices(now, id).includes(choice)) return;
  if (choice === 'cancel') return client.command('cancel');
  if ((choice === 'solo' || choice === 'move') &&
    (seen.outputs.length !== now.outputs.length || seen.outputs.some(x => !now.outputs.includes(x)))) return;
  return client.command(choice === 'solo' ? 'move' : choice, { target: id });
}

export function adjustVolume(client: Client | null, seen: Live, device: Device, level: number, requested: number | null = null) {
  const now = sameRoom(client, seen);
  if (!client || !now || !seen.outputs.includes(device.id) || !now.outputs.includes(device.id) || !Number.isFinite(level)) return;
  const target = now.devices.find(d => d.id === device.id);
  if (!target || target.volume < 0) return;
  const volume = Math.min(100, Math.max(0, Math.round(level)));
  // A second drag can return to the old value before the previous request is acknowledged.
  if (volume !== (requested ?? target.volume)) return client.command('volume', { target: target.id, volume });
}

export function trackInfo(state: Live, ids: string[], resolved: SongRow | null | undefined) {
  const id = ids[state.index];
  const row = resolved?.id === id ? resolved : undefined;
  return {
    state, id, ids, row,
    title: state.title || row?.title || 'Loading track…',
    artist: state.artist || row?.displayArtist || row?.artist || '',
    hasNext: !!id && (state.index + 1 < ids.length || state.repeat === 'all'),
  };
}

export type RemoteTrack = ReturnType<typeof trackInfo>;

export function sameOccurrence(current: Live | null | undefined, seen: Live) {
  return !!current && current.me === seen.me && current.owner === seen.owner && current.epoch === seen.epoch &&
    current.playId === seen.playId && current.index === seen.index && current.queue === seen.queue;
}

export function remoteControl(client: Client | null, seen: Live, op: 'toggle' | 'next' | 'previous' | 'skip' | 'seek', value?: number) {
  const current = client?.live;
  if (!client || !current || !sameOccurrence(current, seen)) return;
  if (op === 'toggle') return sendTransport(client, seen.playing ? 'pause' : 'play');
  if (op === 'next' && !canSkipNext(current)) return;
  if (op === 'next' || op === 'previous') return sendTransport(client, op);
  if (value == null || !Number.isFinite(value)) return;
  if (op === 'skip') {
    if (!Number.isInteger(value) || value < 0 || value >= seen.queue.split(',').length) return;
    return sendTransport(client, 'skip', { index: value });
  }
  // The v1 protocol uses milliseconds and excludes the exact end of a track.
  if (seen.duration <= 0) return;
  const position = sharedSeekPosition(value, current.duration);
  if (position !== null) return sendTransport(client, 'seek', { position });
}
