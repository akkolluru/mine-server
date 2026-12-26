/**
 * Shared typed IPC channel contracts, Zod request validation schemas,
 * error serialization, and the renderer-facing `WorldPassApi` interface.
 */

import { z } from 'zod';
import { INVITE_MAX_INPUT_BYTES, INVITE_MIN_PASSPHRASE_LENGTH } from './constants';
import { isWorldPassError } from './errors';
import {
  LocalConfigSchema,
  SafeAbsoluteNonRootPathSchema,
  SafePlayitSecretKeySchema,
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

export { IPC_CHANNELS, type IpcChannelName } from './channels';

// ---------------------------------------------------------------------------
// Result & Error Shapes
// ---------------------------------------------------------------------------

export interface IpcErrorShape {
  readonly code: string;
  readonly message: string;
}

export type IpcResult<T> =
  { readonly ok: true; readonly data: T } | { readonly ok: false; readonly error: IpcErrorShape };

const CONTROL_CHARS_PATTERN = /[\0\r\n]/;

function sanitizeInternalErrorMessage(rawMessage: string): string {
  return rawMessage
    .replace(/([a-z][a-z0-9+.-]*:\/\/)([^@\s/]+)@/gi, '$1[REDACTED]@')
    .replace(/(--(?:secret|passphrase)(?:=|\s+))(\S+)/gi, '$1[REDACTED]')
    .replace(/(["']?passphrase["']?\s*[:=]\s*)(["'])([^"'\r\n]*)\2/gi, '$1$2[REDACTED]$2')
    .replace(/(\bpassphrase\s+)(["'])([^"'\r\n]*)\2/gi, '$1$2[REDACTED]$2')
    .replace(
      /(["']?(?:secretAccessKey|accessKeyId|playitSecretKey|aws_secret_access_key|AWSAccessKeyId|passphrase)["']?\s*[:=]\s*["']?)([^"',\s}\r\n]+)/gi,
      '$1[REDACTED]',
    )
    .replace(/\bWP1\.[A-Za-z0-9_-]+/g, 'WP1.[REDACTED]')
    .replace(
      /(Authorization\s*:\s*(?:AWS4-HMAC-SHA256|Bearer|Basic)\s+)([^\r\n]+)/gi,
      '$1[REDACTED]',
    )
    .replace(
      /\b(Credential|Signature|X-Amz-Security-Token|X-Amz-Credential|X-Amz-Signature|AWSAccessKeyId)=([^\s&,;]+)/gi,
      '$1=[REDACTED]',
    );
}

/**
 * Serializes any thrown value into a safe, typed `{ code, message }` IPC error shape.
 */
export function serializeIpcError(error: unknown): IpcErrorShape {
  if (isWorldPassError(error)) {
    return {
      code: error.code,
      message: sanitizeInternalErrorMessage(error.message),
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
      message: sanitizeInternalErrorMessage(details.length > 0 ? details : error.message),
    };
  }

  if (error instanceof Error) {
    return {
      code: 'INTERNAL_ERROR',
      message: sanitizeInternalErrorMessage(error.message),
    };
  }

  return {
    code: 'INTERNAL_ERROR',
    message: sanitizeInternalErrorMessage(String(error)),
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

export interface IpcUpdateInfo {
  readonly currentVersion: string;
  readonly latestVersion: string;
  readonly updateAvailable: boolean;
  readonly noReleaseFound?: boolean;
  readonly releaseUrl: string;
  readonly downloadUrl: string | null;
  readonly assetName: string | null;
  readonly releaseNotes: string | null;
  readonly publishedAt: string | null;
  readonly checkedAt: string;
  readonly canAutoInstall?: boolean;
  readonly autoInstallAssetUrl?: string | null;
  readonly autoInstallAssetName?: string | null;
  readonly checksumUrl?: string | null;
}

export type UpdateProgressStage =
  'idle' | 'downloading' | 'verifying' | 'extracting' | 'ready' | 'installing' | 'error';

export interface IpcUpdateProgress {
  readonly stage: UpdateProgressStage;
  readonly percent: number | null;
  readonly bytesDownloaded?: number;
  readonly totalBytes?: number | null;
  readonly message?: string;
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
    command: z
      .string()
      .refine(
        (value) => !CONTROL_CHARS_PATTERN.test(value),
        'Command must not contain NUL or newline characters',
      )
      .pipe(z.string().trim().min(1).max(1024)),
  })
  .strict();

export const HostAcceptEulaRequestSchema = z
  .object({
    worldId: WorldIdSchema.optional(),
  })
  .strict()
  .optional();

export const HostRefreshStatusRequestSchema = z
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

export const WorldsSetSecretsRequestSchema = z
  .object({
    worldId: WorldIdSchema,
    accessKeyId: z.string().trim().min(1).max(256),
    secretAccessKey: z.string().trim().min(1).max(512),
    playitSecretKey: SafePlayitSecretKeySchema.nullable().optional(),
  })
  .strict();

export const WorldsImportInviteRequestSchema = z
  .object({
    invite: z.string().min(1).max(INVITE_MAX_INPUT_BYTES),
    passphrase: z.string().min(1).max(256),
    serverDir: SafeAbsoluteNonRootPathSchema,
    selectAfterImport: z.boolean().optional(),
  })
  .strict();

export const WorldsExportInviteRequestSchema = z
  .object({
    worldId: WorldIdSchema.optional(),
    passphrase: z.string().min(INVITE_MIN_PASSPHRASE_LENGTH).max(256),
  })
  .strict();

function createSafeDialogStringSchema(maxLength: number, label: string) {
  return z
    .string()
    .refine(
      (value) => !CONTROL_CHARS_PATTERN.test(value),
      `${label} must not contain NUL or newline characters`,
    )
    .pipe(z.string().min(1).max(maxLength));
}

export const DialogFileFilterSchema = z
  .object({
    name: createSafeDialogStringSchema(128, 'Filter name'),
    extensions: z.array(createSafeDialogStringSchema(32, 'Filter extension')).min(1).max(32),
  })
  .strict();

export const DialogPickDirectoryRequestSchema = z
  .object({
    title: createSafeDialogStringSchema(256, 'Dialog title').optional(),
    defaultPath: createSafeDialogStringSchema(4096, 'Dialog defaultPath').optional(),
  })
  .strict()
  .optional();

export const DialogPickFileRequestSchema = z
  .object({
    title: createSafeDialogStringSchema(256, 'Dialog title').optional(),
    defaultPath: createSafeDialogStringSchema(4096, 'Dialog defaultPath').optional(),
    filters: z.array(DialogFileFilterSchema).max(32).optional(),
  })
  .strict()
  .optional();

export const UpdatesOpenDownloadRequestSchema = z
  .object({
    url: z.string().url().max(2048),
  })
  .strict();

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
export type HostRefreshStatusRequest = z.infer<typeof HostRefreshStatusRequestSchema>;

export type SnapshotsListRequest = z.infer<typeof SnapshotsListRequestSchema>;
export type SnapshotsSetPinnedRequest = z.infer<typeof SnapshotsSetPinnedRequestSchema>;
export type SnapshotsRestoreRequest = z.infer<typeof SnapshotsRestoreRequestSchema>;
export type SnapshotsUpdateNoteRequest = z.infer<typeof SnapshotsUpdateNoteRequestSchema>;

export type WorldsSelectRequest = z.infer<typeof WorldsSelectRequestSchema>;
export type WorldsSetSecretsRequest = z.infer<typeof WorldsSetSecretsRequestSchema>;
export type WorldsImportInviteRequest = z.infer<typeof WorldsImportInviteRequestSchema>;
export type WorldsExportInviteRequest = z.infer<typeof WorldsExportInviteRequestSchema>;

export type DialogFileFilter = z.infer<typeof DialogFileFilterSchema>;
export type DialogPickDirectoryRequest = z.infer<typeof DialogPickDirectoryRequestSchema>;
export type DialogPickFileRequest = z.infer<typeof DialogPickFileRequestSchema>;

export type UpdatesOpenDownloadRequest = z.infer<typeof UpdatesOpenDownloadRequestSchema>;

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
    reset(): Promise<IpcResult<IpcHostControllerSnapshot>>;
    cancelConflict(): Promise<IpcResult<IpcHostControllerSnapshot>>;
    refreshStatus(
      request?: HostRefreshStatusRequest,
    ): Promise<IpcResult<IpcHostControllerSnapshot>>;
  };
  readonly snapshots: {
    list(request?: SnapshotsListRequest): Promise<IpcResult<SnapshotEntry[]>>;
    setPinned(request: SnapshotsSetPinnedRequest): Promise<IpcResult<SnapshotManifest>>;
    restore(request: SnapshotsRestoreRequest): Promise<IpcResult<IpcRestoreSnapshotResult>>;
    updateNote(request: SnapshotsUpdateNoteRequest): Promise<IpcResult<SnapshotManifest>>;
  };
  readonly worlds: {
    selectWorld(request: WorldsSelectRequest): Promise<IpcResult<LocalConfig>>;
    setSecrets(request: WorldsSetSecretsRequest): Promise<IpcResult<void>>;
    importInvite(request: WorldsImportInviteRequest): Promise<IpcResult<IpcImportedWorldResult>>;
    exportInvite(request: WorldsExportInviteRequest): Promise<IpcResult<IpcExportInviteResult>>;
  };
  readonly config: {
    getConfig(): Promise<IpcResult<LocalConfig>>;
    saveConfig(config: LocalConfig): Promise<IpcResult<LocalConfig>>;
    pickDirectory(request?: DialogPickDirectoryRequest): Promise<IpcResult<string | null>>;
    pickFile(request?: DialogPickFileRequest): Promise<IpcResult<string | null>>;
  };
  readonly updates: {
    check(): Promise<IpcResult<IpcUpdateInfo>>;
    download(): Promise<IpcResult<IpcUpdateProgress>>;
    install(): Promise<IpcResult<void>>;
    openDownload(request: UpdatesOpenDownloadRequest): Promise<IpcResult<void>>;
    onProgress(listener: (progress: IpcUpdateProgress) => void): () => void;
  };
}

declare global {
  interface Window {
    readonly worldpass: WorldPassApi;
  }
}
