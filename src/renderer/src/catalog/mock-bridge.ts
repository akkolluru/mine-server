import {
  SCHEMA_VERSION,
  INVITE_CODE_PREFIX,
  type DriftFingerprint,
  type IpcConflictInfo,
  type IpcDriftComparison,
  type IpcErrorShape,
  type IpcHostControllerSnapshot,
  type IpcHostLogEntry,
  type IpcHostWarning,
  type IpcLockSnapshot,
  type IpcResult,
  type IpcUpdateInfo,
  type IpcUpdateProgress,
  type LocalConfig,
  type LocalWorldEntry,
  type SnapshotEntry,
  type SnapshotManifest,
  type WorldMetadata,
  type WorldPassApi,
} from '../../../shared';
import type { ConsoleLogEntry } from '../utils/log-buffer';

export type CatalogHostPresetKey =
  | 'idle'
  | 'idle_no_world'
  | 'checking'
  | 'downloading'
  | 'starting'
  | 'hosting'
  | 'hosting_drift'
  | 'friend_hosting'
  | 'stopping_timeout'
  | 'uploading'
  | 'upload_failed'
  | 'conflict'
  | 'fenced'
  | 'error';

export const CATALOG_CLIENT_ID = 'client-alex-01';
export const CATALOG_DISPLAY_NAME = 'Alex';

const SHA_SERVER_JAR_V1 = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90';
const SHA_MOD_LITHIUM = '11223344556677889900aabbccddeeff11223344556677889900aabbccddeeff';
const SHA_MOD_SIMPLE_VOICE = '22334455667788990011bbccddeeffaa22334455667788990011bbccddeeffaa';
const SHA_MOD_SODIUM = '33445566778899001122ccddeeffaabb33445566778899001122ccddeeffaabb';

const SHA_SNAP_14 = '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08';
const SHA_SNAP_13 = '4b227777d4dd1fc61c6f884f48641d02b4d121d3fd328cb08b5531fcacdabf8a';
const SHA_SNAP_12 = 'ef2d127de37b942baad06145e54b0c619a1f22327b2ebbcfbec78f5564afe39d';
const SHA_SNAP_11 = 'e7f6c011776e8db7cd330b54174fd76f7d0216b612387a5ffcfb81e6f0919683';
const SHA_SNAP_NEW = '7902699be42c8a8e46fbbb4501726517e86b22c56a189f7625a6da49081b2451';

const BASE_DRIFT_FINGERPRINT: DriftFingerprint = {
  serverJarSha256: SHA_SERVER_JAR_V1,
  mods: [
    { filename: 'lithium-fabric-mc1.21.4-0.14.7.jar', sha256: SHA_MOD_LITHIUM },
    { filename: 'simple-voice-chat-fabric-1.21.4-2.5.26.jar', sha256: SHA_MOD_SIMPLE_VOICE },
    { filename: 'sodium-fabric-0.6.5+mc1.21.4.jar', sha256: SHA_MOD_SODIUM },
  ],
};

export const CATALOG_DEFAULT_WORLD: LocalWorldEntry = {
  worldId: 'smp-season-4',
  displayName: 'SMP Season 4',
  serverDir: '/Users/alex/minecraft/smp-season-4',
  javaPath: '/Library/Java/JavaVirtualMachines/temurin-21.jdk/Contents/Home/bin/java',
  playitPath: '/usr/local/bin/playit',
  heapMinMb: 2048,
  heapMaxMb: 6144,
  r2: {
    accountId: 'cf8a1b2c3d4e5f60718293a4b5c6d7e8',
    bucket: 'worldpass-smp-saves',
  },
  lastSyncedSnapshotId: '20260412T183000Z-e14',
  lastSyncedEpoch: 14,
};

export const CATALOG_SECONDARY_WORLD: LocalWorldEntry = {
  worldId: 'skyblock-coop',
  displayName: 'Skyblock Co-op',
  serverDir: '/Users/alex/minecraft/skyblock-coop',
  javaPath: '/Library/Java/JavaVirtualMachines/temurin-21.jdk/Contents/Home/bin/java',
  playitPath: '/usr/local/bin/playit',
  heapMinMb: 1024,
  heapMaxMb: 4096,
  r2: {
    accountId: 'cf8a1b2c3d4e5f60718293a4b5c6d7e8',
    bucket: 'worldpass-skyblock',
  },
  lastSyncedSnapshotId: '20260409T221500Z-e6',
  lastSyncedEpoch: 6,
};

