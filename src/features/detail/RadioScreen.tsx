import { useThemeGradients } from '@/ui/theme';
// Internet radio (/radio): Navidrome's station list (getInternetRadioStations), played as a live stream
// in place of the queue (player.playStream; the queue is paused and kept). The live station shows as a
// card with pause/resume and Stop. Admins add, edit and delete stations with checked writes (radio.ts).
// Stations are not in SQLite: the last list is kept in memory per account and refreshed when online.

import { FlashList } from '@shopify/flash-list';
import * as WebBrowser from 'expo-web-browser';
import { LinearGradient } from 'expo-linear-gradient';
import { memo, useEffect, useState } from 'react';
import { Alert, Platform, Pressable, StyleSheet, View } from 'react-native';

import { friendlyMessage } from '@/api/errors';
import type { InternetRadioStation } from '@/api/types';
import { useIsOffline } from '@/downloads';
import { EmptyState, ErrorLine, Loading, M, ROW_HEIGHT, SectionTitle, TopBar, useBottomInset } from '@/features/library/kit';
import { goBack } from '@/features/library/nav';
import { OptionSheet, type SheetOption } from '@/features/library/OptionSheet';
import { useSession } from '@/state/session';
import { showToast } from '@/state/ui';
import {
  AppText,
  Equalizer,
  GlowBackground,
  Icon,
  IconButton,
  PlayPauseButton,
  Touchable,
  colors,
  hitSlopFor,
  metrics,
  palette,
  radii,
  spacing,
} from '@/ui';

import {
  RADIO_COPY,
  RadioWriteError,
  deleteStation,
  normalizeHomepage,
  stationCache,
  stationCountLabel,
  stationHost as stationHostOf,
  stationSubtitle,
  radioStatusLabel,
  radioWriteErrorText,
  type RadioApi,
  type WriteResult,
} from './radio';
import { liveStationSource, pressStation, stopStation, toggleStation, useLiveStation, useRadioError, useRadioStatus, type RadioStatus } from './radioPlayer';

import { StationForm } from './station-form';

const ART = metrics.songThumb.large;

// ---------------------------------------------------------------------------
// Helpers

/** iOS cannot present a modal (form, alert, browser) while the option sheet is still sliding away. */
function afterSheet(fn: () => void): void {
  if (Platform.OS === 'ios') setTimeout(fn, 360);
  else fn();
}

function startStation(station: InternetRadioStation, offline: boolean): void {
  pressStation(station, offline)
    .then((action) => {
      if (action === 'offline') showToast({ message: RADIO_COPY.offline, kind: 'error' });
      else if (action === 'noStream') showToast({ message: RADIO_COPY.noStream, kind: 'error' });
    })
    .catch((e: unknown) => showToast({ message: friendlyMessage(e), kind: 'error' }));
}

async function openHomepage(url: string | null | undefined): Promise<void> {
  const safe = normalizeHomepage(url);
  if (!safe) {
    showToast({ message: 'This station has no website.', kind: 'error' });
    return;
  }
  try {
    await WebBrowser.openBrowserAsync(safe, { controlsColor: palette.pink, toolbarColor: colors.bg, showTitle: true });
  } catch {
    showToast({ message: 'Could not open the station website.', kind: 'error' });
  }
}

// ---------------------------------------------------------------------------
// Pieces

/**
 * Generic station art: the brand gradient tile with a radio glyph (stations carry no artwork of their own).
 * The live station shows the same equalizer scrim as the current song row; it moves only while audible.
 */
