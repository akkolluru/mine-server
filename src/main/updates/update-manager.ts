import fs from 'node:fs';
import { WorldPassError, isWorldPassError } from '../../shared/errors';
import type { IpcUpdateInfo, IpcUpdateProgress } from '../../shared/ipc';
import {
  DEFAULT_GITHUB_OWNER,
  DEFAULT_GITHUB_REPO,
  checkForGitHubUpdate,
  type CheckForGitHubUpdateOptions,
  type UpdateCheckResult,
} from './github-updater';
import {
  canSelfUpdateMacApp,
  downloadAndStageMacUpdate,
  resolveCurrentMacAppBundlePath,
  spawnMacUpdateHelper,
  type StagedMacUpdate,
} from './macos-updater';
import { createWindowsUpdater, type WindowsUpdater } from './windows-updater';

export interface UpdateManagerOptions {
  readonly currentVersion: string;
  readonly isPackaged: boolean;
  readonly platform?: NodeJS.Platform;
  readonly arch?: string;
  readonly execPath?: string;
  readonly pid?: number;
  readonly owner?: string;
  readonly repo?: string;
  readonly isSessionActive: () => boolean;
  readonly quitForUpdate: (shouldQuit?: boolean) => void;
  readonly checkForUpdateImpl?: (
    options: CheckForGitHubUpdateOptions,
  ) => Promise<UpdateCheckResult>;
  readonly resolveMacAppPathImpl?: typeof resolveCurrentMacAppBundlePath;
  readonly canSelfUpdateMacAppImpl?: typeof canSelfUpdateMacApp;
  readonly downloadAndStageMacUpdateImpl?: typeof downloadAndStageMacUpdate;
  readonly spawnMacUpdateHelperImpl?: typeof spawnMacUpdateHelper;
  readonly windowsUpdater?: WindowsUpdater;
  readonly createWindowsUpdaterImpl?: typeof createWindowsUpdater;
}

/**
 * Coordinates update checks, in-app downloads, and safe restarts across macOS
 * (signed `.zip` + atomic swap) and Windows (`electron-updater`).
 */
export class UpdateManager {
  private readonly currentVersion: string;
  private readonly isPackaged: boolean;
  private readonly platform: NodeJS.Platform;
  private readonly arch: string;
  private readonly execPath: string;
  private readonly pid: number;
  private readonly owner: string;
  private readonly repo: string;
  private readonly isSessionActive: () => boolean;
  private readonly quitForUpdate: (shouldQuit?: boolean) => void;

  private readonly checkForUpdateImpl: (
    options: CheckForGitHubUpdateOptions,
  ) => Promise<UpdateCheckResult>;
  private readonly resolveMacAppPathImpl: typeof resolveCurrentMacAppBundlePath;
  private readonly canSelfUpdateMacAppImpl: typeof canSelfUpdateMacApp;
  private readonly downloadAndStageMacUpdateImpl: typeof downloadAndStageMacUpdate;
  private readonly spawnMacUpdateHelperImpl: typeof spawnMacUpdateHelper;
  private readonly createWindowsUpdaterImpl: typeof createWindowsUpdater;

  private windowsUpdater: WindowsUpdater | null;
  private lastCheck: IpcUpdateInfo | null = null;
  private downloading = false;
  private stagedMacUpdate: StagedMacUpdate | null = null;
  private windowsReady = false;
  private currentProgress: IpcUpdateProgress = { stage: 'idle', percent: null };

  constructor(options: UpdateManagerOptions) {
    this.currentVersion = options.currentVersion;
    this.isPackaged = options.isPackaged;
    this.platform = options.platform ?? process.platform;
    this.arch = options.arch ?? process.arch;
    this.execPath = options.execPath ?? process.execPath;
    this.pid = options.pid ?? process.pid;
    this.owner = options.owner ?? DEFAULT_GITHUB_OWNER;
    this.repo = options.repo ?? DEFAULT_GITHUB_REPO;
    this.isSessionActive = options.isSessionActive;
    this.quitForUpdate = options.quitForUpdate;

    this.checkForUpdateImpl = options.checkForUpdateImpl ?? checkForGitHubUpdate;
    this.resolveMacAppPathImpl = options.resolveMacAppPathImpl ?? resolveCurrentMacAppBundlePath;
    this.canSelfUpdateMacAppImpl = options.canSelfUpdateMacAppImpl ?? canSelfUpdateMacApp;
    this.downloadAndStageMacUpdateImpl =
      options.downloadAndStageMacUpdateImpl ?? downloadAndStageMacUpdate;
    this.spawnMacUpdateHelperImpl = options.spawnMacUpdateHelperImpl ?? spawnMacUpdateHelper;
    this.createWindowsUpdaterImpl = options.createWindowsUpdaterImpl ?? createWindowsUpdater;
    this.windowsUpdater = options.windowsUpdater ?? null;
  }

  getProgress(): IpcUpdateProgress {
    return this.currentProgress;
  }

  getLastCheck(): IpcUpdateInfo | null {
    return this.lastCheck;
  }

  async check(): Promise<IpcUpdateInfo> {
    const result = await this.checkForUpdateImpl({
      currentVersion: this.currentVersion,
      owner: this.owner,
      repo: this.repo,
      platform: this.platform,
      arch: this.arch,
    });

    const canAutoInstall = await this.computeCanAutoInstall(result);

    const info: IpcUpdateInfo = {
      currentVersion: result.currentVersion,
      latestVersion: result.latestVersion,
      updateAvailable: result.updateAvailable,
      noReleaseFound: result.noReleaseFound,
      releaseUrl: result.releaseUrl,
      downloadUrl: result.downloadUrl,
      assetName: result.assetName,
      releaseNotes: result.releaseNotes,
      publishedAt: result.publishedAt,
      checkedAt: result.checkedAt,
      canAutoInstall,
      autoInstallAssetUrl: result.autoInstallAssetUrl,
      autoInstallAssetName: result.autoInstallAssetName,
      checksumUrl: result.checksumUrl,
    };

    this.lastCheck = info;
    return info;
  }

