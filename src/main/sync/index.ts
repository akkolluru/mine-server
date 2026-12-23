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
  listSnapshots,
  setSnapshotPinned,
  updateSnapshotNote,
  uploadSnapshot,
  type DownloadSnapshotParams,
  type DownloadSnapshotResult,
  type ListSnapshotsParams,
  type SetSnapshotPinnedParams,
  type SnapshotLockGuard,
  type UpdateSnapshotNoteParams,
  type UploadSnapshotParams,
  type UploadSnapshotResult,
} from './snapshot';