const RadioArt = memo(function RadioArt({ size = ART, status = 'idle' }: { size?: number; status?: RadioStatus }) {
  const gradients = useThemeGradients();
  const g = gradients.avatar;
  const live = status !== 'idle' && status !== 'error';
  return (
    <View style={[styles.art, { width: size, height: size, borderRadius: radii.thumb }]}>
      <LinearGradient colors={g.colors} start={g.start} end={g.end} style={StyleSheet.absoluteFill} />
      {live ? (
        <View style={styles.artScrim}>
          <Equalizer playing={status === 'playing'} bars={4} height={Math.round(size * 0.36)} barWidth={2.5} gap={2} color="#FFFFFF" />
        </View>
      ) : (
        <>
          <View style={styles.artDim} />
          <Icon name="radio" size={Math.round(size * 0.44)} color={colors.text} />
        </>
      )}
    </View>
  );
});

function StopGlyph({ size = 12 }: { size?: number }) {
  return <View style={{ width: size, height: size, borderRadius: 2.5, backgroundColor: colors.text }} />;
}

const StationRow = memo(function StationRow({
  station,
  onPress,
  onMore,
}: {
  station: InternetRadioStation;
  onPress: (s: InternetRadioStation) => void;
  onMore?: (s: InternetRadioStation) => void;
}) {
  const status = useRadioStatus(station.id);
  const live = status !== 'idle';
  const host = stationSubtitle(station);
  const subtitle = live ? `${radioStatusLabel(status)} · ${host}` : host;
  return (
    <Touchable
      onPress={() => onPress(station)}
      onLongPress={onMore ? () => onMore(station) : undefined}
      accessibilityLabel={`${station.name}, ${subtitle}`}
      accessibilityHint={status === 'playing' || status === 'loading' ? 'Pauses the station' : status === 'paused' ? 'Resumes the station' : status === 'error' ? 'Tries the station again' : 'Plays the station'}
      accessibilityState={{ selected: live }}
      accessibilityActions={live ? [{ name: 'stop', label: `Stop ${station.name}` }, ...(onMore ? [{ name: 'more', label: 'More options' }] : [])] : onMore ? [{ name: 'more', label: 'More options' }] : undefined}
      onAccessibilityAction={(e) => {
        if (e.nativeEvent.actionName === 'stop') stopStation();
        else if (e.nativeEvent.actionName === 'more') onMore?.(station);
      }}
      style={styles.row}
    >
      <RadioArt status={status} />
      <View style={styles.rowText}>
        <AppText variant="rowTitle" numberOfLines={1} color={live ? palette.pink : undefined}>
          {station.name}
        </AppText>
        <AppText variant="rowSubtitle" numberOfLines={1} color={status === 'error' ? colors.danger : undefined}>
          {subtitle}
        </AppText>
      </View>
      {live ? (
        <Touchable onPress={stopStation} accessibilityLabel={`Stop ${station.name}`} hitSlop={8} style={styles.stopSmall}>
          <StopGlyph size={10} />
        </Touchable>
      ) : null}
      {onMore ? (
        <Touchable onPress={() => onMore(station)} hitSlop={hitSlopFor(32, 32)} accessibilityLabel={`More options for ${station.name}`} style={styles.moreBtn}>
          <Icon name="more" size={24} color={colors.icon} />
        </Touchable>
      ) : null}
    </Touchable>
  );
});

