/**
 * Non-secret local configuration persistence (`ConfigStore`) and OS-keyring-encrypted
 * secret storage (`SecretStore`) using Electron `safeStorage`.
 */

import { randomUUID } from 'node:crypto';
import { chmod, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { z } from 'zod';
import {
  LocalConfigSchema,
  LocalWorldEntrySchema,
  SafePlayitSecretKeySchema,
  SCHEMA_VERSION,
  SnapshotIdSchema,
  ValidationError,
  WorldIdSchema,
  WorldPassError,
  type LocalConfig,
  type LocalWorldEntry,
} from '../../shared';

const CONFIG_FILENAME = 'config.json';
const SECRETS_FILENAME = 'secrets.enc.json';
const PRIVATE_FILE_MODE = 0o600;
const UNSAFE_LINUX_STORAGE_BACKENDS = new Set(['basic_text', 'unknown']);
const BASE64_PATTERN = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const TRANSIENT_RENAME_ERROR_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);
const RENAME_MAX_ATTEMPTS = 4;
const RENAME_BASE_DELAY_MS = 20;

class AsyncSerialQueue {
  private tail: Promise<void> = Promise.resolve();

  run<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.tail.then(operation, operation);
    this.tail = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }
}

const SyncEpochSchema = z.number().int().min(0);

export const WorldSecretsSchema = z.object({
  accessKeyId: z.string().min(1),
  secretAccessKey: z.string().min(1),
  playitSecretKey: SafePlayitSecretKeySchema.nullable().optional(),
});

export const EncryptedSecretsFileSchema = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  worlds: z.record(WorldIdSchema, z.string().min(1)),
});

export type WorldSecrets = z.infer<typeof WorldSecretsSchema>;
export type EncryptedSecretsFile = z.infer<typeof EncryptedSecretsFileSchema>;

/**
 * Injectable abstraction over Electron's `safeStorage` API.
 */
export interface SafeStorageAdapter {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
  getSelectedStorageBackend?(): string;
}

interface ElectronSafeStorageCarrier {
  safeStorage?: SafeStorageAdapter;
  default?: {
    safeStorage?: SafeStorageAdapter;
  };
}

function resolveElectronSafeStorage(): SafeStorageAdapter | undefined {
  if (typeof process.versions.electron !== 'string') {
    return undefined;
  }
  const basePath = typeof __filename === 'string' ? __filename : import.meta.url;
  const req = createRequire(basePath);
  const carrier = req('electron') as ElectronSafeStorageCarrier;
  return carrier.safeStorage ?? carrier.default?.safeStorage;
}

/**
 * Creates a `SafeStorageAdapter` backed by Electron's `safeStorage` API.
 */
export function createElectronSafeStorageAdapter(): SafeStorageAdapter {
  return {
    isEncryptionAvailable(): boolean {
      const safeStorage = resolveElectronSafeStorage();
      return safeStorage ? safeStorage.isEncryptionAvailable() : false;
    },
    encryptString(plainText: string): Buffer {
      const safeStorage = resolveElectronSafeStorage();
      if (!safeStorage) {
        throw new WorldPassError(
          'KEYRING_UNAVAILABLE',
          'OS keyring encryption (Electron safeStorage) is unavailable outside the Electron main process.',
        );
      }
      return safeStorage.encryptString(plainText);
    },
    decryptString(encrypted: Buffer): string {
      const safeStorage = resolveElectronSafeStorage();
      if (!safeStorage) {
        throw new WorldPassError(
          'KEYRING_UNAVAILABLE',
          'OS keyring encryption (Electron safeStorage) is unavailable outside the Electron main process.',
        );
      }
      return safeStorage.decryptString(encrypted);
    },
    getSelectedStorageBackend(): string {
      const safeStorage = resolveElectronSafeStorage();
      if (!safeStorage || typeof safeStorage.getSelectedStorageBackend !== 'function') {
        return 'unknown';
      }
      return safeStorage.getSelectedStorageBackend();
    },
  };
}

