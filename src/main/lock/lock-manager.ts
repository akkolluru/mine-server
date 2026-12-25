/**
 * Distributed lock manager with monotonic fencing epochs, R2 server-clock lease
 * validation, conditional ETag writes, and heartbeat scheduling.
 */

import {
  LOCK_HEARTBEAT_INTERVAL_SECONDS,
  LOCK_INITIAL_EPOCH,
  LOCK_LEASE_TTL_SECONDS,
  SCHEMA_VERSION,
} from '../../shared/constants';
import { isWorldPassError, ValidationError, WorldPassError } from '../../shared/errors';
import { assertValidWorldId, getLockKey } from '../../shared/keys';
import { LockFileSchema, type LockFile, type LockState } from '../../shared/schemas';
import type { StorageAdapter } from '../storage/adapter';

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export interface LockHeldByOtherDetails {
  readonly ownerName: string;
  readonly epoch: number;
  readonly leaseExpiresAt: string;
  readonly serverDate: Date;
}

export class LockHeldByOtherError extends WorldPassError {
  readonly details: LockHeldByOtherDetails;

  constructor(details: LockHeldByOtherDetails, message?: string) {
    super(
      'LOCK_HELD_BY_OTHER',
      message ??
        `World lock is held by ${details.ownerName} (epoch ${details.epoch}, expires ${details.leaseExpiresAt}).`,
    );
    this.name = 'LockHeldByOtherError';
    this.details = {
      ownerName: details.ownerName,
      epoch: details.epoch,
      leaseExpiresAt: details.leaseExpiresAt,
      serverDate: new Date(details.serverDate.getTime()),
    };
  }
}

export interface LockLease {
  readonly worldId: string;
  readonly epoch: number;
  readonly ownerId: string;
  readonly ownerName: string;
  readonly state: LockState;
  readonly leaseExpiresAt: string;
  readonly updatedAt: string;
  readonly etag: string;
  readonly serverDate: Date;
}

export interface LockManagerOptions {
  readonly storage: StorageAdapter;
  readonly worldId: string;
  readonly ownerId: string;
  readonly ownerName: string;
  readonly leaseTtlSeconds?: number;
  readonly heartbeatIntervalMs?: number;
}

export interface AcquireLockOptions {
  readonly force?: boolean;
  readonly renewIfOwned?: boolean;
}

export type LockLostCallback = (error: WorldPassError, lease: LockLease) => void;
export type LeaseRenewedCallback = (lease: LockLease) => void;

export interface RemoteLockInspection {
  readonly lock: LockFile;
  readonly etag: string;
  readonly serverDate: Date;
  readonly expired: boolean;
}

function decodeLockPayload(body: Uint8Array, expectedWorldId: string): LockFile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(textDecoder.decode(body));
  } catch (error) {
    throw new ValidationError('Invalid JSON in lock.json', { cause: error });
  }

  const result = LockFileSchema.safeParse(parsed);
  if (!result.success) {
    throw new ValidationError(`Invalid lock.json schema: ${result.error.message}`, {
      cause: result.error,
    });
  }

  if (result.data.worldId !== expectedWorldId) {
    throw new ValidationError(
      `Lock worldId mismatch: expected "${expectedWorldId}", got "${result.data.worldId}".`,
    );
  }

  return result.data;
}

export async function inspectRemoteLock(
  storage: StorageAdapter,
  worldId: string,
): Promise<RemoteLockInspection | null> {
  const validWorldId = assertValidWorldId(worldId);
  const lockKey = getLockKey(validWorldId);

  let existing: { body: Uint8Array; etag: string; serverDate: Date };
  try {
    existing = await storage.getObject(lockKey);
  } catch (error) {
    if (isWorldPassError(error) && error.code === 'STORAGE_NOT_FOUND') {
      return null;
    }
    throw error;
  }

  const remote = decodeLockPayload(existing.body, validWorldId);
  if (remote.state === 'released') {
    return null;
  }

  const expired = existing.serverDate.getTime() > Date.parse(remote.leaseExpiresAt);
  return {
    lock: remote,
    etag: existing.etag,
    serverDate: new Date(existing.serverDate.getTime()),
    expired,
  };
}

export class LockManager {
  private readonly storage: StorageAdapter;
  private readonly worldId: string;
  private readonly lockKey: string;
  private readonly ownerId: string;
  private readonly ownerName: string;
  private readonly leaseTtlSeconds: number;
  private readonly heartbeatIntervalMs: number;

