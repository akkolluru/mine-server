/**
 * .worldpass invite encryption and WP1.<base64url> invite code encoding.
 *
 * Uses Node.js built-in `node:crypto` only (scrypt + AES-256-GCM).
 */

import { createCipheriv, createDecipheriv, randomBytes, scrypt } from 'node:crypto';
import {
  AES_GCM_IV_LEN,
  AES_GCM_TAG_LEN,
  INVITE_CODE_PREFIX,
  INVITE_MIN_PASSPHRASE_LENGTH,
  InviteEnvelopeSchema,
  InvitePayloadSchema,
  SCHEMA_VERSION,
  SCRYPT_PARAMS,
  ValidationError,
  WorldPassError,
  type InviteEnvelope,
  type InvitePayload,
} from '../../shared';

const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;
const MIN_SCRYPT_MAXMEM_BYTES = 32 * 1024 * 1024;
const CIPHER_ALGORITHM = 'aes-256-gcm';
const KDF_ALGORITHM = 'scrypt';

interface ScryptDeriveParams {
  readonly N: number;
  readonly r: number;
  readonly p: number;
  readonly keyLen: number;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function assertValidPassphrase(passphrase: string): void {
  if (Array.from(passphrase).length < INVITE_MIN_PASSPHRASE_LENGTH) {
    throw new WorldPassError(
      'PASSPHRASE_TOO_SHORT',
      `Passphrase must be at least ${INVITE_MIN_PASSPHRASE_LENGTH} characters`,
    );
  }
}

function parseInvitePayload(raw: unknown): InvitePayload {
  const parsed = InvitePayloadSchema.safeParse(raw);
  if (!parsed.success) {
    throw new ValidationError(`Invalid invite payload: ${parsed.error.message}`, {
      cause: parsed.error,
    });
  }
  return parsed.data;
}

function parseRawEnvelope(envelopeOrJson: InviteEnvelope | string): unknown {
  if (typeof envelopeOrJson !== 'string') {
    return envelopeOrJson;
  }

  try {
    return JSON.parse(envelopeOrJson) as unknown;
  } catch (error) {
    throw new WorldPassError('INVALID_INVITE_FORMAT', 'Invite envelope is not valid JSON', {
      cause: error,
    });
  }
}

function validateEnvelope(raw: unknown): InviteEnvelope {
  if (!isPlainObject(raw)) {
    throw new WorldPassError('INVALID_INVITE_FORMAT', 'Invite envelope must be a JSON object');
  }

  if (raw['schemaVersion'] !== undefined && raw['schemaVersion'] !== SCHEMA_VERSION) {
    throw new WorldPassError(
      'UNSUPPORTED_VERSION',
      `Unsupported invite schemaVersion: ${String(raw['schemaVersion'])}`,
    );
  }

  if (raw['cipher'] !== undefined && raw['cipher'] !== CIPHER_ALGORITHM) {
    throw new WorldPassError(
      'UNSUPPORTED_VERSION',
      `Unsupported invite cipher: ${String(raw['cipher'])}`,
    );
  }

  const rawKdf = raw['kdf'];
  if (
    isPlainObject(rawKdf) &&
    rawKdf['algorithm'] !== undefined &&
    rawKdf['algorithm'] !== KDF_ALGORITHM
  ) {
    throw new WorldPassError(
      'UNSUPPORTED_VERSION',
      `Unsupported invite KDF algorithm: ${String(rawKdf['algorithm'])}`,
    );
  }

  const parsed = InviteEnvelopeSchema.safeParse(raw);
  if (!parsed.success) {
    throw new WorldPassError('INVALID_INVITE_FORMAT', 'Invite envelope structure is invalid', {
      cause: parsed.error,
    });
  }

  return parsed.data;
}

function decodeBase64UrlStrict(encoded: string): Buffer {
  if (encoded.length === 0 || encoded.length % 4 === 1 || !BASE64URL_PATTERN.test(encoded)) {
    throw new WorldPassError('INVALID_INVITE_FORMAT', 'Invite code contains invalid base64url');
  }

  const decoded = Buffer.from(encoded, 'base64url');
  if (decoded.length === 0 || decoded.toString('base64url') !== encoded) {
    throw new WorldPassError('INVALID_INVITE_FORMAT', 'Invite code base64url encoding is corrupt');
  }

  return decoded;
}

function computeScryptMaxmem(N: number, r: number): number {
  const estimatedBytes = 128 * N * r;
  return Math.max(MIN_SCRYPT_MAXMEM_BYTES, estimatedBytes * 2);
}

function deriveKey(passphrase: string, salt: Buffer, params: ScryptDeriveParams): Promise<Buffer> {
  const maxmem = computeScryptMaxmem(params.N, params.r);

  return new Promise<Buffer>((resolve, reject) => {
    scrypt(
      passphrase,
      salt,
      params.keyLen,
      {
        N: params.N,
        r: params.r,
        p: params.p,
        maxmem,
      },
      (error, derivedKey) => {
        if (error !== null) {
          reject(error);
          return;
        }
        resolve(derivedKey);
      },
    );
  });
}

/**
 * Encrypts an invite payload into a versioned `.worldpass` JSON envelope.
 */
export async function encryptInvite(
  payload: InvitePayload,
  passphrase: string,
): Promise<InviteEnvelope> {
  const validatedPayload = parseInvitePayload(payload);
  assertValidPassphrase(passphrase);

  const salt = randomBytes(SCRYPT_PARAMS.saltLen);
  const iv = randomBytes(AES_GCM_IV_LEN);
  const key = await deriveKey(passphrase, salt, SCRYPT_PARAMS);

  const cipher = createCipheriv(CIPHER_ALGORITHM, key, iv, {
    authTagLength: AES_GCM_TAG_LEN,
  });

  const plaintext = Buffer.from(JSON.stringify(validatedPayload), 'utf8');
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();

  return {
    schemaVersion: SCHEMA_VERSION,
    cipher: CIPHER_ALGORITHM,
    kdf: {
      algorithm: KDF_ALGORITHM,
      N: SCRYPT_PARAMS.N,
      r: SCRYPT_PARAMS.r,
      p: SCRYPT_PARAMS.p,
      salt: salt.toString('base64'),
    },
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ciphertext: ciphertext.toString('base64'),
  };
}

/**
 * Encrypts an invite payload and encodes the envelope as a `WP1.<base64url>` invite code.
 */
export async function encodeInviteCode(
  payload: InvitePayload,
  passphrase: string,
): Promise<string> {
  const envelope = await encryptInvite(payload, passphrase);
  const encoded = Buffer.from(JSON.stringify(envelope), 'utf8').toString('base64url');
  return `${INVITE_CODE_PREFIX}${encoded}`;
}

/**
 * Decrypts a `.worldpass` invite envelope (object or JSON string) and validates its payload.
 */
export async function decryptInvite(
  envelopeOrJson: InviteEnvelope | string,
  passphrase: string,
): Promise<InvitePayload> {
  const raw = parseRawEnvelope(envelopeOrJson);
  const envelope = validateEnvelope(raw);
  assertValidPassphrase(passphrase);

  const salt = Buffer.from(envelope.kdf.salt, 'base64');
  const iv = Buffer.from(envelope.iv, 'base64');
  const tag = Buffer.from(envelope.tag, 'base64');
  const ciphertext = Buffer.from(envelope.ciphertext, 'base64');

  let plaintext: Buffer;
  try {
    const key = await deriveKey(passphrase, salt, {
      N: envelope.kdf.N,
      r: envelope.kdf.r,
      p: envelope.kdf.p,
      keyLen: SCRYPT_PARAMS.keyLen,
    });

    const decipher = createDecipheriv(CIPHER_ALGORITHM, key, iv, {
      authTagLength: AES_GCM_TAG_LEN,
    });
    decipher.setAuthTag(tag);
    plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    throw new WorldPassError(
      'DECRYPTION_FAILED',
      'Failed to decrypt invite. Check the passphrase or verify the invite is not corrupted.',
    );
  }

  let decodedJson: unknown;
  try {
    decodedJson = JSON.parse(plaintext.toString('utf8')) as unknown;
  } catch (error) {
    throw new WorldPassError('INVALID_INVITE_FORMAT', 'Decrypted invite payload is invalid JSON', {
      cause: error,
    });
  }

  return parseInvitePayload(decodedJson);
}

/**
 * Decodes and decrypts a `WP1.<base64url>` invite code into a validated invite payload.
 */
export async function decodeInviteCode(code: string, passphrase: string): Promise<InvitePayload> {
  if (typeof code !== 'string' || !code.startsWith(INVITE_CODE_PREFIX)) {
    throw new WorldPassError(
      'INVALID_INVITE_FORMAT',
      `Invite code must start with "${INVITE_CODE_PREFIX}"`,
    );
  }

  const encoded = code.slice(INVITE_CODE_PREFIX.length);
  const jsonBuffer = decodeBase64UrlStrict(encoded);
  return decryptInvite(jsonBuffer.toString('utf8'), passphrase);
}
