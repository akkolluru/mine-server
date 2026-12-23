import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  LOCK_INITIAL_EPOCH,
  LOCK_LEASE_TTL_SECONDS,
  SCHEMA_VERSION,
} from '../../src/shared/constants';
import { isWorldPassError, ValidationError, WorldPassError } from '../../src/shared/errors';
import { getLockKey } from '../../src/shared/keys';
import { LockFileSchema } from '../../src/shared/schemas';
import {
  inspectRemoteLock,
  LockHeldByOtherError,
  LockManager,
  type LockLease,
} from '../../src/main/lock';
import { InMemoryStorageAdapter } from '../../src/main/storage/memory-adapter';
import type { PutObjectOptions, StorageAdapter } from '../../src/main/storage/adapter';

const WORLD_ID = 'survival-realm';
const LOCK_KEY = getLockKey(WORLD_ID);

function createClock(startIso = '2026-06-01T12:00:00.000Z') {
  let currentMs = Date.parse(startIso);
  return {
    now: () => new Date(currentMs),
    advanceSeconds: (seconds: number) => {
      currentMs += seconds * 1000;
    },
    setIso: (iso: string) => {
      currentMs = Date.parse(iso);
    },
  };
}

function createManager(
  storage: StorageAdapter,
  ownerId: string,
  ownerName: string,
  overrides: { leaseTtlSeconds?: number; heartbeatIntervalMs?: number; worldId?: string } = {},
) {
  return new LockManager({
    storage,
    worldId: overrides.worldId ?? WORLD_ID,
    ownerId,
    ownerName,
    ...(overrides.leaseTtlSeconds !== undefined
      ? { leaseTtlSeconds: overrides.leaseTtlSeconds }
      : {}),
    ...(overrides.heartbeatIntervalMs !== undefined
      ? { heartbeatIntervalMs: overrides.heartbeatIntervalMs }
      : {}),
  });
}

async function readRemoteLock(storage: StorageAdapter) {
  const result = await storage.getObject(LOCK_KEY);
  const parsed = JSON.parse(new TextDecoder().decode(result.body));
  return { lock: LockFileSchema.parse(parsed), etag: result.etag };
}

