// Downloads: quality and network for new downloads, the "Download liked songs" pin, what is saved on
// this device (opens /downloads) and Remove all. Writes are awaited; failures surface as toasts.

import { useState } from 'react';

import { friendlyMessage } from '@/api/errors';
import { downloads, GATE_TEXT, useDownloadSummary, useIsPinned } from '@/downloads';
import { confirmAction } from '@/features/actions/confirm';
import { openDownloads } from '@/features/library/nav';
import { settle } from '@/features/library/settle';
import { useSettings } from '@/state/settings';
import { showToast } from '@/state/ui';

import { hasAnyDownloads, removeAllMessage, savedMusicDetail, savedMusicValue } from '../libraryLogic';
import { DOWNLOAD_OVER_OPTIONS, QUALITY_CHOICES } from '../logic';
import { SettingsGroup, SettingsNote, SettingsRow, SettingsSelect, SettingsSwitch } from '../rows';

const LIKED_ID = 'all';

export default function DownloadsSection() {
  const downloadQuality = useSettings((s) => s.downloadQuality);
  const overCellular = useSettings((s) => s.downloadOverCellular);
  const autoLiked = useSettings((s) => s.autoDownloadLiked);
  const setSetting = useSettings((s) => s.set);

  const supported = useDownloadSummary((s) => s.supported);
  const gate = useDownloadSummary((s) => s.gate);
  const readyCount = useDownloadSummary((s) => s.readyCount);
  const readyBytes = useDownloadSummary((s) => s.readyBytes);
  const activeCount = useDownloadSummary((s) => s.activeCount);
  const queuedCount = useDownloadSummary((s) => s.queuedCount);
  const failedCount = useDownloadSummary((s) => s.failedCount);
  const likedPinned = useIsPinned('liked', LIKED_ID);

  // The switch follows the setting (the engine keeps setting and pin in step); while a change is
  // being applied it shows the requested state.
  const [likedBusy, setLikedBusy] = useState<boolean | null>(null);
  const [removing, setRemoving] = useState(false);

  const counts = { readyCount, readyBytes, activeCount, queuedCount, failedCount };
  const likedOn = likedBusy ?? (autoLiked || likedPinned);
  const gateText = GATE_TEXT[gate];

  if (!supported) {
    return (
      <SettingsGroup title="Downloads" footer="Saving music for offline listening works in the Android and iOS apps.">
        <SettingsRow icon="download" label="Saved music" value="Not available here" />
      </SettingsGroup>
    );
  }

  const toggleLiked = async (next: boolean) => {
    if (likedBusy !== null) return;
    setLikedBusy(next);
    // settle() instead of try/finally keeps this component compiled (PERF-05).
    const r = await settle(() => (next ? downloads.pin('liked', LIKED_ID) : downloads.unpin('liked', LIKED_ID, false)));
    setLikedBusy(null);
    showToast(
      r.ok
        ? { kind: 'success', message: next ? 'Liked songs will be saved on this device' : 'Liked songs stop downloading. Saved songs stay.' }
        : {
            kind: 'error',
            message: `${next ? 'Could not start downloading liked songs.' : 'Could not stop downloading liked songs.'} ${friendlyMessage(r.error)}`,
          },
    );
  };

  const removeAll = async () => {
    const ok = await confirmAction({
      title: 'Remove downloads?',
      message: removeAllMessage(counts, likedOn),
      confirm: 'Remove',
      destructive: true,
    });
    if (!ok) return;
    setRemoving(true);
    const r = await settle(() => downloads.removeAll());
    setRemoving(false);
    showToast(r.ok ? { kind: 'success', message: 'Downloads removed' } : { kind: 'error', message: `Could not remove downloads. ${friendlyMessage(r.error)}` });
  };

  return (
    <>
      <SettingsGroup title="New downloads" footer="Download quality is independent of streaming quality. Songs already saved keep their quality.">
        <SettingsSelect
          icon="waveform"
          label="Download quality"
          options={QUALITY_CHOICES}
          value={downloadQuality}
          onChange={(v) => setSetting('downloadQuality', v)}
          testID="settings-download-quality"
        />
        <SettingsSelect
          icon="globe"
          label="Download over"
          options={DOWNLOAD_OVER_OPTIONS}
          value={overCellular}
          onChange={(v) => setSetting('downloadOverCellular', v)}
          testID="settings-download-over"
        />
        <SettingsSwitch
          icon="heart"
          label="Download liked songs"
          description={likedOn ? 'Songs you like are saved and kept up to date.' : 'Save every song you like for offline listening.'}
          value={likedOn}
          onChange={(v) => void toggleLiked(v)}
          disabled={likedBusy !== null || removing}
          testID="settings-download-liked"
        />
      </SettingsGroup>

      <SettingsGroup
        title="On this device"
        footer={gateText && (activeCount > 0 || queuedCount > 0) ? <SettingsNote>{`Downloads: ${gateText}`}</SettingsNote> : undefined}
      >
        <SettingsRow
          icon="downloaded"
          label="Saved music"
          value={savedMusicValue(counts)}
          description={savedMusicDetail(counts)}
          onPress={openDownloads}
          accessibilityHint="Opens your downloads"
          testID="settings-saved-music"
        />
        <SettingsRow
          icon="trash"
          label="Remove all downloads"
          destructive
          onPress={() => void removeAll()}
          busy={removing}
          disabled={removing || !hasAnyDownloads(counts)}
          accessibilityHint="Deletes all saved music from this device"
          testID="settings-remove-downloads"
        />
      </SettingsGroup>
    </>
  );
}