  private readonly fencedEpochs = new Set<number>();
  private readonly fencedLeaseObjects = new WeakSet<LockLease>();
  private readonly lockLostListeners = new Set<LockLostCallback>();
  private readonly leaseRenewedListeners = new Set<LeaseRenewedCallback>();

  private activeLease: LockLease | null = null;
  private leaseDeadlineMonotonicMs: number | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private heartbeatInFlight = false;
  private mutationQueue: Promise<void> = Promise.resolve();

  constructor(options: LockManagerOptions) {
    this.worldId = assertValidWorldId(options.worldId);
    this.lockKey = getLockKey(this.worldId);

    if (options.ownerId.trim().length === 0) {
      throw new ValidationError('ownerId must be a non-empty string.');
    }
    if (options.ownerName.trim().length === 0) {
      throw new ValidationError('ownerName must be a non-empty string.');
    }

    const leaseTtlSeconds = options.leaseTtlSeconds ?? LOCK_LEASE_TTL_SECONDS;
    if (!Number.isFinite(leaseTtlSeconds) || leaseTtlSeconds <= 0) {
      throw new ValidationError('leaseTtlSeconds must be a positive finite number.');
    }

    const heartbeatIntervalMs =
      options.heartbeatIntervalMs ?? LOCK_HEARTBEAT_INTERVAL_SECONDS * 1000;
    if (!Number.isFinite(heartbeatIntervalMs) || heartbeatIntervalMs <= 0) {
      throw new ValidationError('heartbeatIntervalMs must be a positive finite number.');
    }

    this.storage = options.storage;
    this.ownerId = options.ownerId;
    this.ownerName = options.ownerName;
    this.leaseTtlSeconds = leaseTtlSeconds;
    this.heartbeatIntervalMs = heartbeatIntervalMs;
  }

  getActiveLease(): LockLease | null {
    return this.activeLease;
  }

  async inspectRemoteLock(): Promise<RemoteLockInspection | null> {
    return inspectRemoteLock(this.storage, this.worldId);
  }

  async acquire(options?: AcquireLockOptions): Promise<LockLease> {
    return this.enqueueMutation(() => this.acquireInternal(options));
  }

  async heartbeat(lease: LockLease): Promise<LockLease> {
    return this.enqueueMutation(() => this.heartbeatInternal(lease));
  }

  async setState(lease: LockLease, state: Exclude<LockState, 'released'>): Promise<LockLease> {
    if ((state as string) === 'released') {
      throw new ValidationError('Lock state "released" must be transitioned via release().');
    }
    return this.enqueueMutation(() => this.setStateInternal(lease, state));
  }

  async verifyFencing(lease: LockLease): Promise<void> {
    this.assertNotFenced(lease);

    let existing: { body: Uint8Array; etag: string; serverDate: Date };
    try {
      existing = await this.storage.getObject(this.lockKey);
    } catch (error) {
      if (isWorldPassError(error) && error.code === 'STORAGE_NOT_FOUND') {
        const lostError = new WorldPassError(
          'LOCK_LOST',
          `Lock for world "${this.worldId}" no longer exists (epoch ${lease.epoch}).`,
        );
        this.fenceLease(lease, lostError, true);
        throw lostError;
      }
      throw error;
    }

    const remote = this.decodeLock(existing.body);
    const isExpired = existing.serverDate.getTime() > Date.parse(remote.leaseExpiresAt);
    if (
      remote.ownerId !== lease.ownerId ||
      remote.epoch !== lease.epoch ||
      remote.state === 'released' ||
      isExpired
    ) {
      const lostError = new WorldPassError(
        'LOCK_LOST',
        remote.state === 'released'
          ? `Lock for world "${this.worldId}" (epoch ${lease.epoch}) has been released.`
          : isExpired
            ? `Lock lease for world "${this.worldId}" (epoch ${lease.epoch}) expired at ${remote.leaseExpiresAt}.`
            : `Lock fencing check failed for world "${this.worldId}" (expected epoch ${lease.epoch}, found epoch ${remote.epoch} held by ${remote.ownerName}).`,
      );
      this.fenceLease(lease, lostError, true);
      throw lostError;
    }
  }

