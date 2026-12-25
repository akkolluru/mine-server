/**
 * HostController state machine orchestrating distributed locks, snapshot sync,
 * drift checks, playit.gg tunnel, and the local Minecraft Java server.
 */

import { randomUUID } from 'node:crypto';
import {
  isWorldPassError,
  SnapshotManifestSchema,
  ValidationError,
  WorldMetadataSchema,
  WorldPassError,
  type LocalConfig,
  type LocalWorldEntry,
  type LockState,
  type SnapshotManifest,
  type WorldMetadata,
} from '../../shared';
import { getMetadataKey, getSnapshotManifestKey } from '../../shared/keys';
import type { ConfigStore, SecretStore, WorldSecrets } from '../config';
import {
  inspectRemoteLock,
  LockHeldByOtherError,
  LockManager,
  type LockLease,
  type RemoteLockInspection,
} from '../lock';
import {
  acceptEula as defaultAcceptEula,
  checkEula as defaultCheckEula,
  detectJava as defaultDetectJava,
  detectPlayit as defaultDetectPlayit,
  MinecraftRunner,
  PlayitManager,
  type DetectJavaOptions,
  type DetectPlayitOptions,
  type EulaStatus,
  type JavaDetectionResult,
  type MinecraftExitEvent,
  type MinecraftLogLine,
  type MinecraftStartOptions,
  type PlayitDetectionResult,
  type PlayitLineListener,
  type PlayitSpawnFn,
  type PlayitStartOptions,
  type PlayitStatus,
  type PlayitStatusListener,
  type PlayitUnexpectedExitEvent,
  type PlayitUnexpectedExitListener,
} from '../process';
import { R2StorageAdapter, type StorageAdapter } from '../storage';
import {
  collectSnapshotPaths,
  compareDrift,
  computeDriftFingerprint,
  downloadSnapshot,
  uploadSnapshot,
  type DriftComparison,
  type SnapshotLockGuard,
  type UploadSnapshotResult,
} from '../sync';

export type HostState =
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

export interface LockSnapshot {
  readonly ownerId: string;
  readonly ownerName: string;
  readonly epoch: number;
  readonly leaseExpiresAt: string;
  readonly state: LockState;
  readonly serverDateIso: string;
}

export interface ConflictInfo {
  readonly localSnapshotId: string | null;
  readonly localEpoch: number;
  readonly cloudSnapshotId: string;
  readonly cloudEpoch: number;
  readonly cloudUpdatedAt: string;
  readonly cloudCreatedBy: string;
}

export interface HostControllerError {
  readonly code: string;
  readonly message: string;
}

export interface HostControllerSnapshot {
  readonly state: HostState;
  readonly worldId: string | null;
  readonly lock: LockSnapshot | null;
  readonly tunnelStatus: PlayitStatus;
  readonly tunnelAddress: string | null;
  readonly drift: DriftComparison | null;
  readonly conflict: ConflictInfo | null;
  readonly stopTimedOut: boolean;
  readonly lastError: HostControllerError | null;
  readonly latestMetadata: WorldMetadata | null;
  readonly serverReady: boolean;
}

export interface HostLogEntry {
  readonly source: 'minecraft' | 'playit' | 'system';
  readonly stream: 'stdout' | 'stderr' | 'info';
  readonly line: string;
  readonly timestamp: string;
}

export interface HostWarning {
  readonly code: string;
  readonly message: string;
  readonly details?: unknown;
}

export interface StartHostingOptions {
  readonly worldId?: string;
  readonly force?: boolean;
  readonly allowDrift?: boolean;
}

export interface StopAndUploadOptions {
  readonly note?: string;
  readonly pinned?: boolean;
}

export type ConflictResolution = 'use_cloud' | 'keep_local';

export interface MinecraftRunnerLike {
  isRunning(): boolean;
  isReady(): boolean;
  isStopTimedOut(): boolean;
  onLine(listener: (event: MinecraftLogLine) => void): () => void;
  onReady(listener: () => void): () => void;
  onExit(listener: (event: MinecraftExitEvent) => void): () => void;
  onStopTimeout(listener: () => void): () => void;
  start(options: MinecraftStartOptions): Promise<JavaDetectionResult>;
  sendCommand(command: string): void;
  stop(): Promise<void>;
  forceKill(): Promise<void>;
}

export interface PlayitManagerLike {
  isRunning(): boolean;
  getStatus(): PlayitStatus;
  getTunnelAddress(): string | null;
  onLine(callback: PlayitLineListener): () => void;
  onStatusChange(callback: PlayitStatusListener): () => void;
  onTunnelAddressChange?(callback: (address: string | null) => void): () => void;
  onUnexpectedExit(callback: PlayitUnexpectedExitListener): () => void;
  start(options?: PlayitStartOptions): Promise<PlayitDetectionResult>;
  stop(): Promise<void>;
}

export type StorageAdapterFactory = (
  world: LocalWorldEntry,
  secrets: WorldSecrets,
) => StorageAdapter;

export interface HostControllerOptions {
  readonly configStore: ConfigStore;
  readonly secretStore: SecretStore;
  readonly createStorageAdapter?: StorageAdapterFactory;
  readonly runner?: MinecraftRunnerLike;
  readonly playit?: PlayitManagerLike;
  readonly detectJavaFn?: (
    javaPath?: string,
    options?: DetectJavaOptions,
  ) => Promise<JavaDetectionResult>;
  readonly checkEulaFn?: (serverDir: string) => Promise<EulaStatus>;
  readonly acceptEulaFn?: (serverDir: string) => Promise<void>;
  readonly detectPlayitFn?: (
    playitPath?: string,
    spawnOrOptions?: PlayitSpawnFn | DetectPlayitOptions,
  ) => Promise<PlayitDetectionResult>;
  readonly lockLeaseTtlSeconds?: number;
  readonly lockHeartbeatIntervalMs?: number;
  readonly now?: () => Date;
  readonly generateSnapshotId?: () => string;
}

