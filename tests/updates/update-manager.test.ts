import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { WorldPassError } from '../../src/shared/errors';
import type { IpcUpdateProgress } from '../../src/shared/ipc';
import {
  UpdateManager,
  createWindowsUpdater,
  type ElectronAutoUpdaterLike,
  type UpdateCheckResult,
} from '../../src/main/updates';

function makeCheckResult(overrides: Partial<UpdateCheckResult> = {}): UpdateCheckResult {
  return {
    currentVersion: '0.2.3',
    latestVersion: '0.3.0',
    updateAvailable: true,
    noReleaseFound: false,
    releaseUrl: 'https://github.com/akkolluru/mine-server/releases/tag/v0.3.0',
    downloadUrl:
      'https://github.com/akkolluru/mine-server/releases/download/v0.3.0/WorldPass-0.3.0-arm64.dmg',
    assetName: 'WorldPass-0.3.0-arm64.dmg',
    autoInstallAssetUrl:
      'https://github.com/akkolluru/mine-server/releases/download/v0.3.0/WorldPass-0.3.0-arm64-mac.zip',
    autoInstallAssetName: 'WorldPass-0.3.0-arm64-mac.zip',
    checksumUrl: 'https://github.com/akkolluru/mine-server/releases/download/v0.3.0/SHA256SUMS.txt',
    releaseNotes: 'New features',
    publishedAt: '2026-05-01T10:00:00Z',
    checkedAt: '2026-05-01T12:00:00.000Z',
    ...overrides,
  };
}

class FakeElectronAutoUpdater extends EventEmitter implements ElectronAutoUpdaterLike {
  autoDownload = true;
  autoInstallOnAppQuit = false;
  feedConfig: { provider: 'github'; owner: string; repo: string } | null = null;
  checkForUpdates = vi.fn<() => Promise<unknown>>().mockResolvedValue(undefined);
  downloadUpdate = vi.fn<() => Promise<string[]>>().mockImplementation(async () => {
    this.emit('download-progress', { percent: 42.4, transferred: 420, total: 1000 });
    this.emit('update-downloaded');
    return ['C:\\temp\\WorldPass-Setup-0.3.0.exe'];
  });
  quitAndInstall = vi.fn<(isSilent?: boolean, isForceRunAfter?: boolean) => void>();

  setFeedURL(options: { provider: 'github'; owner: string; repo: string }): void {
    this.feedConfig = options;
  }
}

describe('createWindowsUpdater', () => {
  it('configures autoUpdater, forwards download progress, and calls quitAndInstall(false, true)', async () => {
    const fakeAutoUpdater = new FakeElectronAutoUpdater();
    const updater = createWindowsUpdater({
      owner: 'akkolluru',
      repo: 'mine-server',
      autoUpdater: fakeAutoUpdater,
    });

    const events: IpcUpdateProgress[] = [];
    const result = await updater.download((progress) => events.push(progress));

    expect(fakeAutoUpdater.autoDownload).toBe(false);
    expect(fakeAutoUpdater.autoInstallOnAppQuit).toBe(true);
    expect(fakeAutoUpdater.feedConfig).toEqual({
      provider: 'github',
      owner: 'akkolluru',
      repo: 'mine-server',
    });
    expect(fakeAutoUpdater.checkForUpdates).toHaveBeenCalledTimes(1);
    expect(fakeAutoUpdater.downloadUpdate).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ stage: 'ready', percent: 100 });
    expect(events).toContainEqual({
      stage: 'downloading',
      percent: 42,
      bytesDownloaded: 420,
      totalBytes: 1000,
    });

    updater.install();
    expect(fakeAutoUpdater.quitAndInstall).toHaveBeenCalledWith(false, true);
  });

  it('wraps download errors in WorldPassError(UPDATE_INSTALL_FAILED)', async () => {
    const fakeAutoUpdater = new FakeElectronAutoUpdater();
    fakeAutoUpdater.downloadUpdate.mockRejectedValueOnce(new Error('network reset'));
    const updater = createWindowsUpdater({ autoUpdater: fakeAutoUpdater });

    await expect(updater.download()).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof WorldPassError &&
        err.code === 'UPDATE_INSTALL_FAILED' &&
        /network reset/i.test(err.message),
    );
  });
});

