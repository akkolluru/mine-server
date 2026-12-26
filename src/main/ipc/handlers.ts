/**
 * Electron Main-Process IPC handlers with strict Zod request validation,
 * safe error serialization, invite import/export, and push event forwarding.
 */

import type { OpenDialogOptions, OpenDialogReturnValue } from 'electron';
import { lstat, open } from 'node:fs/promises';
import path from 'node:path';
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
  INVITE_MAX_INPUT_BYTES,
  IPC_CHANNELS,
  SCHEMA_VERSION,
  serializeIpcError,
  SnapshotsListRequestSchema,
  SnapshotsRestoreRequestSchema,
  SnapshotsSetPinnedRequestSchema,
  SnapshotsUpdateNoteRequestSchema,
  UpdatesOpenDownloadRequestSchema,
  ValidationError,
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
  type IpcUpdateInfo,
  type IpcUpdateProgress,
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
import { isAllowedGitHubDownloadUrl } from '../updates';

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
    readonly mainFrame?: unknown;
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
  readonly checkForUpdates?: () => Promise<IpcUpdateInfo>;
  readonly downloadUpdate?: () => Promise<IpcUpdateProgress>;
  readonly installUpdate?: () => Promise<void>;
  readonly openExternal?: (url: string) => Promise<void>;
}

export interface IpcHandlerRegistration {
  dispose(): void;
}

type ConfigStoreWithRecovery = ConfigStore & {
  loadOrRecover?: () => Promise<{
    readonly config: LocalConfig;
    readonly recoveredFromCorruptPath: string | null;
  }>;
};

async function loadConfigWithRecovery(configStore: ConfigStore): Promise<LocalConfig> {
  const storeWithRecovery = configStore as ConfigStoreWithRecovery;
  if (typeof storeWithRecovery.loadOrRecover === 'function') {
    const result = await storeWithRecovery.loadOrRecover();
    return result.config;
  }
  return await configStore.load();
}

const WINDOWS_DRIVE_ABS_PATTERN = /^[a-zA-Z]:[\\/]/;
const WINDOWS_UNC_PREFIX_PATTERN = /^\\\\[^\\/]+\\[^\\/]+/;

