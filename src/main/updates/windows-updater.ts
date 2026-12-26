import { WorldPassError, isWorldPassError } from '../../shared/errors';
import type { IpcUpdateProgress } from '../../shared/ipc';
import { DEFAULT_GITHUB_OWNER, DEFAULT_GITHUB_REPO } from './github-updater';

export interface WindowsDownloadProgressEvent {
  readonly percent: number;
  readonly transferred: number;
  readonly total: number;
}

export interface ElectronAutoUpdaterLike {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  setFeedURL(options: { provider: 'github'; owner: string; repo: string }): void;
  checkForUpdates(): Promise<unknown>;
  downloadUpdate(): Promise<string[]>;
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void;
  on(event: 'download-progress', listener: (info: WindowsDownloadProgressEvent) => void): unknown;
  on(event: 'update-downloaded', listener: () => void): unknown;
  on(event: 'error', listener: (error: Error) => void): unknown;
  removeListener(
    event: 'download-progress',
    listener: (info: WindowsDownloadProgressEvent) => void,
  ): unknown;
  removeListener(event: 'update-downloaded', listener: () => void): unknown;
  removeListener(event: 'error', listener: (error: Error) => void): unknown;
}

export interface CreateWindowsUpdaterOptions {
  readonly owner?: string;
  readonly repo?: string;
  readonly autoUpdater?: ElectronAutoUpdaterLike;
  readonly loadAutoUpdater?: () => Promise<ElectronAutoUpdaterLike>;
}

export interface WindowsUpdater {
  download(onProgress?: (progress: IpcUpdateProgress) => void): Promise<IpcUpdateProgress>;
  install(): void;
}

async function defaultLoadAutoUpdater(): Promise<ElectronAutoUpdaterLike> {
  const mod = await import('electron-updater');
  return mod.autoUpdater as unknown as ElectronAutoUpdaterLike;
}

/**
 * Wraps `electron-updater`'s `autoUpdater` behind a minimal, dependency-injectable
 * interface for Windows differential updates and silent install/relaunch.
 */
export function createWindowsUpdater(options: CreateWindowsUpdaterOptions = {}): WindowsUpdater {
  const owner = options.owner ?? DEFAULT_GITHUB_OWNER;
  const repo = options.repo ?? DEFAULT_GITHUB_REPO;
  const loadAutoUpdater = options.loadAutoUpdater ?? defaultLoadAutoUpdater;

  let configuredUpdater: ElectronAutoUpdaterLike | null = null;

  async function getConfiguredUpdater(): Promise<ElectronAutoUpdaterLike> {
    if (configuredUpdater !== null) {
      return configuredUpdater;
    }

    const updater = options.autoUpdater ?? (await loadAutoUpdater());
    updater.autoDownload = false;
    updater.autoInstallOnAppQuit = true;
    updater.setFeedURL({ provider: 'github', owner, repo });
    configuredUpdater = updater;
    return updater;
  }

  return {
    async download(onProgress?: (progress: IpcUpdateProgress) => void): Promise<IpcUpdateProgress> {
      const updater = await getConfiguredUpdater();

      let capturedError: Error | null = null;
      const handleProgress = (info: WindowsDownloadProgressEvent): void => {
        const clampedPercent = Number.isFinite(info.percent)
          ? Math.min(100, Math.max(0, Math.round(info.percent)))
          : null;
        onProgress?.({
          stage: 'downloading',
          percent: clampedPercent,
          bytesDownloaded: info.transferred,
          totalBytes: info.total > 0 ? info.total : null,
        });
      };

      const handleDownloaded = (): void => {
        onProgress?.({
          stage: 'ready',
          percent: 100,
        });
      };

      const handleError = (error: Error): void => {
        capturedError = error;
      };

      updater.on('download-progress', handleProgress);
      updater.on('update-downloaded', handleDownloaded);
      updater.on('error', handleError);

      try {
        onProgress?.({
          stage: 'downloading',
          percent: 0,
          bytesDownloaded: 0,
          totalBytes: null,
        });

        await updater.checkForUpdates();
        if (capturedError !== null) {
          throw capturedError;
        }

        await updater.downloadUpdate();
        if (capturedError !== null) {
          throw capturedError;
        }

        const ready: IpcUpdateProgress = {
          stage: 'ready',
          percent: 100,
        };
        onProgress?.(ready);
        return ready;
      } catch (error: unknown) {
        if (isWorldPassError(error)) {
          throw error;
        }
        const detail = error instanceof Error ? error.message : String(error);
        throw new WorldPassError(
          'UPDATE_INSTALL_FAILED',
          `Failed to download Windows update: ${detail}`,
          { cause: error },
        );
      } finally {
        updater.removeListener('download-progress', handleProgress);
        updater.removeListener('update-downloaded', handleDownloaded);
        updater.removeListener('error', handleError);
      }
    },

    install(): void {
      if (configuredUpdater === null) {
        throw new WorldPassError(
          'UPDATE_INSTALL_FAILED',
          'No downloaded Windows update is ready to install.',
        );
      }
      configuredUpdater.quitAndInstall(false, true);
    },
  };
}