function getErrorCode(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
}

function isEnoentError(error: unknown): boolean {
  return getErrorCode(error) === 'ENOENT';
}

async function renameWithRetry(sourcePath: string, destPath: string): Promise<void> {
  for (let attempt = 1; attempt <= RENAME_MAX_ATTEMPTS; attempt += 1) {
    try {
      await rename(sourcePath, destPath);
      return;
    } catch (error) {
      const code = getErrorCode(error);
      if (
        attempt >= RENAME_MAX_ATTEMPTS ||
        code === undefined ||
        !TRANSIENT_RENAME_ERROR_CODES.has(code)
      ) {
        throw error;
      }
      const delayMs = RENAME_BASE_DELAY_MS * 2 ** (attempt - 1);
      await new Promise<void>((resolve) => {
        setTimeout(resolve, delayMs);
      });
    }
  }
}

function assertNonEmptyDir(userDataDir: string): string {
  if (userDataDir.trim().length === 0) {
    throw new ValidationError('userDataDir must be a non-empty path');
  }
  return userDataDir;
}

function parseWithSchema<T>(schema: z.ZodType<T>, value: unknown, label: string): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new ValidationError(`Invalid ${label}: ${parsed.error.message}`, {
      cause: parsed.error,
    });
  }
  return parsed.data;
}

async function readValidatedJsonFile<T>(
  filePath: string,
  schema: z.ZodType<T>,
  label: string,
): Promise<T | null> {
  let rawText: string;
  try {
    rawText = await readFile(filePath, 'utf8');
  } catch (error) {
    if (isEnoentError(error)) {
      return null;
    }
    throw error;
  }

  let rawJson: unknown;
  try {
    rawJson = JSON.parse(rawText) as unknown;
  } catch (error) {
    throw new ValidationError(`Invalid ${label}: malformed JSON`, { cause: error });
  }

  return parseWithSchema(schema, rawJson, label);
}

async function writeFileAtomic(filePath: string, content: string, mode?: number): Promise<void> {
  const dir = path.dirname(filePath);
  await mkdir(dir, { recursive: true });

  const tempPath = path.join(dir, `.${path.basename(filePath)}.${process.pid}.${randomUUID()}.tmp`);

  try {
    await writeFile(
      tempPath,
      content,
      mode !== undefined ? { encoding: 'utf8', mode } : { encoding: 'utf8' },
    );

    if (mode !== undefined && process.platform !== 'win32') {
      await chmod(tempPath, mode);
    }

    await renameWithRetry(tempPath, filePath);

    if (mode !== undefined && process.platform !== 'win32') {
      await chmod(filePath, mode);
    }
  } catch (error) {
    await unlink(tempPath).catch(() => undefined);
    throw error;
  }
}

function createDefaultConfig(): LocalConfig {
  return {
    schemaVersion: SCHEMA_VERSION,
    clientId: randomUUID(),
    displayName: 'Player',
    activeWorldId: null,
    worlds: [],
  };
}

export interface ConfigLoadRecoveryResult {
  readonly config: LocalConfig;
  readonly recoveredFromCorruptPath: string | null;
}

/**
 * Persists non-secret WorldPass client and per-world settings in `<userDataDir>/config.json`.
 */
export class ConfigStore {
  readonly configPath: string;
  private readonly writeQueue = new AsyncSerialQueue();

  constructor(userDataDir: string) {
    const dir = assertNonEmptyDir(userDataDir);
    this.configPath = path.join(dir, CONFIG_FILENAME);
  }

  /**
   * Loads and validates `config.json`, or returns a fresh default config if absent.
   */
  async load(): Promise<LocalConfig> {
    const loaded = await readValidatedJsonFile(this.configPath, LocalConfigSchema, CONFIG_FILENAME);
    return loaded ?? createDefaultConfig();
  }