  async release(lease: LockLease): Promise<void> {
    if (this.activeLease === null || this.activeLease.epoch === lease.epoch) {
      this.stopHeartbeat();
    }

    await this.enqueueMutation(async () => {
      if (this.activeLease === null || this.activeLease.epoch === lease.epoch) {
        this.stopHeartbeat();
      }

      try {
        let existing: { body: Uint8Array; etag: string; serverDate: Date };
        try {
          existing = await this.storage.getObject(this.lockKey);
        } catch (error) {
          if (isWorldPassError(error) && error.code === 'STORAGE_NOT_FOUND') {
            return;
          }
          throw error;
        }

        const remote = this.decodeLock(existing.body);
        if (
          remote.ownerId !== lease.ownerId ||
          remote.epoch !== lease.epoch ||
          remote.state === 'released'
        ) {
          return;
        }

        const releasedLock: LockFile = {
          schemaVersion: SCHEMA_VERSION,
          worldId: this.worldId,
          epoch: remote.epoch,
          ownerId: remote.ownerId,
          ownerName: remote.ownerName,
          leaseExpiresAt: new Date(0).toISOString(),
          updatedAt: existing.serverDate.toISOString(),
          state: 'released',
        };

        try {
          await this.storage.putObject(this.lockKey, this.encodeLock(releasedLock), {
            contentType: 'application/json',
            ifMatch: existing.etag,
          });
        } catch (error) {
          if (
            isWorldPassError(error) &&
            (error.code === 'STORAGE_PRECONDITION_FAILED' || error.code === 'STORAGE_NOT_FOUND')
          ) {
            return;
          }
          throw error;
        }
      } finally {
        this.fenceLease(lease, null, false);
      }
    });
  }

  startHeartbeat(lease: LockLease): void {
    this.assertNotFenced(lease);
    this.stopHeartbeat();

    if (
      this.activeLease === null ||
      this.activeLease.worldId !== lease.worldId ||
      this.activeLease.ownerId !== lease.ownerId ||
      this.activeLease.epoch !== lease.epoch
    ) {
      this.activeLease = lease;
      const remainingTtlMs = Math.max(
        0,
        Date.parse(lease.leaseExpiresAt) - lease.serverDate.getTime(),
      );
      this.leaseDeadlineMonotonicMs = performance.now() + remainingTtlMs;
    } else if (this.leaseDeadlineMonotonicMs === null) {
      const remainingTtlMs = Math.max(
        0,
        Date.parse(this.activeLease.leaseExpiresAt) - this.activeLease.serverDate.getTime(),
      );
      this.leaseDeadlineMonotonicMs = performance.now() + remainingTtlMs;
    }

    const timer = setInterval(() => {
      void this.runHeartbeatTick();
    }, this.heartbeatIntervalMs);

    if (typeof timer.unref === 'function') {
      timer.unref();
    }
    this.heartbeatTimer = timer;
  }

  stopHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  onLockLost(callback: LockLostCallback): () => void {
    this.lockLostListeners.add(callback);
    return () => {
      this.lockLostListeners.delete(callback);
    };
  }

  onLeaseRenewed(listener: LeaseRenewedCallback): () => void {
    this.leaseRenewedListeners.add(listener);
    return () => {
      this.leaseRenewedListeners.delete(listener);
    };
  }

  private enqueueMutation<T>(operation: () => Promise<T>): Promise<T> {
    const previous = this.mutationQueue;
    let releaseQueue!: () => void;
    this.mutationQueue = new Promise<void>((resolve) => {
      releaseQueue = resolve;
    });

    return previous.then(async () => {
      try {
        return await operation();
      } finally {
        releaseQueue();
      }
    });
  }

