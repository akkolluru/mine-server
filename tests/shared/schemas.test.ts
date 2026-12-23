import { describe, expect, it } from 'vitest';
import {
  AES_GCM_IV_LEN,
  AES_GCM_TAG_LEN,
  DEFAULT_STORAGE_TIMEOUT_MS,
  DriftFingerprintSchema,
  DriftModEntrySchema,
  EpochSchema,
  INVITE_CODE_PREFIX,
  INVITE_MIN_PASSPHRASE_LENGTH,
  InviteEnvelopeSchema,
  InviteKdfSchema,
  InvitePayloadSchema,
  InviteR2ConfigSchema,
  IsoTimestampSchema,
  isWorldPassError,
  LocalConfigSchema,
  LocalWorldEntrySchema,
  LOCK_HEARTBEAT_INTERVAL_SECONDS,
  LOCK_INITIAL_EPOCH,
  LOCK_LEASE_TTL_SECONDS,
  LockFileSchema,
  LockStateSchema,
  MAX_UNPINNED_SNAPSHOTS,
  SCHEMA_VERSION,
  SCRYPT_PARAMS,
  Sha256HexSchema,
  SnapshotEntrySchema,
  SnapshotIdSchema,
  SnapshotManifestSchema,
  ValidationError,
  WorldIdSchema,
  WorldMetadataSchema,
  WorldPassError,
} from '../../src/shared';

const SHA_A = 'a'.repeat(64);
const SHA_B = 'b'.repeat(64);
const ISO_UTC = '2026-12-23T03:58:06.000Z';
const ISO_OFFSET = '2026-12-23T09:28:06+05:30';
const BASE64_12 = Buffer.alloc(12, 1).toString('base64');
const BASE64_16 = Buffer.alloc(16, 2).toString('base64');
const BASE64_CIPHER = Buffer.from('ciphertext-bytes').toString('base64');

describe('shared constants', () => {
  it('exports the locked Sprint 1 constant values', () => {
    expect(SCHEMA_VERSION).toBe(1);
    expect(INVITE_CODE_PREFIX).toBe('WP1.');
    expect(INVITE_MIN_PASSPHRASE_LENGTH).toBe(8);
    expect(LOCK_LEASE_TTL_SECONDS).toBe(120);
    expect(LOCK_HEARTBEAT_INTERVAL_SECONDS).toBe(30);
    expect(LOCK_INITIAL_EPOCH).toBe(1);
    expect(MAX_UNPINNED_SNAPSHOTS).toBe(10);
    expect(DEFAULT_STORAGE_TIMEOUT_MS).toBe(30_000);
    expect(SCRYPT_PARAMS).toEqual({
      N: 16384,
      r: 8,
      p: 1,
      keyLen: 32,
      saltLen: 16,
    });
    expect(AES_GCM_IV_LEN).toBe(12);
    expect(AES_GCM_TAG_LEN).toBe(16);
  });
});

describe('WorldPassError hierarchy', () => {
  it('preserves code, name, message, cause, and instanceof semantics', () => {
    const rootCause = new Error('boom');
    const err = new WorldPassError('STORAGE_TIMEOUT', 'Timed out', { cause: rootCause });
    expect(err).toBeInstanceOf(Error);
    expect(err).toBeInstanceOf(WorldPassError);
    expect(isWorldPassError(err)).toBe(true);
    expect(err.name).toBe('WorldPassError');
    expect(err.code).toBe('STORAGE_TIMEOUT');
    expect(err.message).toBe('Timed out');
    expect(err.cause).toBe(rootCause);

    const validation = new ValidationError('Invalid slug');
    expect(validation).toBeInstanceOf(WorldPassError);
    expect(validation).toBeInstanceOf(ValidationError);
    expect(validation.name).toBe('ValidationError');
    expect(validation.code).toBe('VALIDATION_ERROR');
    expect(validation.cause).toBeUndefined();

    expect(isWorldPassError(new Error('plain'))).toBe(false);
    expect(isWorldPassError('not-an-error')).toBe(false);
  });
});

