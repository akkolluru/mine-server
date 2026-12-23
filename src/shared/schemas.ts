/**
 * Shared Zod schemas and inferred TypeScript types for WorldPass.
 */

import { z } from 'zod';
import {
  AES_GCM_IV_LEN,
  AES_GCM_TAG_LEN,
  LOCK_INITIAL_EPOCH,
  SCHEMA_VERSION,
  SCRYPT_BOUNDS,
} from './constants';
import { isValidSnapshotId, WORLD_ID_PATTERN } from './keys';

const SHA256_HEX_PATTERN = /^[a-f0-9]{64}$/;
const BASE64_PATTERN = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const R2_ACCOUNT_ID_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
const R2_BUCKET_PATTERN = /^[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])$/;
const CONTROL_PATH_CHARS_PATTERN = /[\0\r\n]/;
const WINDOWS_DRIVE_ABS_PATTERN = /^[a-zA-Z]:[\\/]/;
const WINDOWS_UNC_PREFIX_PATTERN = /^\\\\[^\\/]+\\[^\\/]+/;
const MAX_LOCAL_PATH_LENGTH = 4096;
const MAX_HEAP_MB = 131072;

function hasAsciiControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function isAbsoluteNonRootPath(value: string): boolean {
  let rest: string;

  if (WINDOWS_DRIVE_ABS_PATTERN.test(value)) {
    rest = value.slice(2);
  } else if (value.startsWith('\\\\')) {
    const match = WINDOWS_UNC_PREFIX_PATTERN.exec(value);
    if (match === null) {
      return false;
    }
    rest = value.slice(match[0].length);
    if (rest.length === 0 || (rest[0] !== '\\' && rest[0] !== '/')) {
      return false;
    }
  } else if (value.startsWith('/')) {
    rest = value.slice(1);
  } else {
    return false;
  }

  const resolvedSegments: string[] = [];
  for (const segment of rest.split(/[\\/]+/)) {
    if (segment === '..') {
      return false;
    }
    if (segment.length === 0 || segment === '.') {
      continue;
    }
    resolvedSegments.push(segment);
  }

  return resolvedSegments.length > 0;
}

function decodeBase64ByteLength(value: string): number | null {
  if (value.length === 0 || !BASE64_PATTERN.test(value)) {
    return null;
  }
  const padding = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0;
  return (value.length / 4) * 3 - padding;
}

function isPowerOfTwo(value: number): boolean {
  if (!Number.isInteger(value) || value <= 1) {
    return false;
  }
  let current = value;
  while (current % 2 === 0) {
    current /= 2;
  }
  return current === 1;
}

function isStrictlySortedPosix(entries: ReadonlyArray<{ filename: string }>): boolean {
  for (let i = 1; i < entries.length; i += 1) {
    const prev = entries[i - 1];
    const curr = entries[i];
    if (prev !== undefined && curr !== undefined && prev.filename >= curr.filename) {
      return false;
    }
  }
  return true;
}

function createBase64BytesSchema(expectedLength: number) {
  return z
    .string()
    .refine(
      (value) => decodeBase64ByteLength(value) === expectedLength,
      `Must be valid base64 decoding to exactly ${expectedLength} bytes`,
    );
}

const Base64StringSchema = z
  .string()
  .refine(
    (value) => decodeBase64ByteLength(value) !== null,
    'Must be a valid non-empty base64 string',
  );

const InviteKdfSaltSchema = z.string().refine((value) => {
  const len = decodeBase64ByteLength(value);
  return len !== null && len >= SCRYPT_BOUNDS.minSaltLen && len <= SCRYPT_BOUNDS.maxSaltLen;
}, `Must be valid base64 decoding to between ${SCRYPT_BOUNDS.minSaltLen} and ${SCRYPT_BOUNDS.maxSaltLen} bytes`);

const SafePathStringSchema = z
  .string()
  .refine(
    (value) => !CONTROL_PATH_CHARS_PATTERN.test(value),
    'Path must not contain NUL or newline characters',
  )
  .pipe(z.string().trim().min(1).max(MAX_LOCAL_PATH_LENGTH));

export const SafeAbsoluteNonRootPathSchema = SafePathStringSchema.refine(
  isAbsoluteNonRootPath,
  'Path must be an absolute non-root directory path',
);

export const SafePlayitSecretKeySchema = z
  .string()
  .refine(
    (value) => !hasAsciiControlChars(value),
    'playitSecretKey must not contain control characters',
  )
  .pipe(
    z
      .string()
      .trim()
      .min(1)
      .max(512)
      .refine((value) => !/\s/.test(value), 'playitSecretKey must not contain whitespace')
      .refine((value) => !value.startsWith('-'), 'playitSecretKey must not start with "-"'),
  );

