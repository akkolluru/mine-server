/**
 * Electron Preload Bridge for WorldPass.
 *
 * Exposes ONLY typed, named methods on `window.worldpass` via `contextBridge`.
 * Never exposes raw `ipcRenderer` or arbitrary channel access.
 */

import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import {
  IPC_CHANNELS,
  type DialogPickDirectoryRequest,
  type DialogPickFileRequest,
  type HostAcceptEulaRequest,
  type HostForceTakeoverRequest,
  type HostRefreshStatusRequest,
  type HostResolveConflictRequest,
  type HostRetryUploadRequest,
  type HostSendCommandRequest,
  type HostStartRequest,
  type HostStopRequest,
  type IpcExportInviteResult,
  type IpcHostControllerSnapshot,
  type IpcHostLogEntry,
  type IpcHostWarning,
  type IpcImportedWorldResult,
  type IpcRestoreSnapshotResult,
  type IpcResult,
  type IpcUploadSnapshotResult,
  type LocalConfig,
  type SnapshotEntry,
  type SnapshotManifest,
  type SnapshotsListRequest,
  type SnapshotsRestoreRequest,
  type SnapshotsSetPinnedRequest,
  type SnapshotsUpdateNoteRequest,
  type WorldPassApi,
  type WorldsExportInviteRequest,
  type WorldsImportInviteRequest,
  type WorldsSelectRequest,
  type WorldsSetSecretsRequest,
} from '../shared';

function subscribe<TPayload>(channel: string, listener: (payload: TPayload) => void): () => void {
  const wrapped = (_event: IpcRendererEvent, payload: TPayload): void => {
    listener(payload);
  };
  ipcRenderer.on(channel, wrapped);
  return () => {
    ipcRenderer.removeListener(channel, wrapped);
  };
}