const CATALOG_NO_R2_WORLD: LocalWorldEntry = {
  worldId: 'local-sandbox',
  displayName: 'Local Sandbox',
  serverDir: '/Users/alex/minecraft/local-sandbox',
  heapMinMb: 1024,
  heapMaxMb: 4096,
};

export const CATALOG_CONFIG: LocalConfig = {
  schemaVersion: SCHEMA_VERSION,
  clientId: CATALOG_CLIENT_ID,
  displayName: CATALOG_DISPLAY_NAME,
  activeWorldId: CATALOG_DEFAULT_WORLD.worldId,
  worlds: [CATALOG_DEFAULT_WORLD, CATALOG_SECONDARY_WORLD],
};

export const CATALOG_EMPTY_CONFIG: LocalConfig = {
  schemaVersion: SCHEMA_VERSION,
  clientId: CATALOG_CLIENT_ID,
  displayName: CATALOG_DISPLAY_NAME,
  activeWorldId: null,
  worlds: [],
};

export const CATALOG_NO_R2_CONFIG: LocalConfig = {
  schemaVersion: SCHEMA_VERSION,
  clientId: CATALOG_CLIENT_ID,
  displayName: CATALOG_DISPLAY_NAME,
  activeWorldId: CATALOG_NO_R2_WORLD.worldId,
  worlds: [CATALOG_NO_R2_WORLD],
};

export const CATALOG_SNAPSHOTS: readonly SnapshotEntry[] = [
  {
    snapshotId: '20260412T183000Z-e14',
    epoch: 14,
    createdAt: '2026-04-12T18:30:00.000Z',
    createdBy: 'Alex',
    sizeBytes: 418_294_016,
    sha256: SHA_SNAP_14,
    pinned: true,
    note: 'Finished Nether hub ice highway and guardian farm perimeter',
    driftFingerprint: BASE_DRIFT_FINGERPRINT,
  },
  {
    snapshotId: '20260411T214500Z-e13',
    epoch: 13,
    createdAt: '2026-04-11T21:45:00.000Z',
    createdBy: 'Maya',
    sizeBytes: 412_881_920,
    sha256: SHA_SNAP_13,
    pinned: false,
    note: 'Added shopping district stalls near spawn',
    driftFingerprint: BASE_DRIFT_FINGERPRINT,
  },
  {
    snapshotId: '20260410T161000Z-e12',
    epoch: 12,
    createdAt: '2026-04-10T16:10:00.000Z',
    createdBy: 'Sam',
    sizeBytes: 405_112_832,
    sha256: SHA_SNAP_12,
    pinned: false,
    driftFingerprint: BASE_DRIFT_FINGERPRINT,
  },
  {
    snapshotId: '20260408T032000Z-e11',
    epoch: 11,
    createdAt: '2026-04-08T03:20:00.000Z',
    createdBy: 'Alex',
    sizeBytes: 389_441_536,
    sha256: SHA_SNAP_11,
    pinned: true,
    note: 'Pre-Ender Dragon fight backup',
    driftFingerprint: null,
  },
];

