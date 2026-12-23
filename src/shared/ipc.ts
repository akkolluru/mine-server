/**
 * Shared typed IPC channel contracts, Zod request validation schemas,
 * error serialization, and the renderer-facing `WorldPassApi` interface.
 */

import { z } from 'zod';
import { INVITE_MIN_PASSPHRASE_LENGTH } from './constants';
import { isWorldPassError } from './errors';
import {
  LocalConfigSchema,
  SnapshotIdSchema,
  WorldIdSchema,
  type LocalConfig,
  type LocalWorldEntry,
  type LockState,
  type SnapshotEntry,
  type SnapshotManifest,
  type WorldMetadata,
} from './schemas';

// ---------------------------------------------------------------------------
// Channel Map
// ---------------------------------------------------------------------------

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

  // Snapshots
  snapshotsList: 'snapshots:list',
  snapshotsSetPinned: 'snapshots:setPinned',
  snapshotsRestore: 'snapshots:restore',
  snapshotsUpdateNote: 'snapshots:updateNote',

  // Worlds, config & native dialogs
  configGet: 'config:get',
  configSave: 'config:save',
  worldsSelect: 'worlds:select',
  worldsImportInvite: 'worlds:importInvite',
  worldsExportInvite: 'worlds:exportInvite',
  dialogPickDirectory: 'dialog:pickDirectory',
  dialogPickFile: 'dialog:pickFile',
} as const;

export type IpcChannelName = (typeof IPC_CHANNELS)[keyof typeof IPC_CHANNELS];

// ---------------------------------------------------------------------------
// Result & Error Shapes
// ---------------------------------------------------------------------------

export interface IpcErrorShape {
  readonly code: string;
  readonly message: string;
}

export type IpcResult<T> =
  { readonly ok: true; readonly data: T } | { readonly ok: false; readonly error: IpcErrorShape };

/**
 * Serializes any thrown value into a safe, typed `{ code, message }` IPC error shape.
 */
export function serializeIpcError(error: unknown): IpcErrorShape {
  if (isWorldPassError(error)) {
    return {
      code: error.code,
      message: error.message,
    };
  }

  if (error instanceof z.ZodError) {
    const details = error.issues
      .map((issue) => {
        const pathPrefix = issue.path.length > 0 ? `${issue.path.join('.')}: ` : '';
        return `${pathPrefix}${issue.message}`;
      })
      .join('; ');
    return {
      code: 'VALIDATION_ERROR',
      message: details.length > 0 ? details : error.message,
    };
  }

  if (error instanceof Error) {
    return {
      code: 'INTERNAL_ERROR',
      message: error.message,
    };
  }

  return {
    code: 'INTERNAL_ERROR',
    message: String(error),
  };
}

// ---------------------------------------------------------------------------
// Shared View / Response Types (Renderer-Safe)
// ---------------------------------------------------------------------------

export type IpcHostState =
  | 'idle'
  | 'checking'
  | 'conflict'
  | 'downloading'
  | 'starting'
  | 'hosting'
  | 'stopping'
  | 'uploading'
  | 'upload_failed'
  | 'fenced'
  | 'error';

export type IpcPlayitStatus = 'stopped' | 'starting' | 'connected' | 'error';

export interface IpcDriftComparison {
  readonly matches: boolean;
  readonly jarChanged: boolean;
  readonly addedMods: string[];
  readonly removedMods: string[];
  readonly changedMods: string[];
}

export interface IpcLockSnapshot {
  readonly ownerId: string;
  readonly ownerName: string;
  readonly epoch: number;
  readonly leaseExpiresAt: string;
  readonly state: LockState;
  readonly serverDateIso: string;
}

export interface IpcConflictInfo {
  readonly localSnapshotId: string | null;
  readonly localEpoch: number;
  readonly cloudSnapshotId: string;
  readonly cloudEpoch: number;
  readonly cloudUpdatedAt: string;
  readonly cloudCreatedBy: string;
}

export interface IpcHostControllerSnapshot {
  readonly state: IpcHostState;
  readonly worldId: string | null;
  readonly lock: IpcLockSnapshot | null;
  readonly tunnelStatus: IpcPlayitStatus;
  readonly tunnelAddress: string | null;
  readonly drift: IpcDriftComparison | null;
  readonly conflict: IpcConflictInfo | null;
  readonly stopTimedOut: boolean;
  readonly lastError: IpcErrorShape | null;
  readonly latestMetadata: WorldMetadata | null;
  readonly serverReady: boolean;
}