describe('primitive schemas', () => {
  it('validates WorldIdSchema and SnapshotIdSchema', () => {
    expect(WorldIdSchema.safeParse('smp-world-1').success).toBe(true);
    expect(WorldIdSchema.safeParse('BAD').success).toBe(false);
    expect(SnapshotIdSchema.safeParse('snap-1.v2_0').success).toBe(true);
    expect(SnapshotIdSchema.safeParse('snap..1').success).toBe(false);
    expect(SnapshotIdSchema.safeParse('a/b').success).toBe(false);
    expect(SnapshotIdSchema.safeParse('a\\b').success).toBe(false);
  });

  it('validates Sha256HexSchema', () => {
    expect(Sha256HexSchema.safeParse(SHA_A).success).toBe(true);
    expect(Sha256HexSchema.safeParse('A'.repeat(64)).success).toBe(false);
    expect(Sha256HexSchema.safeParse('a'.repeat(63)).success).toBe(false);
    expect(Sha256HexSchema.safeParse('g'.repeat(64)).success).toBe(false);
  });

  it('validates IsoTimestampSchema with offset', () => {
    expect(IsoTimestampSchema.safeParse(ISO_UTC).success).toBe(true);
    expect(IsoTimestampSchema.safeParse(ISO_OFFSET).success).toBe(true);
    expect(IsoTimestampSchema.safeParse('2026-12-23T03:58:06').success).toBe(false);
    expect(IsoTimestampSchema.safeParse('not-a-date').success).toBe(false);
  });

  it('validates EpochSchema', () => {
    expect(EpochSchema.safeParse(1).success).toBe(true);
    expect(EpochSchema.safeParse(42).success).toBe(true);
    expect(EpochSchema.safeParse(0).success).toBe(false);
    expect(EpochSchema.safeParse(-1).success).toBe(false);
    expect(EpochSchema.safeParse(1.5).success).toBe(false);
  });
});

describe('DriftFingerprintSchema', () => {
  it('accepts empty or strictly POSIX-sorted mods', () => {
    expect(DriftModEntrySchema.safeParse({ filename: 'alpha.jar', sha256: SHA_A }).success).toBe(
      true,
    );
    expect(
      DriftFingerprintSchema.safeParse({
        serverJarSha256: SHA_A,
        mods: [],
      }).success,
    ).toBe(true);
    expect(
      DriftFingerprintSchema.safeParse({
        serverJarSha256: SHA_A,
        mods: [
          { filename: 'Alpha.jar', sha256: SHA_A },
          { filename: 'alpha.jar', sha256: SHA_B },
          { filename: 'zeta.jar', sha256: SHA_A },
        ],
      }).success,
    ).toBe(true);
  });

  it('rejects unsorted or duplicate mod filenames', () => {
    expect(
      DriftFingerprintSchema.safeParse({
        serverJarSha256: SHA_A,
        mods: [
          { filename: 'zeta.jar', sha256: SHA_A },
          { filename: 'alpha.jar', sha256: SHA_B },
        ],
      }).success,
    ).toBe(false);

    expect(
      DriftFingerprintSchema.safeParse({
        serverJarSha256: SHA_A,
        mods: [
          { filename: 'alpha.jar', sha256: SHA_A },
          { filename: 'alpha.jar', sha256: SHA_B },
        ],
      }).success,
    ).toBe(false);
  });
});

