/**
 * Snapshot upload, download, pinning, and retention management for WorldPass.
 */

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { MAX_UNPINNED_SNAPSHOTS, SCHEMA_VERSION } from '../../shared/constants';
import { isWorldPassError, WorldPassError } from '../../shared/errors';
import {
  assertValidSnapshotId,
  assertValidWorldId,
  getMetadataKey,
  getSnapshotArchiveKey,
  getSnapshotManifestKey,
} from '../../shared/keys';
import {
  SnapshotManifestSchema,
  WorldMetadataSchema,
  type DriftFingerprint,
  type SnapshotEntry,
  type SnapshotManifest,
  type WorldMetadata,
} from '../../shared/schemas';
import type { StorageAdapter } from '../storage/adapter';
import { createSnapshotArchive, extractSnapshotArchive } from './archive';
import { computeDriftFingerprint, sha256File } from './drift';

const DEFAULT_MAX_CAS_RETRIES = 3;

export interface SnapshotLockGuard {
  readonly epoch: number;
  assertHeld(): Promise<void>;
}

export interface UploadSnapshotParams {
  readonly adapter: StorageAdapter;
  readonly worldId: string;
  readonly snapshotId: string;
  readonly serverDir: string;
  readonly createdBy: string;
  readonly displayName?: string;
  readonly lockGuard: SnapshotLockGuard;
  readonly pinned?: boolean;
  readonly note?: string;
  readonly driftFingerprint?: DriftFingerprint | null;
  readonly maxUnpinnedSnapshots?: number;
  readonly maxCasRetries?: number;
}

export interface UploadSnapshotResult {
  readonly entry: SnapshotEntry;
  readonly manifest: SnapshotManifest;
  readonly metadata: WorldMetadata;
  readonly prunedSnapshotIds: string[];
  readonly warnings: string[];
}

export interface SetSnapshotPinnedParams {
  readonly adapter: StorageAdapter;
  readonly worldId: string;
  readonly snapshotId: string;
  readonly pinned: boolean;
  readonly maxCasRetries?: number;
}

export interface DownloadSnapshotParams {
  readonly adapter: StorageAdapter;
  readonly worldId: string;
  readonly snapshotId: string;
  readonly targetServerDir: string;
  readonly backupExisting?: boolean;
  readonly now?: () => Date;
}

export interface DownloadSnapshotResult {
  readonly entry: SnapshotEntry;
  readonly backups: string[];
}

function decodeJson(bytes: Uint8Array): unknown {
  return JSON.parse(Buffer.from(bytes).toString('utf8'));
}

function encodeJson(value: unknown): Uint8Array {
  return Buffer.from(JSON.stringify(value, null, 2), 'utf8');
}

function formatErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

function compareEntriesOldestFirst(a: SnapshotEntry, b: SnapshotEntry): number {
  const timeDiff = Date.parse(a.createdAt) - Date.parse(b.createdAt);
  if (timeDiff !== 0 && !Number.isNaN(timeDiff)) {
    return timeDiff;
  }
  if (a.epoch !== b.epoch) {
    return a.epoch - b.epoch;
  }
  if (a.snapshotId < b.snapshotId) return -1;
  if (a.snapshotId > b.snapshotId) return 1;
  return 0;
}

interface LoadedManifest {
  readonly manifest: SnapshotManifest | null;
  readonly etag: string | null;
  readonly serverDate: Date;
}

async function readManifest(adapter: StorageAdapter, worldId: string): Promise<LoadedManifest> {
  const key = getSnapshotManifestKey(worldId);
  try {
    const result = await adapter.getObject(key);
    const parsed = SnapshotManifestSchema.parse(decodeJson(result.body));
    return {
      manifest: parsed,
      etag: result.etag,
      serverDate: result.serverDate,
    };
  } catch (error) {
    if (isWorldPassError(error) && error.code === 'STORAGE_NOT_FOUND') {
      const serverDate = await adapter.getServerTime();
      return { manifest: null, etag: null, serverDate };
    }
    throw error;
  }
}

interface LoadedMetadata {
  readonly metadata: WorldMetadata | null;
  readonly etag: string | null;
  readonly serverDate: Date;
}

