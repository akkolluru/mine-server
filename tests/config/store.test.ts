import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const fsHooks: {
  onRename?: ((oldPath: string, newPath: string) => void) | undefined;
} = {};

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    rename: async (
      oldPath: Parameters<typeof actual.rename>[0],
      newPath: Parameters<typeof actual.rename>[1],
    ) => {
      fsHooks.onRename?.(String(oldPath), String(newPath));
      return actual.rename(oldPath, newPath);
    },
  };
});

import {
  ConfigStore,
  createElectronSafeStorageAdapter,
  EncryptedSecretsFileSchema,
  SecretStore,
  type SafeStorageAdapter,
  type WorldSecrets,
} from '../../src/main/config';
import {
  LocalConfigSchema,
  SCHEMA_VERSION,
  ValidationError,
  WorldPassError,
  type LocalConfig,
  type LocalWorldEntry,
} from '../../src/shared';

function createMockSafeStorage(available = true): SafeStorageAdapter {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (plainText: string) => {
      // Deterministic reversible transform simulating OS keyring encryption.
      const bytes = Buffer.from(plainText, 'utf8');
      return Buffer.from(bytes.map((b) => b ^ 0x5a));
    },
    decryptString: (encrypted: Buffer) => {
      return Buffer.from(encrypted.map((b) => b ^ 0x5a)).toString('utf8');
    },
  };
}

