import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  INVITE_MAX_INPUT_BYTES,
  IPC_CHANNELS,
  SCHEMA_VERSION,
  ValidationError,
  WorldPassError,
  serializeIpcError,
  type InvitePayload,
  type IpcResult,
  type IpcUpdateInfo,
  type IpcUpdateProgress,
  type LocalConfig,
} from '../../src/shared';
import { ConfigStore, SecretStore, type SafeStorageAdapter } from '../../src/main/config';
import type {
  HostControllerSnapshot,
  HostLogEntry,
  HostState,
  HostWarning,
} from '../../src/main/controller';
import { decodeInviteCode, encodeInviteCode, encryptInvite } from '../../src/main/crypto';
import {
  registerIpcHandlers,
  type DialogLike,
  type HostControllerLike,
  type IpcMainLike,
  type MainWindowLike,
} from '../../src/main/ipc';
import { assertPlatformValidServerDir } from '../../src/main/ipc/handlers';
import type { PutObjectOptions, PutObjectResult } from '../../src/main/storage/adapter';
import { InMemoryStorageAdapter } from '../../src/main/storage/memory-adapter';
import {
  listSnapshots,
  updateSnapshotNote,
  uploadSnapshot,
  type SnapshotLockGuard,
  type UploadSnapshotResult,
} from '../../src/main/sync';

const tempDirs: string[] = [];

async function makeTempDir(prefix = 'worldpass-ipc-test-'): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

function createFakeSafeStorage(available = true): SafeStorageAdapter {
  const prefix = 'enc:';
  return {
    isEncryptionAvailable: () => available,
    encryptString: (plainText: string) => Buffer.from(`${prefix}${plainText}`, 'utf8'),
    decryptString: (encrypted: Buffer) => {
      const text = encrypted.toString('utf8');
      if (!text.startsWith(prefix)) {
        throw new Error('corrupt ciphertext');
      }
      return text.slice(prefix.length);
    },
  };
}

class FakeIpcMain implements IpcMainLike {
  readonly handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();

  handle(channel: string, listener: (event: unknown, ...args: unknown[]) => unknown): void {
    this.handlers.set(channel, listener);
  }

  removeHandler(channel: string): void {
    this.handlers.delete(channel);
  }

  async invoke<T>(channel: string, payload?: unknown, event: unknown = {}): Promise<IpcResult<T>> {
    const handler = this.handlers.get(channel);
    if (handler === undefined) {
      throw new Error(`No handler registered for channel "${channel}"`);
    }
    return (await handler(event, payload)) as IpcResult<T>;
  }
}

