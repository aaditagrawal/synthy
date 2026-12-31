import { requireNativeModule } from 'expo';
import { onNetworkAllowed, onNetworkBlocked } from '../api/networkPolicy';
import { currentAccountId, dbEpoch, subscribe } from '../db/core';
import { readNetworkNow, useNetwork } from '../downloads/network';
import { hydrateSession, useSession } from '../state/session';
import { kv } from '../state/storage';
import { parsePlayback, playbackStorageKey } from '../player/persist';
import { canSkipNext } from '../player/devices';
import { sharedPlayback, useDevices } from '../player/outputs';
import { usePlayerStore } from '../player/store';
import { browse, getItem, isGenericVoice, onMissingCarArtwork, queueTarget, resolvePlayback, resumeItem, resumeMediaId, search, type CarItem, type CarVoice } from './catalog';

export interface CarRequest {
  requestId: string;
  action: 'browse' | 'search' | 'searchCount' | 'item' | 'select' | 'selectSearch' | 'play' | 'pause' | 'stop' | 'next' | 'previous' | 'seek'
    | 'shuffle' | 'repeat' | 'resumeItem';
  value: string;
  voice?: CarVoice;
  offset: number;
  limit: number;
}

const bridge = requireNativeModule<{
  finishAutoRequest(id: string, items: string, errorCode: number): void;
  isAutoRequestPending(id: string): boolean;
  invalidateAutoLibrary(scope: string): void;
  setAutoPlaybackModes(shuffle: boolean, repeat: string): void;
}>('ExpoAudio');

// Register only once Android Auto has actually used the library. Coalesce sync writes
// so a subscribed screen doesn't reload for each changed row.
let changed: ReturnType<typeof setTimeout> | undefined;
const invalidations = new Set<string>();
function invalidateSoon(scope: 'all' | 'artwork' | 'history' | 'queue') {
  invalidations.add(scope);
  changed ??= setTimeout(() => {
    changed = undefined;
    bridge.invalidateAutoLibrary(invalidations.has('all') ? 'all' : [...invalidations].join(','));
    invalidations.clear();
  }, 350);
}
subscribe(['songs', 'albums', 'artists', 'genres', 'playlists', 'playlist_entries', 'starred', 'downloaded'], () => invalidateSoon('all'));
subscribe(['artwork_cache'], () => invalidateSoon('artwork'));
subscribe(['history'], () => invalidateSoon('history'));
useSession.subscribe((state, previous) => {
  if (state.activeAccountId !== previous.activeAccountId || state.status !== previous.status) invalidateSoon('all');
});
onNetworkAllowed(() => invalidateSoon('all'));
onNetworkBlocked(() => invalidateSoon('all'));
// Now Playing shows the phone's shuffle and repeat state. Home and Up next follow a newly loaded queue.
bridge.setAutoPlaybackModes(usePlayerStore.getState().shuffle, usePlayerStore.getState().repeat);
usePlayerStore.subscribe((state, previous) => {
  if (state.shuffle !== previous.shuffle || state.repeat !== previous.repeat) bridge.setAutoPlaybackModes(state.shuffle, state.repeat);
  if (state.queue !== previous.queue || state.index !== previous.index) invalidateSoon('queue');
});
useDevices.subscribe((state, previous) => {
  if (state.remote !== previous.remote) invalidateSoon('queue');
});
// Pages never wait for artwork. Each fetched batch invalidates artwork_cache, so the car reloads its lists.
onMissingCarArtwork(covers => {
  const account = currentAccountId();
  if (account) void import('../artwork/runtime').then(({ fetchCarArtwork }) => fetchCarArtwork(account, covers)).catch(() => undefined);
});

const unavailable = -6;
const invalid = -3;
const signedOut = -102;