describe('ConfigStore & SecretStore', () => {
  const tempDirs: string[] = [];

  async function createTempUserDataDir(): Promise<string> {
    const dir = await mkdtemp(path.join(tmpdir(), 'worldpass-config-test-'));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(async () => {
    fsHooks.onRename = undefined;
    await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  describe('ConfigStore', () => {
    it('returns a valid default config when config.json does not exist', async () => {
      const userDataDir = await createTempUserDataDir();
      const store = new ConfigStore(userDataDir);

      const config = await store.load();

      expect(LocalConfigSchema.safeParse(config).success).toBe(true);
      expect(config.schemaVersion).toBe(SCHEMA_VERSION);
      expect(config.clientId).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
      );
      expect(config.displayName).toBe('Player');
      expect(config.activeWorldId).toBeNull();
      expect(config.worlds).toEqual([]);
      expect(existsSync(store.configPath)).toBe(false);
    });

    it('saves atomically and loads back valid configuration', async () => {
      const parentDir = await createTempUserDataDir();
      const nestedUserDataDir = path.join(parentDir, 'nested', 'user-data');
      const store = new ConfigStore(nestedUserDataDir);

      const initial: LocalConfig = {
        schemaVersion: SCHEMA_VERSION,
        clientId: 'client-abc-123',
        displayName: 'Alex',
        activeWorldId: 'smp-2026',
        worlds: [
          {
            worldId: 'smp-2026',
            displayName: 'SMP 2026',
            serverDir: '/srv/mc/smp-2026',
            heapMinMb: 1024,
            heapMaxMb: 4096,
            r2: {
              accountId: 'acc-1',
              bucket: 'worldpass-worlds',
            },
          },
        ],
      };

      const saved = await store.save(initial);
      expect(saved).toEqual(initial);

      const reloaded = await store.load();
      expect(reloaded).toEqual(initial);

      const dirEntries = await readdir(nestedUserDataDir);
      expect(dirEntries).toEqual(['config.json']);

      if (process.platform !== 'win32') {
        const configStat = await stat(store.configPath);
        expect(configStat.mode & 0o777).toBe(0o600);
      }
    });

    it('serializes concurrent upsertWorld calls without clobbering updates', async () => {
      const userDataDir = await createTempUserDataDir();
      const store = new ConfigStore(userDataDir);

      const worldIds = ['world-1', 'world-2', 'world-3', 'world-4', 'world-5'];
      await Promise.all(
        worldIds.map((worldId) =>
          store.upsertWorld({
            worldId,
            displayName: `World ${worldId}`,
            serverDir: `/mc/${worldId}`,
          }),
        ),
      );

      const loaded = await store.load();
      expect(loaded.worlds.map((w) => w.worldId).sort()).toEqual(worldIds);
    });

    it('rejects invalid config on load and save with ValidationError', async () => {
      const userDataDir = await createTempUserDataDir();
      const store = new ConfigStore(userDataDir);

      await writeFile(store.configPath, '{ not valid json', 'utf8');
      await expect(store.load()).rejects.toBeInstanceOf(ValidationError);

      await writeFile(
        store.configPath,
        JSON.stringify({
          schemaVersion: 99,
          clientId: 'c1',
          displayName: 'Alex',
          activeWorldId: null,
          worlds: [],
        }),
        'utf8',
      );
      await expect(store.load()).rejects.toBeInstanceOf(ValidationError);

      const validConfig = await store.save({
        schemaVersion: SCHEMA_VERSION,
        clientId: 'c1',
        displayName: 'Alex',
        activeWorldId: null,
        worlds: [],
      });

      const invalidSave = {
        ...validConfig,
        displayName: '',
      };
      await expect(store.save(invalidSave)).rejects.toBeInstanceOf(ValidationError);
      expect(await store.load()).toEqual(validConfig);
    });

    it('supports upsertWorld, selectWorld, and updateWorldSyncState', async () => {
      const userDataDir = await createTempUserDataDir();
      const store = new ConfigStore(userDataDir);

      const alpha: LocalWorldEntry = {
        worldId: 'alpha-world',
        displayName: 'Alpha',
        serverDir: '/mc/alpha',
      };
      const beta: LocalWorldEntry = {
        worldId: 'beta-world',
        displayName: 'Beta',
        serverDir: '/mc/beta',
      };

      const afterAlpha = await store.upsertWorld(alpha);
      expect(afterAlpha.worlds).toEqual([alpha]);
      expect(afterAlpha.activeWorldId).toBeNull();

      const afterBeta = await store.upsertWorld(beta);
      expect(afterBeta.worlds).toEqual([alpha, beta]);

      const updatedAlpha: LocalWorldEntry = {
        ...alpha,
        displayName: 'Alpha Updated',
        javaPath: '/usr/bin/java',
      };
      const afterUpsertUpdate = await store.upsertWorld(updatedAlpha);
      expect(afterUpsertUpdate.worlds).toEqual([updatedAlpha, beta]);

      const afterSelect = await store.selectWorld('beta-world');
      expect(afterSelect.activeWorldId).toBe('beta-world');

      const afterSync = await store.updateWorldSyncState('beta-world', 'snap-0005', 5);
      expect(afterSync.worlds[1]).toEqual({
        ...beta,
        lastSyncedSnapshotId: 'snap-0005',
        lastSyncedEpoch: 5,
      });

      const afterClearSync = await store.updateWorldSyncState('beta-world', null, 0);
      expect(afterClearSync.worlds[1]).toEqual({
        ...beta,
        lastSyncedSnapshotId: null,
        lastSyncedEpoch: 0,
      });

      const afterDeselect = await store.selectWorld(null);
      expect(afterDeselect.activeWorldId).toBeNull();

      await expect(store.selectWorld('missing-world')).rejects.toMatchObject({
        code: 'WORLD_NOT_CONFIGURED',
      });
      await expect(store.updateWorldSyncState('missing-world', 'snap-1', 1)).rejects.toMatchObject({
        code: 'WORLD_NOT_CONFIGURED',
      });
      await expect(store.selectWorld('INVALID SLUG')).rejects.toBeInstanceOf(ValidationError);
    });

    it('recovers from corrupt config.json via loadOrRecover and mutating methods while load() still throws ValidationError', async () => {
      const userDataDir = await createTempUserDataDir();
      const store = new ConfigStore(userDataDir);

      await writeFile(store.configPath, '{ corrupt json !!!', 'utf8');
      await expect(store.load()).rejects.toBeInstanceOf(ValidationError);

      const recovered = await store.loadOrRecover();
      expect(LocalConfigSchema.safeParse(recovered.config).success).toBe(true);
      expect(recovered.config.worlds).toEqual([]);
      expect(recovered.recoveredFromCorruptPath).not.toBeNull();
      expect(path.basename(recovered.recoveredFromCorruptPath!)).toMatch(
        /^config\.json\.corrupt-\d+$/,
      );

      // Corrupt again with invalid schema, then verify upsertWorld recovers cleanly.
      await writeFile(store.configPath, JSON.stringify({ schemaVersion: 999, worlds: [] }), 'utf8');
      const upserted = await store.upsertWorld({
        worldId: 'recovered-world',
        displayName: 'Recovered',
        serverDir: '/mc/recovered',
      });
      expect(upserted.worlds.map((w) => w.worldId)).toEqual(['recovered-world']);
      expect((await store.load()).worlds.map((w) => w.worldId)).toEqual(['recovered-world']);
    });

    it('retries atomic rename on transient EPERM/EACCES/EBUSY errors', async () => {
      const userDataDir = await createTempUserDataDir();
      const store = new ConfigStore(userDataDir);

      let failures = 0;
      fsHooks.onRename = () => {
        if (failures < 2) {
          failures += 1;
          const err = new Error('EBUSY: transient file lock') as NodeJS.ErrnoException;
          err.code = failures === 1 ? 'EPERM' : 'EBUSY';
          throw err;
        }
      };

      const saved = await store.save({
        schemaVersion: SCHEMA_VERSION,
        clientId: 'client-retry',
        displayName: 'Alex',
        activeWorldId: null,
        worlds: [],
      });
      expect(failures).toBe(2);
      expect(await store.load()).toEqual(saved);

      // Exhausting all 4 attempts must surface the error.
      let persistentAttempts = 0;
      fsHooks.onRename = () => {
        persistentAttempts += 1;
        const err = new Error('EACCES: persistent lock') as NodeJS.ErrnoException;
        err.code = 'EACCES';
        throw err;
      };

      await expect(
        store.save({
          schemaVersion: SCHEMA_VERSION,
          clientId: 'client-retry-fail',
          displayName: 'Alex',
          activeWorldId: null,
          worlds: [],
        }),
      ).rejects.toThrow(/EACCES/);
      expect(persistentAttempts).toBe(4);
    });
  });

  describe('SecretStore', () => {
    it('encrypts, persists, decrypts, and deletes per-world secrets', async () => {
      const userDataDir = await createTempUserDataDir();
      const adapter = createMockSafeStorage(true);
      const secretStore = new SecretStore(userDataDir, adapter);

      expect(secretStore.isAvailable()).toBe(true);
      expect(await secretStore.getWorldSecrets('smp-2026')).toBeNull();

      const secretsAlpha: WorldSecrets = {
        accessKeyId: 'r2-access-alpha',
        secretAccessKey: 'r2-secret-alpha',
        playitSecretKey: 'playit-key-alpha',
      };
      const secretsBeta: WorldSecrets = {
        accessKeyId: 'r2-access-beta',
        secretAccessKey: 'r2-secret-beta',
        playitSecretKey: null,
      };

      await secretStore.setWorldSecrets('smp-2026', secretsAlpha);
      await secretStore.setWorldSecrets('beta-world', secretsBeta);

      // Verify on-disk file is encrypted and contains no plaintext credentials
      const rawDisk = await readFile(secretStore.secretsPath, 'utf8');
      expect(rawDisk).not.toContain('r2-access-alpha');
      expect(rawDisk).not.toContain('r2-secret-alpha');
      expect(rawDisk).not.toContain('playit-key-alpha');

      const parsedDisk = EncryptedSecretsFileSchema.parse(JSON.parse(rawDisk));
      expect(parsedDisk.schemaVersion).toBe(SCHEMA_VERSION);
      expect(Object.keys(parsedDisk.worlds).sort()).toEqual(['beta-world', 'smp-2026']);

      expect(await secretStore.getWorldSecrets('smp-2026')).toEqual(secretsAlpha);
      expect(await secretStore.getWorldSecrets('beta-world')).toEqual(secretsBeta);
      expect(await secretStore.getWorldSecrets('unknown-world')).toBeNull();

      await secretStore.deleteWorldSecrets('smp-2026');
      expect(await secretStore.getWorldSecrets('smp-2026')).toBeNull();
      expect(await secretStore.getWorldSecrets('beta-world')).toEqual(secretsBeta);

      // Deleting a non-existent entry is a safe no-op
      await secretStore.deleteWorldSecrets('smp-2026');
    });

    it('enforces 0o600 POSIX permissions on secrets.enc.json', async () => {
      if (process.platform === 'win32') {
        return;
      }

      const userDataDir = await createTempUserDataDir();
      const secretStore = new SecretStore(userDataDir, createMockSafeStorage(true));

      await secretStore.setWorldSecrets('smp-2026', {
        accessKeyId: 'key-1',
        secretAccessKey: 'secret-1',
      });

      const fileStat = await stat(secretStore.secretsPath);
      expect(fileStat.mode & 0o777).toBe(0o600);

      await secretStore.setWorldSecrets('other-world', {
        accessKeyId: 'key-2',
        secretAccessKey: 'secret-2',
      });
      await secretStore.deleteWorldSecrets('other-world');

      const updatedStat = await stat(secretStore.secretsPath);
      expect(updatedStat.mode & 0o777).toBe(0o600);

      const entries = await readdir(userDataDir);
      expect(entries).toEqual(['secrets.enc.json']);
    });

    it('throws KEYRING_UNAVAILABLE and writes NO file when encryption is unavailable', async () => {
      const userDataDir = await createTempUserDataDir();
      const unavailableAdapter: SafeStorageAdapter = {
        isEncryptionAvailable: vi.fn(() => false),
        encryptString: vi.fn(() => Buffer.from('should-not-be-called')),
        decryptString: vi.fn(() => 'should-not-be-called'),
      };
      const secretStore = new SecretStore(userDataDir, unavailableAdapter);

      expect(secretStore.isAvailable()).toBe(false);

      await expect(
        secretStore.setWorldSecrets('smp-2026', {
          accessKeyId: 'r2-key',
          secretAccessKey: 'r2-secret',
          playitSecretKey: 'playit-secret',
        }),
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof WorldPassError &&
          err.code === 'KEYRING_UNAVAILABLE' &&
          /keyring/i.test(err.message),
      );

      expect(existsSync(secretStore.secretsPath)).toBe(false);
      expect(await readdir(userDataDir)).toEqual([]);
      expect(unavailableAdapter.encryptString).not.toHaveBeenCalled();

      await expect(secretStore.getWorldSecrets('smp-2026')).rejects.toMatchObject({
        code: 'KEYRING_UNAVAILABLE',
      });
      expect(unavailableAdapter.decryptString).not.toHaveBeenCalled();
    });

    it('refuses to decrypt existing secrets when keyring becomes unavailable', async () => {
      const userDataDir = await createTempUserDataDir();
      const writableStore = new SecretStore(userDataDir, createMockSafeStorage(true));
      await writableStore.setWorldSecrets('smp-2026', {
        accessKeyId: 'r2-key',
        secretAccessKey: 'r2-secret',
      });

      const lockedAdapter = createMockSafeStorage(false);
      const lockedStore = new SecretStore(userDataDir, lockedAdapter);

      await expect(lockedStore.getWorldSecrets('smp-2026')).rejects.toMatchObject({
        code: 'KEYRING_UNAVAILABLE',
      });
    });

    it('surfaces DECRYPTION_FAILED when ciphertext is corrupted', async () => {
      const userDataDir = await createTempUserDataDir();
      await mkdir(userDataDir, { recursive: true });

      const secretStore = new SecretStore(userDataDir, createMockSafeStorage(true));
      await writeFile(
        secretStore.secretsPath,
        JSON.stringify({
          schemaVersion: SCHEMA_VERSION,
          worlds: {
            'smp-2026': Buffer.from('not-valid-json-after-xor', 'utf8').toString('base64'),
          },
        }),
        'utf8',
      );

      await expect(secretStore.getWorldSecrets('smp-2026')).rejects.toMatchObject({
        code: 'DECRYPTION_FAILED',
      });
    });

    it('reports unavailable safely when createElectronSafeStorageAdapter runs outside Electron', () => {
      const adapter = createElectronSafeStorageAdapter();
      expect(adapter.isEncryptionAvailable()).toBe(false);
      expect(adapter.getSelectedStorageBackend?.()).toBe('unknown');
      expect(() => adapter.encryptString('secret')).toThrowError(WorldPassError);
      expect(() => adapter.decryptString(Buffer.from('cipher'))).toThrowError(WorldPassError);
    });

    it('fails closed on Linux when safeStorage selects basic_text or unknown backend', async () => {
      const platformSpy = vi.spyOn(process, 'platform', 'get').mockReturnValue('linux');
      try {
        for (const unsafeBackend of ['basic_text', 'unknown']) {
          const userDataDir = await createTempUserDataDir();
          const adapter: SafeStorageAdapter = {
            ...createMockSafeStorage(true),
            getSelectedStorageBackend: () => unsafeBackend,
          };
          const store = new SecretStore(userDataDir, adapter);

          expect(store.isAvailable()).toBe(false);
          await expect(
            store.setWorldSecrets('smp-2026', {
              accessKeyId: 'key',
              secretAccessKey: 'secret',
            }),
          ).rejects.toMatchObject({ code: 'KEYRING_UNAVAILABLE' });
        }

        const safeDir = await createTempUserDataDir();
        const safeAdapter: SafeStorageAdapter = {
          ...createMockSafeStorage(true),
          getSelectedStorageBackend: () => 'gnome_libsecret',
        };
        const safeStore = new SecretStore(safeDir, safeAdapter);
        expect(safeStore.isAvailable()).toBe(true);
        await safeStore.setWorldSecrets('smp-2026', {
          accessKeyId: 'key',
          secretAccessKey: 'secret',
        });
        expect(await safeStore.getWorldSecrets('smp-2026')).toEqual({
          accessKeyId: 'key',
          secretAccessKey: 'secret',
        });
      } finally {
        platformSpy.mockRestore();
      }
    });

    it('serializes concurrent setWorldSecrets calls without losing entries', async () => {
      const userDataDir = await createTempUserDataDir();
      const secretStore = new SecretStore(userDataDir, createMockSafeStorage(true));

      const worldIds = ['world-1', 'world-2', 'world-3', 'world-4', 'world-5'];
      await Promise.all(
        worldIds.map((worldId) =>
          secretStore.setWorldSecrets(worldId, {
            accessKeyId: `key-${worldId}`,
            secretAccessKey: `secret-${worldId}`,
          }),
        ),
      );

      for (const worldId of worldIds) {
        expect(await secretStore.getWorldSecrets(worldId)).toEqual({
          accessKeyId: `key-${worldId}`,
          secretAccessKey: `secret-${worldId}`,
        });
      }
    });

    it('quarantines corrupted secrets.enc.json and recovers on setWorldSecrets and deleteWorldSecrets while getWorldSecrets still throws ValidationError', async () => {
      const userDataDir = await createTempUserDataDir();
      const secretStore = new SecretStore(userDataDir, createMockSafeStorage(true));

      // Write malformed JSON to secrets.enc.json
      await writeFile(secretStore.secretsPath, '{ broken json !!!', 'utf8');

      // getWorldSecrets must still surface ValidationError
      await expect(secretStore.getWorldSecrets('smp-2026')).rejects.toBeInstanceOf(ValidationError);

      // setWorldSecrets must quarantine the broken file and recover cleanly
      await secretStore.setWorldSecrets('smp-2026', {
        accessKeyId: 'recovered-key',
        secretAccessKey: 'recovered-secret',
      });

      expect(await secretStore.getWorldSecrets('smp-2026')).toEqual({
        accessKeyId: 'recovered-key',
        secretAccessKey: 'recovered-secret',
      });
      const entriesAfterSet = await readdir(userDataDir);
      expect(entriesAfterSet).toContain('secrets.enc.json');
      expect(entriesAfterSet.some((name) => name.startsWith('secrets.enc.json.corrupt-'))).toBe(
        true,
      );

      // Corrupt schema on disk and verify deleteWorldSecrets also quarantines and re-initializes
      await writeFile(
        secretStore.secretsPath,
        JSON.stringify({ schemaVersion: 999, worlds: {} }),
        'utf8',
      );
      await expect(secretStore.getWorldSecrets('smp-2026')).rejects.toBeInstanceOf(ValidationError);

      await secretStore.deleteWorldSecrets('smp-2026');
      expect(await secretStore.getWorldSecrets('smp-2026')).toBeNull();
      const entriesAfterDelete = await readdir(userDataDir);
      expect(
        entriesAfterDelete.filter((name) => name.startsWith('secrets.enc.json.corrupt-')).length,
      ).toBeGreaterThanOrEqual(1);
    });

    it('avoids Object.prototype collisions for worldId="constructor" and rejects unsafe playitSecretKey', async () => {
      const userDataDir = await createTempUserDataDir();
      const secretStore = new SecretStore(userDataDir, createMockSafeStorage(true));

      await secretStore.setWorldSecrets('other-world', {
        accessKeyId: 'key-1',
        secretAccessKey: 'secret-1',
      });

      // Must NOT resolve Object.prototype.constructor as a secret entry!
      expect(await secretStore.getWorldSecrets('constructor')).toBeNull();
      await expect(secretStore.deleteWorldSecrets('constructor')).resolves.toBeUndefined();

      // Storing and reading an actual "constructor" worldId works safely.
      await secretStore.setWorldSecrets('constructor', {
        accessKeyId: 'ctor-key',
        secretAccessKey: 'ctor-secret',
        playitSecretKey: 'valid-playit-key',
      });
      expect(await secretStore.getWorldSecrets('constructor')).toEqual({
        accessKeyId: 'ctor-key',
        secretAccessKey: 'ctor-secret',
        playitSecretKey: 'valid-playit-key',
      });
      await secretStore.deleteWorldSecrets('constructor');
      expect(await secretStore.getWorldSecrets('constructor')).toBeNull();

      // Unsafe playitSecretKey (CLI flag injection / whitespace / control chars) must be rejected.
      for (const badKey of ['--secret_path=/etc/passwd', '-h', 'bad key', 'key\nval']) {
        await expect(
          secretStore.setWorldSecrets('smp-2026', {
            accessKeyId: 'key-1',
            secretAccessKey: 'secret-1',
            playitSecretKey: badKey,
          }),
        ).rejects.toBeInstanceOf(ValidationError);
      }
    });
  });
});