/** The live station: name, confirmed status, pause/resume (or Try again after a failure), Stop, website. */
function NowPlayingCard({ onRetry }: { onRetry: () => void }) {
  const live = useLiveStation();
  const status = useRadioStatus();
  const error = useRadioError();
  if (!live) return null;
  const playing = status === 'playing' || status === 'loading';
  const failed = status === 'error';
  const homepage = normalizeHomepage(live.homePageUrl);
  return (
    <View style={styles.card} accessibilityLiveRegion="polite">
      <RadioArt size={64} status={status} />
      <View style={styles.cardText}>
        <AppText variant="captionSmall" color={palette.pink}>
          Now playing
        </AppText>
        <AppText variant="cardTitle" numberOfLines={1}>
          {live.name}
        </AppText>
        <AppText variant="rowSubtitle" numberOfLines={2} color={status === 'error' ? colors.danger : undefined}>
          {status === 'error' && error ? error : radioStatusLabel(status)}
        </AppText>
        {homepage ? (
          <Pressable accessibilityRole="link" hitSlop={8} onPress={() => void openHomepage(homepage)} style={styles.cardLink}>
            <Icon name="globe" size={13} color={colors.link} />
            <AppText variant="link">Website</AppText>
          </Pressable>
        ) : null}
      </View>
      {failed ? (
        <IconButton
          icon="refresh"
          variant="solid"
          size={44}
          iconSize={18}
          accessibilityLabel="Try again"
          onPress={onRetry}
        />
      ) : (
        <PlayPauseButton
          playing={playing}
          buffering={status === 'loading'}
          variant="gradient"
          size={44}
          iconSize={18}
          accessibilityLabel={playing ? 'Pause radio' : 'Resume radio'}
          onPress={toggleStation}
        />
      )}
      <Touchable onPress={stopStation} accessibilityLabel="Stop radio" hitSlop={4} style={styles.stopBig}>
        <StopGlyph />
      </Touchable>
    </View>
  );
}

// ---------------------------------------------------------------------------
// Screen