async function readMetadata(adapter: StorageAdapter, worldId: string): Promise<LoadedMetadata> {
  const key = getMetadataKey(worldId);
  try {
    const result = await adapter.getObject(key);
    const parsed = WorldMetadataSchema.parse(decodeJson(result.body));
    return {
      metadata: parsed,
      etag: result.etag,
      serverDate: result.serverDate,
    };
  } catch (error) {
    if (isWorldPassError(error) && error.code === 'STORAGE_NOT_FOUND') {
      const serverDate = await adapter.getServerTime();
      return { metadata: null, etag: null, serverDate };
    }
    throw error;
  }
}

async function commitManifestWithEntry(
  adapter: StorageAdapter,
  worldId: string,
  entryFactory: (serverDate: Date) => SnapshotEntry,
  lockGuard: SnapshotLockGuard,
  maxCasRetries: number,
): Promise<{ manifest: SnapshotManifest; entry: SnapshotEntry; etag: string }> {
  const manifestKey = getSnapshotManifestKey(worldId);

  for (let attempt = 0; attempt <= maxCasRetries; attempt += 1) {
    await lockGuard.assertHeld();
    const loaded = await readManifest(adapter, worldId);
    const entry = entryFactory(loaded.serverDate);
    const existingSnapshots = loaded.manifest?.snapshots ?? [];
    const filtered = existingSnapshots.filter((item) => item.snapshotId !== entry.snapshotId);
    const nextManifest = SnapshotManifestSchema.parse({
      schemaVersion: SCHEMA_VERSION,
      worldId,
      snapshots: [...filtered, entry],
      updatedAt: loaded.serverDate.toISOString(),
    });

    try {
      const putResult = await adapter.putObject(manifestKey, encodeJson(nextManifest), {
        contentType: 'application/json',
        ...(loaded.etag !== null ? { ifMatch: loaded.etag } : { ifNoneMatch: '*' }),
      });
      return { manifest: nextManifest, entry, etag: putResult.etag };
    } catch (error) {
      if (
        isWorldPassError(error) &&
        error.code === 'STORAGE_PRECONDITION_FAILED' &&
        attempt < maxCasRetries
      ) {
        continue;
      }
      throw error;
    }
  }

  throw new WorldPassError(
    'STORAGE_PRECONDITION_FAILED',
    'Exhausted CAS retries updating manifest',
  );
}

async function commitMetadata(
  adapter: StorageAdapter,
  worldId: string,
  snapshotId: string,
  epoch: number,
  driftFingerprint: DriftFingerprint | null,
  displayName: string | undefined,
  lockGuard: SnapshotLockGuard,
  maxCasRetries: number,
): Promise<WorldMetadata> {
  const metadataKey = getMetadataKey(worldId);

  for (let attempt = 0; attempt <= maxCasRetries; attempt += 1) {
    await lockGuard.assertHeld();
    const loaded = await readMetadata(adapter, worldId);
    const nextMetadata = WorldMetadataSchema.parse({
      schemaVersion: SCHEMA_VERSION,
      worldId,
      displayName: displayName ?? loaded.metadata?.displayName ?? worldId,
      latestSnapshotId: snapshotId,
      latestEpoch: epoch,
      driftFingerprint,
      updatedAt: loaded.serverDate.toISOString(),
    });

    try {
      await adapter.putObject(metadataKey, encodeJson(nextMetadata), {
        contentType: 'application/json',
        ...(loaded.etag !== null ? { ifMatch: loaded.etag } : { ifNoneMatch: '*' }),
      });
      return nextMetadata;
    } catch (error) {
      if (
        isWorldPassError(error) &&
        error.code === 'STORAGE_PRECONDITION_FAILED' &&
        attempt < maxCasRetries
      ) {
        continue;
      }
      throw error;
    }
  }

  throw new WorldPassError(
    'STORAGE_PRECONDITION_FAILED',
    'Exhausted CAS retries updating metadata',
  );
}

