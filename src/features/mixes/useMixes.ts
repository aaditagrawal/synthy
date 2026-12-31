// Hooks for the Mixes screen: the cached local catalog, preset playback and the Tune mix session.
// All generation runs after the busy state has rendered (requestIdleCallback), never per frame;
// per-track mix profiles are warmed in short idle slices once the catalog loads (PERF-02).
// Every path that awaits before playing reserves the playback intent first (review r2 F01): a
// manual or lock-screen Next, a pause, another queue or an account switch meanwhile wins.

import { router } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';

import { dbEpoch, subscribe } from '@/db/core';
import { downloads, useDownloadSummary } from '@/downloads/manager';
import { isOfflineNow, useIsOffline } from '@/downloads/network';
import { createPlaylistFrom } from '@/features/actions/playlistWrites';
import { loadMixInput, type MixInput } from '@/features/home/mixInput';
import { emptyScopeMessage, engineScope, scopeTracks } from '@/features/home/mixScope';
import { reservePlayback } from '@/features/home/playbackIntent';
import {
  buildPresets,
  catalogMap,
  deleteRule,
  listRules,
  MIX_MESSAGES,
  MixRuleValidationError,
  MixSession,
  renameRule,
  ruleFromOptions,
  runMix,
  runPreset,
  saveRule,
  startRule,
  type MixRule,
  type MixContext,
  type MixOptions,
  type MixOutcome,
  type MixPreset,
  type MixScope,
  type MixSessionState,
  type MixTrack,
} from '@/mixes';
import { uniqueProfiles } from '@/mixes/profile';
import { player, usePlayerStore } from '@/player';
import { getAccount, useSession } from '@/state/session';
import { useSettings } from '@/state/settings';

import { debounce, eachWhenIdle, runWhenIdle } from './idle';
import { decadeFacets, genreFacets, initialTune, mixMessage, tuneOptions, type DecadeFacet, type Facet, type TuneState } from './tune';
import { optionsFromRule } from './savedRules';
import { scopeLabel } from './scope';
import { presetLockMessage, tunedMixId, tunedMixTitle, yearBounds, type YearBounds } from './view';

export type CatalogStatus = 'loading' | 'error' | 'ready';

export interface MixCatalog {
  status: CatalogStatus;
  /** The catalog mixes may use right now (offline: READY downloads only, W13). */
  input: MixInput | null;
  /** Every synced track (seed lookups, e.g. "Mix from this song" while offline). */
  byId: ReadonlyMap<string, MixTrack>;
  offline: boolean;
  /** Where mixes come from, for the caption near the mixes. */
  scope: string | null;
  /** Honest copy when the scope leaves nothing to mix (empty library, nothing downloaded, …). */
  emptyMessage: string | null;
  reload(): void;
}

const EMPTY_MAP: ReadonlyMap<string, MixTrack> = new Map();

/**
 * The engine scope for one generation (W13): this account, the selected music folder and, offline,
 * READY downloads only. READY marks come from the same query snapshot as the tracks and are
 * intersected with the live download index, so a download removed since the read cannot be picked.
 */
function liveScope(accountId: string, offline: boolean, musicFolderId: number | null, tracks: readonly MixTrack[]): MixScope {
  const s = engineScope(accountId, { offline, musicFolderId }, tracks);
  if (!offline) return s;
  const ready = new Set<string>();
  for (const id of s.readyIds) if (downloads.isAvailableOffline(id)) ready.add(id);
  return { ...s, readyIds: ready };
}

/** Tracks a mix may use now; unknown origins (another account, an unsynced folder) fail closed. */
function scopeInput(input: MixInput, accountId: string | null, offline: boolean, musicFolderId: number | null): MixInput {
  if (!accountId) return { tracks: [], history: input.history };
  return { tracks: scopeTracks(input.tracks, liveScope(accountId, offline, musicFolderId, input.tracks)), history: input.history };
}