describe('UpdateManager', () => {
  it('sets canAutoInstall=false when app is unpackaged or no update is available', async () => {
    const unpackagedManager = new UpdateManager({
      currentVersion: '0.2.3',
      isPackaged: false,
      platform: 'darwin',
      arch: 'arm64',
      execPath: '/Applications/WorldPass.app/Contents/MacOS/WorldPass',
      isSessionActive: () => false,
      quitForUpdate: vi.fn(),
      checkForUpdateImpl: vi.fn().mockResolvedValue(makeCheckResult()),
      canSelfUpdateMacAppImpl: vi.fn().mockResolvedValue(true),
    });

    const unpackagedInfo = await unpackagedManager.check();
    expect(unpackagedInfo.canAutoInstall).toBe(false);

    const upToDateManager = new UpdateManager({
      currentVersion: '0.3.0',
      isPackaged: true,
      platform: 'win32',
      arch: 'x64',
      isSessionActive: () => false,
      quitForUpdate: vi.fn(),
      checkForUpdateImpl: vi.fn().mockResolvedValue(makeCheckResult({ updateAvailable: false })),
    });

    const upToDateInfo = await upToDateManager.check();
    expect(upToDateInfo.canAutoInstall).toBe(false);
  });

  it('sets canAutoInstall=true on macOS only when zip, checksum, and writable app bundle are present', async () => {
    const writableManager = new UpdateManager({
      currentVersion: '0.2.3',
      isPackaged: true,
      platform: 'darwin',
      arch: 'arm64',
      execPath: '/Applications/WorldPass.app/Contents/MacOS/WorldPass',
      isSessionActive: () => false,
      quitForUpdate: vi.fn(),
      checkForUpdateImpl: vi.fn().mockResolvedValue(makeCheckResult()),
      canSelfUpdateMacAppImpl: vi.fn().mockResolvedValue(true),
    });

    expect((await writableManager.check()).canAutoInstall).toBe(true);

    const dmgMountManager = new UpdateManager({
      currentVersion: '0.2.3',
      isPackaged: true,
      platform: 'darwin',
      arch: 'arm64',
      execPath: '/Volumes/WorldPass/WorldPass.app/Contents/MacOS/WorldPass',
      isSessionActive: () => false,
      quitForUpdate: vi.fn(),
      checkForUpdateImpl: vi.fn().mockResolvedValue(makeCheckResult()),
    });

    expect((await dmgMountManager.check()).canAutoInstall).toBe(false);

    const missingChecksumManager = new UpdateManager({
      currentVersion: '0.2.3',
      isPackaged: true,
      platform: 'darwin',
      arch: 'arm64',
      execPath: '/Applications/WorldPass.app/Contents/MacOS/WorldPass',
      isSessionActive: () => false,
      quitForUpdate: vi.fn(),
      checkForUpdateImpl: vi.fn().mockResolvedValue(makeCheckResult({ checksumUrl: null })),
      canSelfUpdateMacAppImpl: vi.fn().mockResolvedValue(true),
    });

    expect((await missingChecksumManager.check()).canAutoInstall).toBe(false);
  });

  it('completes macOS check -> download -> install lifecycle and blocks install while session is active', async () => {
    let sessionActive = true;
    const quitForUpdate = vi.fn();
    const spawnMacUpdateHelperImpl = vi.fn().mockResolvedValue('/tmp/worldpass-apply.sh');
    const downloadAndStageMacUpdateImpl = vi.fn().mockImplementation(async ({ onProgress }) => {
      onProgress?.({ stage: 'downloading', percent: 50, bytesDownloaded: 500, totalBytes: 1000 });
      onProgress?.({ stage: 'ready', percent: 100 });
      return {
        stagedAppPath: '/tmp/stage/extracted/WorldPass.app',
        stagingDir: '/tmp/stage',
      };
    });

    const manager = new UpdateManager({
      currentVersion: '0.2.3',
      isPackaged: true,
      platform: 'darwin',
      arch: 'arm64',
      execPath: '/Applications/WorldPass.app/Contents/MacOS/WorldPass',
      pid: 12345,
      isSessionActive: () => sessionActive,
      quitForUpdate,
      checkForUpdateImpl: vi.fn().mockResolvedValue(makeCheckResult()),
      canSelfUpdateMacAppImpl: vi.fn().mockResolvedValue(true),
      downloadAndStageMacUpdateImpl,
      spawnMacUpdateHelperImpl,
    });

    // Cannot download before check
    await expect(manager.download()).rejects.toSatisfy(
      (err: unknown) => err instanceof WorldPassError && err.code === 'UPDATE_INSTALL_FAILED',
    );

    const info = await manager.check();
    expect(info.canAutoInstall).toBe(true);

    const progressLog: IpcUpdateProgress[] = [];
    const ready = await manager.download((p) => progressLog.push(p));
    expect(ready).toEqual({ stage: 'ready', percent: 100 });
    expect(progressLog.length).toBeGreaterThanOrEqual(2);

    // Blocked while Minecraft session is active
    await expect(manager.install()).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof WorldPassError &&
        err.code === 'UPDATE_INSTALL_FAILED' &&
        /Stop & Upload/i.test(err.message),
    );
    expect(spawnMacUpdateHelperImpl).not.toHaveBeenCalled();

    // Allowed once session stops
    sessionActive = false;
    await manager.install();
    expect(spawnMacUpdateHelperImpl).toHaveBeenCalledWith({
      currentAppPath: '/Applications/WorldPass.app',
      stagedAppPath: '/tmp/stage/extracted/WorldPass.app',
      stagingDir: '/tmp/stage',
      pid: 12345,
    });
    expect(quitForUpdate).toHaveBeenCalledWith(true);
  });

  it('completes Windows check -> download -> install lifecycle', async () => {
    const quitForUpdate = vi.fn();
    const fakeAutoUpdater = new FakeElectronAutoUpdater();
    const windowsUpdater = createWindowsUpdater({ autoUpdater: fakeAutoUpdater });

    const manager = new UpdateManager({
      currentVersion: '0.2.3',
      isPackaged: true,
      platform: 'win32',
      arch: 'x64',
      isSessionActive: () => false,
      quitForUpdate,
      checkForUpdateImpl: vi.fn().mockResolvedValue(
        makeCheckResult({
          autoInstallAssetUrl: null,
          autoInstallAssetName: null,
          assetName: 'WorldPass-Setup-0.3.0.exe',
        }),
      ),
      windowsUpdater,
    });

    const info = await manager.check();
    expect(info.canAutoInstall).toBe(true);

    const ready = await manager.download();
    expect(ready).toEqual({ stage: 'ready', percent: 100 });

    await manager.install();
    expect(quitForUpdate).toHaveBeenCalledWith(false);
    expect(fakeAutoUpdater.quitAndInstall).toHaveBeenCalledWith(false, true);
  });

  it('rejects concurrent downloads', async () => {
    let resolveDownload!: (val: { stagedAppPath: string; stagingDir: string }) => void;
    const downloadPromise = new Promise<{ stagedAppPath: string; stagingDir: string }>(
      (resolve) => {
        resolveDownload = resolve;
      },
    );

    const manager = new UpdateManager({
      currentVersion: '0.2.3',
      isPackaged: true,
      platform: 'darwin',
      arch: 'arm64',
      execPath: '/Applications/WorldPass.app/Contents/MacOS/WorldPass',
      isSessionActive: () => false,
      quitForUpdate: vi.fn(),
      checkForUpdateImpl: vi.fn().mockResolvedValue(makeCheckResult()),
      canSelfUpdateMacAppImpl: vi.fn().mockResolvedValue(true),
      downloadAndStageMacUpdateImpl: vi.fn().mockReturnValue(downloadPromise),
    });

    await manager.check();
    const first = manager.download();

    await expect(manager.download()).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof WorldPassError &&
        err.code === 'UPDATE_INSTALL_FAILED' &&
        /already in progress/i.test(err.message),
    );

    resolveDownload({
      stagedAppPath: '/tmp/stage/extracted/WorldPass.app',
      stagingDir: '/tmp/stage',
    });
    await expect(first).resolves.toEqual({ stage: 'ready', percent: 100 });
  });
});