describe('LockFileSchema and WorldMetadataSchema', () => {
  it('validates LockStateSchema and LockFileSchema', () => {
    expect(LockStateSchema.safeParse('hosting').success).toBe(true);
    expect(LockStateSchema.safeParse('uploading').success).toBe(true);
    expect(LockStateSchema.safeParse('releasing').success).toBe(true);
    expect(LockStateSchema.safeParse('idle').success).toBe(false);

    const validLock = {
      schemaVersion: 1,
      worldId: 'smp-2026',
      epoch: 1,
      ownerId: 'client-1',
      ownerName: 'Alex',
      leaseExpiresAt: ISO_UTC,
      updatedAt: ISO_UTC,
      state: 'hosting' as const,
    };
    expect(LockFileSchema.safeParse(validLock).success).toBe(true);
    expect(LockFileSchema.safeParse({ ...validLock, schemaVersion: 2 }).success).toBe(false);
    expect(LockFileSchema.safeParse({ ...validLock, epoch: 0 }).success).toBe(false);
    expect(LockFileSchema.safeParse({ ...validLock, ownerId: '' }).success).toBe(false);
  });

  it('validates WorldMetadataSchema', () => {
    const validMeta = {
      schemaVersion: 1,
      worldId: 'smp-2026',
      displayName: 'SMP 2026',
      latestSnapshotId: null,
      latestEpoch: 0,
      driftFingerprint: null,
      updatedAt: ISO_UTC,
    };
    expect(WorldMetadataSchema.safeParse(validMeta).success).toBe(true);
    expect(
      WorldMetadataSchema.safeParse({
        ...validMeta,
        latestSnapshotId: 'snap-1',
        latestEpoch: 5,
        driftFingerprint: { serverJarSha256: SHA_A, mods: [] },
      }).success,
    ).toBe(true);
    expect(WorldMetadataSchema.safeParse({ ...validMeta, schemaVersion: 2 }).success).toBe(false);
    expect(WorldMetadataSchema.safeParse({ ...validMeta, latestEpoch: -1 }).success).toBe(false);
  });
});

describe('SnapshotEntrySchema and SnapshotManifestSchema', () => {
  const validEntry = {
    snapshotId: 'snap-0001',
    epoch: 1,
    createdAt: ISO_UTC,
    createdBy: 'Alex',
    sizeBytes: 0,
    sha256: SHA_A,
    pinned: false,
    note: 'Fresh world',
    driftFingerprint: null,
  };

  it('validates valid entries and manifests', () => {
    expect(SnapshotEntrySchema.safeParse(validEntry).success).toBe(true);
    expect(SnapshotEntrySchema.safeParse({ ...validEntry, note: undefined }).success).toBe(true);
    expect(
      SnapshotManifestSchema.safeParse({
        schemaVersion: 1,
        worldId: 'smp-2026',
        snapshots: [validEntry],
        updatedAt: ISO_UTC,
      }).success,
    ).toBe(true);
  });

  it('rejects oversized notes, negative sizes, and wrong schemaVersion', () => {
    expect(SnapshotEntrySchema.safeParse({ ...validEntry, note: 'x'.repeat(281) }).success).toBe(
      false,
    );
    expect(SnapshotEntrySchema.safeParse({ ...validEntry, sizeBytes: -1 }).success).toBe(false);
    expect(
      SnapshotManifestSchema.safeParse({
        schemaVersion: 2,
        worldId: 'smp-2026',
        snapshots: [],
        updatedAt: ISO_UTC,
      }).success,
    ).toBe(false);
  });
});

