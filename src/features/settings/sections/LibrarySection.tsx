// Library: which server library (music folder) Synthy shows, Sync now with the last sync time and
// live progress, cache maintenance, and Offline mode. Sync never rejects; its failure stays visible here
// until the next sync succeeds.

import { useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { friendlyMessage, isAbortError } from '@/api/errors';
import { useFolders } from '@/cache/displayMetadata';
import type { ScanStatus } from '@/api/types';
import { cancelSync, syncLibrary, useSyncStore } from '@/db';
import { useNetwork } from '@/downloads';
import { confirmAction } from '@/features/actions/confirm';
import { ProgressBar } from '@/features/library/kit';
import { settle } from '@/features/library/settle';
import { useCacheMaintenance } from '@/cache/maintenance';
import { useSession } from '@/state/session';
import { useSettings } from '@/state/settings';
import { showToast } from '@/state/ui';
import { spacing } from '@/ui';

import { musicFolderLabel, musicFolderOptions, scanFinished, scanStatusValue, syncView } from '../libraryLogic';
import { SettingsGroup, SettingsNote, SettingsRow, SettingsSelect, SettingsSwitch, useNow } from '../rows';
import { CacheControls } from '../CacheControls';

/** Waits for a running sync to stop (after cancelSync) so the next one uses the new settings. */
async function restartSync(opts: { force?: boolean } = {}): Promise<void> {
  if (useSyncStore.getState().running) {
    cancelSync();
    await syncLibrary(); // returns the in-flight (now aborting) sync
  }
  await syncLibrary(opts);
}

const SCAN_POLL_MS = 3_000;

/**
 * Server scan (parity W19): status for everyone, Quick / Full scan for admins only. While a scan runs
 * the status is polled; when it finishes the library syncs so new music shows up. Failures stay on
 * screen with Try again.
 */
function ServerScan({ offline }: { offline: boolean }) {
  const client = useSession((s) => s.client);
  const accountId = useSession((s) => s.account?.id ?? null);
  const knownAdmin = useSession((s) => s.account?.isAdmin);
  const now = useNow();
  const [status, setStatus] = useState<{ accountId: string; value: ScanStatus } | null>(null);
  const [probe, setProbe] = useState<{ accountId: string; isAdmin: boolean } | null>(null);
  const [failure, setFailure] = useState<{ accountId: string; message: string } | null>(null);
  const [starting, setStarting] = useState<'quick' | 'full' | null>(null);
  const [tick, setTick] = useState(0);
  /** Last status seen, to notice a running scan finishing (outside React state: it triggers a sync). */
  const lastScan = useRef<{ accountId: string; value: ScanStatus } | null>(null);

  const scan = status && status.accountId === accountId ? status.value : null;
  const error = failure && failure.accountId === accountId ? failure.message : null;
  const isAdmin = knownAdmin ?? (probe && probe.accountId === accountId ? probe.isAdmin : false);
  const scanning = !!scan?.scanning;

  // Status read (and polling while a scan runs). A finished scan triggers a library sync.
  useEffect(() => {
    if (!client || !accountId || offline) return;
    const ctrl = new AbortController();
    const timer = setTimeout(
      () => {
        client
          .getScanStatus({ signal: ctrl.signal, timeoutMs: 15_000 })
          .then((next) => {
            if (ctrl.signal.aborted) return;
            const prev = lastScan.current?.accountId === accountId ? lastScan.current.value : null;
            if (scanFinished(prev, next)) void syncLibrary();
            lastScan.current = { accountId, value: next };
            setStatus({ accountId, value: next });
            setFailure(null);
          })
          .catch((e: unknown) => {
            if (!ctrl.signal.aborted && !isAbortError(e)) setFailure({ accountId, message: friendlyMessage(e) });
          });
      },
      // Cadence comes from the interval below; each tick reads once.
      0,
    );
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [client, accountId, offline, tick]);

  // Keep polling while the server reports a running scan.
  useEffect(() => {
    if (!scanning || offline) return;
    const id = setInterval(() => setTick((t) => t + 1), SCAN_POLL_MS);
    return () => clearInterval(id);
  }, [scanning, offline]);

  // Accounts saved before admin detection existed: ask once.
  useEffect(() => {
    if (!client || !accountId || knownAdmin !== undefined || offline) return;
    let alive = true;
    client
      .getUser()
      .then((u) => {
        if (alive) setProbe({ accountId, isAdmin: u.adminRole === true });
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [client, accountId, knownAdmin, offline]);

  const start = async (full: boolean) => {
    if (!client || !accountId || starting || scanning) return;
    if (full) {
      const ok = await confirmAction({
        title: 'Run a full scan?',
        message: 'Navidrome rereads the tags of every file. On a large library this can take a long time and keeps the server busy.',
        confirm: 'Full scan',
      });
      if (!ok) return;
    }
    setStarting(full ? 'full' : 'quick');
    // settle() instead of try/finally keeps this component compiled (PERF-05).
    const r = await settle(() => client.startScan(full));
    setStarting(null);
    if (r.ok) {
      lastScan.current = { accountId, value: { ...r.value, scanning: true } };
      setStatus(lastScan.current);
      setFailure(null);
      setTick((t) => t + 1);
      return;
    }
    const message = friendlyMessage(r.error);
    setFailure({ accountId, message });
    showToast({ kind: 'error', message: `Could not start the scan. ${message}`, action: { label: 'Try again', onPress: () => void start(full) } });
  };

  if (!client) return null;
  const footer = error ? (
    <SettingsNote tone="danger">{error}</SettingsNote>
  ) : scan?.error && !scanning ? (
    <SettingsNote tone="danger">{`The last scan failed: ${scan.error}`}</SettingsNote>
  ) : offline ? (
    <SettingsNote>Connect to see the server’s scan status.</SettingsNote>
  ) : !isAdmin ? (
    <SettingsNote>Only a Navidrome admin can start a scan.</SettingsNote>
  ) : (
    <SettingsNote>Quick scan picks up new and changed files. Full scan rereads every file. The library syncs when a scan ends.</SettingsNote>
  );

  return (
    <SettingsGroup title="Server scan" footer={footer}>
      <SettingsRow
        icon="server"
        label="Scan status"
        value={scan ? scanStatusValue(scan, now) : error ? 'Unavailable' : offline ? null : ''}
        // "Last scan 5 min ago · 2,431 files" does not fit beside the label on a phone.
        valuePosition="below"
        busy={!scan && !error && !offline}
        onPress={error && !offline ? () => setTick((t) => t + 1) : undefined}
        chevron={false}
        accessibilityHint={error ? 'Tries again' : undefined}
        testID="settings-scan-status"
      />
      {isAdmin ? (
        <>
          <SettingsRow
            icon="refresh"
            label="Quick scan"
            onPress={() => void start(false)}
            busy={starting === 'quick'}
            disabled={offline || scanning || starting !== null}
            chevron={false}
            testID="settings-quick-scan"
          />
          <SettingsRow
            icon="libraryStack"
            label="Full scan"
            onPress={() => void start(true)}
            busy={starting === 'full'}
            disabled={offline || scanning || starting !== null}
            chevron={false}
            testID="settings-full-scan"
          />
        </>
      ) : null}
    </SettingsGroup>
  );
}

export default function LibrarySection() {
  const client = useSession((s) => s.client);
  const folders = useFolders();
  const musicFolderId = useSettings((s) => s.musicFolderId);
  const offlineMode = useSettings((s) => s.offlineMode);
  const setSetting = useSettings((s) => s.set);
  const online = useNetwork((s) => s.online);
  const offline = offlineMode || !online;

  const running = useSyncStore((s) => s.running);
  const phase = useSyncStore((s) => s.phase);
  const done = useSyncStore((s) => s.done);
  const total = useSyncStore((s) => s.total);
  const syncError = useSyncStore((s) => s.error);
  const lastSyncedAt = useSyncStore((s) => s.lastSyncedAt);
  const lastFullSyncAt = useSyncStore((s) => s.lastFullSyncAt);
  const now = useNow();

  const maintenancePhase = useCacheMaintenance(s => s.phase);
  const forcing = ['stopping', 'clearing', 'syncing', 'artwork', 'details'].includes(maintenancePhase);

  const list = folders.value;
  const options = musicFolderOptions(list, musicFolderId);
  const folderLabel = musicFolderLabel(list, musicFolderId);
  const sync = syncView({ running, phase, done, total, error: syncError, lastSyncedAt, lastFullSyncAt }, now);

  const changeFolder = async (id: number | null) => {
    setSetting('musicFolderId', id);
    // A changed selection makes the next sync a full one (syncEngine decides).
    if (!offline) await restartSync();
  };

  const syncNow = () => {
    if (running) return;
    void syncLibrary();
  };

  // Folder row: value + what pressing it does in the current state.
  const folderRow = (() => {
    if (!client) {
      return <SettingsRow icon="libraryStack" label="Library" value={folderLabel} description="Sign in to change the library." />;
    }
    if (offline) {
      return <SettingsRow icon="libraryStack" label="Library" value={folderLabel} description="Connect to change the library." />;
    }
    if (!folders.error && !list) {
      return <SettingsRow icon="libraryStack" label="Library" value={folderLabel} busy />;
    }
    if (folders.error && !list) {
      return (
        <SettingsRow
          icon="libraryStack"
          label="Library"
          value={folderLabel}
          description="Could not load the server's libraries. Tap to try again."
          onPress={() => {
            void folders.refresh?.(true);
          }}
          chevron={false}
        />
      );
    }
    if (list && list.length <= 1 && musicFolderId === null) {
      // Nothing to choose: "All libraries" and the only library show the same music.
      return (
        <SettingsRow
          icon="libraryStack"
          label="Library"
          value={folderLabel}
          description={list.length === 1 ? 'Your server has one library.' : undefined}
        />
      );
    }
    return (
      <SettingsSelect
        icon="libraryStack"
        label="Library"
        sheetTitle="Show music from"
        description="Changing it syncs the library again."
        options={options}
        value={musicFolderId}
        valueLabel={folderLabel}
        onChange={(v) => void changeFolder(v)}
        disabled={forcing}
        testID="settings-music-folder"
      />
    );
  })();

  // The row value already reads the phase and counts; the footer adds only the bar (no duplicate text).
  const progressFooter = running ? (
    sync.progress !== null ? (
      <View style={styles.progress}>
        <ProgressBar value={sync.progress} height={3} />
      </View>
    ) : undefined
  ) : sync.error ? (
    <SettingsNote tone="danger">{sync.error}</SettingsNote>
  ) : offline ? (
    <SettingsNote>{offlineMode ? 'Offline mode is on. Turn it off to sync.' : 'You are offline. Sync is available when you reconnect.'}</SettingsNote>
  ) : undefined;

  return (
    <>
      <SettingsGroup title="Library" footer={folders.error && !offline ? <SettingsNote tone="danger">{folders.error}</SettingsNote> : undefined}>
        {folderRow}
      </SettingsGroup>

      <SettingsGroup title="Sync" footer={progressFooter}>
        <SettingsRow
          icon="refresh"
          label="Sync now"
          value={sync.value}
          onPress={syncNow}
          busy={running}
          disabled={offline || forcing}
          chevron={false}
          accessibilityHint="Checks the server for changes"
          testID="settings-sync-now"
        />
        {running ? (
          <SettingsRow label="Stop sync" description="The library stays as it was before this sync." onPress={cancelSync} chevron={false} />
        ) : null}
      </SettingsGroup>

      <CacheControls />

      <ServerScan offline={offline} />

      <SettingsGroup title="Offline">
        <SettingsSwitch
          icon="offline"
          label="Offline mode"
          description="Play only saved music. Streaming, downloads and sync pause."
          value={offlineMode}
          onChange={(v) => {
            setSetting('offlineMode', v);
            if (v && useSyncStore.getState().running) cancelSync();
          }}
          testID="settings-offline-mode"
        />
      </SettingsGroup>
    </>
  );
}

const styles = StyleSheet.create({
  progress: { marginHorizontal: spacing.margin, marginTop: spacing.md },
});