export function assertPlatformValidServerDir(
  serverDir: string,
  platform: NodeJS.Platform = process.platform,
): void {
  const trimmed = serverDir.trim();

  if (platform === 'win32') {
    if (
      trimmed.length === 0 ||
      (!WINDOWS_DRIVE_ABS_PATTERN.test(trimmed) && !WINDOWS_UNC_PREFIX_PATTERN.test(trimmed))
    ) {
      throw new ValidationError(
        `serverDir must be an absolute path on this platform: "${serverDir}".`,
      );
    }
    const resolved = path.win32.resolve(trimmed);
    const root = path.win32.parse(resolved).root;
    if (root.replace(/[\\/]+$/, '') === resolved.replace(/[\\/]+$/, '')) {
      throw new ValidationError(
        `serverDir must not be a filesystem root directory: "${serverDir}".`,
      );
    }
    return;
  }

  if (trimmed.length === 0 || !path.posix.isAbsolute(trimmed)) {
    throw new ValidationError(
      `serverDir must be an absolute path on this platform: "${serverDir}".`,
    );
  }
  const resolved = path.posix.resolve(trimmed);
  if (path.posix.parse(resolved).root === resolved) {
    throw new ValidationError(`serverDir must not be a filesystem root directory: "${serverDir}".`);
  }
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
  const config = await loadConfigWithRecovery(deps.configStore);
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
    const hasSenderProp = typeof event === 'object' && event !== null && 'sender' in event;
    const sender = hasSenderProp ? (event as { readonly sender?: unknown }).sender : undefined;
    if (!hasSenderProp && sender === undefined) {
      return;
    }

    const mainWindow = deps.getMainWindow();
    if (mainWindow === null || mainWindow.isDestroyed() || sender !== mainWindow.webContents) {
      throw new WorldPassError('VALIDATION_ERROR', 'IPC request rejected: unauthorized sender.');
    }

    const senderFrame =
      'senderFrame' in (event as object)
        ? (event as { readonly senderFrame?: unknown }).senderFrame
        : undefined;
    if (
      senderFrame !== undefined &&
      mainWindow.webContents.mainFrame !== undefined &&
      senderFrame !== mainWindow.webContents.mainFrame
    ) {
      throw new WorldPassError(
        'VALIDATION_ERROR',
        'IPC request rejected: unauthorized sender frame.',
      );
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
    return await loadConfigWithRecovery(deps.configStore);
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
      for (const world of config.worlds) {
        assertPlatformValidServerDir(world.serverDir);
      }
      const existing = await loadConfigWithRecovery(deps.configStore);
      const existingWorldsById = new Map(existing.worlds.map((world) => [world.worldId, world]));
      const sanitizedWorlds: LocalWorldEntry[] = config.worlds.map((world) => {
        const persisted = existingWorldsById.get(world.worldId);
        if (persisted === undefined) {
          const sanitized: LocalWorldEntry = { ...world };
          delete sanitized.lastSyncedSnapshotId;
          delete sanitized.lastSyncedEpoch;
          return sanitized;
        }
        const sameSyncTarget =
          world.serverDir === persisted.serverDir &&
          world.r2?.accountId === persisted.r2?.accountId &&
          world.r2?.bucket === persisted.r2?.bucket;
        const merged: LocalWorldEntry = { ...world };
        if (sameSyncTarget && persisted.lastSyncedSnapshotId !== undefined) {
          merged.lastSyncedSnapshotId = persisted.lastSyncedSnapshotId;
        } else {
          delete merged.lastSyncedSnapshotId;
        }
        if (sameSyncTarget && persisted.lastSyncedEpoch !== undefined) {
          merged.lastSyncedEpoch = persisted.lastSyncedEpoch;
        } else {
          delete merged.lastSyncedEpoch;
        }
        return merged;
      });
      const sanitizedConfig: LocalConfig = {
        ...config,
        clientId: existing.clientId,
        worlds: sanitizedWorlds,
      };
      const saved = await deps.configStore.save(sanitizedConfig);

      const nextWorldIds = new Set(sanitizedConfig.worlds.map((world) => world.worldId));
      for (const prevWorld of existing.worlds) {
        if (!nextWorldIds.has(prevWorld.worldId)) {
          await deps.secretStore.deleteWorldSecrets(prevWorld.worldId).catch(() => undefined);
        }
      }

      const activeWorldChanged = sanitizedConfig.activeWorldId !== existing.activeWorldId;
      let activeWorldTargetChanged = false;
      if (!activeWorldChanged && sanitizedConfig.activeWorldId !== null) {
        const prevActive = existingWorldsById.get(sanitizedConfig.activeWorldId);
        const nextActive = sanitizedConfig.worlds.find(
          (world) => world.worldId === sanitizedConfig.activeWorldId,
        );
        activeWorldTargetChanged =
          prevActive?.serverDir !== nextActive?.serverDir ||
          prevActive?.r2?.accountId !== nextActive?.r2?.accountId ||
          prevActive?.r2?.bucket !== nextActive?.r2?.bucket;
      }
      if (activeWorldChanged || activeWorldTargetChanged) {
        deps.hostController.clearWorldScopedState?.(sanitizedConfig.activeWorldId);
      }

      return saved;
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
      const config = await loadConfigWithRecovery(deps.configStore);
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
      assertPlatformValidServerDir(req.serverDir);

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
        let linkInfo: Awaited<ReturnType<typeof lstat>> | null = null;
        try {
          linkInfo = await lstat(rawInvite);
        } catch {
          // Not a readable local file; fall through to decryptInvite for standard validation error.
        }

        if (linkInfo !== null) {
          if (linkInfo.isSymbolicLink()) {
            throw new WorldPassError(
              'INVALID_INVITE_FORMAT',
              'Invite file cannot be a symbolic link.',
            );
          }
          if (linkInfo.isFile()) {
            const fh = await open(rawInvite, 'r');
            try {
              const fileInfo = await fh.stat();
              if (!fileInfo.isFile()) {
                throw new WorldPassError(
                  'INVALID_INVITE_FORMAT',
                  'Invite path must reference a regular file.',
                );
              }
              if (fileInfo.size > INVITE_MAX_INPUT_BYTES) {
                throw new WorldPassError(
                  'INVALID_INVITE_FORMAT',
                  `Invite file exceeds maximum allowed size of ${INVITE_MAX_INPUT_BYTES} bytes.`,
                );
              }
              const buffer = Buffer.allocUnsafe(INVITE_MAX_INPUT_BYTES + 1);
              let totalRead = 0;
              while (totalRead < buffer.length) {
                const { bytesRead } = await fh.read(
                  buffer,
                  totalRead,
                  buffer.length - totalRead,
                  null,
                );
                if (bytesRead === 0) {
                  break;
                }
                totalRead += bytesRead;
              }
              if (totalRead > INVITE_MAX_INPUT_BYTES) {
                throw new WorldPassError(
                  'INVALID_INVITE_FORMAT',
                  `Invite file exceeds maximum allowed size of ${INVITE_MAX_INPUT_BYTES} bytes.`,
                );
              }
              rawInvite = buffer.subarray(0, totalRead).toString('utf8').trim();
            } finally {
              await fh.close();
            }
          }
        }
      }
      const payload = rawInvite.startsWith(INVITE_CODE_PREFIX)
        ? await decodeInviteCode(rawInvite, req.passphrase)
        : await decryptInvite(rawInvite, req.passphrase);

      const existingConfig = await loadConfigWithRecovery(deps.configStore);
      const willSelect =
        req.selectAfterImport === true ||
        (req.selectAfterImport !== false && existingConfig.activeWorldId === null);
      const overwritesActiveWorld = existingConfig.activeWorldId === payload.worldId;

      if (willSelect || overwritesActiveWorld) {
        const currentState = deps.hostController.getSnapshot().state;
        if (currentState !== 'idle' && currentState !== 'error') {
          throw new WorldPassError(
            'INVALID_STATE_TRANSITION',
            `Cannot import world while host controller is in state "${currentState}".`,
          );
        }
      }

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

      const existingWorld = existingConfig.worlds.find((w) => w.worldId === payload.worldId);
      const preserveSyncState =
        existingWorld !== undefined &&
        req.serverDir === existingWorld.serverDir &&
        payload.r2.accountId === existingWorld.r2?.accountId &&
        payload.r2.bucket === existingWorld.r2?.bucket;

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
      if (!preserveSyncState) {
        delete worldEntry.lastSyncedSnapshotId;
        delete worldEntry.lastSyncedEpoch;
      }

      let finalConfig = await deps.configStore.upsertWorld(worldEntry);
      const shouldSelect =
        req.selectAfterImport === true ||
        (req.selectAfterImport !== false && finalConfig.activeWorldId === null);

      if (shouldSelect) {
        finalConfig = await deps.configStore.selectWorld(payload.worldId);
        deps.hostController.clearWorldScopedState?.(payload.worldId);
      } else if (overwritesActiveWorld) {
        deps.hostController.clearWorldScopedState?.(payload.worldId);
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
      const config = await loadConfigWithRecovery(deps.configStore);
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
  // App Updates
  // -------------------------------------------------------------------------

  registerNoArg<IpcUpdateInfo>(IPC_CHANNELS.updatesCheck, async () => {
    if (deps.checkForUpdates === undefined) {
      throw new WorldPassError('UPDATE_CHECK_FAILED', 'Update checker is not configured.');
    }
    return await deps.checkForUpdates();
  });

  registerNoArg<IpcUpdateProgress>(IPC_CHANNELS.updatesDownload, async () => {
    if (deps.downloadUpdate === undefined) {
      throw new WorldPassError('UPDATE_INSTALL_FAILED', 'Update downloader is not configured.');
    }
    return await deps.downloadUpdate();
  });

  registerNoArg<void>(IPC_CHANNELS.updatesInstall, async () => {
    if (deps.installUpdate === undefined) {
      throw new WorldPassError('UPDATE_INSTALL_FAILED', 'Update installer is not configured.');
    }
    await deps.installUpdate();
  });

  registerValidated(
    IPC_CHANNELS.updatesOpenDownload,
    UpdatesOpenDownloadRequestSchema,
    async (req): Promise<void> => {
      if (!isAllowedGitHubDownloadUrl(req.url)) {
        throw new ValidationError(
          'Download URL must be an HTTPS URL hosted on github.com or objects.githubusercontent.com.',
        );
      }
      if (deps.openExternal === undefined) {
        throw new WorldPassError('UPDATE_CHECK_FAILED', 'External link opener is not configured.');
      }
      await deps.openExternal(req.url);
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