  private async loadOrRecoverUnlocked(): Promise<ConfigLoadRecoveryResult> {
    try {
      const config = await this.load();
      return { config, recoveredFromCorruptPath: null };
    } catch (error) {
      if (error instanceof ValidationError) {
        const corruptPath = `${this.configPath}.corrupt-${Date.now()}`;
        let recoveredFromCorruptPath: string | null = null;
        try {
          await renameWithRetry(this.configPath, corruptPath);
          recoveredFromCorruptPath = corruptPath;
        } catch {
          // Leave recoveredFromCorruptPath as null if quarantine rename fails.
        }
        return {
          config: createDefaultConfig(),
          recoveredFromCorruptPath,
        };
      }
      throw error;
    }
  }

  /**
   * Loads `config.json`, quarantining corrupt JSON/schema files to `config.json.corrupt-<timestamp>`
   * and returning a fresh default config instead of permanently failing.
   */
  async loadOrRecover(): Promise<ConfigLoadRecoveryResult> {
    return this.writeQueue.run(() => this.loadOrRecoverUnlocked());
  }

  private async writeConfigUnlocked(config: LocalConfig): Promise<LocalConfig> {
    const validated = parseWithSchema(LocalConfigSchema, config, CONFIG_FILENAME);
    const serialized = `${JSON.stringify(validated, null, 2)}\n`;
    await writeFileAtomic(this.configPath, serialized, PRIVATE_FILE_MODE);
    return validated;
  }

  /**
   * Validates and atomically persists `config.json`.
   */
  async save(config: LocalConfig): Promise<LocalConfig> {
    return this.writeQueue.run(() => this.writeConfigUnlocked(config));
  }

  /**
   * Inserts or updates a configured world entry by `worldId` and persists the config.
   */
  async upsertWorld(entry: LocalWorldEntry): Promise<LocalConfig> {
    const validEntry = parseWithSchema(LocalWorldEntrySchema, entry, 'world entry');

    return this.writeQueue.run(async () => {
      const { config } = await this.loadOrRecoverUnlocked();

      const existingIndex = config.worlds.findIndex(
        (world) => world.worldId === validEntry.worldId,
      );
      const nextWorlds =
        existingIndex >= 0
          ? config.worlds.map((world, idx) => (idx === existingIndex ? validEntry : world))
          : [...config.worlds, validEntry];

      return this.writeConfigUnlocked({
        ...config,
        worlds: nextWorlds,
      });
    });
  }

  /**
   * Sets `activeWorldId` (or clears it when `null`) and persists the config.
   */
  async selectWorld(worldId: string | null): Promise<LocalConfig> {
    const validWorldId =
      worldId === null ? null : parseWithSchema(WorldIdSchema, worldId, 'worldId');

    return this.writeQueue.run(async () => {
      const { config } = await this.loadOrRecoverUnlocked();

      if (validWorldId !== null && !config.worlds.some((world) => world.worldId === validWorldId)) {
        throw new WorldPassError(
          'WORLD_NOT_CONFIGURED',
          `Cannot select world "${validWorldId}" because it is not configured`,
        );
      }

      return this.writeConfigUnlocked({
        ...config,
        activeWorldId: validWorldId,
      });
    });
  }

