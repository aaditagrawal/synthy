// Public surface of the api module. Pure modules and tests should import the specific
// files (client.ts, urls.ts, errors.ts, authCore.ts) to avoid loading expo-crypto.

export * from './types';
export * from './errors';
export { OfflineError } from './networkPolicy';
export * from './urls';
export { parseTranscodeDecision } from './transcoding';
export { prepareAvatar, type PreparedAvatar } from './avatar';
export {
  SubsonicClient,
  extensionsMap,
  checkEnvelope,
  DEFAULT_TIMEOUT_MS,
  SYNC_TIMEOUT_MS,
  MAX_GET_URL,
} from './client';
export type {
  CallInit,
  ClientOptions,
  JukeboxAction,
  PlaybackReport,
  PlaybackState,
  PlaylistChanges,
  ResponseObject,
  StarTargets,
} from './client';
export { login, probeServer, normalizeServerUrl, serverLabel, isValidAccount, URL_COPY } from './auth';
export type { AuthCallOptions, NormalizeResult } from './auth';
