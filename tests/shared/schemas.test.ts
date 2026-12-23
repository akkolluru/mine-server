import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  AES_GCM_IV_LEN,
  AES_GCM_TAG_LEN,
  DEFAULT_STORAGE_TIMEOUT_MS,
  DialogFileFilterSchema,
  DialogPickDirectoryRequestSchema,
  DialogPickFileRequestSchema,
  DriftFingerprintSchema,
  DriftModEntrySchema,
  EpochSchema,
  HostRefreshStatusRequestSchema,
  HostSendCommandRequestSchema,
  INVITE_CODE_PREFIX,
  INVITE_MAX_INPUT_BYTES,
  INVITE_MIN_PASSPHRASE_LENGTH,
  IPC_CHANNELS,
  InviteEnvelopeSchema,
  InviteKdfSchema,
  InvitePayloadSchema,
  InviteR2ConfigSchema,
  IsoTimestampSchema,
  isWorldPassError,
  LocalConfigSchema,
  LocalWorldEntrySchema,
  LocalWorldR2MetaSchema,
  LOCK_HEARTBEAT_INTERVAL_SECONDS,
  LOCK_INITIAL_EPOCH,
  LOCK_LEASE_TTL_SECONDS,
  LockFileSchema,
  LockStateSchema,
  MAX_UNPINNED_SNAPSHOTS,
  R2AccountIdSchema,
  R2BucketSchema,
  SafeAbsoluteNonRootPathSchema,
  SafePlayitSecretKeySchema,
  SCHEMA_VERSION,
  SCRYPT_BOUNDS,
  SCRYPT_PARAMS,
  serializeIpcError,
  Sha256HexSchema,
  SnapshotEntrySchema,
  SnapshotIdSchema,
  SnapshotManifestSchema,
  ValidationError,
  WorldIdSchema,
  WorldMetadataSchema,
  WorldPassError,
  WorldsExportInviteRequestSchema,
  WorldsImportInviteRequestSchema,
  WorldsSetSecretsRequestSchema,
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
    expect(LockStateSchema.safeParse('released').success).toBe(true);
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
    expect(
      SnapshotManifestSchema.safeParse({
        schemaVersion: 1,
        worldId: 'smp-2026',
        snapshots: [validEntry, { ...validEntry, epoch: 2 }],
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

  it('validates R2AccountIdSchema and R2BucketSchema against SSRF and URL injection', () => {
    for (const validId of ['a', 'acc123', 'acct-1', '0123456789abcdef0123456789abcdef', 'A1-b2']) {
      expect(R2AccountIdSchema.safeParse(validId).success).toBe(true);
    }

    for (const invalidId of [
      '',
      'evil.com',
      'acc.evil.com/path',
      'acc#fragment',
      'acc?query=1',
      'user@evil',
      'acc:8080',
      'acc space',
      '-leading',
      'trailing-',
      'a'.repeat(64),
    ]) {
      expect(R2AccountIdSchema.safeParse(invalidId).success).toBe(false);
      expect(
        LocalWorldR2MetaSchema.safeParse({ accountId: invalidId, bucket: 'valid-bucket' }).success,
      ).toBe(false);
      expect(
        InviteR2ConfigSchema.safeParse({
          accountId: invalidId,
          bucket: 'valid-bucket',
          accessKeyId: 'key',
          secretAccessKey: 'secret',
        }).success,
      ).toBe(false);
    }

    for (const validBucket of ['abc', 'worldpass-bucket', `a${'b'.repeat(61)}c`]) {
      expect(R2BucketSchema.safeParse(validBucket).success).toBe(true);
    }

    for (const invalidBucket of [
      '',
      'ab',
      'MyBucket',
      'my.bucket',
      'my/bucket',
      '-bucket',
      'bucket-',
      'a'.repeat(64),
    ]) {
      expect(R2BucketSchema.safeParse(invalidBucket).success).toBe(false);
      expect(
        LocalWorldR2MetaSchema.safeParse({ accountId: 'acc123', bucket: invalidBucket }).success,
      ).toBe(false);
    }
  });

  it('enforces LocalWorldEntrySchema heap bounds, ordering, and safe path constraints', () => {
    expect(
      LocalWorldEntrySchema.safeParse({
        worldId: 'smp-2026',
        serverDir: '/srv/mc',
        heapMinMb: 2048,
        heapMaxMb: 2048,
      }).success,
    ).toBe(true);

    expect(
      LocalWorldEntrySchema.safeParse({
        worldId: 'smp-2026',
        serverDir: '/srv/mc',
        heapMinMb: 4096,
        heapMaxMb: 2048,
      }).success,
    ).toBe(false);

    expect(
      LocalWorldEntrySchema.safeParse({
        worldId: 'smp-2026',
        serverDir: '/srv/mc',
        heapMinMb: 131073,
      }).success,
    ).toBe(false);

    expect(
      LocalWorldEntrySchema.safeParse({
        worldId: 'smp-2026',
        serverDir: '/srv/mc',
        heapMaxMb: 131073,
      }).success,
    ).toBe(false);

    for (const badPath of [
      '/srv/mc\0bad',
      '/srv/mc\nbad',
      '/srv/mc\rbad',
      `/${'a'.repeat(4096)}`,
    ]) {
      expect(
        LocalWorldEntrySchema.safeParse({
          worldId: 'smp-2026',
          serverDir: badPath,
        }).success,
      ).toBe(false);
      expect(
        LocalWorldEntrySchema.safeParse({
          worldId: 'smp-2026',
          serverDir: '/srv/mc',
          javaPath: badPath,
        }).success,
      ).toBe(false);
      expect(
        LocalWorldEntrySchema.safeParse({
          worldId: 'smp-2026',
          serverDir: '/srv/mc',
          playitPath: badPath,
        }).success,
      ).toBe(false);
    }
  });

  it('rejects duplicate worldIds and dangling activeWorldId in LocalConfigSchema', () => {
    expect(
      LocalConfigSchema.safeParse({
        schemaVersion: 1,
        clientId: 'client-1',
        displayName: 'Alex',
        activeWorldId: 'smp-2026',
        worlds: [
          { worldId: 'smp-2026', serverDir: '/mc/a' },
          { worldId: 'smp-2026', serverDir: '/mc/b' },
        ],
      }).success,
    ).toBe(false);

    expect(
      LocalConfigSchema.safeParse({
        schemaVersion: 1,
        clientId: 'client-1',
        displayName: 'Alex',
        activeWorldId: 'missing-world',
        worlds: [{ worldId: 'smp-2026', serverDir: '/mc/a' }],
      }).success,
    ).toBe(false);

    expect(
      LocalConfigSchema.safeParse({
        schemaVersion: 1,
        clientId: '   ',
        displayName: 'Alex',
        activeWorldId: null,
        worlds: [],
      }).success,
    ).toBe(false);

    expect(
      LocalConfigSchema.safeParse({
        schemaVersion: 1,
        clientId: 'client-1',
        displayName: '   ',
        activeWorldId: null,
        worlds: [],
      }).success,
    ).toBe(false);

    const trimmedConfig = LocalConfigSchema.safeParse({
      schemaVersion: 1,
      clientId: '  client-1  ',
      displayName: '  Alex  ',
      activeWorldId: null,
      worlds: [],
    });
    expect(trimmedConfig).toMatchObject({
      success: true,
      data: { clientId: 'client-1', displayName: 'Alex' },
    });
  });

  it('enforces SafeAbsoluteNonRootPathSchema on serverDir while allowing bare command names for javaPath/playitPath', () => {
    for (const validDir of [
      '/srv/mc',
      '  /Users/alex/mc  ',
      'C:\\mc\\world',
      'C:/mc/world',
      '\\\\server\\share\\mc',
    ]) {
      expect(SafeAbsoluteNonRootPathSchema.safeParse(validDir).success, validDir).toBe(true);
      expect(
        LocalWorldEntrySchema.safeParse({ worldId: 'smp-2026', serverDir: validDir }).success,
        validDir,
      ).toBe(true);
      expect(
        WorldsImportInviteRequestSchema.safeParse({
          invite: 'WP1.abc',
          passphrase: 'valid-passphrase',
          serverDir: validDir,
        }).success,
        validDir,
      ).toBe(true);
    }

    for (const invalidDir of [
      '',
      '   ',
      'relative/path',
      './mc',
      'java',
      '/',
      '///',
      '/.',
      '/..',
      '/foo/..',
      '/foo/../bar',
      'C:\\',
      'C:/',
      'C:\\.',
      'C:\\..',
      'C:/foo/..',
      'C:relative',
      '\\\\server\\share',
      '\\\\server\\share\\',
      '\\\\server\\share\\.',
      '\\\\server\\share\\..',
      '\\\\server\\share\\a\\..\\b',
      '/srv/mc\0',
      '/srv/mc\n',
      '/srv/mc\r',
    ]) {
      expect(SafeAbsoluteNonRootPathSchema.safeParse(invalidDir).success, invalidDir).toBe(false);
      expect(
        LocalWorldEntrySchema.safeParse({ worldId: 'smp-2026', serverDir: invalidDir }).success,
        invalidDir,
      ).toBe(false);
      expect(
        WorldsImportInviteRequestSchema.safeParse({
          invite: 'WP1.abc',
          passphrase: 'valid-passphrase',
          serverDir: invalidDir,
        }).success,
        invalidDir,
      ).toBe(false);
    }

    expect(
      LocalWorldEntrySchema.safeParse({
        worldId: 'smp-2026',
        serverDir: '/srv/mc',
        javaPath: 'java',
        playitPath: 'playit',
      }).success,
    ).toBe(true);
    expect(
      LocalWorldEntrySchema.safeParse({
        worldId: 'smp-2026',
        serverDir: '/srv/mc',
        javaPath: '   ',
      }).success,
    ).toBe(false);
    expect(
      LocalWorldEntrySchema.safeParse({
        worldId: 'smp-2026',
        serverDir: '/srv/mc',
        playitPath: '   ',
      }).success,
    ).toBe(false);
  });

  it('enforces bounded InviteKdfSchema parameters', () => {
    const baseKdf = {
      algorithm: 'scrypt' as const,
      N: SCRYPT_BOUNDS.minN,
      r: 8,
      p: 1,
      salt: BASE64_16,
    };
    expect(InviteKdfSchema.safeParse(baseKdf).success).toBe(true);
    expect(InviteKdfSchema.safeParse({ ...baseKdf, N: 131072, r: 16, p: 4 }).success).toBe(true);
    expect(InviteKdfSchema.safeParse({ ...baseKdf, N: 8192 }).success).toBe(false);
    expect(InviteKdfSchema.safeParse({ ...baseKdf, N: 262144 }).success).toBe(false);
    expect(InviteKdfSchema.safeParse({ ...baseKdf, r: 0 }).success).toBe(false);
    expect(InviteKdfSchema.safeParse({ ...baseKdf, r: 17 }).success).toBe(false);
    expect(InviteKdfSchema.safeParse({ ...baseKdf, p: 0 }).success).toBe(false);
    expect(InviteKdfSchema.safeParse({ ...baseKdf, p: 5 }).success).toBe(false);
    expect(
      InviteKdfSchema.safeParse({
        ...baseKdf,
        salt: Buffer.alloc(15, 1).toString('base64'),
      }).success,
    ).toBe(false);
    expect(
      InviteKdfSchema.safeParse({
        ...baseKdf,
        salt: Buffer.alloc(65, 1).toString('base64'),
      }).success,
    ).toBe(false);
    expect(
      InviteKdfSchema.safeParse({
        ...baseKdf,
        salt: Buffer.alloc(64, 1).toString('base64'),
      }).success,
    ).toBe(true);
  });
});

describe('IPC schemas and error serialization', () => {
  it('exposes new IPC channels and validates new request schemas', () => {
    expect(IPC_CHANNELS.hostReset).toBe('host:reset');
    expect(IPC_CHANNELS.hostCancelConflict).toBe('host:cancelConflict');
    expect(IPC_CHANNELS.hostRefreshStatus).toBe('host:refreshStatus');
    expect(IPC_CHANNELS.worldsSetSecrets).toBe('worlds:setSecrets');

    expect(HostRefreshStatusRequestSchema.safeParse(undefined).success).toBe(true);
    expect(HostRefreshStatusRequestSchema.safeParse({ worldId: 'smp-2026' }).success).toBe(true);
    expect(HostRefreshStatusRequestSchema.safeParse({ worldId: 'BAD' }).success).toBe(false);

    expect(
      WorldsSetSecretsRequestSchema.safeParse({
        worldId: 'smp-2026',
        accessKeyId: '  key-123  ',
        secretAccessKey: '  secret-456  ',
        playitSecretKey: null,
      }),
    ).toMatchObject({
      success: true,
      data: {
        worldId: 'smp-2026',
        accessKeyId: 'key-123',
        secretAccessKey: 'secret-456',
        playitSecretKey: null,
      },
    });
    expect(
      WorldsSetSecretsRequestSchema.safeParse({
        worldId: 'smp-2026',
        accessKeyId: '   ',
        secretAccessKey: 'secret',
      }).success,
    ).toBe(false);
  });

  it('hardens HostSendCommandRequestSchema and invite request schemas', () => {
    expect(HostSendCommandRequestSchema.safeParse({ command: '  say hello  ' })).toMatchObject({
      success: true,
      data: { command: 'say hello' },
    });
    expect(HostSendCommandRequestSchema.safeParse({ command: '   ' }).success).toBe(false);
    expect(HostSendCommandRequestSchema.safeParse({ command: 'say hi\nstop' }).success).toBe(false);
    expect(HostSendCommandRequestSchema.safeParse({ command: 'say hi\r' }).success).toBe(false);
    expect(HostSendCommandRequestSchema.safeParse({ command: 'say hi\0' }).success).toBe(false);
    expect(HostSendCommandRequestSchema.safeParse({ command: 'a'.repeat(1025) }).success).toBe(
      false,
    );

    expect(
      WorldsImportInviteRequestSchema.safeParse({
        invite: 'x'.repeat(INVITE_MAX_INPUT_BYTES + 1),
        passphrase: 'valid-passphrase',
        serverDir: '/srv/mc',
      }).success,
    ).toBe(false);
    expect(
      WorldsImportInviteRequestSchema.safeParse({
        invite: 'WP1.abc',
        passphrase: 'x'.repeat(257),
        serverDir: '/srv/mc',
      }).success,
    ).toBe(false);
    expect(
      WorldsImportInviteRequestSchema.safeParse({
        invite: 'WP1.abc',
        passphrase: 'valid-passphrase',
        serverDir: '/srv/mc\n/evil',
      }).success,
    ).toBe(false);
    expect(
      WorldsExportInviteRequestSchema.safeParse({
        passphrase: 'x'.repeat(257),
      }).success,
    ).toBe(false);
  });

  it('supports DRIFT_DETECTED error code and redacts secrets in INTERNAL_ERROR serialization', () => {
    const driftErr = new WorldPassError('DRIFT_DETECTED', 'Mods differ from cloud snapshot');
    expect(serializeIpcError(driftErr)).toEqual({
      code: 'DRIFT_DETECTED',
      message: 'Mods differ from cloud snapshot',
    });

    const zodResult = z.object({ worldId: WorldIdSchema }).safeParse({ worldId: 'BAD' });
    expect(zodResult.success).toBe(false);
    if (!zodResult.success) {
      expect(serializeIpcError(zodResult.error).code).toBe('VALIDATION_ERROR');
    }

    const leakyError = new Error(
      'Spawn failed: playit --secret superSecretPlayit123 accessKeyId=AKIA123456 secretAccessKey="top-secret-r2" invite WP1.eyJmb28iOiJiYXIifQ Authorization: AWS4-HMAC-SHA256 Credential=AKIA123/2026/auto/s3/aws4_request, Signature=abcdef012345',
    );
    const serialized = serializeIpcError(leakyError);
    expect(serialized.code).toBe('INTERNAL_ERROR');
    expect(serialized.message).not.toContain('superSecretPlayit123');
    expect(serialized.message).not.toContain('AKIA123456');
    expect(serialized.message).not.toContain('top-secret-r2');
    expect(serialized.message).not.toContain('eyJmb28iOiJiYXIifQ');
    expect(serialized.message).not.toContain('abcdef012345');
    expect(serialized.message).toContain('[REDACTED]');

    // Redaction must run across ALL serializeIpcError branches (WorldPassError, ZodError, Error, unknown)
    const leakyWorldPassErr = new WorldPassError(
      'STORAGE_ERROR',
      'Failed connecting to https://alice:superPass99@r2.example.com/bucket?AWSAccessKeyId=AKIA999&X-Amz-Signature=deadbeef&Credential=cred123 passphrase="my secret phrase" aws_secret_access_key=topsecretkey',
    );
    const serializedWp = serializeIpcError(leakyWorldPassErr);
    expect(serializedWp.code).toBe('STORAGE_ERROR');
    expect(serializedWp.message).toContain('https://[REDACTED]@r2.example.com');
    expect(serializedWp.message).not.toContain('alice:superPass99');
    expect(serializedWp.message).not.toContain('AKIA999');
    expect(serializedWp.message).not.toContain('deadbeef');
    expect(serializedWp.message).not.toContain('cred123');
    expect(serializedWp.message).not.toContain('my secret phrase');
    expect(serializedWp.message).not.toContain('topsecretkey');

    const leakyZodErr = new z.ZodError([
      {
        code: 'custom',
        path: ['passphrase'],
        message: 'Invalid passphrase=hunter2 for https://bob:pw@host.local',
      },
    ]);
    const serializedZod = serializeIpcError(leakyZodErr);
    expect(serializedZod.code).toBe('VALIDATION_ERROR');
    expect(serializedZod.message).not.toContain('hunter2');
    expect(serializedZod.message).not.toContain('bob:pw');
    expect(serializedZod.message).toContain('[REDACTED]');

    const serializedUnknown = serializeIpcError(
      'Unknown failure: passphrase: "ultra-secret" WP1.abc123XYZ',
    );
    expect(serializedUnknown.code).toBe('INTERNAL_ERROR');
    expect(serializedUnknown.message).not.toContain('ultra-secret');
    expect(serializedUnknown.message).not.toContain('abc123XYZ');
  });

  it('hardens SafePlayitSecretKeySchema against CLI flag injection, whitespace, and control chars', () => {
    expect(SafePlayitSecretKeySchema.safeParse('playit_secret_123')).toMatchObject({
      success: true,
      data: 'playit_secret_123',
    });
    expect(SafePlayitSecretKeySchema.safeParse('  playit-key-abc  ')).toMatchObject({
      success: true,
      data: 'playit-key-abc',
    });

    for (const badKey of [
      '',
      '   ',
      '-h',
      '--secret_path=/etc/passwd',
      '  --help  ',
      'key with spaces',
      'key\twith\ttab',
      'key\nnewline',
      'key\rreturn',
      'key\0null',
      'key\x1fctrl',
      'key\x7fdel',
      'a'.repeat(513),
    ]) {
      expect(SafePlayitSecretKeySchema.safeParse(badKey).success, badKey).toBe(false);
      expect(
        InvitePayloadSchema.safeParse({
          schemaVersion: 1,
          worldId: 'smp-2026',
          worldDisplayName: 'SMP',
          r2: {
            accountId: 'acc-1',
            bucket: 'worldpass-bucket',
            accessKeyId: 'key',
            secretAccessKey: 'secret',
          },
          playitSecretKey: badKey,
          createdAt: ISO_UTC,
        }).success,
        badKey,
      ).toBe(false);
      expect(
        WorldsSetSecretsRequestSchema.safeParse({
          worldId: 'smp-2026',
          accessKeyId: 'key',
          secretAccessKey: 'secret',
          playitSecretKey: badKey,
        }).success,
        badKey,
      ).toBe(false);
    }
  });

  it('hardens dialog:pickDirectory and dialog:pickFile schemas with bounds and control-char checks', () => {
    expect(
      DialogPickDirectoryRequestSchema.safeParse({
        title: 'Choose server directory',
        defaultPath: '/srv/mc',
      }).success,
    ).toBe(true);
    expect(
      DialogPickFileRequestSchema.safeParse({
        title: 'Choose JAR',
        defaultPath: '/srv/mc',
        filters: [{ name: 'JAR Archives', extensions: ['jar'] }],
      }).success,
    ).toBe(true);

    // Reject control chars and over-length strings
    expect(DialogPickDirectoryRequestSchema.safeParse({ title: 'bad\0title' }).success).toBe(false);
    expect(DialogPickDirectoryRequestSchema.safeParse({ title: 'bad\ntitle' }).success).toBe(false);
    expect(DialogPickDirectoryRequestSchema.safeParse({ title: 'bad\rtitle' }).success).toBe(false);
    expect(DialogPickDirectoryRequestSchema.safeParse({ title: 'a'.repeat(257) }).success).toBe(
      false,
    );
    expect(
      DialogPickDirectoryRequestSchema.safeParse({ defaultPath: 'a'.repeat(4097) }).success,
    ).toBe(false);
    expect(DialogPickDirectoryRequestSchema.safeParse({ defaultPath: '/srv\n/mc' }).success).toBe(
      false,
    );

    // File filters bounds and control-char checks
    expect(
      DialogFileFilterSchema.safeParse({ name: 'a'.repeat(129), extensions: ['jar'] }).success,
    ).toBe(false);
    expect(
      DialogFileFilterSchema.safeParse({ name: 'bad\nname', extensions: ['jar'] }).success,
    ).toBe(false);
    expect(
      DialogFileFilterSchema.safeParse({ name: 'JAR', extensions: ['a'.repeat(33)] }).success,
    ).toBe(false);
    expect(DialogFileFilterSchema.safeParse({ name: 'JAR', extensions: ['jar\0'] }).success).toBe(
      false,
    );
    expect(
      DialogFileFilterSchema.safeParse({
        name: 'Too Many Exts',
        extensions: Array.from({ length: 33 }, (_, i) => `e${i}`),
      }).success,
    ).toBe(false);
    expect(
      DialogPickFileRequestSchema.safeParse({
        filters: Array.from({ length: 33 }, (_, i) => ({
          name: `Filter ${i}`,
          extensions: ['txt'],
        })),
      }).success,
    ).toBe(false);
  });
});
