/**
 * Shared Zod schemas and inferred TypeScript types for WorldPass.
 */

import { z } from 'zod';
import { AES_GCM_IV_LEN, AES_GCM_TAG_LEN, LOCK_INITIAL_EPOCH, SCHEMA_VERSION } from './constants';
import { isValidSnapshotId, WORLD_ID_PATTERN } from './keys';

const SHA256_HEX_PATTERN = /^[a-f0-9]{64}$/;
const BASE64_PATTERN = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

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

// ---------------------------------------------------------------------------
// 4.1 Primitives
// ---------------------------------------------------------------------------

export const WorldIdSchema = z.string().regex(WORLD_ID_PATTERN, 'Invalid worldId slug format');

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

export const LockStateSchema = z.enum(['hosting', 'uploading', 'releasing']);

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

export const SnapshotManifestSchema = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  worldId: WorldIdSchema,
  snapshots: z.array(SnapshotEntrySchema),
  updatedAt: IsoTimestampSchema,
});

// ---------------------------------------------------------------------------
// 4.6 .worldpass Invite Payload & Envelope
// ---------------------------------------------------------------------------

export const InviteR2ConfigSchema = z.object({
  accountId: z.string().min(1),
  bucket: z.string().min(1),
  accessKeyId: z.string().min(1),
  secretAccessKey: z.string().min(1),
});

export const InvitePayloadSchema = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  worldId: WorldIdSchema,
  worldDisplayName: z.string().min(1),
  r2: InviteR2ConfigSchema,
  playitSecretKey: z.string().min(1).nullable().optional(),
  createdAt: IsoTimestampSchema,
});

export const InviteKdfSchema = z.object({
  algorithm: z.literal('scrypt'),
  N: z
    .number()
    .int()
    .refine(isPowerOfTwo, 'scrypt N parameter must be a power of 2 greater than 1'),
  r: z.number().int().min(1),
  p: z.number().int().min(1),
  salt: Base64StringSchema,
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
  accountId: z.string().min(1),
  bucket: z.string().min(1),
});

export const LocalWorldEntrySchema = z.object({
  worldId: WorldIdSchema,
  displayName: z.string().min(1).optional(),
  serverDir: z.string().min(1),
  javaPath: z.string().min(1).optional(),
  playitPath: z.string().min(1).optional(),
  heapMinMb: z.number().int().min(128).optional(),
  heapMaxMb: z.number().int().min(256).optional(),
  r2: LocalWorldR2MetaSchema.optional(),
  lastSyncedSnapshotId: SnapshotIdSchema.nullable().optional(),
  lastSyncedEpoch: z.number().int().min(0).optional(),
});

export const LocalConfigSchema = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  clientId: z.string().min(1),
  displayName: z.string().min(1),
  activeWorldId: WorldIdSchema.nullable(),
  worlds: z.array(LocalWorldEntrySchema),
});

// ---------------------------------------------------------------------------
// Inferred TypeScript Types
// ---------------------------------------------------------------------------

export type WorldId = z.infer<typeof WorldIdSchema>;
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
