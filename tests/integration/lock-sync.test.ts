import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LockManager, type LockLease } from '../../src/main/lock';
import { InMemoryStorageAdapter } from '../../src/main/storage/memory-adapter';
import {
  compareDrift,
  computeDriftFingerprint,
  downloadSnapshot,
  setSnapshotPinned,
  uploadSnapshot,
  type SnapshotLockGuard,
} from '../../src/main/sync';
import { LOCK_LEASE_TTL_SECONDS } from '../../src/shared/constants';
import { isWorldPassError } from '../../src/shared/errors';
import {
  getLockKey,
  getMetadataKey,
  getSnapshotArchiveKey,
  getSnapshotManifestKey,
} from '../../src/shared/keys';
import {
  LockFileSchema,
  SnapshotManifestSchema,
  WorldMetadataSchema,
} from '../../src/shared/schemas';

const WORLD_ID = 'integration-realm';

const tempDirs: string[] = [];
const activeManagers: LockManager[] = [];

function createClock(startIso = '2026-06-01T12:00:00.000Z') {
  let currentMs = Date.parse(startIso);
  return {
    now: () => new Date(currentMs),
    advanceSeconds: (seconds: number) => {
      currentMs += seconds * 1000;
    },
  };
}

async function makeTempDir(prefix = 'worldpass-e2e-'): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function trackManager(manager: LockManager): LockManager {
  activeManagers.push(manager);
  return manager;
}

function createRealLockGuard(manager: LockManager, lease: LockLease): SnapshotLockGuard {
  return {
    epoch: lease.epoch,
    assertHeld: () => manager.verifyFencing(lease),
  };
}

function decodeJson(bytes: Uint8Array): unknown {
  return JSON.parse(new TextDecoder().decode(bytes));
}

async function expectStorageNotFound(promise: Promise<unknown>): Promise<void> {
  try {
    await promise;
    expect.fail('Expected STORAGE_NOT_FOUND error');
  } catch (error) {
    expect(isWorldPassError(error)).toBe(true);
    if (isWorldPassError(error)) {
      expect(error.code).toBe('STORAGE_NOT_FOUND');
    }
  }
}