/** Profiles are memoized per track object; warming them in slices keeps the first tap's mix short. */
const PROFILE_SLICE = 250;
function warmProfiles(tracks: readonly MixTrack[]) {
  const slices: MixTrack[][] = [];
  for (let i = 0; i < tracks.length; i += PROFILE_SLICE) slices.push(tracks.slice(i, i + PROFILE_SLICE));
  return eachWhenIdle(slices, (slice) => void uniqueProfiles(slice));
}

/** Local library projection + listening history (cached by DB epoch; reloads after a sync). */
export function useMixCatalog(): MixCatalog {
  const offline = useIsOffline();
  const readyCount = useDownloadSummary((s) => offline ? s.readyCount : 0);
  const musicFolderId = useSettings((s) => s.musicFolderId);
  const accountId = useSession((s) => s.account?.id ?? null);
  const [status, setStatus] = useState<CatalogStatus>('loading');
  const [input, setInput] = useState<MixInput | null>(null);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    let alive = true;
    loadMixInput().then(
      (value) => {
        if (!alive) return;
        setInput(value);
        setStatus('ready');
      },
      () => {
        if (alive) setStatus((s) => (s === 'ready' ? s : 'error'));
      },
    );
    return () => {
      alive = false;
    };
  }, [nonce]);

  useEffect(() => {
    // A sync touches many rows; reload once the burst settles. History is not watched here: a
    // finished song must not reshuffle the preview under the user (presets re-read it per tap).
    const later = debounce(() => setNonce((n) => n + 1), 600);
    // READY membership invalidates 'downloaded'. Transfer progress only changes 'downloads'.
    const off = subscribe(['songs', 'starred', 'downloaded'], later);
    return () => {
      later.cancel();
      off();
    };
  }, []);

  const byId = useMemo(() => (input ? catalogMap(input.tracks) : EMPTY_MAP), [input]);
  // Re-filtered when the account, folder, connectivity or the READY set (readyCount) changes.
  const scoped = useMemo(
    () => (input && readyCount >= 0 ? scopeInput(input, accountId, offline, musicFolderId) : null),
    [input, accountId, offline, musicFolderId, readyCount],
  );
  useEffect(() => {
    if (!scoped?.tracks.length) return;
    const job = warmProfiles(scoped.tracks);
    return job.cancel;
  }, [scoped]);
  const reload = useCallback(() => {
    setStatus('loading');
    setNonce((n) => n + 1);
  }, []);
  const scope = scoped ? scopeLabel({ offline, count: scoped.tracks.length, folderSelected: musicFolderId != null }) : null;
  const emptyMessage = input && scoped ? emptyScopeMessage(input.tracks.length, scoped.tracks.length, offline, MIX_MESSAGES.emptyLibrary) : null;
  return { status, input: scoped, byId, offline, scope, emptyMessage, reload };
}

export interface CatalogFacets {
  genres: Facet[];
  decades: DecadeFacet[];
  years: YearBounds | null;
}

export function useCatalogFacets(input: MixInput | null): CatalogFacets {
  return useMemo(() => {
    const tracks = input?.tracks ?? [];
    return { genres: genreFacets(tracks, 40), decades: decadeFacets(tracks), years: yearBounds(tracks) };
  }, [input]);
}

/** Static presets plus decade/genre presets that the library can actually fill. */
export function usePresets(input: MixInput | null): MixPreset[] {
  return useMemo(() => buildPresets(input?.tracks ?? [], { includePersonal: true, maxDecades: 8, maxGenres: 10 }), [input]);
}

function mixContext(personalized: boolean): MixContext {
  return { learnFromHistory: personalized };
}

