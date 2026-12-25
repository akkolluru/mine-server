import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { isWorldPassError, ValidationError, WorldPassError } from '../../src/shared/errors';
import {
  getMetadataKey,
  getSnapshotArchiveKey,
  getSnapshotManifestKey,
} from '../../src/shared/keys';
import type {
  DeleteObjectResult,
  PutObjectOptions,
  PutObjectResult,
} from '../../src/main/storage/adapter';
import { InMemoryStorageAdapter } from '../../src/main/storage/memory-adapter';
import {
  downloadSnapshot,
  setSnapshotPinned,
  uploadSnapshot,
  type SnapshotLockGuard,
} from '../../src/main/sync/snapshot';

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'worldpass-snapshot-test-'));
  tempDirs.push(dir);
  return dir;
}

async function seedServerDir(dir: string, levelData: string): Promise<void> {
  await mkdir(path.join(dir, 'world'), { recursive: true });
  await writeFile(path.join(dir, 'server.jar'), 'server-jar-v1');
  await writeFile(path.join(dir, 'server.properties'), 'level-name=world\n');
  await writeFile(path.join(dir, 'world', 'level.dat'), levelData);
}

function createLockGuard(epoch = 1, assertFn?: () => Promise<void>): SnapshotLockGuard {
  return {
    epoch,
    async assertHeld() {
      if (assertFn !== undefined) {
        await assertFn();
      }
    },
  };
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('snapshot sync engine', () => {
  it('uploads snapshot, commits manifest & metadata, and prunes only oldest unpinned snapshots', async () => {
    let clockMs = Date.parse('2026-12-23T00:00:00.000Z');
    const adapter = new InMemoryStorageAdapter({ now: () => new Date(clockMs) });
    const serverDir = await makeTempDir();
    await seedServerDir(serverDir, 'v1');

    const lockGuard = createLockGuard(3);

    // Upload snap-01 (pinned) and snap-02..snap-12 (unpinned) => 11 unpinned total
    const first = await uploadSnapshot({
      adapter,
      worldId: 'test-world',
      snapshotId: 'snap-01',
      serverDir,
      createdBy: 'Alice',
      displayName: 'Test World',
      lockGuard,
      pinned: true,
      note: 'Launch day',
    });
    expect(first.entry.pinned).toBe(true);
    expect(first.entry.note).toBe('Launch day');
    expect(first.metadata.latestSnapshotId).toBe('snap-01');
    expect(first.metadata.latestEpoch).toBe(3);

    for (let i = 2; i <= 12; i += 1) {
      clockMs += 60_000;
      const id = `snap-${String(i).padStart(2, '0')}`;
      await seedServerDir(serverDir, `v${i}`);
      const res = await uploadSnapshot({
        adapter,
        worldId: 'test-world',
        snapshotId: id,
        serverDir,
        createdBy: 'Alice',
        lockGuard,
      });

      if (i < 12) {
        expect(res.prunedSnapshotIds).toEqual([]);
      } else {
        // snap-01 is pinned so snap-02 (oldest unpinned) must be pruned
        expect(res.prunedSnapshotIds).toEqual(['snap-02']);
        expect(res.warnings).toEqual([]);
        expect(res.manifest.snapshots.some((s) => s.snapshotId === 'snap-01')).toBe(true);
        expect(res.manifest.snapshots.some((s) => s.snapshotId === 'snap-02')).toBe(false);
        expect(res.manifest.snapshots.length).toBe(11);
      }
    }

    await expect(
      adapter.headObject(getSnapshotArchiveKey('test-world', 'snap-02')),
    ).rejects.toSatisfy(
      (error: unknown) => isWorldPassError(error) && error.code === 'STORAGE_NOT_FOUND',
    );
    await expect(
      adapter.headObject(getSnapshotArchiveKey('test-world', 'snap-01')),
    ).resolves.toBeDefined();
  });

  it('captures pruning delete failures as non-fatal warnings without failing upload', async () => {
    let clockMs = Date.parse('2026-12-23T00:00:00.000Z');
    const base = new InMemoryStorageAdapter({ now: () => new Date(clockMs) });
    const adapter = Object.create(base) as InMemoryStorageAdapter;
    adapter.deleteObject = async (key: string): Promise<DeleteObjectResult> => {
      throw new WorldPassError('STORAGE_ERROR', `Delete failed for ${key}`);
    };

    const serverDir = await makeTempDir();
    await seedServerDir(serverDir, 'v1');
    const lockGuard = createLockGuard(1);

    await uploadSnapshot({
      adapter,
      worldId: 'warn-world',
      snapshotId: 'snap-1',
      serverDir,
      createdBy: 'Alice',
      lockGuard,
      maxUnpinnedSnapshots: 1,
    });

    clockMs += 60_000;
    const result = await uploadSnapshot({
      adapter,
      worldId: 'warn-world',
      snapshotId: 'snap-2',
      serverDir,
      createdBy: 'Alice',
      lockGuard,
      maxUnpinnedSnapshots: 1,
    });

    expect(result.entry.snapshotId).toBe('snap-2');
    expect(result.metadata.latestSnapshotId).toBe('snap-2');
    expect(result.prunedSnapshotIds).toEqual(['snap-1']);
    expect(result.manifest.snapshots.map((s) => s.snapshotId)).toEqual(['snap-2']);
    expect(result.warnings.length).toBe(1);
    expect(result.warnings[0]).toContain('snap-1');
  });

  it('aborts manifest & metadata updates if lock is lost mid-upload', async () => {
    const adapter = new InMemoryStorageAdapter();
    const serverDir = await makeTempDir();
    await seedServerDir(serverDir, 'v1');

    let checks = 0;
    const lockGuard = createLockGuard(2, async () => {
      checks += 1;
      if (checks >= 3) {
        throw new WorldPassError('LOCK_LOST', 'Fenced by newer epoch');
      }
    });

    await expect(
      uploadSnapshot({
        adapter,
        worldId: 'fenced-world',
        snapshotId: 'snap-fenced',
        serverDir,
        createdBy: 'Alice',
        lockGuard,
      }),
    ).rejects.toSatisfy((error: unknown) => isWorldPassError(error) && error.code === 'LOCK_LOST');

    await expect(adapter.headObject(getSnapshotManifestKey('fenced-world'))).rejects.toSatisfy(
      (error: unknown) => isWorldPassError(error) && error.code === 'STORAGE_NOT_FOUND',
    );
  });

  it('pins and unpins snapshots with ifMatch retry without re-uploading archive', async () => {
    const base = new InMemoryStorageAdapter();
    const serverDir = await makeTempDir();
    await seedServerDir(serverDir, 'v1');

    await uploadSnapshot({
      adapter: base,
      worldId: 'pin-world',
      snapshotId: 'snap-1',
      serverDir,
      createdBy: 'Alice',
      lockGuard: createLockGuard(1),
    });

    // Inject one transient precondition failure on manifest putObject
    let injected = false;
    const racingAdapter = Object.create(base) as InMemoryStorageAdapter;
    const origPut = base.putObject.bind(base);
    racingAdapter.putObject = async (
      key: string,
      body: Uint8Array,
      options?: PutObjectOptions,
    ): Promise<PutObjectResult> => {
      if (!injected && key === getSnapshotManifestKey('pin-world')) {
        injected = true;
        throw new WorldPassError('STORAGE_PRECONDITION_FAILED', 'Simulated concurrent edit');
      }
      return await origPut(key, body, options);
    };

    const pinned = await setSnapshotPinned({
      adapter: racingAdapter,
      worldId: 'pin-world',
      snapshotId: 'snap-1',
      pinned: true,
    });
    expect(injected).toBe(true);
    expect(pinned.snapshots[0]?.pinned).toBe(true);

    const unpinned = await setSnapshotPinned({
      adapter: base,
      worldId: 'pin-world',
      snapshotId: 'snap-1',
      pinned: false,
    });
    expect(unpinned.snapshots[0]?.pinned).toBe(false);
  });

  it('rejects corrupted download with SNAPSHOT_CHECKSUM_MISMATCH before touching disk', async () => {
    const adapter = new InMemoryStorageAdapter();
    const sourceDir = await makeTempDir();
    const targetDir = await makeTempDir();
    await seedServerDir(sourceDir, 'cloud-save');
    await mkdir(path.join(targetDir, 'world'), { recursive: true });
    await writeFile(path.join(targetDir, 'world', 'level.dat'), 'local-save');

    await uploadSnapshot({
      adapter,
      worldId: 'dl-world',
      snapshotId: 'snap-1',
      serverDir: sourceDir,
      createdBy: 'Alice',
      lockGuard: createLockGuard(1),
    });

    // Corrupt stored archive bytes
    await adapter.putObject(
      getSnapshotArchiveKey('dl-world', 'snap-1'),
      Buffer.from('corrupted-bytes', 'utf8'),
      { contentType: 'application/gzip' },
    );

    await expect(
      downloadSnapshot({
        adapter,
        worldId: 'dl-world',
        snapshotId: 'snap-1',
        targetServerDir: targetDir,
      }),
    ).rejects.toSatisfy(
      (error: unknown) => isWorldPassError(error) && error.code === 'SNAPSHOT_CHECKSUM_MISMATCH',
    );

    expect(await readFile(path.join(targetDir, 'world', 'level.dat'), 'utf8')).toBe('local-save');
  });

  it('downloads and extracts valid snapshot with backup', async () => {
    const adapter = new InMemoryStorageAdapter();
    const sourceDir = await makeTempDir();
    const targetDir = await makeTempDir();
    await seedServerDir(sourceDir, 'cloud-save');
    await mkdir(path.join(targetDir, 'world'), { recursive: true });
    await writeFile(path.join(targetDir, 'world', 'level.dat'), 'local-save');

    await uploadSnapshot({
      adapter,
      worldId: 'dl-ok',
      snapshotId: 'snap-1',
      serverDir: sourceDir,
      createdBy: 'Alice',
      lockGuard: createLockGuard(1),
    });

    const result = await downloadSnapshot({
      adapter,
      worldId: 'dl-ok',
      snapshotId: 'snap-1',
      targetServerDir: targetDir,
      now: () => new Date('2026-12-23T05:00:00.000Z'),
    });

    expect(result.entry.snapshotId).toBe('snap-1');
    expect(result.backups).toEqual([path.join(targetDir, 'world.bak-2026-12-23T05-00-00-000Z')]);
    expect(await readFile(path.join(targetDir, 'world', 'level.dat'), 'utf8')).toBe('cloud-save');
    expect(
      await readFile(
        path.join(targetDir, 'world.bak-2026-12-23T05-00-00-000Z', 'level.dat'),
        'utf8',
      ),
    ).toBe('local-save');
  });

  it('retries prune manifest CAS on concurrent setSnapshotPinned and preserves newly pinned snapshot', async () => {
    let clockMs = Date.parse('2026-12-23T00:00:00.000Z');
    const base = new InMemoryStorageAdapter({ now: () => new Date(clockMs) });
    const serverDir = await makeTempDir();
    const lockGuard = createLockGuard(1);

    // Seed snap-1, snap-2, snap-3 without pruning
    for (let i = 1; i <= 3; i += 1) {
      clockMs += 60_000;
      await seedServerDir(serverDir, `v${i}`);
      await uploadSnapshot({
        adapter: base,
        worldId: 'race-world',
        snapshotId: `snap-${i}`,
        serverDir,
        createdBy: 'Alice',
        lockGuard,
        maxUnpinnedSnapshots: 10,
      });
    }

    // Intercept the first prune manifest putObject (2nd manifest putObject during snap-4 upload)
    // and concurrently pin snap-1 before forwarding the stale ifMatch putObject.
    const manifestKey = getSnapshotManifestKey('race-world');
    let manifestPutCount = 0;
    let concurrentPinTriggered = false;
    const racingAdapter = Object.create(base) as InMemoryStorageAdapter;
    const origPut = base.putObject.bind(base);
    racingAdapter.putObject = async (
      key: string,
      body: Uint8Array,
      options?: PutObjectOptions,
    ): Promise<PutObjectResult> => {
      if (key === manifestKey) {
        manifestPutCount += 1;
        if (manifestPutCount === 2 && !concurrentPinTriggered) {
          concurrentPinTriggered = true;
          await setSnapshotPinned({
            adapter: base,
            worldId: 'race-world',
            snapshotId: 'snap-1',
            pinned: true,
          });
        }
      }
      return await origPut(key, body, options);
    };

    clockMs += 60_000;
    await seedServerDir(serverDir, 'v4');
    const result = await uploadSnapshot({
      adapter: racingAdapter,
      worldId: 'race-world',
      snapshotId: 'snap-4',
      serverDir,
      createdBy: 'Alice',
      lockGuard,
      maxUnpinnedSnapshots: 2,
    });

    expect(concurrentPinTriggered).toBe(true);
    expect(result.warnings).toEqual([]);
    // snap-1 was concurrently pinned, so snap-2 (next oldest unpinned) must be pruned instead
    expect(result.prunedSnapshotIds).toEqual(['snap-2']);
    expect(result.manifest.snapshots.map((s) => s.snapshotId)).toEqual([
      'snap-1',
      'snap-3',
      'snap-4',
    ]);
    expect(result.manifest.snapshots.find((s) => s.snapshotId === 'snap-1')?.pinned).toBe(true);

    // snap-1 archive must NOT have been deleted; snap-2 archive must be deleted
    await expect(
      base.headObject(getSnapshotArchiveKey('race-world', 'snap-1')),
    ).resolves.toBeDefined();
    await expect(base.headObject(getSnapshotArchiveKey('race-world', 'snap-2'))).rejects.toSatisfy(
      (error: unknown) => isWorldPassError(error) && error.code === 'STORAGE_NOT_FOUND',
    );
  });

  it('aborts pruning without deleting archives when lockGuard throws LOCK_LOST during pruning', async () => {
    let clockMs = Date.parse('2026-12-23T00:00:00.000Z');
    const base = new InMemoryStorageAdapter({ now: () => new Date(clockMs) });
    const serverDir = await makeTempDir();
    await seedServerDir(serverDir, 'v1');

    await uploadSnapshot({
      adapter: base,
      worldId: 'prune-fenced',
      snapshotId: 'snap-1',
      serverDir,
      createdBy: 'Alice',
      lockGuard: createLockGuard(1),
      maxUnpinnedSnapshots: 1,
    });

    let deleteCalls = 0;
    const spyAdapter = Object.create(base) as InMemoryStorageAdapter;
    const origDelete = base.deleteObject.bind(base);
    spyAdapter.deleteObject = async (key: string): Promise<DeleteObjectResult> => {
      deleteCalls += 1;
      return await origDelete(key);
    };

    // assertHeld calls in uploadSnapshot:
    // 1: start, 2: before archive put, 3: before manifest commit, 4: inside manifest commit,
    // 5: inside metadata commit, 6: inside pruneOldUnpinnedSnapshots
    let checks = 0;
    const lockGuard = createLockGuard(1, async () => {
      checks += 1;
      if (checks >= 6) {
        throw new WorldPassError('LOCK_LOST', 'Lock expired before pruning');
      }
    });

    clockMs += 60_000;
    await seedServerDir(serverDir, 'v2');
    const result = await uploadSnapshot({
      adapter: spyAdapter,
      worldId: 'prune-fenced',
      snapshotId: 'snap-2',
      serverDir,
      createdBy: 'Alice',
      lockGuard,
      maxUnpinnedSnapshots: 1,
    });

    expect(result.entry.snapshotId).toBe('snap-2');
    expect(result.metadata.latestSnapshotId).toBe('snap-2');
    expect(result.prunedSnapshotIds).toEqual([]);
    expect(result.warnings.length).toBe(1);
    expect(result.warnings[0]).toContain('Lock expired before pruning');
    expect(deleteCalls).toBe(0);
    expect(result.manifest.snapshots.map((s) => s.snapshotId)).toEqual(['snap-1', 'snap-2']);
    await expect(
      base.headObject(getSnapshotArchiveKey('prune-fenced', 'snap-1')),
    ).resolves.toBeDefined();
  });

  it('rejects duplicate snapshotId with ValidationError without overwriting existing pinned snapshot', async () => {
    const adapter = new InMemoryStorageAdapter();
    const serverDir = await makeTempDir();
    const downloadDir = await makeTempDir();
    await seedServerDir(serverDir, 'original-v1');

    const first = await uploadSnapshot({
      adapter,
      worldId: 'dup-world',
      snapshotId: 'snap-pinned',
      serverDir,
      createdBy: 'Alice',
      lockGuard: createLockGuard(1),
      pinned: true,
      note: 'Original pinned',
    });

    await seedServerDir(serverDir, 'overwrite-attempt-v2');
    await expect(
      uploadSnapshot({
        adapter,
        worldId: 'dup-world',
        snapshotId: 'snap-pinned',
        serverDir,
        createdBy: 'Bob',
        lockGuard: createLockGuard(2),
        pinned: false,
        note: 'Attempted overwrite',
      }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ValidationError &&
        error.code === 'VALIDATION_ERROR' &&
        error.message.includes('snap-pinned'),
    );

    const downloaded = await downloadSnapshot({
      adapter,
      worldId: 'dup-world',
      snapshotId: 'snap-pinned',
      targetServerDir: downloadDir,
    });
    expect(downloaded.entry.pinned).toBe(true);
    expect(downloaded.entry.note).toBe('Original pinned');
    expect(downloaded.entry.sha256).toBe(first.entry.sha256);
    expect(await readFile(path.join(downloadDir, 'world', 'level.dat'), 'utf8')).toBe(
      'original-v1',
    );
  });

  it('uses ifNoneMatch: "*" for archive upload and cleans up orphan archive if manifest commit fails', async () => {
    const base = new InMemoryStorageAdapter();
    const serverDir = await makeTempDir();
    await seedServerDir(serverDir, 'v1');

    const archiveKey = getSnapshotArchiveKey('orphan-world', 'snap-orphan');
    const manifestKey = getSnapshotManifestKey('orphan-world');
    let archivePutOptions: PutObjectOptions | undefined;

    const adapter = Object.create(base) as InMemoryStorageAdapter;
    const origPut = base.putObject.bind(base);
    adapter.putObject = async (
      key: string,
      body: Uint8Array,
      options?: PutObjectOptions,
    ): Promise<PutObjectResult> => {
      if (key === archiveKey) {
        archivePutOptions = options;
      }
      if (key === manifestKey) {
        throw new WorldPassError('STORAGE_ERROR', 'Simulated manifest write failure');
      }
      return origPut(key, body, options);
    };

    await expect(
      uploadSnapshot({
        adapter,
        worldId: 'orphan-world',
        snapshotId: 'snap-orphan',
        serverDir,
        createdBy: 'Alice',
        lockGuard: createLockGuard(1),
      }),
    ).rejects.toMatchObject({ code: 'STORAGE_ERROR' });

    expect(archivePutOptions?.ifNoneMatch).toBe('*');
    // Best-effort cleanup must have removed the orphaned archive.
    await expect(base.headObject(archiveKey)).rejects.toMatchObject({
      code: 'STORAGE_NOT_FOUND',
    });
  });

  it('does NOT delete committed archive when manifest commit throws ambiguous error after server persisted it', async () => {
    const base = new InMemoryStorageAdapter();
    const serverDir = await makeTempDir();
    await seedServerDir(serverDir, 'v1');

    const archiveKey = getSnapshotArchiveKey('ambig-world', 'snap-committed');
    const manifestKey = getSnapshotManifestKey('ambig-world');

    const adapter = Object.create(base) as InMemoryStorageAdapter;
    const origPut = base.putObject.bind(base);
    adapter.putObject = async (
      key: string,
      body: Uint8Array,
      options?: PutObjectOptions,
    ): Promise<PutObjectResult> => {
      if (key === manifestKey) {
        // Persist manifest on server, then simulate ambiguous response timeout.
        await origPut(key, body, options);
        throw new WorldPassError('STORAGE_TIMEOUT', 'Response timed out after commit');
      }
      return origPut(key, body, options);
    };

    await expect(
      uploadSnapshot({
        adapter,
        worldId: 'ambig-world',
        snapshotId: 'snap-committed',
        serverDir,
        createdBy: 'Alice',
        lockGuard: createLockGuard(1),
      }),
    ).rejects.toMatchObject({ code: 'STORAGE_TIMEOUT' });

    // Archive MUST still exist because manifest.json contains snap-committed.
    await expect(base.headObject(archiveKey)).resolves.toBeDefined();
  });

  it('does NOT delete archive when manifest commit throws ambiguous error and re-reading manifest also fails', async () => {
    const base = new InMemoryStorageAdapter();
    const serverDir = await makeTempDir();
    await seedServerDir(serverDir, 'v1');

    const archiveKey = getSnapshotArchiveKey('ambig-fail-world', 'snap-uncertain');
    const manifestKey = getSnapshotManifestKey('ambig-fail-world');

    let manifestCommitAttempted = false;
    const adapter = Object.create(base) as InMemoryStorageAdapter;
    const origPut = base.putObject.bind(base);
    const origGet = base.getObject.bind(base);
    adapter.putObject = async (
      key: string,
      body: Uint8Array,
      options?: PutObjectOptions,
    ): Promise<PutObjectResult> => {
      if (key === manifestKey) {
        manifestCommitAttempted = true;
        throw new WorldPassError('STORAGE_TIMEOUT', 'Network severed during manifest PUT');
      }
      return origPut(key, body, options);
    };
    adapter.getObject = async (key: string) => {
      if (manifestCommitAttempted && key === manifestKey) {
        throw new WorldPassError('STORAGE_TIMEOUT', 'Network still down during re-read');
      }
      return origGet(key);
    };

    await expect(
      uploadSnapshot({
        adapter,
        worldId: 'ambig-fail-world',
        snapshotId: 'snap-uncertain',
        serverDir,
        createdBy: 'Alice',
        lockGuard: createLockGuard(1),
      }),
    ).rejects.toMatchObject({ code: 'STORAGE_TIMEOUT' });

    // Archive MUST NOT be deleted when manifest state is unconfirmable.
    await expect(base.headObject(archiveKey)).resolves.toBeDefined();
  });

  it('rejects downloaded archive whose byteLength does not match manifest sizeBytes before writing to disk', async () => {
    const adapter = new InMemoryStorageAdapter();
    const sourceDir = await makeTempDir();
    const targetDir = await makeTempDir();
    await seedServerDir(sourceDir, 'cloud-save');

    const uploaded = await uploadSnapshot({
      adapter,
      worldId: 'size-world',
      snapshotId: 'snap-size',
      serverDir: sourceDir,
      createdBy: 'Alice',
      lockGuard: createLockGuard(1),
    });

    // Tamper manifest sizeBytes to mismatch the actual archive size while keeping sha256 identical.
    const manifestKey = getSnapshotManifestKey('size-world');
    const tamperedManifest = {
      ...uploaded.manifest,
      snapshots: uploaded.manifest.snapshots.map((entry) => ({
        ...entry,
        sizeBytes: entry.sizeBytes + 100,
      })),
    };
    await adapter.putObject(manifestKey, Buffer.from(JSON.stringify(tamperedManifest), 'utf8'), {
      contentType: 'application/json',
    });

    await expect(
      downloadSnapshot({
        adapter,
        worldId: 'size-world',
        snapshotId: 'snap-size',
        targetServerDir: targetDir,
      }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        isWorldPassError(error) &&
        error.code === 'SNAPSHOT_CHECKSUM_MISMATCH' &&
        error.message.includes('size mismatch'),
    );
  });

  it('wraps malformed JSON, schema mismatch, and worldId mismatch in ValidationError for manifest and metadata', async () => {
    const adapter = new InMemoryStorageAdapter();
    const serverDir = await makeTempDir();
    await seedServerDir(serverDir, 'v1');

    // Malformed manifest JSON
    await adapter.putObject(
      getSnapshotManifestKey('bad-world'),
      Buffer.from('{invalid-json', 'utf8'),
      { contentType: 'application/json' },
    );
    await expect(
      downloadSnapshot({
        adapter,
        worldId: 'bad-world',
        snapshotId: 'snap-1',
        targetServerDir: serverDir,
      }),
    ).rejects.toBeInstanceOf(ValidationError);

    // WorldId mismatch in manifest
    await adapter.putObject(
      getSnapshotManifestKey('bad-world'),
      Buffer.from(
        JSON.stringify({
          schemaVersion: 1,
          worldId: 'other-world',
          snapshots: [],
          updatedAt: '2026-12-23T00:00:00.000Z',
        }),
        'utf8',
      ),
      { contentType: 'application/json' },
    );
    await expect(
      downloadSnapshot({
        adapter,
        worldId: 'bad-world',
        snapshotId: 'snap-1',
        targetServerDir: serverDir,
      }),
    ).rejects.toBeInstanceOf(ValidationError);

    // WorldId mismatch in metadata during upload
    await adapter.putObject(
      getMetadataKey('meta-world'),
      Buffer.from(
        JSON.stringify({
          schemaVersion: 1,
          worldId: 'wrong-world',
          displayName: 'Wrong',
          latestSnapshotId: null,
          latestEpoch: 0,
          driftFingerprint: null,
          updatedAt: '2026-12-23T00:00:00.000Z',
        }),
        'utf8',
      ),
      { contentType: 'application/json' },
    );
    await expect(
      uploadSnapshot({
        adapter,
        worldId: 'meta-world',
        snapshotId: 'snap-1',
        serverDir,
        createdBy: 'Alice',
        lockGuard: createLockGuard(1),
      }),
    ).rejects.toBeInstanceOf(ValidationError);
  });
});
