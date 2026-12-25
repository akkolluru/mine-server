import { mkdtemp, readdir, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ConfigStore, SecretStore, type SafeStorageAdapter } from '../../src/main/config';
import {
  HostController,
  type HostControllerSnapshot,
  type HostLogEntry,
  type HostState,
  type HostWarning,
  type MinecraftRunnerLike,
  type PlayitManagerLike,
} from '../../src/main/controller';
import { inspectRemoteLock, LockManager } from '../../src/main/lock';
import type {
  JavaDetectionResult,
  MinecraftExitEvent,
  MinecraftLogLine,
  MinecraftStartOptions,
  PlayitDetectionResult,
  PlayitLineListener,
  PlayitStartOptions,
  PlayitStatus,
  PlayitStatusListener,
  PlayitUnexpectedExitEvent,
  PlayitUnexpectedExitListener,
} from '../../src/main/process';
import {
  InMemoryStorageAdapter,
  type PutObjectOptions,
  type PutObjectResult,
  type StorageAdapter,
} from '../../src/main/storage';
import { uploadSnapshot } from '../../src/main/sync';
import {
  getLockKey,
  getMetadataKey,
  getSnapshotManifestKey,
  isWorldPassError,
  SCHEMA_VERSION,
  SnapshotManifestSchema,
  WorldMetadataSchema,
  WorldPassError,
  type LocalConfig,
} from '../../src/shared';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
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

function createFakeSafeStorage(): SafeStorageAdapter {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (plainText: string) => Buffer.from(`enc:${plainText}`, 'utf8'),
    decryptString: (encrypted: Buffer) => {
      const text = encrypted.toString('utf8');
      if (!text.startsWith('enc:')) {
        throw new Error('Corrupt fake ciphertext');
      }
      return text.slice(4);
    },
  };
}

class FakeMinecraftRunner implements MinecraftRunnerLike {
  running = false;
  ready = false;
  stopTimedOut = false;
  commands: string[] = [];
  startCalls: MinecraftStartOptions[] = [];
  stopCalls = 0;
  forceKillCalls = 0;
  failNextStopWithTimeout = false;
  stopGate: Promise<void> | null = null;

  private readonly lineListeners = new Set<(event: MinecraftLogLine) => void>();
  private readonly readyListeners = new Set<() => void>();
  private readonly exitListeners = new Set<(event: MinecraftExitEvent) => void>();
  private readonly stopTimeoutListeners = new Set<() => void>();

  isRunning(): boolean {
    return this.running;
  }

  isReady(): boolean {
    return this.running && this.ready;
  }

  isStopTimedOut(): boolean {
    return this.stopTimedOut;
  }

  onLine(listener: (event: MinecraftLogLine) => void): () => void {
    this.lineListeners.add(listener);
    return () => this.lineListeners.delete(listener);
  }

  onReady(listener: () => void): () => void {
    this.readyListeners.add(listener);
    return () => this.readyListeners.delete(listener);
  }

  onExit(listener: (event: MinecraftExitEvent) => void): () => void {
    this.exitListeners.add(listener);
    return () => this.exitListeners.delete(listener);
  }

  onStopTimeout(listener: () => void): () => void {
    this.stopTimeoutListeners.add(listener);
    return () => this.stopTimeoutListeners.delete(listener);
  }

  async start(options: MinecraftStartOptions): Promise<JavaDetectionResult> {
    this.startCalls.push(options);
    this.running = true;
    this.ready = false;
    this.stopTimedOut = false;
    return {
      executablePath: options.javaPath ?? 'java',
      versionRaw: 'openjdk version "21.0.2"',
      majorVersion: 21,
    };
  }

  sendCommand(command: string): void {
    if (!this.running) {
      throw new WorldPassError('PROCESS_NOT_RUNNING', 'Server not running');
    }
    this.commands.push(command);
  }

  async stop(): Promise<void> {
    this.stopCalls += 1;
    if (!this.running) {
      return;
    }
    if (this.stopGate !== null) {
      await this.stopGate;
    }
    if (this.failNextStopWithTimeout) {
      this.failNextStopWithTimeout = false;
      this.stopTimedOut = true;
      for (const listener of [...this.stopTimeoutListeners]) {
        listener();
      }
      throw new WorldPassError(
        'STOP_TIMEOUT',
        'Minecraft server did not exit within 60000ms after sending "stop".',
      );
    }
    this.running = false;
    this.ready = false;
    this.stopTimedOut = false;
    for (const listener of [...this.exitListeners]) {
      listener({ code: 0, signal: null, expected: true });
    }
  }

  async forceKill(): Promise<void> {
    this.forceKillCalls += 1;
    if (!this.running) {
      return;
    }
    this.running = false;
    this.ready = false;
    this.stopTimedOut = false;
    for (const listener of [...this.exitListeners]) {
      listener({ code: null, signal: 'SIGKILL', expected: true });
    }
  }

  emitLine(line: string, stream: 'stdout' | 'stderr' = 'stdout'): void {
    const event: MinecraftLogLine = {
      stream,
      line,
      timestamp: new Date().toISOString(),
    };
    for (const listener of [...this.lineListeners]) {
      listener(event);
    }
  }

  emitReady(): void {
    this.ready = true;
    for (const listener of [...this.readyListeners]) {
      listener();
    }
  }

  emitUnexpectedExit(code: number | null = 1, signal: NodeJS.Signals | null = null): void {
    this.running = false;
    this.ready = false;
    for (const listener of [...this.exitListeners]) {
      listener({ code, signal, expected: false });
    }
  }
}

class FakePlayitManager implements PlayitManagerLike {
  running = false;
  status: PlayitStatus = 'stopped';
  tunnelAddress: string | null = null;
  startCalls: PlayitStartOptions[] = [];
  stopCalls = 0;

  private readonly lineListeners = new Set<PlayitLineListener>();
  private readonly statusListeners = new Set<PlayitStatusListener>();
  private readonly tunnelAddressListeners = new Set<(address: string | null) => void>();
  private readonly unexpectedExitListeners = new Set<PlayitUnexpectedExitListener>();
  stopGate: Promise<void> | null = null;

  isRunning(): boolean {
    return this.running;
  }

  getStatus(): PlayitStatus {
    return this.status;
  }

  getTunnelAddress(): string | null {
    return this.tunnelAddress;
  }

  onLine(callback: PlayitLineListener): () => void {
    this.lineListeners.add(callback);
    return () => this.lineListeners.delete(callback);
  }

  onStatusChange(callback: PlayitStatusListener): () => void {
    this.statusListeners.add(callback);
    return () => this.statusListeners.delete(callback);
  }

  onTunnelAddressChange(callback: (address: string | null) => void): () => void {
    this.tunnelAddressListeners.add(callback);
    return () => this.tunnelAddressListeners.delete(callback);
  }

  emitTunnelAddress(address: string | null): void {
    this.tunnelAddress = address;
    for (const listener of [...this.tunnelAddressListeners]) {
      listener(address);
    }
  }

  onUnexpectedExit(callback: PlayitUnexpectedExitListener): () => void {
    this.unexpectedExitListeners.add(callback);
    return () => this.unexpectedExitListeners.delete(callback);
  }

  async start(options: PlayitStartOptions = {}): Promise<PlayitDetectionResult> {
    this.startCalls.push(options);
    this.running = true;
    this.tunnelAddress = 'demo-world.gl.joinmc.link';
    this.setStatus('connected');
    return {
      binaryPath: options.playitPath ?? 'playit',
      version: 'playit 0.15.26',
    };
  }

  async stop(): Promise<void> {
    this.stopCalls += 1;
    if (this.stopGate !== null) {
      await this.stopGate;
    }
    this.running = false;
    this.tunnelAddress = null;
    this.setStatus('stopped');
  }

  emitLine(line: string, stream: 'stdout' | 'stderr' = 'stdout'): void {
    for (const listener of [...this.lineListeners]) {
      listener(line, stream);
    }
  }

  emitUnexpectedExit(event: PlayitUnexpectedExitEvent): void {
    this.running = false;
    this.tunnelAddress = null;
    this.setStatus('error');
    for (const listener of [...this.unexpectedExitListeners]) {
      listener(event);
    }
  }

  private setStatus(next: PlayitStatus): void {
    if (this.status === next) return;
    this.status = next;
    for (const listener of [...this.statusListeners]) {
      listener(next);
    }
  }
}

async function seedServerDir(
  serverDir: string,
  options: {
    eulaAccepted?: boolean;
    createWorld?: boolean;
    worldContent?: string;
    serverJarContent?: string;
    mods?: Record<string, string>;
  } = {},
): Promise<void> {
  await mkdir(serverDir, { recursive: true });
  if (options.eulaAccepted !== false) {
    await writeFile(path.join(serverDir, 'eula.txt'), 'eula=true\n', 'utf8');
  } else {
    await writeFile(path.join(serverDir, 'eula.txt'), 'eula=false\n', 'utf8');
  }

  await writeFile(
    path.join(serverDir, 'server.jar'),
    options.serverJarContent ?? 'fake-server-jar-v1',
    'utf8',
  );

  if (options.mods !== undefined) {
    const modsDir = path.join(serverDir, 'mods');
    await mkdir(modsDir, { recursive: true });
    for (const [filename, content] of Object.entries(options.mods)) {
      await writeFile(path.join(modsDir, filename), content, 'utf8');
    }
  }

  if (options.createWorld !== false) {
    const worldDir = path.join(serverDir, 'world');
    await mkdir(worldDir, { recursive: true });
    await writeFile(
      path.join(worldDir, 'level.dat'),
      options.worldContent ?? 'local-world-data',
      'utf8',
    );
  }
}

