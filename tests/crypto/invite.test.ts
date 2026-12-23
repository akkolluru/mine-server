import { createCipheriv, randomBytes, scryptSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  decodeInviteCode,
  decryptInvite,
  encodeInviteCode,
  encryptInvite,
} from '../../src/main/crypto';
import {
  AES_GCM_IV_LEN,
  AES_GCM_TAG_LEN,
  INVITE_CODE_PREFIX,
  INVITE_MAX_INPUT_BYTES,
  InviteEnvelopeSchema,
  SCHEMA_VERSION,
  SCRYPT_PARAMS,
  WorldPassError,
  type InviteEnvelope,
  type InvitePayload,
  type WorldPassErrorCode,
} from '../../src/shared';

const PASSPHRASE = 'correct-horse-battery-staple';

const VALID_PAYLOAD: InvitePayload = {
  schemaVersion: SCHEMA_VERSION,
  worldId: 'friends-smp-1',
  worldDisplayName: 'Friends SMP',
  r2: {
    accountId: '0123456789abcdef0123456789abcdef',
    bucket: 'worldpass-friends-smp',
    accessKeyId: 'AKIAEXAMPLEKEYID1234',
    secretAccessKey: 'super-secret-r2-access-key',
  },
  playitSecretKey: 'playit-secret-token-xyz',
  createdAt: '2026-12-23T04:00:00.000Z',
};

function flipFirstByteBase64(b64: string): string {
  const buf = Buffer.from(b64, 'base64');
  buf[0] = (buf[0] ?? 0) ^ 0xff;
  return buf.toString('base64');
}

function buildEnvelopeWithPlaintext(
  plaintext: string,
  passphrase: string,
  kdfParams: { N: number; r: number; p: number } = {
    N: 16384,
    r: 8,
    p: 1,
  },
): InviteEnvelope {
  const salt = randomBytes(SCRYPT_PARAMS.saltLen);
  const iv = randomBytes(AES_GCM_IV_LEN);
  const key = scryptSync(passphrase, salt, SCRYPT_PARAMS.keyLen, {
    N: kdfParams.N,
    r: kdfParams.r,
    p: kdfParams.p,
    maxmem: 128 * 1024 * 1024,
  });
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: AES_GCM_TAG_LEN });
  const ciphertext = Buffer.concat([cipher.update(Buffer.from(plaintext, 'utf8')), cipher.final()]);
  const tag = cipher.getAuthTag();

  return {
    schemaVersion: SCHEMA_VERSION,
    cipher: 'aes-256-gcm',
    kdf: {
      algorithm: 'scrypt',
      N: kdfParams.N,
      r: kdfParams.r,
      p: kdfParams.p,
      salt: salt.toString('base64'),
    },
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ciphertext: ciphertext.toString('base64'),
  };
}

async function expectWorldPassError(
  promise: Promise<unknown>,
  expectedCode: WorldPassErrorCode,
): Promise<WorldPassError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(WorldPassError);
    const wpError = error as WorldPassError;
    expect(wpError.code).toBe(expectedCode);
    return wpError;
  }
  throw new Error(`Expected WorldPassError with code "${expectedCode}", but promise resolved`);
}