/** Taps on preset tiles: generate off the critical path, then play in order and open the player. */
export function usePresetPlayer(input: MixInput | null) {
  const personalized = useSettings((s) => s.personalizedMixes);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [message, setMessage] = useState<{ presetId: string; text: string } | null>(null);
  const job = useRef(0);

  useEffect(
    () => () => {
      job.current++;
    },
    [],
  );

  const play = useCallback(
    async (preset: MixPreset) => {
      const lock = presetLockMessage(preset, personalized);
      if (lock) {
        setMessage({ presetId: preset.id, text: lock });
        return;
      }
      if (!input) return;
      const my = ++job.current;
      setBusyId(preset.id);
      setMessage(null);
      // Reserve before any await: a Next, a newer playback choice or another account wins (W13/F03/r2 F01).
      const intent = reservePlayback();
      const offline = isOfflineNow();
      const musicFolderId = useSettings.getState().musicFolderId;
      let outcome: MixOutcome;
      try {
        // Cached by DB epoch; picks up listening history recorded since the screen opened.
        const raw = await loadMixInput();
        const fresh = scopeInput(raw, intent.accountId, offline, musicFolderId);
        if (my !== job.current || !intent.current) {
          if (my === job.current) setBusyId(null);
          intent.release();
          return;
        }
        const empty = emptyScopeMessage(raw.tracks.length, fresh.tracks.length, offline, MIX_MESSAGES.emptyLibrary);
        if (empty) {
          setBusyId(null);
          setMessage({ presetId: preset.id, text: empty });
          intent.release();
          return;
        }
        outcome = await runWhenIdle(() =>
          runPreset(preset, {
            tracks: fresh.tracks,
            history: fresh.history,
            ctx: mixContext(personalized),
            accountId: intent.accountId ?? undefined,
          }),
        );
      } catch {
        if (my === job.current) {
          setBusyId(null);
          setMessage({ presetId: preset.id, text: MIX_MESSAGES.error });
        }
        intent.release();
        return;
      }
      if (my !== job.current) {
        intent.release();
        return;
      }
      // Checked again right before playback: generation may have spanned a Next.
      const stillCurrent = intent.current;
      intent.release();
      if (!stillCurrent) {
        // The listener chose something else (or switched account) while the mix was generating.
        setBusyId(null);
        return;
      }
      if (!outcome.result.songIds.length) {
        setBusyId(null);
        setMessage({ presetId: preset.id, text: outcome.message ?? MIX_MESSAGES.error });
        return;
      }
      try {
        await player.playMix(outcome.result, { kind: 'mix', id: preset.id, title: preset.title });
        if (my !== job.current) return;
        setBusyId(null);
        router.push('/player');
      } catch {
        if (my !== job.current) return;
        setBusyId(null);
        setMessage({ presetId: preset.id, text: MIX_MESSAGES.error });
      }
    },
    [input, personalized],
  );

  const dismiss = useCallback(() => setMessage(null), []);
  return { busyId, message, play, dismiss };
}

export interface Tuner {
  state: MixSessionState;
  /** Honest message for the current options (blocked or empty), or null. */
  message: string | null;
  seed: MixTrack | null;
  moreOptions: boolean;
  setMoreOptions(on: boolean): void;
  /** Apply a tune.ts transition (setMode, setLength, setGenre…). */
  change(f: (s: TuneState) => TuneState): void;
  /** Play the prepared preview (generated now if needed) in order and open the player. */
  play(): Promise<void>;
  retry(): void;
  saving: boolean;
  /** Validates the prepared preview; returns the default playlist name or an error message. */
  prepareSave(): { ok: true; name: string; count: number } | { ok: false; message: string };
  save(name: string): Promise<{ ok: boolean; message: string }>;
  /** Suggested name for saving the current options as a rule. */
  prepareName(): string;
  playing: boolean;
  /** The saved rule currently loaded for editing (W20), or null. */
  editing: { id: string; name: string } | null;
  /** Loads a saved rule's options into the panel for editing. */
  load(rule: MixRule): void;
  setEditing(rule: { id: string; name: string } | null): void;
}

