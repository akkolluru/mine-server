/**
 * Public exports for the WorldPass snapshot & sync engine.
 */

export { compareDrift, computeDriftFingerprint, sha256File, type DriftComparison } from './drift';

export {
  collectSnapshotPaths,
  createSnapshotArchive,
  extractSnapshotArchive,
  parseLevelName,
  validateArchiveSafety,
  type ExtractSnapshotOptions,
  type ExtractSnapshotResult,
  type SnapshotArchiveInfo,
  type SnapshotPaths,
} from './archive';

export {
  downloadSnapshot,
  setSnapshotPinned,
  uploadSnapshot,
  type DownloadSnapshotParams,
  type DownloadSnapshotResult,
  type SetSnapshotPinnedParams,
  type SnapshotLockGuard,
  type UploadSnapshotParams,
  type UploadSnapshotResult,
} from './snapshot';