describe('LockManager', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  describe('constructor validation', () => {
    it('rejects invalid worldId, blank ownerId/ownerName, and non-positive timings', () => {
      const storage = new InMemoryStorageAdapter();

      expect(() => createManager(storage, 'host-1', 'Alice', { worldId: 'INVALID WORLD' })).toThrow(
        ValidationError,
      );
      expect(() => createManager(storage, '   ', 'Alice')).toThrow(ValidationError);
      expect(() => createManager(storage, 'host-1', '')).toThrow(ValidationError);
      expect(() => createManager(storage, 'host-1', 'Alice', { leaseTtlSeconds: 0 })).toThrow(
        ValidationError,
      );
      expect(() => createManager(storage, 'host-1', 'Alice', { leaseTtlSeconds: -10 })).toThrow(
        ValidationError,
      );
      expect(() => createManager(storage, 'host-1', 'Alice', { heartbeatIntervalMs: 0 })).toThrow(
        ValidationError,
      );
    });
  });

  describe('acquire', () => {
    it('creates a fresh lock with epoch 1 and ifNoneMatch: "*"', async () => {
      const clock = createClock('2026-06-01T12:00:00.000Z');
      const storage = new InMemoryStorageAdapter({ now: clock.now });
      const putSpy = vi.spyOn(storage, 'putObject');
      const manager = createManager(storage, 'host-a', 'Alice');

      const lease = await manager.acquire();

      expect(lease.worldId).toBe(WORLD_ID);
      expect(lease.epoch).toBe(LOCK_INITIAL_EPOCH);
      expect(lease.ownerId).toBe('host-a');
      expect(lease.ownerName).toBe('Alice');
      expect(lease.state).toBe('hosting');
      expect(lease.updatedAt).toBe('2026-06-01T12:00:00.000Z');
      expect(lease.leaseExpiresAt).toBe(
        new Date(
          Date.parse('2026-06-01T12:00:00.000Z') + LOCK_LEASE_TTL_SECONDS * 1000,
        ).toISOString(),
      );
      expect(lease.serverDate.toISOString()).toBe('2026-06-01T12:00:00.000Z');

      expect(putSpy).toHaveBeenCalledTimes(1);
      const putOptions = putSpy.mock.calls[0]?.[2] as PutObjectOptions;
      expect(putOptions.ifNoneMatch).toBe('*');
      expect(putOptions.contentType).toBe('application/json');

      const remote = await readRemoteLock(storage);
      expect(remote.lock.schemaVersion).toBe(SCHEMA_VERSION);
      expect(remote.lock.epoch).toBe(1);
      expect(remote.etag).toBe(lease.etag);
    });

    it('rethrows STORAGE_PRECONDITION_FAILED on fresh acquire race without blind retry', async () => {
      const clock = createClock();
      const storage = new InMemoryStorageAdapter({ now: clock.now });
      const hostA = createManager(storage, 'host-a', 'Alice');
      const hostB = createManager(storage, 'host-b', 'Bob');

      const originalPut = storage.putObject.bind(storage);
      const putSpy = vi
        .spyOn(storage, 'putObject')
        .mockImplementationOnce(async (key, body, options) => {
          // Simulate hostB winning the race just before hostA's If-None-Match: * write lands.
          await originalPut(
            key,
            new TextEncoder().encode(
              JSON.stringify({
                schemaVersion: SCHEMA_VERSION,
                worldId: WORLD_ID,
                epoch: 1,
                ownerId: 'host-b',
                ownerName: 'Bob',
                leaseExpiresAt: '2026-06-01T12:02:00.000Z',
                updatedAt: '2026-06-01T12:00:00.000Z',
                state: 'hosting',
              }),
            ),
            { contentType: 'application/json', ifNoneMatch: '*' },
          );
          return originalPut(key, body, options);
        });

      await expect(hostA.acquire()).rejects.toMatchObject({
        code: 'STORAGE_PRECONDITION_FAILED',
      });
      // Once for hostA's attempted putObject (which triggered the simulated race write via originalPut).
      expect(putSpy).toHaveBeenCalledTimes(1);

      // Confirm hostB still holds epoch 1 untouched.
      const remote = await readRemoteLock(storage);
      expect(remote.lock.ownerId).toBe('host-b');
      expect(remote.lock.epoch).toBe(1);
      void hostB;
    });

    it('rejects active lock held by another owner with typed LockHeldByOtherError', async () => {
      const clock = createClock('2026-06-01T12:00:00.000Z');
      const storage = new InMemoryStorageAdapter({ now: clock.now });
      const hostA = createManager(storage, 'host-a', 'Alice');
      const hostB = createManager(storage, 'host-b', 'Bob');

      const leaseA = await hostA.acquire();
      // Advance exactly to leaseExpiresAt (not strictly past) — still active.
      clock.advanceSeconds(LOCK_LEASE_TTL_SECONDS);

      let caught: unknown;
      try {
        await hostB.acquire();
      } catch (error) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(LockHeldByOtherError);
      expect(isWorldPassError(caught)).toBe(true);
      const lockErr = caught as LockHeldByOtherError;
      expect(lockErr.code).toBe('LOCK_HELD_BY_OTHER');
      expect(lockErr.details).toEqual({
        ownerName: 'Alice',
        epoch: leaseA.epoch,
        leaseExpiresAt: leaseA.leaseExpiresAt,
        serverDate: clock.now(),
      });
    });

    it('rejects re-acquire by same ownerId by default, and renews keeping epoch when renewIfOwned is true', async () => {
      const clock = createClock('2026-06-01T12:00:00.000Z');
      const storage = new InMemoryStorageAdapter({ now: clock.now });
      const hostA = createManager(storage, 'host-a', 'Alice');

      const lease1 = await hostA.acquire();
      await expect(hostA.acquire()).rejects.toBeInstanceOf(LockHeldByOtherError);

      clock.advanceSeconds(45);
      const renewed = await hostA.acquire({ renewIfOwned: true });

      expect(renewed.epoch).toBe(lease1.epoch);
      expect(renewed.ownerId).toBe('host-a');
      expect(renewed.updatedAt).toBe('2026-06-01T12:00:45.000Z');
      expect(renewed.etag).not.toBe(lease1.etag);
    });

    it('auto-takes over an expired lock owned by the same ownerId (crash recovery) and increments epoch', async () => {
      const clock = createClock('2026-06-01T12:00:00.000Z');
      const storage = new InMemoryStorageAdapter({ now: clock.now });
      const hostA = createManager(storage, 'host-a', 'Alice');

      const lease1 = await hostA.acquire();
      expect(lease1.epoch).toBe(1);
      const putSpy = vi.spyOn(storage, 'putObject');

      // Advance server clock strictly past TTL (>120s) to simulate crash recovery.
      clock.advanceSeconds(LOCK_LEASE_TTL_SECONDS + 1);
      const lease2 = await hostA.acquire();

      expect(lease2.epoch).toBe(2);
      expect(lease2.ownerId).toBe('host-a');
      expect(lease2.state).toBe('hosting');
      expect(lease2.etag).not.toBe(lease1.etag);
      expect((putSpy.mock.calls[0]?.[2] as PutObjectOptions).ifMatch).toBe(lease1.etag);
      expect(hostA.getActiveLease()).toEqual(lease2);

      // Previous epoch lease is now fenced.
      await expect(hostA.verifyFencing(lease1)).rejects.toMatchObject({ code: 'LOCK_LOST' });
    });

    it('performs explicit Force Takeover on an active lock owned by the same ownerId and resets state to hosting', async () => {
      const clock = createClock('2026-06-01T12:00:00.000Z');
      const storage = new InMemoryStorageAdapter({ now: clock.now });
      const hostA = createManager(storage, 'host-a', 'Alice');

      const lease1 = await hostA.acquire();
      const uploading = await hostA.setState(lease1, 'uploading');
      expect(uploading.state).toBe('uploading');

      const putSpy = vi.spyOn(storage, 'putObject');
      clock.advanceSeconds(10);

      const lease2 = await hostA.acquire({ force: true });

      expect(lease2.epoch).toBe(2);
      expect(lease2.ownerId).toBe('host-a');
      expect(lease2.state).toBe('hosting');
      expect((putSpy.mock.calls[0]?.[2] as PutObjectOptions).ifMatch).toBe(uploading.etag);
      expect(hostA.getActiveLease()).toEqual(lease2);

      const remote = await readRemoteLock(storage);
      expect(remote.lock.epoch).toBe(2);
      expect(remote.lock.state).toBe('hosting');
      await expect(hostA.verifyFencing(uploading)).rejects.toMatchObject({ code: 'LOCK_LOST' });
    });

    it('auto-takes over an expired lock using R2 serverDate (not local clock) and increments epoch', async () => {
      // Simulate skewed local clock vs R2 server clock (R2 is in 2030).
      vi.setSystemTime(new Date('2020-01-01T00:00:00.000Z'));
      const clock = createClock('2030-06-01T12:00:00.000Z');
      const storage = new InMemoryStorageAdapter({ now: clock.now });
      const hostA = createManager(storage, 'host-a', 'Alice');
      const hostB = createManager(storage, 'host-b', 'Bob');

      const leaseA = await hostA.acquire();
      const putSpy = vi.spyOn(storage, 'putObject');

      // Advance R2 clock 1 second past expiry while local Date.now() stays in 2020.
      clock.advanceSeconds(LOCK_LEASE_TTL_SECONDS + 1);
      const leaseB = await hostB.acquire();

      expect(leaseB.epoch).toBe(leaseA.epoch + 1);
      expect(leaseB.ownerId).toBe('host-b');
      expect(leaseB.ownerName).toBe('Bob');
      expect(leaseB.state).toBe('hosting');
      expect(leaseB.serverDate.toISOString()).toBe('2030-06-01T12:02:01.000Z');

      const putOptions = putSpy.mock.calls[0]?.[2] as PutObjectOptions;
      expect(putOptions.ifMatch).toBe(leaseA.etag);
    });

    it('performs explicit Force Takeover on an active lock and increments epoch with ifMatch', async () => {
      const clock = createClock('2026-06-01T12:00:00.000Z');
      const storage = new InMemoryStorageAdapter({ now: clock.now });
      const hostA = createManager(storage, 'host-a', 'Alice');
      const hostB = createManager(storage, 'host-b', 'Bob');

      const leaseA = await hostA.acquire();
      const putSpy = vi.spyOn(storage, 'putObject');
      clock.advanceSeconds(10);

      const leaseB = await hostB.acquire({ force: true });

      expect(leaseB.epoch).toBe(2);
      expect(leaseB.ownerId).toBe('host-b');
      expect((putSpy.mock.calls[0]?.[2] as PutObjectOptions).ifMatch).toBe(leaseA.etag);
    });

    it('does not blind-retry when takeover loses race with HTTP 412', async () => {
      const clock = createClock('2026-06-01T12:00:00.000Z');
      const storage = new InMemoryStorageAdapter({ now: clock.now });
      const hostA = createManager(storage, 'host-a', 'Alice');
      const hostB = createManager(storage, 'host-b', 'Bob');
      const hostC = createManager(storage, 'host-c', 'Charlie');

      await hostA.acquire();
      clock.advanceSeconds(LOCK_LEASE_TTL_SECONDS + 5);

      const originalPut = storage.putObject.bind(storage);
      const putSpy = vi
        .spyOn(storage, 'putObject')
        .mockImplementationOnce(async (key, body, options) => {
          // Simulate hostC taking over between hostB's read and write.
          await originalPut(
            key,
            new TextEncoder().encode(
              JSON.stringify({
                schemaVersion: SCHEMA_VERSION,
                worldId: WORLD_ID,
                epoch: 2,
                ownerId: 'host-c',
                ownerName: 'Charlie',
                leaseExpiresAt: '2026-06-01T12:04:05.000Z',
                updatedAt: '2026-06-01T12:02:05.000Z',
                state: 'hosting',
              }),
            ),
            { contentType: 'application/json' },
          );
          return originalPut(key, body, options);
        });

      await expect(hostB.acquire()).rejects.toMatchObject({
        code: 'STORAGE_PRECONDITION_FAILED',
      });
      expect(putSpy).toHaveBeenCalledTimes(1);

      const remote = await readRemoteLock(storage);
      expect(remote.lock.ownerId).toBe('host-c');
      expect(remote.lock.epoch).toBe(2);
      void hostC;
    });
  });

  describe('heartbeat & fencing', () => {
    it('renews leaseExpiresAt using serverDate and ifMatch on lease.etag', async () => {
      const clock = createClock('2026-06-01T12:00:00.000Z');
      const storage = new InMemoryStorageAdapter({ now: clock.now });
      const hostA = createManager(storage, 'host-a', 'Alice');

      const lease1 = await hostA.acquire();
      const putSpy = vi.spyOn(storage, 'putObject');
      clock.advanceSeconds(30);

      const lease2 = await hostA.heartbeat(lease1);

      expect(lease2.epoch).toBe(lease1.epoch);
      expect(lease2.updatedAt).toBe('2026-06-01T12:00:30.000Z');
      expect(lease2.leaseExpiresAt).toBe('2026-06-01T12:02:30.000Z');
      expect(lease2.etag).not.toBe(lease1.etag);
      expect((putSpy.mock.calls[0]?.[2] as PutObjectOptions).ifMatch).toBe(lease1.etag);
    });

    it('fences lease, notifies listeners, and throws LOCK_LOST when another host takes over', async () => {
      const clock = createClock('2026-06-01T12:00:00.000Z');
      const storage = new InMemoryStorageAdapter({ now: clock.now });
      const hostA = createManager(storage, 'host-a', 'Alice');
      const hostB = createManager(storage, 'host-b', 'Bob');

      const leaseA = await hostA.acquire();
      const onLost = vi.fn<(error: WorldPassError, lease: LockLease) => void>();
      hostA.onLockLost(onLost);

      await hostB.acquire({ force: true });

      await expect(hostA.heartbeat(leaseA)).rejects.toMatchObject({ code: 'LOCK_LOST' });
      expect(onLost).toHaveBeenCalledTimes(1);
      expect(onLost.mock.calls[0]?.[0].code).toBe('LOCK_LOST');
      expect(onLost.mock.calls[0]?.[1]).toBe(leaseA);

      // Subsequent calls reject immediately without hitting storage.
      const getSpy = vi.spyOn(storage, 'getObject');
      await expect(hostA.heartbeat(leaseA)).rejects.toMatchObject({ code: 'LOCK_LOST' });
      await expect(hostA.setState(leaseA, 'uploading')).rejects.toMatchObject({
        code: 'LOCK_LOST',
      });
      await expect(hostA.verifyFencing(leaseA)).rejects.toMatchObject({ code: 'LOCK_LOST' });
      expect(getSpy).not.toHaveBeenCalled();
    });

    it('fences lease and throws LOCK_LOST on HTTP 412 during heartbeat', async () => {
      const clock = createClock('2026-06-01T12:00:00.000Z');
      const storage = new InMemoryStorageAdapter({ now: clock.now });
      const hostA = createManager(storage, 'host-a', 'Alice');

      const leaseA = await hostA.acquire();
      const onLost = vi.fn();
      hostA.onLockLost(onLost);

      const originalPut = storage.putObject.bind(storage);
      vi.spyOn(storage, 'putObject').mockImplementationOnce(async () => {
        throw new WorldPassError('STORAGE_PRECONDITION_FAILED', 'Simulated 412');
      });

      await expect(hostA.heartbeat(leaseA)).rejects.toMatchObject({ code: 'LOCK_LOST' });
      expect(onLost).toHaveBeenCalledTimes(1);
      await expect(hostA.heartbeat(leaseA)).rejects.toMatchObject({ code: 'LOCK_LOST' });
      void originalPut;
    });

    it('fences lease and throws LOCK_LOST when lock object was deleted remotely', async () => {
      const clock = createClock('2026-06-01T12:00:00.000Z');
      const storage = new InMemoryStorageAdapter({ now: clock.now });
      const hostA = createManager(storage, 'host-a', 'Alice');

      const leaseA = await hostA.acquire();
      const onLost = vi.fn();
      hostA.onLockLost(onLost);

      await storage.deleteObject(LOCK_KEY);

      await expect(hostA.heartbeat(leaseA)).rejects.toMatchObject({ code: 'LOCK_LOST' });
      expect(onLost).toHaveBeenCalledTimes(1);
    });
  });

  describe('setState & verifyFencing', () => {
    it('updates lock state and refreshes leaseExpiresAt with ifMatch', async () => {
      const clock = createClock('2026-06-01T12:00:00.000Z');
      const storage = new InMemoryStorageAdapter({ now: clock.now });
      const hostA = createManager(storage, 'host-a', 'Alice');

      const lease1 = await hostA.acquire();
      clock.advanceSeconds(15);
      const uploading = await hostA.setState(lease1, 'uploading');

      expect(uploading.state).toBe('uploading');
      expect(uploading.epoch).toBe(lease1.epoch);
      expect(uploading.updatedAt).toBe('2026-06-01T12:00:15.000Z');
      expect(uploading.etag).not.toBe(lease1.etag);

      await expect(hostA.verifyFencing(uploading)).resolves.toBeUndefined();

      // If another writer modifies R2, setState triggers HTTP 412 -> fences and throws LOCK_LOST.
      const hostB = createManager(storage, 'host-b', 'Bob');
      await hostB.acquire({ force: true });
      await expect(hostA.setState(uploading, 'releasing')).rejects.toMatchObject({
        code: 'LOCK_LOST',
      });
      expect(hostA.getActiveLease()).toBeNull();
    });

    it('rejects a manually crafted stale lease on a manager with no active lease via HTTP 412 -> LOCK_LOST', async () => {
      const clock = createClock('2026-06-01T12:00:00.000Z');
      const storage = new InMemoryStorageAdapter({ now: clock.now });
      const hostA1 = createManager(storage, 'host-a', 'Alice');
      const hostA2 = createManager(storage, 'host-a', 'Alice');

      const lease1 = await hostA1.acquire();
      await hostA1.setState(lease1, 'uploading');

      // hostA2 has no activeLease, so it sends lease1.etag directly and R2 catches the 412.
      expect(hostA2.getActiveLease()).toBeNull();
      await expect(hostA2.setState(lease1, 'releasing')).rejects.toMatchObject({
        code: 'LOCK_LOST',
      });
    });

    it('serializes concurrent heartbeat and setState calls without 412 self-fencing', async () => {
      const clock = createClock('2026-06-01T12:00:00.000Z');
      const storage = new InMemoryStorageAdapter({ now: clock.now });
      const hostA = createManager(storage, 'host-a', 'Alice');
      const onLost = vi.fn();
      hostA.onLockLost(onLost);

      const lease = await hostA.acquire();
      clock.advanceSeconds(15);

      const [hbLease, stateLease] = await Promise.all([
        hostA.heartbeat(lease),
        hostA.setState(lease, 'uploading'),
      ]);

      expect(hbLease.epoch).toBe(lease.epoch);
      expect(stateLease.epoch).toBe(lease.epoch);
      expect(stateLease.state).toBe('uploading');
      expect(stateLease.etag).not.toBe(hbLease.etag);
      expect(hostA.getActiveLease()).toEqual(stateLease);
      expect(onLost).not.toHaveBeenCalled();

      const remote = await readRemoteLock(storage);
      expect(remote.lock.state).toBe('uploading');
      expect(remote.etag).toBe(stateLease.etag);
    });

    it('verifyFencing throws LOCK_LOST and notifies listeners when fenced remotely', async () => {
      const clock = createClock();
      const storage = new InMemoryStorageAdapter({ now: clock.now });
      const hostA = createManager(storage, 'host-a', 'Alice');
      const hostB = createManager(storage, 'host-b', 'Bob');

      const leaseA = await hostA.acquire();
      const onLost = vi.fn();
      hostA.onLockLost(onLost);

      await hostB.acquire({ force: true });

      await expect(hostA.verifyFencing(leaseA)).rejects.toMatchObject({ code: 'LOCK_LOST' });
      expect(onLost).toHaveBeenCalledTimes(1);
    });
  });

  describe('release', () => {
    it('conditionally writes state: released preserving monotonic epoch (1 -> 2 on next acquire)', async () => {
      const clock = createClock('2026-06-01T12:00:00.000Z');
      const storage = new InMemoryStorageAdapter({ now: clock.now });
      const hostA = createManager(storage, 'host-a', 'Alice');
      const deleteSpy = vi.spyOn(storage, 'deleteObject');

      const lease1 = await hostA.acquire();
      expect(lease1.epoch).toBe(1);

      const putSpy = vi.spyOn(storage, 'putObject');
      await hostA.release(lease1);

      expect(deleteSpy).not.toHaveBeenCalled();
      expect(putSpy).toHaveBeenCalledTimes(1);
      expect((putSpy.mock.calls[0]?.[2] as PutObjectOptions).ifMatch).toBe(lease1.etag);

      const remoteAfterRelease = await readRemoteLock(storage);
      expect(remoteAfterRelease.lock.state).toBe('released');
      expect(remoteAfterRelease.lock.epoch).toBe(1);
      expect(remoteAfterRelease.lock.leaseExpiresAt).toBe(new Date(0).toISOString());

      await expect(hostA.heartbeat(lease1)).rejects.toMatchObject({ code: 'LOCK_LOST' });

      // Releasing an already-released lock returns cleanly without another write.
      await expect(hostA.release(lease1)).resolves.toBeUndefined();
      expect(putSpy).toHaveBeenCalledTimes(1);

      // A fresh acquire after clean release increments epoch monotonically (1 -> 2).
      const lease2 = await hostA.acquire();
      expect(lease2.epoch).toBe(2);
      expect(lease2.state).toBe('hosting');
      await expect(hostA.verifyFencing(lease2)).resolves.toBeUndefined();
      // The old released lease remains fenced.
      await expect(hostA.verifyFencing(lease1)).rejects.toMatchObject({ code: 'LOCK_LOST' });
    });

    it('never deletes or overwrites a newer host lock on slow racing release', async () => {
      const clock = createClock('2026-06-01T12:00:00.000Z');
      const storage = new InMemoryStorageAdapter({ now: clock.now });
      const hostA = createManager(storage, 'host-a', 'Alice');
      const hostB = createManager(storage, 'host-b', 'Bob');

      const leaseA = await hostA.acquire();

      // Simulate hostB taking over between hostA's getObject and conditional putObject inside release().
      const originalPut = storage.putObject.bind(storage);
      let leaseB: LockLease | null = null;
      vi.spyOn(storage, 'putObject').mockImplementationOnce(async (key, body, options) => {
        leaseB = await hostB.acquire({ force: true });
        return originalPut(key, body, options);
      });

      const deleteSpy = vi.spyOn(storage, 'deleteObject');
      await expect(hostA.release(leaseA)).resolves.toBeUndefined();

      expect(deleteSpy).not.toHaveBeenCalled();
      expect(leaseB).not.toBeNull();

      const remote = await readRemoteLock(storage);
      expect(remote.lock.ownerId).toBe('host-b');
      expect(remote.lock.epoch).toBe(leaseB!.epoch);
      expect(remote.lock.state).toBe('hosting');
      await expect(hostA.heartbeat(leaseA)).rejects.toMatchObject({ code: 'LOCK_LOST' });
    });
  });

  describe('heartbeat scheduler', () => {
    it('tracks updated ETag across ticks and stops automatically on LOCK_LOST', async () => {
      vi.useFakeTimers();
      const clock = createClock('2026-06-01T12:00:00.000Z');
      const storage = new InMemoryStorageAdapter({ now: clock.now });
      const hostA = createManager(storage, 'host-a', 'Alice', {
        heartbeatIntervalMs: 1000,
      });
      const hostB = createManager(storage, 'host-b', 'Bob');

      const onLost = vi.fn();
      const unsubscribe = hostA.onLockLost(onLost);

      const leaseA = await hostA.acquire();
      hostA.startHeartbeat(leaseA);

      // Tick 1
      clock.advanceSeconds(10);
      await vi.advanceTimersByTimeAsync(1000);
      const afterTick1 = await readRemoteLock(storage);
      expect(afterTick1.lock.updatedAt).toBe('2026-06-01T12:00:10.000Z');

      // Tick 2 — must use ETag updated by tick 1.
      clock.advanceSeconds(10);
      await vi.advanceTimersByTimeAsync(1000);
      const afterTick2 = await readRemoteLock(storage);
      expect(afterTick2.lock.updatedAt).toBe('2026-06-01T12:00:20.000Z');
      expect(afterTick2.etag).not.toBe(afterTick1.etag);

      // Force takeover by hostB — next tick must trigger onLockLost and stop timer.
      await hostB.acquire({ force: true });
      await vi.advanceTimersByTimeAsync(1000);
      expect(onLost).toHaveBeenCalledTimes(1);

      // Further ticks do not fire listener again.
      await vi.advanceTimersByTimeAsync(3000);
      expect(onLost).toHaveBeenCalledTimes(1);

      unsubscribe();
      hostA.stopHeartbeat();
    });

    it('stops cleanly when stopHeartbeat is called and respects unsubscribe', async () => {
      vi.useFakeTimers();
      const clock = createClock('2026-06-01T12:00:00.000Z');
      const storage = new InMemoryStorageAdapter({ now: clock.now });
      const hostA = createManager(storage, 'host-a', 'Alice', {
        heartbeatIntervalMs: 500,
      });
      const hostB = createManager(storage, 'host-b', 'Bob');

      const onLost = vi.fn();
      const unsubscribe = hostA.onLockLost(onLost);
      unsubscribe();

      const leaseA = await hostA.acquire();
      hostA.startHeartbeat(leaseA);
      hostA.stopHeartbeat();

      const putSpy = vi.spyOn(storage, 'putObject');
      await vi.advanceTimersByTimeAsync(2000);
      expect(putSpy).not.toHaveBeenCalled();

      await hostB.acquire({ force: true });
      await expect(hostA.verifyFencing(leaseA)).rejects.toMatchObject({ code: 'LOCK_LOST' });
      expect(onLost).not.toHaveBeenCalled();
    });

    it('allows setState with the original lease after startHeartbeat ticks rotate the ETag', async () => {
      vi.useFakeTimers();
      const clock = createClock('2026-06-01T12:00:00.000Z');
      const storage = new InMemoryStorageAdapter({ now: clock.now });
      const hostA = createManager(storage, 'host-a', 'Alice', {
        heartbeatIntervalMs: 30_000,
      });
      const onLost = vi.fn();
      hostA.onLockLost(onLost);

      const originalLease = await hostA.acquire();
      hostA.startHeartbeat(originalLease);

      // Advance 30s so background heartbeat rotates ETag.
      clock.advanceSeconds(30);
      await vi.advanceTimersByTimeAsync(30_000);

      const afterTick = hostA.getActiveLease();
      expect(afterTick).not.toBeNull();
      expect(afterTick?.etag).not.toBe(originalLease.etag);
      expect(afterTick?.updatedAt).toBe('2026-06-01T12:00:30.000Z');

      // Calling setState with the original lease must resolve the latest ETag and succeed.
      clock.advanceSeconds(5);
      const uploadingLease = await hostA.setState(originalLease, 'uploading');

      expect(uploadingLease.state).toBe('uploading');
      expect(uploadingLease.etag).not.toBe(afterTick?.etag);
      expect(hostA.getActiveLease()).toEqual(uploadingLease);
      expect(onLost).not.toHaveBeenCalled();

      const remote = await readRemoteLock(storage);
      expect(remote.lock.state).toBe('uploading');
      expect(remote.etag).toBe(uploadingLease.etag);

      hostA.stopHeartbeat();
    });

    it('waits for an in-flight heartbeat tick before release writes released state and never fires onLockLost', async () => {
      vi.useFakeTimers();
      const clock = createClock('2026-06-01T12:00:00.000Z');
      const storage = new InMemoryStorageAdapter({ now: clock.now });
      const hostA = createManager(storage, 'host-a', 'Alice', {
        heartbeatIntervalMs: 1000,
      });
      const onLost = vi.fn();
      hostA.onLockLost(onLost);

      const lease = await hostA.acquire();
      hostA.startHeartbeat(lease);

      let resolveHeartbeatPut!: () => void;
      const heartbeatPutGate = new Promise<void>((resolve) => {
        resolveHeartbeatPut = resolve;
      });
      let notifyHeartbeatPutStarted!: () => void;
      const heartbeatPutStarted = new Promise<void>((resolve) => {
        notifyHeartbeatPutStarted = resolve;
      });

      const originalPut = storage.putObject.bind(storage);
      const putSpy = vi
        .spyOn(storage, 'putObject')
        .mockImplementationOnce(async (key, body, options) => {
          notifyHeartbeatPutStarted();
          await heartbeatPutGate;
          return originalPut(key, body, options);
        });

      // Trigger the heartbeat tick and wait until putObject is in-flight.
      clock.advanceSeconds(10);
      vi.advanceTimersByTime(1000);
      await heartbeatPutStarted;

      // Call release while the heartbeat putObject is still in-flight.
      const releasePromise = hostA.release(lease);

      // Flush microtasks: release's putObject must NOT run while heartbeat putObject is still pending.
      await Promise.resolve();
      await Promise.resolve();
      expect(putSpy).toHaveBeenCalledTimes(1);

      // Complete the in-flight heartbeat putObject and await release.
      resolveHeartbeatPut();
      await releasePromise;

      expect(putSpy).toHaveBeenCalledTimes(2);
      expect(onLost).not.toHaveBeenCalled();
      expect(hostA.getActiveLease()).toBeNull();
      const remote = await readRemoteLock(storage);
      expect(remote.lock.state).toBe('released');
      expect(remote.lock.epoch).toBe(1);
    });

    it('fences lease via local watchdog when transient storage errors persist past leaseTtlSeconds', async () => {
      vi.useFakeTimers();
      const clock = createClock('2026-06-01T12:00:00.000Z');
      const storage = new InMemoryStorageAdapter({ now: clock.now });
      const hostA = createManager(storage, 'host-a', 'Alice', {
        leaseTtlSeconds: 10,
        heartbeatIntervalMs: 3000,
      });
      const onLost = vi.fn();
      hostA.onLockLost(onLost);

      const lease = await hostA.acquire();
      hostA.startHeartbeat(lease);

      // Simulate prolonged network outage.
      vi.spyOn(storage, 'getObject').mockRejectedValue(
        new WorldPassError('STORAGE_TIMEOUT', 'Network unreachable'),
      );

      // Ticks at 3s, 6s, 9s should NOT fence yet (< 10s TTL).
      await vi.advanceTimersByTimeAsync(9000);
      expect(onLost).not.toHaveBeenCalled();
      expect(hostA.getActiveLease()).not.toBeNull();

      // Tick at 12s exceeds 10s TTL -> local watchdog must fence and notify onLockLost.
      await vi.advanceTimersByTimeAsync(3000);
      expect(onLost).toHaveBeenCalledTimes(1);
      expect(onLost.mock.calls[0]?.[0].code).toBe('LOCK_LOST');
      expect(hostA.getActiveLease()).toBeNull();
    });
  });

  describe('verifyFencing expiration & inspectRemoteLock', () => {
    it('throws LOCK_LOST in verifyFencing when remote lease is expired or released', async () => {
      const clock = createClock('2026-06-01T12:00:00.000Z');
      const storage = new InMemoryStorageAdapter({ now: clock.now });
      const hostA = createManager(storage, 'host-a', 'Alice');
      const onLost = vi.fn();
      hostA.onLockLost(onLost);

      const lease = await hostA.acquire();
      clock.advanceSeconds(LOCK_LEASE_TTL_SECONDS + 1);

      await expect(hostA.verifyFencing(lease)).rejects.toMatchObject({ code: 'LOCK_LOST' });
      expect(onLost).toHaveBeenCalledTimes(1);
      expect(hostA.getActiveLease()).toBeNull();
    });

    it('never resurrects an expired lease in heartbeat() or setState()', async () => {
      const clock = createClock('2026-06-01T12:00:00.000Z');
      const storage = new InMemoryStorageAdapter({ now: clock.now });
      const hostA = createManager(storage, 'host-a', 'Alice', { leaseTtlSeconds: 60 });
      const onLost = vi.fn();
      hostA.onLockLost(onLost);

      const lease1 = await hostA.acquire();
      const putSpy = vi.spyOn(storage, 'putObject');
      clock.advanceSeconds(61);

      await expect(hostA.heartbeat(lease1)).rejects.toMatchObject({ code: 'LOCK_LOST' });
      expect(putSpy).not.toHaveBeenCalled();
      expect(onLost).toHaveBeenCalledTimes(1);
      expect(hostA.getActiveLease()).toBeNull();

      // Test setState() also refuses to resurrect an expired lease.
      const hostB = createManager(storage, 'host-b', 'Bob', { leaseTtlSeconds: 60 });
      const onLostB = vi.fn();
      hostB.onLockLost(onLostB);

      const leaseB = await hostB.acquire();
      putSpy.mockClear();
      clock.advanceSeconds(61);

      await expect(hostB.setState(leaseB, 'uploading')).rejects.toMatchObject({
        code: 'LOCK_LOST',
      });
      expect(putSpy).not.toHaveBeenCalled();
      expect(onLostB).toHaveBeenCalledTimes(1);
      expect(hostB.getActiveLease()).toBeNull();
    });

    it('fences immediately when slow putObject completes at or after leaseExpiresAt', async () => {
      const clock = createClock('2026-06-01T12:00:00.000Z');
      const storage = new InMemoryStorageAdapter({ now: clock.now });
      const hostA = createManager(storage, 'host-a', 'Alice', { leaseTtlSeconds: 30 });
      const onLost = vi.fn();
      hostA.onLockLost(onLost);

      // Slow acquire PUT: clock advances 35s during putObject.
      const originalPut = storage.putObject.bind(storage);
      vi.spyOn(storage, 'putObject').mockImplementationOnce(async (key, body, options) => {
        clock.advanceSeconds(35);
        return originalPut(key, body, options);
      });

      await expect(hostA.acquire()).rejects.toMatchObject({ code: 'LOCK_LOST' });
      expect(hostA.getActiveLease()).toBeNull();
      expect(onLost).toHaveBeenCalledTimes(1);

      // Normal acquire, then slow heartbeat PUT.
      const hostB = createManager(storage, 'host-b', 'Bob', { leaseTtlSeconds: 30 });
      const onLostB = vi.fn();
      hostB.onLockLost(onLostB);
      const leaseB = await hostB.acquire();

      vi.spyOn(storage, 'putObject').mockImplementationOnce(async (key, body, options) => {
        clock.advanceSeconds(31);
        return originalPut(key, body, options);
      });

      await expect(hostB.heartbeat(leaseB)).rejects.toMatchObject({ code: 'LOCK_LOST' });
      expect(hostB.getActiveLease()).toBeNull();
      expect(onLostB).toHaveBeenCalledTimes(1);
    });

    it('uses monotonic deadline watchdog unaffected by backward Date.now() wall-clock jumps', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-06-01T12:00:00.000Z'));
      const clock = createClock('2026-06-01T12:00:00.000Z');
      const storage = new InMemoryStorageAdapter({ now: clock.now });
      const hostA = createManager(storage, 'host-a', 'Alice', {
        leaseTtlSeconds: 10,
        heartbeatIntervalMs: 4000,
      });
      const onLost = vi.fn();
      hostA.onLockLost(onLost);

      const lease = await hostA.acquire();
      hostA.startHeartbeat(lease);

      vi.spyOn(storage, 'getObject').mockRejectedValue(
        new WorldPassError('STORAGE_TIMEOUT', 'Network down'),
      );

      // Jump wall-clock Date.now() backwards by 1 hour while monotonic performance.now() advances.
      const dateNowSpy = vi
        .spyOn(Date, 'now')
        .mockReturnValue(Date.parse('2026-06-01T11:00:00.000Z'));
      try {
        await vi.advanceTimersByTimeAsync(8000);
        expect(onLost).not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(4000);
        expect(onLost).toHaveBeenCalledTimes(1);
        expect(onLost.mock.calls[0]?.[0].code).toBe('LOCK_LOST');
        expect(hostA.getActiveLease()).toBeNull();
      } finally {
        dateNowSpy.mockRestore();
      }
    });

    it('rejects setState(..., "released") at runtime with ValidationError', async () => {
      const clock = createClock('2026-06-01T12:00:00.000Z');
      const storage = new InMemoryStorageAdapter({ now: clock.now });
      const hostA = createManager(storage, 'host-a', 'Alice');
      const lease = await hostA.acquire();

      await expect(hostA.setState(lease, 'released' as never)).rejects.toBeInstanceOf(
        ValidationError,
      );
      expect(hostA.getActiveLease()).toEqual(lease);
    });

    it('fences local activeLease in release() finally block even when storage throws', async () => {
      const clock = createClock('2026-06-01T12:00:00.000Z');
      const storage = new InMemoryStorageAdapter({ now: clock.now });
      const hostA = createManager(storage, 'host-a', 'Alice');
      const lease = await hostA.acquire();

      vi.spyOn(storage, 'getObject').mockRejectedValueOnce(
        new WorldPassError('STORAGE_ERROR', 'Transient network failure'),
      );

      await expect(hostA.release(lease)).rejects.toMatchObject({ code: 'STORAGE_ERROR' });
      expect(hostA.getActiveLease()).toBeNull();
      await expect(hostA.verifyFencing(lease)).rejects.toMatchObject({ code: 'LOCK_LOST' });
    });

    it('inspectRemoteLock returns null when missing or released, and details with expired flag when active', async () => {
      const clock = createClock('2026-06-01T12:00:00.000Z');
      const storage = new InMemoryStorageAdapter({ now: clock.now });
      const hostA = createManager(storage, 'host-a', 'Alice');

      expect(await hostA.inspectRemoteLock()).toBeNull();
      expect(await inspectRemoteLock(storage, WORLD_ID)).toBeNull();

      const lease = await hostA.acquire();
      const active = await hostA.inspectRemoteLock();
      expect(active).not.toBeNull();
      expect(active?.lock.epoch).toBe(1);
      expect(active?.lock.ownerId).toBe('host-a');
      expect(active?.etag).toBe(lease.etag);
      expect(active?.expired).toBe(false);

      clock.advanceSeconds(LOCK_LEASE_TTL_SECONDS + 5);
      const expired = await inspectRemoteLock(storage, WORLD_ID);
      expect(expired?.expired).toBe(true);

      await hostA.release(lease);
      expect(await hostA.inspectRemoteLock()).toBeNull();
    });
  });

  describe('malformed remote lock handling', () => {
    it('throws ValidationError on invalid JSON or schema mismatch', async () => {
      const storage = new InMemoryStorageAdapter();
      const manager = createManager(storage, 'host-a', 'Alice');

      await storage.putObject(LOCK_KEY, new TextEncoder().encode('{not valid json'), {
        contentType: 'application/json',
      });
      await expect(manager.acquire()).rejects.toBeInstanceOf(ValidationError);

      await storage.putObject(
        LOCK_KEY,
        new TextEncoder().encode(JSON.stringify({ schemaVersion: 999 })),
        { contentType: 'application/json' },
      );
      await expect(manager.acquire()).rejects.toBeInstanceOf(ValidationError);
    });
  });

  describe('stale ETag recovery, STORAGE_NOT_FOUND fencing, and onLeaseRenewed', () => {
    it('recovers cleanly in heartbeat() and setState() after a write timeout rotated the remote ETag', async () => {
      const clock = createClock('2026-06-01T12:00:00.000Z');
      const storage = new InMemoryStorageAdapter({ now: clock.now });
      const hostA = createManager(storage, 'host-a', 'Alice');
      const onLost = vi.fn();
      hostA.onLockLost(onLost);

      const lease = await hostA.acquire();

      // Simulate heartbeat PUT succeeding on R2 (rotating ETag) but timing out before client sees response.
      const originalPut = storage.putObject.bind(storage);
      vi.spyOn(storage, 'putObject').mockImplementationOnce(async (key, body, options) => {
        await originalPut(key, body, options);
        throw new WorldPassError('STORAGE_TIMEOUT', 'Response timed out after R2 write');
      });

      clock.advanceSeconds(15);
      await expect(hostA.heartbeat(lease)).rejects.toMatchObject({ code: 'STORAGE_TIMEOUT' });
      expect(onLost).not.toHaveBeenCalled();

      // Local activeLease still has the old ETag, while R2 has the rotated ETag with same (ownerId, epoch).
      const remoteAfterTimeout = await readRemoteLock(storage);
      expect(remoteAfterTimeout.etag).not.toBe(lease.etag);

      // Next heartbeat must use existing.etag from R2 and succeed without self-fencing!
      clock.advanceSeconds(15);
      const recoveredHb = await hostA.heartbeat(lease);
      expect(recoveredHb.epoch).toBe(lease.epoch);
      expect(onLost).not.toHaveBeenCalled();

      // Simulate another write timeout during setState, then verify subsequent setState recovers cleanly.
      vi.spyOn(storage, 'putObject').mockImplementationOnce(async (key, body, options) => {
        await originalPut(key, body, options);
        throw new WorldPassError('STORAGE_TIMEOUT', 'Response timed out during setState');
      });
      clock.advanceSeconds(10);
      await expect(hostA.setState(lease, 'uploading')).rejects.toMatchObject({
        code: 'STORAGE_TIMEOUT',
      });
      expect(onLost).not.toHaveBeenCalled();

      clock.advanceSeconds(5);
      const recoveredState = await hostA.setState(lease, 'releasing');
      expect(recoveredState.state).toBe('releasing');
      expect(recoveredState.epoch).toBe(lease.epoch);
      expect(onLost).not.toHaveBeenCalled();
    });

    it('treats STORAGE_NOT_FOUND on conditional putObject as LOCK_LOST in heartbeat() and setState()', async () => {
      const clock = createClock('2026-06-01T12:00:00.000Z');
      const storage = new InMemoryStorageAdapter({ now: clock.now });

      const hostA = createManager(storage, 'host-a', 'Alice');
      const onLostA = vi.fn();
      hostA.onLockLost(onLostA);
      const leaseA = await hostA.acquire();

      vi.spyOn(storage, 'putObject').mockRejectedValueOnce(
        new WorldPassError('STORAGE_NOT_FOUND', 'Lock vanished before conditional PUT'),
      );
      await expect(hostA.heartbeat(leaseA)).rejects.toMatchObject({ code: 'LOCK_LOST' });
      expect(onLostA).toHaveBeenCalledTimes(1);
      expect(hostA.getActiveLease()).toBeNull();

      const hostB = createManager(storage, 'host-b', 'Bob');
      const onLostB = vi.fn();
      hostB.onLockLost(onLostB);
      const leaseB = await hostB.acquire({ force: true });

      vi.spyOn(storage, 'putObject').mockRejectedValueOnce(
        new WorldPassError('STORAGE_NOT_FOUND', 'Lock vanished during setState PUT'),
      );
      await expect(hostB.setState(leaseB, 'uploading')).rejects.toMatchObject({
        code: 'LOCK_LOST',
      });
      expect(onLostB).toHaveBeenCalledTimes(1);
      expect(hostB.getActiveLease()).toBeNull();
    });

    it('notifies onLeaseRenewed listeners on heartbeat, supports unsubscribe, and isolates errors', async () => {
      const clock = createClock('2026-06-01T12:00:00.000Z');
      const storage = new InMemoryStorageAdapter({ now: clock.now });
      const hostA = createManager(storage, 'host-a', 'Alice');

      const throwingListener = vi.fn(() => {
        throw new Error('listener boom');
      });
      const healthyListener = vi.fn<(lease: LockLease) => void>();
      const unsubThrowing = hostA.onLeaseRenewed(throwingListener);
      const unsubHealthy = hostA.onLeaseRenewed(healthyListener);

      const lease = await hostA.acquire();
      clock.advanceSeconds(30);
      const renewed = await hostA.heartbeat(lease);

      expect(throwingListener).toHaveBeenCalledTimes(1);
      expect(healthyListener).toHaveBeenCalledTimes(1);
      expect(healthyListener).toHaveBeenCalledWith(renewed);

      unsubThrowing();
      unsubHealthy();

      clock.advanceSeconds(30);
      await hostA.heartbeat(lease);
      expect(healthyListener).toHaveBeenCalledTimes(1);
    });
  });
});
