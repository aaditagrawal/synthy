import { isOfflineNow } from '@/downloads/network';
import { MIX_MESSAGES, runPreset, type MixPreset } from '@/mixes';
import { player } from '@/player';
import { getSettings } from '@/state/settings';

import { loadMixInput } from './mixInput';
import { emptyScopeMessage, engineScope, scopeTracks } from './mixScope';
import { reservePlayback } from './playbackIntent';

/**
 * Build a preset mix from the local library and play it in order (player shuffle stays off,
 * prior-art rule 11). Resolves with an honest message when the mix is empty, else null. The playback intent is
 * reserved before the library read, so a pause, another queue or an account switch in the meantime wins.
 * Candidates are filtered to the account, the selected library and, offline, READY downloads before the preset
 * runs (parity W13); a scope that excludes everything asks for an adjustment instead of playing other music.
 */
export async function playPreset(preset: MixPreset): Promise<string | null> {
  const intent = reservePlayback();
  try {
    const accountId = intent.accountId;
    if (!accountId) return null;
    const offline = isOfflineNow();
    const { musicFolderId } = getSettings();
    const input = await loadMixInput();
    if (!intent.current) return null;
    const tracks = scopeTracks(input.tracks, engineScope(accountId, { offline, musicFolderId }, input.tracks));
    const empty = emptyScopeMessage(input.tracks.length, tracks.length, offline, MIX_MESSAGES.emptyLibrary);
    if (empty) return empty;
    const outcome = runPreset(preset, {
      tracks,
      history: input.history,
      ctx: { learnFromHistory: getSettings().personalizedMixes },
      accountId,
    });
    if (!outcome.result.songIds.length) return outcome.message ?? MIX_MESSAGES.error;
    if (!intent.current) return null;
    intent.release();
    await player.playMix(outcome.result, { kind: 'mix', id: preset.id, title: preset.title });
    return null;
  } finally {
    intent.release();
  }
}