// ---------------------------------------------------------------------------
// 4.1 Primitives
// ---------------------------------------------------------------------------

export const WorldIdSchema = z.string().regex(WORLD_ID_PATTERN, 'Invalid worldId slug format');

export const R2AccountIdSchema = z
  .string()
  .regex(
    R2_ACCOUNT_ID_PATTERN,
    'Invalid R2 accountId: must be a single alphanumeric/hyphen DNS label (1-63 chars)',
  );

export const R2BucketSchema = z
  .string()
  .regex(
    R2_BUCKET_PATTERN,
    'Invalid R2 bucket: must be 3-63 lowercase alphanumeric characters or hyphens',
  );

export const SnapshotIdSchema = z
  .string()
  .refine(
    isValidSnapshotId,
    'Invalid snapshotId: must match /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,126}$/ and must not contain "/", "\\", or ".."',
  );

export const Sha256HexSchema = z
  .string()
  .regex(SHA256_HEX_PATTERN, 'Must be a lowercase 64-character SHA-256 hex digest');

export const IsoTimestampSchema = z.iso.datetime({ offset: true });

export const EpochSchema = z.number().int().min(LOCK_INITIAL_EPOCH);

// ---------------------------------------------------------------------------
// 4.2 Drift Fingerprint
// ---------------------------------------------------------------------------

export const DriftModEntrySchema = z.object({
  filename: z.string().min(1),
  sha256: Sha256HexSchema,
});

export const DriftFingerprintSchema = z.object({
  serverJarSha256: Sha256HexSchema,
  mods: z
    .array(DriftModEntrySchema)
    .refine(
      isStrictlySortedPosix,
      'mods must be unique and sorted in deterministic POSIX lexicographical order by filename',
    ),
});

// ---------------------------------------------------------------------------
// 4.3 Distributed Lock
// ---------------------------------------------------------------------------

export const LockStateSchema = z.enum(['hosting', 'uploading', 'releasing', 'released']);

export const LockFileSchema = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  worldId: WorldIdSchema,
  epoch: EpochSchema,
  ownerId: z.string().min(1),
  ownerName: z.string().min(1),
  leaseExpiresAt: IsoTimestampSchema,
  updatedAt: IsoTimestampSchema,
  state: LockStateSchema,
});

// ---------------------------------------------------------------------------
// 4.4 World Metadata
// ---------------------------------------------------------------------------

export const WorldMetadataSchema = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  worldId: WorldIdSchema,
  displayName: z.string().min(1),
  latestSnapshotId: SnapshotIdSchema.nullable(),
  latestEpoch: z.number().int().min(0),
  driftFingerprint: DriftFingerprintSchema.nullable(),
  updatedAt: IsoTimestampSchema,
});

// ---------------------------------------------------------------------------
// 4.5 Snapshot Manifest
// ---------------------------------------------------------------------------

export const SnapshotEntrySchema = z.object({
  snapshotId: SnapshotIdSchema,
  epoch: EpochSchema,
  createdAt: IsoTimestampSchema,
  createdBy: z.string().min(1),
  sizeBytes: z.number().int().min(0),
  sha256: Sha256HexSchema,
  pinned: z.boolean(),
  note: z.string().max(280).optional(),
  driftFingerprint: DriftFingerprintSchema.nullable(),
});

export const SnapshotManifestSchema = z
  .object({
    schemaVersion: z.literal(SCHEMA_VERSION),
    worldId: WorldIdSchema,
    snapshots: z.array(SnapshotEntrySchema),
    updatedAt: IsoTimestampSchema,
  })
  .refine(
    (manifest) => {
      const seen = new Set<string>();
      for (const entry of manifest.snapshots) {
        if (seen.has(entry.snapshotId)) {
          return false;
        }
        seen.add(entry.snapshotId);
      }
      return true;
    },
    {
      message: 'snapshots must not contain duplicate snapshotId entries',
      path: ['snapshots'],
    },
  );

// ---------------------------------------------------------------------------
// 4.6 .worldpass Invite Payload & Envelope
// ---------------------------------------------------------------------------

export const InviteR2ConfigSchema = z.object({
  accountId: R2AccountIdSchema,
  bucket: R2BucketSchema,
  accessKeyId: z.string().min(1),
  secretAccessKey: z.string().min(1),
});

export const InvitePayloadSchema = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  worldId: WorldIdSchema,
  worldDisplayName: z.string().min(1),
  r2: InviteR2ConfigSchema,
  playitSecretKey: SafePlayitSecretKeySchema.nullable().optional(),
  createdAt: IsoTimestampSchema,
});