afterEach(async () => {
  for (const manager of activeManagers.splice(0)) {
    manager.stopHeartbeat();
  }
  vi.useRealTimers();
  vi.restoreAllMocks();
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('LockManager + Sync end-to-end integration', () => {
  it('completes a 30s+ hosting lifecycle with heartbeat ETag rotation, upload, release, and Host B download', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });

    const clock = createClock('2026-06-01T12:00:00.000Z');
    const storage = new InMemoryStorageAdapter({ now: clock.now });

    const modStoreDir = await makeTempDir('worldpass-mods-');
    const hostAServerDir = await makeTempDir('worldpass-host-a-');
    const hostBServerDir = await makeTempDir('worldpass-host-b-');

    const serverJarContent = 'paper-1.21.4-server-binary';
    const lithiumJarContent = 'lithium-mod-jar-v1';
    const sodiumJarContent = 'sodium-mod-jar-v1';

    // Shared external mod file targeted by a symlink in Host A's mods/
    const externalSodiumPath = path.join(modStoreDir, 'sodium-external.jar');
    await writeFile(externalSodiumPath, sodiumJarContent);

    // Seed Host A server directory (including symlinked mod JAR)
    await mkdir(path.join(hostAServerDir, 'world', 'region'), { recursive: true });
    await mkdir(path.join(hostAServerDir, 'mods'), { recursive: true });
    await writeFile(path.join(hostAServerDir, 'server.jar'), serverJarContent);
    await writeFile(
      path.join(hostAServerDir, 'server.properties'),
      'level-name=world\nserver-port=25565\n',
    );
    await writeFile(path.join(hostAServerDir, 'world', 'level.dat'), 'host-a-world-v1');
    await writeFile(
      path.join(hostAServerDir, 'world', 'region', 'r.0.0.mca'),
      'host-a-region-chunk-data',
    );
    await writeFile(path.join(hostAServerDir, 'mods', 'lithium.jar'), lithiumJarContent);
    await symlink(externalSodiumPath, path.join(hostAServerDir, 'mods', 'sodium.jar'));

    // Seed Host B server directory with a pre-existing local world and matching server/mods
    await mkdir(path.join(hostBServerDir, 'world'), { recursive: true });
    await mkdir(path.join(hostBServerDir, 'mods'), { recursive: true });
    await writeFile(path.join(hostBServerDir, 'server.jar'), serverJarContent);
    await writeFile(
      path.join(hostBServerDir, 'server.properties'),
      'level-name=world\nserver-port=25566\n',
    );
    await writeFile(path.join(hostBServerDir, 'world', 'level.dat'), 'host-b-old-local-world');
    await writeFile(path.join(hostBServerDir, 'mods', 'lithium.jar'), lithiumJarContent);
    await writeFile(path.join(hostBServerDir, 'mods', 'sodium.jar'), sodiumJarContent);

    const hostALock = trackManager(
      new LockManager({
        storage,
        worldId: WORLD_ID,
        ownerId: 'host-a',
        ownerName: 'Alice',
      }),
    );
    const onLockLost = vi.fn();
    hostALock.onLockLost(onLockLost);

    // 1. Host A acquires lock (epoch 1) and starts heartbeat
    const lease = await hostALock.acquire();
    expect(lease.epoch).toBe(1);
    expect(lease.state).toBe('hosting');
    hostALock.startHeartbeat(lease);

    // 2. Advance R2 clock 35s + tick heartbeat interval to rotate ETag in R2
    clock.advanceSeconds(35);
    await vi.advanceTimersByTimeAsync(35_000);

    const refreshedLease = hostALock.getActiveLease();
    expect(refreshedLease).not.toBeNull();
    expect(refreshedLease?.epoch).toBe(1);
    expect(refreshedLease?.etag).not.toBe(lease.etag);

    // 3. Transition state using the ORIGINAL lease object — must not self-fence
    clock.advanceSeconds(2);
    const uploadingLease = await hostALock.setState(lease, 'uploading');
    expect(uploadingLease.state).toBe('uploading');
    expect(uploadingLease.epoch).toBe(1);

    // 4. Compute real drift fingerprint (including symlinked mod JAR) and upload snapshot
    const hostADrift = await computeDriftFingerprint(hostAServerDir);
    expect(hostADrift.mods.map((mod) => mod.filename)).toEqual(['lithium.jar', 'sodium.jar']);

    const uploadResult = await uploadSnapshot({
      adapter: storage,
      worldId: WORLD_ID,
      snapshotId: 'snap-01',
      serverDir: hostAServerDir,
      createdBy: 'Alice',
      displayName: 'Integration Realm',
      lockGuard: createRealLockGuard(hostALock, lease),
      driftFingerprint: hostADrift,
    });

    expect(uploadResult.entry.snapshotId).toBe('snap-01');
    expect(uploadResult.entry.epoch).toBe(1);
    expect(uploadResult.metadata.latestSnapshotId).toBe('snap-01');
    expect(uploadResult.metadata.latestEpoch).toBe(1);
    expect(uploadResult.metadata.driftFingerprint).toEqual(hostADrift);
    expect(uploadResult.warnings).toEqual([]);

    // 5. Transition to releasing and release cleanly using the original lease
    clock.advanceSeconds(2);
    const releasingLease = await hostALock.setState(lease, 'releasing');
    expect(releasingLease.state).toBe('releasing');

    await hostALock.release(lease);
    expect(onLockLost).not.toHaveBeenCalled();
    expect(hostALock.getActiveLease()).toBeNull();
    expect(await hostALock.inspectRemoteLock()).toBeNull();
    const releasedLockObj = await storage.getObject(getLockKey(WORLD_ID));
    const releasedLock = LockFileSchema.parse(decodeJson(releasedLockObj.body));
    expect(releasedLock.state).toBe('released');
    expect(releasedLock.epoch).toBe(1);

    // 6. Host B downloads snapshot into directory with existing local world
    clock.advanceSeconds(5);
    const downloadResult = await downloadSnapshot({
      adapter: storage,
      worldId: WORLD_ID,
      snapshotId: 'snap-01',
      targetServerDir: hostBServerDir,
      backupExisting: true,
      now: clock.now,
    });

    expect(downloadResult.entry.sha256).toBe(uploadResult.entry.sha256);
    expect(downloadResult.backups).toHaveLength(1);
    const backupPath = downloadResult.backups[0];
    expect(backupPath).toBeDefined();
    expect(path.basename(backupPath!)).toMatch(
      /^world\.bak-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z$/,
    );
    expect(await readFile(path.join(backupPath!, 'level.dat'), 'utf8')).toBe(
      'host-b-old-local-world',
    );

    // Verify Host A's world contents were extracted intact
    expect(await readFile(path.join(hostBServerDir, 'world', 'level.dat'), 'utf8')).toBe(
      'host-a-world-v1',
    );
    expect(await readFile(path.join(hostBServerDir, 'world', 'region', 'r.0.0.mca'), 'utf8')).toBe(
      'host-a-region-chunk-data',
    );

    // Verify drift fingerprint matches Host A despite different server.properties port
    const hostBDrift = await computeDriftFingerprint(hostBServerDir);
    expect(uploadResult.metadata.driftFingerprint).not.toBeNull();
    const driftComparison = compareDrift(hostBDrift, uploadResult.metadata.driftFingerprint!);
    expect(driftComparison).toEqual({
      matches: true,
      jarChanged: false,
      addedMods: [],
      removedMods: [],
      changedMods: [],
    });
  });

  it('rejects a fenced upload on split-brain force takeover without corrupting manifest, metadata, or Host B lock', async () => {
    const clock = createClock('2026-06-01T13:00:00.000Z');
    const storage = new InMemoryStorageAdapter({ now: clock.now });

    const hostAServerDir = await makeTempDir('worldpass-split-a-');
    await mkdir(path.join(hostAServerDir, 'world'), { recursive: true });
    await writeFile(path.join(hostAServerDir, 'server.jar'), 'server-jar-v1');
    await writeFile(path.join(hostAServerDir, 'server.properties'), 'level-name=world\n');
    await writeFile(path.join(hostAServerDir, 'world', 'level.dat'), 'host-a-split-world');

    const hostALock = trackManager(
      new LockManager({
        storage,
        worldId: WORLD_ID,
        ownerId: 'host-a',
        ownerName: 'Alice',
      }),
    );
    const hostBLock = trackManager(
      new LockManager({
        storage,
        worldId: WORLD_ID,
        ownerId: 'host-b',
        ownerName: 'Bob',
      }),
    );

    const hostALostSpy = vi.fn();
    hostALock.onLockLost(hostALostSpy);

    const leaseA = await hostALock.acquire();
    expect(leaseA.epoch).toBe(1);

    const archiveKey = getSnapshotArchiveKey(WORLD_ID, 'snap-split');
    const originalPutObject = storage.putObject.bind(storage);
    let leaseB: LockLease | null = null;

    vi.spyOn(storage, 'putObject').mockImplementation(async (key, body, options) => {
      const result = await originalPutObject(key, body, options);
      if (key === archiveKey) {
        clock.advanceSeconds(5);
        leaseB = await hostBLock.acquire({ force: true });
      }
      return result;
    });

    // Host A's upload should fail with LOCK_LOST before committing manifest.json or metadata.json
    try {
      await uploadSnapshot({
        adapter: storage,
        worldId: WORLD_ID,
        snapshotId: 'snap-split',
        serverDir: hostAServerDir,
        createdBy: 'Alice',
        lockGuard: createRealLockGuard(hostALock, leaseA),
      });
      expect.fail('Expected fenced uploadSnapshot to reject with LOCK_LOST');
    } catch (error) {
      expect(isWorldPassError(error)).toBe(true);
      if (isWorldPassError(error)) {
        expect(error.code).toBe('LOCK_LOST');
      }
    }

    expect(leaseB).not.toBeNull();
    expect(leaseB!.epoch).toBe(2);

    // Manifest and metadata must not have been written by fenced Host A
    await expectStorageNotFound(storage.getObject(getSnapshotManifestKey(WORLD_ID)));
    await expectStorageNotFound(storage.getObject(getMetadataKey(WORLD_ID)));

    // Host A's onLockLost listener must have fired
    expect(hostALostSpy).toHaveBeenCalledTimes(1);
    const [lostError, lostLease] = hostALostSpy.mock.calls[0]!;
    expect(isWorldPassError(lostError)).toBe(true);
    expect(lostError.code).toBe('LOCK_LOST');
    expect(lostLease).toBe(leaseA);

    // Host A's subsequent release must NOT delete Host B's epoch 2 lock
    await hostALock.release(leaseA);

    const remoteLockObj = await storage.getObject(getLockKey(WORLD_ID));
    const remoteLock = LockFileSchema.parse(decodeJson(remoteLockObj.body));
    expect(remoteLock.ownerId).toBe('host-b');
    expect(remoteLock.ownerName).toBe('Bob');
    expect(remoteLock.epoch).toBe(2);
    await expect(hostBLock.verifyFencing(leaseB!)).resolves.toBeUndefined();
  });

  it('recovers from same-owner crash after TTL expiry and preserves pinned snapshots across pruning', async () => {
    const clock = createClock('2026-06-01T14:00:00.000Z');
    const storage = new InMemoryStorageAdapter({ now: clock.now });

    const hostAServerDir = await makeTempDir('worldpass-crash-a-');
    await mkdir(path.join(hostAServerDir, 'world'), { recursive: true });
    await writeFile(path.join(hostAServerDir, 'server.jar'), 'server-jar-v1');
    await writeFile(path.join(hostAServerDir, 'server.properties'), 'level-name=world\n');

    const hostABeforeCrash = trackManager(
      new LockManager({
        storage,
        worldId: WORLD_ID,
        ownerId: 'host-a',
        ownerName: 'Alice',
      }),
    );

    // 1. Host A acquires epoch 1 and uploads snap-1 and snap-2
    const lease1 = await hostABeforeCrash.acquire();
    expect(lease1.epoch).toBe(1);

    await writeFile(path.join(hostAServerDir, 'world', 'level.dat'), 'world-state-1');
    await uploadSnapshot({
      adapter: storage,
      worldId: WORLD_ID,
      snapshotId: 'snap-1',
      serverDir: hostAServerDir,
      createdBy: 'Alice',
      displayName: 'Crash Recovery Realm',
      lockGuard: createRealLockGuard(hostABeforeCrash, lease1),
    });

    clock.advanceSeconds(10);
    await writeFile(path.join(hostAServerDir, 'world', 'level.dat'), 'world-state-2');
    await uploadSnapshot({
      adapter: storage,
      worldId: WORLD_ID,
      snapshotId: 'snap-2',
      serverDir: hostAServerDir,
      createdBy: 'Alice',
      lockGuard: createRealLockGuard(hostABeforeCrash, lease1),
    });

    // 2. Pin snap-1, then simulate crash (do not release lease1)
    const pinnedManifest = await setSnapshotPinned({
      adapter: storage,
      worldId: WORLD_ID,
      snapshotId: 'snap-1',
      pinned: true,
    });
    expect(pinnedManifest.snapshots.find((s) => s.snapshotId === 'snap-1')?.pinned).toBe(true);

    // 3. Advance R2 clock past TTL (>120s)
    clock.advanceSeconds(LOCK_LEASE_TTL_SECONDS + 10);

    // 4. Restarted Host A with SAME ownerId acquires lock cleanly at epoch 2
    const hostAAfterCrash = trackManager(
      new LockManager({
        storage,
        worldId: WORLD_ID,
        ownerId: 'host-a',
        ownerName: 'Alice',
      }),
    );

    const lease2 = await hostAAfterCrash.acquire();
    expect(lease2.epoch).toBe(2);
    expect(lease2.state).toBe('hosting');

    // 5. Upload snap-3 with maxUnpinnedSnapshots: 1 -> snap-1 preserved, snap-2 pruned
    clock.advanceSeconds(5);
    await writeFile(path.join(hostAServerDir, 'world', 'level.dat'), 'world-state-3');
    const upload3 = await uploadSnapshot({
      adapter: storage,
      worldId: WORLD_ID,
      snapshotId: 'snap-3',
      serverDir: hostAServerDir,
      createdBy: 'Alice',
      lockGuard: createRealLockGuard(hostAAfterCrash, lease2),
      maxUnpinnedSnapshots: 1,
    });

    expect(upload3.prunedSnapshotIds).toEqual(['snap-2']);
    expect(upload3.warnings).toEqual([]);

    // Verify persisted manifest.json
    const manifestObj = await storage.getObject(getSnapshotManifestKey(WORLD_ID));
    const manifest = SnapshotManifestSchema.parse(decodeJson(manifestObj.body));
    expect(manifest.snapshots.map((s) => s.snapshotId)).toEqual(['snap-1', 'snap-3']);
    expect(manifest.snapshots.find((s) => s.snapshotId === 'snap-1')?.pinned).toBe(true);
    expect(manifest.snapshots.find((s) => s.snapshotId === 'snap-3')?.epoch).toBe(2);

    // Verify storage archives: snap-1 & snap-3 exist, snap-2 is deleted
    await expect(storage.headObject(getSnapshotArchiveKey(WORLD_ID, 'snap-1'))).resolves.toEqual(
      expect.objectContaining({ contentLength: expect.any(Number) }),
    );
    await expectStorageNotFound(storage.headObject(getSnapshotArchiveKey(WORLD_ID, 'snap-2')));
    await expect(storage.headObject(getSnapshotArchiveKey(WORLD_ID, 'snap-3'))).resolves.toEqual(
      expect.objectContaining({ contentLength: expect.any(Number) }),
    );

    // Verify persisted metadata.json
    const metadataObj = await storage.getObject(getMetadataKey(WORLD_ID));
    const metadata = WorldMetadataSchema.parse(decodeJson(metadataObj.body));
    expect(metadata.latestSnapshotId).toBe('snap-3');
    expect(metadata.latestEpoch).toBe(2);
  });
});