export default function RadioScreen() {
  const bottom = useBottomInset();
  const account = useSession((s) => s.account);
  const client = useSession((s) => s.client);
  const offline = useIsOffline();
  const accountId = account?.id ?? null;

  // Lists are tagged with their account so a switch shows that account's cached list (or nothing).
  const [owned, setOwned] = useState<{ accountId: string | null; stations: InternetRadioStation[] | null }>(() => ({
    accountId,
    stations: accountId ? (stationCache.get(accountId)?.stations ?? null) : null,
  }));
  const stations = owned.accountId === accountId ? owned.stations : accountId ? (stationCache.get(accountId)?.stations ?? null) : null;
  const setStations = (list: InternetRadioStation[]) => setOwned({ accountId, stations: list });
  /** Pull to refresh in progress (the spinner shows only for a user pull, not background refreshes). */
  const [pullRun, setPullRun] = useState<number | null>(null);
  /** The last refresh failure, for the attempt that produced it. */
  const [failure, setFailure] = useState<{ run: string; message: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  /** getUser answer for accounts saved without `isAdmin`, keyed by account so a switch never inherits it. */
  const [adminProbe, setAdminProbe] = useState<{ accountId: string; isAdmin: boolean } | null>(null);
  const [menuFor, setMenuFor] = useState<InternetRadioStation | null>(null);
  const [form, setForm] = useState<{ key: number; original: InternetRadioStation | null } | null>(null);
  const openForm = (original: InternetRadioStation | null) => setForm({ key: Date.now(), original });
  const [deleting, setDeleting] = useState<string | null>(null);

  const isAdmin = account?.isAdmin ?? (adminProbe && adminProbe.accountId === accountId ? adminProbe.isAdmin : false);
  const refresh = () => setAttempt((n) => n + 1);

  // Network refresh (also on reconnect and on Retry / pull to refresh).
  const run = client && accountId && !offline ? `${accountId}\u0000${attempt}` : null;
  const loadError = run && failure?.run === run ? failure.message : null;
  const pulling = pullRun !== null && pullRun === attempt && !!run;
  useEffect(() => {
    if (!run || !client || !accountId) return;
    const ctrl = new AbortController();
    client
      .getInternetRadioStations({ signal: ctrl.signal })
      .then((list) => {
        if (!ctrl.signal.aborted) {
          setOwned({ accountId, stations: stationCache.set(accountId, list) });
          setFailure(null);
        }
      })
      .catch((e: unknown) => {
        if (!ctrl.signal.aborted) setFailure({ run, message: friendlyMessage(e) });
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setPullRun(null);
      });
    return () => ctrl.abort();
    // `run` changes with account, offline and attempt; a replaced client re-reads too.
  }, [run, client, accountId]);

  // Accounts saved before admin detection existed: ask the server once.
  const knownAdmin = account?.isAdmin;
  useEffect(() => {
    if (!client || !accountId || knownAdmin !== undefined || offline) return;
    let alive = true;
    client
      .getUser()
      .then((u) => {
        if (alive) setAdminProbe({ accountId, isAdmin: u.adminRole === true });
      })
      // Unknown stays non-admin: the controls are hidden, and the server refuses non-admin writes anyway.
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [client, accountId, knownAdmin, offline]);

  const api: RadioApi | null =
    client && !offline
      ? {
          list: () => client.getInternetRadioStations(),
          create: (streamUrl, name, homepageUrl) => client.createInternetRadioStation(streamUrl, name, homepageUrl),
          update: (id, streamUrl, name, homepageUrl) => client.updateInternetRadioStation(id, streamUrl, name, homepageUrl),
          remove: (id) => client.deleteInternetRadioStation(id),
        }
      : null;

  const applyResult = (r: WriteResult) => {
    if (accountId) setStations(stationCache.set(accountId, r.stations));
  };

  const onPressStation = (s: InternetRadioStation) => startStation(s, offline);

  /** Restart the failed live station (fresh list entry, else the station that was started). */
  const retryLive = () => {
    const s = liveStationSource(stations);
    if (s) startStation(s, offline);
    else showToast({ message: 'This station is no longer available. Pick one from the list.', kind: 'error' });
  };

  const confirmDelete = (s: InternetRadioStation) => {
    Alert.alert('Delete station?', `${s.name} will be removed from Navidrome for everyone on this server.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => {
          if (!api) {
            showToast({ message: RADIO_COPY.offline, kind: 'error' });
            return;
          }
          setDeleting(s.id);
          deleteStation(api, s.id)
            .then((r) => {
              applyResult(r);
              showToast({ message: 'Station deleted', kind: 'success' });
            })
            .catch((e: unknown) => {
              showToast({ message: radioWriteErrorText(e), kind: 'error' });
              if (e instanceof RadioWriteError && e.sent) refresh();
            })
            .finally(() => setDeleting(null));
        },
      },
    ]);
  };

  const menuOptions: SheetOption[] = [];
  if (menuFor) {
    const s = menuFor;
    if (normalizeHomepage(s.homePageUrl)) {
      menuOptions.push({ key: 'web', label: 'Open website', description: stationHostOf(normalizeHomepage(s.homePageUrl)), onSelect: () => afterSheet(() => void openHomepage(s.homePageUrl)) });
    }
    if (isAdmin) {
      menuOptions.push({ key: 'edit', label: 'Edit station', disabled: offline, onSelect: () => afterSheet(() => openForm(s)) });
      menuOptions.push({
        key: 'delete',
        label: deleting === s.id ? 'Deleting…' : 'Delete station',
        destructive: true,
        disabled: offline || deleting === s.id,
        onSelect: () => afterSheet(() => confirmDelete(s)),
      });
    }
    if (isAdmin && offline) menuOptions.push({ key: 'offline', label: 'Changes need a connection', disabled: true, onSelect: () => undefined });
  }
  const hasMenu = (s: InternetRadioStation) => isAdmin || !!normalizeHomepage(s.homePageUrl);

  const list = stations ?? [];
  // Only a real count: the empty / loading / offline states below already say why there is none.
  const countLine = list.length ? (offline ? `${stationCountLabel(list.length)} · offline` : stationCountLabel(list.length)) : '';

  const header = (
    <View>
      {countLine ? (
        <AppText variant="rowSubtitle" style={styles.countLine}>
          {countLine}
        </AppText>
      ) : null}
      <NowPlayingCard onRetry={retryLive} />
      {offline && stations !== null ? (
        <View style={styles.note}>
          <Icon name="wifiOff" size={16} color={colors.iconTertiary} />
          <AppText variant="caption" style={styles.flex}>
            You are offline. This list may be out of date, and stations need a connection to play.
          </AppText>
        </View>
      ) : null}
      {loadError && stations !== null ? <ErrorLine message={`Could not refresh stations. ${loadError}`} onRetry={refresh} /> : null}
      {list.length ? <SectionTitle title="Stations" style={styles.section} /> : null}
    </View>
  );

  let empty: React.ReactElement;
  if (stations === null && offline) {
    empty = <EmptyState title="You are offline" body="Radio stations load from your server. Connect to see them." />;
  } else if (stations === null && loadError) {
    empty = <EmptyState title="Could not load stations" body={loadError} action={{ label: 'Retry', onPress: refresh }} />;
  } else if (stations === null) {
    empty = <Loading />;
  } else {
    empty = (
      <EmptyState
        title="No radio stations yet"
        body={isAdmin ? 'Add a station with its stream address and it will show up here for everyone on this server.' : 'A Navidrome admin can add stations. They will show up here.'}
        action={isAdmin && !offline ? { label: 'Add station', onPress: () => openForm(null) } : undefined}
      />
    );
  }

  return (
    <View style={styles.root}>
      <GlowBackground variant="soft" />
      <TopBar
          onBack={goBack}
          heading="Radio"
          right={
            isAdmin ? (
              <IconButton
                icon="plus"
                variant="plain"
                size={44}
                iconSize={24}
                alignGlyph="trailing"
                disabled={offline}
                accessibilityLabel="Add station"
                onPress={() => openForm(null)}
              />
            ) : undefined
          }
        />
      <FlashList
        data={list}
        keyExtractor={(s) => s.id}
        renderItem={({ item }) => <StationRow station={item} onPress={onPressStation} onMore={hasMenu(item) ? setMenuFor : undefined} />}
        ListHeaderComponent={header}
        ListEmptyComponent={empty}
        refreshing={pulling}
        onRefresh={
          offline
            ? undefined
            : () => {
                setPullRun(attempt + 1);
                refresh();
              }
        }
        contentContainerStyle={{ paddingBottom: bottom }}
        keyboardShouldPersistTaps="handled"
      />
      <OptionSheet visible={menuFor !== null} title={menuFor?.name} sections={[{ options: menuOptions }]} onClose={() => setMenuFor(null)} />
      {form ? (
        <StationForm
          key={form.key}
          original={form.original}
          api={api}
          onSaved={(r, message) => {
            applyResult(r);
            setForm(null);
            showToast({ message, kind: 'success' });
          }}
          onUnconfirmed={refresh}
          onClose={() => setForm(null)}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  flex: { flex: 1 },
  countLine: { paddingHorizontal: M, paddingTop: 2, paddingBottom: 12 },
  section: { marginTop: 8 },
  note: { flexDirection: 'row', alignItems: 'center', gap: 10, marginHorizontal: M, marginBottom: 12 },
  art: { alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  artDim: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(24,24,24,0.28)' },
  artScrim: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(0,0,0,0.30)', alignItems: 'center', justifyContent: 'center' },
  // Same metrics as the ui SongRow: 72 pt row, art → text `rowLead`, title → subtitle `textPair`.
  row: { minHeight: ROW_HEIGHT, flexDirection: 'row', alignItems: 'center', paddingHorizontal: M, gap: spacing.rowLead },
  rowText: { flex: 1, minWidth: 0, gap: spacing.textPair },
  moreBtn: { width: 32, height: 32, alignItems: 'center', justifyContent: 'center', marginRight: -4 },
  stopSmall: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: colors.fillButton,
    alignItems: 'center',
    justifyContent: 'center',
  },
  card: {
    marginHorizontal: M,
    marginBottom: 16,
    padding: 12,
    borderRadius: radii.card,
    backgroundColor: colors.fillSubtle,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  cardText: { flex: 1, gap: 2 },
  cardLink: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 4, alignSelf: 'flex-start' },
  stopBig: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: colors.fillButton,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
