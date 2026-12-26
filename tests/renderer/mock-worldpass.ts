/**
 * Shared test utilities and typed `window.worldpass` mock for renderer component tests.
 */

import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach, vi, type Mock } from 'vitest';
import type {
  IpcHostControllerSnapshot,
  IpcHostLogEntry,
  IpcHostWarning,
  IpcUpdateProgress,
  LocalConfig,
  WorldPassApi,
} from '../../src/shared';
import { EMPTY_HOST_SNAPSHOT } from '../../src/renderer/src/types';

afterEach(() => {
  cleanup();
});

export interface MockWorldPassHandle {
  readonly api: WorldPassApi;
  readonly emitStateChange: (snapshot: IpcHostControllerSnapshot) => void;
  readonly emitLog: (entry: IpcHostLogEntry) => void;
  readonly emitWarning: (warning: IpcHostWarning) => void;
  readonly emitUpdateProgress: (progress: IpcUpdateProgress) => void;
  readonly mocks: {
    readonly stateGet: Mock;
    readonly hostStart: Mock;
    readonly hostStop: Mock;
    readonly hostRetryUpload: Mock;
    readonly hostResolveConflict: Mock;
    readonly hostForceTakeover: Mock;
    readonly hostSendCommand: Mock;
    readonly hostForceKill: Mock;
    readonly hostAcceptEula: Mock;
    readonly hostReset: Mock;
    readonly hostCancelConflict: Mock;
    readonly hostRefreshStatus: Mock;
    readonly snapshotsList: Mock;
    readonly snapshotsSetPinned: Mock;
    readonly snapshotsRestore: Mock;
    readonly snapshotsUpdateNote: Mock;
    readonly worldsSelectWorld: Mock;
    readonly worldsSetSecrets: Mock;
    readonly worldsImportInvite: Mock;
    readonly worldsExportInvite: Mock;
    readonly configGetConfig: Mock;
    readonly configSaveConfig: Mock;
    readonly configPickDirectory: Mock;
    readonly configPickFile: Mock;
    readonly updatesCheck: Mock;
    readonly updatesDownload: Mock;
    readonly updatesInstall: Mock;
    readonly updatesOpenDownload: Mock;
  };
}

export const DEFAULT_TEST_CONFIG: LocalConfig = {
  schemaVersion: 1,
  clientId: 'client-local-1',
  displayName: 'Kaushik',
  activeWorldId: 'survival-smp',
  worlds: [
    {
      worldId: 'survival-smp',
      displayName: 'Survival SMP',
      serverDir: '/mc/survival-smp',
      r2: {
        accountId: 'acc123',
        bucket: 'worldpass-smp',
      },
    },
  ],
};