  async download(onProgress?: (progress: IpcUpdateProgress) => void): Promise<IpcUpdateProgress> {
    if (this.downloading) {
      throw new WorldPassError(
        'UPDATE_INSTALL_FAILED',
        'An update download is already in progress.',
      );
    }

    if (this.lastCheck === null || !this.lastCheck.updateAvailable) {
      throw new WorldPassError(
        'UPDATE_INSTALL_FAILED',
        'No available update to download. Check for updates first.',
      );
    }

    if (this.lastCheck.canAutoInstall !== true) {
      throw new WorldPassError(
        'UPDATE_INSTALL_FAILED',
        'In-app automatic update is not available for this installation.',
      );
    }

    const emitProgress = (progress: IpcUpdateProgress): void => {
      this.currentProgress = progress;
      onProgress?.(progress);
    };

    this.downloading = true;

    try {
      if (this.platform === 'darwin') {
        const zipUrl = this.lastCheck.autoInstallAssetUrl ?? null;
        const zipName = this.lastCheck.autoInstallAssetName ?? null;
        const checksumUrl = this.lastCheck.checksumUrl ?? null;

        if (zipUrl === null || zipName === null || checksumUrl === null) {
          throw new WorldPassError(
            'UPDATE_INSTALL_FAILED',
            'Release is missing required macOS update assets or checksum manifest.',
          );
        }

        if (this.stagedMacUpdate !== null) {
          await fs.promises
            .rm(this.stagedMacUpdate.stagingDir, { recursive: true, force: true })
            .catch(() => undefined);
          this.stagedMacUpdate = null;
        }

        this.stagedMacUpdate = await this.downloadAndStageMacUpdateImpl({
          zipUrl,
          zipName,
          checksumUrl,
          onProgress: emitProgress,
        });

        const ready: IpcUpdateProgress = { stage: 'ready', percent: 100 };
        this.currentProgress = ready;
        return ready;
      }

      if (this.platform === 'win32') {
        const updater = this.getOrCreateWindowsUpdater();
        const ready = await updater.download(emitProgress);
        this.windowsReady = true;
        this.currentProgress = ready;
        return ready;
      }

      throw new WorldPassError(
        'UPDATE_INSTALL_FAILED',
        `In-app automatic updates are not supported on platform: ${this.platform}`,
      );
    } catch (error: unknown) {
      const wrapped = isWorldPassError(error)
        ? error
        : new WorldPassError(
            'UPDATE_INSTALL_FAILED',
            error instanceof Error ? error.message : String(error),
            { cause: error },
          );
      emitProgress({
        stage: 'error',
        percent: null,
        message: wrapped.message,
      });
      throw wrapped;
    } finally {
      this.downloading = false;
    }
  }

  async install(): Promise<void> {
    if (this.isSessionActive()) {
      throw new WorldPassError(
        'UPDATE_INSTALL_FAILED',
        'Stop & Upload your active world before installing an update.',
      );
    }

    if (this.platform === 'darwin') {
      if (this.stagedMacUpdate === null) {
        throw new WorldPassError(
          'UPDATE_INSTALL_FAILED',
          'No downloaded update is ready to install.',
        );
      }

      const currentAppPath = this.resolveMacAppPathImpl(this.execPath);
      const writable = await this.canSelfUpdateMacAppImpl(currentAppPath);
      if (currentAppPath === null || !writable) {
        throw new WorldPassError(
          'UPDATE_INSTALL_FAILED',
          'Current macOS app bundle cannot be updated in place.',
        );
      }

      this.currentProgress = { stage: 'installing', percent: 100 };
      await this.spawnMacUpdateHelperImpl({
        currentAppPath,
        stagedAppPath: this.stagedMacUpdate.stagedAppPath,
        stagingDir: this.stagedMacUpdate.stagingDir,
        pid: this.pid,
      });
      this.quitForUpdate(true);
      return;
    }

    if (this.platform === 'win32') {
      if (!this.windowsReady || this.windowsUpdater === null) {
        throw new WorldPassError(
          'UPDATE_INSTALL_FAILED',
          'No downloaded update is ready to install.',
        );
      }

      this.currentProgress = { stage: 'installing', percent: 100 };
      this.quitForUpdate(false);
      this.windowsUpdater.install();
      return;
    }

    throw new WorldPassError(
      'UPDATE_INSTALL_FAILED',
      `In-app automatic updates are not supported on platform: ${this.platform}`,
    );
  }

  private async computeCanAutoInstall(result: UpdateCheckResult): Promise<boolean> {
    if (!this.isPackaged || !result.updateAvailable) {
      return false;
    }

    if (this.platform === 'win32') {
      return true;
    }

    if (this.platform === 'darwin') {
      if (
        result.autoInstallAssetUrl === null ||
        result.autoInstallAssetName === null ||
        result.checksumUrl === null
      ) {
        return false;
      }

      const appBundlePath = this.resolveMacAppPathImpl(this.execPath);
      return this.canSelfUpdateMacAppImpl(appBundlePath);
    }

    return false;
  }

  private getOrCreateWindowsUpdater(): WindowsUpdater {
    if (this.windowsUpdater === null) {
      this.windowsUpdater = this.createWindowsUpdaterImpl({
        owner: this.owner,
        repo: this.repo,
      });
    }
    return this.windowsUpdater;
  }
}