export interface IpcHostLogEntry {
  readonly source: 'minecraft' | 'playit' | 'system';
  readonly stream: 'stdout' | 'stderr' | 'info';
  readonly line: string;
  readonly timestamp: string;
}

export interface IpcHostWarning {
  readonly code: string;
  readonly message: string;
  readonly details?: unknown;
}

export interface IpcUploadSnapshotResult {
  readonly entry: SnapshotEntry;
  readonly manifest: SnapshotManifest;
  readonly metadata: WorldMetadata;
  readonly prunedSnapshotIds: string[];
  readonly warnings: string[];
}

export interface IpcRestoreSnapshotResult {
  readonly entry: SnapshotEntry;
  readonly backups: string[];
}

export interface IpcImportedWorldResult {
  readonly world: LocalWorldEntry;
  readonly config: LocalConfig;
}

export interface IpcExportInviteResult {
  readonly inviteCode: string;
}

// ---------------------------------------------------------------------------
// Request Payload Zod Schemas
// ---------------------------------------------------------------------------

export const HostStartRequestSchema = z
  .object({
    worldId: WorldIdSchema.optional(),
    force: z.boolean().optional(),
    allowDrift: z.boolean().optional(),
  })
  .strict()
  .optional();

export const HostStopRequestSchema = z
  .object({
    note: z.string().max(280).optional(),
    pinned: z.boolean().optional(),
  })
  .strict()
  .optional();

export const HostRetryUploadRequestSchema = z
  .object({
    note: z.string().max(280).optional(),
    pinned: z.boolean().optional(),
  })
  .strict()
  .optional();

export const HostResolveConflictRequestSchema = z
  .object({
    resolution: z.enum(['use_cloud', 'keep_local']),
  })
  .strict();

export const HostForceTakeoverRequestSchema = z
  .object({
    worldId: WorldIdSchema.optional(),
    allowDrift: z.boolean().optional(),
  })
  .strict()
  .optional();

export const HostSendCommandRequestSchema = z
  .object({
    command: z.string().min(1),
  })
  .strict();

export const HostAcceptEulaRequestSchema = z
  .object({
    worldId: WorldIdSchema.optional(),
  })
  .strict()
  .optional();

export const SnapshotsListRequestSchema = z
  .object({
    worldId: WorldIdSchema.optional(),
  })
  .strict()
  .optional();

export const SnapshotsSetPinnedRequestSchema = z
  .object({
    worldId: WorldIdSchema.optional(),
    snapshotId: SnapshotIdSchema,
    pinned: z.boolean(),
  })
  .strict();

export const SnapshotsRestoreRequestSchema = z
  .object({
    worldId: WorldIdSchema.optional(),
    snapshotId: SnapshotIdSchema,
    backupExisting: z.boolean().optional(),
  })
  .strict();

export const SnapshotsUpdateNoteRequestSchema = z
  .object({
    worldId: WorldIdSchema.optional(),
    snapshotId: SnapshotIdSchema,
    note: z.string().max(280).nullable(),
  })
  .strict();

export const ConfigSaveRequestSchema = LocalConfigSchema;

export const WorldsSelectRequestSchema = z
  .object({
    worldId: WorldIdSchema.nullable(),
  })
  .strict();

export const WorldsImportInviteRequestSchema = z
  .object({
    invite: z.string().min(1),
    passphrase: z.string().min(1),
    serverDir: z.string().min(1),
    selectAfterImport: z.boolean().optional(),
  })
  .strict();

export const WorldsExportInviteRequestSchema = z
  .object({
    worldId: WorldIdSchema.optional(),
    passphrase: z.string().min(INVITE_MIN_PASSPHRASE_LENGTH),
  })
  .strict();

export const DialogFileFilterSchema = z
  .object({
    name: z.string().min(1),
    extensions: z.array(z.string().min(1)).min(1),
  })
  .strict();

export const DialogPickDirectoryRequestSchema = z
  .object({
    title: z.string().min(1).optional(),
    defaultPath: z.string().min(1).optional(),
  })
  .strict()
  .optional();

export const DialogPickFileRequestSchema = z
  .object({
    title: z.string().min(1).optional(),
    defaultPath: z.string().min(1).optional(),
    filters: z.array(DialogFileFilterSchema).optional(),
  })
  .strict()
  .optional();

// ---------------------------------------------------------------------------
// Inferred Request Types
// ---------------------------------------------------------------------------