export const CATALOG_LOGS: readonly ConsoleLogEntry[] = [
  {
    id: 1,
    source: 'system',
    stream: 'info',
    line: 'Acquired distributed lock for smp-season-4 (epoch 15, lease 120s).',
    timestamp: '2026-04-12T18:58:02.110Z',
  },
  {
    id: 2,
    source: 'system',
    stream: 'info',
    line: 'Local world matches cloud snapshot 20260412T183000Z-e14; skipping download.',
    timestamp: '2026-04-12T18:58:03.420Z',
  },
  {
    id: 3,
    source: 'playit',
    stream: 'stdout',
    line: 'playit-cli v0.15.26 connected to tunnel agent; assigning public endpoint...',
    timestamp: '2026-04-12T18:58:05.004Z',
  },
  {
    id: 4,
    source: 'playit',
    stream: 'stdout',
    line: 'Tunnel ready: smp-season4.gl.joinmc.link:25565 -> 127.0.0.1:25565',
    timestamp: '2026-04-12T18:58:07.881Z',
  },
  {
    id: 5,
    source: 'minecraft',
    stream: 'stdout',
    line: '[18:58:09] [Server thread/INFO]: Starting minecraft server version 1.21.4',
    timestamp: '2026-04-12T18:58:09.120Z',
  },
  {
    id: 6,
    source: 'minecraft',
    stream: 'stdout',
    line: '[18:58:14] [Server thread/INFO]: Preparing spawn area: 68%',
    timestamp: '2026-04-12T18:58:14.512Z',
  },
  {
    id: 7,
    source: 'minecraft',
    stream: 'stderr',
    line: "[18:58:16] [Server thread/WARN]: Can't keep up! Is the server overloaded? Running 2140ms behind.",
    timestamp: '2026-04-12T18:58:16.905Z',
  },
  {
    id: 8,
    source: 'minecraft',
    stream: 'stdout',
    line: '[18:58:19] [Server thread/INFO]: Done (9.842s)! For help, type "help"',
    timestamp: '2026-04-12T18:58:19.018Z',
  },
  {
    id: 9,
    source: 'playit',
    stream: 'stderr',
    line: 'Transient UDP keepalive jitter detected (48ms); retrying control ping.',
    timestamp: '2026-04-12T18:59:11.300Z',
  },
  {
    id: 10,
    source: 'minecraft',
    stream: 'stdout',
    line: '[18:59:32] [Server thread/INFO]: Maya joined the game',
    timestamp: '2026-04-12T18:59:32.740Z',
  },
];

export const CATALOG_UPDATE_AVAILABLE: IpcUpdateInfo = {
  currentVersion: '0.1.0',
  latestVersion: '0.2.0',
  updateAvailable: true,
  releaseUrl: 'https://github.com/worldpass-app/worldpass/releases/tag/v0.2.0',
  downloadUrl:
    'https://github.com/worldpass-app/worldpass/releases/download/v0.2.0/WorldPass-0.2.0.dmg',
  assetName: 'WorldPass-0.2.0.dmg',
  releaseNotes:
    'Faster R2 multipart uploads, improved playit.gg reconnects, and snapshot note editing.',
  publishedAt: '2026-04-11T15:00:00.000Z',
  checkedAt: '2026-04-12T19:00:00.000Z',
};

export const CATALOG_UPDATE_CURRENT: IpcUpdateInfo = {
  currentVersion: '0.1.0',
  latestVersion: '0.1.0',
  updateAvailable: false,
  releaseUrl: 'https://github.com/worldpass-app/worldpass/releases/tag/v0.1.0',
  downloadUrl: null,
  assetName: null,
  releaseNotes: null,
  publishedAt: '2026-04-01T12:00:00.000Z',
  checkedAt: '2026-04-12T19:00:00.000Z',
};

export const CATALOG_DRIFT_MISMATCH: IpcDriftComparison = {
  matches: false,
  jarChanged: true,
  addedMods: ['ferritecore-7.1.1-fabric.jar'],
  removedMods: ['simple-voice-chat-fabric-1.21.4-2.5.26.jar'],
  changedMods: ['lithium-fabric-mc1.21.4-0.14.7.jar'],
};

export const CATALOG_DRIFT_MATCH: IpcDriftComparison = {
  matches: true,
  jarChanged: false,
  addedMods: [],
  removedMods: [],
  changedMods: [],
};

export const CATALOG_CONFLICT_INFO: IpcConflictInfo = {
  localSnapshotId: '20260411T214500Z-e13',
  localEpoch: 13,
  cloudSnapshotId: '20260412T183000Z-e14',
  cloudEpoch: 14,
  cloudUpdatedAt: '2026-04-12T18:30:00.000Z',
  cloudCreatedBy: 'Maya',
};

export const CATALOG_LOCK_SELF: IpcLockSnapshot = {
  ownerId: CATALOG_CLIENT_ID,
  ownerName: CATALOG_DISPLAY_NAME,
  epoch: 15,
  leaseExpiresAt: '2026-04-12T19:04:30.000Z',
  state: 'hosting',
  serverDateIso: '2026-04-12T19:00:00.000Z',
};

