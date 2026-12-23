/**
 * Electron Main-Process IPC handlers with strict Zod request validation,
 * safe error serialization, invite import/export, and push event forwarding.
 */

import type { OpenDialogOptions, OpenDialogReturnValue } from 'electron';
import { readFile, stat } from 'node:fs/promises';
import type { z } from 'zod';
import {
  ConfigSaveRequestSchema,
  DialogPickDirectoryRequestSchema,
  DialogPickFileRequestSchema,
  HostAcceptEulaRequestSchema,
  HostForceTakeoverRequestSchema,
  HostRefreshStatusRequestSchema,
  HostResolveConflictRequestSchema,
  HostRetryUploadRequestSchema,
  HostSendCommandRequestSchema,
  HostStartRequestSchema,
  HostStopRequestSchema,
  INVITE_CODE_PREFIX,
  IPC_CHANNELS,
  SCHEMA_VERSION,
  serializeIpcError,
  SnapshotsListRequestSchema,
  SnapshotsRestoreRequestSchema,
  SnapshotsSetPinnedRequestSchema,
  SnapshotsUpdateNoteRequestSchema,
  WorldPassError,
  WorldsExportInviteRequestSchema,
  WorldsImportInviteRequestSchema,
  WorldsSelectRequestSchema,
  WorldsSetSecretsRequestSchema,
  type InvitePayload,
  type IpcExportInviteResult,
  type IpcHostControllerSnapshot,
  type IpcImportedWorldResult,
  type IpcRestoreSnapshotResult,
  type IpcResult,
  type IpcUploadSnapshotResult,
  type LocalConfig,
  type LocalWorldEntry,
  type SnapshotEntry,
  type SnapshotManifest,
} from '../../shared';
import type { ConfigStore, SecretStore, WorldSecrets } from '../config';
import type {
  ConflictResolution,
  HostControllerSnapshot,
  HostLogEntry,
  HostWarning,
  StartHostingOptions,
  StopAndUploadOptions,
  StorageAdapterFactory,
} from '../controller';
import { decodeInviteCode, decryptInvite, encodeInviteCode } from '../crypto';
import { R2StorageAdapter, type StorageAdapter } from '../storage';
import {
  downloadSnapshot,
  listSnapshots,
  setSnapshotPinned,
  updateSnapshotNote,
  type UploadSnapshotResult,
} from '../sync';

export interface IpcMainLike {
  handle(channel: string, listener: (event: unknown, ...args: unknown[]) => unknown): void;
  removeHandler(channel: string): void;
}

export interface DialogLike {
  showOpenDialog(options: OpenDialogOptions): Promise<OpenDialogReturnValue>;
}

export interface MainWindowLike {
  isDestroyed(): boolean;
  readonly webContents: {
    send(channel: string, ...args: unknown[]): void;
  };
}

export interface HostControllerLike {
  getSnapshot(): HostControllerSnapshot;
  onStateChange(listener: (snapshot: HostControllerSnapshot) => void): () => void;
  onLog(listener: (entry: HostLogEntry) => void): () => void;
  onWarning(listener: (warning: HostWarning) => void): () => void;
  startHosting(options?: StartHostingOptions): Promise<void>;
  stopAndUpload(options?: StopAndUploadOptions): Promise<UploadSnapshotResult>;
  retryUpload(options?: StopAndUploadOptions): Promise<UploadSnapshotResult>;
  resolveConflict(resolution: ConflictResolution): Promise<void>;
  sendCommand(command: string): void;
  forceKill(): Promise<void>;
  acceptEula(worldId?: string): Promise<void>;
  resetFromErrorOrFenced(): Promise<void>;
  cancelConflict(): Promise<void>;
  refreshStatus(worldId?: string): Promise<HostControllerSnapshot>;
  runExclusiveRestore?<T>(fn: () => Promise<T>): Promise<T>;
  clearWorldScopedState?(nextWorldId: string | null): void;
}