export type HostStartRequest = z.infer<typeof HostStartRequestSchema>;
export type HostStopRequest = z.infer<typeof HostStopRequestSchema>;
export type HostRetryUploadRequest = z.infer<typeof HostRetryUploadRequestSchema>;
export type HostResolveConflictRequest = z.infer<typeof HostResolveConflictRequestSchema>;
export type HostForceTakeoverRequest = z.infer<typeof HostForceTakeoverRequestSchema>;
export type HostSendCommandRequest = z.infer<typeof HostSendCommandRequestSchema>;
export type HostAcceptEulaRequest = z.infer<typeof HostAcceptEulaRequestSchema>;

export type SnapshotsListRequest = z.infer<typeof SnapshotsListRequestSchema>;
export type SnapshotsSetPinnedRequest = z.infer<typeof SnapshotsSetPinnedRequestSchema>;
export type SnapshotsRestoreRequest = z.infer<typeof SnapshotsRestoreRequestSchema>;
export type SnapshotsUpdateNoteRequest = z.infer<typeof SnapshotsUpdateNoteRequestSchema>;

export type WorldsSelectRequest = z.infer<typeof WorldsSelectRequestSchema>;
export type WorldsImportInviteRequest = z.infer<typeof WorldsImportInviteRequestSchema>;
export type WorldsExportInviteRequest = z.infer<typeof WorldsExportInviteRequestSchema>;

export type DialogFileFilter = z.infer<typeof DialogFileFilterSchema>;
export type DialogPickDirectoryRequest = z.infer<typeof DialogPickDirectoryRequestSchema>;
export type DialogPickFileRequest = z.infer<typeof DialogPickFileRequestSchema>;

// ---------------------------------------------------------------------------
// Preload Renderer API Contract (`window.worldpass`)
// ---------------------------------------------------------------------------

export interface WorldPassApi {
  readonly state: {
    get(): Promise<IpcResult<IpcHostControllerSnapshot>>;
    onStateChange(listener: (snapshot: IpcHostControllerSnapshot) => void): () => void;
    onLog(listener: (entry: IpcHostLogEntry) => void): () => void;
    onWarning(listener: (warning: IpcHostWarning) => void): () => void;
  };
  readonly host: {
    start(request?: HostStartRequest): Promise<IpcResult<IpcHostControllerSnapshot>>;
    stop(request?: HostStopRequest): Promise<IpcResult<IpcUploadSnapshotResult>>;
    retryUpload(request?: HostRetryUploadRequest): Promise<IpcResult<IpcUploadSnapshotResult>>;
    resolveConflict(
      request: HostResolveConflictRequest,
    ): Promise<IpcResult<IpcHostControllerSnapshot>>;
    forceTakeover(
      request?: HostForceTakeoverRequest,
    ): Promise<IpcResult<IpcHostControllerSnapshot>>;
    sendCommand(request: HostSendCommandRequest): Promise<IpcResult<void>>;
    forceKill(): Promise<IpcResult<void>>;
    acceptEula(request?: HostAcceptEulaRequest): Promise<IpcResult<void>>;
  };
  readonly snapshots: {
    list(request?: SnapshotsListRequest): Promise<IpcResult<SnapshotEntry[]>>;
    setPinned(request: SnapshotsSetPinnedRequest): Promise<IpcResult<SnapshotManifest>>;
    restore(request: SnapshotsRestoreRequest): Promise<IpcResult<IpcRestoreSnapshotResult>>;
    updateNote(request: SnapshotsUpdateNoteRequest): Promise<IpcResult<SnapshotManifest>>;
  };
  readonly worlds: {
    selectWorld(request: WorldsSelectRequest): Promise<IpcResult<LocalConfig>>;
    importInvite(request: WorldsImportInviteRequest): Promise<IpcResult<IpcImportedWorldResult>>;
    exportInvite(request: WorldsExportInviteRequest): Promise<IpcResult<IpcExportInviteResult>>;
  };
  readonly config: {
    getConfig(): Promise<IpcResult<LocalConfig>>;
    saveConfig(config: LocalConfig): Promise<IpcResult<LocalConfig>>;
    pickDirectory(request?: DialogPickDirectoryRequest): Promise<IpcResult<string | null>>;
    pickFile(request?: DialogPickFileRequest): Promise<IpcResult<string | null>>;
  };
}

declare global {
  interface Window {
    readonly worldpass: WorldPassApi;
  }
}
