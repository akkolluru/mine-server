/**
 * HostController state machine orchestrating distributed locks, snapshot sync,
 * drift checks, playit.gg tunnel, and the local Minecraft Java server.
 */

import { randomUUID } from 'node:crypto';
import {
  isWorldPassError,
  SnapshotManifestSchema,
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
import { LockManager, type LockLease } from '../lock';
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
    return WorldMetadataSchema.parse(decodeJson(obj.body));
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
    return SnapshotManifestSchema.parse(decodeJson(obj.body));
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
  private stopInFlight = false;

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
    return {
      state: this.state,
      worldId: this.worldId,
      lock: this.fenced ? null : toLockSnapshot(activeLease),
      tunnelStatus: this.tunnelStatus,
      tunnelAddress: this.tunnelAddress,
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
    if (this.state !== 'idle' && this.state !== 'error') {
      throw new WorldPassError(
        'INVALID_STATE_TRANSITION',
        `Cannot start hosting from state "${this.state}".`,
      );
    }

    this.lastError = null;
    this.drift = null;
    this.conflict = null;
    this.stopTimedOut = false;
    this.serverReady = false;
    this.fenced = false;
    this.pendingUploadOptions = undefined;
    this.setState('checking');

    try {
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

      await this.detectPlayitFn(world.playitPath);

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

      let lease: LockLease;
      try {
        lease = await lockManager.acquire(
          options?.force !== undefined ? { force: options.force } : undefined,
        );
      } catch (error) {
        unsubscribeLockLost();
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
    }
  }

  async resolveConflict(resolution: ConflictResolution): Promise<void> {
    if (this.isFenced()) {
      throw new WorldPassError(
        'LOCK_LOST',
        'Cannot resolve conflict because the world lock was lost (fenced).',
      );
    }

    if (this.state !== 'conflict' || this.session === null || this.conflict === null) {
      throw new WorldPassError(
        'INVALID_STATE_TRANSITION',
        `Cannot resolve conflict from state "${this.state}".`,
      );
    }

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
    }
  }

  async stopAndUpload(options?: StopAndUploadOptions): Promise<UploadSnapshotResult> {
    if (this.stopInFlight || (this.state !== 'hosting' && this.state !== 'stopping')) {
      throw new WorldPassError(
        'INVALID_STATE_TRANSITION',
        this.stopInFlight
          ? 'A stop-and-upload operation is already in progress.'
          : `Cannot stop and upload from state "${this.state}".`,
      );
    }

    this.stopInFlight = true;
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

      this.stopTimedOut = false;
      this.serverReady = false;
      this.emitState();

      await this.playit.stop();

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
        if (isWorldPassError(error) && error.code === 'LOCK_LOST') {
          this.handleLockLost(error, currentLease);
        }
        throw error;
      }

      this.setState('uploading');
      return await this.performUpload(options);
    } finally {
      this.stopInFlight = false;
    }
  }

  async retryUpload(options?: StopAndUploadOptions): Promise<UploadSnapshotResult> {
    if (this.isFenced()) {
      throw new WorldPassError(
        'LOCK_LOST',
        'Cannot retry upload because the world lock was lost (fenced).',
      );
    }

    if (this.state !== 'upload_failed') {
      throw new WorldPassError(
        'INVALID_STATE_TRANSITION',
        `Cannot retry upload from state "${this.state}".`,
      );
    }

    const effectiveOptions = options ?? this.pendingUploadOptions;
    this.pendingUploadOptions = effectiveOptions;
    this.lastError = null;
    this.setState('uploading');

    return await this.performUpload(effectiveOptions);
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
    await this.runner.forceKill();
    this.stopTimedOut = false;
    this.serverReady = false;
    this.emitState();
  }

  async acceptEula(worldId?: string): Promise<void> {
    const { world } = await this.resolveWorldConfig(worldId);
    await this.acceptEulaFn(world.serverDir);
  }

  async resetFromErrorOrFenced(): Promise<void> {
    if (this.state !== 'error' && this.state !== 'fenced') {
      throw new WorldPassError(
        'INVALID_STATE_TRANSITION',
        `Cannot reset from state "${this.state}".`,
      );
    }

    if (this.runner.isRunning()) {
      await this.runner.forceKill().catch(() => undefined);
    }
    if (this.playit.isRunning()) {
      await this.playit.stop().catch(() => undefined);
    }

    this.teardownSessionWithoutRelease();
    this.fenced = false;
    this.lastError = null;
    this.conflict = null;
    this.drift = null;
    this.stopTimedOut = false;
    this.serverReady = false;
    this.pendingUploadOptions = undefined;
    this.setState('idle');
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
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
    const config = await this.configStore.load();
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

    await this.playit.start({
      ...(session.world.playitPath !== undefined ? { playitPath: session.world.playitPath } : {}),
      ...(session.secrets.playitSecretKey !== undefined
        ? { secretKey: session.secrets.playitSecretKey }
        : {}),
    });

    this.assertNotFenced();

    await this.runner.start({
      serverDir: session.world.serverDir,
      ...(session.world.javaPath !== undefined ? { javaPath: session.world.javaPath } : {}),
      ...(session.world.heapMinMb !== undefined ? { heapMinMb: session.world.heapMinMb } : {}),
      ...(session.world.heapMaxMb !== undefined ? { heapMaxMb: session.world.heapMaxMb } : {}),
    });

    this.assertNotFenced();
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

    const lease = session.lockManager.getActiveLease() ?? session.lease;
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
      currentSession.lockManager.stopHeartbeat();
      await currentSession.lockManager.release(latestLease).catch(() => undefined);
      this.teardownSessionWithoutRelease();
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
    this.session?.lockManager.stopHeartbeat();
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
        if (!event.expected && this.state === 'hosting') {
          this.emitWarning({
            code: 'MINECRAFT_UNEXPECTED_EXIT',
            message: `Minecraft server exited unexpectedly (code=${event.code ?? 'null'}, signal=${event.signal ?? 'null'}).`,
            details: event,
          });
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