export function createMockWorldPass(options?: {
  initialSnapshot?: IpcHostControllerSnapshot;
  initialConfig?: LocalConfig;
}): MockWorldPassHandle {
  const stateListeners = new Set<(snapshot: IpcHostControllerSnapshot) => void>();
  const logListeners = new Set<(entry: IpcHostLogEntry) => void>();
  const warningListeners = new Set<(warning: IpcHostWarning) => void>();
  const updateProgressListeners = new Set<(progress: IpcUpdateProgress) => void>();

  const initialSnapshot = options?.initialSnapshot ?? EMPTY_HOST_SNAPSHOT;
  const initialConfig = options?.initialConfig ?? DEFAULT_TEST_CONFIG;

  const stateGet = vi.fn().mockResolvedValue({ ok: true, data: initialSnapshot });
  const hostStart = vi.fn().mockResolvedValue({ ok: true, data: initialSnapshot });
  const hostStop = vi.fn().mockResolvedValue({ ok: true, data: {} });
  const hostRetryUpload = vi.fn().mockResolvedValue({ ok: true, data: {} });
  const hostResolveConflict = vi.fn().mockResolvedValue({ ok: true, data: initialSnapshot });
  const hostForceTakeover = vi.fn().mockResolvedValue({ ok: true, data: initialSnapshot });
  const hostSendCommand = vi.fn().mockResolvedValue({ ok: true, data: undefined });
  const hostForceKill = vi.fn().mockResolvedValue({ ok: true, data: undefined });
  const hostAcceptEula = vi.fn().mockResolvedValue({ ok: true, data: undefined });
  const hostReset = vi.fn().mockResolvedValue({ ok: true, data: initialSnapshot });
  const hostCancelConflict = vi.fn().mockResolvedValue({ ok: true, data: initialSnapshot });
  const hostRefreshStatus = vi.fn().mockResolvedValue({ ok: true, data: initialSnapshot });

  const snapshotsList = vi.fn().mockResolvedValue({ ok: true, data: [] });
  const snapshotsSetPinned = vi.fn().mockResolvedValue({
    ok: true,
    data: {
      schemaVersion: 1,
      worldId: 'survival-smp',
      snapshots: [],
      updatedAt: '2026-12-23T10:00:00Z',
    },
  });
  const snapshotsRestore = vi.fn().mockResolvedValue({ ok: true, data: {} });
  const snapshotsUpdateNote = vi.fn().mockResolvedValue({
    ok: true,
    data: {
      schemaVersion: 1,
      worldId: 'survival-smp',
      snapshots: [],
      updatedAt: '2026-12-23T10:00:00Z',
    },
  });

  const worldsSelectWorld = vi.fn().mockResolvedValue({ ok: true, data: initialConfig });
  const worldsSetSecrets = vi.fn().mockResolvedValue({ ok: true, data: undefined });
  const worldsImportInvite = vi.fn().mockResolvedValue({
    ok: true,
    data: {
      world: initialConfig.worlds[0],
      config: initialConfig,
    },
  });
  const worldsExportInvite = vi.fn().mockResolvedValue({
    ok: true,
    data: { inviteCode: 'WP1.mockinvitecode' },
  });

  const configGetConfig = vi.fn().mockResolvedValue({ ok: true, data: initialConfig });
  const configSaveConfig = vi.fn().mockResolvedValue({ ok: true, data: initialConfig });
  const configPickDirectory = vi.fn().mockResolvedValue({ ok: true, data: null });
  const configPickFile = vi.fn().mockResolvedValue({ ok: true, data: null });

  const updatesCheck = vi.fn().mockResolvedValue({
    ok: true,
    data: {
      currentVersion: '0.1.0',
      latestVersion: '0.1.0',
      updateAvailable: false,
      releaseUrl: 'https://github.com/kaushik/worldpass/releases/tag/v0.1.0',
      downloadUrl: null,
      assetName: null,
      releaseNotes: null,
      publishedAt: null,
      checkedAt: '2026-12-25T12:00:00.000Z',
    },
  });
  const updatesDownload = vi.fn().mockResolvedValue({
    ok: true,
    data: { stage: 'ready', percent: 100 } satisfies IpcUpdateProgress,
  });
  const updatesInstall = vi.fn().mockResolvedValue({ ok: true, data: undefined });
  const updatesOpenDownload = vi.fn().mockResolvedValue({ ok: true, data: undefined });

  const api: WorldPassApi = {
    state: {
      get: stateGet,
      onStateChange(listener) {
        stateListeners.add(listener);
        return () => {
          stateListeners.delete(listener);
        };
      },
      onLog(listener) {
        logListeners.add(listener);
        return () => {
          logListeners.delete(listener);
        };
      },
      onWarning(listener) {
        warningListeners.add(listener);
        return () => {
          warningListeners.delete(listener);
        };
      },
    },
    host: {
      start: hostStart,
      stop: hostStop,
      retryUpload: hostRetryUpload,
      resolveConflict: hostResolveConflict,
      forceTakeover: hostForceTakeover,
      sendCommand: hostSendCommand,
      forceKill: hostForceKill,
      acceptEula: hostAcceptEula,
      reset: hostReset,
      cancelConflict: hostCancelConflict,
      refreshStatus: hostRefreshStatus,
    },
    snapshots: {
      list: snapshotsList,
      setPinned: snapshotsSetPinned,
      restore: snapshotsRestore,
      updateNote: snapshotsUpdateNote,
    },
    worlds: {
      selectWorld: worldsSelectWorld,
      setSecrets: worldsSetSecrets,
      importInvite: worldsImportInvite,
      exportInvite: worldsExportInvite,
    },
    config: {
      getConfig: configGetConfig,
      saveConfig: configSaveConfig,
      pickDirectory: configPickDirectory,
      pickFile: configPickFile,
    },
    updates: {
      check: updatesCheck,
      download: updatesDownload,
      install: updatesInstall,
      openDownload: updatesOpenDownload,
      onProgress(listener) {
        updateProgressListeners.add(listener);
        return () => {
          updateProgressListeners.delete(listener);
        };
      },
    },
  };

  Object.defineProperty(window, 'worldpass', {
    value: api,
    writable: true,
    configurable: true,
  });

  return {
    api,
    emitStateChange(snapshot) {
      for (const listener of stateListeners) {
        listener(snapshot);
      }
    },
    emitLog(entry) {
      for (const listener of logListeners) {
        listener(entry);
      }
    },
    emitWarning(warning) {
      for (const listener of warningListeners) {
        listener(warning);
      }
    },
    emitUpdateProgress(progress) {
      for (const listener of updateProgressListeners) {
        listener(progress);
      }
    },
    mocks: {
      stateGet,
      hostStart,
      hostStop,
      hostRetryUpload,
      hostResolveConflict,
      hostForceTakeover,
      hostSendCommand,
      hostForceKill,
      hostAcceptEula,
      hostReset,
      hostCancelConflict,
      hostRefreshStatus,
      snapshotsList,
      snapshotsSetPinned,
      snapshotsRestore,
      snapshotsUpdateNote,
      worldsSelectWorld,
      worldsSetSecrets,
      worldsImportInvite,
      worldsExportInvite,
      configGetConfig,
      configSaveConfig,
      configPickDirectory,
      configPickFile,
      updatesCheck,
      updatesDownload,
      updatesInstall,
      updatesOpenDownload,
    },
  };
}