async function pruneOldUnpinnedSnapshots(
  adapter: StorageAdapter,
  worldId: string,
  committedManifest: SnapshotManifest,
  committedManifestEtag: string,
  maxUnpinnedSnapshots: number,
): Promise<{ manifest: SnapshotManifest; prunedSnapshotIds: string[]; warnings: string[] }> {
  const unpinned = committedManifest.snapshots
    .filter((entry) => !entry.pinned)
    .sort(compareEntriesOldestFirst);

  const excessCount = unpinned.length - maxUnpinnedSnapshots;
  if (excessCount <= 0) {
    return { manifest: committedManifest, prunedSnapshotIds: [], warnings: [] };
  }

  const candidates = unpinned.slice(0, excessCount);
  const prunedSnapshotIds: string[] = [];
  const warnings: string[] = [];

  for (const candidate of candidates) {
    const archiveKey = getSnapshotArchiveKey(worldId, candidate.snapshotId);
    try {
      await adapter.deleteObject(archiveKey);
      prunedSnapshotIds.push(candidate.snapshotId);
    } catch (error) {
      warnings.push(
        `Failed to delete pruned snapshot "${candidate.snapshotId}": ${formatErrorMessage(error)}`,
      );
    }
  }

  if (prunedSnapshotIds.length === 0) {
    return { manifest: committedManifest, prunedSnapshotIds, warnings };
  }

  const prunedSet = new Set(prunedSnapshotIds);
  try {
    const serverDate = await adapter.getServerTime();
    const updatedManifest = SnapshotManifestSchema.parse({
      schemaVersion: SCHEMA_VERSION,
      worldId,
      snapshots: committedManifest.snapshots.filter((entry) => !prunedSet.has(entry.snapshotId)),
      updatedAt: serverDate.toISOString(),
    });
    await adapter.putObject(getSnapshotManifestKey(worldId), encodeJson(updatedManifest), {
      contentType: 'application/json',
      ifMatch: committedManifestEtag,
    });
    return { manifest: updatedManifest, prunedSnapshotIds, warnings };
  } catch (error) {
    warnings.push(
      `Deleted ${prunedSnapshotIds.length} pruned snapshot(s) but failed to update manifest: ${formatErrorMessage(error)}`,
    );
    return { manifest: committedManifest, prunedSnapshotIds, warnings };
  }
}

