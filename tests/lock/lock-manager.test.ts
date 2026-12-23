import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  LOCK_INITIAL_EPOCH,
  LOCK_LEASE_TTL_SECONDS,
  SCHEMA_VERSION,
} from '../../src/shared/constants';
import { isWorldPassError, ValidationError, WorldPassError } from '../../src/shared/errors';
import { getLockKey } from '../../src/shared/keys';
import { LockFileSchema } from '../../src/shared/schemas';
import { LockHeldByOtherError, LockManager, type LockLease } from '../../src/main/lock';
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

      // Passing stale lease1 triggers HTTP 412 -> fences and throws LOCK_LOST.
      await expect(hostA.setState(lease1, 'releasing')).rejects.toMatchObject({
        code: 'LOCK_LOST',
      });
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
    it('deletes lock.json when ownerId and epoch match, and allows a clean re-acquire', async () => {
      const clock = createClock('2026-06-01T12:00:00.000Z');
      const storage = new InMemoryStorageAdapter({ now: clock.now });
      const hostA = createManager(storage, 'host-a', 'Alice');

      const lease1 = await hostA.acquire();
      await hostA.release(lease1);

      await expect(storage.getObject(LOCK_KEY)).rejects.toMatchObject({
        code: 'STORAGE_NOT_FOUND',
      });
      await expect(hostA.heartbeat(lease1)).rejects.toMatchObject({ code: 'LOCK_LOST' });

      // Releasing an already-deleted lock returns cleanly.
      await expect(hostA.release(lease1)).resolves.toBeUndefined();

      // A fresh acquire after release works cleanly even though epoch starts at 1 again.
      const lease2 = await hostA.acquire();
      expect(lease2.epoch).toBe(LOCK_INITIAL_EPOCH);
      await expect(hostA.verifyFencing(lease2)).resolves.toBeUndefined();
      // The old released lease remains fenced.
      await expect(hostA.verifyFencing(lease1)).rejects.toMatchObject({ code: 'LOCK_LOST' });
    });

    it('never deletes a newer host lock on release', async () => {
      const clock = createClock('2026-06-01T12:00:00.000Z');
      const storage = new InMemoryStorageAdapter({ now: clock.now });
      const hostA = createManager(storage, 'host-a', 'Alice');
      const hostB = createManager(storage, 'host-b', 'Bob');

      const leaseA = await hostA.acquire();
      const leaseB = await hostB.acquire({ force: true });

      const deleteSpy = vi.spyOn(storage, 'deleteObject');
      await hostA.release(leaseA);

      expect(deleteSpy).not.toHaveBeenCalled();

      const remote = await readRemoteLock(storage);
      expect(remote.lock.ownerId).toBe('host-b');
      expect(remote.lock.epoch).toBe(leaseB.epoch);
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
});