interface ActiveSession {
  readonly config: LocalConfig;
  readonly world: LocalWorldEntry;
  readonly secrets: WorldSecrets;
  readonly adapter: StorageAdapter;
  readonly lockManager: LockManager;
  lease: LockLease;
  readonly unsubscribeLockLost: () => void;
  readonly unsubscribeLeaseRenewed: () => void;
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

function toErrorSummary(error: unknown): HostControllerError {
  if (isWorldPassError(error)) {
    return { code: error.code, message: error.message };
  }
  if (error instanceof Error) {
    return { code: 'UNKNOWN_ERROR', message: error.message };
  }
  return { code: 'UNKNOWN_ERROR', message: String(error) };
}

function toLockSnapshot(lease: LockLease | null): LockSnapshot | null {
  if (lease === null) {
    return null;
  }
  return {
    ownerId: lease.ownerId,
    ownerName: lease.ownerName,
    epoch: lease.epoch,
    leaseExpiresAt: lease.leaseExpiresAt,
    state: lease.state,
    serverDateIso: lease.serverDate.toISOString(),
  };
}

function toRemoteLockSnapshot(inspection: RemoteLockInspection): LockSnapshot {
  return {
    ownerId: inspection.lock.ownerId,
    ownerName: inspection.lock.ownerName,
    epoch: inspection.lock.epoch,
    leaseExpiresAt: inspection.lock.leaseExpiresAt,
    state: inspection.lock.state,
    serverDateIso: inspection.serverDate.toISOString(),
  };
}

function decodeJson(bytes: Uint8Array): unknown {
  return JSON.parse(Buffer.from(bytes).toString('utf8'));
}

function createDefaultSnapshotId(now: () => Date): string {
  const stamp = now().toISOString().replace(/[:.]/g, '-');
  return `snap-${stamp}-${randomUUID().slice(0, 8)}`;
}

async function fetchRemoteMetadata(
  adapter: StorageAdapter,
  worldId: string,
): Promise<WorldMetadata | null> {
  try {
    const obj = await adapter.getObject(getMetadataKey(worldId));
    const parsed = WorldMetadataSchema.parse(decodeJson(obj.body));
    if (parsed.worldId !== worldId) {
      throw new ValidationError(
        `Remote metadata worldId mismatch: expected "${worldId}", got "${parsed.worldId}".`,
      );
    }
    return parsed;
  } catch (error) {
    if (isWorldPassError(error) && error.code === 'STORAGE_NOT_FOUND') {
      return null;
    }
    throw error;
  }
}

async function fetchRemoteManifest(
  adapter: StorageAdapter,
  worldId: string,
): Promise<SnapshotManifest | null> {
  try {
    const obj = await adapter.getObject(getSnapshotManifestKey(worldId));
    const parsed = SnapshotManifestSchema.parse(decodeJson(obj.body));
    if (parsed.worldId !== worldId) {
      throw new ValidationError(
        `Remote manifest worldId mismatch: expected "${worldId}", got "${parsed.worldId}".`,
      );
    }
    return parsed;
  } catch (error) {
    if (isWorldPassError(error) && error.code === 'STORAGE_NOT_FOUND') {
      return null;
    }
    throw error;
  }
}

/**
 * Coordinates the full WorldPass hosting lifecycle across lock, sync, tunnel, and Java server.
 */
export class HostController {
  private readonly configStore: ConfigStore;
  private readonly secretStore: SecretStore;
  private readonly createStorageAdapter: StorageAdapterFactory;
  private readonly runner: MinecraftRunnerLike;
  private readonly playit: PlayitManagerLike;
  private readonly detectJavaFn: (
    javaPath?: string,
    options?: DetectJavaOptions,
  ) => Promise<JavaDetectionResult>;
  private readonly checkEulaFn: (serverDir: string) => Promise<EulaStatus>;
  private readonly acceptEulaFn: (serverDir: string) => Promise<void>;
  private readonly detectPlayitFn: (
    playitPath?: string,
    spawnOrOptions?: PlayitSpawnFn | DetectPlayitOptions,
  ) => Promise<PlayitDetectionResult>;
  private readonly lockLeaseTtlSeconds: number | undefined;
  private readonly lockHeartbeatIntervalMs: number | undefined;
  private readonly now: () => Date;
  private readonly generateSnapshotId: () => string;

  private readonly stateListeners = new Set<(snapshot: HostControllerSnapshot) => void>();
  private readonly logListeners = new Set<(entry: HostLogEntry) => void>();
  private readonly warningListeners = new Set<(warning: HostWarning) => void>();
  private readonly internalUnsubscribers: Array<() => void> = [];

  private state: HostState = 'idle';
  private worldId: string | null = null;
  private remoteLock: LockSnapshot | null = null;
  private tunnelStatus: PlayitStatus = 'stopped';
  private tunnelAddress: string | null = null;
  private drift: DriftComparison | null = null;
  private conflict: ConflictInfo | null = null;
  private stopTimedOut = false;
  private lastError: HostControllerError | null = null;
  private latestMetadata: WorldMetadata | null = null;
  private serverReady = false;
  private fenced = false;
  private disposed = false;

  private session: ActiveSession | null = null;
  private pendingUploadOptions: StopAndUploadOptions | undefined = undefined;
  private startInFlight = false;
  private resolveInFlight = false;
  private retryInFlight = false;
  private stopInFlight = false;
  private cancelInFlight = false;
  private forceKillInFlight = false;
  private forceKilledDuringStop = false;
  private resetInFlight = false;
  private restoreInProgress = false;
  private refreshGeneration = 0;
  private pendingExitCleanup: Promise<void> | null = null;

  constructor(options: HostControllerOptions) {
    this.configStore = options.configStore;
    this.secretStore = options.secretStore;
    this.createStorageAdapter = options.createStorageAdapter ?? defaultCreateStorageAdapter;
    this.runner = options.runner ?? new MinecraftRunner();
    this.playit = options.playit ?? new PlayitManager();
    this.detectJavaFn = options.detectJavaFn ?? defaultDetectJava;
    this.checkEulaFn = options.checkEulaFn ?? defaultCheckEula;
    this.acceptEulaFn = options.acceptEulaFn ?? defaultAcceptEula;
    this.detectPlayitFn = options.detectPlayitFn ?? defaultDetectPlayit;
    this.lockLeaseTtlSeconds = options.lockLeaseTtlSeconds;
    this.lockHeartbeatIntervalMs = options.lockHeartbeatIntervalMs;
    this.now = options.now ?? (() => new Date());
    this.generateSnapshotId =
      options.generateSnapshotId ?? (() => createDefaultSnapshotId(this.now));

    this.tunnelStatus = this.playit.getStatus();
    this.tunnelAddress = this.playit.getTunnelAddress();
    this.attachProcessListeners();
  }

