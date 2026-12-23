/**
 * Shared renderer view types, status badge helpers, and formatting utilities.
 */

import type { IpcHostControllerSnapshot, IpcLockSnapshot } from '../../shared';

export type NavView = 'dashboard' | 'console' | 'snapshots' | 'settings';

export type StatusVariant =
  'idle' | 'hosting' | 'friend' | 'uploading' | 'retry' | 'fenced' | 'busy' | 'error';

export interface StatusBadgeInfo {
  readonly label: string;
  readonly variant: StatusVariant;
}

/**
 * Returns true when an active lock is held by a different client than `clientId`.
 */
export function isFriendHosting(
  snapshot: IpcHostControllerSnapshot,
  clientId: string | null,
): boolean {
  const lock = snapshot.lock;
  if (lock === null) {
    return false;
  }
  if (clientId !== null && lock.ownerId === clientId) {
    return false;
  }
  return snapshot.state === 'idle' || snapshot.state === 'error';
}

/**
 * Returns remaining milliseconds on a lock lease based on R2 server time (`serverDateIso`),
 * adjusted by optional elapsed milliseconds since the snapshot was received.
 */
export function getLeaseRemainingMs(lock: IpcLockSnapshot, elapsedSinceSnapshotMs = 0): number {
  const expiresAtMs = Date.parse(lock.leaseExpiresAt);
  const serverNowMs = Date.parse(lock.serverDateIso);
  if (Number.isNaN(expiresAtMs) || Number.isNaN(serverNowMs)) {
    return 0;
  }
  return Math.max(0, expiresAtMs - (serverNowMs + Math.max(0, elapsedSinceSnapshotMs)));
}

/**
 * Formats a remaining duration in milliseconds as `Mm Ss` or `Ss`, or `Expired` when <= 0.
 */
export function formatLeaseCountdown(remainingMs: number): string {
  if (remainingMs <= 0) {
    return 'Expired';
  }
  const totalSeconds = Math.ceil(remainingMs / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes > 0) {
    return `${minutes}m ${String(seconds).padStart(2, '0')}s`;
  }
  return `${seconds}s`;
}

/**
 * Formats a byte count into a human-readable string (B, KB, MB, GB).
 */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) {
    return '0 B';
  }
  if (bytes < 1024) {
    return `${Math.round(bytes)} B`;
  }
  const units = ['KB', 'MB', 'GB', 'TB'] as const;
  let value = bytes / 1024;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  const unit = units[unitIndex] ?? 'TB';
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${unit}`;
}

/**
 * Maps the current controller snapshot and local clientId to a compact UI status pill.
 */
export function getHostStatusBadge(
  snapshot: IpcHostControllerSnapshot,
  clientId: string | null,
): StatusBadgeInfo {
  if (isFriendHosting(snapshot, clientId)) {
    return { label: 'Friend Hosting', variant: 'friend' };
  }

  switch (snapshot.state) {
    case 'idle':
      return { label: 'Idle', variant: 'idle' };
    case 'checking':
      return { label: 'Checking', variant: 'busy' };
    case 'conflict':
      return { label: 'Conflict', variant: 'retry' };
    case 'downloading':
      return { label: 'Downloading', variant: 'busy' };
    case 'starting':
      return { label: 'Starting', variant: 'busy' };
    case 'hosting':
      return { label: 'Hosting', variant: 'hosting' };
    case 'stopping':
      return { label: 'Stopping', variant: 'busy' };
    case 'uploading':
      return { label: 'Uploading', variant: 'uploading' };
    case 'upload_failed':
      return { label: 'Retry Required', variant: 'retry' };
    case 'fenced':
      return { label: 'Fenced', variant: 'fenced' };
    case 'error':
      return { label: 'Error', variant: 'error' };
  }
}

export const EMPTY_HOST_SNAPSHOT: IpcHostControllerSnapshot = {
  state: 'idle',
  worldId: null,
  lock: null,
  tunnelStatus: 'stopped',
  tunnelAddress: null,
  drift: null,
  conflict: null,
  stopTimedOut: false,
  lastError: null,
  latestMetadata: null,
  serverReady: false,
};
