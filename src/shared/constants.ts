/**
 * Shared constants and defaults for WorldPass.
 */

export const SCHEMA_VERSION = 1;

export const INVITE_CODE_PREFIX = 'WP1.';
export const INVITE_MIN_PASSPHRASE_LENGTH = 8;

export const LOCK_LEASE_TTL_SECONDS = 120;
export const LOCK_HEARTBEAT_INTERVAL_SECONDS = 30;
export const LOCK_INITIAL_EPOCH = 1;

export const MAX_UNPINNED_SNAPSHOTS = 10;
export const DEFAULT_STORAGE_TIMEOUT_MS = 30_000;

export const SCRYPT_PARAMS = {
  N: 16384,
  r: 8,
  p: 1,
  keyLen: 32,
  saltLen: 16,
} as const;

export const AES_GCM_IV_LEN = 12;
export const AES_GCM_TAG_LEN = 16;