export interface IpcHandlerDeps {
  readonly ipcMain: IpcMainLike;
  readonly dialog: DialogLike;
  readonly hostController: HostControllerLike;
  readonly configStore: ConfigStore;
  readonly secretStore: SecretStore;
  readonly createStorageAdapter?: StorageAdapterFactory;
  readonly getMainWindow: () => MainWindowLike | null;
  readonly now?: () => Date;
}

export interface IpcHandlerRegistration {
  dispose(): void;
}

function defaultCreateStorageAdapter(
  world: LocalWorldEntry,
  secrets: WorldSecrets,
): StorageAdapter {
  if (world.r2 === undefined) {
    throw new WorldPassError(
      'WORLD_NOT_CONFIGURED',
      `World "${world.worldId}" is missing R2 account/bucket configuration.`,
    );
  }
  return new R2StorageAdapter({
    accountId: world.r2.accountId,
    bucket: world.r2.bucket,
    accessKeyId: secrets.accessKeyId,
    secretAccessKey: secrets.secretAccessKey,
  });
}

function ok<T>(data: T): IpcResult<T> {
  return { ok: true, data };
}

function fail<T>(error: unknown): IpcResult<T> {
  return { ok: false, error: serializeIpcError(error) };
}

function toStartOptions(
  req:
    | {
        readonly worldId?: string | undefined;
        readonly force?: boolean | undefined;
        readonly allowDrift?: boolean | undefined;
      }
    | undefined,
  forceOverride?: boolean,
): StartHostingOptions {
  const options: {
    worldId?: string;
    force?: boolean;
    allowDrift?: boolean;
  } = {};

  if (req?.worldId !== undefined) {
    options.worldId = req.worldId;
  }
  if (forceOverride !== undefined) {
    options.force = forceOverride;
  } else if (req?.force !== undefined) {
    options.force = req.force;
  }
  if (req?.allowDrift !== undefined) {
    options.allowDrift = req.allowDrift;
  }
  return options;
}

function toStopOptions(
  req:
    | {
        readonly note?: string | undefined;
        readonly pinned?: boolean | undefined;
      }
    | undefined,
): StopAndUploadOptions {
  const options: {
    note?: string;
    pinned?: boolean;
  } = {};

  if (req?.note !== undefined) {
    options.note = req.note;
  }
  if (req?.pinned !== undefined) {
    options.pinned = req.pinned;
  }
  return options;
}

async function resolveWorldAndAdapter(
  deps: Pick<IpcHandlerDeps, 'configStore' | 'secretStore'>,
  createAdapter: StorageAdapterFactory,
  requestedWorldId?: string,
): Promise<{
  readonly config: LocalConfig;
  readonly world: LocalWorldEntry;
  readonly secrets: WorldSecrets;
  readonly adapter: StorageAdapter;
}> {
  const config = await deps.configStore.load();
  const targetWorldId = requestedWorldId ?? config.activeWorldId;
  if (targetWorldId === null) {
    throw new WorldPassError('WORLD_NOT_CONFIGURED', 'No active world is configured.');
  }

  const world = config.worlds.find((entry) => entry.worldId === targetWorldId);
  if (world === undefined) {
    throw new WorldPassError('WORLD_NOT_CONFIGURED', `World "${targetWorldId}" is not configured.`);
  }

  const secrets = await deps.secretStore.getWorldSecrets(world.worldId);
  if (secrets === null) {
    throw new WorldPassError(
      'WORLD_NOT_CONFIGURED',
      `Credentials for world "${world.worldId}" are not configured.`,
    );
  }

  const adapter = createAdapter(world, secrets);
  return { config, world, secrets, adapter };
}

/**
 * Registers all typed WorldPass IPC invoke handlers and wires `HostController`
 * push events to the active main window.
 */