  /**
   * Updates `lastSyncedSnapshotId` and `lastSyncedEpoch` for an existing world entry.
   */
  async updateWorldSyncState(
    worldId: string,
    snapshotId: string | null,
    epoch: number,
  ): Promise<LocalConfig> {
    const validWorldId = parseWithSchema(WorldIdSchema, worldId, 'worldId');
    const validSnapshotId = parseWithSchema(SnapshotIdSchema.nullable(), snapshotId, 'snapshotId');
    const validEpoch = parseWithSchema(SyncEpochSchema, epoch, 'epoch');

    return this.writeQueue.run(async () => {
      const { config } = await this.loadOrRecoverUnlocked();
      const index = config.worlds.findIndex((world) => world.worldId === validWorldId);
      const existingWorld = config.worlds[index];

      if (index < 0 || existingWorld === undefined) {
        throw new WorldPassError(
          'WORLD_NOT_CONFIGURED',
          `Cannot update sync state for unconfigured world "${validWorldId}"`,
        );
      }

      const updatedWorld: LocalWorldEntry = {
        ...existingWorld,
        lastSyncedSnapshotId: validSnapshotId,
        lastSyncedEpoch: validEpoch,
      };

      const nextWorlds = config.worlds.map((world, idx) => (idx === index ? updatedWorld : world));

      return this.writeConfigUnlocked({
        ...config,
        worlds: nextWorlds,
      });
    });
  }
}

/**
 * Stores per-world R2 and playit.gg secrets encrypted via Electron `safeStorage`
 * in `<userDataDir>/secrets.enc.json` (`0o600` on POSIX), refusing plaintext fallback.
 */
export class SecretStore {
  readonly secretsPath: string;
  private readonly safeStorage: SafeStorageAdapter;
  private readonly writeQueue = new AsyncSerialQueue();

  constructor(userDataDir: string, safeStorage?: SafeStorageAdapter) {
    const dir = assertNonEmptyDir(userDataDir);
    this.secretsPath = path.join(dir, SECRETS_FILENAME);
    this.safeStorage = safeStorage ?? createElectronSafeStorageAdapter();
  }

  /**
   * Returns whether OS-backed encryption is currently available.
   */
  isAvailable(): boolean {
    if (!this.safeStorage.isEncryptionAvailable()) {
      return false;
    }

    if (
      process.platform === 'linux' &&
      typeof this.safeStorage.getSelectedStorageBackend === 'function'
    ) {
      const backend = this.safeStorage.getSelectedStorageBackend();
      if (UNSAFE_LINUX_STORAGE_BACKENDS.has(backend)) {
        return false;
      }
    }

    return true;
  }

  private assertEncryptionAvailable(): void {
    if (!this.isAvailable()) {
      throw new WorldPassError(
        'KEYRING_UNAVAILABLE',
        'OS keyring encryption is unavailable. Refusing to read or write plaintext secrets. On Linux, install and unlock GNOME Keyring (libsecret) or KWallet.',
      );
    }
  }

  private async loadSecretsFile(): Promise<EncryptedSecretsFile> {
    const loaded = await readValidatedJsonFile(
      this.secretsPath,
      EncryptedSecretsFileSchema,
      SECRETS_FILENAME,
    );
    return (
      loaded ?? {
        schemaVersion: SCHEMA_VERSION,
        worlds: {},
      }
    );
  }

  private async loadOrRecoverSecretsFile(): Promise<EncryptedSecretsFile> {
    try {
      return await this.loadSecretsFile();
    } catch (error) {
      if (error instanceof ValidationError) {
        await rename(this.secretsPath, `${this.secretsPath}.corrupt-${Date.now()}`).catch(
          () => undefined,
        );
        return {
          schemaVersion: SCHEMA_VERSION,
          worlds: {},
        };
      }
      throw error;
    }
  }

  private async saveSecretsFile(file: EncryptedSecretsFile): Promise<void> {
    const validated = parseWithSchema(EncryptedSecretsFileSchema, file, SECRETS_FILENAME);
    const serialized = `${JSON.stringify(validated, null, 2)}\n`;
    await writeFileAtomic(this.secretsPath, serialized, PRIVATE_FILE_MODE);
  }