  private async acquireInternal(options?: AcquireLockOptions): Promise<LockLease> {
    let existing: { body: Uint8Array; etag: string; serverDate: Date } | null = null;

    try {
      existing = await this.storage.getObject(this.lockKey);
    } catch (error) {
      if (!isWorldPassError(error) || error.code !== 'STORAGE_NOT_FOUND') {
        throw error;
      }
    }

    if (existing === null) {
      const serverDate = await this.storage.getServerTime();
      const lockFile = this.buildLockFile(LOCK_INITIAL_EPOCH, 'hosting', serverDate);
      const putResult = await this.storage.putObject(this.lockKey, this.encodeLock(lockFile), {
        contentType: 'application/json',
        ifNoneMatch: '*',
      });

      return this.activateAcquiredLease(lockFile, putResult.etag, putResult.serverDate);
    }

    const remote = this.decodeLock(existing.body);
    const expiresAtMs = Date.parse(remote.leaseExpiresAt);
    const isExpired = remote.state === 'released' || existing.serverDate.getTime() > expiresAtMs;

    if (remote.ownerId === this.ownerId && !isExpired && options?.force !== true) {
      if (options?.renewIfOwned !== true) {
        throw new LockHeldByOtherError({
          ownerName: remote.ownerName,
          epoch: remote.epoch,
          leaseExpiresAt: remote.leaseExpiresAt,
          serverDate: existing.serverDate,
        });
      }

      const renewed = this.buildLockFile(remote.epoch, remote.state, existing.serverDate);
      const putResult = await this.storage.putObject(this.lockKey, this.encodeLock(renewed), {
        contentType: 'application/json',
        ifMatch: existing.etag,
      });

      return this.activateAcquiredLease(renewed, putResult.etag, putResult.serverDate);
    }

    if (!isExpired && options?.force !== true) {
      throw new LockHeldByOtherError({
        ownerName: remote.ownerName,
        epoch: remote.epoch,
        leaseExpiresAt: remote.leaseExpiresAt,
        serverDate: existing.serverDate,
      });
    }

    const nextEpoch = remote.epoch + 1;
    const takeover = this.buildLockFile(nextEpoch, 'hosting', existing.serverDate);
    const putResult = await this.storage.putObject(this.lockKey, this.encodeLock(takeover), {
      contentType: 'application/json',
      ifMatch: existing.etag,
    });

    return this.activateAcquiredLease(takeover, putResult.etag, putResult.serverDate);
  }

  private async heartbeatInternal(lease: LockLease): Promise<LockLease> {
    this.assertNotFenced(lease);

    let existing: { body: Uint8Array; etag: string; serverDate: Date };
    try {
      existing = await this.storage.getObject(this.lockKey);
    } catch (error) {
      if (isWorldPassError(error) && error.code === 'STORAGE_NOT_FOUND') {
        const lostError = new WorldPassError(
          'LOCK_LOST',
          `Lock for world "${this.worldId}" was deleted (epoch ${lease.epoch}).`,
        );
        this.fenceLease(lease, lostError, true);
        throw lostError;
      }
      throw error;
    }

    const remote = this.decodeLock(existing.body);
    const isExpired = existing.serverDate.getTime() > Date.parse(remote.leaseExpiresAt);
    if (
      remote.epoch !== lease.epoch ||
      remote.ownerId !== lease.ownerId ||
      remote.state === 'released' ||
      isExpired
    ) {
      const lostError = new WorldPassError(
        'LOCK_LOST',
        remote.state === 'released'
          ? `Lock for world "${this.worldId}" (epoch ${lease.epoch}) was released.`
          : isExpired
            ? `Lock lease for world "${this.worldId}" (epoch ${lease.epoch}) expired at ${remote.leaseExpiresAt}.`
            : `Lock ownership changed for world "${this.worldId}" (expected epoch ${lease.epoch}, found epoch ${remote.epoch} held by ${remote.ownerName}).`,
      );
      this.fenceLease(lease, lostError, true);
      throw lostError;
    }

    const renewed = this.buildLockFile(lease.epoch, remote.state, existing.serverDate);
    let putResult: { etag: string; serverDate: Date };
    try {
      putResult = await this.storage.putObject(this.lockKey, this.encodeLock(renewed), {
        contentType: 'application/json',
        ifMatch: existing.etag,
      });
    } catch (error) {
      if (
        isWorldPassError(error) &&
        (error.code === 'STORAGE_PRECONDITION_FAILED' || error.code === 'STORAGE_NOT_FOUND')
      ) {
        const lostError = new WorldPassError(
          'LOCK_LOST',
          `Lock precondition failed during heartbeat for world "${this.worldId}" (epoch ${lease.epoch}).`,
          { cause: error },
        );
        this.fenceLease(lease, lostError, true);
        throw lostError;
      }
      throw error;
    }

    const remainingTtlMs = Date.parse(renewed.leaseExpiresAt) - putResult.serverDate.getTime();
    if (remainingTtlMs <= 0) {
      const lostError = new WorldPassError(
        'LOCK_LOST',
        `Lock lease for world "${this.worldId}" (epoch ${lease.epoch}) expired before heartbeat write completed (${renewed.leaseExpiresAt}).`,
      );
      this.fenceLease(lease, lostError, true);
      throw lostError;
    }

    const nextLease = this.toLease(renewed, putResult.etag, putResult.serverDate);
    if (this.activeLease === null || this.activeLease.epoch === lease.epoch) {
      this.activeLease = nextLease;
      this.leaseDeadlineMonotonicMs = performance.now() + remainingTtlMs;
    }

    for (const listener of [...this.leaseRenewedListeners]) {
      try {
        listener(nextLease);
      } catch {
        // Keep notifying remaining listeners if one callback throws.
      }
    }

    return nextLease;
  }

