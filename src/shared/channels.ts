/**
 * Shared IPC channel name constants with zero runtime dependencies.
 *
 * Kept separate from `ipc.ts` so the sandboxed Electron preload script can
 * import `IPC_CHANNELS` without pulling `zod` or other Node/bundled packages
 * into the preload bundle.
 */

export const IPC_CHANNELS = {
  // State queries & push events
  stateGet: 'state:get',
  stateChanged: 'state:changed',
  stateLog: 'state:log',
  stateWarning: 'state:warning',

  // Host lifecycle commands
  hostStart: 'host:start',
  hostStop: 'host:stop',
  hostRetryUpload: 'host:retryUpload',
  hostResolveConflict: 'host:resolveConflict',
  hostForceTakeover: 'host:forceTakeover',
  hostSendCommand: 'host:sendCommand',
  hostForceKill: 'host:forceKill',
  hostAcceptEula: 'host:acceptEula',
  hostReset: 'host:reset',
  hostCancelConflict: 'host:cancelConflict',
  hostRefreshStatus: 'host:refreshStatus',

  // Snapshots
  snapshotsList: 'snapshots:list',
  snapshotsSetPinned: 'snapshots:setPinned',
  snapshotsRestore: 'snapshots:restore',
  snapshotsUpdateNote: 'snapshots:updateNote',

  // Worlds, config & native dialogs
  configGet: 'config:get',
  configSave: 'config:save',
  worldsSelect: 'worlds:select',
  worldsSetSecrets: 'worlds:setSecrets',
  worldsImportInvite: 'worlds:importInvite',
  worldsExportInvite: 'worlds:exportInvite',
  dialogPickDirectory: 'dialog:pickDirectory',
  dialogPickFile: 'dialog:pickFile',

  // Updates
  updatesCheck: 'updates:check',
  updatesOpenDownload: 'updates:openDownload',
  updatesDownload: 'updates:download',
  updatesInstall: 'updates:install',
  updatesProgress: 'updates:progress',
} as const;

export type IpcChannelName = (typeof IPC_CHANNELS)[keyof typeof IPC_CHANNELS];