async function setupHarness(options?: {
  worldId?: string;
  clientId?: string;
  displayName?: string;
  eulaAccepted?: boolean;
  createWorld?: boolean;
  worldContent?: string;
  serverJarContent?: string;
  mods?: Record<string, string>;
  lastSyncedSnapshotId?: string | null;
  lastSyncedEpoch?: number;
  storage?: StorageAdapter;
  now?: () => Date;
  lockHeartbeatIntervalMs?: number;
}) {
  const worldId = options?.worldId ?? 'smp-world';
  const userDataDir = await makeTempDir('worldpass-userdata-');
  const serverDir = await makeTempDir('worldpass-server-');

  await seedServerDir(serverDir, {
    ...(options?.eulaAccepted !== undefined ? { eulaAccepted: options.eulaAccepted } : {}),
    ...(options?.createWorld !== undefined ? { createWorld: options.createWorld } : {}),
    ...(options?.worldContent !== undefined ? { worldContent: options.worldContent } : {}),
    ...(options?.serverJarContent !== undefined
      ? { serverJarContent: options.serverJarContent }
      : {}),
    ...(options?.mods !== undefined ? { mods: options.mods } : {}),
  });

  const configStore = new ConfigStore(userDataDir);
  const secretStore = new SecretStore(userDataDir, createFakeSafeStorage());

  const initialConfig: LocalConfig = {
    schemaVersion: SCHEMA_VERSION,
    clientId: options?.clientId ?? 'client-alice',
    displayName: options?.displayName ?? 'Alice',
    activeWorldId: worldId,
    worlds: [
      {
        worldId,
        displayName: 'SMP World',
        serverDir,
        r2: { accountId: 'acct-1', bucket: 'worldpass-bucket' },
        ...(options?.lastSyncedSnapshotId !== undefined
          ? { lastSyncedSnapshotId: options.lastSyncedSnapshotId }
          : {}),
        ...(options?.lastSyncedEpoch !== undefined
          ? { lastSyncedEpoch: options.lastSyncedEpoch }
          : {}),
      },
    ],
  };
  await configStore.save(initialConfig);
  await secretStore.setWorldSecrets(worldId, {
    accessKeyId: 'r2-key',
    secretAccessKey: 'r2-secret',
    playitSecretKey: 'playit-secret-token',
  });

  const nowFn = options?.now ?? (() => new Date('2026-05-01T12:00:00.000Z'));
  const storage = options?.storage ?? new InMemoryStorageAdapter({ now: nowFn });
  const runner = new FakeMinecraftRunner();
  const playit = new FakePlayitManager();

  let snapCounter = 0;
  const controller = new HostController({
    configStore,
    secretStore,
    createStorageAdapter: () => storage,
    runner,
    playit,
    detectJavaFn: async () => ({
      executablePath: '/usr/bin/java',
      versionRaw: 'openjdk version "21.0.2"',
      majorVersion: 21,
    }),
    detectPlayitFn: async () => ({
      binaryPath: '/usr/local/bin/playit',
      version: 'playit 0.15.26',
    }),
    now: nowFn,
    generateSnapshotId: () => {
      snapCounter += 1;
      return `snap-test-${snapCounter}`;
    },
    ...(options?.lockHeartbeatIntervalMs !== undefined
      ? { lockHeartbeatIntervalMs: options.lockHeartbeatIntervalMs }
      : {}),
  });

  return {
    worldId,
    userDataDir,
    serverDir,
    configStore,
    secretStore,
    storage,
    runner,
    playit,
    controller,
  };
}

async function seedCloudSnapshot(params: {
  storage: StorageAdapter;
  worldId: string;
  snapshotId: string;
  epoch: number;
  createdBy: string;
  worldContent: string;
  serverJarContent?: string;
  mods?: Record<string, string>;
}): Promise<void> {
  const remoteDir = await makeTempDir('worldpass-remote-seed-');
  await seedServerDir(remoteDir, {
    createWorld: true,
    worldContent: params.worldContent,
    ...(params.serverJarContent !== undefined ? { serverJarContent: params.serverJarContent } : {}),
    ...(params.mods !== undefined ? { mods: params.mods } : {}),
  });

  await uploadSnapshot({
    adapter: params.storage,
    worldId: params.worldId,
    snapshotId: params.snapshotId,
    serverDir: remoteDir,
    createdBy: params.createdBy,
    displayName: 'SMP World',
    lockGuard: {
      epoch: params.epoch,
      assertHeld: async () => undefined,
    },
  });
}