  private async setStateInternal(
    lease: LockLease,
    state: Exclude<LockState, 'released'>,
  ): Promise<LockLease> {
    if ((state as string) === 'released') {
      throw new ValidationError('Lock state "released" must be transitioned via release().');
    }
    this.assertNotFenced(lease);

    let existing: { body: Uint8Array; etag: string; serverDate: Date };
    try {
      existing = await this.storage.getObject(this.lockKey);
    } catch (error) {
      if (isWorldPassError(error) && error.code === 'STORAGE_NOT_FOUND') {
        const lostError = new WorldPassError(
          'LOCK_LOST',
          `Lock for world "${this.worldId}" was deleted (epoch ${lease.epoch}).`,
        );
        this.fenceLease(lease, lostError, true);
        throw lostError;
      }
      throw error;
    }

    const remote = this.decodeLock(existing.body);
    const isExpired = existing.serverDate.getTime() > Date.parse(remote.leaseExpiresAt);
    if (
      remote.epoch !== lease.epoch ||
      remote.ownerId !== lease.ownerId ||
      remote.state === 'released' ||
      isExpired
    ) {
      const lostError = new WorldPassError(
        'LOCK_LOST',
        remote.state === 'released'
          ? `Lock for world "${this.worldId}" (epoch ${lease.epoch}) was released.`
          : isExpired
            ? `Lock lease for world "${this.worldId}" (epoch ${lease.epoch}) expired at ${remote.leaseExpiresAt}.`
            : `Lock ownership changed for world "${this.worldId}" (expected epoch ${lease.epoch}, found epoch ${remote.epoch} held by ${remote.ownerName}).`,
      );
      this.fenceLease(lease, lostError, true);
      throw lostError;
    }

    if (this.activeLease === null && existing.etag !== lease.etag) {
      const lostError = new WorldPassError(
        'LOCK_LOST',
        `Lock precondition failed while setting state "${state}" for world "${this.worldId}" (epoch ${lease.epoch}): stale lease ETag.`,
      );
      this.fenceLease(lease, lostError, true);
      throw lostError;
    }

    const updated = this.buildLockFile(lease.epoch, state, existing.serverDate);

    let putResult: { etag: string; serverDate: Date };
    try {
      putResult = await this.storage.putObject(this.lockKey, this.encodeLock(updated), {
        contentType: 'application/json',
        ifMatch: existing.etag,
      });
    } catch (error) {
      if (
        isWorldPassError(error) &&
        (error.code === 'STORAGE_PRECONDITION_FAILED' || error.code === 'STORAGE_NOT_FOUND')
      ) {
        const lostError = new WorldPassError(
          'LOCK_LOST',
          `Lock precondition failed while setting state "${state}" for world "${this.worldId}" (epoch ${lease.epoch}).`,
          { cause: error },
        );
        this.fenceLease(lease, lostError, true);
        throw lostError;
      }
      throw error;
    }

    const remainingTtlMs = Date.parse(updated.leaseExpiresAt) - putResult.serverDate.getTime();
    if (remainingTtlMs <= 0) {
      const lostError = new WorldPassError(
        'LOCK_LOST',
        `Lock lease for world "${this.worldId}" (epoch ${lease.epoch}) expired before state update completed (${updated.leaseExpiresAt}).`,
      );
      this.fenceLease(lease, lostError, true);
      throw lostError;
    }

    const nextLease = this.toLease(updated, putResult.etag, putResult.serverDate);
    if (this.activeLease === null || this.activeLease.epoch === lease.epoch) {
      this.activeLease = nextLease;
      this.leaseDeadlineMonotonicMs = performance.now() + remainingTtlMs;
    }
    return nextLease;
  }