export async function uploadSnapshot(params: UploadSnapshotParams): Promise<UploadSnapshotResult> {
  const worldId = assertValidWorldId(params.worldId);
  const snapshotId = assertValidSnapshotId(params.snapshotId);
  const maxUnpinnedSnapshots = params.maxUnpinnedSnapshots ?? MAX_UNPINNED_SNAPSHOTS;
  const maxCasRetries = params.maxCasRetries ?? DEFAULT_MAX_CAS_RETRIES;

  await params.lockGuard.assertHeld();

  const resolvedDrift =
    params.driftFingerprint !== undefined
      ? params.driftFingerprint
      : await computeDriftFingerprint(params.serverDir);

  const tempDir = await mkdtemp(path.join(tmpdir(), 'worldpass-upload-'));
  const tempArchivePath = path.join(tempDir, `${snapshotId}.tar.gz`);

  try {
    const archiveInfo = await createSnapshotArchive(params.serverDir, tempArchivePath);
    const archiveBytes = await readFile(tempArchivePath);

    await params.lockGuard.assertHeld();
    await params.adapter.putObject(getSnapshotArchiveKey(worldId, snapshotId), archiveBytes, {
      contentType: 'application/gzip',
    });

    await params.lockGuard.assertHeld();
    const manifestCommit = await commitManifestWithEntry(
      params.adapter,
      worldId,
      (serverDate) => ({
        snapshotId,
        epoch: params.lockGuard.epoch,
        createdAt: serverDate.toISOString(),
        createdBy: params.createdBy,
        sizeBytes: archiveInfo.sizeBytes,
        sha256: archiveInfo.sha256,
        pinned: params.pinned ?? false,
        driftFingerprint: resolvedDrift,
        ...(params.note !== undefined ? { note: params.note } : {}),
      }),
      params.lockGuard,
      maxCasRetries,
    );

    const metadata = await commitMetadata(
      params.adapter,
      worldId,
      snapshotId,
      params.lockGuard.epoch,
      resolvedDrift,
      params.displayName,
      params.lockGuard,
      maxCasRetries,
    );

    const pruneResult = await pruneOldUnpinnedSnapshots(
      params.adapter,
      worldId,
      manifestCommit.manifest,
      manifestCommit.etag,
      maxUnpinnedSnapshots,
    );

    return {
      entry: manifestCommit.entry,
      manifest: pruneResult.manifest,
      metadata,
      prunedSnapshotIds: pruneResult.prunedSnapshotIds,
      warnings: pruneResult.warnings,
    };
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

export async function setSnapshotPinned(
  params: SetSnapshotPinnedParams,
): Promise<SnapshotManifest> {
  const worldId = assertValidWorldId(params.worldId);
  const snapshotId = assertValidSnapshotId(params.snapshotId);
  const maxCasRetries = params.maxCasRetries ?? DEFAULT_MAX_CAS_RETRIES;
  const manifestKey = getSnapshotManifestKey(worldId);

  for (let attempt = 0; attempt <= maxCasRetries; attempt += 1) {
    const loaded = await readManifest(params.adapter, worldId);
    if (loaded.manifest === null || loaded.etag === null) {
      throw new WorldPassError(
        'STORAGE_NOT_FOUND',
        `Snapshot manifest not found for world "${worldId}"`,
      );
    }

    const exists = loaded.manifest.snapshots.some((item) => item.snapshotId === snapshotId);
    if (!exists) {
      throw new WorldPassError(
        'STORAGE_NOT_FOUND',
        `Snapshot "${snapshotId}" not found in manifest for world "${worldId}"`,
      );
    }

    const nextManifest = SnapshotManifestSchema.parse({
      schemaVersion: SCHEMA_VERSION,
      worldId,
      snapshots: loaded.manifest.snapshots.map((item) =>
        item.snapshotId === snapshotId ? { ...item, pinned: params.pinned } : item,
      ),
      updatedAt: loaded.serverDate.toISOString(),
    });

    try {
      await params.adapter.putObject(manifestKey, encodeJson(nextManifest), {
        contentType: 'application/json',
        ifMatch: loaded.etag,
      });
      return nextManifest;
    } catch (error) {
      if (
        isWorldPassError(error) &&
        error.code === 'STORAGE_PRECONDITION_FAILED' &&
        attempt < maxCasRetries
      ) {
        continue;
      }
      throw error;
    }
  }

  throw new WorldPassError('STORAGE_PRECONDITION_FAILED', 'Exhausted CAS retries updating pin');
}

export async function downloadSnapshot(
  params: DownloadSnapshotParams,
): Promise<DownloadSnapshotResult> {
  const worldId = assertValidWorldId(params.worldId);
  const snapshotId = assertValidSnapshotId(params.snapshotId);

  const loaded = await readManifest(params.adapter, worldId);
  if (loaded.manifest === null) {
    throw new WorldPassError(
      'STORAGE_NOT_FOUND',
      `Snapshot manifest not found for world "${worldId}"`,
    );
  }

  const entry = loaded.manifest.snapshots.find((item) => item.snapshotId === snapshotId);
  if (entry === undefined) {
    throw new WorldPassError(
      'STORAGE_NOT_FOUND',
      `Snapshot "${snapshotId}" not found in manifest for world "${worldId}"`,
    );
  }

  const tempDir = await mkdtemp(path.join(tmpdir(), 'worldpass-download-'));
  const tempArchivePath = path.join(tempDir, `${snapshotId}.tar.gz`);

  try {
    const object = await params.adapter.getObject(getSnapshotArchiveKey(worldId, snapshotId));
    await writeFile(tempArchivePath, object.body);

    const actualSha256 = await sha256File(tempArchivePath);
    if (actualSha256 !== entry.sha256) {
      await rm(tempArchivePath, { force: true });
      throw new WorldPassError(
        'SNAPSHOT_CHECKSUM_MISMATCH',
        `Snapshot "${snapshotId}" SHA-256 mismatch: expected ${entry.sha256}, got ${actualSha256}`,
      );
    }

    const extractResult = await extractSnapshotArchive(tempArchivePath, params.targetServerDir, {
      backupExisting: params.backupExisting ?? true,
      ...(params.now !== undefined ? { now: params.now } : {}),
    });

    return {
      entry,
      backups: extractResult.backups,
    };
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}