const worldpassApi: WorldPassApi = {
  state: {
    get(): Promise<IpcResult<IpcHostControllerSnapshot>> {
      return ipcRenderer.invoke(IPC_CHANNELS.stateGet) as Promise<
        IpcResult<IpcHostControllerSnapshot>
      >;
    },
    onStateChange(listener: (snapshot: IpcHostControllerSnapshot) => void): () => void {
      return subscribe(IPC_CHANNELS.stateChanged, listener);
    },
    onLog(listener: (entry: IpcHostLogEntry) => void): () => void {
      return subscribe(IPC_CHANNELS.stateLog, listener);
    },
    onWarning(listener: (warning: IpcHostWarning) => void): () => void {
      return subscribe(IPC_CHANNELS.stateWarning, listener);
    },
  },

  host: {
    start(request?: HostStartRequest): Promise<IpcResult<IpcHostControllerSnapshot>> {
      return ipcRenderer.invoke(IPC_CHANNELS.hostStart, request) as Promise<
        IpcResult<IpcHostControllerSnapshot>
      >;
    },
    stop(request?: HostStopRequest): Promise<IpcResult<IpcUploadSnapshotResult>> {
      return ipcRenderer.invoke(IPC_CHANNELS.hostStop, request) as Promise<
        IpcResult<IpcUploadSnapshotResult>
      >;
    },
    retryUpload(request?: HostRetryUploadRequest): Promise<IpcResult<IpcUploadSnapshotResult>> {
      return ipcRenderer.invoke(IPC_CHANNELS.hostRetryUpload, request) as Promise<
        IpcResult<IpcUploadSnapshotResult>
      >;
    },
    resolveConflict(
      request: HostResolveConflictRequest,
    ): Promise<IpcResult<IpcHostControllerSnapshot>> {
      return ipcRenderer.invoke(IPC_CHANNELS.hostResolveConflict, request) as Promise<
        IpcResult<IpcHostControllerSnapshot>
      >;
    },
    forceTakeover(
      request?: HostForceTakeoverRequest,
    ): Promise<IpcResult<IpcHostControllerSnapshot>> {
      return ipcRenderer.invoke(IPC_CHANNELS.hostForceTakeover, request) as Promise<
        IpcResult<IpcHostControllerSnapshot>
      >;
    },
    sendCommand(request: HostSendCommandRequest): Promise<IpcResult<void>> {
      return ipcRenderer.invoke(IPC_CHANNELS.hostSendCommand, request) as Promise<IpcResult<void>>;
    },
    forceKill(): Promise<IpcResult<void>> {
      return ipcRenderer.invoke(IPC_CHANNELS.hostForceKill) as Promise<IpcResult<void>>;
    },
    acceptEula(request?: HostAcceptEulaRequest): Promise<IpcResult<void>> {
      return ipcRenderer.invoke(IPC_CHANNELS.hostAcceptEula, request) as Promise<IpcResult<void>>;
    },
    reset(): Promise<IpcResult<IpcHostControllerSnapshot>> {
      return ipcRenderer.invoke(IPC_CHANNELS.hostReset) as Promise<
        IpcResult<IpcHostControllerSnapshot>
      >;
    },
    cancelConflict(): Promise<IpcResult<IpcHostControllerSnapshot>> {
      return ipcRenderer.invoke(IPC_CHANNELS.hostCancelConflict) as Promise<
        IpcResult<IpcHostControllerSnapshot>
      >;
    },
    refreshStatus(
      request?: HostRefreshStatusRequest,
    ): Promise<IpcResult<IpcHostControllerSnapshot>> {
      return ipcRenderer.invoke(IPC_CHANNELS.hostRefreshStatus, request) as Promise<
        IpcResult<IpcHostControllerSnapshot>
      >;
    },
  },

  snapshots: {
    list(request?: SnapshotsListRequest): Promise<IpcResult<SnapshotEntry[]>> {
      return ipcRenderer.invoke(IPC_CHANNELS.snapshotsList, request) as Promise<
        IpcResult<SnapshotEntry[]>
      >;
    },
    setPinned(request: SnapshotsSetPinnedRequest): Promise<IpcResult<SnapshotManifest>> {
      return ipcRenderer.invoke(IPC_CHANNELS.snapshotsSetPinned, request) as Promise<
        IpcResult<SnapshotManifest>
      >;
    },
    restore(request: SnapshotsRestoreRequest): Promise<IpcResult<IpcRestoreSnapshotResult>> {
      return ipcRenderer.invoke(IPC_CHANNELS.snapshotsRestore, request) as Promise<
        IpcResult<IpcRestoreSnapshotResult>
      >;
    },
    updateNote(request: SnapshotsUpdateNoteRequest): Promise<IpcResult<SnapshotManifest>> {
      return ipcRenderer.invoke(IPC_CHANNELS.snapshotsUpdateNote, request) as Promise<
        IpcResult<SnapshotManifest>
      >;
    },
  },

  worlds: {
    selectWorld(request: WorldsSelectRequest): Promise<IpcResult<LocalConfig>> {
      return ipcRenderer.invoke(IPC_CHANNELS.worldsSelect, request) as Promise<
        IpcResult<LocalConfig>
      >;
    },
    setSecrets(request: WorldsSetSecretsRequest): Promise<IpcResult<void>> {
      return ipcRenderer.invoke(IPC_CHANNELS.worldsSetSecrets, request) as Promise<IpcResult<void>>;
    },
    importInvite(request: WorldsImportInviteRequest): Promise<IpcResult<IpcImportedWorldResult>> {
      return ipcRenderer.invoke(IPC_CHANNELS.worldsImportInvite, request) as Promise<
        IpcResult<IpcImportedWorldResult>
      >;
    },
    exportInvite(request: WorldsExportInviteRequest): Promise<IpcResult<IpcExportInviteResult>> {
      return ipcRenderer.invoke(IPC_CHANNELS.worldsExportInvite, request) as Promise<
        IpcResult<IpcExportInviteResult>
      >;
    },
  },

  config: {
    getConfig(): Promise<IpcResult<LocalConfig>> {
      return ipcRenderer.invoke(IPC_CHANNELS.configGet) as Promise<IpcResult<LocalConfig>>;
    },
    saveConfig(config: LocalConfig): Promise<IpcResult<LocalConfig>> {
      return ipcRenderer.invoke(IPC_CHANNELS.configSave, config) as Promise<IpcResult<LocalConfig>>;
    },
    pickDirectory(request?: DialogPickDirectoryRequest): Promise<IpcResult<string | null>> {
      return ipcRenderer.invoke(IPC_CHANNELS.dialogPickDirectory, request) as Promise<
        IpcResult<string | null>
      >;
    },
    pickFile(request?: DialogPickFileRequest): Promise<IpcResult<string | null>> {
      return ipcRenderer.invoke(IPC_CHANNELS.dialogPickFile, request) as Promise<
        IpcResult<string | null>
      >;
    },
  },
};

contextBridge.exposeInMainWorld('worldpass', worldpassApi);