describe('Invite schemas', () => {
  const validR2 = {
    accountId: 'acc-123',
    bucket: 'worldpass-bucket',
    accessKeyId: 'key-id',
    secretAccessKey: 'secret-key',
  };

  const validPayload = {
    schemaVersion: 1,
    worldId: 'smp-2026',
    worldDisplayName: 'SMP 2026',
    r2: validR2,
    playitSecretKey: 'playit-secret',
    createdAt: ISO_UTC,
  };

  const validEnvelope = {
    schemaVersion: 1,
    cipher: 'aes-256-gcm' as const,
    kdf: {
      algorithm: 'scrypt' as const,
      N: 16384,
      r: 8,
      p: 1,
      salt: BASE64_16,
    },
    iv: BASE64_12,
    tag: BASE64_16,
    ciphertext: BASE64_CIPHER,
  };

  it('validates InviteR2ConfigSchema and InvitePayloadSchema', () => {
    expect(InviteR2ConfigSchema.safeParse(validR2).success).toBe(true);
    expect(InvitePayloadSchema.safeParse(validPayload).success).toBe(true);
    expect(InvitePayloadSchema.safeParse({ ...validPayload, playitSecretKey: null }).success).toBe(
      true,
    );
    expect(
      InvitePayloadSchema.safeParse({ ...validPayload, playitSecretKey: undefined }).success,
    ).toBe(true);
    expect(InvitePayloadSchema.safeParse({ ...validPayload, schemaVersion: 2 }).success).toBe(
      false,
    );
  });

  it('validates InviteKdfSchema power-of-2 N and base64 salt', () => {
    expect(InviteKdfSchema.safeParse(validEnvelope.kdf).success).toBe(true);
    expect(InviteKdfSchema.safeParse({ ...validEnvelope.kdf, N: 1 }).success).toBe(false);
    expect(InviteKdfSchema.safeParse({ ...validEnvelope.kdf, N: 3000 }).success).toBe(false);
    expect(InviteKdfSchema.safeParse({ ...validEnvelope.kdf, N: 0 }).success).toBe(false);
    expect(InviteKdfSchema.safeParse({ ...validEnvelope.kdf, salt: '!!!' }).success).toBe(false);
    expect(InviteKdfSchema.safeParse({ ...validEnvelope.kdf, salt: '' }).success).toBe(false);
  });

  it('validates InviteEnvelopeSchema IV/tag decoded byte lengths and base64 ciphertext', () => {
    expect(InviteEnvelopeSchema.safeParse(validEnvelope).success).toBe(true);
    expect(InviteEnvelopeSchema.safeParse({ ...validEnvelope, schemaVersion: 2 }).success).toBe(
      false,
    );
    expect(
      InviteEnvelopeSchema.safeParse({
        ...validEnvelope,
        iv: Buffer.alloc(11, 1).toString('base64'),
      }).success,
    ).toBe(false);
    expect(
      InviteEnvelopeSchema.safeParse({
        ...validEnvelope,
        tag: Buffer.alloc(15, 2).toString('base64'),
      }).success,
    ).toBe(false);
    expect(
      InviteEnvelopeSchema.safeParse({
        ...validEnvelope,
        ciphertext: 'not base64!!!',
      }).success,
    ).toBe(false);
    expect(
      InviteEnvelopeSchema.safeParse({
        ...validEnvelope,
        ciphertext: '',
      }).success,
    ).toBe(false);
  });
});

describe('LocalConfigSchema', () => {
  it('validates LocalWorldEntrySchema and LocalConfigSchema', () => {
    expect(
      LocalWorldEntrySchema.safeParse({
        worldId: 'smp-2026',
        serverDir: '/Users/alex/mc/smp-2026',
      }).success,
    ).toBe(true);

    expect(
      LocalConfigSchema.safeParse({
        schemaVersion: 1,
        clientId: 'client-1',
        displayName: 'Alex',
        activeWorldId: 'smp-2026',
        worlds: [
          {
            worldId: 'smp-2026',
            serverDir: '/Users/alex/mc/smp-2026',
            javaPath: '/usr/bin/java',
          },
        ],
      }).success,
    ).toBe(true);

    expect(
      LocalConfigSchema.safeParse({
        schemaVersion: 1,
        clientId: 'client-1',
        displayName: 'Alex',
        activeWorldId: null,
        worlds: [],
      }).success,
    ).toBe(true);

    expect(
      LocalConfigSchema.safeParse({
        schemaVersion: 2,
        clientId: 'client-1',
        displayName: 'Alex',
        activeWorldId: null,
        worlds: [],
      }).success,
    ).toBe(false);
  });
});
