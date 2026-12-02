// Public surface of the offline download engine (ARCHITECTURE.md §src/downloads).
export {
  downloads,
  useDownloadProgress,
  useDownloadsStore,
  useDownloadSummary,
  type DownloadRow,
  type DownloadsState,
  type DownloadSummary,
} from './manager';
export {
  useCollectionDownloadState,
  useDownloadDetail,
  useDownloadEntries,
  useDownloadState,
  useIsDownloaded,
  useIsPinned,
  useLocalArt,
  useStorageUsage,
  type CollectionDownloadState,
  type DownloadDetail,
} from './hooks';
export { isOfflineNow, readNetworkNow, refreshNetwork, useIsOffline, useNetwork, type NetworkState } from './network';
export {
  DOWNLOAD_CONCURRENCY,
  FAILURE_SHORT,
  FAILURE_TEXT,
  GATE_TEXT,
  pinKey,
  rowLabel,
  type DownloadGate,
  type DownloadStatus,
  type FailureKind,
  type NetworkType,
  type PinKind,
} from './policy';
export { clearImageCache, downloadsSupported, storageUsage, type StorageUsage } from './storage';