/**
 * The Tune mix panel, backed by MixSession (prior-art b.12): every option change bumps the
 * version, a live preview is generated after a short debounce, Play reuses that exact preview
 * and Save requires it to be current.
 */
export function useTuner(input: MixInput | null, byId: ReadonlyMap<string, MixTrack>, seedParam: string | null): Tuner {
  const personalized = useSettings((s) => s.personalizedMixes);
  const [session] = useState(() => new MixSession(initialTune(seedParam).options, personalized));
  const state = useSyncExternalStore(session.subscribe, session.getState, session.getState);
  const [moreOptions, setMoreOptions] = useState(false);
  const [saving, setSaving] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);
  // The rule being edited belongs to the account it was loaded for; another account never sees it.
  const accountId = useSession((s) => s.account?.id ?? null);
  const [editedRule, setEditedRule] = useState<{ id: string; name: string; accountId: string | null } | null>(null);
  const editing = editedRule && editedRule.accountId === accountId ? { id: editedRule.id, name: editedRule.name } : null;
  const setEditing = useCallback((rule: { id: string; name: string } | null) => {
    setEditedRule(rule ? { id: rule.id, name: rule.name, accountId: getAccount()?.id ?? null } : null);
  }, []);
  const firstSeed = useRef(seedParam);

  // "Mix from this song" while the screen is open: options reset around the new seed (b.9).
  useEffect(() => {
    if (seedParam === firstSeed.current) return;
    firstSeed.current = seedParam;
    session.reset(initialTune(seedParam).options);
  }, [seedParam, session]);

  // Learning toggle and library changes invalidate the prepared mix.
  useEffect(() => {
    session.configure({}, personalized);
  }, [personalized, session]);
  const firstInput = useRef(true);
  useEffect(() => {
    if (firstInput.current) {
      firstInput.current = false;
      return;
    }
    session.invalidate();
  }, [input, session]);

  // Any transport/queue change while a mix is generating cancels its autoplay (b.12).
  useEffect(
    () =>
      usePlayerStore.subscribe((s, prev) => {
        if (s.queue !== prev.queue || s.index !== prev.index || s.playIntent !== prev.playIntent) session.notePlaybackIntent();
      }),
    [session],
  );

  const compute = useCallback(
    (options: MixOptions): Promise<MixOutcome> => {
      if (!input) return Promise.reject(new Error('catalog'));
      return runWhenIdle(() => runMix(input.tracks, input.history, options, mixContext(personalized)));
    },
    [input, personalized],
  );

  const blocked = mixMessage(state.options, null, { personalized, catalogSize: input?.tracks.length ?? 0 });
  const canPreview = !!input && blocked == null;

  // Live preview: one generation per burst of option changes.
  const preview = useMemo(() => debounce(() => void session.build(compute), 180), [session, compute]);
  useEffect(() => {
    if (!canPreview) {
      preview.cancel();
      session.cancel();
      return;
    }
    if (session.preparedFor()) return;
    preview();
    return preview.cancel;
  }, [canPreview, preview, session, state.version, retryNonce]);

  const seed = state.options.seedTrackId ? (byId.get(state.options.seedTrackId) ?? null) : null;

  const change = useCallback(
    (f: (s: TuneState) => TuneState) => {
      const current = session.getState().options;
      const next = tuneOptions(current, f);
      if (next !== current) session.reset(next);
    },
    [session],
  );

  const play = useCallback(async () => {
    if (!canPreview || playing) return;
    preview.cancel();
    setPlaying(true);
    // Reserved before generation: a Next (in the app or on the lock screen), pause, another queue or
    // account switch meanwhile wins over this mix (review r2 F01).
    const intent = reservePlayback();
    try {
      const out = await session.build(compute, { autoplay: true });
      // MixSession also drops autoplay after a transport/queue change.
      if (out.status !== 'ready' || !out.autoplay || !intent.current) return;
      const { result, options } = out.prepared;
      const s = options.seedTrackId ? (byId.get(options.seedTrackId) ?? null) : null;
      intent.release();
      await player.playMix(result, { kind: 'mix', id: tunedMixId(options), title: tunedMixTitle(options, s) });
      router.push('/player');
    } catch {
      // MixSession reports generation errors through state.message; playback errors surface in the player.
    } finally {
      intent.release();
      setPlaying(false);
    }
  }, [byId, canPreview, compute, playing, preview, session]);

  const prepareSave = useCallback((): { ok: true; name: string; count: number } | { ok: false; message: string } => {
    const r = session.forSave();
    if (!r.ok) return r;
    const o = r.prepared.options;
    const s = o.seedTrackId ? (byId.get(o.seedTrackId) ?? null) : null;
    return { ok: true, name: tunedMixTitle(o, s), count: r.prepared.result.songIds.length };
  }, [byId, session]);

  const save = useCallback(
    async (name: string): Promise<{ ok: boolean; message: string }> => {
      const r = session.forSave();
      if (!r.ok) return { ok: false, message: r.message };
      setSaving(true);
      try {
        const res = await createPlaylistFrom(name, r.prepared.result.songIds);
        return { ok: res.ok, message: res.message };
      } catch {
        return { ok: false, message: 'The playlist could not be saved. Try again.' };
      } finally {
        setSaving(false);
      }
    },
    [session],
  );

  const retry = useCallback(() => setRetryNonce((n) => n + 1), []);

  const prepareName = useCallback(() => {
    const o = session.getState().options;
    const s = o.seedTrackId ? (byId.get(o.seedTrackId) ?? null) : null;
    return tunedMixTitle(o, s).slice(0, 60);
  }, [byId, session]);

  const load = useCallback(
    (rule: MixRule) => {
      session.reset(optionsFromRule(rule));
      setEditing({ id: rule.id, name: rule.name });
      setMoreOptions(true);
    },
    [session, setEditing],
  );

  const message =
    blocked ??
    (state.message && !state.generating ? state.message : null) ??
    (state.prepared && !state.generating ? mixMessage(state.options, state.prepared.result, { personalized, catalogSize: input?.tracks.length ?? 0 }) : null);

  return { state, message, seed, moreOptions, setMoreOptions, change, play, retry, saving, prepareSave, save, prepareName, playing, editing, load, setEditing };
}