describe('.worldpass invite crypto', () => {
  it('round-trips encryptInvite and decryptInvite for both object and JSON string inputs', async () => {
    const envelope = await encryptInvite(VALID_PAYLOAD, PASSPHRASE);
    expect(InviteEnvelopeSchema.safeParse(envelope).success).toBe(true);
    expect(envelope.schemaVersion).toBe(SCHEMA_VERSION);
    expect(envelope.cipher).toBe('aes-256-gcm');
    expect(envelope.kdf.algorithm).toBe('scrypt');
    expect(envelope.kdf.N).toBe(SCRYPT_PARAMS.N);
    expect(envelope.kdf.r).toBe(SCRYPT_PARAMS.r);
    expect(envelope.kdf.p).toBe(SCRYPT_PARAMS.p);

    const fromObject = await decryptInvite(envelope, PASSPHRASE);
    const fromJson = await decryptInvite(JSON.stringify(envelope), PASSPHRASE);

    expect(fromObject).toEqual(VALID_PAYLOAD);
    expect(fromJson).toEqual(VALID_PAYLOAD);
  });

  it('round-trips encodeInviteCode and decodeInviteCode using the WP1. base64url prefix', async () => {
    const code = await encodeInviteCode(VALID_PAYLOAD, PASSPHRASE);
    expect(code.startsWith(INVITE_CODE_PREFIX)).toBe(true);

    const suffix = code.slice(INVITE_CODE_PREFIX.length);
    expect(suffix).toMatch(/^[A-Za-z0-9_-]+$/);

    const decodedEnvelope = JSON.parse(
      Buffer.from(suffix, 'base64url').toString('utf8'),
    ) as unknown;
    expect(InviteEnvelopeSchema.safeParse(decodedEnvelope).success).toBe(true);

    const decrypted = await decodeInviteCode(code, PASSPHRASE);
    expect(decrypted).toEqual(VALID_PAYLOAD);
  });

  it('produces distinct salt, iv, and ciphertext on repeated encryptions', async () => {
    const first = await encryptInvite(VALID_PAYLOAD, PASSPHRASE);
    const second = await encryptInvite(VALID_PAYLOAD, PASSPHRASE);

    expect(first.kdf.salt).not.toBe(second.kdf.salt);
    expect(first.iv).not.toBe(second.iv);
    expect(first.ciphertext).not.toBe(second.ciphertext);
  });

  it('preserves optional and nullable playitSecretKey values', async () => {
    const withNull: InvitePayload = { ...VALID_PAYLOAD, playitSecretKey: null };
    const withoutKey: InvitePayload = {
      schemaVersion: VALID_PAYLOAD.schemaVersion,
      worldId: VALID_PAYLOAD.worldId,
      worldDisplayName: VALID_PAYLOAD.worldDisplayName,
      r2: VALID_PAYLOAD.r2,
      createdAt: VALID_PAYLOAD.createdAt,
    };

    const nullEnvelope = await encryptInvite(withNull, PASSPHRASE);
    const omittedEnvelope = await encryptInvite(withoutKey, PASSPHRASE);

    expect(await decryptInvite(nullEnvelope, PASSPHRASE)).toEqual(withNull);
    expect(await decryptInvite(omittedEnvelope, PASSPHRASE)).toEqual(withoutKey);
  });

  it('honors embedded KDF parameters within allowed bounds when decrypting', async () => {
    const envelope = buildEnvelopeWithPlaintext(JSON.stringify(VALID_PAYLOAD), PASSPHRASE, {
      N: 16384,
      r: 4,
      p: 2,
    });
    const decrypted = await decryptInvite(envelope, PASSPHRASE);
    expect(decrypted).toEqual(VALID_PAYLOAD);
  });

  it('rejects oversized invite inputs and out-of-bounds scrypt parameters before DoS work', async () => {
    const oversizedCode = `${INVITE_CODE_PREFIX}${'A'.repeat(INVITE_MAX_INPUT_BYTES)}`;
    await expectWorldPassError(
      decodeInviteCode(oversizedCode, PASSPHRASE),
      'INVALID_INVITE_FORMAT',
    );

    const oversizedJson = `{"pad":"${'a'.repeat(INVITE_MAX_INPUT_BYTES)}"}`;
    await expectWorldPassError(decryptInvite(oversizedJson, PASSPHRASE), 'INVALID_INVITE_FORMAT');

    const envelope = await encryptInvite(VALID_PAYLOAD, PASSPHRASE);

    await expectWorldPassError(
      decryptInvite(
        {
          ...envelope,
          ciphertext: Buffer.alloc(INVITE_MAX_INPUT_BYTES, 1).toString('base64'),
        },
        PASSPHRASE,
      ),
      'INVALID_INVITE_FORMAT',
    );

    await expectWorldPassError(
      decryptInvite({ ...envelope, kdf: { ...envelope.kdf, N: 1024 } }, PASSPHRASE),
      'INVALID_INVITE_FORMAT',
    );
    await expectWorldPassError(
      decryptInvite({ ...envelope, kdf: { ...envelope.kdf, N: 262144 } }, PASSPHRASE),
      'INVALID_INVITE_FORMAT',
    );
    await expectWorldPassError(
      decryptInvite({ ...envelope, kdf: { ...envelope.kdf, r: 32 } }, PASSPHRASE),
      'INVALID_INVITE_FORMAT',
    );
    await expectWorldPassError(
      decryptInvite({ ...envelope, kdf: { ...envelope.kdf, p: 8 } }, PASSPHRASE),
      'INVALID_INVITE_FORMAT',
    );
    await expectWorldPassError(
      decryptInvite(
        { ...envelope, kdf: { ...envelope.kdf, salt: Buffer.alloc(8, 1).toString('base64') } },
        PASSPHRASE,
      ),
      'INVALID_INVITE_FORMAT',
    );
    await expectWorldPassError(
      decryptInvite(
        { ...envelope, kdf: { ...envelope.kdf, salt: Buffer.alloc(65, 1).toString('base64') } },
        PASSPHRASE,
      ),
      'INVALID_INVITE_FORMAT',
    );

    // N=131072, r=16 requires 256 MiB (> 128 MiB maxmem ceiling) -> rejected immediately
    await expectWorldPassError(
      decryptInvite({ ...envelope, kdf: { ...envelope.kdf, N: 131072, r: 16 } }, PASSPHRASE),
      'INVALID_INVITE_FORMAT',
    );
  });

  it('throws DECRYPTION_FAILED on wrong passphrase without leaking crypto internals', async () => {
    const envelope = await encryptInvite(VALID_PAYLOAD, PASSPHRASE);
    const err = await expectWorldPassError(
      decryptInvite(envelope, 'wrong-passphrase-123'),
      'DECRYPTION_FAILED',
    );
    expect(err.message).not.toMatch(/Unsupported state|unable to authenticate/i);
    expect(err.cause).toBeUndefined();
  });

  it('throws DECRYPTION_FAILED when ciphertext, iv, or tag is tampered with', async () => {
    const envelope = await encryptInvite(VALID_PAYLOAD, PASSPHRASE);

    await expectWorldPassError(
      decryptInvite(
        { ...envelope, ciphertext: flipFirstByteBase64(envelope.ciphertext) },
        PASSPHRASE,
      ),
      'DECRYPTION_FAILED',
    );
    await expectWorldPassError(
      decryptInvite({ ...envelope, iv: flipFirstByteBase64(envelope.iv) }, PASSPHRASE),
      'DECRYPTION_FAILED',
    );
    await expectWorldPassError(
      decryptInvite({ ...envelope, tag: flipFirstByteBase64(envelope.tag) }, PASSPHRASE),
      'DECRYPTION_FAILED',
    );
  });

  it('enforces minimum passphrase length in Unicode code points', async () => {
    await expectWorldPassError(encryptInvite(VALID_PAYLOAD, '1234567'), 'PASSPHRASE_TOO_SHORT');
    await expectWorldPassError(encodeInviteCode(VALID_PAYLOAD, 'short'), 'PASSPHRASE_TOO_SHORT');

    // 4 emoji = 8 UTF-16 code units, but only 4 Unicode code points -> MUST fail.
    await expectWorldPassError(encryptInvite(VALID_PAYLOAD, '🔑🔑🔑🔑'), 'PASSPHRASE_TOO_SHORT');

    // Exactly 8 ASCII characters -> succeeds.
    const asciiEnvelope = await encryptInvite(VALID_PAYLOAD, '12345678');
    expect(await decryptInvite(asciiEnvelope, '12345678')).toEqual(VALID_PAYLOAD);

    // Exactly 8 Unicode code points (emoji) -> succeeds.
    const emojiPassphrase = '🔑'.repeat(8);
    const emojiEnvelope = await encryptInvite(VALID_PAYLOAD, emojiPassphrase);
    expect(await decryptInvite(emojiEnvelope, emojiPassphrase)).toEqual(VALID_PAYLOAD);

    await expectWorldPassError(decryptInvite(asciiEnvelope, 'short'), 'PASSPHRASE_TOO_SHORT');
  });

  it('throws INVALID_INVITE_FORMAT for missing prefix, empty suffix, corrupt base64url, or malformed JSON', async () => {
    const code = await encodeInviteCode(VALID_PAYLOAD, PASSPHRASE);
    const rawSuffix = code.slice(INVITE_CODE_PREFIX.length);

    // Missing WP1. prefix
    await expectWorldPassError(decodeInviteCode(rawSuffix, PASSPHRASE), 'INVALID_INVITE_FORMAT');
    await expectWorldPassError(
      decodeInviteCode(`WP2.${rawSuffix}`, PASSPHRASE),
      'INVALID_INVITE_FORMAT',
    );

    // Empty suffix
    await expectWorldPassError(
      decodeInviteCode(INVITE_CODE_PREFIX, PASSPHRASE),
      'INVALID_INVITE_FORMAT',
    );

    // Invalid base64url characters (standard base64 +/=, whitespace, symbols)
    await expectWorldPassError(
      decodeInviteCode(`${INVITE_CODE_PREFIX}abc+def/ghi=`, PASSPHRASE),
      'INVALID_INVITE_FORMAT',
    );
    await expectWorldPassError(
      decodeInviteCode(`${INVITE_CODE_PREFIX}not base64!`, PASSPHRASE),
      'INVALID_INVITE_FORMAT',
    );

    // Valid base64url length/alphabet but non-canonical trailing bits
    await expectWorldPassError(
      decodeInviteCode(`${INVITE_CODE_PREFIX}AB`, PASSPHRASE),
      'INVALID_INVITE_FORMAT',
    );

    // Valid base64url decoding to malformed JSON
    const badJson = Buffer.from('{not valid json', 'utf8').toString('base64url');
    await expectWorldPassError(
      decodeInviteCode(`${INVITE_CODE_PREFIX}${badJson}`, PASSPHRASE),
      'INVALID_INVITE_FORMAT',
    );

    // Direct decryptInvite with malformed JSON string
    await expectWorldPassError(decryptInvite('{bad json', PASSPHRASE), 'INVALID_INVITE_FORMAT');
  });

  it('throws UNSUPPORTED_VERSION for unsupported schemaVersion, cipher, or kdf.algorithm', async () => {
    const envelope = await encryptInvite(VALID_PAYLOAD, PASSPHRASE);

    await expectWorldPassError(
      decryptInvite({ ...envelope, schemaVersion: 2 } as unknown as InviteEnvelope, PASSPHRASE),
      'UNSUPPORTED_VERSION',
    );
    await expectWorldPassError(
      decryptInvite(
        { ...envelope, cipher: 'chacha20-poly1305' } as unknown as InviteEnvelope,
        PASSPHRASE,
      ),
      'UNSUPPORTED_VERSION',
    );
    await expectWorldPassError(
      decryptInvite(
        {
          ...envelope,
          kdf: { ...envelope.kdf, algorithm: 'pbkdf2' },
        } as unknown as InviteEnvelope,
        PASSPHRASE,
      ),
      'UNSUPPORTED_VERSION',
    );
  });

  it('throws INVALID_INVITE_FORMAT for malformed envelope structures', async () => {
    const envelope = await encryptInvite(VALID_PAYLOAD, PASSPHRASE);

    await expectWorldPassError(decryptInvite('null', PASSPHRASE), 'INVALID_INVITE_FORMAT');
    await expectWorldPassError(decryptInvite('[]', PASSPHRASE), 'INVALID_INVITE_FORMAT');
    await expectWorldPassError(
      decryptInvite({ ...envelope, iv: Buffer.alloc(16, 1).toString('base64') }, PASSPHRASE),
      'INVALID_INVITE_FORMAT',
    );
    await expectWorldPassError(
      decryptInvite({ ...envelope, tag: Buffer.alloc(12, 2).toString('base64') }, PASSPHRASE),
      'INVALID_INVITE_FORMAT',
    );
    await expectWorldPassError(
      decryptInvite({ ...envelope, kdf: { ...envelope.kdf, N: 1000 } }, PASSPHRASE),
      'INVALID_INVITE_FORMAT',
    );
  });

  it('throws VALIDATION_ERROR for invalid payload on encrypt', async () => {
    const invalidPayload = { ...VALID_PAYLOAD, worldId: 'INVALID SLUG!' };
    await expectWorldPassError(encryptInvite(invalidPayload, PASSPHRASE), 'VALIDATION_ERROR');
  });

  it('throws INVALID_INVITE_FORMAT or VALIDATION_ERROR for corrupt decrypted plaintext', async () => {
    const notJsonEnvelope = buildEnvelopeWithPlaintext('{not-json', PASSPHRASE);
    await expectWorldPassError(decryptInvite(notJsonEnvelope, PASSPHRASE), 'INVALID_INVITE_FORMAT');

    const badSchemaEnvelope = buildEnvelopeWithPlaintext(
      JSON.stringify({ schemaVersion: 1, worldId: 'BAD' }),
      PASSPHRASE,
    );
    await expectWorldPassError(decryptInvite(badSchemaEnvelope, PASSPHRASE), 'VALIDATION_ERROR');
  });
});