export const InviteKdfSchema = z.object({
  algorithm: z.literal('scrypt'),
  N: z
    .number()
    .int()
    .min(SCRYPT_BOUNDS.minN)
    .max(SCRYPT_BOUNDS.maxN)
    .refine(
      isPowerOfTwo,
      `scrypt N parameter must be a power of 2 between ${SCRYPT_BOUNDS.minN} and ${SCRYPT_BOUNDS.maxN}`,
    ),
  r: z.number().int().min(SCRYPT_BOUNDS.minR).max(SCRYPT_BOUNDS.maxR),
  p: z.number().int().min(SCRYPT_BOUNDS.minP).max(SCRYPT_BOUNDS.maxP),
  salt: InviteKdfSaltSchema,
});

export const InviteEnvelopeSchema = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  cipher: z.literal('aes-256-gcm'),
  kdf: InviteKdfSchema,
  iv: createBase64BytesSchema(AES_GCM_IV_LEN),
  tag: createBase64BytesSchema(AES_GCM_TAG_LEN),
  ciphertext: Base64StringSchema,
});

// ---------------------------------------------------------------------------
// 4.7 Local Config
// ---------------------------------------------------------------------------

export const LocalWorldR2MetaSchema = z.object({
  accountId: R2AccountIdSchema,
  bucket: R2BucketSchema,
});

export const LocalWorldEntrySchema = z
  .object({
    worldId: WorldIdSchema,
    displayName: z.string().min(1).optional(),
    serverDir: SafeAbsoluteNonRootPathSchema,
    javaPath: SafePathStringSchema.optional(),
    playitPath: SafePathStringSchema.optional(),
    heapMinMb: z.number().int().min(128).max(MAX_HEAP_MB).optional(),
    heapMaxMb: z.number().int().min(256).max(MAX_HEAP_MB).optional(),
    r2: LocalWorldR2MetaSchema.optional(),
    lastSyncedSnapshotId: SnapshotIdSchema.nullable().optional(),
    lastSyncedEpoch: z.number().int().min(0).optional(),
  })
  .refine(
    (entry) =>
      entry.heapMinMb === undefined ||
      entry.heapMaxMb === undefined ||
      entry.heapMinMb <= entry.heapMaxMb,
    {
      message: 'heapMinMb must be less than or equal to heapMaxMb',
      path: ['heapMinMb'],
    },
  );

export const LocalConfigSchema = z
  .object({
    schemaVersion: z.literal(SCHEMA_VERSION),
    clientId: z.string().trim().min(1),
    displayName: z.string().trim().min(1),
    activeWorldId: WorldIdSchema.nullable(),
    worlds: z.array(LocalWorldEntrySchema),
  })
  .refine(
    (config) => {
      const seen = new Set<string>();
      for (const world of config.worlds) {
        if (seen.has(world.worldId)) {
          return false;
        }
        seen.add(world.worldId);
      }
      return true;
    },
    {
      message: 'worlds must not contain duplicate worldId entries',
      path: ['worlds'],
    },
  )
  .refine(
    (config) =>
      config.activeWorldId === null ||
      config.worlds.some((world) => world.worldId === config.activeWorldId),
    {
      message: 'activeWorldId must reference a configured world in worlds',
      path: ['activeWorldId'],
    },
  );

// ---------------------------------------------------------------------------
// Inferred TypeScript Types
// ---------------------------------------------------------------------------

export type WorldId = z.infer<typeof WorldIdSchema>;
export type R2AccountId = z.infer<typeof R2AccountIdSchema>;
export type R2Bucket = z.infer<typeof R2BucketSchema>;
export type SnapshotId = z.infer<typeof SnapshotIdSchema>;
export type Sha256Hex = z.infer<typeof Sha256HexSchema>;
export type IsoTimestamp = z.infer<typeof IsoTimestampSchema>;
export type Epoch = z.infer<typeof EpochSchema>;

export type DriftModEntry = z.infer<typeof DriftModEntrySchema>;
export type DriftFingerprint = z.infer<typeof DriftFingerprintSchema>;

export type LockState = z.infer<typeof LockStateSchema>;
export type LockFile = z.infer<typeof LockFileSchema>;

export type WorldMetadata = z.infer<typeof WorldMetadataSchema>;

export type SnapshotEntry = z.infer<typeof SnapshotEntrySchema>;
export type SnapshotManifest = z.infer<typeof SnapshotManifestSchema>;

export type InviteR2Config = z.infer<typeof InviteR2ConfigSchema>;
export type InvitePayload = z.infer<typeof InvitePayloadSchema>;
export type InviteKdf = z.infer<typeof InviteKdfSchema>;
export type InviteEnvelope = z.infer<typeof InviteEnvelopeSchema>;

export type LocalWorldR2Meta = z.infer<typeof LocalWorldR2MetaSchema>;
export type LocalWorldEntry = z.infer<typeof LocalWorldEntrySchema>;
export type LocalConfig = z.infer<typeof LocalConfigSchema>;