function createSnapshot(state: HostState = 'idle'): HostControllerSnapshot {
  return {
    state,
    worldId: 'smp-main',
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
}

function createMockHostController(initialState: HostState = 'idle') {
  let snapshot = createSnapshot(initialState);
  const stateListeners = new Set<(s: HostControllerSnapshot) => void>();
  const logListeners = new Set<(entry: HostLogEntry) => void>();
  const warningListeners = new Set<(warning: HostWarning) => void>();

  const fakeUploadResult: UploadSnapshotResult = {
    entry: {
      snapshotId: 'snap-1',
      epoch: 1,
      createdAt: '2026-01-01T00:00:00.000Z',
      createdBy: 'Alice',
      sizeBytes: 128,
      sha256: 'a'.repeat(64),
      pinned: false,
      driftFingerprint: null,
    },
    manifest: {
      schemaVersion: SCHEMA_VERSION,
      worldId: 'smp-main',
      snapshots: [],
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
    metadata: {
      schemaVersion: SCHEMA_VERSION,
      worldId: 'smp-main',
      displayName: 'SMP Main',
      latestSnapshotId: 'snap-1',
      latestEpoch: 1,
      driftFingerprint: null,
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
    prunedSnapshotIds: [],
    warnings: [],
  };

  const controller: HostControllerLike = {
    getSnapshot: vi.fn(() => snapshot),
    onStateChange: vi.fn((listener) => {
      stateListeners.add(listener);
      return () => {
        stateListeners.delete(listener);
      };
    }),
    onLog: vi.fn((listener) => {
      logListeners.add(listener);
      return () => {
        logListeners.delete(listener);
      };
    }),
    onWarning: vi.fn((listener) => {
      warningListeners.add(listener);
      return () => {
        warningListeners.delete(listener);
      };
    }),
    startHosting: vi.fn(async () => {
      snapshot = createSnapshot('hosting');
    }),
    stopAndUpload: vi.fn(async () => fakeUploadResult),
    retryUpload: vi.fn(async () => fakeUploadResult),
    resolveConflict: vi.fn(async () => {
      snapshot = createSnapshot('hosting');
    }),
    sendCommand: vi.fn(),
    forceKill: vi.fn(async () => undefined),
    acceptEula: vi.fn(async () => undefined),
    resetFromErrorOrFenced: vi.fn(async () => {
      snapshot = createSnapshot('idle');
    }),
    cancelConflict: vi.fn(async () => {
      snapshot = createSnapshot('idle');
    }),
    refreshStatus: vi.fn(async () => snapshot),
    runExclusiveRestore: async <T>(fn: () => Promise<T>): Promise<T> => {
      return await fn();
    },
    clearWorldScopedState: vi.fn(),
  };

  return {
    controller,
    fakeUploadResult,
    setState(next: HostState) {
      snapshot = createSnapshot(next);
    },
    emitState(next: HostControllerSnapshot) {
      snapshot = next;
      for (const listener of stateListeners) {
        listener(next);
      }
    },
    emitLog(entry: HostLogEntry) {
      for (const listener of logListeners) {
        listener(entry);
      }
    },
    emitWarning(warning: HostWarning) {
      for (const listener of warningListeners) {
        listener(warning);
      }
    },
    listenerCounts: () => ({
      state: stateListeners.size,
      log: logListeners.size,
      warning: warningListeners.size,
    }),
  };
}

function createLockGuard(epoch = 1): SnapshotLockGuard {
  return {
    epoch,
    async assertHeld() {
      // held
    },
  };
}

async function seedServerDir(dir: string, levelContent: string): Promise<void> {
  await mkdir(path.join(dir, 'world'), { recursive: true });
  await writeFile(path.join(dir, 'server.jar'), 'jar-bytes');
  await writeFile(path.join(dir, 'server.properties'), 'level-name=world\n');
  await writeFile(path.join(dir, 'world', 'level.dat'), levelContent);
}

describe('serializeIpcError', () => {
  it('maps WorldPassError, ZodError, generic Error, and unknown values cleanly', () => {
    expect(serializeIpcError(new WorldPassError('LOCK_LOST', 'lost lock'))).toEqual({
      code: 'LOCK_LOST',
      message: 'lost lock',
    });

    expect(serializeIpcError(new ValidationError('bad input'))).toEqual({
      code: 'VALIDATION_ERROR',
      message: 'bad input',
    });

    const parsed = z.object({ name: z.string().min(3) }).safeParse({ name: 'a' });
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      const serialized = serializeIpcError(parsed.error);
      expect(serialized.code).toBe('VALIDATION_ERROR');
      expect(serialized.message).toContain('name');
    }

    expect(serializeIpcError(new Error('boom'))).toEqual({
      code: 'INTERNAL_ERROR',
      message: 'boom',
    });

    expect(serializeIpcError('raw-string')).toEqual({
      code: 'INTERNAL_ERROR',
      message: 'raw-string',
    });
  });
});

describe('listSnapshots & updateSnapshotNote', () => {
  it('returns empty array when manifest is missing and sorts newest-first when present', async () => {
    const adapter = new InMemoryStorageAdapter({
      now: () => new Date('2026-01-01T00:00:00.000Z'),
    });
    expect(await listSnapshots({ adapter, worldId: 'smp-main' })).toEqual([]);

    const serverDir = await makeTempDir('worldpass-srv-');
    await seedServerDir(serverDir, 'v1');

    let currentMs = Date.parse('2026-01-01T00:00:00.000Z');
    const timedAdapter = new InMemoryStorageAdapter({
      now: () => new Date(currentMs),
    });

    await uploadSnapshot({
      adapter: timedAdapter,
      worldId: 'smp-main',
      snapshotId: 'snap-older',
      serverDir,
      createdBy: 'Alice',
      lockGuard: createLockGuard(1),
    });

    currentMs = Date.parse('2026-01-02T00:00:00.000Z');
    await uploadSnapshot({
      adapter: timedAdapter,
      worldId: 'smp-main',
      snapshotId: 'snap-newer',
      serverDir,
      createdBy: 'Bob',
      lockGuard: createLockGuard(2),
    });

    const listed = await listSnapshots({ adapter: timedAdapter, worldId: 'smp-main' });
    expect(listed.map((e) => e.snapshotId)).toEqual(['snap-newer', 'snap-older']);
  });

  it('updates, clears, validates length, and retries CAS on updateSnapshotNote', async () => {
    const serverDir = await makeTempDir('worldpass-srv-');
    await seedServerDir(serverDir, 'v1');

    const adapter = new InMemoryStorageAdapter({
      now: () => new Date('2026-01-01T00:00:00.000Z'),
    });

    await uploadSnapshot({
      adapter,
      worldId: 'smp-main',
      snapshotId: 'snap-1',
      serverDir,
      createdBy: 'Alice',
      lockGuard: createLockGuard(1),
    });

    // Rejects > 280 chars
    await expect(
      updateSnapshotNote({
        adapter,
        worldId: 'smp-main',
        snapshotId: 'snap-1',
        note: 'x'.repeat(281),
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

    // Inject one CAS conflict to verify retry loop
    let injectedConflict = false;
    const origPut = adapter.putObject.bind(adapter);
    adapter.putObject = async (
      key: string,
      body: Uint8Array,
      options?: PutObjectOptions,
    ): Promise<PutObjectResult> => {
      if (!injectedConflict && key.endsWith('manifest.json') && options?.ifMatch !== undefined) {
        injectedConflict = true;
        throw new WorldPassError('STORAGE_PRECONDITION_FAILED', 'simulated race');
      }
      return origPut(key, body, options);
    };

    const updated = await updateSnapshotNote({
      adapter,
      worldId: 'smp-main',
      snapshotId: 'snap-1',
      note: 'Before Ender Dragon',
    });
    expect(injectedConflict).toBe(true);
    expect(updated.snapshots[0]?.note).toBe('Before Ender Dragon');

    // Clearing note with null removes the note property
    const cleared = await updateSnapshotNote({
      adapter,
      worldId: 'smp-main',
      snapshotId: 'snap-1',
      note: null,
    });
    expect(cleared.snapshots[0]?.note).toBeUndefined();
  });
});

describe('registerIpcHandlers', () => {
  it('handles state, host lifecycle, validation errors, push events, and dispose', async () => {
    const userDataDir = await makeTempDir('worldpass-user-');
    const ipcMain = new FakeIpcMain();
    const sentEvents: Array<{ channel: string; payload: unknown }> = [];
    let destroyed = false;
    const mainWindow: MainWindowLike = {
      isDestroyed: () => destroyed,
      webContents: {
        send: (channel, payload) => {
          sentEvents.push({ channel, payload });
        },
      },
    };
    const dialog: DialogLike = {
      showOpenDialog: vi.fn(async () => ({ canceled: false, filePaths: ['/picked/path'] })),
    };

    const mock = createMockHostController('idle');
    const configStore = new ConfigStore(userDataDir);
    const secretStore = new SecretStore(userDataDir, createFakeSafeStorage(true));

    const registration = registerIpcHandlers({
      ipcMain,
      dialog,
      hostController: mock.controller,
      configStore,
      secretStore,
      getMainWindow: () => mainWindow,
    });

    // state:get
    const stateRes = await ipcMain.invoke<HostControllerSnapshot>(IPC_CHANNELS.stateGet);
    expect(stateRes.ok).toBe(true);
    if (stateRes.ok) {
      expect(stateRes.data.state).toBe('idle');
    }

    // host:start with strict Zod validation
    const invalidStart = await ipcMain.invoke(IPC_CHANNELS.hostStart, {
      worldId: 'INVALID WORLD ID!',
    });
    expect(invalidStart).toEqual({
      ok: false,
      error: expect.objectContaining({ code: 'VALIDATION_ERROR' }),
    });

    const extraFieldStart = await ipcMain.invoke(IPC_CHANNELS.hostStart, {
      worldId: 'smp-main',
      unexpectedField: true,
    });
    expect(extraFieldStart.ok).toBe(false);
    if (!extraFieldStart.ok) {
      expect(extraFieldStart.error.code).toBe('VALIDATION_ERROR');
    }

    const startRes = await ipcMain.invoke<HostControllerSnapshot>(IPC_CHANNELS.hostStart, {
      worldId: 'smp-main',
    });
    expect(startRes.ok).toBe(true);
    expect(mock.controller.startHosting).toHaveBeenCalledWith({ worldId: 'smp-main' });

    // host:forceTakeover passes force: true
    const takeoverRes = await ipcMain.invoke(IPC_CHANNELS.hostForceTakeover, {
      worldId: 'smp-main',
    });
    expect(takeoverRes.ok).toBe(true);
    expect(mock.controller.startHosting).toHaveBeenLastCalledWith({
      worldId: 'smp-main',
      force: true,
    });

    // host:resolveConflict
    const invalidResolve = await ipcMain.invoke(IPC_CHANNELS.hostResolveConflict, {
      resolution: 'delete_everything',
    });
    expect(invalidResolve.ok).toBe(false);
    const resolveRes = await ipcMain.invoke(IPC_CHANNELS.hostResolveConflict, {
      resolution: 'use_cloud',
    });
    expect(resolveRes.ok).toBe(true);
    expect(mock.controller.resolveConflict).toHaveBeenCalledWith('use_cloud');

    // host:sendCommand
    const emptyCmd = await ipcMain.invoke(IPC_CHANNELS.hostSendCommand, { command: '' });
    expect(emptyCmd.ok).toBe(false);
    const cmdRes = await ipcMain.invoke(IPC_CHANNELS.hostSendCommand, { command: 'say hello' });
    expect(cmdRes.ok).toBe(true);
    expect(mock.controller.sendCommand).toHaveBeenCalledWith('say hello');

    // host:stop, host:retryUpload, host:forceKill, host:acceptEula
    expect((await ipcMain.invoke(IPC_CHANNELS.hostStop, { note: 'bye', pinned: true })).ok).toBe(
      true,
    );
    expect(mock.controller.stopAndUpload).toHaveBeenCalledWith({ note: 'bye', pinned: true });

    expect((await ipcMain.invoke(IPC_CHANNELS.hostRetryUpload, { note: 'retry' })).ok).toBe(true);
    expect(mock.controller.retryUpload).toHaveBeenCalledWith({ note: 'retry' });

    expect((await ipcMain.invoke(IPC_CHANNELS.hostForceKill)).ok).toBe(true);
    expect(mock.controller.forceKill).toHaveBeenCalledTimes(1);

    expect((await ipcMain.invoke(IPC_CHANNELS.hostAcceptEula, { worldId: 'smp-main' })).ok).toBe(
      true,
    );
    expect(mock.controller.acceptEula).toHaveBeenCalledWith('smp-main');

    // Push events forwarded when window alive, skipped when destroyed
    const nextSnap = createSnapshot('hosting');
    mock.emitState(nextSnap);
    mock.emitLog({
      source: 'minecraft',
      stream: 'stdout',
      line: 'Done (1.2s)!',
      timestamp: '2026-01-01T00:00:00.000Z',
    });
    mock.emitWarning({ code: 'DRIFT_DETECTED', message: 'Mods differ' });
    expect(sentEvents.map((e) => e.channel)).toEqual([
      IPC_CHANNELS.stateChanged,
      IPC_CHANNELS.stateLog,
      IPC_CHANNELS.stateWarning,
    ]);

    destroyed = true;
    mock.emitState(createSnapshot('idle'));
    expect(sentEvents).toHaveLength(3);

    // dispose removes all handlers and unsubscribes listeners
    registration.dispose();
    expect(ipcMain.handlers.size).toBe(0);
    expect(mock.listenerCounts()).toEqual({ state: 0, log: 0, warning: 0 });
  });

  it('handles snapshots channels and blocks snapshots:restore while hosting', async () => {
    const userDataDir = await makeTempDir('worldpass-user-');
    const serverDir = await makeTempDir('worldpass-server-');
    await seedServerDir(serverDir, 'original-level');

    const adapter = new InMemoryStorageAdapter({
      now: () => new Date('2026-01-01T00:00:00.000Z'),
    });

    await uploadSnapshot({
      adapter,
      worldId: 'smp-main',
      snapshotId: 'snap-1',
      serverDir,
      createdBy: 'Alice',
      lockGuard: createLockGuard(1),
    });

    // Mutate local level.dat so we can verify restore overwrites it
    await writeFile(path.join(serverDir, 'world', 'level.dat'), 'modified-level');

    const configStore = new ConfigStore(userDataDir);
    const secretStore = new SecretStore(userDataDir, createFakeSafeStorage(true));
    await secretStore.setWorldSecrets('smp-main', {
      accessKeyId: 'ak-test',
      secretAccessKey: 'sk-test',
    });
    await configStore.upsertWorld({
      worldId: 'smp-main',
      displayName: 'SMP Main',
      serverDir,
      r2: { accountId: 'acc-1', bucket: 'bucket-1' },
    });
    await configStore.selectWorld('smp-main');

    const ipcMain = new FakeIpcMain();
    const mock = createMockHostController('hosting');
    const dialog: DialogLike = {
      showOpenDialog: vi.fn(async () => ({ canceled: true, filePaths: [] })),
    };

    const registration = registerIpcHandlers({
      ipcMain,
      dialog,
      hostController: mock.controller,
      configStore,
      secretStore,
      createStorageAdapter: () => adapter,
      getMainWindow: () => null,
      now: () => new Date('2026-01-02T00:00:00.000Z'),
    });

    // snapshots:list
    const listRes = await ipcMain.invoke<Array<{ snapshotId: string }>>(IPC_CHANNELS.snapshotsList);
    expect(listRes.ok).toBe(true);
    if (listRes.ok) {
      expect(listRes.data.map((s) => s.snapshotId)).toEqual(['snap-1']);
    }

    // snapshots:setPinned
    const pinRes = await ipcMain.invoke(IPC_CHANNELS.snapshotsSetPinned, {
      snapshotId: 'snap-1',
      pinned: true,
    });
    expect(pinRes.ok).toBe(true);

    // snapshots:updateNote
    const noteRes = await ipcMain.invoke(IPC_CHANNELS.snapshotsUpdateNote, {
      snapshotId: 'snap-1',
      note: 'Checkpoint 1',
    });
    expect(noteRes.ok).toBe(true);

    // snapshots:restore rejected while hosting
    const blockedRestore = await ipcMain.invoke(IPC_CHANNELS.snapshotsRestore, {
      snapshotId: 'snap-1',
    });
    expect(blockedRestore.ok).toBe(false);
    if (!blockedRestore.ok) {
      expect(blockedRestore.error.code).toBe('INVALID_STATE_TRANSITION');
    }

    // snapshots:restore succeeds when idle and updates config sync state
    mock.setState('idle');
    const restoreRes = await ipcMain.invoke(IPC_CHANNELS.snapshotsRestore, {
      snapshotId: 'snap-1',
      backupExisting: true,
    });
    expect(restoreRes.ok).toBe(true);
    expect(await readFile(path.join(serverDir, 'world', 'level.dat'), 'utf8')).toBe(
      'original-level',
    );

    const updatedConfig = await configStore.load();
    expect(updatedConfig.worlds[0]?.lastSyncedSnapshotId).toBe('snap-1');
    expect(updatedConfig.worlds[0]?.lastSyncedEpoch).toBe(1);

    registration.dispose();
  });

  it('imports WP1 & JSON invites without leaking secrets, enforces KEYRING_UNAVAILABLE, and exports invites', async () => {
    const userDataDir = await makeTempDir('worldpass-user-');
    const serverDir = await makeTempDir('worldpass-server-');

    const invitePayload: InvitePayload = {
      schemaVersion: SCHEMA_VERSION,
      worldId: 'smp-friends',
      worldDisplayName: 'Friends SMP',
      r2: {
        accountId: 'acc-123',
        bucket: 'worldpass-bucket',
        accessKeyId: 'SUPER_SECRET_AK',
        secretAccessKey: 'SUPER_SECRET_SK',
      },
      playitSecretKey: 'SUPER_SECRET_PLAYIT',
      createdAt: '2026-01-01T00:00:00.000Z',
    };

    const wp1Code = await encodeInviteCode(invitePayload, 'strong-passphrase');
    const jsonEnvelope = JSON.stringify(await encryptInvite(invitePayload, 'strong-passphrase'));

    const ipcMain = new FakeIpcMain();
    const mock = createMockHostController('idle');
    const dialog: DialogLike = {
      showOpenDialog: vi
        .fn<DialogLike['showOpenDialog']>()
        .mockResolvedValueOnce({ canceled: false, filePaths: ['/my/server'] })
        .mockResolvedValueOnce({ canceled: true, filePaths: [] }),
    };

    // 1. Keyring unavailable must fail with KEYRING_UNAVAILABLE and not write config
    const unavailableConfigStore = new ConfigStore(userDataDir);
    const unavailableSecretStore = new SecretStore(userDataDir, createFakeSafeStorage(false));
    const regUnavailable = registerIpcHandlers({
      ipcMain,
      dialog,
      hostController: mock.controller,
      configStore: unavailableConfigStore,
      secretStore: unavailableSecretStore,
      getMainWindow: () => null,
    });

    const keyringFail = await ipcMain.invoke(IPC_CHANNELS.worldsImportInvite, {
      invite: wp1Code,
      passphrase: 'strong-passphrase',
      serverDir,
    });
    expect(keyringFail.ok).toBe(false);
    if (!keyringFail.ok) {
      expect(keyringFail.error.code).toBe('KEYRING_UNAVAILABLE');
    }
    expect((await unavailableConfigStore.load()).worlds).toHaveLength(0);
    regUnavailable.dispose();

    // 2. Keyring available: import WP1 code, verify sanitized return & stored secrets
    const configStore = new ConfigStore(userDataDir);
    const secretStore = new SecretStore(userDataDir, createFakeSafeStorage(true));
    const reg = registerIpcHandlers({
      ipcMain,
      dialog,
      hostController: mock.controller,
      configStore,
      secretStore,
      getMainWindow: () => null,
      now: () => new Date('2026-02-01T00:00:00.000Z'),
    });

    const importWp1 = await ipcMain.invoke(IPC_CHANNELS.worldsImportInvite, {
      invite: wp1Code,
      passphrase: 'strong-passphrase',
      serverDir,
    });
    expect(importWp1.ok).toBe(true);
    const serializedImport = JSON.stringify(importWp1);
    expect(serializedImport).not.toContain('SUPER_SECRET_AK');
    expect(serializedImport).not.toContain('SUPER_SECRET_SK');
    expect(serializedImport).not.toContain('SUPER_SECRET_PLAYIT');

    const storedSecrets = await secretStore.getWorldSecrets('smp-friends');
    expect(storedSecrets).toEqual({
      accessKeyId: 'SUPER_SECRET_AK',
      secretAccessKey: 'SUPER_SECRET_SK',
      playitSecretKey: 'SUPER_SECRET_PLAYIT',
    });

    // 3. Import raw JSON envelope string as well
    const importJson = await ipcMain.invoke(IPC_CHANNELS.worldsImportInvite, {
      invite: jsonEnvelope,
      passphrase: 'strong-passphrase',
      serverDir,
    });
    expect(importJson.ok).toBe(true);

    // 3b. Import from a .worldpass file path on disk (picked via native file dialog)
    const inviteFilePath = path.join(serverDir, 'smp-friends.worldpass');
    await writeFile(inviteFilePath, wp1Code, 'utf8');
    const importFile = await ipcMain.invoke(IPC_CHANNELS.worldsImportInvite, {
      invite: inviteFilePath,
      passphrase: 'strong-passphrase',
      serverDir,
    });
    expect(importFile.ok).toBe(true);

    // 4. Export invite validates min 8-char passphrase and round-trips cleanly
    const shortExport = await ipcMain.invoke(IPC_CHANNELS.worldsExportInvite, {
      passphrase: 'short',
    });
    expect(shortExport.ok).toBe(false);
    if (!shortExport.ok) {
      expect(shortExport.error.code).toBe('VALIDATION_ERROR');
    }

    const exported = await ipcMain.invoke<{ inviteCode: string }>(IPC_CHANNELS.worldsExportInvite, {
      passphrase: 'export-passphrase',
    });
    expect(exported.ok).toBe(true);
    if (exported.ok) {
      expect(exported.data.inviteCode.startsWith('WP1.')).toBe(true);
      const decoded = await decodeInviteCode(exported.data.inviteCode, 'export-passphrase');
      expect(decoded.worldId).toBe('smp-friends');
      expect(decoded.r2.accessKeyId).toBe('SUPER_SECRET_AK');
      expect(decoded.playitSecretKey).toBe('SUPER_SECRET_PLAYIT');
    }

    // 5. config:get, config:save, worlds:select, dialog:pickDirectory, dialog:pickFile
    const loadedConfig = await ipcMain.invoke<LocalConfig>(IPC_CHANNELS.configGet);
    expect(loadedConfig.ok).toBe(true);
    if (loadedConfig.ok) {
      const saved = await ipcMain.invoke<LocalConfig>(IPC_CHANNELS.configSave, {
        ...loadedConfig.data,
        displayName: 'NewHostName',
      });
      expect(saved.ok).toBe(true);
      if (saved.ok) {
        expect(saved.data.displayName).toBe('NewHostName');
      }
    }

    const selected = await ipcMain.invoke<LocalConfig>(IPC_CHANNELS.worldsSelect, {
      worldId: null,
    });
    expect(selected.ok).toBe(true);
    if (selected.ok) {
      expect(selected.data.activeWorldId).toBeNull();
    }

    const pickedDir = await ipcMain.invoke<string | null>(IPC_CHANNELS.dialogPickDirectory, {
      title: 'Pick Server Dir',
    });
    expect(pickedDir).toEqual({ ok: true, data: '/my/server' });

    const pickedFile = await ipcMain.invoke<string | null>(IPC_CHANNELS.dialogPickFile, {
      title: 'Pick Java',
      filters: [{ name: 'Executables', extensions: ['exe', 'bin'] }],
    });
    expect(pickedFile).toEqual({ ok: true, data: null });

    reg.dispose();
  });

  it('wires host:reset, host:cancelConflict, host:refreshStatus, worlds:setSecrets, sender checks, state guards, and invite path restrictions', async () => {
    const userDataDir = await makeTempDir('worldpass-user-');
    const serverDir = await makeTempDir('worldpass-server-');
    const configStore = new ConfigStore(userDataDir);
    const secretStore = new SecretStore(userDataDir, createFakeSafeStorage(true));
    await configStore.upsertWorld({
      worldId: 'smp-main',
      displayName: 'SMP Main',
      serverDir,
      r2: { accountId: 'acc-1', bucket: 'bucket-1' },
    });
    await configStore.selectWorld('smp-main');

    const ipcMain = new FakeIpcMain();
    const mock = createMockHostController('idle');
    const mainWindow: MainWindowLike = {
      isDestroyed: () => false,
      webContents: {
        send: vi.fn(),
      },
    };
    const dialog: DialogLike = {
      showOpenDialog: vi.fn(async () => ({ canceled: true, filePaths: [] })),
    };

    const reg = registerIpcHandlers({
      ipcMain,
      dialog,
      hostController: mock.controller,
      configStore,
      secretStore,
      getMainWindow: () => mainWindow,
    });

    // Sender verification rejects foreign webContents and accepts mainWindow.webContents
    const unauthorized = await ipcMain.invoke(IPC_CHANNELS.stateGet, undefined, {
      sender: { send: vi.fn() },
    });
    expect(unauthorized.ok).toBe(false);
    if (!unauthorized.ok) {
      expect(unauthorized.error.code).toBe('VALIDATION_ERROR');
      expect(unauthorized.error.message).toContain('unauthorized sender');
    }

    const authorized = await ipcMain.invoke(IPC_CHANNELS.stateGet, undefined, {
      sender: mainWindow.webContents,
    });
    expect(authorized.ok).toBe(true);

    // New host channels
    expect((await ipcMain.invoke(IPC_CHANNELS.hostReset)).ok).toBe(true);
    expect(mock.controller.resetFromErrorOrFenced).toHaveBeenCalledTimes(1);

    expect((await ipcMain.invoke(IPC_CHANNELS.hostCancelConflict)).ok).toBe(true);
    expect(mock.controller.cancelConflict).toHaveBeenCalledTimes(1);

    expect((await ipcMain.invoke(IPC_CHANNELS.hostRefreshStatus, { worldId: 'smp-main' })).ok).toBe(
      true,
    );
    expect(mock.controller.refreshStatus).toHaveBeenCalledWith('smp-main');

    // worlds:setSecrets stores secrets without returning them
    const setSecretsRes = await ipcMain.invoke(IPC_CHANNELS.worldsSetSecrets, {
      worldId: 'smp-main',
      accessKeyId: 'NEW_AK_123',
      secretAccessKey: 'NEW_SK_456',
      playitSecretKey: 'NEW_PLAYIT_789',
    });
    expect(setSecretsRes.ok).toBe(true);
    expect(JSON.stringify(setSecretsRes)).not.toContain('NEW_SK_456');
    expect(await secretStore.getWorldSecrets('smp-main')).toEqual({
      accessKeyId: 'NEW_AK_123',
      secretAccessKey: 'NEW_SK_456',
      playitSecretKey: 'NEW_PLAYIT_789',
    });

    // worlds:setSecrets rejects unconfigured world
    const missingWorldSecrets = await ipcMain.invoke(IPC_CHANNELS.worldsSetSecrets, {
      worldId: 'non-existent',
      accessKeyId: 'ak',
      secretAccessKey: 'sk',
    });
    expect(missingWorldSecrets.ok).toBe(false);
    if (!missingWorldSecrets.ok) {
      expect(missingWorldSecrets.error.code).toBe('WORLD_NOT_CONFIGURED');
    }

    // worlds:select calls clearWorldScopedState when idle
    const selectIdle = await ipcMain.invoke(IPC_CHANNELS.worldsSelect, { worldId: null });
    expect(selectIdle.ok).toBe(true);
    expect(mock.controller.clearWorldScopedState).toHaveBeenCalledWith(null);

    // State guards block mutating handlers while hosting
    mock.setState('hosting');
    const selectWhileHosting = await ipcMain.invoke(IPC_CHANNELS.worldsSelect, {
      worldId: 'smp-main',
    });
    expect(selectWhileHosting.ok).toBe(false);
    if (!selectWhileHosting.ok) {
      expect(selectWhileHosting.error.code).toBe('INVALID_STATE_TRANSITION');
    }

    const loadedCfg = await configStore.load();
    const saveWhileHosting = await ipcMain.invoke(IPC_CHANNELS.configSave, loadedCfg);
    expect(saveWhileHosting.ok).toBe(false);
    if (!saveWhileHosting.ok) {
      expect(saveWhileHosting.error.code).toBe('INVALID_STATE_TRANSITION');
    }

    const importSelectWhileHosting = await ipcMain.invoke(IPC_CHANNELS.worldsImportInvite, {
      invite: 'not-a-real-invite',
      passphrase: 'pass',
      serverDir,
      selectAfterImport: true,
    });
    expect(importSelectWhileHosting.ok).toBe(false);
    if (!importSelectWhileHosting.ok) {
      expect(importSelectWhileHosting.error.code).toBe('INVALID_STATE_TRANSITION');
    }

    // worlds:importInvite refuses to read non-.worldpass local files from disk
    mock.setState('idle');
    const nonInviteFile = path.join(serverDir, 'secret-file.txt');
    const invitePayload: InvitePayload = {
      schemaVersion: SCHEMA_VERSION,
      worldId: 'smp-blocked',
      worldDisplayName: 'Blocked',
      r2: {
        accountId: 'acc-blocked',
        bucket: 'bucket-blocked',
        accessKeyId: 'k',
        secretAccessKey: 's',
      },
      createdAt: '2026-01-01T00:00:00.000Z',
    };
    await writeFile(nonInviteFile, await encodeInviteCode(invitePayload, 'passphrase-123'), 'utf8');
    const blockedFileRead = await ipcMain.invoke(IPC_CHANNELS.worldsImportInvite, {
      invite: nonInviteFile,
      passphrase: 'passphrase-123',
      serverDir,
    });
    expect(blockedFileRead.ok).toBe(false);

    reg.dispose();
  });

  it('preserves persisted clientId & sync state in config:save, fails closed on sender/frame checks, and hardens worlds:importInvite', async () => {
    const userDataDir = await makeTempDir('worldpass-user-hardened-');
    const serverDir = await makeTempDir('worldpass-srv-hardened-');
    const ipcMain = new FakeIpcMain();
    const mock = createMockHostController('idle');
    const configStore = new ConfigStore(userDataDir);
    const secretStore = new SecretStore(userDataDir, createFakeSafeStorage(true));

    await configStore.save({
      schemaVersion: SCHEMA_VERSION,
      clientId: 'persisted-client-id',
      displayName: 'Alice',
      activeWorldId: 'smp-main',
      worlds: [
        {
          worldId: 'smp-main',
          displayName: 'SMP Main',
          serverDir,
          lastSyncedSnapshotId: 'snap-server-managed',
          lastSyncedEpoch: 42,
        },
      ],
    });

    const mainFrameToken = { id: 'main-frame' };
    const subFrameToken = { id: 'sub-frame' };
    let destroyed = false;
    let currentWindow: MainWindowLike | null = {
      isDestroyed: () => destroyed,
      webContents: {
        send: vi.fn(),
        mainFrame: mainFrameToken,
      },
    };

    const reg = registerIpcHandlers({
      ipcMain,
      dialog: {
        showOpenDialog: vi.fn(async () => ({ canceled: true, filePaths: [] })),
      },
      hostController: mock.controller,
      configStore,
      secretStore,
      getMainWindow: () => currentWindow,
    });

    // 1. config:save preserves persisted clientId and server-managed sync state for existing worlds
    const tamperedSave = await ipcMain.invoke<LocalConfig>(IPC_CHANNELS.configSave, {
      schemaVersion: SCHEMA_VERSION,
      clientId: 'spoofed-client-id',
      displayName: 'Alice Updated',
      activeWorldId: 'smp-main',
      worlds: [
        {
          worldId: 'smp-main',
          displayName: 'SMP Main Renamed',
          serverDir,
          lastSyncedSnapshotId: 'spoofed-snap',
          lastSyncedEpoch: 999,
        },
        {
          worldId: 'smp-new',
          displayName: 'New World',
          serverDir,
        },
      ],
    });
    expect(tamperedSave.ok).toBe(true);
    if (tamperedSave.ok) {
      expect(tamperedSave.data.clientId).toBe('persisted-client-id');
      expect(tamperedSave.data.displayName).toBe('Alice Updated');
      const mainWorld = tamperedSave.data.worlds.find((w) => w.worldId === 'smp-main');
      expect(mainWorld?.displayName).toBe('SMP Main Renamed');
      expect(mainWorld?.lastSyncedSnapshotId).toBe('snap-server-managed');
      expect(mainWorld?.lastSyncedEpoch).toBe(42);
      expect(tamperedSave.data.worlds.find((w) => w.worldId === 'smp-new')).toBeDefined();
    }

    // 2. Fail-closed assertAuthorizedSender: subframe, destroyed window, and null window rejected
    const wrongFrame = await ipcMain.invoke(IPC_CHANNELS.stateGet, undefined, {
      sender: currentWindow.webContents,
      senderFrame: subFrameToken,
    });
    expect(wrongFrame.ok).toBe(false);

    const rightFrame = await ipcMain.invoke(IPC_CHANNELS.stateGet, undefined, {
      sender: currentWindow.webContents,
      senderFrame: mainFrameToken,
    });
    expect(rightFrame.ok).toBe(true);

    destroyed = true;
    const afterDestroy = await ipcMain.invoke(IPC_CHANNELS.stateGet, undefined, {
      sender: currentWindow.webContents,
      senderFrame: mainFrameToken,
    });
    expect(afterDestroy.ok).toBe(false);

    const savedWindow = currentWindow;
    currentWindow = null;
    const whenNullWindow = await ipcMain.invoke(IPC_CHANNELS.stateGet, undefined, {
      sender: savedWindow.webContents,
    });
    expect(whenNullWindow.ok).toBe(false);

    destroyed = false;
    currentWindow = savedWindow;

    // 3. worlds:importInvite rejects symlinked .worldpass files and oversized .worldpass files
    const invitePayload: InvitePayload = {
      schemaVersion: SCHEMA_VERSION,
      worldId: 'smp-main',
      worldDisplayName: 'SMP Main Imported',
      r2: {
        accountId: 'acc-1',
        bucket: 'bucket-1',
        accessKeyId: 'ak-1',
        secretAccessKey: 'sk-1',
      },
      createdAt: '2026-01-01T00:00:00.000Z',
    };
    const validCode = await encodeInviteCode(invitePayload, 'passphrase-123');
    const realFile = path.join(serverDir, 'real.worldpass');
    await writeFile(realFile, validCode, 'utf8');
    const symlinkFile = path.join(serverDir, 'link.worldpass');
    await symlink(realFile, symlinkFile);

    const symlinkRes = await ipcMain.invoke(IPC_CHANNELS.worldsImportInvite, {
      invite: symlinkFile,
      passphrase: 'passphrase-123',
      serverDir,
    });
    expect(symlinkRes.ok).toBe(false);
    if (!symlinkRes.ok) {
      expect(symlinkRes.error.code).toBe('INVALID_INVITE_FORMAT');
    }

    const oversizedFile = path.join(serverDir, 'huge.worldpass');
    await writeFile(oversizedFile, 'A'.repeat(INVITE_MAX_INPUT_BYTES + 10), 'utf8');
    const oversizedRes = await ipcMain.invoke(IPC_CHANNELS.worldsImportInvite, {
      invite: oversizedFile,
      passphrase: 'passphrase-123',
      serverDir,
    });
    expect(oversizedRes.ok).toBe(false);
    if (!oversizedRes.ok) {
      expect(oversizedRes.error.code).toBe('INVALID_INVITE_FORMAT');
    }

    // 4. worlds:importInvite blocks overwriting activeWorldId while hosting
    mock.setState('hosting');
    const overwriteActiveWhileHosting = await ipcMain.invoke(IPC_CHANNELS.worldsImportInvite, {
      invite: validCode,
      passphrase: 'passphrase-123',
      serverDir,
      selectAfterImport: false,
    });
    expect(overwriteActiveWhileHosting.ok).toBe(false);
    if (!overwriteActiveWhileHosting.ok) {
      expect(overwriteActiveWhileHosting.error.code).toBe('INVALID_STATE_TRANSITION');
    }

    // 5. worlds:importInvite calls clearWorldScopedState when shouldSelect is true
    mock.setState('idle');
    const importAndSelect = await ipcMain.invoke(IPC_CHANNELS.worldsImportInvite, {
      invite: realFile,
      passphrase: 'passphrase-123',
      serverDir,
      selectAfterImport: true,
    });
    expect(importAndSelect.ok).toBe(true);
    expect(mock.controller.clearWorldScopedState).toHaveBeenCalledWith('smp-main');

    reg.dispose();
  });

  it('cleans up orphaned secrets on world removal, clears controller state on activeWorld/r2 change, uses loadOrRecover, and validates platform serverDir', async () => {
    const dataDir = await makeTempDir('worldpass-ipc-iter3-');
    const serverDirA = path.join(dataDir, 'server-a');
    const serverDirB = path.join(dataDir, 'server-b');
    await mkdir(serverDirA, { recursive: true });
    await mkdir(serverDirB, { recursive: true });

    const configStore = new ConfigStore(dataDir);
    const secretStore = new SecretStore(dataDir, createFakeSafeStorage(true));
    const ipcMain = new FakeIpcMain();
    const mock = createMockHostController('idle');

    const initialConfig: LocalConfig = {
      schemaVersion: SCHEMA_VERSION,
      clientId: 'client-iter3',
      displayName: 'Host',
      activeWorldId: 'world-a',
      worlds: [
        {
          worldId: 'world-a',
          displayName: 'World A',
          serverDir: serverDirA,
          r2: { accountId: 'acc-1', bucket: 'bucket-a' },
        },
        {
          worldId: 'world-b',
          displayName: 'World B',
          serverDir: serverDirB,
          r2: { accountId: 'acc-2', bucket: 'bucket-b' },
        },
      ],
    };
    await configStore.save(initialConfig);
    await secretStore.setWorldSecrets('world-a', {
      accessKeyId: 'ak-a',
      secretAccessKey: 'sk-a',
    });
    await secretStore.setWorldSecrets('world-b', {
      accessKeyId: 'ak-b',
      secretAccessKey: 'sk-b',
    });

    // Attach loadOrRecover spy to verify config:get, config:save, and worlds:importInvite prefer it
    const loadOrRecoverSpy = vi.fn(async () => ({
      config: await configStore.load(),
      recoveredFromCorruptPath: null,
    }));
    (
      configStore as ConfigStore & {
        loadOrRecover?: typeof loadOrRecoverSpy;
      }
    ).loadOrRecover = loadOrRecoverSpy;

    const reg = registerIpcHandlers({
      ipcMain,
      dialog: {
        showOpenDialog: vi.fn(async () => ({ canceled: true, filePaths: [] })),
      },
      hostController: mock.controller,
      configStore,
      secretStore,
      getMainWindow: () => null,
    });

    // 1. config:get uses loadOrRecover
    const getRes = await ipcMain.invoke<LocalConfig>(IPC_CHANNELS.configGet);
    expect(getRes.ok).toBe(true);
    expect(loadOrRecoverSpy).toHaveBeenCalledTimes(1);

    // 2. config:save rejects non-absolute, cross-platform fake, and root serverDir
    const rootDir = path.parse(serverDirA).root;
    const fakeCrossPlatformDir =
      process.platform === 'win32' ? '/unix/only/path' : 'C:\\fake\\windows\\path';
    for (const badDir of ['relative/server', rootDir, fakeCrossPlatformDir]) {
      const badSave = await ipcMain.invoke(IPC_CHANNELS.configSave, {
        ...initialConfig,
        worlds: [
          {
            ...initialConfig.worlds[0]!,
            serverDir: badDir,
          },
        ],
      });
      expect(badSave.ok).toBe(false);
      if (!badSave.ok) {
        expect(badSave.error.code).toBe('VALIDATION_ERROR');
      }
    }

    // 3. worlds:importInvite rejects root and cross-platform fake serverDir
    const invitePayload: InvitePayload = {
      schemaVersion: SCHEMA_VERSION,
      worldId: 'world-c',
      worldDisplayName: 'World C',
      r2: {
        accountId: 'acc-3',
        bucket: 'bucket-c',
        accessKeyId: 'ak-c',
        secretAccessKey: 'sk-c',
      },
      createdAt: '2026-01-01T00:00:00.000Z',
    };
    const inviteCode = await encodeInviteCode(invitePayload, 'passphrase-123');
    for (const badDir of [rootDir, fakeCrossPlatformDir]) {
      const badImport = await ipcMain.invoke(IPC_CHANNELS.worldsImportInvite, {
        invite: inviteCode,
        passphrase: 'passphrase-123',
        serverDir: badDir,
      });
      expect(badImport.ok).toBe(false);
      if (!badImport.ok) {
        expect(badImport.error.code).toBe('VALIDATION_ERROR');
      }
    }

    // 4. config:save changing active world's r2 config triggers clearWorldScopedState
    vi.mocked(mock.controller.clearWorldScopedState!).mockClear();
    const r2ChangeRes = await ipcMain.invoke<LocalConfig>(IPC_CHANNELS.configSave, {
      ...initialConfig,
      worlds: [
        {
          ...initialConfig.worlds[0]!,
          r2: { accountId: 'acc-1', bucket: 'bucket-a-new' },
        },
        initialConfig.worlds[1]!,
      ],
    });
    expect(r2ChangeRes.ok).toBe(true);
    expect(mock.controller.clearWorldScopedState).toHaveBeenCalledWith('world-a');

    // 5. config:save removing world-b deletes its orphaned secrets
    vi.mocked(mock.controller.clearWorldScopedState!).mockClear();
    const removeWorldBRes = await ipcMain.invoke<LocalConfig>(IPC_CHANNELS.configSave, {
      ...initialConfig,
      worlds: [
        {
          ...initialConfig.worlds[0]!,
          r2: { accountId: 'acc-1', bucket: 'bucket-a-new' },
        },
      ],
    });
    expect(removeWorldBRes.ok).toBe(true);
    expect(await secretStore.getWorldSecrets('world-b')).toBeNull();
    expect(await secretStore.getWorldSecrets('world-a')).not.toBeNull();
    expect(mock.controller.clearWorldScopedState).not.toHaveBeenCalled();

    // 6. config:save deleting the last world (activeWorldId -> null) deletes secrets & clears controller state with null
    const deleteLastRes = await ipcMain.invoke<LocalConfig>(IPC_CHANNELS.configSave, {
      ...initialConfig,
      activeWorldId: null,
      worlds: [],
    });
    expect(deleteLastRes.ok).toBe(true);
    expect(await secretStore.getWorldSecrets('world-a')).toBeNull();
    expect(mock.controller.clearWorldScopedState).toHaveBeenCalledWith(null);

    // 7. worlds:importInvite uses loadOrRecover on valid serverDir
    loadOrRecoverSpy.mockClear();
    const goodImport = await ipcMain.invoke(IPC_CHANNELS.worldsImportInvite, {
      invite: inviteCode,
      passphrase: 'passphrase-123',
      serverDir: serverDirA,
    });
    expect(goodImport.ok).toBe(true);
    expect(loadOrRecoverSpy).toHaveBeenCalledTimes(1);

    reg.dispose();
  });

  it('prevents silent cloud clobbering by stripping/clearing sync state on new worlds or serverDir/r2 changes and clearing controller state', async () => {
    const dir = await makeTempDir();
    const serverDirA = path.join(dir, 'server-a');
    const serverDirA2 = path.join(dir, 'server-a-2');
    const serverDirNew = path.join(dir, 'server-new');
    await mkdir(serverDirA, { recursive: true });
    await mkdir(serverDirA2, { recursive: true });
    await mkdir(serverDirNew, { recursive: true });

    const configStore = new ConfigStore(dir);
    const secretStore = new SecretStore(dir, createFakeSafeStorage(true));
    const initialConfig: LocalConfig = {
      schemaVersion: SCHEMA_VERSION,
      clientId: 'client-sync-safety',
      displayName: 'Alice',
      activeWorldId: 'world-a',
      worlds: [
        {
          worldId: 'world-a',
          displayName: 'World A',
          serverDir: serverDirA,
          r2: { accountId: 'acc-1', bucket: 'bucket-a' },
          lastSyncedSnapshotId: 'snap-10',
          lastSyncedEpoch: 10,
        },
      ],
    };
    await configStore.save(initialConfig);
    await secretStore.setWorldSecrets('world-a', {
      accessKeyId: 'ak-a',
      secretAccessKey: 'sk-a',
    });

    const ipcMain = new FakeIpcMain();
    const mock = createMockHostController('idle');
    const reg = registerIpcHandlers({
      ipcMain,
      dialog: { showOpenDialog: vi.fn(async () => ({ canceled: true, filePaths: [] })) },
      hostController: mock.controller,
      configStore,
      secretStore,
      getMainWindow: () => null,
    });

    // 1. config:save strips forged lastSyncedSnapshotId/lastSyncedEpoch on newly added worlds,
    //    while preserving sync state on unchanged existing worlds.
    const addNewRes = await ipcMain.invoke<LocalConfig>(IPC_CHANNELS.configSave, {
      ...initialConfig,
      worlds: [
        initialConfig.worlds[0]!,
        {
          worldId: 'world-forged',
          displayName: 'Forged World',
          serverDir: serverDirNew,
          r2: { accountId: 'acc-2', bucket: 'bucket-new' },
          lastSyncedSnapshotId: 'snap-forged',
          lastSyncedEpoch: 99,
        },
      ],
    });
    expect(addNewRes.ok).toBe(true);
    if (addNewRes.ok) {
      const savedA = addNewRes.data.worlds.find((w) => w.worldId === 'world-a');
      const savedForged = addNewRes.data.worlds.find((w) => w.worldId === 'world-forged');
      expect(savedA?.lastSyncedSnapshotId).toBe('snap-10');
      expect(savedA?.lastSyncedEpoch).toBe(10);
      expect(savedForged?.lastSyncedSnapshotId).toBeUndefined();
      expect(savedForged?.lastSyncedEpoch).toBeUndefined();
    }

    // 2. config:save changing serverDir clears sync state and clears HostController world-scoped state.
    vi.mocked(mock.controller.clearWorldScopedState!).mockClear();
    const serverDirChangeRes = await ipcMain.invoke<LocalConfig>(IPC_CHANNELS.configSave, {
      ...initialConfig,
      worlds: [
        {
          ...initialConfig.worlds[0]!,
          serverDir: serverDirA2,
        },
      ],
    });
    expect(serverDirChangeRes.ok).toBe(true);
    if (serverDirChangeRes.ok) {
      expect(serverDirChangeRes.data.worlds[0]?.lastSyncedSnapshotId).toBeUndefined();
      expect(serverDirChangeRes.data.worlds[0]?.lastSyncedEpoch).toBeUndefined();
    }
    expect(mock.controller.clearWorldScopedState).toHaveBeenCalledWith('world-a');

    // 3. Re-seed sync state, then verify config:save changing r2 clears sync state.
    await configStore.updateWorldSyncState('world-a', 'snap-11', 11);
    const currentAfterSeed = await configStore.load();
    vi.mocked(mock.controller.clearWorldScopedState!).mockClear();
    const r2ChangeRes = await ipcMain.invoke<LocalConfig>(IPC_CHANNELS.configSave, {
      ...currentAfterSeed,
      worlds: [
        {
          ...currentAfterSeed.worlds[0]!,
          r2: { accountId: 'acc-1', bucket: 'bucket-a-v2' },
        },
      ],
    });
    expect(r2ChangeRes.ok).toBe(true);
    if (r2ChangeRes.ok) {
      expect(r2ChangeRes.data.worlds[0]?.lastSyncedSnapshotId).toBeUndefined();
      expect(r2ChangeRes.data.worlds[0]?.lastSyncedEpoch).toBeUndefined();
    }
    expect(mock.controller.clearWorldScopedState).toHaveBeenCalledWith('world-a');

    // 4. worlds:importInvite overwriting active world with different serverDir/r2 clears sync state
    //    AND clears HostController world-scoped state even when selectAfterImport === false.
    await configStore.updateWorldSyncState('world-a', 'snap-12', 12);
    const invitePayload: InvitePayload = {
      schemaVersion: SCHEMA_VERSION,
      worldId: 'world-a',
      worldDisplayName: 'World A Updated',
      r2: {
        accountId: 'acc-1',
        bucket: 'bucket-a-v3',
        accessKeyId: 'ak-a-new',
        secretAccessKey: 'sk-a-new',
      },
      createdAt: '2026-01-01T00:00:00.000Z',
    };
    const inviteCode = await encodeInviteCode(invitePayload, 'passphrase-123');
    vi.mocked(mock.controller.clearWorldScopedState!).mockClear();
    const reimportRes = await ipcMain.invoke<{
      world: LocalConfig['worlds'][number];
      config: LocalConfig;
    }>(IPC_CHANNELS.worldsImportInvite, {
      invite: inviteCode,
      passphrase: 'passphrase-123',
      serverDir: serverDirA,
      selectAfterImport: false,
    });
    expect(reimportRes.ok).toBe(true);
    if (reimportRes.ok) {
      expect(reimportRes.data.world.lastSyncedSnapshotId).toBeUndefined();
      expect(reimportRes.data.world.lastSyncedEpoch).toBeUndefined();
    }
    expect(mock.controller.clearWorldScopedState).toHaveBeenCalledWith('world-a');

    reg.dispose();
  });

  it('uses loadOrRecover consistently in snapshots:list, worlds:setSecrets, and worlds:exportInvite', async () => {
    const dir = await makeTempDir();
    const configStore = new ConfigStore(dir);
    const secretStore = new SecretStore(dir, createFakeSafeStorage(true));
    const loadOrRecoverSpy = vi.spyOn(configStore, 'loadOrRecover');

    // Write corrupt config.json to prove recovery quarantine works from any handler.
    await writeFile(path.join(dir, 'config.json'), '{not-valid-json', 'utf8');

    const ipcMain = new FakeIpcMain();
    const mock = createMockHostController('idle');
    const reg = registerIpcHandlers({
      ipcMain,
      dialog: { showOpenDialog: vi.fn(async () => ({ canceled: true, filePaths: [] })) },
      hostController: mock.controller,
      configStore,
      secretStore,
      getMainWindow: () => null,
    });

    const listRes = await ipcMain.invoke(IPC_CHANNELS.snapshotsList, {});
    expect(listRes.ok).toBe(false);
    expect(loadOrRecoverSpy).toHaveBeenCalledTimes(1);

    const setSecretsRes = await ipcMain.invoke(IPC_CHANNELS.worldsSetSecrets, {
      worldId: 'nonexistent-world',
      accessKeyId: 'ak-1',
      secretAccessKey: 'sk-1',
    });
    expect(setSecretsRes.ok).toBe(false);
    expect(loadOrRecoverSpy).toHaveBeenCalledTimes(2);

    const exportRes = await ipcMain.invoke(IPC_CHANNELS.worldsExportInvite, {
      passphrase: 'strong-passphrase-123',
    });
    expect(exportRes.ok).toBe(false);
    expect(loadOrRecoverSpy).toHaveBeenCalledTimes(3);

    reg.dispose();
  });

  it('handles updates:check and updates:openDownload with URL validation, error serialization, and dispose cleanup', async () => {
    const dir = await makeTempDir('worldpass-ipc-updates-');
    const configStore = new ConfigStore(dir);
    const secretStore = new SecretStore(dir, createFakeSafeStorage(true));
    const ipcMain = new FakeIpcMain();
    const mock = createMockHostController('idle');

    const updateInfo: IpcUpdateInfo = {
      currentVersion: '0.1.0',
      latestVersion: '0.2.0',
      updateAvailable: true,
      releaseUrl: 'https://github.com/akkolluru/mine-server/releases/tag/v0.2.0',
      downloadUrl:
        'https://github.com/akkolluru/mine-server/releases/download/v0.2.0/WorldPass-0.2.0-arm64.dmg',
      assetName: 'WorldPass-0.2.0-arm64.dmg',
      releaseNotes: 'Bug fixes and improvements',
      publishedAt: '2026-05-01T10:00:00Z',
      checkedAt: '2026-05-01T12:00:00.000Z',
    };

    const checkForUpdates = vi
      .fn<() => Promise<IpcUpdateInfo>>()
      .mockResolvedValueOnce(updateInfo)
      .mockRejectedValueOnce(new WorldPassError('UPDATE_CHECK_FAILED', 'GitHub rate limit'));
    const downloadUpdate = vi
      .fn<() => Promise<IpcUpdateProgress>>()
      .mockResolvedValueOnce({ stage: 'ready', percent: 100 })
      .mockRejectedValueOnce(new WorldPassError('UPDATE_INSTALL_FAILED', 'Checksum mismatch'));
    const installUpdate = vi
      .fn<() => Promise<void>>()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(
        new WorldPassError('UPDATE_INSTALL_FAILED', 'Stop & Upload before installing'),
      );
    const openExternal = vi.fn<(url: string) => Promise<void>>().mockResolvedValue(undefined);

    const reg = registerIpcHandlers({
      ipcMain,
      dialog: { showOpenDialog: vi.fn(async () => ({ canceled: true, filePaths: [] })) },
      hostController: mock.controller,
      configStore,
      secretStore,
      getMainWindow: () => null,
      checkForUpdates,
      downloadUpdate,
      installUpdate,
      openExternal,
    });

    // updates:check success
    const checkOk = await ipcMain.invoke<IpcUpdateInfo>(IPC_CHANNELS.updatesCheck);
    expect(checkOk).toEqual({ ok: true, data: updateInfo });
    expect(checkForUpdates).toHaveBeenCalledTimes(1);

    // updates:check error serialization
    const checkErr = await ipcMain.invoke<IpcUpdateInfo>(IPC_CHANNELS.updatesCheck);
    expect(checkErr).toEqual({
      ok: false,
      error: {
        code: 'UPDATE_CHECK_FAILED',
        message: 'GitHub rate limit',
      },
    });

    // updates:download success + error serialization
    const downloadOk = await ipcMain.invoke<IpcUpdateProgress>(IPC_CHANNELS.updatesDownload);
    expect(downloadOk).toEqual({ ok: true, data: { stage: 'ready', percent: 100 } });
    expect(downloadUpdate).toHaveBeenCalledTimes(1);

    const downloadErr = await ipcMain.invoke<IpcUpdateProgress>(IPC_CHANNELS.updatesDownload);
    expect(downloadErr).toEqual({
      ok: false,
      error: {
        code: 'UPDATE_INSTALL_FAILED',
        message: 'Checksum mismatch',
      },
    });

    // updates:install success + error serialization
    const installOk = await ipcMain.invoke<void>(IPC_CHANNELS.updatesInstall);
    expect(installOk).toEqual({ ok: true, data: undefined });
    expect(installUpdate).toHaveBeenCalledTimes(1);

    const installErr = await ipcMain.invoke<void>(IPC_CHANNELS.updatesInstall);
    expect(installErr).toEqual({
      ok: false,
      error: {
        code: 'UPDATE_INSTALL_FAILED',
        message: 'Stop & Upload before installing',
      },
    });

    // updates:openDownload allows valid GitHub HTTPS URLs
    const githubReleaseUrl =
      'https://github.com/akkolluru/mine-server/releases/download/v0.2.0/WorldPass-0.2.0-arm64.dmg';
    const openOk = await ipcMain.invoke<void>(IPC_CHANNELS.updatesOpenDownload, {
      url: githubReleaseUrl,
    });
    expect(openOk).toEqual({ ok: true, data: undefined });
    expect(openExternal).toHaveBeenCalledTimes(1);
    expect(openExternal).toHaveBeenCalledWith(githubReleaseUrl);

    const objectsGitHubUrl =
      'https://objects.githubusercontent.com/github-production-release-asset/12345';
    const openObjectsOk = await ipcMain.invoke<void>(IPC_CHANNELS.updatesOpenDownload, {
      url: objectsGitHubUrl,
    });
    expect(openObjectsOk).toEqual({ ok: true, data: undefined });
    expect(openExternal).toHaveBeenCalledWith(objectsGitHubUrl);

    // updates:openDownload rejects non-GitHub URLs
    const evilUrlRes = await ipcMain.invoke<void>(IPC_CHANNELS.updatesOpenDownload, {
      url: 'https://evil.example.com/app.dmg',
    });
    expect(evilUrlRes.ok).toBe(false);
    if (!evilUrlRes.ok) {
      expect(evilUrlRes.error.code).toBe('VALIDATION_ERROR');
    }

    // updates:openDownload rejects invalid payloads
    for (const badPayload of [
      {},
      { url: 'not-a-url' },
      { url: githubReleaseUrl, extra: true },
      null,
    ]) {
      const invalidPayloadRes = await ipcMain.invoke<void>(
        IPC_CHANNELS.updatesOpenDownload,
        badPayload,
      );
      expect(invalidPayloadRes.ok).toBe(false);
      if (!invalidPayloadRes.ok) {
        expect(invalidPayloadRes.error.code).toBe('VALIDATION_ERROR');
      }
    }
    expect(openExternal).toHaveBeenCalledTimes(2);

    // dispose() removes all update handlers
    expect(ipcMain.handlers.has(IPC_CHANNELS.updatesCheck)).toBe(true);
    expect(ipcMain.handlers.has(IPC_CHANNELS.updatesDownload)).toBe(true);
    expect(ipcMain.handlers.has(IPC_CHANNELS.updatesInstall)).toBe(true);
    expect(ipcMain.handlers.has(IPC_CHANNELS.updatesOpenDownload)).toBe(true);
    reg.dispose();
    expect(ipcMain.handlers.has(IPC_CHANNELS.updatesCheck)).toBe(false);
    expect(ipcMain.handlers.has(IPC_CHANNELS.updatesDownload)).toBe(false);
    expect(ipcMain.handlers.has(IPC_CHANNELS.updatesInstall)).toBe(false);
    expect(ipcMain.handlers.has(IPC_CHANNELS.updatesOpenDownload)).toBe(false);

    // Unconfigured optional dependencies fail safely with UPDATE_CHECK_FAILED / UPDATE_INSTALL_FAILED
    const regUnconfigured = registerIpcHandlers({
      ipcMain,
      dialog: { showOpenDialog: vi.fn(async () => ({ canceled: true, filePaths: [] })) },
      hostController: mock.controller,
      configStore,
      secretStore,
      getMainWindow: () => null,
    });
    const unconfiguredCheck = await ipcMain.invoke<IpcUpdateInfo>(IPC_CHANNELS.updatesCheck);
    expect(unconfiguredCheck.ok).toBe(false);
    if (!unconfiguredCheck.ok) {
      expect(unconfiguredCheck.error.code).toBe('UPDATE_CHECK_FAILED');
    }
    const unconfiguredDownload = await ipcMain.invoke<IpcUpdateProgress>(
      IPC_CHANNELS.updatesDownload,
    );
    expect(unconfiguredDownload.ok).toBe(false);
    if (!unconfiguredDownload.ok) {
      expect(unconfiguredDownload.error.code).toBe('UPDATE_INSTALL_FAILED');
    }
    const unconfiguredInstall = await ipcMain.invoke<void>(IPC_CHANNELS.updatesInstall);
    expect(unconfiguredInstall.ok).toBe(false);
    if (!unconfiguredInstall.ok) {
      expect(unconfiguredInstall.error.code).toBe('UPDATE_INSTALL_FAILED');
    }
    const unconfiguredOpen = await ipcMain.invoke<void>(IPC_CHANNELS.updatesOpenDownload, {
      url: githubReleaseUrl,
    });
    expect(unconfiguredOpen.ok).toBe(false);
    if (!unconfiguredOpen.ok) {
      expect(unconfiguredOpen.error.code).toBe('UPDATE_CHECK_FAILED');
    }
    regUnconfigured.dispose();
  });
});

describe('assertPlatformValidServerDir', () => {
  it('validates paths using win32 rules regardless of host OS', () => {
    for (const invalidPath of [
      '/unix/only/path',
      '\\drive-relative',
      'relative\\server',
      'C:\\',
      'C:/',
      '\\\\server\\share',
      '\\\\server\\share\\',
      '',
    ]) {
      expect(() => assertPlatformValidServerDir(invalidPath, 'win32')).toThrow(ValidationError);
    }

    for (const validPath of ['C:\\mc-server', 'D:/worlds/main', '\\\\server\\share\\world']) {
      expect(() => assertPlatformValidServerDir(validPath, 'win32')).not.toThrow();
    }
  });

  it('validates paths using darwin (POSIX) rules regardless of host OS', () => {
    for (const invalidPath of [
      'C:\\fake\\windows\\path',
      '\\\\server\\share\\world',
      'relative/server',
      '/',
      '',
    ]) {
      expect(() => assertPlatformValidServerDir(invalidPath, 'darwin')).toThrow(ValidationError);
    }

    expect(() => assertPlatformValidServerDir('/Users/alice/mc-server', 'darwin')).not.toThrow();
  });
});
