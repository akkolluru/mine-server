/**
 * Snapshot upload, download, pinning, and retention management for WorldPass.
 */

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { MAX_UNPINNED_SNAPSHOTS, SCHEMA_VERSION } from '../../shared/constants';
import { isWorldPassError, ValidationError, WorldPassError } from '../../shared/errors';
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

export interface ListSnapshotsParams {
  readonly adapter: StorageAdapter;
  readonly worldId: string;
}

export interface UpdateSnapshotNoteParams {
  readonly adapter: StorageAdapter;
  readonly worldId: string;
  readonly snapshotId: string;
  readonly note: string | null;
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
  let result: { body: Uint8Array; etag: string; serverDate: Date };
  try {
    result = await adapter.getObject(key);
  } catch (error) {
    if (isWorldPassError(error) && error.code === 'STORAGE_NOT_FOUND') {
      const serverDate = await adapter.getServerTime();
      return { manifest: null, etag: null, serverDate };
    }
    throw error;
  }

  let raw: unknown;
  try {
    raw = decodeJson(result.body);
  } catch (error) {
    throw new ValidationError(`Invalid JSON in snapshot manifest for world "${worldId}"`, {
      cause: error,
    });
  }

  const parsed = SnapshotManifestSchema.safeParse(raw);
  if (!parsed.success) {
    throw new ValidationError(
      `Invalid snapshot manifest schema for world "${worldId}": ${parsed.error.message}`,
      { cause: parsed.error },
    );
  }

  if (parsed.data.worldId !== worldId) {
    throw new ValidationError(
      `Snapshot manifest worldId mismatch: expected "${worldId}", got "${parsed.data.worldId}"`,
    );
  }

  return {
    manifest: parsed.data,
    etag: result.etag,
    serverDate: result.serverDate,
  };
}

interface LoadedMetadata {
  readonly metadata: WorldMetadata | null;
  readonly etag: string | null;
  readonly serverDate: Date;
}