async function transport(
  { action, value, voice }: CarRequest,
  accountId: string,
  current: () => boolean,
): Promise<number> {
  const [{ controller }, { downloads }, { usePlayerStore }] = await Promise.all([
    import('../player/controller'), import('../downloads/manager'), import('../player/store'),
  ]);
  await downloads.init();
  if (!current()) return unavailable;
  await controller.init();
  if (!current()) return unavailable;

  const state = usePlayerStore.getState();
  // A speaker can be controlled without a local queue. A Media3 Play in
  // that state must not select an unrelated library item as a fallback.
  const devices = state.liveStream ? null : sharedPlayback();
  const remote = devices?.controller ? devices.live : null;
  const resume = !!remote || state.queue.length > 0 || !!state.liveStream;
  switch (action) {
    case 'play':
      if (resume) { controller.play(); return 0; }
      break;
    case 'selectSearch':
      if (resume && isGenericVoice(value, voice)) return 0;
      break;
    case 'select': {
      if (value === resumeMediaId(accountId)) return resume ? 0 : invalid;
      // Up next rows move within the current queue. Media3 sends Play next if the car asked for it.
      const target = queueTarget(value);
      if (target !== null) {
        if (remote) return unavailable;
        controller.skipTo(target);
        return 0;
      }
      break;
    }
    case 'shuffle':
    case 'repeat':
      if (remote) return unavailable;
      if (action === 'shuffle') controller.setShuffle(!state.shuffle);
      else controller.cycleRepeat();
      return 0;
    case 'pause': controller.pause(); return 0;
    case 'next':
      if (remote && !canSkipNext(remote)) return unavailable;
      controller.next();
      return 0;
    case 'previous': controller.previous(); return 0;
    case 'stop':
      if (devices?.managed) controller.pause();
      else controller.stop();
      return 0;
    case 'seek': {
      const ms = Number(value);
      if (!value || !Number.isFinite(ms) || ms < 0 || !(remote ? remote.duration > 0 : state.canSeek)) return invalid;
      await controller.seekTo(ms / 1000);
      return 0;
    }
    default: return invalid;
  }

  const intent = controller.reserveIntent();
  const selection = await resolvePlayback(action === 'select' ? { mediaId: value } : { query: value, voice });
  if (!selection || selection.accountId !== accountId) return invalid;
  if (!controller.isIntentCurrent(intent) || !current()) return unavailable;
  // Prepare never produces audio. Media3 sends a subsequent play for playFromMediaId/search.
  const preparation = controller.playSongs(selection.songIds, selection.shuffle ? undefined : selection.startIndex,
    selection.context, { startPaused: true, shuffle: selection.shuffle });
  // playSongs synchronously takes ownership of this queue before it prepares its native window.
  const preparationIntent = controller.intentToken;
  await preparation;
  if (!current() || !controller.isIntentCurrent(preparationIntent) || (!remote && usePlayerStore.getState().error)) return unavailable;
  if (action === 'play') controller.play();
  return 0;
}

export async function handleCarRequest(request: CarRequest): Promise<void> {
  let items: CarItem[] = [];
  let code = 0;
  const { requestId, action, value, offset, limit } = request;
  try {
    await hydrateSession();
    if (!useNetwork.getState().known) await readNetworkNow();
    const session = useSession.getState();
    const accountId = session.account?.id ?? null;
    const epoch = dbEpoch();
    const current = () => epoch === dbEpoch() && accountId === currentAccountId() &&
      accountId === (useSession.getState().account?.id ?? null) && bridge.isAutoRequestPending(requestId);

    if (!current() || session.status === 'loading') code = unavailable;
    else if (action === 'browse') items = await browse(value, offset, limit);
    else if (action === 'item' && (!accountId || value !== resumeMediaId(accountId))) {
      const item = await getItem(value);
      if (item) items = [item];
      else code = invalid;
    } else if (!accountId) code = signedOut;
    else if (action === 'search' || action === 'searchCount') items = await search(value, offset, limit);
    else if (action === 'resumeItem' || action === 'item') {
      // At boot read the saved position without creating a player. While controlling
      // a room, the Resume item must describe the song that Play will actually start.
      const { remote, live, outputVersion } = useDevices.getState();
      const room = remote && !usePlayerStore.getState().liveStream ? live : null;
      const saved = room ? null : parsePlayback(kv.getSync(playbackStorageKey(accountId)), accountId);
      const songId = room ? room.queue.split(',')[room.index] : saved?.model.items[saved.model.index]?.songId;
      const item = songId && await resumeItem(accountId, songId, room ? room.position / 1000 : saved?.positionSec ?? 0);
      if (item && useDevices.getState().outputVersion === outputVersion) items = [item];
      else if (action === 'item') code = invalid;
    }
    else code = await transport(request, accountId, current);
    if (!current()) { items = []; code = unavailable; }
  } catch {
    // Native controllers must never receive exceptions containing authenticated URLs.
    items = [];
    code = unavailable;
  } finally {
    const payload = action === 'searchCount' ? String(items.length) : JSON.stringify(items);
    bridge.finishAutoRequest(requestId, payload, code);
  }
}
