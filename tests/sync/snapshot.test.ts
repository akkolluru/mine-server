import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { isWorldPassError, WorldPassError } from '../../src/shared/errors';
import { getSnapshotArchiveKey, getSnapshotManifestKey } from '../../src/shared/keys';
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
    expect(result.prunedSnapshotIds).toEqual([]);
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
});