  getSnapshot(): HostControllerSnapshot {
    const activeLease = this.session?.lockManager.getActiveLease() ?? this.session?.lease ?? null;
    const lockSnapshot = this.fenced
      ? null
      : this.session !== null
        ? toLockSnapshot(activeLease)
        : this.remoteLock;
    const tunnelAddress = this.playit.isRunning()
      ? (this.tunnelAddress ?? this.playit.getTunnelAddress())
      : this.tunnelAddress;
    return {
      state: this.state,
      worldId: this.worldId,
      lock: lockSnapshot,
      tunnelStatus: this.tunnelStatus,
      tunnelAddress,
      drift: this.drift,
      conflict: this.conflict,
      stopTimedOut: this.stopTimedOut,
      lastError: this.lastError,
      latestMetadata: this.latestMetadata,
      serverReady: this.serverReady,
    };
  }

  onStateChange(listener: (snapshot: HostControllerSnapshot) => void): () => void {
    this.stateListeners.add(listener);
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  onLog(listener: (entry: HostLogEntry) => void): () => void {
    this.logListeners.add(listener);
    return () => {
      this.logListeners.delete(listener);
    };
  }

  onWarning(listener: (warning: HostWarning) => void): () => void {
    this.warningListeners.add(listener);
    return () => {
      this.warningListeners.delete(listener);
    };
  }

  async startHosting(options?: StartHostingOptions): Promise<void> {
    if (this.restoreInProgress) {
      throw new WorldPassError(
        'INVALID_STATE_TRANSITION',
        'Cannot start hosting while a snapshot restore is in progress.',
      );
    }

    if (this.resetInFlight) {
      throw new WorldPassError(
        'INVALID_STATE_TRANSITION',
        'Cannot start hosting while a reset operation is in progress.',
      );
    }

    if (this.forceKillInFlight) {
      throw new WorldPassError(
        'INVALID_STATE_TRANSITION',
        'Cannot start hosting while a force-kill operation is in progress.',
      );
    }

    if (
      this.startInFlight ||
      this.cancelInFlight ||
      (this.state !== 'idle' && this.state !== 'error')
    ) {
      throw new WorldPassError(
        'INVALID_STATE_TRANSITION',
        this.startInFlight
          ? 'A start-hosting operation is already in progress.'
          : this.cancelInFlight
            ? 'Cannot start hosting while conflict cancellation is in progress.'
            : `Cannot start hosting from state "${this.state}".`,
      );
    }

    this.startInFlight = true;
    this.refreshGeneration += 1;
    this.lastError = null;
    this.remoteLock = null;
    this.drift = null;
    this.conflict = null;
    this.stopTimedOut = false;
    this.serverReady = false;
    this.fenced = false;
    this.pendingUploadOptions = undefined;
    this.setState('checking');

    try {
      if (this.pendingExitCleanup !== null) {
        await this.pendingExitCleanup;
      }

      const { config, world } = await this.resolveWorldConfig(options?.worldId);
      this.worldId = world.worldId;
      this.emitState();

      const secrets = await this.secretStore.getWorldSecrets(world.worldId);
      if (secrets === null) {
        throw new WorldPassError(
          'WORLD_NOT_CONFIGURED',
          `Credentials for world "${world.worldId}" are not configured.`,
        );
      }
      const adapter = this.createStorageAdapter(world, secrets);

      // Step 1: Verify Java, EULA, and playit binary.
      this.emitSystemLog(`Checking Java runtime, EULA, and playit binary for "${world.worldId}".`);
      await this.detectJavaFn(world.javaPath);

      const eulaStatus = await this.checkEulaFn(world.serverDir);
      if (!eulaStatus.accepted) {
        throw new WorldPassError(
          'EULA_NOT_ACCEPTED',
          eulaStatus.exists
            ? 'Minecraft EULA is not accepted in eula.txt. Accept the EULA before hosting.'
            : 'Minecraft eula.txt was not found in the server directory. Accept the EULA before hosting.',
        );
      }

      const hasPlayitSecret =
        typeof secrets.playitSecretKey === 'string' && secrets.playitSecretKey.trim().length > 0;

      if (hasPlayitSecret) {
        await this.detectPlayitFn(world.playitPath);
      }

      // Step 2: Create LockManager, subscribe to onLockLost, acquire lock, start heartbeat.
      const lockManager = new LockManager({
        storage: adapter,
        worldId: world.worldId,
        ownerId: config.clientId,
        ownerName: config.displayName,
        ...(this.lockLeaseTtlSeconds !== undefined
          ? { leaseTtlSeconds: this.lockLeaseTtlSeconds }
          : {}),
        ...(this.lockHeartbeatIntervalMs !== undefined
          ? { heartbeatIntervalMs: this.lockHeartbeatIntervalMs }
          : {}),
      });

      const unsubscribeLockLost = lockManager.onLockLost((error, lease) => {
        this.handleLockLost(error, lease);
      });
      const lockManagerWithRenewal = lockManager as LockManager & {
        onLeaseRenewed?: (listener: (lease: LockLease) => void) => () => void;
      };
      const unsubscribeLeaseRenewed =
        lockManagerWithRenewal.onLeaseRenewed?.((renewedLease) => {
          if (this.session === null || this.session.lockManager !== lockManager) {
            return;
          }
          this.session.lease = renewedLease;
          this.emitState();
        }) ?? (() => undefined);

      let lease: LockLease;
      try {
        lease = await lockManager.acquire(
          options?.force !== undefined ? { force: options.force } : undefined,
        );
      } catch (error) {
        unsubscribeLockLost();
        unsubscribeLeaseRenewed();
        if (
          error instanceof LockHeldByOtherError ||
          (isWorldPassError(error) && error.code === 'LOCK_HELD_BY_OTHER')
        ) {
          const inspection = await inspectRemoteLock(adapter, world.worldId).catch(() => null);
          if (inspection !== null) {
            this.remoteLock = toRemoteLockSnapshot(inspection);
          } else if (error instanceof LockHeldByOtherError) {
            this.remoteLock = {
              ownerId: 'unknown',
              ownerName: error.details.ownerName,
              epoch: error.details.epoch,
              leaseExpiresAt: error.details.leaseExpiresAt,
              state: 'hosting',
              serverDateIso: error.details.serverDate.toISOString(),
            };
          }
        }
        throw error;
      }

      this.session = {
        config,
        world,
        secrets,
        adapter,
        lockManager,
        lease,
        unsubscribeLockLost,
        unsubscribeLeaseRenewed,
      };
      lockManager.startHeartbeat(lease);
      this.emitState();

      // Step 3: Fetch remote metadata & manifest; compute and compare drift fingerprint.
      const [metadata, manifest] = await Promise.all([
        fetchRemoteMetadata(adapter, world.worldId),
        fetchRemoteManifest(adapter, world.worldId),
      ]);
      this.assertNotFenced();
      this.latestMetadata = metadata;

      if (metadata !== null && metadata.driftFingerprint !== null) {
        const localDrift = await computeDriftFingerprint(world.serverDir);
        this.assertNotFenced();
        const comparison = compareDrift(localDrift, metadata.driftFingerprint);
        this.drift = comparison;
        if (!comparison.matches) {
          this.emitWarning({
            code: 'DRIFT_DETECTED',
            message: 'Local server.jar or mods differ from the latest cloud snapshot.',
            details: comparison,
          });
          if (options?.allowDrift !== true) {
            throw new WorldPassError(
              'DRIFT_DETECTED',
              'Local server.jar or mods differ from the latest cloud snapshot. Review drift details and explicitly allow drift to continue.',
            );
          }
        }
      }

      // Step 4: Conflict detection between local and cloud snapshot state.
      const localSnapshotId = world.lastSyncedSnapshotId ?? null;
      const localEpoch = world.lastSyncedEpoch ?? 0;

      if (
        metadata !== null &&
        metadata.latestSnapshotId !== null &&
        localSnapshotId !== metadata.latestSnapshotId
      ) {
        const localPaths = await collectSnapshotPaths(world.serverDir);
        this.assertNotFenced();
        const hasLocalWorldData = localSnapshotId !== null || localPaths.entries.length > 0;

        if (hasLocalWorldData) {
          const cloudEntry = manifest?.snapshots.find(
            (entry) => entry.snapshotId === metadata.latestSnapshotId,
          );
          this.conflict = {
            localSnapshotId,
            localEpoch,
            cloudSnapshotId: metadata.latestSnapshotId,
            cloudEpoch: metadata.latestEpoch,
            cloudUpdatedAt: metadata.updatedAt,
            cloudCreatedBy: cloudEntry?.createdBy ?? 'unknown',
          };
          this.assertNotFenced();
          this.setState('conflict');
          return;
        }

        await this.downloadCloudSnapshot(adapter, world, metadata.latestSnapshotId);
      }

      // Step 5: Start playit tunnel and Minecraft server.
      await this.launchProcesses();
    } catch (error) {
      await this.cleanupAfterStartFailure(error);
      throw error;
    } finally {
      this.startInFlight = false;
    }
  }

  async resolveConflict(resolution: ConflictResolution): Promise<void> {
    if (this.isFenced()) {
      throw new WorldPassError(
        'LOCK_LOST',
        'Cannot resolve conflict because the world lock was lost (fenced).',
      );
    }

    if (
      this.resolveInFlight ||
      this.cancelInFlight ||
      this.state !== 'conflict' ||
      this.session === null ||
      this.conflict === null
    ) {
      throw new WorldPassError(
        'INVALID_STATE_TRANSITION',
        this.resolveInFlight
          ? 'Conflict resolution is already in progress.'
          : this.cancelInFlight
            ? 'Cannot resolve conflict while conflict cancellation is in progress.'
            : `Cannot resolve conflict from state "${this.state}".`,
      );
    }

    this.resolveInFlight = true;
    const { adapter, world } = this.session;
    const cloudSnapshotId = this.conflict.cloudSnapshotId;

    try {
      if (resolution === 'use_cloud') {
        await this.downloadCloudSnapshot(adapter, world, cloudSnapshotId);
      }
      this.assertNotFenced();
      this.conflict = null;
      await this.launchProcesses();
    } catch (error) {
      await this.cleanupAfterStartFailure(error);
      throw error;
    } finally {
      this.resolveInFlight = false;
    }
  }

  async cancelConflict(): Promise<void> {
    if (this.state !== 'conflict' || this.resolveInFlight || this.cancelInFlight) {
      throw new WorldPassError(
        'INVALID_STATE_TRANSITION',
        this.resolveInFlight
          ? 'Cannot cancel conflict while conflict resolution is in progress.'
          : this.cancelInFlight
            ? 'Conflict cancellation is already in progress.'
            : `Cannot cancel conflict from state "${this.state}".`,
      );
    }

    this.cancelInFlight = true;
    try {
      const activeSession = this.session;
      let latestLease: LockLease | null = null;
      this.conflict = null;
      this.drift = null;
      this.stopTimedOut = false;
      this.serverReady = false;

      if (activeSession !== null) {
        latestLease = activeSession.lockManager.getActiveLease() ?? activeSession.lease;
        this.teardownSessionWithoutRelease();
      }

      if (activeSession !== null && latestLease !== null) {
        await activeSession.lockManager.release(latestLease).catch(() => undefined);
      }

      if (this.isFenced()) {
        this.emitState();
        return;
      }

      this.lastError = null;
      this.setState('idle');
    } finally {
      this.cancelInFlight = false;
    }
  }

  async stopAndUpload(options?: StopAndUploadOptions): Promise<UploadSnapshotResult> {
    if (this.forceKillInFlight) {
      throw new WorldPassError(
        'INVALID_STATE_TRANSITION',
        'Cannot stop and upload while a force-kill operation is in progress.',
      );
    }

    if (this.stopInFlight || (this.state !== 'hosting' && this.state !== 'stopping')) {
      throw new WorldPassError(
        'INVALID_STATE_TRANSITION',
        this.stopInFlight
          ? 'A stop-and-upload operation is already in progress.'
          : `Cannot stop and upload from state "${this.state}".`,
      );
    }

    this.stopInFlight = true;
    this.forceKilledDuringStop = false;
    try {
      this.pendingUploadOptions = options;
      this.lastError = null;
      this.setState('stopping');

      try {
        await this.runner.stop();
      } catch (error) {
        if (isWorldPassError(error) && error.code === 'STOP_TIMEOUT') {
          this.stopTimedOut = true;
          this.emitWarning({
            code: 'STOP_TIMEOUT',
            message: error.message,
          });
          this.emitState();
        }
        throw error;
      }

      if (this.forceKilledDuringStop) {
        throw new WorldPassError(
          'UPLOAD_FAILED',
          'Server was force-killed during stop. Retry upload to save your world.',
        );
      }

      this.stopTimedOut = false;
      this.serverReady = false;
      this.emitState();

      try {
        await this.playit.stop();
      } catch (error) {
        const summary = toErrorSummary(error);
        this.emitWarning({
          code: 'PLAYIT_STOP_WARNING',
          message: `Failed to stop playit tunnel cleanly before upload: ${summary.message}`,
          details: summary,
        });
      }

      if (this.forceKilledDuringStop) {
        throw new WorldPassError(
          'UPLOAD_FAILED',
          'Server was force-killed during stop. Retry upload to save your world.',
        );
      }

      if (this.isFenced()) {
        throw new WorldPassError(
          'LOCK_LOST',
          'Cannot upload snapshot because the world lock was lost (fenced).',
        );
      }

      const session = this.session;
      if (session === null) {
        throw new WorldPassError('LOCK_LOST', 'No active lock session available for upload.');
      }

      const currentLease = session.lockManager.getActiveLease() ?? session.lease;
      try {
        session.lease = await session.lockManager.setState(currentLease, 'uploading');
      } catch (error) {
        if (this.isFenced()) {
          throw new WorldPassError(
            'LOCK_LOST',
            'Cannot upload snapshot because the world lock was lost (fenced).',
          );
        }
        if (isWorldPassError(error) && error.code === 'LOCK_LOST') {
          this.handleLockLost(error, currentLease);
        } else {
          this.lastError = toErrorSummary(error);
          this.setState('upload_failed');
        }
        throw error;
      }

      if (this.isFenced()) {
        throw new WorldPassError(
          'LOCK_LOST',
          'Cannot upload snapshot because the world lock was lost (fenced).',
        );
      }

      this.setState('uploading');
      return await this.performUpload(options);
    } finally {
      this.stopInFlight = false;
      this.forceKilledDuringStop = false;
    }
  }

  async retryUpload(options?: StopAndUploadOptions): Promise<UploadSnapshotResult> {
    if (this.isFenced()) {
      throw new WorldPassError(
        'LOCK_LOST',
        'Cannot retry upload because the world lock was lost (fenced).',
      );
    }

    if (this.forceKillInFlight) {
      throw new WorldPassError(
        'INVALID_STATE_TRANSITION',
        'Cannot retry upload while a force-kill operation is in progress.',
      );
    }

    if (this.retryInFlight || this.state !== 'upload_failed') {
      throw new WorldPassError(
        'INVALID_STATE_TRANSITION',
        this.retryInFlight
          ? 'An upload retry is already in progress.'
          : `Cannot retry upload from state "${this.state}".`,
      );
    }

    this.retryInFlight = true;
    try {
      const effectiveOptions = options ?? this.pendingUploadOptions;
      this.pendingUploadOptions = effectiveOptions;
      this.lastError = null;
      this.setState('uploading');

      return await this.performUpload(effectiveOptions);
    } finally {
      this.retryInFlight = false;
    }
  }

  sendCommand(command: string): void {
    if (this.state !== 'hosting') {
      throw new WorldPassError(
        'INVALID_STATE_TRANSITION',
        `Cannot send command while in state "${this.state}".`,
      );
    }
    this.runner.sendCommand(command);
  }

  async forceKill(): Promise<void> {
    if (this.forceKillInFlight) {
      throw new WorldPassError(
        'INVALID_STATE_TRANSITION',
        'A force-kill operation is already in progress.',
      );
    }

    if (
      this.state !== 'stopping' &&
      this.state !== 'hosting' &&
      this.state !== 'starting' &&
      this.state !== 'fenced'
    ) {
      throw new WorldPassError(
        'INVALID_STATE_TRANSITION',
        `Cannot force kill from state "${this.state}".`,
      );
    }

    if (this.stopInFlight) {
      if (!this.stopTimedOut) {
        throw new WorldPassError(
          'INVALID_STATE_TRANSITION',
          'Cannot force kill while a graceful stop is in progress before timeout.',
        );
      }
      this.forceKilledDuringStop = true;
    }

    this.forceKillInFlight = true;
    try {
      const priorState = this.state;
      await this.runner.forceKill();
      if (this.playit.isRunning()) {
        await this.playit.stop().catch(() => undefined);
      }
      this.stopTimedOut = false;
      this.serverReady = false;

      if (priorState === 'stopping') {
        if (this.isFenced()) {
          throw new WorldPassError(
            'LOCK_LOST',
            'Cannot transition to upload_failed because the world lock was lost (fenced).',
          );
        }
        this.lastError = {
          code: 'UPLOAD_FAILED',
          message: 'Server was force-killed after stop timeout. Retry upload to save your world.',
        };
        this.setState('upload_failed');
        return;
      }

      if (priorState === 'hosting' || priorState === 'starting') {
        if (this.isFenced()) {
          this.emitState();
          return;
        }
        const activeSession = this.session;
        if (activeSession !== null) {
          const latestLease = activeSession.lockManager.getActiveLease() ?? activeSession.lease;
          this.teardownSessionWithoutRelease();
          await activeSession.lockManager.release(latestLease).catch(() => undefined);
        }
        this.lastError = {
          code: 'PROCESS_START_FAILED',
          message: 'Server was force-killed.',
        };
        this.setState('error');
        return;
      }

      this.emitState();
    } finally {
      this.forceKillInFlight = false;
    }
  }

  async acceptEula(worldId?: string): Promise<void> {
    const { world } = await this.resolveWorldConfig(worldId);
    await this.acceptEulaFn(world.serverDir);
  }

  async refreshStatus(worldId?: string): Promise<HostControllerSnapshot> {
    if (this.state !== 'idle' && this.state !== 'error') {
      return this.getSnapshot();
    }

    const generation = ++this.refreshGeneration;
    const isCurrent = (): boolean =>
      generation === this.refreshGeneration && (this.state === 'idle' || this.state === 'error');

    let world: LocalWorldEntry;
    try {
      const resolved = await this.resolveWorldConfig(worldId);
      world = resolved.world;
    } catch {
      if (!isCurrent()) {
        return this.getSnapshot();
      }
      this.worldId = worldId ?? null;
      this.remoteLock = null;
      this.latestMetadata = null;
      this.drift = null;
      this.emitState();
      return this.getSnapshot();
    }

    if (!isCurrent()) {
      return this.getSnapshot();
    }

    const switchingWorlds = this.worldId !== null && this.worldId !== world.worldId;
    this.worldId = world.worldId;
    this.drift = null;
    this.remoteLock = null;
    this.latestMetadata = null;
    if (switchingWorlds) {
      this.lastError = null;
      this.conflict = null;
      if (this.state === 'error') {
        this.state = 'idle';
      }
    }

    if (world.r2 === undefined) {
      this.emitState();
      return this.getSnapshot();
    }

    let secrets: WorldSecrets | null;
    try {
      secrets = await this.secretStore.getWorldSecrets(world.worldId);
    } catch {
      if (isCurrent()) {
        this.emitState();
      }
      return this.getSnapshot();
    }
    if (!isCurrent()) {
      return this.getSnapshot();
    }
    if (secrets === null) {
      this.emitState();
      return this.getSnapshot();
    }

    let adapter: StorageAdapter;
    try {
      adapter = this.createStorageAdapter(world, secrets);
    } catch {
      if (isCurrent()) {
        this.emitState();
      }
      return this.getSnapshot();
    }
    const [lockInspection, metadata] = await Promise.all([
      inspectRemoteLock(adapter, world.worldId).catch(() => null),
      fetchRemoteMetadata(adapter, world.worldId).catch(() => null),
    ]);

    if (isCurrent()) {
      this.remoteLock = lockInspection !== null ? toRemoteLockSnapshot(lockInspection) : null;
      this.latestMetadata = metadata;
      if (
        lockInspection === null &&
        this.state === 'error' &&
        this.lastError?.code === 'LOCK_HELD_BY_OTHER'
      ) {
        this.lastError = null;
        this.state = 'idle';
      }
      this.emitState();
    }

    return this.getSnapshot();
  }

  async runExclusiveRestore<T>(fn: () => Promise<T>): Promise<T> {
    if (
      this.restoreInProgress ||
      this.startInFlight ||
      (this.state !== 'idle' && this.state !== 'error')
    ) {
      throw new WorldPassError(
        'INVALID_STATE_TRANSITION',
        this.restoreInProgress
          ? 'A snapshot restore is already in progress.'
          : `Cannot restore snapshot while host controller is in state "${this.state}". Stop hosting before restoring.`,
      );
    }

    this.restoreInProgress = true;
    try {
      return await fn();
    } finally {
      this.restoreInProgress = false;
    }
  }

  clearWorldScopedState(nextWorldId: string | null): void {
    if (this.state !== 'idle' && this.state !== 'error') {
      return;
    }
    this.refreshGeneration += 1;
    this.worldId = nextWorldId;
    this.remoteLock = null;
    this.latestMetadata = null;
    this.drift = null;
    this.lastError = null;
    this.conflict = null;
    if (this.state === 'error') {
      this.state = 'idle';
    }
    this.emitState();
  }

  async resetFromErrorOrFenced(): Promise<void> {
    if (this.resetInFlight) {
      throw new WorldPassError(
        'INVALID_STATE_TRANSITION',
        'A reset operation is already in progress.',
      );
    }

    if (
      this.startInFlight ||
      this.resolveInFlight ||
      this.stopInFlight ||
      this.retryInFlight ||
      this.cancelInFlight ||
      this.forceKillInFlight
    ) {
      throw new WorldPassError(
        'INVALID_STATE_TRANSITION',
        'Cannot reset while another host operation is in progress.',
      );
    }

    if (this.state !== 'error' && this.state !== 'fenced' && !this.fenced) {
      throw new WorldPassError(
        'INVALID_STATE_TRANSITION',
        `Cannot reset from state "${this.state}".`,
      );
    }

    this.resetInFlight = true;
    try {
      if (this.pendingExitCleanup !== null) {
        await this.pendingExitCleanup;
      }

      if (this.runner.isRunning()) {
        await this.runner.forceKill().catch(() => undefined);
      }
      if (this.playit.isRunning()) {
        await this.playit.stop().catch(() => undefined);
      }

      this.teardownSessionWithoutRelease();
      this.fenced = false;
      this.remoteLock = null;
      this.lastError = null;
      this.conflict = null;
      this.drift = null;
      this.stopTimedOut = false;
      this.serverReady = false;
      this.pendingUploadOptions = undefined;
      this.setState('idle');
    } finally {
      this.resetInFlight = false;
    }
  }

  async shutdownForQuit(): Promise<void> {
    const tasks: Promise<unknown>[] = [];
    if (this.playit.isRunning()) {
      tasks.push(this.playit.stop().catch(() => undefined));
    }
    if (this.runner.isRunning()) {
      tasks.push(this.runner.forceKill().catch(() => undefined));
    }
    if (tasks.length > 0) {
      await Promise.allSettled(tasks);
    }
    this.teardownSessionWithoutRelease();
    this.dispose();
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    if (this.playit.isRunning()) {
      void this.playit.stop().catch(() => undefined);
    }
    if (this.runner.isRunning()) {
      void this.runner.forceKill().catch(() => undefined);
    }
    this.teardownSessionWithoutRelease();
    for (const unsubscribe of this.internalUnsubscribers) {
      unsubscribe();
    }
    this.internalUnsubscribers.length = 0;
    this.stateListeners.clear();
    this.logListeners.clear();
    this.warningListeners.clear();
  }

  private async resolveWorldConfig(
    requestedWorldId?: string,
  ): Promise<{ config: LocalConfig; world: LocalWorldEntry }> {
    const storeWithRecovery = this.configStore as ConfigStore & {
      loadOrRecover?: () => Promise<{
        readonly config: LocalConfig;
        readonly recoveredFromCorruptPath: string | null;
      }>;
    };
    const config =
      typeof storeWithRecovery.loadOrRecover === 'function'
        ? (await storeWithRecovery.loadOrRecover()).config
        : await this.configStore.load();
    const targetWorldId = requestedWorldId ?? config.activeWorldId;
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

    return { config, world };
  }

  private async downloadCloudSnapshot(
    adapter: StorageAdapter,
    world: LocalWorldEntry,
    snapshotId: string,
  ): Promise<void> {
    this.assertNotFenced();
    this.setState('downloading');
    this.emitSystemLog(`Downloading snapshot "${snapshotId}" for "${world.worldId}".`);

    const downloadResult = await downloadSnapshot({
      adapter,
      worldId: world.worldId,
      snapshotId,
      targetServerDir: world.serverDir,
      backupExisting: true,
      now: this.now,
    });

    await this.configStore.updateWorldSyncState(
      world.worldId,
      downloadResult.entry.snapshotId,
      downloadResult.entry.epoch,
    );
  }

  private async launchProcesses(): Promise<void> {
    this.assertNotFenced();
    const session = this.session;
    if (session === null) {
      throw new WorldPassError('LOCK_LOST', 'Cannot start processes without an active lock.');
    }

    this.setState('starting');
    this.emitSystemLog(
      `Starting playit tunnel and Minecraft server for "${session.world.worldId}".`,
    );

    const hasPlayitSecret =
      typeof session.secrets.playitSecretKey === 'string' &&
      session.secrets.playitSecretKey.trim().length > 0;

    if (hasPlayitSecret) {
      await this.playit.start({
        ...(session.world.playitPath !== undefined ? { playitPath: session.world.playitPath } : {}),
        secretKey: session.secrets.playitSecretKey,
      });
    } else {
      this.emitSystemLog(
        `No playit.gg secret configured for "${session.world.worldId}"; running in LAN-only mode.`,
      );
    }

    this.assertNotFenced();

    await this.runner.start({
      serverDir: session.world.serverDir,
      ...(session.world.javaPath !== undefined ? { javaPath: session.world.javaPath } : {}),
      ...(session.world.heapMinMb !== undefined ? { heapMinMb: session.world.heapMinMb } : {}),
      ...(session.world.heapMaxMb !== undefined ? { heapMaxMb: session.world.heapMaxMb } : {}),
    });

    this.assertNotFenced();
    if (this.session === null || this.state !== 'starting' || !this.runner.isRunning()) {
      throw new WorldPassError(
        'PROCESS_START_FAILED',
        'Minecraft server exited immediately during startup.',
      );
    }
    this.setState('hosting');
  }

  private async performUpload(options?: StopAndUploadOptions): Promise<UploadSnapshotResult> {
    const session = this.session;
    if (this.isFenced() || session === null) {
      throw new WorldPassError(
        'LOCK_LOST',
        'Cannot upload snapshot because the world lock was lost (fenced).',
      );
    }

    let lease = session.lockManager.getActiveLease() ?? session.lease;
    if (lease.state !== 'uploading') {
      try {
        session.lease = await session.lockManager.setState(lease, 'uploading');
        lease = session.lease;
      } catch (error) {
        if (this.isFenced()) {
          throw new WorldPassError(
            'LOCK_LOST',
            'Cannot upload snapshot because the world lock was lost (fenced).',
          );
        }
        if (isWorldPassError(error) && error.code === 'LOCK_LOST') {
          this.handleLockLost(error, lease);
          throw error;
        }
        this.lastError = toErrorSummary(error);
        this.setState('upload_failed');
        throw error;
      }

      if (this.isFenced()) {
        throw new WorldPassError(
          'LOCK_LOST',
          'Cannot upload snapshot because the world lock was lost (fenced).',
        );
      }
    }

    const lockGuard: SnapshotLockGuard = {
      epoch: lease.epoch,
      assertHeld: async () => {
        if (this.isFenced() || this.session !== session) {
          throw new WorldPassError('LOCK_LOST', 'World lock was lost (fenced).');
        }
        const active = session.lockManager.getActiveLease() ?? session.lease;
        await session.lockManager.verifyFencing(active);
      },
    };

    const snapshotId = this.generateSnapshotId();
    this.emitSystemLog(`Uploading snapshot "${snapshotId}" for "${session.world.worldId}".`);

    let result: UploadSnapshotResult;
    try {
      result = await uploadSnapshot({
        adapter: session.adapter,
        worldId: session.world.worldId,
        snapshotId,
        serverDir: session.world.serverDir,
        createdBy: session.config.displayName,
        displayName: session.world.displayName ?? session.world.worldId,
        lockGuard,
        ...(options?.pinned !== undefined ? { pinned: options.pinned } : {}),
        ...(options?.note !== undefined ? { note: options.note } : {}),
      });
    } catch (error) {
      if (this.isFenced()) {
        throw new WorldPassError(
          'LOCK_LOST',
          'Cannot upload snapshot because the world lock was lost (fenced).',
        );
      }
      if (isWorldPassError(error) && error.code === 'LOCK_LOST') {
        this.handleLockLost(error, lease);
        throw error;
      }

      // Keep the lock and heartbeat running so the user can retry the upload safely.
      this.lastError = toErrorSummary(error);
      this.setState('upload_failed');
      throw error;
    }

    for (const warningMessage of result.warnings) {
      this.emitWarning({
        code: 'UPLOAD_WARNING',
        message: warningMessage,
      });
    }

    this.latestMetadata = result.metadata;
    try {
      await this.configStore.updateWorldSyncState(
        session.world.worldId,
        result.entry.snapshotId,
        result.entry.epoch,
      );
    } catch (error) {
      this.emitWarning({
        code: 'SYNC_STATE_UPDATE_FAILED',
        message: `Snapshot "${result.entry.snapshotId}" was uploaded, but failed to update local sync state: ${toErrorSummary(error).message}`,
        details: toErrorSummary(error),
      });
    }

    const latestLease = session.lockManager.getActiveLease() ?? session.lease;
    session.lockManager.stopHeartbeat();
    try {
      await session.lockManager.release(latestLease);
    } catch (error) {
      this.emitWarning({
        code: 'LOCK_RELEASE_FAILED',
        message: `Snapshot "${result.entry.snapshotId}" was uploaded, but failed to release lock cleanly: ${toErrorSummary(error).message}`,
        details: toErrorSummary(error),
      });
    } finally {
      this.teardownSessionWithoutRelease();
      this.fenced = false;
      this.pendingUploadOptions = undefined;
      this.lastError = null;
      this.conflict = null;
      this.drift = null;
      this.stopTimedOut = false;
      this.serverReady = false;
      this.setState('idle');
    }

    return result;
  }

  private async cleanupAfterStartFailure(error: unknown): Promise<void> {
    if (this.runner.isRunning()) {
      await this.runner.forceKill().catch(() => undefined);
    }
    if (this.playit.isRunning()) {
      await this.playit.stop().catch(() => undefined);
    }

    if (this.isFenced()) {
      return;
    }

    if (isWorldPassError(error) && error.code === 'LOCK_LOST' && this.session !== null) {
      this.handleLockLost(error, this.session.lease);
      return;
    }

    if (this.session !== null) {
      const currentSession = this.session;
      const latestLease = currentSession.lockManager.getActiveLease() ?? currentSession.lease;
      this.teardownSessionWithoutRelease();
      await currentSession.lockManager.release(latestLease).catch(() => undefined);
    }

    this.conflict = null;
    this.serverReady = false;
    this.stopTimedOut = false;
    this.lastError = toErrorSummary(error);
    this.setState('error');
  }

  private handleLockLost(error: WorldPassError, lease: LockLease): void {
    const alreadyFenced = this.fenced && this.state === 'fenced';
    this.fenced = true;
    this.remoteLock = null;
    this.serverReady = false;
    this.stopTimedOut = false;
    this.teardownSessionWithoutRelease();

    if (this.playit.isRunning()) {
      void this.playit.stop().catch(() => undefined);
    }
    if (this.runner.isRunning()) {
      void this.runner.forceKill().catch(() => undefined);
    }

    this.lastError = { code: error.code, message: error.message };

    if (!alreadyFenced) {
      this.setState('fenced');
      this.emitWarning({
        code: 'LOCK_LOST',
        message: error.message,
        details: { worldId: lease.worldId, epoch: lease.epoch },
      });
    }
  }

  private teardownSessionWithoutRelease(): void {
    if (this.session === null) {
      return;
    }
    this.session.lockManager.stopHeartbeat();
    this.session.unsubscribeLockLost();
    this.session.unsubscribeLeaseRenewed();
    this.session = null;
  }

  private isFenced(): boolean {
    return this.fenced || this.state === 'fenced';
  }

  private assertNotFenced(): void {
    if (this.isFenced()) {
      throw new WorldPassError('LOCK_LOST', 'Operation aborted because the world lock was lost.');
    }
  }

  private attachProcessListeners(): void {
    this.internalUnsubscribers.push(
      this.runner.onLine((event) => {
        this.emitLog({
          source: 'minecraft',
          stream: event.stream,
          line: event.line,
          timestamp: event.timestamp,
        });
      }),
      this.runner.onReady(() => {
        this.serverReady = true;
        this.emitState();
      }),
      this.runner.onExit((event) => {
        this.serverReady = false;
        if (!event.expected && (this.state === 'hosting' || this.state === 'starting')) {
          const message = `Minecraft server exited unexpectedly (code=${event.code ?? 'null'}, signal=${event.signal ?? 'null'}).`;
          this.emitWarning({
            code: 'MINECRAFT_UNEXPECTED_EXIT',
            message,
            details: event,
          });
          const cleanupTasks: Promise<unknown>[] = [];
          if (this.playit.isRunning()) {
            cleanupTasks.push(this.playit.stop().catch(() => undefined));
          }
          const activeSession = this.session;
          if (activeSession !== null) {
            const latestLease = activeSession.lockManager.getActiveLease() ?? activeSession.lease;
            this.teardownSessionWithoutRelease();
            cleanupTasks.push(
              activeSession.lockManager.release(latestLease).catch(() => undefined),
            );
          }
          if (cleanupTasks.length > 0) {
            const cleanup = Promise.allSettled(cleanupTasks)
              .then(() => undefined)
              .finally(() => {
                if (this.pendingExitCleanup === cleanup) {
                  this.pendingExitCleanup = null;
                }
              });
            this.pendingExitCleanup = cleanup;
          }
          this.lastError = {
            code: 'PROCESS_START_FAILED',
            message,
          };
          this.setState('error');
          return;
        }
        this.emitState();
      }),
      this.runner.onStopTimeout(() => {
        this.stopTimedOut = true;
        this.emitState();
      }),
      this.playit.onLine((line, stream) => {
        this.emitLog({
          source: 'playit',
          stream,
          line,
          timestamp: this.now().toISOString(),
        });
      }),
      this.playit.onStatusChange((status) => {
        this.tunnelStatus = status;
        this.tunnelAddress = this.playit.getTunnelAddress();
        this.emitState();
      }),
      ...(this.playit.onTunnelAddressChange !== undefined
        ? [
            this.playit.onTunnelAddressChange((address) => {
              if (this.tunnelAddress === address) {
                return;
              }
              this.tunnelAddress = address;
              this.emitState();
            }),
          ]
        : []),
      this.playit.onUnexpectedExit((event: PlayitUnexpectedExitEvent) => {
        this.tunnelStatus = this.playit.getStatus();
        this.tunnelAddress = this.playit.getTunnelAddress();
        this.emitWarning({
          code: 'PLAYIT_UNEXPECTED_EXIT',
          message: event.message,
          details: event,
        });
        this.emitState();
      }),
    );
  }

  private setState(nextState: HostState): void {
    this.state = nextState;
    this.emitState();
  }

  private emitState(): void {
    if (this.disposed) {
      return;
    }
    const snapshot = this.getSnapshot();
    for (const listener of [...this.stateListeners]) {
      listener(snapshot);
    }
  }

  private emitLog(entry: HostLogEntry): void {
    if (this.disposed) {
      return;
    }
    for (const listener of [...this.logListeners]) {
      listener(entry);
    }
  }

  private emitSystemLog(line: string): void {
    this.emitLog({
      source: 'system',
      stream: 'info',
      line,
      timestamp: this.now().toISOString(),
    });
  }

  private emitWarning(warning: HostWarning): void {
    if (this.disposed) {
      return;
    }
    for (const listener of [...this.warningListeners]) {
      listener(warning);
    }
  }
}