  /**
   * Decrypts and validates the stored secrets for `worldId`, or returns `null` if absent.
   */
  async getWorldSecrets(worldId: string): Promise<WorldSecrets | null> {
    const validWorldId = parseWithSchema(WorldIdSchema, worldId, 'worldId');
    this.assertEncryptionAvailable();

    const file = await readValidatedJsonFile(
      this.secretsPath,
      EncryptedSecretsFileSchema,
      SECRETS_FILENAME,
    );
    if (file === null) {
      return null;
    }

    if (!Object.hasOwn(file.worlds, validWorldId)) {
      return null;
    }

    const encodedCiphertext = file.worlds[validWorldId];
    if (encodedCiphertext === undefined) {
      return null;
    }

    if (!BASE64_PATTERN.test(encodedCiphertext)) {
      throw new WorldPassError(
        'DECRYPTION_FAILED',
        `Stored secret ciphertext for world "${validWorldId}" is not valid base64`,
      );
    }

    const encryptedBuffer = Buffer.from(encodedCiphertext, 'base64');
    if (encryptedBuffer.length === 0) {
      throw new WorldPassError(
        'DECRYPTION_FAILED',
        `Stored secret ciphertext for world "${validWorldId}" is empty`,
      );
    }

    let plainJson: string;
    try {
      plainJson = this.safeStorage.decryptString(encryptedBuffer);
    } catch (error) {
      throw new WorldPassError(
        'DECRYPTION_FAILED',
        `Failed to decrypt secrets for world "${validWorldId}"`,
        { cause: error },
      );
    }

    let parsedPayload: unknown;
    try {
      parsedPayload = JSON.parse(plainJson) as unknown;
    } catch (error) {
      throw new WorldPassError(
        'DECRYPTION_FAILED',
        `Decrypted secrets payload for world "${validWorldId}" is not valid JSON`,
        { cause: error },
      );
    }

    return parseWithSchema(WorldSecretsSchema, parsedPayload, 'world secrets');
  }

  /**
   * Encrypts and atomically stores secrets for `worldId` with `0o600` permissions.
   */
  async setWorldSecrets(worldId: string, secrets: WorldSecrets): Promise<void> {
    const validWorldId = parseWithSchema(WorldIdSchema, worldId, 'worldId');
    const validSecrets = parseWithSchema(WorldSecretsSchema, secrets, 'world secrets');
    this.assertEncryptionAvailable();

    const encryptedBuffer = this.safeStorage.encryptString(JSON.stringify(validSecrets));
    const encodedCiphertext = encryptedBuffer.toString('base64');

    return this.writeQueue.run(async () => {
      const file = await this.loadOrRecoverSecretsFile();
      await this.saveSecretsFile({
        schemaVersion: SCHEMA_VERSION,
        worlds: {
          ...file.worlds,
          [validWorldId]: encodedCiphertext,
        },
      });
    });
  }

  /**
   * Removes stored secrets for `worldId` if present.
   */
  async deleteWorldSecrets(worldId: string): Promise<void> {
    const validWorldId = parseWithSchema(WorldIdSchema, worldId, 'worldId');

    return this.writeQueue.run(async () => {
      let file: EncryptedSecretsFile | null;
      try {
        file = await readValidatedJsonFile(
          this.secretsPath,
          EncryptedSecretsFileSchema,
          SECRETS_FILENAME,
        );
      } catch (error) {
        if (error instanceof ValidationError) {
          await rename(this.secretsPath, `${this.secretsPath}.corrupt-${Date.now()}`).catch(
            () => undefined,
          );
          await this.saveSecretsFile({
            schemaVersion: SCHEMA_VERSION,
            worlds: {},
          });
          return;
        }
        throw error;
      }

      if (file === null || !Object.hasOwn(file.worlds, validWorldId)) {
        return;
      }

      const remainingWorlds: Record<string, string> = {};
      for (const [id, ciphertext] of Object.entries(file.worlds)) {
        if (id !== validWorldId) {
          remainingWorlds[id] = ciphertext;
        }
      }

      await this.saveSecretsFile({
        schemaVersion: SCHEMA_VERSION,
        worlds: remainingWorlds,
      });
    });
  }
}