describe('HostController', () => {
  it('executes happy-path full lifecycle: idle -> checking -> starting -> hosting -> stopping -> uploading -> idle', async () => {
    const { controller, runner, playit, storage, configStore, worldId } = await setupHarness();
    const states: HostState[] = [];
    const logs: HostLogEntry[] = [];

    const unsubState = controller.onStateChange((snap: HostControllerSnapshot) => {
      if (states[states.length - 1] !== snap.state) {
        states.push(snap.state);
      }
    });
    const unsubLog = controller.onLog((entry) => logs.push(entry));

    expect(controller.getSnapshot().state).toBe('idle');

    await controller.startHosting();

    expect(controller.getSnapshot().state).toBe('hosting');
    expect(controller.getSnapshot().worldId).toBe(worldId);
    expect(controller.getSnapshot().lock?.ownerName).toBe('Alice');
    expect(controller.getSnapshot().lock?.epoch).toBe(1);
    expect(controller.getSnapshot().tunnelStatus).toBe('connected');
    expect(controller.getSnapshot().tunnelAddress).toBe('demo-world.gl.joinmc.link');
    expect(playit.startCalls).toHaveLength(1);
    expect(playit.startCalls[0]?.secretKey).toBe('playit-secret-token');
    expect(runner.startCalls).toHaveLength(1);

    // Log relay and server readiness
    runner.emitLine('Done (3.21s)! For help, type "help"');
    runner.emitReady();
    playit.emitLine('tunnel connected');
    expect(controller.getSnapshot().serverReady).toBe(true);
    expect(logs.some((l) => l.source === 'minecraft' && l.line.includes('Done'))).toBe(true);
    expect(logs.some((l) => l.source === 'playit' && l.line.includes('tunnel connected'))).toBe(
      true,
    );

    // sendCommand works while hosting
    controller.sendCommand('say Hello WorldPass');
    expect(runner.commands).toContain('say Hello WorldPass');

    // Lock exists in storage
    const lockObj = await storage.getObject(getLockKey(worldId));
    expect(lockObj.body.byteLength).toBeGreaterThan(0);

    // Stop and upload
    const uploadResult = await controller.stopAndUpload({ note: 'Session 1', pinned: true });
    expect(uploadResult.entry.snapshotId).toBe('snap-test-1');
    expect(uploadResult.entry.pinned).toBe(true);
    expect(uploadResult.entry.note).toBe('Session 1');

    expect(controller.getSnapshot().state).toBe('idle');
    expect(controller.getSnapshot().lock).toBeNull();
    expect(controller.getSnapshot().latestMetadata?.latestSnapshotId).toBe('snap-test-1');

    // Verify manifest & metadata committed in storage
    const manifestObj = await storage.getObject(getSnapshotManifestKey(worldId));
    const manifest = SnapshotManifestSchema.parse(
      JSON.parse(Buffer.from(manifestObj.body).toString('utf8')),
    );
    expect(manifest.snapshots).toHaveLength(1);
    expect(manifest.snapshots[0]?.snapshotId).toBe('snap-test-1');

    const metadataObj = await storage.getObject(getMetadataKey(worldId));
    const metadata = WorldMetadataSchema.parse(
      JSON.parse(Buffer.from(metadataObj.body).toString('utf8')),
    );
    expect(metadata.latestSnapshotId).toBe('snap-test-1');
    expect(metadata.latestEpoch).toBe(1);

    // Verify lock released (tombstoned as released, so inspectRemoteLock returns null)
    expect(await inspectRemoteLock(storage, worldId)).toBeNull();

    // Verify ConfigStore updated with sync state
    const updatedConfig = await configStore.load();
    const updatedWorld = updatedConfig.worlds.find((w) => w.worldId === worldId);
    expect(updatedWorld?.lastSyncedSnapshotId).toBe('snap-test-1');
    expect(updatedWorld?.lastSyncedEpoch).toBe(1);

    // Verify full transition order
    expect(states).toEqual(['checking', 'starting', 'hosting', 'stopping', 'uploading', 'idle']);

    // sendCommand outside hosting throws INVALID_STATE_TRANSITION
    expect(() => controller.sendCommand('list')).toThrow(WorldPassError);
    try {
      controller.sendCommand('list');
    } catch (error) {
      expect(isWorldPassError(error) && error.code === 'INVALID_STATE_TRANSITION').toBe(true);
    }

    unsubState();
    unsubLog();
    controller.dispose();
  });

  it('auto-downloads cloud snapshot when local server directory has no world data yet', async () => {
    const { controller, storage, serverDir, configStore, worldId } = await setupHarness({
      createWorld: false,
    });

    await seedCloudSnapshot({
      storage,
      worldId,
      snapshotId: 'snap-cloud-initial',
      epoch: 2,
      createdBy: 'Bob',
      worldContent: 'cloud-initial-world-bytes',
    });

    const states: HostState[] = [];
    controller.onStateChange((snap) => {
      if (states[states.length - 1] !== snap.state) {
        states.push(snap.state);
      }
    });

    await controller.startHosting();

    expect(states).toEqual(['checking', 'downloading', 'starting', 'hosting']);
    const downloaded = await readFile(path.join(serverDir, 'world', 'level.dat'), 'utf8');
    expect(downloaded).toBe('cloud-initial-world-bytes');

    const cfg = await configStore.load();
    expect(cfg.worlds[0]?.lastSyncedSnapshotId).toBe('snap-cloud-initial');
    expect(cfg.worlds[0]?.lastSyncedEpoch).toBe(2);

    controller.dispose();
  });

  describe('pre-flight failures and force takeover', () => {
    it('fails with JAVA_NOT_FOUND when Java is missing', async () => {
      const { configStore, secretStore, storage } = await setupHarness();
      const controller = new HostController({
        configStore,
        secretStore,
        createStorageAdapter: () => storage,
        runner: new FakeMinecraftRunner(),
        playit: new FakePlayitManager(),
        detectJavaFn: async () => {
          throw new WorldPassError('JAVA_NOT_FOUND', 'Java not installed');
        },
        detectPlayitFn: async () => ({ binaryPath: 'playit', version: '0.15' }),
      });

      await expect(controller.startHosting()).rejects.toMatchObject({ code: 'JAVA_NOT_FOUND' });
      expect(controller.getSnapshot().state).toBe('error');
      expect(controller.getSnapshot().lastError?.code).toBe('JAVA_NOT_FOUND');
      controller.dispose();
    });

    it('fails with EULA_NOT_ACCEPTED until acceptEula() is explicitly called', async () => {
      const { controller } = await setupHarness({ eulaAccepted: false });

      await expect(controller.startHosting()).rejects.toMatchObject({ code: 'EULA_NOT_ACCEPTED' });
      expect(controller.getSnapshot().state).toBe('error');

      await controller.acceptEula();
      await controller.startHosting();
      expect(controller.getSnapshot().state).toBe('hosting');
      controller.dispose();
    });

    it('fails with PLAYIT_NOT_FOUND when playit binary is missing', async () => {
      const { configStore, secretStore, storage } = await setupHarness();
      const controller = new HostController({
        configStore,
        secretStore,
        createStorageAdapter: () => storage,
        runner: new FakeMinecraftRunner(),
        playit: new FakePlayitManager(),
        detectJavaFn: async () => ({
          executablePath: 'java',
          versionRaw: '21',
          majorVersion: 21,
        }),
        detectPlayitFn: async () => {
          throw new WorldPassError('PLAYIT_NOT_FOUND', 'playit missing');
        },
      });

      await expect(controller.startHosting()).rejects.toMatchObject({ code: 'PLAYIT_NOT_FOUND' });
      expect(controller.getSnapshot().state).toBe('error');
      controller.dispose();
    });

    it('skips playit detection and startup in LAN-only mode when playitSecretKey is omitted', async () => {
      const storage = new InMemoryStorageAdapter();
      const { configStore, secretStore, worldId } = await setupHarness({ storage });
      await secretStore.setWorldSecrets(worldId, {
        accessKeyId: 'r2-key',
        secretAccessKey: 'r2-secret',
      });
      const playit = new FakePlayitManager();
      const controller = new HostController({
        configStore,
        secretStore,
        createStorageAdapter: () => storage,
        runner: new FakeMinecraftRunner(),
        playit,
        detectJavaFn: async () => ({
          executablePath: 'java',
          versionRaw: '21',
          majorVersion: 21,
        }),
        detectPlayitFn: async () => {
          throw new WorldPassError('PLAYIT_NOT_FOUND', 'playit missing');
        },
      });

      await controller.startHosting();
      expect(controller.getSnapshot().state).toBe('hosting');
      expect(playit.startCalls).toHaveLength(0);
      controller.dispose();
    });

    it('fails with LOCK_HELD_BY_OTHER and succeeds with force: true takeover', async () => {
      const now = () => new Date('2026-05-01T12:00:00.000Z');
      const storage = new InMemoryStorageAdapter({ now });
      const { controller, worldId } = await setupHarness({ storage, now });

      // Bob acquires the lock first
      const bobLock = new LockManager({
        storage,
        worldId,
        ownerId: 'client-bob',
        ownerName: 'Bob',
      });
      await bobLock.acquire();

      // Alice tries without force -> LOCK_HELD_BY_OTHER and remoteLock populated for ForceTakeoverModal
      await expect(controller.startHosting()).rejects.toMatchObject({
        code: 'LOCK_HELD_BY_OTHER',
      });
      expect(controller.getSnapshot().state).toBe('error');
      expect(controller.getSnapshot().lastError?.code).toBe('LOCK_HELD_BY_OTHER');
      expect(controller.getSnapshot().lock).toMatchObject({
        ownerId: 'client-bob',
        ownerName: 'Bob',
        epoch: 1,
        state: 'hosting',
      });

      // Alice retries with force: true -> succeeds with epoch 2
      await controller.startHosting({ force: true });
      expect(controller.getSnapshot().state).toBe('hosting');
      expect(controller.getSnapshot().lock?.epoch).toBe(2);
      expect(controller.getSnapshot().lock?.ownerName).toBe('Alice');

      controller.dispose();
    });
  });

  it('gates launch on DRIFT_DETECTED by default (releasing lock) and proceeds when allowDrift: true', async () => {
    const { controller, storage, runner, playit, worldId } = await setupHarness({
      serverJarContent: 'local-server-jar-v2',
      mods: { 'mod-a.jar': 'v2-changed', 'mod-c.jar': 'new-mod' },
      lastSyncedSnapshotId: 'snap-1',
      lastSyncedEpoch: 1,
    });

    await seedCloudSnapshot({
      storage,
      worldId,
      snapshotId: 'snap-1',
      epoch: 1,
      createdBy: 'Alice',
      worldContent: 'world-v1',
      serverJarContent: 'remote-server-jar-v1',
      mods: { 'mod-a.jar': 'v1-old', 'mod-b.jar': 'removed-mod' },
    });

    const warnings: HostWarning[] = [];
    controller.onWarning((w) => warnings.push(w));

    // Default startHosting() must gate launch, release lock, and set error state
    await expect(controller.startHosting()).rejects.toMatchObject({ code: 'DRIFT_DETECTED' });
    expect(controller.getSnapshot().state).toBe('error');
    expect(controller.getSnapshot().lastError?.code).toBe('DRIFT_DETECTED');
    expect(controller.getSnapshot().drift).toEqual({
      matches: false,
      jarChanged: true,
      addedMods: ['mod-c.jar'],
      removedMods: ['mod-b.jar'],
      changedMods: ['mod-a.jar'],
    });
    expect(warnings.some((w) => w.code === 'DRIFT_DETECTED')).toBe(true);
    expect(runner.startCalls).toHaveLength(0);
    expect(playit.startCalls).toHaveLength(0);
    expect(await inspectRemoteLock(storage, worldId)).toBeNull();

    // Explicit allowDrift: true still emits warning and proceeds to hosting
    warnings.length = 0;
    await controller.startHosting({ allowDrift: true });
    expect(controller.getSnapshot().state).toBe('hosting');
    expect(warnings.some((w) => w.code === 'DRIFT_DETECTED')).toBe(true);
    expect(runner.startCalls).toHaveLength(1);
    expect(playit.startCalls).toHaveLength(1);

    controller.dispose();
  });

  describe('conflict pause & resolution', () => {
    it('pauses in conflict and resolves with use_cloud (creating .bak backup and updating sync state)', async () => {
      const { controller, storage, serverDir, configStore, worldId } = await setupHarness({
        worldContent: 'my-local-unsynced-world',
        lastSyncedSnapshotId: 'snap-old',
        lastSyncedEpoch: 1,
      });

      await seedCloudSnapshot({
        storage,
        worldId,
        snapshotId: 'snap-cloud-2',
        epoch: 3,
        createdBy: 'Bob',
        worldContent: 'cloud-latest-world-content',
      });

      await controller.startHosting();

      const conflictSnap = controller.getSnapshot();
      expect(conflictSnap.state).toBe('conflict');
      expect(conflictSnap.conflict).toMatchObject({
        localSnapshotId: 'snap-old',
        localEpoch: 1,
        cloudSnapshotId: 'snap-cloud-2',
        cloudEpoch: 3,
        cloudCreatedBy: 'Bob',
      });

      await controller.resolveConflict('use_cloud');

      expect(controller.getSnapshot().state).toBe('hosting');
      expect(controller.getSnapshot().conflict).toBeNull();

      // Cloud world was extracted
      const currentLevelDat = await readFile(path.join(serverDir, 'world', 'level.dat'), 'utf8');
      expect(currentLevelDat).toBe('cloud-latest-world-content');

      // Local world was backed up with .bak- suffix
      const dirEntries = await readdir(serverDir);
      const backupDir = dirEntries.find((name) => name.startsWith('world.bak-'));
      expect(backupDir).toBeDefined();
      const backedUpData = await readFile(path.join(serverDir, backupDir!, 'level.dat'), 'utf8');
      expect(backedUpData).toBe('my-local-unsynced-world');

      // Sync state updated
      const cfg = await configStore.load();
      expect(cfg.worlds[0]?.lastSyncedSnapshotId).toBe('snap-cloud-2');
      expect(cfg.worlds[0]?.lastSyncedEpoch).toBe(3);

      controller.dispose();
    });

    it('pauses in conflict and resolves with keep_local (skipping download)', async () => {
      const { controller, storage, serverDir, worldId } = await setupHarness({
        worldContent: 'keep-my-local-world',
        lastSyncedSnapshotId: 'snap-old',
        lastSyncedEpoch: 1,
      });

      await seedCloudSnapshot({
        storage,
        worldId,
        snapshotId: 'snap-cloud-2',
        epoch: 3,
        createdBy: 'Bob',
        worldContent: 'cloud-world-should-not-overwrite',
      });

      await controller.startHosting();
      expect(controller.getSnapshot().state).toBe('conflict');

      await controller.resolveConflict('keep_local');

      expect(controller.getSnapshot().state).toBe('hosting');
      expect(controller.getSnapshot().conflict).toBeNull();

      const currentLevelDat = await readFile(path.join(serverDir, 'world', 'level.dat'), 'utf8');
      expect(currentLevelDat).toBe('keep-my-local-world');

      controller.dispose();
    });
  });

  it('keeps lock on upload failure, transitions to upload_failed, and succeeds on retryUpload()', async () => {
    const innerStorage = new InMemoryStorageAdapter({
      now: () => new Date('2026-05-01T12:00:00.000Z'),
    });
    let failSnapshotPuts = false;

    const flakyStorage: StorageAdapter = {
      getObject: (key, opts) => innerStorage.getObject(key, opts),
      headObject: (key, opts) => innerStorage.headObject(key, opts),
      deleteObject: (key, opts) => innerStorage.deleteObject(key, opts),
      listObjects: (prefix, opts) => innerStorage.listObjects(prefix, opts),
      getServerTime: (opts) => innerStorage.getServerTime(opts),
      putObject: (
        key: string,
        body: Uint8Array,
        opts?: PutObjectOptions,
      ): Promise<PutObjectResult> => {
        if (failSnapshotPuts && key.includes('/snapshots/')) {
          return Promise.reject(new WorldPassError('STORAGE_ERROR', 'Simulated network outage'));
        }
        return innerStorage.putObject(key, body, opts);
      },
    };

    const { controller, configStore, worldId } = await setupHarness({ storage: flakyStorage });

    await controller.startHosting();
    expect(controller.getSnapshot().state).toBe('hosting');

    // Simulate network drop during upload
    failSnapshotPuts = true;
    await expect(controller.stopAndUpload({ note: 'Retry test' })).rejects.toMatchObject({
      code: 'STORAGE_ERROR',
    });

    // Controller must be in upload_failed and STILL HOLD the lock!
    expect(controller.getSnapshot().state).toBe('upload_failed');
    expect(controller.getSnapshot().lastError?.code).toBe('STORAGE_ERROR');
    expect(controller.getSnapshot().lock).not.toBeNull();
    const stillLocked = await innerStorage.getObject(getLockKey(worldId));
    expect(stillLocked.body.byteLength).toBeGreaterThan(0);

    // Network recovers -> retryUpload succeeds, commits snapshot, releases lock, returns to idle
    failSnapshotPuts = false;
    const retryResult = await controller.retryUpload();
    expect(retryResult.entry.note).toBe('Retry test');
    expect(controller.getSnapshot().state).toBe('idle');
    expect(controller.getSnapshot().lock).toBeNull();

    // Lock released from storage
    expect(await inspectRemoteLock(innerStorage, worldId)).toBeNull();

    // ConfigStore sync state updated
    const cfg = await configStore.load();
    expect(cfg.worlds[0]?.lastSyncedSnapshotId).toBe(retryResult.entry.snapshotId);

    controller.dispose();
  });

  it('transitions to fenced on LOCK_LOST from heartbeat and blocks further uploads', async () => {
    const now = () => new Date('2026-05-01T12:00:00.000Z');
    const storage = new InMemoryStorageAdapter({ now });
    const { controller, runner, playit, worldId } = await setupHarness({
      storage,
      now,
      lockHeartbeatIntervalMs: 25,
    });

    const warnings: HostWarning[] = [];
    controller.onWarning((w) => warnings.push(w));

    const fencedPromise = new Promise<void>((resolve) => {
      const unsub = controller.onStateChange((snap) => {
        if (snap.state === 'fenced') {
          unsub();
          resolve();
        }
      });
    });

    await controller.startHosting();
    runner.emitReady();
    expect(controller.getSnapshot().state).toBe('hosting');
    expect(controller.getSnapshot().serverReady).toBe(true);

    // Bob force-steals the lock mid-session
    const bobLock = new LockManager({
      storage,
      worldId,
      ownerId: 'client-bob',
      ownerName: 'Bob',
    });
    const bobLease = await bobLock.acquire({ force: true });
    expect(bobLease.epoch).toBe(2);

    // Wait for Alice's heartbeat to detect LOCK_LOST and fence her controller
    await fencedPromise;

    expect(controller.getSnapshot().state).toBe('fenced');
    expect(controller.getSnapshot().lock).toBeNull();
    expect(controller.getSnapshot().serverReady).toBe(false);
    // Fencing must immediately kill split-brain Minecraft & playit processes
    expect(runner.forceKillCalls).toBe(1);
    expect(runner.isRunning()).toBe(false);
    expect(playit.isRunning()).toBe(false);
    expect(warnings.some((w) => w.code === 'LOCK_LOST')).toBe(true);

    // Subsequent upload attempts are blocked
    await expect(controller.retryUpload()).rejects.toMatchObject({ code: 'LOCK_LOST' });
    await expect(controller.stopAndUpload()).rejects.toMatchObject({
      code: 'INVALID_STATE_TRANSITION',
    });

    // Resetting from fenced returns to idle and does NOT delete Bob's lock
    await controller.resetFromErrorOrFenced();
    expect(controller.getSnapshot().state).toBe('idle');

    const lockAfterReset = await storage.getObject(getLockKey(worldId));
    const parsedLock = JSON.parse(Buffer.from(lockAfterReset.body).toString('utf8')) as {
      ownerName: string;
      epoch: number;
    };
    expect(parsedLock.ownerName).toBe('Bob');
    expect(parsedLock.epoch).toBe(2);

    controller.dispose();
  });

  it('handles STOP_TIMEOUT without auto-killing, transitions to upload_failed on forceKill(), and completes via retryUpload()', async () => {
    const { controller, runner, playit } = await setupHarness();
    const warnings: HostWarning[] = [];
    controller.onWarning((w) => warnings.push(w));

    await controller.startHosting();
    expect(controller.getSnapshot().state).toBe('hosting');

    runner.failNextStopWithTimeout = true;
    await expect(controller.stopAndUpload()).rejects.toMatchObject({ code: 'STOP_TIMEOUT' });

    // Remains in 'stopping' with stopTimedOut: true and NEVER auto-kills
    expect(controller.getSnapshot().state).toBe('stopping');
    expect(controller.getSnapshot().stopTimedOut).toBe(true);
    expect(runner.isRunning()).toBe(true);
    expect(runner.forceKillCalls).toBe(0);
    expect(warnings.some((w) => w.code === 'STOP_TIMEOUT')).toBe(true);

    // Explicit forceKill() terminates runner & playit, preserves lock, and transitions to 'upload_failed'
    await controller.forceKill();
    expect(runner.forceKillCalls).toBe(1);
    expect(runner.isRunning()).toBe(false);
    expect(playit.isRunning()).toBe(false);
    expect(controller.getSnapshot().stopTimedOut).toBe(false);
    expect(controller.getSnapshot().state).toBe('upload_failed');
    expect(controller.getSnapshot().lock).not.toBeNull();
    expect(controller.getSnapshot().lastError?.code).toBe('UPLOAD_FAILED');

    // Now retryUpload() completes upload, releases lock, and returns to 'idle'
    const result = await controller.retryUpload();
    expect(result.entry.snapshotId).toBe('snap-test-1');
    expect(controller.getSnapshot().state).toBe('idle');
    expect(controller.getSnapshot().lock).toBeNull();

    controller.dispose();
  });

  it('rejects invalid state transitions cleanly', async () => {
    const { controller } = await setupHarness();

    await expect(controller.stopAndUpload()).rejects.toMatchObject({
      code: 'INVALID_STATE_TRANSITION',
    });
    await expect(controller.retryUpload()).rejects.toMatchObject({
      code: 'INVALID_STATE_TRANSITION',
    });
    await expect(controller.resolveConflict('use_cloud')).rejects.toMatchObject({
      code: 'INVALID_STATE_TRANSITION',
    });
    await expect(controller.resetFromErrorOrFenced()).rejects.toMatchObject({
      code: 'INVALID_STATE_TRANSITION',
    });

    await controller.startHosting();
    await expect(controller.startHosting()).rejects.toMatchObject({
      code: 'INVALID_STATE_TRANSITION',
    });

    controller.dispose();
  });

  it('does not deadlock in uploading when lock release fails after uploadSnapshot succeeds', async () => {
    const innerStorage = new InMemoryStorageAdapter({
      now: () => new Date('2026-05-01T12:00:00.000Z'),
    });
    let failLockRelease = true;

    const storageWithFailingRelease: StorageAdapter = {
      getObject: (key, opts) => innerStorage.getObject(key, opts),
      headObject: (key, opts) => innerStorage.headObject(key, opts),
      putObject: (key, body, opts) => {
        if (failLockRelease && key.endsWith('/lock.json')) {
          const text = Buffer.from(body).toString('utf8');
          if (text.includes('"state":"released"')) {
            return Promise.reject(new WorldPassError('STORAGE_ERROR', 'Transient release failure'));
          }
        }
        return innerStorage.putObject(key, body, opts);
      },
      listObjects: (prefix, opts) => innerStorage.listObjects(prefix, opts),
      getServerTime: (opts) => innerStorage.getServerTime(opts),
      deleteObject: (key, opts) => {
        if (failLockRelease && key.endsWith('/lock.json')) {
          return Promise.reject(new WorldPassError('STORAGE_ERROR', 'Transient delete failure'));
        }
        return innerStorage.deleteObject(key, opts);
      },
    };

    const { controller } = await setupHarness({ storage: storageWithFailingRelease });
    const warnings: HostWarning[] = [];
    controller.onWarning((w) => warnings.push(w));

    await controller.startHosting();
    expect(controller.getSnapshot().state).toBe('hosting');

    const result = await controller.stopAndUpload({ note: 'Committed despite release error' });
    expect(result.entry.snapshotId).toBe('snap-test-1');
    expect(controller.getSnapshot().state).toBe('idle');
    expect(controller.getSnapshot().lock).toBeNull();
    expect(warnings.some((w) => w.code === 'LOCK_RELEASE_FAILED')).toBe(true);

    // Controller can cleanly start a new session afterwards
    failLockRelease = false;
    await controller.startHosting({ force: true });
    expect(controller.getSnapshot().state).toBe('hosting');
    expect(controller.getSnapshot().lock?.epoch).toBe(2);

    controller.dispose();
  });

  it('remains fenced and throws LOCK_LOST if heartbeat fences during metadata fetch before conflict', async () => {
    const now = () => new Date('2026-05-01T12:00:00.000Z');
    const innerStorage = new InMemoryStorageAdapter({ now });
    const worldId = 'smp-world';

    await seedCloudSnapshot({
      storage: innerStorage,
      worldId,
      snapshotId: 'snap-cloud-race',
      epoch: 1,
      createdBy: 'Bob',
      worldContent: 'cloud-race-world',
    });

    let fenceSignalResolve: (() => void) | null = null;
    const fenceSignal = new Promise<void>((resolve) => {
      fenceSignalResolve = resolve;
    });
    let triggeredSteal = false;

    const racingStorage: StorageAdapter = {
      headObject: (key, opts) => innerStorage.headObject(key, opts),
      putObject: (key, body, opts) => innerStorage.putObject(key, body, opts),
      deleteObject: (key, opts) => innerStorage.deleteObject(key, opts),
      listObjects: (prefix, opts) => innerStorage.listObjects(prefix, opts),
      getServerTime: (opts) => innerStorage.getServerTime(opts),
      getObject: async (key, opts) => {
        if (!triggeredSteal && key === getMetadataKey(worldId)) {
          triggeredSteal = true;
          // Another client steals the lock while metadata is being fetched
          const bobLock = new LockManager({
            storage: innerStorage,
            worldId,
            ownerId: 'client-bob',
            ownerName: 'Bob',
          });
          await bobLock.acquire({ force: true });
          // Wait until Alice's heartbeat detects LOCK_LOST and transitions to fenced
          await fenceSignal;
        }
        return innerStorage.getObject(key, opts);
      },
    };

    const { controller } = await setupHarness({
      worldId,
      storage: racingStorage,
      now,
      worldContent: 'local-world-present',
      lastSyncedSnapshotId: 'snap-old',
      lastSyncedEpoch: 1,
      lockHeartbeatIntervalMs: 15,
    });

    controller.onStateChange((snap) => {
      if (snap.state === 'fenced') {
        fenceSignalResolve?.();
      }
    });

    await expect(controller.startHosting()).rejects.toMatchObject({ code: 'LOCK_LOST' });
    expect(controller.getSnapshot().state).toBe('fenced');
    expect(controller.getSnapshot().conflict).toBeNull();

    controller.dispose();
  });

  it('rejects concurrent re-entrant stopAndUpload() calls cleanly without duplicate uploads', async () => {
    const { controller, runner, storage, worldId } = await setupHarness();

    await controller.startHosting();
    expect(controller.getSnapshot().state).toBe('hosting');

    let releaseStop!: () => void;
    runner.stopGate = new Promise<void>((resolve) => {
      releaseStop = resolve;
    });

    const firstStop = controller.stopAndUpload({ note: 'First stop' });

    // Second concurrent call must fail immediately with INVALID_STATE_TRANSITION
    await expect(controller.stopAndUpload({ note: 'Duplicate stop' })).rejects.toMatchObject({
      code: 'INVALID_STATE_TRANSITION',
    });

    releaseStop();
    const result = await firstStop;

    expect(result.entry.snapshotId).toBe('snap-test-1');
    expect(runner.stopCalls).toBe(1);
    expect(controller.getSnapshot().state).toBe('idle');

    const manifestObj = await storage.getObject(getSnapshotManifestKey(worldId));
    const manifest = SnapshotManifestSchema.parse(
      JSON.parse(Buffer.from(manifestObj.body).toString('utf8')),
    );
    expect(manifest.snapshots).toHaveLength(1);

    controller.dispose();
  });

  it('transitions to upload_failed instead of wedging in stopping when lock setState(uploading) fails transiently', async () => {
    const innerStorage = new InMemoryStorageAdapter({
      now: () => new Date('2026-05-01T12:00:00.000Z'),
    });
    let failLockUpdate = false;

    const flakyStorage: StorageAdapter = {
      getObject: (key, opts) => innerStorage.getObject(key, opts),
      headObject: (key, opts) => innerStorage.headObject(key, opts),
      deleteObject: (key, opts) => innerStorage.deleteObject(key, opts),
      listObjects: (prefix, opts) => innerStorage.listObjects(prefix, opts),
      getServerTime: (opts) => innerStorage.getServerTime(opts),
      putObject: (key, body, opts) => {
        if (failLockUpdate && key.endsWith('/lock.json')) {
          return Promise.reject(new WorldPassError('STORAGE_ERROR', 'Transient R2 503'));
        }
        return innerStorage.putObject(key, body, opts);
      },
    };

    const { controller } = await setupHarness({ storage: flakyStorage });
    await controller.startHosting();

    failLockUpdate = true;
    await expect(controller.stopAndUpload()).rejects.toMatchObject({ code: 'STORAGE_ERROR' });
    expect(controller.getSnapshot().state).toBe('upload_failed');
    expect(controller.getSnapshot().lock).not.toBeNull();

    failLockUpdate = false;
    const retryResult = await controller.retryUpload();
    expect(retryResult.entry.snapshotId).toBe('snap-test-1');
    expect(controller.getSnapshot().state).toBe('idle');

    controller.dispose();
  });

  it('stops playit, releases lock without uploading, and enters error on unexpected Minecraft exit', async () => {
    const { controller, runner, playit, storage, worldId } = await setupHarness();
    const warnings: HostWarning[] = [];
    controller.onWarning((w) => warnings.push(w));

    await controller.startHosting();
    expect(controller.getSnapshot().state).toBe('hosting');

    runner.emitUnexpectedExit(137, null);
    // Allow best-effort async lock release to settle
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(controller.getSnapshot().state).toBe('error');
    expect(controller.getSnapshot().lastError?.code).toBe('PROCESS_START_FAILED');
    expect(controller.getSnapshot().lock).toBeNull();
    expect(playit.isRunning()).toBe(false);
    expect(warnings.some((w) => w.code === 'MINECRAFT_UNEXPECTED_EXIT')).toBe(true);
    expect(await inspectRemoteLock(storage, worldId)).toBeNull();
    // Must NOT have uploaded a crashed snapshot
    await expect(storage.getObject(getSnapshotManifestKey(worldId))).rejects.toMatchObject({
      code: 'STORAGE_NOT_FOUND',
    });

    controller.dispose();
  });

  it('supports cancelConflict() by releasing lock and returning to idle', async () => {
    const { controller, storage, worldId } = await setupHarness({
      worldContent: 'local-conflict-world',
      lastSyncedSnapshotId: 'snap-old',
      lastSyncedEpoch: 1,
    });

    await seedCloudSnapshot({
      storage,
      worldId,
      snapshotId: 'snap-cloud-2',
      epoch: 2,
      createdBy: 'Bob',
      worldContent: 'cloud-conflict-world',
    });

    await expect(controller.cancelConflict()).rejects.toMatchObject({
      code: 'INVALID_STATE_TRANSITION',
    });

    await controller.startHosting();
    expect(controller.getSnapshot().state).toBe('conflict');

    await controller.cancelConflict();
    expect(controller.getSnapshot().state).toBe('idle');
    expect(controller.getSnapshot().conflict).toBeNull();
    expect(controller.getSnapshot().lock).toBeNull();
    expect(await inspectRemoteLock(storage, worldId)).toBeNull();

    controller.dispose();
  });

  it('inspects remote lock & metadata via refreshStatus() and clears stale fields safely', async () => {
    const now = () => new Date('2026-05-01T12:00:00.000Z');
    const storage = new InMemoryStorageAdapter({ now });
    const { controller, worldId } = await setupHarness({ storage, now });

    await seedCloudSnapshot({
      storage,
      worldId,
      snapshotId: 'snap-meta-1',
      epoch: 1,
      createdBy: 'Bob',
      worldContent: 'meta-world',
    });

    const bobLock = new LockManager({
      storage,
      worldId,
      ownerId: 'client-bob',
      ownerName: 'Bob',
    });
    await bobLock.acquire();

    const snap = await controller.refreshStatus();
    expect(snap.worldId).toBe(worldId);
    expect(snap.lock).toMatchObject({
      ownerId: 'client-bob',
      ownerName: 'Bob',
      epoch: 1,
      state: 'hosting',
    });
    expect(snap.latestMetadata?.latestSnapshotId).toBe('snap-meta-1');

    controller.clearWorldScopedState(null);
    expect(controller.getSnapshot().worldId).toBeNull();
    expect(controller.getSnapshot().lock).toBeNull();
    expect(controller.getSnapshot().latestMetadata).toBeNull();

    controller.dispose();
  });

  it('kills running child processes on dispose() and shutdownForQuit() and guards forceKill() states', async () => {
    const { controller, runner, playit } = await setupHarness();

    await expect(controller.forceKill()).rejects.toMatchObject({
      code: 'INVALID_STATE_TRANSITION',
    });

    await controller.startHosting();
    expect(runner.isRunning()).toBe(true);
    expect(playit.isRunning()).toBe(true);

    await controller.shutdownForQuit();
    expect(runner.isRunning()).toBe(false);
    expect(playit.isRunning()).toBe(false);
    expect(runner.forceKillCalls).toBe(1);
    expect(playit.stopCalls).toBe(1);
  });

  it('coordinates runExclusiveRestore() against startHosting() and concurrent restores', async () => {
    const { controller } = await setupHarness();

    let releaseRestore!: () => void;
    const restoreGate = new Promise<void>((resolve) => {
      releaseRestore = resolve;
    });

    const restorePromise = controller.runExclusiveRestore(async () => {
      await restoreGate;
      return 'restored';
    });

    await expect(controller.startHosting()).rejects.toMatchObject({
      code: 'INVALID_STATE_TRANSITION',
    });
    await expect(controller.runExclusiveRestore(async () => 'dup')).rejects.toMatchObject({
      code: 'INVALID_STATE_TRANSITION',
    });

    releaseRestore();
    expect(await restorePromise).toBe('restored');

    controller.dispose();
  });

  describe('iteration 2 hardening regressions', () => {
    it('never overwrites fenced state with upload_failed during stopAndUpload or forceKill', async () => {
      const now = () => new Date('2026-05-01T12:00:00.000Z');
      const storage = new InMemoryStorageAdapter({ now });
      const { controller, runner, worldId } = await setupHarness({
        storage,
        now,
        lockHeartbeatIntervalMs: 20,
      });

      await controller.startHosting();
      expect(controller.getSnapshot().state).toBe('hosting');

      // Simulate stop timeout so we enter stopping with stopTimedOut=true
      runner.failNextStopWithTimeout = true;
      await expect(controller.stopAndUpload()).rejects.toMatchObject({ code: 'STOP_TIMEOUT' });
      expect(controller.getSnapshot().state).toBe('stopping');
      expect(controller.getSnapshot().stopTimedOut).toBe(true);

      // Hijack the remote lock so heartbeat fences the controller
      const intruder = new LockManager({
        storage,
        worldId,
        ownerId: 'client-intruder',
        ownerName: 'Intruder',
      });
      await intruder.acquire({ force: true });

      // Wait for heartbeat to detect lock loss and enter fenced
      await new Promise((resolve) => setTimeout(resolve, 60));
      expect(controller.getSnapshot().state).toBe('fenced');

      // forceKill while fenced must not overwrite fenced with upload_failed
      await controller.forceKill();
      expect(controller.getSnapshot().state).toBe('fenced');

      // resetFromErrorOrFenced recovers cleanly
      await controller.resetFromErrorOrFenced();
      expect(controller.getSnapshot().state).toBe('idle');

      controller.dispose();
    });

    it('rejects forceKill during active graceful stop before timeout, and transitions hosting -> error cleanly', async () => {
      const { controller, runner, playit, storage, worldId } = await setupHarness();

      await controller.startHosting();
      expect(controller.getSnapshot().state).toBe('hosting');

      // Block runner.stop() without timeout
      let releaseStop!: () => void;
      runner.stopGate = new Promise<void>((resolve) => {
        releaseStop = resolve;
      });
      const stopPromise = controller.stopAndUpload();
      await Promise.resolve();
      expect(controller.getSnapshot().state).toBe('stopping');

      // forceKill before STOP_TIMEOUT must be rejected
      await expect(controller.forceKill()).rejects.toMatchObject({
        code: 'INVALID_STATE_TRANSITION',
      });

      releaseStop();
      runner.stopGate = null;
      await stopPromise;
      expect(controller.getSnapshot().state).toBe('idle');

      // Now start again and forceKill directly from hosting -> must release lock & enter error
      await controller.startHosting();
      expect(controller.getSnapshot().state).toBe('hosting');

      await controller.forceKill();
      expect(controller.getSnapshot().state).toBe('error');
      expect(controller.getSnapshot().lastError).toEqual({
        code: 'PROCESS_START_FAILED',
        message: 'Server was force-killed.',
      });
      expect(runner.isRunning()).toBe(false);
      expect(playit.isRunning()).toBe(false);
      expect(await inspectRemoteLock(storage, worldId)).toBeNull();

      controller.dispose();
    });

    it('fails startup if Minecraft exits immediately during runner.start() and awaits pendingExitCleanup on restart', async () => {
      const { controller, runner, playit } = await setupHarness();

      // Case 1: runner exits immediately before runner.start() resolves
      const origStart = runner.start.bind(runner);
      runner.start = async (opts) => {
        const res = await origStart(opts);
        runner.running = false;
        return res;
      };

      await expect(controller.startHosting()).rejects.toMatchObject({
        code: 'PROCESS_START_FAILED',
      });
      expect(controller.getSnapshot().state).toBe('error');

      // Restore normal runner.start
      runner.start = origStart;
      await controller.resetFromErrorOrFenced();
      await controller.startHosting();
      expect(controller.getSnapshot().state).toBe('hosting');

      // Case 2: unexpected exit triggers async playit.stop() cleanup; immediate reset must await it
      let cleanupFinished = false;
      let releaseCleanup!: () => void;
      playit.stopGate = new Promise<void>((resolve) => {
        releaseCleanup = () => {
          cleanupFinished = true;
          resolve();
        };
      });

      runner.emitUnexpectedExit(1, null);
      expect(controller.getSnapshot().state).toBe('error');

      let resetDone = false;
      const resetPromise = controller.resetFromErrorOrFenced().then(() => {
        resetDone = true;
      });

      // Concurrent reset and startHosting during in-flight reset must be rejected
      await expect(controller.resetFromErrorOrFenced()).rejects.toMatchObject({
        code: 'INVALID_STATE_TRANSITION',
      });
      await expect(controller.startHosting()).rejects.toMatchObject({
        code: 'INVALID_STATE_TRANSITION',
      });

      await Promise.resolve();
      expect(resetDone).toBe(false);

      releaseCleanup();
      playit.stopGate = null;
      await resetPromise;
      expect(cleanupFinished).toBe(true);
      expect(resetDone).toBe(true);
      expect(controller.getSnapshot().state).toBe('idle');

      controller.dispose();
    });

    it('drops stale refreshStatus() results when invalidated by clearWorldScopedState or startHosting', async () => {
      const now = () => new Date('2026-05-01T12:00:00.000Z');
      const storage = new InMemoryStorageAdapter({ now });
      const { controller, worldId } = await setupHarness({ storage, now });

      await seedCloudSnapshot({
        storage,
        worldId,
        snapshotId: 'snap-slow-1',
        epoch: 1,
        createdBy: 'Bob',
        worldContent: 'slow-world',
      });

      // Delay getObject so refreshStatus hangs in flight
      let releaseGet!: () => void;
      const getGate = new Promise<void>((resolve) => {
        releaseGet = resolve;
      });
      const origGet = storage.getObject.bind(storage);
      storage.getObject = async (key: string) => {
        await getGate;
        return origGet(key);
      };

      const staleRefresh = controller.refreshStatus();
      await Promise.resolve();
      await Promise.resolve();

      // Invalidate with clearWorldScopedState before the slow R2 fetch finishes
      controller.clearWorldScopedState(null);
      releaseGet();
      await staleRefresh;

      expect(controller.getSnapshot().worldId).toBeNull();
      expect(controller.getSnapshot().latestMetadata).toBeNull();

      controller.dispose();
    });

    it('sets remote lock state to uploading in retryUpload() after STOP_TIMEOUT + forceKill', async () => {
      const now = () => new Date('2026-05-01T12:00:00.000Z');
      const storage = new InMemoryStorageAdapter({ now });
      const { controller, runner, worldId } = await setupHarness({ storage, now });

      await controller.startHosting();

      runner.failNextStopWithTimeout = true;
      await expect(controller.stopAndUpload()).rejects.toMatchObject({ code: 'STOP_TIMEOUT' });
      await controller.forceKill();
      expect(controller.getSnapshot().state).toBe('upload_failed');

      // Remote lock is still in 'hosting' state before retryUpload
      const beforeRetry = await inspectRemoteLock(storage, worldId);
      expect(beforeRetry?.lock.state).toBe('hosting');

      const seenLockStates: string[] = [];
      const origPut = storage.putObject.bind(storage);
      storage.putObject = async (
        key: string,
        body: Uint8Array,
        opts?: PutObjectOptions,
      ): Promise<PutObjectResult> => {
        if (key === getLockKey(worldId)) {
          const parsed = JSON.parse(Buffer.from(body).toString('utf8')) as { state: string };
          seenLockStates.push(parsed.state);
        }
        return origPut(key, body, opts);
      };

      await controller.retryUpload();
      expect(seenLockStates).toContain('uploading');
      expect(controller.getSnapshot().state).toBe('idle');

      controller.dispose();
    });

    it('updates tunnelAddress and emits state when playit reports a delayed or changed tunnel address', async () => {
      const { controller, playit } = await setupHarness();
      const snapshots: HostControllerSnapshot[] = [];
      controller.onStateChange((snap) => snapshots.push(snap));

      await controller.startHosting();
      expect(controller.getSnapshot().tunnelAddress).toBe('demo-world.gl.joinmc.link');

      playit.emitTunnelAddress('updated-realm.gl.at.ply.gg:25565');
      expect(controller.getSnapshot().tunnelAddress).toBe('updated-realm.gl.at.ply.gg:25565');
      expect(snapshots[snapshots.length - 1]?.tunnelAddress).toBe(
        'updated-realm.gl.at.ply.gg:25565',
      );

      controller.dispose();
    });

    it('subscribes to lockManager.onLeaseRenewed, updates session lease & emits state, and unsubscribes on teardown', async () => {
      const listeners = new Set<(lease: unknown) => void>();
      let unsubscribeCalls = 0;
      const proto = LockManager.prototype as unknown as {
        onLeaseRenewed?: (listener: (lease: unknown) => void) => () => void;
      };
      const originalOnLeaseRenewed = proto.onLeaseRenewed;
      proto.onLeaseRenewed = (listener: (lease: unknown) => void) => {
        listeners.add(listener);
        return () => {
          unsubscribeCalls += 1;
          listeners.delete(listener);
        };
      };

      try {
        const { controller } = await setupHarness();
        const snapshots: HostControllerSnapshot[] = [];
        controller.onStateChange((snap) => snapshots.push(snap));

        await controller.startHosting();
        expect(listeners.size).toBe(1);

        const activeSession = (
          controller as unknown as {
            session: { lockManager: LockManager; lease: unknown } | null;
          }
        ).session;
        expect(activeSession).not.toBeNull();
        const currentLease = activeSession!.lockManager.getActiveLease();
        expect(currentLease).not.toBeNull();

        const snapshotCountBeforeRenewal = snapshots.length;
        const renewedExpiresAt = '2026-05-01T12:15:00.000Z';
        const renewedLease = {
          ...currentLease!,
          leaseExpiresAt: renewedExpiresAt,
          updatedAt: '2026-05-01T12:13:00.000Z',
        };

        (
          activeSession!.lockManager as unknown as { activeLease: typeof renewedLease }
        ).activeLease = renewedLease;

        for (const listener of [...listeners]) {
          listener(renewedLease);
        }

        expect(activeSession!.lease).toEqual(renewedLease);
        expect(snapshots.length).toBeGreaterThan(snapshotCountBeforeRenewal);
        expect(snapshots[snapshots.length - 1]?.lock?.leaseExpiresAt).toBe(renewedExpiresAt);

        await controller.stopAndUpload();
        expect(unsubscribeCalls).toBe(1);
        expect(listeners.size).toBe(0);

        controller.dispose();
      } finally {
        if (originalOnLeaseRenewed === undefined) {
          delete proto.onLeaseRenewed;
        } else {
          proto.onLeaseRenewed = originalOnLeaseRenewed;
        }
      }
    });

    it('guards cancelConflict() with cancelInFlight, detaches session/conflict before release, and preserves fenced state if fenced mid-cancel', async () => {
      const now = () => new Date('2026-05-01T12:00:00.000Z');
      const storage = new InMemoryStorageAdapter({ now });
      const { controller, worldId, serverDir } = await setupHarness({ storage, now });

      await writeFile(path.join(serverDir, 'world', 'level.dat'), 'local-data', 'utf8');
      await seedCloudSnapshot({
        storage,
        worldId,
        snapshotId: 'snap-conflict-1',
        epoch: 1,
        createdBy: 'Bob',
        worldContent: 'cloud-data',
      });

      await controller.startHosting();
      expect(controller.getSnapshot().state).toBe('conflict');

      let releasePut!: () => void;
      const putGate = new Promise<void>((resolve) => {
        releasePut = resolve;
      });
      const origPut = storage.putObject.bind(storage);
      storage.putObject = async (
        key: string,
        body: Uint8Array,
        opts?: PutObjectOptions,
      ): Promise<PutObjectResult> => {
        if (key === getLockKey(worldId)) {
          await putGate;
        }
        return origPut(key, body, opts);
      };

      const cancelPromise = controller.cancelConflict();
      // Conflict and session must be detached immediately before awaiting release
      expect(controller.getSnapshot().conflict).toBeNull();
      expect(controller.getSnapshot().lock).toBeNull();

      // Concurrent operations during cancelConflict must be rejected
      await expect(controller.cancelConflict()).rejects.toMatchObject({
        code: 'INVALID_STATE_TRANSITION',
      });
      await expect(controller.resolveConflict('keep_local')).rejects.toMatchObject({
        code: 'INVALID_STATE_TRANSITION',
      });
      await expect(controller.startHosting()).rejects.toMatchObject({
        code: 'INVALID_STATE_TRANSITION',
      });
      await expect(controller.resetFromErrorOrFenced()).rejects.toMatchObject({
        code: 'INVALID_STATE_TRANSITION',
      });

      releasePut();
      await cancelPromise;
      expect(controller.getSnapshot().state).toBe('idle');

      // Second scenario: fenced mid-cancel must NOT be overwritten to 'idle'
      storage.putObject = async (
        key: string,
        body: Uint8Array,
        opts?: PutObjectOptions,
      ): Promise<PutObjectResult> => {
        if (key === getLockKey(worldId)) {
          const parsed = JSON.parse(Buffer.from(body).toString('utf8')) as { state?: string };
          if (parsed.state === 'released') {
            // Simulate fencing occurring concurrently while release() is awaited
            (controller as unknown as { fenced: boolean; state: HostState }).fenced = true;
            (controller as unknown as { fenced: boolean; state: HostState }).state = 'fenced';
          }
        }
        return origPut(key, body, opts);
      };

      await controller.startHosting();
      expect(controller.getSnapshot().state).toBe('conflict');

      await controller.cancelConflict();
      expect(controller.getSnapshot().state).toBe('fenced');

      controller.dispose();
    });

    it('rejects resetFromErrorOrFenced() while stopAndUpload() is still in flight', async () => {
      const { controller, runner } = await setupHarness();
      await controller.startHosting();

      let releaseStop!: () => void;
      runner.stopGate = new Promise<void>((resolve) => {
        releaseStop = resolve;
      });

      const stopPromise = controller.stopAndUpload();
      await Promise.resolve();

      // Even if fenced while stop is in flight, resetFromErrorOrFenced must reject
      (controller as unknown as { fenced: boolean; state: HostState }).fenced = true;
      (controller as unknown as { fenced: boolean; state: HostState }).state = 'fenced';

      await expect(controller.resetFromErrorOrFenced()).rejects.toMatchObject({
        code: 'INVALID_STATE_TRANSITION',
      });

      releaseStop();
      runner.stopGate = null;
      await expect(stopPromise).rejects.toMatchObject({ code: 'LOCK_LOST' });

      // Once stopInFlight clears, reset succeeds
      await controller.resetFromErrorOrFenced();
      expect(controller.getSnapshot().state).toBe('idle');

      controller.dispose();
    });

    it('proceeds to upload and emits PLAYIT_STOP_WARNING if playit.stop() throws during stopAndUpload()', async () => {
      const { controller, playit } = await setupHarness();
      const warnings: HostWarning[] = [];
      controller.onWarning((w) => warnings.push(w));

      await controller.startHosting();
      playit.stop = async () => {
        throw new Error('playit SIGTERM failed');
      };

      const result = await controller.stopAndUpload({ note: 'resilient upload' });
      expect(result.entry.note).toBe('resilient upload');
      expect(controller.getSnapshot().state).toBe('idle');
      expect(warnings.some((w) => w.code === 'PLAYIT_STOP_WARNING')).toBe(true);

      controller.dispose();
    });

    it('returns snapshot cleanly in refreshStatus() when getWorldSecrets() or createStorageAdapter() throws', async () => {
      const { controller, configStore, secretStore, runner, playit, worldId } =
        await setupHarness();

      const origGetSecrets = secretStore.getWorldSecrets.bind(secretStore);
      secretStore.getWorldSecrets = async () => {
        throw new Error('keyring locked');
      };
      const snap1 = await controller.refreshStatus(worldId);
      expect(snap1.worldId).toBe(worldId);
      expect(snap1.lock).toBeNull();
      secretStore.getWorldSecrets = origGetSecrets;

      const controller2 = new HostController({
        configStore,
        secretStore,
        runner,
        playit,
        createStorageAdapter: () => {
          throw new Error('bad r2 endpoint');
        },
      });
      const snap2 = await controller2.refreshStatus(worldId);
      expect(snap2.worldId).toBe(worldId);
      expect(snap2.latestMetadata).toBeNull();

      controller.dispose();
      controller2.dispose();
    });

    it('rejects swapped remote metadata.json and manifest.json with mismatched worldId', async () => {
      const now = () => new Date('2026-05-01T12:00:00.000Z');
      const storage = new InMemoryStorageAdapter({ now });
      const { controller, worldId } = await setupHarness({ storage, now });

      // Write metadata with wrong worldId under this world's key
      const badMetadata = {
        schemaVersion: SCHEMA_VERSION,
        worldId: 'other-world',
        displayName: 'Other World',
        latestSnapshotId: null,
        latestEpoch: 0,
        driftFingerprint: null,
        updatedAt: now().toISOString(),
      };
      await storage.putObject(
        getMetadataKey(worldId),
        Buffer.from(JSON.stringify(badMetadata), 'utf8'),
      );

      await expect(controller.startHosting()).rejects.toMatchObject({
        code: 'VALIDATION_ERROR',
      });
      expect(controller.getSnapshot().state).toBe('error');
      await controller.resetFromErrorOrFenced();

      // Now write valid metadata, but mismatched manifest worldId
      const goodMetadata = { ...badMetadata, worldId };
      await storage.putObject(
        getMetadataKey(worldId),
        Buffer.from(JSON.stringify(goodMetadata), 'utf8'),
      );
      const badManifest = {
        schemaVersion: SCHEMA_VERSION,
        worldId: 'other-world',
        snapshots: [],
        updatedAt: now().toISOString(),
      };
      await storage.putObject(
        getSnapshotManifestKey(worldId),
        Buffer.from(JSON.stringify(badManifest), 'utf8'),
      );

      await expect(controller.startHosting()).rejects.toMatchObject({
        code: 'VALIDATION_ERROR',
      });
      expect(controller.getSnapshot().state).toBe('error');

      controller.dispose();
    });

    it('uses configStore.loadOrRecover() in resolveWorldConfig() when config.json is corrupt', async () => {
      const dir = await makeTempDir('worldpass-ctrl-corrupt-');
      const configStore = new ConfigStore(dir);
      const secretStore = new SecretStore(dir, createFakeSafeStorage());
      await writeFile(path.join(dir, 'config.json'), '{corrupt-json', 'utf8');

      const controller = new HostController({
        configStore,
        secretStore,
        runner: new FakeMinecraftRunner(),
        playit: new FakePlayitManager(),
      });

      const snapshot = await controller.refreshStatus();
      expect(snapshot.worldId).toBeNull();
      expect(snapshot.state).toBe('idle');

      // Corrupt file should have been quarantined and replaced with a clean config.json
      const entries = await readdir(dir);
      expect(entries.some((name) => name.startsWith('config.json.corrupt-'))).toBe(true);

      controller.dispose();
    });

    it('detaches session listeners before releasing lock in forceKill() and cleanupAfterStartFailure()', async () => {
      const now = () => new Date('2026-05-01T12:00:00.000Z');
      const storage = new InMemoryStorageAdapter({ now });
      const { controller, runner, worldId } = await setupHarness({ storage, now });
      const lockKey = getLockKey(worldId);

      // 1. forceKill() from hosting tears down session BEFORE lockManager.release() writes released lock.
      await controller.startHosting();
      expect(controller.getSnapshot().state).toBe('hosting');
      expect(controller.getSnapshot().lock).not.toBeNull();

      let lockDuringForceKillRelease: HostControllerSnapshot['lock'] | undefined;
      const origPut = storage.putObject.bind(storage);
      storage.putObject = async (key, body, options) => {
        if (key === lockKey) {
          lockDuringForceKillRelease = controller.getSnapshot().lock;
        }
        return origPut(key, body, options);
      };

      await controller.forceKill();
      expect(lockDuringForceKillRelease).toBeNull();
      expect(controller.getSnapshot().state).toBe('error');
      await controller.resetFromErrorOrFenced();
      expect(controller.getSnapshot().state).toBe('idle');

      // 2. cleanupAfterStartFailure() tears down session BEFORE lockManager.release() writes released lock.
      let lockDuringCleanupRelease: HostControllerSnapshot['lock'] | undefined;
      storage.putObject = async (key, body, options) => {
        if (key === lockKey) {
          const parsed = JSON.parse(Buffer.from(body).toString('utf8')) as { state?: string };
          if (parsed.state === 'released') {
            lockDuringCleanupRelease = controller.getSnapshot().lock;
          }
        }
        return origPut(key, body, options);
      };
      runner.start = async () => {
        throw new WorldPassError('PROCESS_START_FAILED', 'Simulated startup crash');
      };

      await expect(controller.startHosting()).rejects.toMatchObject({
        code: 'PROCESS_START_FAILED',
      });
      expect(lockDuringCleanupRelease).toBeNull();
      expect(controller.getSnapshot().state).toBe('error');

      controller.dispose();
    });

    it('rejects concurrent forceKill(), stopAndUpload(), resetFromErrorOrFenced(), startHosting(), and retryUpload() while forceKill is in flight', async () => {
      const { controller, runner } = await setupHarness();
      await controller.startHosting();

      let releaseKill!: () => void;
      const killGate = new Promise<void>((resolve) => {
        releaseKill = resolve;
      });
      const origForceKill = runner.forceKill.bind(runner);
      runner.forceKill = async () => {
        await killGate;
        await origForceKill();
      };

      const inFlightKill = controller.forceKill();
      // Let forceKill enter runner.forceKill()
      await Promise.resolve();

      await expect(controller.forceKill()).rejects.toMatchObject({
        code: 'INVALID_STATE_TRANSITION',
      });
      await expect(controller.stopAndUpload()).rejects.toMatchObject({
        code: 'INVALID_STATE_TRANSITION',
      });
      await expect(controller.resetFromErrorOrFenced()).rejects.toMatchObject({
        code: 'INVALID_STATE_TRANSITION',
      });
      await expect(controller.startHosting()).rejects.toMatchObject({
        code: 'INVALID_STATE_TRANSITION',
      });
      await expect(controller.retryUpload()).rejects.toMatchObject({
        code: 'INVALID_STATE_TRANSITION',
      });

      releaseKill();
      await inFlightKill;
      expect(controller.getSnapshot().state).toBe('error');

      // Guard must be cleared after forceKill finishes
      await controller.resetFromErrorOrFenced();
      expect(controller.getSnapshot().state).toBe('idle');

      controller.dispose();
    });

    it('clears error state back to idle when clearWorldScopedState or switching worlds via refreshStatus runs', async () => {
      const { controller, configStore, serverDir } = await setupHarness({ eulaAccepted: false });

      await expect(controller.startHosting()).rejects.toMatchObject({ code: 'EULA_NOT_ACCEPTED' });
      expect(controller.getSnapshot().state).toBe('error');
      expect(controller.getSnapshot().lastError?.code).toBe('EULA_NOT_ACCEPTED');

      // Removing the last world clears error state back to idle
      controller.clearWorldScopedState(null);
      expect(controller.getSnapshot().state).toBe('idle');
      expect(controller.getSnapshot().lastError).toBeNull();
      expect(controller.getSnapshot().worldId).toBeNull();

      // Re-enter error on world A, then switch to world B via refreshStatus
      await expect(controller.startHosting()).rejects.toMatchObject({ code: 'EULA_NOT_ACCEPTED' });
      expect(controller.getSnapshot().state).toBe('error');

      await configStore.upsertWorld({
        worldId: 'world-b',
        displayName: 'World B',
        serverDir,
      });
      await controller.refreshStatus('world-b');
      expect(controller.getSnapshot().state).toBe('idle');
      expect(controller.getSnapshot().lastError).toBeNull();
      expect(controller.getSnapshot().worldId).toBe('world-b');

      controller.dispose();
    });

    it('clears stale LOCK_HELD_BY_OTHER error state to idle once refreshStatus observes the remote lock is released', async () => {
      const now = () => new Date('2026-05-01T12:00:00.000Z');
      const storage = new InMemoryStorageAdapter({ now });
      const { controller, worldId } = await setupHarness({ storage, now });

      const bobLock = new LockManager({
        storage,
        worldId,
        ownerId: 'client-bob',
        ownerName: 'Bob',
      });
      const bobLease = await bobLock.acquire();

      await expect(controller.startHosting()).rejects.toMatchObject({
        code: 'LOCK_HELD_BY_OTHER',
      });
      expect(controller.getSnapshot().state).toBe('error');
      expect(controller.getSnapshot().lastError?.code).toBe('LOCK_HELD_BY_OTHER');
      expect(controller.getSnapshot().lock?.ownerName).toBe('Bob');

      // Bob finishes hosting and releases the lock
      await bobLock.release(bobLease);

      const refreshed = await controller.refreshStatus(worldId);
      expect(refreshed.state).toBe('idle');
      expect(refreshed.lastError).toBeNull();
      expect(refreshed.lock).toBeNull();

      controller.dispose();
    });
  });
});