export const CATALOG_LOCK_FRIEND: IpcLockSnapshot = {
  ownerId: 'client-maya-02',
  ownerName: 'Maya',
  epoch: 15,
  leaseExpiresAt: '2026-04-12T19:03:45.000Z',
  state: 'hosting',
  serverDateIso: '2026-04-12T19:00:00.000Z',
};

export const CATALOG_LOCK_EXPIRED: IpcLockSnapshot = {
  ownerId: 'client-sam-03',
  ownerName: 'Sam',
  epoch: 14,
  leaseExpiresAt: '2026-04-12T18:54:10.000Z',
  state: 'hosting',
  serverDateIso: '2026-04-12T19:00:00.000Z',
};

export const CATALOG_METADATA: WorldMetadata = {
  schemaVersion: SCHEMA_VERSION,
  worldId: CATALOG_DEFAULT_WORLD.worldId,
  displayName: 'SMP Season 4',
  latestSnapshotId: '20260412T183000Z-e14',
  latestEpoch: 14,
  driftFingerprint: BASE_DRIFT_FINGERPRINT,
  updatedAt: '2026-04-12T18:30:00.000Z',
};

const BASE_IDLE_SNAPSHOT: IpcHostControllerSnapshot = {
  state: 'idle',
  worldId: CATALOG_DEFAULT_WORLD.worldId,
  lock: null,
  tunnelStatus: 'stopped',
  tunnelAddress: null,
  drift: null,
  conflict: null,
  stopTimedOut: false,
  lastError: null,
  latestMetadata: CATALOG_METADATA,
  serverReady: false,
};

export const CATALOG_HOST_SNAPSHOTS: Readonly<
  Record<CatalogHostPresetKey, IpcHostControllerSnapshot>
> = {
  idle: BASE_IDLE_SNAPSHOT,
  idle_no_world: {
    ...BASE_IDLE_SNAPSHOT,
    worldId: null,
    latestMetadata: null,
  },
  checking: {
    ...BASE_IDLE_SNAPSHOT,
    state: 'checking',
  },
  downloading: {
    ...BASE_IDLE_SNAPSHOT,
    state: 'downloading',
    lock: CATALOG_LOCK_SELF,
  },
  starting: {
    ...BASE_IDLE_SNAPSHOT,
    state: 'starting',
    lock: CATALOG_LOCK_SELF,
    tunnelStatus: 'starting',
  },
  hosting: {
    ...BASE_IDLE_SNAPSHOT,
    state: 'hosting',
    lock: CATALOG_LOCK_SELF,
    tunnelStatus: 'connected',
    tunnelAddress: 'smp-season4.gl.joinmc.link:25565',
    drift: CATALOG_DRIFT_MATCH,
    serverReady: true,
  },
  hosting_drift: {
    ...BASE_IDLE_SNAPSHOT,
    state: 'hosting',
    lock: CATALOG_LOCK_SELF,
    tunnelStatus: 'connected',
    tunnelAddress: 'smp-season4.gl.joinmc.link:25565',
    drift: CATALOG_DRIFT_MISMATCH,
    serverReady: true,
  },
  friend_hosting: {
    ...BASE_IDLE_SNAPSHOT,
    state: 'idle',
    lock: CATALOG_LOCK_FRIEND,
  },
  stopping_timeout: {
    ...BASE_IDLE_SNAPSHOT,
    state: 'stopping',
    lock: CATALOG_LOCK_SELF,
    tunnelStatus: 'connected',
    tunnelAddress: 'smp-season4.gl.joinmc.link:25565',
    stopTimedOut: true,
    serverReady: true,
  },
  uploading: {
    ...BASE_IDLE_SNAPSHOT,
    state: 'uploading',
    lock: {
      ...CATALOG_LOCK_SELF,
      state: 'uploading',
    },
  },
  upload_failed: {
    ...BASE_IDLE_SNAPSHOT,
    state: 'upload_failed',
    lock: {
      ...CATALOG_LOCK_SELF,
      state: 'uploading',
    },
    lastError: {
      code: 'STORAGE_NETWORK_ERROR',
      message: 'Upload timed out after 30s while streaming snapshot archive to Cloudflare R2.',
    },
  },
  conflict: {
    ...BASE_IDLE_SNAPSHOT,
    state: 'conflict',
    conflict: CATALOG_CONFLICT_INFO,
  },
  fenced: {
    ...BASE_IDLE_SNAPSHOT,
    state: 'fenced',
    lock: CATALOG_LOCK_FRIEND,
    lastError: {
      code: 'LOCK_FENCED',
      message:
        'Lock lease was taken over by Maya (epoch 16). Server stopped to prevent world corruption.',
    },
  },
  error: {
    ...BASE_IDLE_SNAPSHOT,
    state: 'error',
    lastError: {
      code: 'JAVA_NOT_FOUND',
      message: 'Could not launch Minecraft server: Java 21 binary not found at configured path.',
    },
  },
};