// ---------------------------------------------------------------------------------------------
// Saved mix rules (W20): recipes only, per account. Listing or editing never generates a queue;
// only an explicit Start evaluates a rule, and its result is a fixed snapshot.

export type RuleWrite = { ok: true; rule: MixRule } | { ok: false; message: string };

export interface SavedRules {
  status: 'loading' | 'ready' | 'error';
  rules: MixRule[];
  startingId: string | null;
  message: { ruleId: string; text: string } | null;
  dismiss(): void;
  reload(): void;
  save(name: string, options: MixOptions, id?: string): Promise<RuleWrite>;
  rename(id: string, name: string): Promise<RuleWrite>;
  remove(id: string): Promise<{ ok: boolean; message: string }>;
  start(rule: MixRule): Promise<void>;
}

function ruleError(e: unknown, fallback: string): string {
  if (e instanceof MixRuleValidationError) return `This mix can't be saved: ${e.message}`;
  return fallback;
}

export function useSavedRules(): SavedRules {
  const accountId = useSession((s) => s.account?.id ?? null);
  const personalized = useSettings((s) => s.personalizedMixes);
  const [loaded, setLoaded] = useState<{ accountId: string | null; status: 'loading' | 'ready' | 'error'; rules: MixRule[] }>({
    accountId: null,
    status: 'loading',
    rules: [],
  });
  const [nonce, setNonce] = useState(0);
  const [startingId, setStartingId] = useState<string | null>(null);
  const [message, setMessage] = useState<{ ruleId: string; text: string } | null>(null);

  useEffect(() => {
    if (!accountId) return;
    let alive = true;
    listRules(accountId).then(
      (rules) => {
        if (alive) setLoaded({ accountId, status: 'ready', rules });
      },
      () => {
        if (alive) setLoaded((l) => ({ accountId, status: 'error', rules: l.accountId === accountId ? l.rules : [] }));
      },
    );
    return () => {
      alive = false;
    };
  }, [accountId, nonce]);

  const mine = loaded.accountId === accountId && accountId !== null;
  const rules = mine ? loaded.rules : [];
  const status = mine ? loaded.status : 'loading';
  const reload = useCallback(() => setNonce((n) => n + 1), []);

  const save = useCallback(async (name: string, options: MixOptions, id?: string): Promise<RuleWrite> => {
    const owner = getAccount()?.id;
    if (!owner) return { ok: false, message: 'Sign in to save mixes.' };
    try {
      const rule = await saveRule(owner, ruleFromOptions(name, options, {}, id));
      setNonce((n) => n + 1);
      return { ok: true, rule };
    } catch (e) {
      return { ok: false, message: ruleError(e, 'The mix could not be saved on this device. Try again.') };
    }
  }, []);

  const rename = useCallback(async (id: string, name: string): Promise<RuleWrite> => {
    const owner = getAccount()?.id;
    if (!owner) return { ok: false, message: 'Sign in to edit saved mixes.' };
    try {
      const rule = await renameRule(owner, id, name);
      setNonce((n) => n + 1);
      return { ok: true, rule };
    } catch (e) {
      return { ok: false, message: ruleError(e, 'The mix could not be renamed. Try again.') };
    }
  }, []);

  const remove = useCallback(async (id: string) => {
    const owner = getAccount()?.id;
    if (!owner) return { ok: false, message: 'Sign in to edit saved mixes.' };
    try {
      const deleted = await deleteRule(owner, id);
      setNonce((n) => n + 1);
      return deleted ? { ok: true, message: 'Saved mix deleted' } : { ok: false, message: 'That saved mix was already gone.' };
    } catch {
      return { ok: false, message: 'The saved mix could not be deleted. Try again.' };
    }
  }, []);

  const start = useCallback(
    async (rule: MixRule) => {
      const intent = reservePlayback();
      const owner = intent.accountId;
      if (!owner) {
        intent.release();
        return;
      }
      setStartingId(rule.id);
      setMessage(null);
      const offline = isOfflineNow();
      const folder = useSettings.getState().musicFolderId;
      const epoch = dbEpoch();
      try {
        const fresh = await loadMixInput();
        if (epoch !== dbEpoch() || !intent.current) return;
        // Rows keep the account/folder origin of the query that read them (review r2 F03); the
        // engine intersects that with the current and saved scopes and fails closed on a mismatch.
        const scope = liveScope(owner, offline, folder, fresh.tracks);
        const out = await runWhenIdle(() => startRule(rule, fresh.tracks, fresh.history, { learnFromHistory: personalized, scope }));
        if (!intent.current) return;
        if (!out.result.songIds.length) {
          const inScope = scopeTracks(fresh.tracks, scope).length;
          const empty = emptyScopeMessage(fresh.tracks.length, inScope, offline, MIX_MESSAGES.emptyLibrary);
          setMessage({ ruleId: rule.id, text: empty ?? out.message ?? MIX_MESSAGES.error });
          return;
        }
        intent.release();
        await player.playMix(out.result, { kind: 'mix', id: rule.id, title: rule.name });
        router.push('/player');
      } catch (e) {
        setMessage({ ruleId: rule.id, text: e instanceof MixRuleValidationError ? `This saved mix is invalid: ${e.message}` : MIX_MESSAGES.error });
      } finally {
        intent.release();
        setStartingId(null);
      }
    },
    [personalized],
  );

  const dismiss = useCallback(() => setMessage(null), []);
  return { status, rules, startingId, message, dismiss, reload, save, rename, remove, start };
}