async function readMetadata(adapter: StorageAdapter, worldId: string): Promise<LoadedMetadata> {
  const key = getMetadataKey(worldId);
  let result: { body: Uint8Array; etag: string; serverDate: Date };
  try {
    result = await adapter.getObject(key);
  } catch (error) {
    if (isWorldPassError(error) && error.code === 'STORAGE_NOT_FOUND') {
      const serverDate = await adapter.getServerTime();
      return { metadata: null, etag: null, serverDate };
    }
    throw error;
  }

  let raw: unknown;
  try {
    raw = decodeJson(result.body);
  } catch (error) {
    throw new ValidationError(`Invalid JSON in world metadata for world "${worldId}"`, {
      cause: error,
    });
  }

  const parsed = WorldMetadataSchema.safeParse(raw);
  if (!parsed.success) {
    throw new ValidationError(
      `Invalid world metadata schema for world "${worldId}": ${parsed.error.message}`,
      { cause: parsed.error },
    );
  }

  if (parsed.data.worldId !== worldId) {
    throw new ValidationError(
      `World metadata worldId mismatch: expected "${worldId}", got "${parsed.data.worldId}"`,
    );
  }

  return {
    metadata: parsed.data,
    etag: result.etag,
    serverDate: result.serverDate,
  };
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
    if (existingSnapshots.some((item) => item.snapshotId === entry.snapshotId)) {
      throw new ValidationError(`Snapshot "${entry.snapshotId}" already exists in manifest`);
    }
    const nextManifest = SnapshotManifestSchema.parse({
      schemaVersion: SCHEMA_VERSION,
      worldId,
      snapshots: [...existingSnapshots, entry],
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
  newlyUploadedSnapshotId: string,
  committedManifest: SnapshotManifest,
  lockGuard: SnapshotLockGuard,
  maxUnpinnedSnapshots: number,
  maxCasRetries: number,
): Promise<{ manifest: SnapshotManifest; prunedSnapshotIds: string[]; warnings: string[] }> {
  const manifestKey = getSnapshotManifestKey(worldId);
  const warnings: string[] = [];

  let updatedManifest: SnapshotManifest | null = null;
  let prunedSnapshotIds: string[] = [];

  for (let attempt = 0; attempt <= maxCasRetries; attempt += 1) {
    try {
      await lockGuard.assertHeld();
    } catch (error) {
      warnings.push(
        `Skipped snapshot pruning because lock is no longer held: ${formatErrorMessage(error)}`,
      );
      return { manifest: committedManifest, prunedSnapshotIds: [], warnings };
    }

    let loaded: LoadedManifest;
    try {
      loaded = await readManifest(adapter, worldId);
    } catch (error) {
      warnings.push(`Failed to read manifest during pruning: ${formatErrorMessage(error)}`);
      return { manifest: committedManifest, prunedSnapshotIds: [], warnings };
    }

    if (loaded.manifest === null || loaded.etag === null) {
      warnings.push(`Skipped snapshot pruning: manifest not found for world "${worldId}"`);
      return { manifest: committedManifest, prunedSnapshotIds: [], warnings };
    }

    const unpinned = loaded.manifest.snapshots.filter((entry) => !entry.pinned);
    const excessCount = unpinned.length - maxUnpinnedSnapshots;
    if (excessCount <= 0) {
      return { manifest: loaded.manifest, prunedSnapshotIds: [], warnings };
    }

    const candidates = unpinned
      .filter((entry) => entry.snapshotId !== newlyUploadedSnapshotId)
      .sort(compareEntriesOldestFirst)
      .slice(0, excessCount);

    if (candidates.length === 0) {
      return { manifest: loaded.manifest, prunedSnapshotIds: [], warnings };
    }

    const candidateIds = new Set(candidates.map((entry) => entry.snapshotId));
    const nextManifest = SnapshotManifestSchema.parse({
      schemaVersion: SCHEMA_VERSION,
      worldId,
      snapshots: loaded.manifest.snapshots.filter((entry) => !candidateIds.has(entry.snapshotId)),
      updatedAt: loaded.serverDate.toISOString(),
    });

    try {
      await adapter.putObject(manifestKey, encodeJson(nextManifest), {
        contentType: 'application/json',
        ifMatch: loaded.etag,
      });
      updatedManifest = nextManifest;
      prunedSnapshotIds = candidates.map((entry) => entry.snapshotId);
      break;
    } catch (error) {
      if (
        isWorldPassError(error) &&
        error.code === 'STORAGE_PRECONDITION_FAILED' &&
        attempt < maxCasRetries
      ) {
        continue;
      }
      warnings.push(
        `Failed to commit pruned manifest; skipped deleting ${candidates.length} archive(s): ${formatErrorMessage(error)}`,
      );
      return { manifest: committedManifest, prunedSnapshotIds: [], warnings };
    }
  }

  if (updatedManifest === null || prunedSnapshotIds.length === 0) {
    return { manifest: committedManifest, prunedSnapshotIds: [], warnings };
  }

  for (const snapshotId of prunedSnapshotIds) {
    const archiveKey = getSnapshotArchiveKey(worldId, snapshotId);
    try {
      await adapter.deleteObject(archiveKey);
    } catch (error) {
      warnings.push(
        `Failed to delete pruned snapshot "${snapshotId}": ${formatErrorMessage(error)}`,
      );
    }
  }

  return { manifest: updatedManifest, prunedSnapshotIds, warnings };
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
    const existingManifest = await readManifest(params.adapter, worldId);
    if (existingManifest.manifest?.snapshots.some((item) => item.snapshotId === snapshotId)) {
      throw new ValidationError(`Snapshot "${snapshotId}" already exists in manifest`);
    }
    const archiveKey = getSnapshotArchiveKey(worldId, snapshotId);
    await params.adapter.putObject(archiveKey, archiveBytes, {
      contentType: 'application/gzip',
      ifNoneMatch: '*',
    });

    let manifestCommit: { manifest: SnapshotManifest; entry: SnapshotEntry; etag: string };
    try {
      await params.lockGuard.assertHeld();
      manifestCommit = await commitManifestWithEntry(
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
    } catch (commitError) {
      const isGuaranteedPreCommit =
        isWorldPassError(commitError) &&
        (commitError.code === 'LOCK_LOST' ||
          commitError.code === 'VALIDATION_ERROR' ||
          commitError.code === 'STORAGE_PRECONDITION_FAILED');

      let shouldDeleteOrphan = isGuaranteedPreCommit;
      if (!shouldDeleteOrphan) {
        try {
          const currentManifest = await readManifest(params.adapter, worldId);
          const isCommitted =
            currentManifest.manifest?.snapshots.some((item) => item.snapshotId === snapshotId) ??
            false;
          shouldDeleteOrphan = !isCommitted;
        } catch {
          // Ambiguous manifest state: do not delete archive if we cannot confirm absence.
          shouldDeleteOrphan = false;
        }
      }

      if (shouldDeleteOrphan) {
        try {
          await params.adapter.deleteObject(archiveKey);
        } catch {
          // Best-effort orphan archive cleanup; preserve original commit error.
        }
      }
      throw commitError;
    }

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
      snapshotId,
      manifestCommit.manifest,
      params.lockGuard,
      maxUnpinnedSnapshots,
      maxCasRetries,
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

export async function listSnapshots(params: ListSnapshotsParams): Promise<SnapshotEntry[]> {
  const worldId = assertValidWorldId(params.worldId);
  const loaded = await readManifest(params.adapter, worldId);
  if (loaded.manifest === null) {
    return [];
  }
  return [...loaded.manifest.snapshots].sort((a, b) => compareEntriesOldestFirst(b, a));
}

export async function updateSnapshotNote(
  params: UpdateSnapshotNoteParams,
): Promise<SnapshotManifest> {
  const worldId = assertValidWorldId(params.worldId);
  const snapshotId = assertValidSnapshotId(params.snapshotId);
  if (params.note !== null && params.note.length > 280) {
    throw new ValidationError('Snapshot note must be at most 280 characters');
  }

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
      snapshots: loaded.manifest.snapshots.map((item) => {
        if (item.snapshotId !== snapshotId) {
          return item;
        }
        const nextItem: SnapshotEntry = { ...item };
        if (params.note === null || params.note.length === 0) {
          delete nextItem.note;
          return nextItem;
        }
        return { ...nextItem, note: params.note };
      }),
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

  throw new WorldPassError('STORAGE_PRECONDITION_FAILED', 'Exhausted CAS retries updating note');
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
    if (object.body.byteLength !== entry.sizeBytes) {
      throw new WorldPassError(
        'SNAPSHOT_CHECKSUM_MISMATCH',
        `Snapshot "${snapshotId}" size mismatch: expected ${entry.sizeBytes} bytes, got ${object.body.byteLength} bytes`,
      );
    }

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