export interface MockBridgeController {
  readonly setSnapshots: (snapshots: readonly SnapshotEntry[]) => void;
  readonly setSnapshotsError: (error: IpcErrorShape | null) => void;
  readonly setConfig: (config: LocalConfig) => void;
  readonly reset: () => void;
}

function ok<T>(data: T): Promise<IpcResult<T>> {
  return Promise.resolve({ ok: true, data });
}

function fail<T>(error: IpcErrorShape): Promise<IpcResult<T>> {
  return Promise.resolve({ ok: false, error });
}

function cloneSnapshots(entries: readonly SnapshotEntry[]): SnapshotEntry[] {
  return entries.map((entry) => ({ ...entry }));
}

function buildManifest(worldId: string, snapshots: readonly SnapshotEntry[]): SnapshotManifest {
  return {
    schemaVersion: SCHEMA_VERSION,
    worldId,
    snapshots: cloneSnapshots(snapshots),
    updatedAt: new Date().toISOString(),
  };
}

export function installCatalogMockBridge(): MockBridgeController {
  let currentConfig: LocalConfig = {
    ...CATALOG_CONFIG,
    worlds: CATALOG_CONFIG.worlds.map((world) => ({ ...world })),
  };
  let currentSnapshots: SnapshotEntry[] = cloneSnapshots(CATALOG_SNAPSHOTS);
  let snapshotsError: IpcErrorShape | null = null;
  let currentHostSnapshot: IpcHostControllerSnapshot = CATALOG_HOST_SNAPSHOTS.idle;

  const stateListeners = new Set<(snapshot: IpcHostControllerSnapshot) => void>();
  const logListeners = new Set<(entry: IpcHostLogEntry) => void>();
  const warningListeners = new Set<(warning: IpcHostWarning) => void>();
  const updateProgressListeners = new Set<(progress: IpcUpdateProgress) => void>();

  const emitHostState = (next: IpcHostControllerSnapshot): void => {
    currentHostSnapshot = next;
    for (const listener of stateListeners) {
      listener(next);
    }
  };

  const resolveWorldId = (requested?: string): string => {
    if (requested !== undefined && requested.length > 0) {
      return requested;
    }
    return currentConfig.activeWorldId ?? CATALOG_DEFAULT_WORLD.worldId;
  };

  const createUploadResult = (note?: string, pinned?: boolean) => {
    const worldId = resolveWorldId();
    const nextEpoch = (currentSnapshots[0]?.epoch ?? 14) + 1;
    const nowIso = new Date().toISOString();
    const newEntry: SnapshotEntry =
      note !== undefined && note.length > 0
        ? {
            snapshotId: `20260412T190500Z-e${nextEpoch}`,
            epoch: nextEpoch,
            createdAt: nowIso,
            createdBy: currentConfig.displayName,
            sizeBytes: 421_102_592,
            sha256: SHA_SNAP_NEW,
            pinned: pinned ?? false,
            note,
            driftFingerprint: BASE_DRIFT_FINGERPRINT,
          }
        : {
            snapshotId: `20260412T190500Z-e${nextEpoch}`,
            epoch: nextEpoch,
            createdAt: nowIso,
            createdBy: currentConfig.displayName,
            sizeBytes: 421_102_592,
            sha256: SHA_SNAP_NEW,
            pinned: pinned ?? false,
            driftFingerprint: BASE_DRIFT_FINGERPRINT,
          };

    currentSnapshots = [newEntry, ...currentSnapshots];
    const manifest = buildManifest(worldId, currentSnapshots);
    const metadata: WorldMetadata = {
      ...CATALOG_METADATA,
      worldId,
      latestSnapshotId: newEntry.snapshotId,
      latestEpoch: newEntry.epoch,
      updatedAt: nowIso,
    };

    emitHostState({
      ...CATALOG_HOST_SNAPSHOTS.idle,
      worldId,
      latestMetadata: metadata,
    });

    return {
      entry: newEntry,
      manifest,
      metadata,
      prunedSnapshotIds: [],
      warnings: [],
    };
  };

  const api: WorldPassApi = {
    state: {
      get: () => ok(currentHostSnapshot),
      onStateChange: (listener) => {
        stateListeners.add(listener);
        return () => {
          stateListeners.delete(listener);
        };
      },
      onLog: (listener) => {
        logListeners.add(listener);
        return () => {
          logListeners.delete(listener);
        };
      },
      onWarning: (listener) => {
        warningListeners.add(listener);
        return () => {
          warningListeners.delete(listener);
        };
      },
    },
    host: {
      start: (request) => {
        const next: IpcHostControllerSnapshot = {
          ...CATALOG_HOST_SNAPSHOTS.hosting,
          worldId: resolveWorldId(request?.worldId),
        };
        emitHostState(next);
        return ok(next);
      },
      stop: (request) => ok(createUploadResult(request?.note, request?.pinned)),
      retryUpload: (request) => ok(createUploadResult(request?.note, request?.pinned)),
      resolveConflict: () => {
        const next = CATALOG_HOST_SNAPSHOTS.hosting;
        emitHostState(next);
        return ok(next);
      },
      forceTakeover: (request) => {
        const next: IpcHostControllerSnapshot = {
          ...CATALOG_HOST_SNAPSHOTS.hosting,
          worldId: resolveWorldId(request?.worldId),
        };
        emitHostState(next);
        return ok(next);
      },
      sendCommand: () => ok(undefined),
      forceKill: () => {
        emitHostState(CATALOG_HOST_SNAPSHOTS.idle);
        return ok(undefined);
      },
      acceptEula: () => ok(undefined),
      reset: () => {
        emitHostState(CATALOG_HOST_SNAPSHOTS.idle);
        return ok(CATALOG_HOST_SNAPSHOTS.idle);
      },
      cancelConflict: () => {
        emitHostState(CATALOG_HOST_SNAPSHOTS.idle);
        return ok(CATALOG_HOST_SNAPSHOTS.idle);
      },
      refreshStatus: () => ok(currentHostSnapshot),
    },
    snapshots: {
      list: () => {
        if (snapshotsError !== null) {
          return fail(snapshotsError);
        }
        return ok(cloneSnapshots(currentSnapshots));
      },
      setPinned: (request) => {
        if (snapshotsError !== null) {
          return fail(snapshotsError);
        }
        const exists = currentSnapshots.some((entry) => entry.snapshotId === request.snapshotId);
        if (!exists) {
          return fail({
            code: 'SNAPSHOT_NOT_FOUND',
            message: `Snapshot "${request.snapshotId}" was not found.`,
          });
        }
        currentSnapshots = currentSnapshots.map((entry) =>
          entry.snapshotId === request.snapshotId ? { ...entry, pinned: request.pinned } : entry,
        );
        return ok(buildManifest(resolveWorldId(request.worldId), currentSnapshots));
      },
      restore: (request) => {
        if (snapshotsError !== null) {
          return fail(snapshotsError);
        }
        const target = currentSnapshots.find((entry) => entry.snapshotId === request.snapshotId);
        if (target === undefined) {
          return fail({
            code: 'SNAPSHOT_NOT_FOUND',
            message: `Snapshot "${request.snapshotId}" was not found.`,
          });
        }
        return ok({
          entry: { ...target },
          backups:
            request.backupExisting === false
              ? []
              : ['/Users/alex/minecraft/smp-season-4/world.backup-20260412T190000Z'],
        });
      },
      updateNote: (request) => {
        if (snapshotsError !== null) {
          return fail(snapshotsError);
        }
        const exists = currentSnapshots.some((entry) => entry.snapshotId === request.snapshotId);
        if (!exists) {
          return fail({
            code: 'SNAPSHOT_NOT_FOUND',
            message: `Snapshot "${request.snapshotId}" was not found.`,
          });
        }
        currentSnapshots = currentSnapshots.map((entry) => {
          if (entry.snapshotId !== request.snapshotId) {
            return entry;
          }
          const trimmed = request.note?.trim() ?? '';
          if (trimmed.length === 0) {
            const { note: _omitted, ...withoutNote } = entry;
            void _omitted;
            return withoutNote;
          }
          return { ...entry, note: trimmed };
        });
        return ok(buildManifest(resolveWorldId(request.worldId), currentSnapshots));
      },
    },
    worlds: {
      selectWorld: (request) => {
        currentConfig = {
          ...currentConfig,
          activeWorldId: request.worldId,
        };
        return ok(currentConfig);
      },
      setSecrets: () => ok(undefined),
      importInvite: (request) => {
        const importedWorld: LocalWorldEntry = {
          worldId: 'imported-realm',
          displayName: 'Imported Realm',
          serverDir: request.serverDir,
          r2: {
            accountId: 'cf8a1b2c3d4e5f60718293a4b5c6d7e8',
            bucket: 'worldpass-imported-realm',
          },
        };
        const existingWithout = currentConfig.worlds.filter(
          (world) => world.worldId !== importedWorld.worldId,
        );
        currentConfig = {
          ...currentConfig,
          activeWorldId:
            request.selectAfterImport === false
              ? currentConfig.activeWorldId
              : importedWorld.worldId,
          worlds: [...existingWithout, importedWorld],
        };
        return ok({
          world: importedWorld,
          config: currentConfig,
        });
      },
      exportInvite: () =>
        ok({
          inviteCode: `${INVITE_CODE_PREFIX}eyJzY2hlbWFWZXJzaW9uIjoxLCJjaXBoZXIiOiJhZXMtMjU2LWdjbSIsIm1vY2siOnRydWV9`,
        }),
    },
    config: {
      getConfig: () => ok(currentConfig),
      saveConfig: (config) => {
        currentConfig = {
          ...config,
          worlds: config.worlds.map((world) => ({ ...world })),
        };
        return ok(currentConfig);
      },
      pickDirectory: () => ok('/Users/alex/minecraft/selected-world'),
      pickFile: () => ok('/Library/Java/JavaVirtualMachines/temurin-21.jdk/Contents/Home/bin/java'),
    },
    updates: {
      check: () => ok(CATALOG_UPDATE_AVAILABLE),
      download: () => {
        const ready: IpcUpdateProgress = { stage: 'ready', percent: 100 };
        for (const listener of updateProgressListeners) {
          listener(ready);
        }
        return ok(ready);
      },
      install: () => ok(undefined),
      openDownload: () => ok(undefined),
      onProgress: (listener) => {
        updateProgressListeners.add(listener);
        return () => {
          updateProgressListeners.delete(listener);
        };
      },
    },
  };

  Object.defineProperty(window, 'worldpass', {
    value: api,
    configurable: true,
    writable: true,
  });

  return {
    setSnapshots: (snapshots) => {
      currentSnapshots = cloneSnapshots(snapshots);
    },
    setSnapshotsError: (error) => {
      snapshotsError = error;
    },
    setConfig: (config) => {
      currentConfig = {
        ...config,
        worlds: config.worlds.map((world) => ({ ...world })),
      };
    },
    reset: () => {
      currentConfig = {
        ...CATALOG_CONFIG,
        worlds: CATALOG_CONFIG.worlds.map((world) => ({ ...world })),
      };
      currentSnapshots = cloneSnapshots(CATALOG_SNAPSHOTS);
      snapshotsError = null;
      currentHostSnapshot = CATALOG_HOST_SNAPSHOTS.idle;
    },
  };
}