  private async runHeartbeatTick(): Promise<void> {
    if (this.heartbeatInFlight || this.activeLease === null) {
      return;
    }

    this.heartbeatInFlight = true;
    try {
      await this.enqueueMutation(async () => {
        const current = this.activeLease;
        if (current === null) {
          return;
        }
        if (
          this.leaseDeadlineMonotonicMs !== null &&
          performance.now() >= this.leaseDeadlineMonotonicMs
        ) {
          const lostError = new WorldPassError(
            'LOCK_LOST',
            `Lock lease for world "${this.worldId}" (epoch ${current.epoch}) expired locally before heartbeat tick.`,
          );
          this.fenceLease(current, lostError, true);
          return;
        }
        await this.heartbeatInternal(current);
      });
    } catch (error) {
      // LOCK_LOST already fences the lease, stops the timer, and notifies listeners.
      // For transient storage errors, enforce a monotonic local lease-expiry watchdog
      // so a prolonged network outage cannot run in silent split-brain.
      const current = this.activeLease;
      if (
        current !== null &&
        this.leaseDeadlineMonotonicMs !== null &&
        performance.now() >= this.leaseDeadlineMonotonicMs
      ) {
        const lostError = new WorldPassError(
          'LOCK_LOST',
          `Lock lease for world "${this.worldId}" (epoch ${current.epoch}) expired locally without heartbeat confirmation.`,
          { cause: error },
        );
        this.fenceLease(current, lostError, true);
      }
    } finally {
      this.heartbeatInFlight = false;
    }
  }

  private activateAcquiredLease(lockFile: LockFile, etag: string, serverDate: Date): LockLease {
    const remainingTtlMs = Date.parse(lockFile.leaseExpiresAt) - serverDate.getTime();
    const nextLease = this.toLease(lockFile, etag, serverDate);

    if (remainingTtlMs <= 0) {
      const lostError = new WorldPassError(
        'LOCK_LOST',
        `Lock lease for world "${this.worldId}" (epoch ${lockFile.epoch}) expired before acquire completed (${lockFile.leaseExpiresAt}).`,
      );
      this.fenceLease(nextLease, lostError, true);
      throw lostError;
    }

    if (this.activeLease !== null && this.activeLease.epoch !== lockFile.epoch) {
      this.fencedLeaseObjects.add(this.activeLease);
      this.fencedEpochs.add(this.activeLease.epoch);
      this.stopHeartbeat();
    }

    this.fencedEpochs.delete(lockFile.epoch);
    this.activeLease = nextLease;
    this.leaseDeadlineMonotonicMs = performance.now() + remainingTtlMs;
    return nextLease;
  }

  private assertNotFenced(lease: LockLease): void {
    if (
      lease.worldId !== this.worldId ||
      lease.ownerId !== this.ownerId ||
      this.fencedLeaseObjects.has(lease) ||
      this.fencedEpochs.has(lease.epoch)
    ) {
      throw new WorldPassError(
        'LOCK_LOST',
        `Lock lease for world "${this.worldId}" (epoch ${lease.epoch}) is fenced or no longer valid.`,
      );
    }
  }

  private fenceLease(lease: LockLease, error: WorldPassError | null, notify: boolean): void {
    const alreadyFenced = this.fencedLeaseObjects.has(lease) || this.fencedEpochs.has(lease.epoch);

    this.fencedLeaseObjects.add(lease);
    this.fencedEpochs.add(lease.epoch);

    if (this.activeLease !== null && this.activeLease.epoch === lease.epoch) {
      this.fencedLeaseObjects.add(this.activeLease);
      this.activeLease = null;
      this.leaseDeadlineMonotonicMs = null;
      this.stopHeartbeat();
    }

    if (notify && !alreadyFenced && error !== null) {
      for (const listener of [...this.lockLostListeners]) {
        try {
          listener(error, lease);
        } catch {
          // Keep notifying remaining listeners if one callback throws.
        }
      }
    }
  }

  private buildLockFile(epoch: number, state: LockState, serverDate: Date): LockFile {
    const updatedAt = serverDate.toISOString();
    const leaseExpiresAt = new Date(
      serverDate.getTime() + this.leaseTtlSeconds * 1000,
    ).toISOString();

    return {
      schemaVersion: SCHEMA_VERSION,
      worldId: this.worldId,
      epoch,
      ownerId: this.ownerId,
      ownerName: this.ownerName,
      leaseExpiresAt,
      updatedAt,
      state,
    };
  }

  private toLease(lock: LockFile, etag: string, serverDate: Date): LockLease {
    return {
      worldId: lock.worldId,
      epoch: lock.epoch,
      ownerId: lock.ownerId,
      ownerName: lock.ownerName,
      state: lock.state,
      leaseExpiresAt: lock.leaseExpiresAt,
      updatedAt: lock.updatedAt,
      etag,
      serverDate: new Date(serverDate.getTime()),
    };
  }

  private encodeLock(lock: LockFile): Uint8Array {
    return textEncoder.encode(JSON.stringify(lock));
  }

  private decodeLock(body: Uint8Array): LockFile {
    return decodeLockPayload(body, this.worldId);
  }
}