export function registerIpcHandlers(deps: IpcHandlerDeps): IpcHandlerRegistration {
  const createStorageAdapter = deps.createStorageAdapter ?? defaultCreateStorageAdapter;
  const now = deps.now ?? (() => new Date());
  const registeredChannels: string[] = [];

  const assertAuthorizedSender = (event: unknown): void => {
    const mainWindow = deps.getMainWindow();
    if (mainWindow === null || mainWindow.isDestroyed()) {
      return;
    }
    const sender =
      typeof event === 'object' && event !== null && 'sender' in event
        ? (event as { readonly sender?: unknown }).sender
        : undefined;
    if (sender !== undefined && sender !== mainWindow.webContents) {
      throw new WorldPassError('VALIDATION_ERROR', 'IPC request rejected: unauthorized sender.');
    }
  };

  const registerNoArg = <TResult>(
    channel: string,
    handler: () => Promise<TResult> | TResult,
  ): void => {
    deps.ipcMain.handle(channel, async (event): Promise<IpcResult<TResult>> => {
      try {
        assertAuthorizedSender(event);
        return ok(await handler());
      } catch (error) {
        return fail(error);
      }
    });
    registeredChannels.push(channel);
  };

  const registerValidated = <TInput, TResult>(
    channel: string,
    schema: z.ZodType<TInput>,
    handler: (input: TInput) => Promise<TResult> | TResult,
  ): void => {
    deps.ipcMain.handle(channel, async (event, rawPayload): Promise<IpcResult<TResult>> => {
      try {
        assertAuthorizedSender(event);
        const parsed = schema.parse(rawPayload);
        return ok(await handler(parsed));
      } catch (error) {
        return fail(error);
      }
    });
    registeredChannels.push(channel);
  };

  // -------------------------------------------------------------------------
  // State
  // -------------------------------------------------------------------------

  registerNoArg<IpcHostControllerSnapshot>(IPC_CHANNELS.stateGet, () =>
    deps.hostController.getSnapshot(),
  );

  // -------------------------------------------------------------------------
  // Host Lifecycle
  // -------------------------------------------------------------------------

  registerValidated(
    IPC_CHANNELS.hostStart,
    HostStartRequestSchema,
    async (req): Promise<IpcHostControllerSnapshot> => {
      await deps.hostController.startHosting(toStartOptions(req));
      return deps.hostController.getSnapshot();
    },
  );

  registerValidated(
    IPC_CHANNELS.hostStop,
    HostStopRequestSchema,
    async (req): Promise<IpcUploadSnapshotResult> => {
      return await deps.hostController.stopAndUpload(toStopOptions(req));
    },
  );

  registerValidated(
    IPC_CHANNELS.hostRetryUpload,
    HostRetryUploadRequestSchema,
    async (req): Promise<IpcUploadSnapshotResult> => {
      return await deps.hostController.retryUpload(toStopOptions(req));
    },
  );

  registerValidated(
    IPC_CHANNELS.hostResolveConflict,
    HostResolveConflictRequestSchema,
    async (req): Promise<IpcHostControllerSnapshot> => {
      await deps.hostController.resolveConflict(req.resolution);
      return deps.hostController.getSnapshot();
    },
  );

  registerValidated(
    IPC_CHANNELS.hostForceTakeover,
    HostForceTakeoverRequestSchema,
    async (req): Promise<IpcHostControllerSnapshot> => {
      await deps.hostController.startHosting(toStartOptions(req, true));
      return deps.hostController.getSnapshot();
    },
  );

  registerValidated(IPC_CHANNELS.hostSendCommand, HostSendCommandRequestSchema, (req): void => {
    deps.hostController.sendCommand(req.command);
  });

  registerNoArg<void>(IPC_CHANNELS.hostForceKill, async () => {
    await deps.hostController.forceKill();
  });

  registerValidated(
    IPC_CHANNELS.hostAcceptEula,
    HostAcceptEulaRequestSchema,
    async (req): Promise<void> => {
      await deps.hostController.acceptEula(req?.worldId);
    },
  );

  registerNoArg<IpcHostControllerSnapshot>(IPC_CHANNELS.hostReset, async () => {
    await deps.hostController.resetFromErrorOrFenced();
    return deps.hostController.getSnapshot();
  });

  registerNoArg<IpcHostControllerSnapshot>(IPC_CHANNELS.hostCancelConflict, async () => {
    await deps.hostController.cancelConflict();
    return deps.hostController.getSnapshot();
  });

  registerValidated(
    IPC_CHANNELS.hostRefreshStatus,
    HostRefreshStatusRequestSchema,
    async (req): Promise<IpcHostControllerSnapshot> => {
      return await deps.hostController.refreshStatus(req?.worldId);
    },
  );

  // -------------------------------------------------------------------------
  // Snapshots
  // -------------------------------------------------------------------------

  registerValidated(
    IPC_CHANNELS.snapshotsList,
    SnapshotsListRequestSchema,
    async (req): Promise<SnapshotEntry[]> => {
      const { world, adapter } = await resolveWorldAndAdapter(
        deps,
        createStorageAdapter,
        req?.worldId,
      );
      return await listSnapshots({ adapter, worldId: world.worldId });
    },
  );

  registerValidated(
    IPC_CHANNELS.snapshotsSetPinned,
    SnapshotsSetPinnedRequestSchema,
    async (req): Promise<SnapshotManifest> => {
      const { world, adapter } = await resolveWorldAndAdapter(
        deps,
        createStorageAdapter,
        req.worldId,
      );
      return await setSnapshotPinned({
        adapter,
        worldId: world.worldId,
        snapshotId: req.snapshotId,
        pinned: req.pinned,
      });
    },
  );

  registerValidated(
    IPC_CHANNELS.snapshotsRestore,
    SnapshotsRestoreRequestSchema,
    async (req): Promise<IpcRestoreSnapshotResult> => {
      const executeRestore = async (): Promise<IpcRestoreSnapshotResult> => {
        const currentState = deps.hostController.getSnapshot().state;
        if (currentState !== 'idle' && currentState !== 'error') {
          throw new WorldPassError(
            'INVALID_STATE_TRANSITION',
            `Cannot restore snapshot while host controller is in state "${currentState}". Stop hosting before restoring.`,
          );
        }

        const { world, adapter } = await resolveWorldAndAdapter(
          deps,
          createStorageAdapter,
          req.worldId,
        );

        const result = await downloadSnapshot({
          adapter,
          worldId: world.worldId,
          snapshotId: req.snapshotId,
          targetServerDir: world.serverDir,
          backupExisting: req.backupExisting ?? true,
          now,
        });

        await deps.configStore.updateWorldSyncState(
          world.worldId,
          result.entry.snapshotId,
          result.entry.epoch,
        );

        return result;
      };

      if (deps.hostController.runExclusiveRestore !== undefined) {
        return await deps.hostController.runExclusiveRestore(executeRestore);
      }
      return await executeRestore();
    },
  );

  registerValidated(
    IPC_CHANNELS.snapshotsUpdateNote,
    SnapshotsUpdateNoteRequestSchema,
    async (req): Promise<SnapshotManifest> => {
      const { world, adapter } = await resolveWorldAndAdapter(
        deps,
        createStorageAdapter,
        req.worldId,
      );
      return await updateSnapshotNote({
        adapter,
        worldId: world.worldId,
        snapshotId: req.snapshotId,
        note: req.note,
      });
    },
  );

  // -------------------------------------------------------------------------
  // Config, Worlds & Dialogs
  // -------------------------------------------------------------------------

  registerNoArg<LocalConfig>(IPC_CHANNELS.configGet, async () => {
    return await deps.configStore.load();
  });

  registerValidated(
    IPC_CHANNELS.configSave,
    ConfigSaveRequestSchema,
    async (config): Promise<LocalConfig> => {
      const currentState = deps.hostController.getSnapshot().state;
      if (currentState !== 'idle' && currentState !== 'error') {
        throw new WorldPassError(
          'INVALID_STATE_TRANSITION',
          `Cannot save configuration while host controller is in state "${currentState}".`,
        );
      }
      return await deps.configStore.save(config);
    },
  );

  registerValidated(
    IPC_CHANNELS.worldsSelect,
    WorldsSelectRequestSchema,
    async (req): Promise<LocalConfig> => {
      const currentState = deps.hostController.getSnapshot().state;
      if (currentState !== 'idle' && currentState !== 'error') {
        throw new WorldPassError(
          'INVALID_STATE_TRANSITION',
          `Cannot switch active world while host controller is in state "${currentState}".`,
        );
      }
      const updated = await deps.configStore.selectWorld(req.worldId);
      deps.hostController.clearWorldScopedState?.(req.worldId);
      return updated;
    },
  );

  registerValidated(
    IPC_CHANNELS.worldsSetSecrets,
    WorldsSetSecretsRequestSchema,
    async (req): Promise<void> => {
      const currentState = deps.hostController.getSnapshot().state;
      if (currentState !== 'idle' && currentState !== 'error') {
        throw new WorldPassError(
          'INVALID_STATE_TRANSITION',
          `Cannot update world secrets while host controller is in state "${currentState}".`,
        );
      }
      const config = await deps.configStore.load();
      const world = config.worlds.find((entry) => entry.worldId === req.worldId);
      if (world === undefined) {
        throw new WorldPassError(
          'WORLD_NOT_CONFIGURED',
          `World "${req.worldId}" is not configured.`,
        );
      }
      const secrets: WorldSecrets = {
        accessKeyId: req.accessKeyId,
        secretAccessKey: req.secretAccessKey,
        ...(req.playitSecretKey !== undefined && req.playitSecretKey !== null
          ? { playitSecretKey: req.playitSecretKey }
          : {}),
      };
      await deps.secretStore.setWorldSecrets(req.worldId, secrets);
    },
  );

  registerValidated(
    IPC_CHANNELS.worldsImportInvite,
    WorldsImportInviteRequestSchema,
    async (req): Promise<IpcImportedWorldResult> => {
      if (req.selectAfterImport === true) {
        const currentState = deps.hostController.getSnapshot().state;
        if (currentState !== 'idle' && currentState !== 'error') {
          throw new WorldPassError(
            'INVALID_STATE_TRANSITION',
            `Cannot select imported world while host controller is in state "${currentState}".`,
          );
        }
      }

      let rawInvite = req.invite.trim();
      const isWorldPassFilePath =
        !rawInvite.startsWith(INVITE_CODE_PREFIX) &&
        !rawInvite.startsWith('{') &&
        !rawInvite.includes('\0') &&
        rawInvite.toLowerCase().endsWith('.worldpass');
      if (isWorldPassFilePath) {
        try {
          const info = await stat(rawInvite);
          if (info.isFile() && info.size <= 1_048_576) {
            rawInvite = (await readFile(rawInvite, 'utf8')).trim();
          }
        } catch {
          // Not a readable local file; fall through to decryptInvite for standard validation error.
        }
      }
      const payload = rawInvite.startsWith(INVITE_CODE_PREFIX)
        ? await decodeInviteCode(rawInvite, req.passphrase)
        : await decryptInvite(rawInvite, req.passphrase);

      const secrets: WorldSecrets = {
        accessKeyId: payload.r2.accessKeyId,
        secretAccessKey: payload.r2.secretAccessKey,
        ...(payload.playitSecretKey !== undefined
          ? { playitSecretKey: payload.playitSecretKey }
          : {}),
      };

      // Persists secrets first; throws KEYRING_UNAVAILABLE if safeStorage is unavailable
      // so we never write plaintext secrets or partial config state.
      await deps.secretStore.setWorldSecrets(payload.worldId, secrets);

      const existingConfig = await deps.configStore.load();
      const existingWorld = existingConfig.worlds.find((w) => w.worldId === payload.worldId);

      const worldEntry: LocalWorldEntry = {
        ...(existingWorld ?? {}),
        worldId: payload.worldId,
        displayName: payload.worldDisplayName,
        serverDir: req.serverDir,
        r2: {
          accountId: payload.r2.accountId,
          bucket: payload.r2.bucket,
        },
      };

      let finalConfig = await deps.configStore.upsertWorld(worldEntry);
      const shouldSelect =
        req.selectAfterImport === true ||
        (req.selectAfterImport === undefined && finalConfig.activeWorldId === null);

      if (shouldSelect) {
        finalConfig = await deps.configStore.selectWorld(payload.worldId);
      }

      return {
        world: worldEntry,
        config: finalConfig,
      };
    },
  );

  registerValidated(
    IPC_CHANNELS.worldsExportInvite,
    WorldsExportInviteRequestSchema,
    async (req): Promise<IpcExportInviteResult> => {
      const config = await deps.configStore.load();
      const targetWorldId = req.worldId ?? config.activeWorldId;
      if (targetWorldId === null) {
        throw new WorldPassError('WORLD_NOT_CONFIGURED', 'No active world is configured.');
      }

      const world = config.worlds.find((entry) => entry.worldId === targetWorldId);
      if (world === undefined) {
        throw new WorldPassError(
          'WORLD_NOT_CONFIGURED',
          `World "${targetWorldId}" is not configured.`,
        );
      }

      if (world.r2 === undefined) {
        throw new WorldPassError(
          'WORLD_NOT_CONFIGURED',
          `World "${world.worldId}" is missing R2 account/bucket configuration.`,
        );
      }

      const secrets = await deps.secretStore.getWorldSecrets(world.worldId);
      if (secrets === null) {
        throw new WorldPassError(
          'WORLD_NOT_CONFIGURED',
          `Credentials for world "${world.worldId}" are not configured.`,
        );
      }

      const invitePayload: InvitePayload = {
        schemaVersion: SCHEMA_VERSION,
        worldId: world.worldId,
        worldDisplayName: world.displayName ?? world.worldId,
        r2: {
          accountId: world.r2.accountId,
          bucket: world.r2.bucket,
          accessKeyId: secrets.accessKeyId,
          secretAccessKey: secrets.secretAccessKey,
        },
        ...(secrets.playitSecretKey !== undefined
          ? { playitSecretKey: secrets.playitSecretKey }
          : {}),
        createdAt: now().toISOString(),
      };

      const inviteCode = await encodeInviteCode(invitePayload, req.passphrase);
      return { inviteCode };
    },
  );

  registerValidated(
    IPC_CHANNELS.dialogPickDirectory,
    DialogPickDirectoryRequestSchema,
    async (req): Promise<string | null> => {
      const options: OpenDialogOptions = {
        properties: ['openDirectory', 'createDirectory'],
        ...(req?.title !== undefined ? { title: req.title } : {}),
        ...(req?.defaultPath !== undefined ? { defaultPath: req.defaultPath } : {}),
      };
      const result = await deps.dialog.showOpenDialog(options);
      if (result.canceled) {
        return null;
      }
      return result.filePaths[0] ?? null;
    },
  );

  registerValidated(
    IPC_CHANNELS.dialogPickFile,
    DialogPickFileRequestSchema,
    async (req): Promise<string | null> => {
      const options: OpenDialogOptions = {
        properties: ['openFile'],
        ...(req?.title !== undefined ? { title: req.title } : {}),
        ...(req?.defaultPath !== undefined ? { defaultPath: req.defaultPath } : {}),
        ...(req?.filters !== undefined ? { filters: req.filters } : {}),
      };
      const result = await deps.dialog.showOpenDialog(options);
      if (result.canceled) {
        return null;
      }
      return result.filePaths[0] ?? null;
    },
  );

  // -------------------------------------------------------------------------
  // Push Event Forwarding (Main -> Renderer)
  // -------------------------------------------------------------------------

  const sendToRenderer = (channel: string, payload: unknown): void => {
    const win = deps.getMainWindow();
    if (win === null || win.isDestroyed()) {
      return;
    }
    win.webContents.send(channel, payload);
  };

  const unsubState = deps.hostController.onStateChange((snapshot) => {
    sendToRenderer(IPC_CHANNELS.stateChanged, snapshot);
  });
  const unsubLog = deps.hostController.onLog((entry) => {
    sendToRenderer(IPC_CHANNELS.stateLog, entry);
  });
  const unsubWarning = deps.hostController.onWarning((warning) => {
    sendToRenderer(IPC_CHANNELS.stateWarning, warning);
  });

  let disposed = false;
  return {
    dispose(): void {
      if (disposed) {
        return;
      }
      disposed = true;
      unsubState();
      unsubLog();
      unsubWarning();
      for (const channel of registeredChannels) {
        deps.ipcMain.removeHandler(channel);
      }
    },
  };
}
