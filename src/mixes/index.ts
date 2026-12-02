// Public API of the mix engine (pure TS; safe to import from React Native and bun tests).

export * from './types';
export { eligibleForScope, type MixScope, type ScopedTrack, type MusicFolderId } from './scope';
export {
  MIX_RULE_VERSION, MixRuleValidationError, createMixRule, validateRule, serializeRule, deserializeRule,
  ruleFromOptions, describeRule, startRule,
  type MixRule, type MixRuleDraft, type MixRuleFilters, type MixRuleSource, type StartRuleContext, type StartedMixRule,
} from './rules';
export { createRuleStore, ruleStorageKey, MixRuleNotFoundError, type MixRuleStore, type MixRuleStorage } from './ruleStore';
export { listRules, saveRule, deleteRule, renameRule } from './ruleStorage';
export {
  rngFromSource,
  seededRng,
  defaultRng,
  setDefaultRandomSource,
  bufferedSource,
  hashString32,
  hashString128,
  xoshiro128ss,
  type Rng,
  type Uint32Source,
} from './rng';
export { fisherYates, fisherYatesInPlace, sampleUniform, shuffleAll, shuffleTracks, separateRuns, mixtapeShuffle } from './shuffle';
export { DiverseWeightedSampler, SimpleDiverseSampler, UniformDiverseSampler, DEFAULT_WINDOWS, type SpacingWindows, type WeightedSampler } from './sampler';
export { norm, clean, lang, profileOf, similarity, sharedSignal, serverPlayEvents, type Profile } from './profile';
export {
  mix,
  runMix,
  sanitizeOptions,
  historyFor,
  emptyMessage,
  emptyMixResult,
  hardFilter,
  onRepeatMix,
  dailyMixtape,
  localDay,
  MIX_MESSAGES,
  MIX_REASONS,
  type HardFilters,
  type MixContext,
  type MixOutcome,
  type OnRepeatOptions,
  type DailyMixtapeOptions,
} from './engine';
export {
  radioFromServer,
  radioDiversity,
  spaceByRank,
  RADIO_LABELS,
  RADIO_REASONS,
  provenanceLabel,
  DEFAULT_RADIO_LENGTH,
  type RadioSeed,
  type RadioDiversity,
  type SimilarArtistRef,
  type RadioItem,
  type RadioResult,
  type RadioOptions,
  type RadioSource,
  type RecommendationProvenance,
  type ServerProvenance,
  type ProvenanceCounts,
} from './radio';
export {
  PRESETS,
  GRADIENT_KEYS,
  PRESET_LENGTH,
  MIN_PRESET_TRACKS,
  buildPresets,
  decadePresets,
  genrePresets,
  findPreset,
  runPreset,
  type GradientKey,
  type MixPreset,
  type PresetRecipe,
  type PresetInput,
} from './presets';
export { discoverShelves, notPlayedLately, type DiscoverShelves, type ShelfAlbum } from './shelves';
export { MixSession, optionsEqual, type PreparedMix, type MixSessionState, type BuildOutcome, type QuickOutcome } from './session';
export {
  songRowToMixTrack,
  songRowsToMixTracks,
  apiSongToMixTrack,
  catalogMap,
  parseTimestamp,
  type SongRowLike,
  type ApiSongLike,
  type AdapterExtras,
} from './adapters';
