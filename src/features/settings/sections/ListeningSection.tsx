// Listening: on-device learning for mixes, play reports to Navidrome, play queue sync, and clearing
// the local listening history. Learning and play reports stay separate switches (prior-art f.2);
// clearing asks first and is disabled when there is nothing to clear.

import { useState } from 'react';

import { clearHistory, useHistoryCount } from '@/db';
import { confirmAction } from '@/features/actions/confirm';
import { settle } from '@/features/library/settle';
import { useSettings } from '@/state/settings';
import { showToast } from '@/state/ui';

import { canClearHistory, historyValueLabel, personalizedMixesFooter } from '../playbackLogic';
import { SettingsGroup, SettingsNote, SettingsRow, SettingsSwitch } from '../rows';

function HistoryGroup() {
  const history = useHistoryCount();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const count = history.data;
  const readFailed = !!history.error && count === undefined;
  const clearable = canClearHistory(count);
  const value = readFailed ? 'Unavailable' : historyValueLabel(count);

  const clear = async () => {
    if (busy || !clearable) return;
    const ok = await confirmAction({
      title: 'Clear history?',
      message: 'Your listening history on this device is deleted. Plays already reported to Navidrome stay there.',
      confirm: 'Clear',
      destructive: true,
    });
    if (!ok) return;
    setBusy(true);
    setError(null);
    // settle() instead of try/finally keeps this component compiled (PERF-05).
    const r = await settle(clearHistory);
    setBusy(false);
    if (r.ok) {
      showToast({ kind: 'success', message: 'Listening history cleared.' });
      return;
    }
    if (__DEV__) console.warn('clearHistory failed', r.error);
    const message = 'Could not clear history. Try again.';
    setError(message);
    showToast({ kind: 'error', message, action: { label: 'Retry', onPress: () => void clear() } });
    // The delete may have partly run: re-read so the count shown is the real one.
    history.reload();
  };

  return (
    <SettingsGroup
      title="History"
      footer={
        error ? (
          <SettingsNote tone="danger">{error}</SettingsNote>
        ) : readFailed ? (
          <SettingsNote tone="danger">Listening history could not be read.</SettingsNote>
        ) : (
          'Stored on this device only.'
        )
      }
    >
      <SettingsRow
        icon="trash"
        label="Clear listening history"
        value={value}
        destructive={clearable}
        disabled={!clearable}
        busy={busy || (history.loading && count === undefined && !readFailed)}
        onPress={() => void clear()}
        accessibilityHint="Asks before deleting"
        testID="settings-clear-history"
      />
      {readFailed ? (
        <SettingsRow
          icon="refresh"
          label="Try again"
          onPress={history.reload}
          chevron={false}
          busy={history.loading}
          testID="settings-history-retry"
        />
      ) : null}
    </SettingsGroup>
  );
}

export default function ListeningSection() {
  const personalizedMixes = useSettings((s) => s.personalizedMixes);
  const sendPlayReports = useSettings((s) => s.sendPlayReports);
  const syncPlayQueue = useSettings((s) => s.syncPlayQueue);
  const setSetting = useSettings((s) => s.set);

  return (
    <>
      <SettingsGroup title="Recommendations" footer={personalizedMixesFooter(personalizedMixes)}>
        <SettingsSwitch
          icon="mix"
          label="Personalized mixes"
          description="Use your listening history."
          value={personalizedMixes}
          onChange={(v) => setSetting('personalizedMixes', v)}
          testID="settings-personalized-mixes"
        />
      </SettingsGroup>

      <SettingsGroup
        title="Server"
        footer={sendPlayReports ? undefined : 'Plays made while reports are off are not sent later.'}
      >
        <SettingsSwitch
          icon="server"
          label="Send play reports"
          description="To your Navidrome account."
          value={sendPlayReports}
          onChange={(v) => setSetting('sendPlayReports', v)}
          testID="settings-send-play-reports"
        />
        <SettingsSwitch
          icon="queue"
          label="Sync play queue across devices"
          description="Save your queue to Navidrome and offer to continue on another device."
          value={syncPlayQueue}
          onChange={(v) => setSetting('syncPlayQueue', v)}
          testID="settings-sync-play-queue"
        />
      </SettingsGroup>

      <HistoryGroup />
    </>
  );
}
