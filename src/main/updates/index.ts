export {
  DEFAULT_GITHUB_OWNER,
  DEFAULT_GITHUB_REPO,
  DEFAULT_REQUEST_TIMEOUT_MS,
  checkForGitHubUpdate,
  compareSemver,
  isAllowedGitHubDownloadUrl,
  normalizeVersion,
  selectChecksumAsset,
  selectMacZipAsset,
  selectPlatformAsset,
  type CheckForGitHubUpdateOptions,
  type GitHubReleaseAsset,
  type UpdateCheckResult,
} from './github-updater';

export {
  buildMacUpdateScript,
  canSelfUpdateMacApp,
  downloadAndStageMacUpdate,
  parseSha256Sums,
  resolveCurrentMacAppBundlePath,
  shellQuote,
  spawnMacUpdateHelper,
  type AccessImpl,
  type DownloadAndStageMacUpdateOptions,
  type ExecFileImpl,
  type MacUpdateScriptParams,
  type SpawnImpl,
  type SpawnMacUpdateHelperParams,
  type StagedMacUpdate,
} from './macos-updater';

export {
  createWindowsUpdater,
  type CreateWindowsUpdaterOptions,
  type ElectronAutoUpdaterLike,
  type WindowsDownloadProgressEvent,
  type WindowsUpdater,
} from './windows-updater';

export { UpdateManager, type UpdateManagerOptions } from './update-manager';
