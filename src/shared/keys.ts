/**
 * Slug/ID validation and multi-world R2 object key builders.
 */

import { ValidationError } from './errors';

export const WORLD_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}$/;
export const SNAPSHOT_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,126}$/;

export function isValidWorldId(worldId: string): boolean {
  return WORLD_ID_PATTERN.test(worldId);
}

export function isValidSnapshotId(snapshotId: string): boolean {
  if (snapshotId.includes('/') || snapshotId.includes('\\') || snapshotId.includes('..')) {
    return false;
  }
  return SNAPSHOT_ID_PATTERN.test(snapshotId);
}

export function assertValidWorldId(worldId: string): string {
  if (!isValidWorldId(worldId)) {
    throw new ValidationError(
      `Invalid worldId "${worldId}". Must match ${WORLD_ID_PATTERN.toString()}.`,
    );
  }
  return worldId;
}

export function assertValidSnapshotId(snapshotId: string): string {
  if (!isValidSnapshotId(snapshotId)) {
    throw new ValidationError(
      `Invalid snapshotId "${snapshotId}". Must match ${SNAPSHOT_ID_PATTERN.toString()} and must not contain "/", "\\", or "..".`,
    );
  }
  return snapshotId;
}

export function getWorldPrefix(worldId: string): string {
  const validWorldId = assertValidWorldId(worldId);
  return `worlds/${validWorldId}/`;
}

export function getSnapshotsPrefix(worldId: string): string {
  const validWorldId = assertValidWorldId(worldId);
  return `worlds/${validWorldId}/snapshots/`;
}

export function getLockKey(worldId: string): string {
  const validWorldId = assertValidWorldId(worldId);
  return `worlds/${validWorldId}/lock.json`;
}

export function getMetadataKey(worldId: string): string {
  const validWorldId = assertValidWorldId(worldId);
  return `worlds/${validWorldId}/metadata.json`;
}

export function getSnapshotManifestKey(worldId: string): string {
  const validWorldId = assertValidWorldId(worldId);
  return `worlds/${validWorldId}/snapshots/manifest.json`;
}

export function getSnapshotArchiveKey(worldId: string, snapshotId: string): string {
  const validWorldId = assertValidWorldId(worldId);
  const validSnapshotId = assertValidSnapshotId(snapshotId);
  return `worlds/${validWorldId}/snapshots/${validSnapshotId}.tar.gz`;
}
