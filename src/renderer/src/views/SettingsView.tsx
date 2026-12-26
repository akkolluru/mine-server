/// <reference types="vite/client" />
import {
  useId,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactElement,
} from 'react';
import {
  INVITE_CODE_PREFIX,
  INVITE_MIN_PASSPHRASE_LENGTH,
  isValidWorldId,
  type LocalConfig,
  type LocalWorldEntry,
} from '../../../shared';
import './SettingsView.css';

export interface SettingsViewProps {
  readonly config: LocalConfig | null;
  readonly onConfigUpdated: (config: LocalConfig) => void;
  readonly onSecretsUpdated?: ((worldId: string) => void) | undefined;
  readonly onNotify?: ((message: string) => void) | undefined;
  readonly disabled?: boolean | undefined;
}

type SettingsTabId = 'profile' | 'import' | 'export';

interface FeedbackState {
  readonly kind: 'success' | 'error';
  readonly message: string;
}

const SETTINGS_TABS: ReadonlyArray<{
  readonly id: SettingsTabId;
  readonly label: string;
  readonly sub: string;
}> = [
  { id: 'profile', label: 'Profile & Worlds', sub: 'Name, worlds & R2' },
  { id: 'import', label: '.worldpass Invite Import', sub: "Join friend's realm" },
  { id: 'export', label: '.worldpass Invite Export', sub: 'Encrypted share' },
];

export function formatHeapRange(heapMinMb?: number, heapMaxMb?: number): string {
  if (heapMinMb !== undefined && heapMaxMb !== undefined) {
    return `${heapMinMb} – ${heapMaxMb} MB`;
  }
  if (heapMinMb !== undefined) {
    return `Min ${heapMinMb} MB`;
  }
  if (heapMaxMb !== undefined) {
    return `Max ${heapMaxMb} MB`;
  }
  return 'Default';
}

export function formatLastSync(world: LocalWorldEntry): string | null {
  if (world.lastSyncedEpoch !== undefined && world.lastSyncedSnapshotId !== undefined) {
    return `Epoch #${world.lastSyncedEpoch} · ${world.lastSyncedSnapshotId}`;
  }
  if (world.lastSyncedEpoch !== undefined) {
    return `Epoch #${world.lastSyncedEpoch}`;
  }
  if (world.lastSyncedSnapshotId !== undefined) {
    return world.lastSyncedSnapshotId;
  }
  return null;
}

function SettingsTabIcon({ tabId }: { readonly tabId: SettingsTabId }): ReactElement {
  if (tabId === 'profile') {
    return (
      <svg
        className="wp-settings-tab-icon"
        width="16"
        height="16"
        viewBox="0 0 16 16"
        shapeRendering="crispEdges"
        fill="currentColor"
        aria-hidden="true"
      >
        <rect
          x="2"
          y="2"
          width="12"
          height="12"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
        />
        <rect x="5" y="4" width="6" height="4" />
        <rect x="4" y="9" width="8" height="3" />
      </svg>
    );
  }
  if (tabId === 'import') {
    return (
      <svg
        className="wp-settings-tab-icon"
        width="16"
        height="16"
        viewBox="0 0 16 16"
        shapeRendering="crispEdges"
        fill="currentColor"
        aria-hidden="true"
      >
        <rect x="7" y="2" width="2" height="7" />
        <rect x="5" y="7" width="6" height="2" />
        <rect x="7" y="9" width="2" height="2" />
        <rect x="2" y="12" width="12" height="2" />
      </svg>
    );
  }
  return (
    <svg
      className="wp-settings-tab-icon"
      width="16"
      height="16"
      viewBox="0 0 16 16"
      shapeRendering="crispEdges"
      fill="currentColor"
      aria-hidden="true"
    >
      <rect x="7" y="4" width="2" height="7" />
      <rect x="5" y="4" width="6" height="2" />
      <rect x="7" y="2" width="2" height="2" />
      <rect x="2" y="12" width="12" height="2" />
    </svg>
  );
}

export function WorldThumbIcon({ active }: { readonly active: boolean }): ReactElement {
  return (
    <svg width="20" height="20" viewBox="0 0 16 16" shapeRendering="crispEdges" aria-hidden="true">
      <rect x="1" y="1" width="14" height="14" fill="#5c3c24" />
      <rect x="1" y="1" width="14" height="5" fill={active ? '#17dd62' : '#7b8a76'} />
      <rect x="1" y="1" width="14" height="2" fill={active ? '#58f38f' : '#9aa894'} />
      <rect x="3" y="6" width="3" height="2" fill={active ? '#17a34b' : '#5b6657'} />
      <rect x="9" y="6" width="3" height="2" fill={active ? '#17a34b' : '#5b6657'} />
      <rect x="4" y="10" width="3" height="2" fill="#472d1a" />
      <rect x="10" y="9" width="2" height="3" fill="#7a5133" />
    </svg>
  );
}

export function WorldSpecsGrid({ world }: { readonly world: LocalWorldEntry }): ReactElement {
  const lastSync = formatLastSync(world);
  const heapLabel = formatHeapRange(world.heapMinMb, world.heapMaxMb);

  return (
    <dl className="wp-world-specs" aria-label={`Server details for ${world.worldId}`}>
      <div className="wp-world-spec">
        <dt>Server Folder</dt>
        <dd>{world.serverDir}</dd>
      </div>
      <div className="wp-world-spec">
        <dt>Java</dt>
        <dd className={world.javaPath ? undefined : 'wp-world-spec--muted'}>
          {world.javaPath ?? 'Auto-detect'}
        </dd>
      </div>
      <div className="wp-world-spec">
        <dt>playit.gg</dt>
        <dd className={world.playitPath ? undefined : 'wp-world-spec--muted'}>
          {world.playitPath ?? 'Auto-detect'}
        </dd>
      </div>
      <div className="wp-world-spec">
        <dt>Heap</dt>
        <dd className={heapLabel === 'Default' ? 'wp-world-spec--muted' : undefined}>
          {heapLabel}
        </dd>
      </div>
      <div className="wp-world-spec">
        <dt>R2 Storage</dt>
        <dd className={world.r2 ? undefined : 'wp-world-spec--muted'}>
          {world.r2 ? `${world.r2.bucket} (${world.r2.accountId})` : 'Not configured'}
        </dd>
      </div>
      {lastSync !== null ? (
        <div className="wp-world-spec">
          <dt>Last Sync</dt>
          <dd>{lastSync}</dd>
        </div>
      ) : null}
    </dl>
  );
}

export function SettingsView({
  config,
  onConfigUpdated,
  onSecretsUpdated,
  onNotify,
  disabled = false,
}: SettingsViewProps): ReactElement {
  const baseId = useId();
  const [activeTab, setActiveTab] = useState<SettingsTabId>('profile');
  const tabRefs = useRef<Record<SettingsTabId, HTMLButtonElement | null>>({
    profile: null,
    import: null,
    export: null,
  });

  // Profile state
  const [displayNameDraft, setDisplayNameDraft] = useState<string | null>(null);
  const [profileBusy, setProfileBusy] = useState(false);
  const [profileFeedback, setProfileFeedback] = useState<FeedbackState | null>(null);

  // Edit & Remove World state
  const [editingWorldId, setEditingWorldId] = useState<string | null>(null);
  const [editDisplayName, setEditDisplayName] = useState('');
  const [editServerDir, setEditServerDir] = useState('');
  const [editJavaPath, setEditJavaPath] = useState('');
  const [editPlayitPath, setEditPlayitPath] = useState('');
  const [editHeapMinMb, setEditHeapMinMb] = useState('');
  const [editHeapMaxMb, setEditHeapMaxMb] = useState('');
  const [editR2AccountId, setEditR2AccountId] = useState('');
  const [editR2Bucket, setEditR2Bucket] = useState('');
  const [confirmRemoveWorldId, setConfirmRemoveWorldId] = useState<string | null>(null);
  const [configuredWorldFeedback, setConfiguredWorldFeedback] = useState<FeedbackState | null>(
    null,
  );

  // Add World form state
  const [newWorldId, setNewWorldId] = useState('');
  const [newDisplayName, setNewDisplayName] = useState('');
  const [newServerDir, setNewServerDir] = useState('');
  const [newJavaPath, setNewJavaPath] = useState('');
  const [newPlayitPath, setNewPlayitPath] = useState('');
  const [newHeapMinMb, setNewHeapMinMb] = useState('');
  const [newHeapMaxMb, setNewHeapMaxMb] = useState('');
  const [newR2AccountId, setNewR2AccountId] = useState('');
  const [newR2Bucket, setNewR2Bucket] = useState('');
  const [newR2AccessKeyId, setNewR2AccessKeyId] = useState('');
  const [newR2SecretAccessKey, setNewR2SecretAccessKey] = useState('');
  const [newPlayitSecretKey, setNewPlayitSecretKey] = useState('');
  const [worldBusy, setWorldBusy] = useState(false);
  const [worldFeedback, setWorldFeedback] = useState<FeedbackState | null>(null);

  // Configure / Update Credentials state
  const [credWorldSelection, setCredWorldSelection] = useState<string | null>(null);
  const [credAccessKeyId, setCredAccessKeyId] = useState('');
  const [credSecretAccessKey, setCredSecretAccessKey] = useState('');
  const [credPlayitSecretKey, setCredPlayitSecretKey] = useState('');
  const [credBusy, setCredBusy] = useState(false);
  const [credFeedback, setCredFeedback] = useState<FeedbackState | null>(null);

  // Import Invite state
  const [importInviteValue, setImportInviteValue] = useState('');
  const [importPassphrase, setImportPassphrase] = useState('');
  const [importServerDir, setImportServerDir] = useState('');
  const [importBusy, setImportBusy] = useState(false);
  const [importFeedback, setImportFeedback] = useState<FeedbackState | null>(null);

  // Export Invite state
  const [exportWorldSelection, setExportWorldSelection] = useState<string | null>(null);
  const [exportPassphrase, setExportPassphrase] = useState('');
  const [exportBusy, setExportBusy] = useState(false);
  const [exportedInviteCode, setExportedInviteCode] = useState<string | null>(null);
  const [exportedForWorldId, setExportedForWorldId] = useState<string | null>(null);
  const [exportFeedback, setExportFeedback] = useState<FeedbackState | null>(null);

  const displayNameValue = displayNameDraft ?? config?.displayName ?? '';
  const activeWorld =
    config?.worlds.find((world) => world.worldId === config.activeWorldId) ?? null;
  const fallbackWorldId =
    (config?.activeWorldId !== null &&
    config?.activeWorldId !== undefined &&
    config.worlds.some((world) => world.worldId === config.activeWorldId)
      ? config.activeWorldId
      : null) ??
    config?.worlds[0]?.worldId ??
    null;
  const validExportSelection =
    exportWorldSelection !== null &&
    config?.worlds.some((world) => world.worldId === exportWorldSelection) === true
      ? exportWorldSelection
      : null;
  const validCredSelection =
    credWorldSelection !== null &&
    config?.worlds.some((world) => world.worldId === credWorldSelection) === true
      ? credWorldSelection
      : null;
  const effectiveExportWorldId = validExportSelection ?? fallbackWorldId ?? '';
  const effectiveCredWorldId = validCredSelection ?? fallbackWorldId ?? '';
  const selectedCredWorld =
    config?.worlds.find((world) => world.worldId === effectiveCredWorldId) ?? null;

  const notify = (message: string): void => {
    onNotify?.(message);
  };

  const handleTabKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const currentIndex = SETTINGS_TABS.findIndex((tab) => tab.id === activeTab);
    if (currentIndex === -1) {
      return;
    }

    let nextIndex: number | null = null;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      nextIndex = (currentIndex + 1) % SETTINGS_TABS.length;
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      nextIndex = (currentIndex - 1 + SETTINGS_TABS.length) % SETTINGS_TABS.length;
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = SETTINGS_TABS.length - 1;
    }

    if (nextIndex === null) {
      return;
    }

    const nextTab = SETTINGS_TABS[nextIndex];
    if (!nextTab) {
      return;
    }

    event.preventDefault();
    setActiveTab(nextTab.id);
    tabRefs.current[nextTab.id]?.focus();
  };

  // --- Profile Save ---
  const handleSaveProfile = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (disabled) {
      return;
    }
    if (!config) {
      setProfileFeedback({ kind: 'error', message: 'Configuration is not loaded yet.' });
      return;
    }

    const trimmedName = displayNameValue.trim();
    if (trimmedName.length === 0) {
      setProfileFeedback({ kind: 'error', message: 'Display name cannot be empty.' });
      return;
    }

    setProfileBusy(true);
    setProfileFeedback(null);
    try {
      const result = await window.worldpass.config.saveConfig({
        ...config,
        displayName: trimmedName,
      });
      if (!result.ok) {
        setProfileFeedback({ kind: 'error', message: result.error.message });
        return;
      }
      setDisplayNameDraft(null);
      onConfigUpdated(result.data);
      setProfileFeedback({ kind: 'success', message: 'Profile saved.' });
      notify('Profile saved.');
    } catch (error) {
      setProfileFeedback({
        kind: 'error',
        message: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setProfileBusy(false);
    }
  };

  // --- World Selection ---
  const handleSelectWorld = async (worldId: string): Promise<void> => {
    if (disabled || worldBusy) {
      return;
    }

    setWorldBusy(true);
    setWorldFeedback(null);
    try {
      const result = await window.worldpass.worlds.selectWorld({ worldId });
      if (!result.ok) {
        setWorldFeedback({ kind: 'error', message: result.error.message });
        return;
      }
      onConfigUpdated(result.data);
      setWorldFeedback({ kind: 'success', message: `Switched active world to ${worldId}.` });
      notify(`Switched active world to ${worldId}.`);
    } catch (error) {
      setWorldFeedback({
        kind: 'error',
        message: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setWorldBusy(false);
    }
  };

  // --- World Edit & Remove ---
  const handleStartEditWorld = (world: LocalWorldEntry): void => {
    if (disabled || worldBusy) {
      return;
    }
    setConfirmRemoveWorldId(null);
    setConfiguredWorldFeedback(null);
    setEditingWorldId(world.worldId);
    setEditDisplayName(world.displayName ?? '');
    setEditServerDir(world.serverDir);
    setEditJavaPath(world.javaPath ?? '');
    setEditPlayitPath(world.playitPath ?? '');
    setEditHeapMinMb(world.heapMinMb !== undefined ? String(world.heapMinMb) : '');
    setEditHeapMaxMb(world.heapMaxMb !== undefined ? String(world.heapMaxMb) : '');
    setEditR2AccountId(world.r2?.accountId ?? '');
    setEditR2Bucket(world.r2?.bucket ?? '');
  };

  const handleCancelEditWorld = (): void => {
    if (worldBusy) {
      return;
    }
    setEditingWorldId(null);
    setConfiguredWorldFeedback(null);
  };

  const handlePickEditServerDir = async (): Promise<void> => {
    try {
      const result = await window.worldpass.config.pickDirectory({
        title: 'Select Minecraft Server Folder',
      });
      if (!result.ok) {
        setConfiguredWorldFeedback({ kind: 'error', message: result.error.message });
        return;
      }
      if (result.data !== null) {
        setEditServerDir(result.data);
      }
    } catch (error) {
      setConfiguredWorldFeedback({
        kind: 'error',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const handlePickEditJavaPath = async (): Promise<void> => {
    try {
      const result = await window.worldpass.config.pickFile({
        title: 'Select Java Executable',
      });
      if (!result.ok) {
        setConfiguredWorldFeedback({ kind: 'error', message: result.error.message });
        return;
      }
      if (result.data !== null) {
        setEditJavaPath(result.data);
      }
    } catch (error) {
      setConfiguredWorldFeedback({
        kind: 'error',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const handlePickEditPlayitPath = async (): Promise<void> => {
    try {
      const result = await window.worldpass.config.pickFile({
        title: 'Select playit.gg Executable',
      });
      if (!result.ok) {
        setConfiguredWorldFeedback({ kind: 'error', message: result.error.message });
        return;
      }
      if (result.data !== null) {
        setEditPlayitPath(result.data);
      }
    } catch (error) {
      setConfiguredWorldFeedback({
        kind: 'error',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const handleSaveEditWorld = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (disabled || worldBusy || !config || editingWorldId === null) {
      return;
    }

    const existingWorld = config.worlds.find((world) => world.worldId === editingWorldId);
    if (!existingWorld) {
      setConfiguredWorldFeedback({ kind: 'error', message: 'Selected world no longer exists.' });
      setEditingWorldId(null);
      return;
    }

    const trimmedServerDir = editServerDir.trim();
    const trimmedDisplayName = editDisplayName.trim();
    const trimmedJavaPath = editJavaPath.trim();
    const trimmedPlayitPath = editPlayitPath.trim();
    const trimmedHeapMin = editHeapMinMb.trim();
    const trimmedHeapMax = editHeapMaxMb.trim();
    const trimmedAccountId = editR2AccountId.trim();
    const trimmedBucket = editR2Bucket.trim();

    if (trimmedServerDir.length === 0) {
      setConfiguredWorldFeedback({ kind: 'error', message: 'Server folder path is required.' });
      return;
    }

    let parsedHeapMin: number | undefined;
    if (trimmedHeapMin.length > 0) {
      const value = Number(trimmedHeapMin);
      if (!Number.isInteger(value) || value < 128 || value > 131072) {
        setConfiguredWorldFeedback({
          kind: 'error',
          message: 'Minimum heap (MB) must be an integer between 128 and 131072.',
        });
        return;
      }
      parsedHeapMin = value;
    }

    let parsedHeapMax: number | undefined;
    if (trimmedHeapMax.length > 0) {
      const value = Number(trimmedHeapMax);
      if (!Number.isInteger(value) || value < 256 || value > 131072) {
        setConfiguredWorldFeedback({
          kind: 'error',
          message: 'Maximum heap (MB) must be an integer between 256 and 131072.',
        });
        return;
      }
      parsedHeapMax = value;
    }

    if (
      parsedHeapMin !== undefined &&
      parsedHeapMax !== undefined &&
      parsedHeapMin > parsedHeapMax
    ) {
      setConfiguredWorldFeedback({
        kind: 'error',
        message: 'Minimum heap (MB) must be less than or equal to maximum heap (MB).',
      });
      return;
    }

    if (trimmedAccountId.length > 0 !== trimmedBucket.length > 0) {
      setConfiguredWorldFeedback({
        kind: 'error',
        message: 'Provide both R2 Account ID and R2 Bucket Name, or leave both blank.',
      });
      return;
    }

    const updatedWorld: LocalWorldEntry = {
      worldId: existingWorld.worldId,
      serverDir: trimmedServerDir,
      ...(trimmedDisplayName.length > 0 ? { displayName: trimmedDisplayName } : {}),
      ...(trimmedJavaPath.length > 0 ? { javaPath: trimmedJavaPath } : {}),
      ...(trimmedPlayitPath.length > 0 ? { playitPath: trimmedPlayitPath } : {}),
      ...(parsedHeapMin !== undefined ? { heapMinMb: parsedHeapMin } : {}),
      ...(parsedHeapMax !== undefined ? { heapMaxMb: parsedHeapMax } : {}),
      ...(trimmedAccountId.length > 0 && trimmedBucket.length > 0
        ? { r2: { accountId: trimmedAccountId, bucket: trimmedBucket } }
        : {}),
      ...(existingWorld.lastSyncedSnapshotId !== undefined
        ? { lastSyncedSnapshotId: existingWorld.lastSyncedSnapshotId }
        : {}),
      ...(existingWorld.lastSyncedEpoch !== undefined
        ? { lastSyncedEpoch: existingWorld.lastSyncedEpoch }
        : {}),
    };

    const nextConfig: LocalConfig = {
      ...config,
      worlds: config.worlds.map((world) =>
        world.worldId === existingWorld.worldId ? updatedWorld : world,
      ),
    };

    setWorldBusy(true);
    setConfiguredWorldFeedback(null);
    try {
      const result = await window.worldpass.config.saveConfig(nextConfig);
      if (!result.ok) {
        setConfiguredWorldFeedback({ kind: 'error', message: result.error.message });
        return;
      }
      onConfigUpdated(result.data);
      setEditingWorldId(null);
      setConfiguredWorldFeedback({
        kind: 'success',
        message: `Updated world "${existingWorld.worldId}".`,
      });
      notify(`Updated world "${existingWorld.worldId}".`);
    } catch (error) {
      setConfiguredWorldFeedback({
        kind: 'error',
        message: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setWorldBusy(false);
    }
  };

  const handleConfirmRemoveWorld = async (worldId: string): Promise<void> => {
    if (disabled || worldBusy || !config) {
      return;
    }

    const remainingWorlds = config.worlds.filter((world) => world.worldId !== worldId);
    const nextActiveWorldId =
      config.activeWorldId === worldId
        ? (remainingWorlds[0]?.worldId ?? null)
        : config.activeWorldId;

    const nextConfig: LocalConfig = {
      ...config,
      activeWorldId: nextActiveWorldId,
      worlds: remainingWorlds,
    };

    setWorldBusy(true);
    setConfiguredWorldFeedback(null);
    try {
      const result = await window.worldpass.config.saveConfig(nextConfig);
      if (!result.ok) {
        setConfiguredWorldFeedback({ kind: 'error', message: result.error.message });
        return;
      }
      onConfigUpdated(result.data);
      setConfirmRemoveWorldId(null);
      if (editingWorldId === worldId) {
        setEditingWorldId(null);
      }
      if (credWorldSelection === worldId) {
        setCredWorldSelection(null);
      }
      if (exportWorldSelection === worldId) {
        setExportWorldSelection(null);
      }
      setConfiguredWorldFeedback({
        kind: 'success',
        message: `Removed world "${worldId}".`,
      });
      notify(`Removed world "${worldId}".`);
    } catch (error) {
      setConfiguredWorldFeedback({
        kind: 'error',
        message: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setWorldBusy(false);
    }
  };

  // --- Native Pickers ---
  const handlePickAddServerDir = async (): Promise<void> => {
    try {
      const result = await window.worldpass.config.pickDirectory({
        title: 'Select Minecraft Server Folder',
      });
      if (!result.ok) {
        setWorldFeedback({ kind: 'error', message: result.error.message });
        return;
      }
      if (result.data !== null) {
        setNewServerDir(result.data);
      }
    } catch (error) {
      setWorldFeedback({
        kind: 'error',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const handlePickJavaPath = async (): Promise<void> => {
    try {
      const result = await window.worldpass.config.pickFile({
        title: 'Select Java Executable',
      });
      if (!result.ok) {
        setWorldFeedback({ kind: 'error', message: result.error.message });
        return;
      }
      if (result.data !== null) {
        setNewJavaPath(result.data);
      }
    } catch (error) {
      setWorldFeedback({
        kind: 'error',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const handlePickPlayitPath = async (): Promise<void> => {
    try {
      const result = await window.worldpass.config.pickFile({
        title: 'Select playit.gg Executable',
      });
      if (!result.ok) {
        setWorldFeedback({ kind: 'error', message: result.error.message });
        return;
      }
      if (result.data !== null) {
        setNewPlayitPath(result.data);
      }
    } catch (error) {
      setWorldFeedback({
        kind: 'error',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const handlePickInviteFile = async (): Promise<void> => {
    try {
      const result = await window.worldpass.config.pickFile({
        title: 'Select .worldpass Invite File',
        filters: [{ name: 'WorldPass Invite', extensions: ['worldpass'] }],
      });
      if (!result.ok) {
        setImportFeedback({ kind: 'error', message: result.error.message });
        return;
      }
      if (result.data !== null) {
        setImportInviteValue(result.data);
      }
    } catch (error) {
      setImportFeedback({
        kind: 'error',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const handlePickImportServerDir = async (): Promise<void> => {
    try {
      const result = await window.worldpass.config.pickDirectory({
        title: 'Select Local Server Folder',
      });
      if (!result.ok) {
        setImportFeedback({ kind: 'error', message: result.error.message });
        return;
      }
      if (result.data !== null) {
        setImportServerDir(result.data);
      }
    } catch (error) {
      setImportFeedback({
        kind: 'error',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  };

  // --- Configure / Update Credentials ---
  const handleSaveCredentials = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (effectiveCredWorldId.length === 0) {
      setCredFeedback({ kind: 'error', message: 'Select a world to configure credentials.' });
      return;
    }

    const trimmedAccessKeyId = credAccessKeyId.trim();
    const trimmedSecretAccessKey = credSecretAccessKey.trim();
    const trimmedPlayitSecretKey = credPlayitSecretKey.trim();

    if (trimmedAccessKeyId.length === 0 || trimmedSecretAccessKey.length === 0) {
      setCredFeedback({
        kind: 'error',
        message: 'Both R2 Access Key ID and R2 Secret Access Key are required.',
      });
      return;
    }

    setCredBusy(true);
    setCredFeedback(null);
    try {
      const result = await window.worldpass.worlds.setSecrets({
        worldId: effectiveCredWorldId,
        accessKeyId: trimmedAccessKeyId,
        secretAccessKey: trimmedSecretAccessKey,
        ...(trimmedPlayitSecretKey.length > 0 ? { playitSecretKey: trimmedPlayitSecretKey } : {}),
      });
      if (!result.ok) {
        setCredFeedback({ kind: 'error', message: result.error.message });
        return;
      }
      onSecretsUpdated?.(effectiveCredWorldId);
      setCredAccessKeyId('');
      setCredSecretAccessKey('');
      setCredPlayitSecretKey('');
      setCredFeedback({
        kind: 'success',
        message: `Saved credentials for "${effectiveCredWorldId}" to OS keyring.`,
      });
      notify(`Saved credentials for "${effectiveCredWorldId}".`);
    } catch (error) {
      setCredFeedback({
        kind: 'error',
        message: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setCredBusy(false);
    }
  };

  // --- Add World ---
  const handleAddWorld = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (!config) {
      setWorldFeedback({ kind: 'error', message: 'Configuration is not loaded yet.' });
      return;
    }

    const trimmedWorldId = newWorldId.trim();
    const trimmedServerDir = newServerDir.trim();
    const trimmedDisplayName = newDisplayName.trim();
    const trimmedJavaPath = newJavaPath.trim();
    const trimmedPlayitPath = newPlayitPath.trim();
    const trimmedHeapMin = newHeapMinMb.trim();
    const trimmedHeapMax = newHeapMaxMb.trim();
    const trimmedAccountId = newR2AccountId.trim();
    const trimmedBucket = newR2Bucket.trim();
    const trimmedAccessKeyId = newR2AccessKeyId.trim();
    const trimmedSecretAccessKey = newR2SecretAccessKey.trim();
    const trimmedPlayitSecretKey = newPlayitSecretKey.trim();

    if (!isValidWorldId(trimmedWorldId)) {
      setWorldFeedback({
        kind: 'error',
        message: 'World ID must be lowercase letters, numbers, or hyphens (e.g. survival-smp).',
      });
      return;
    }

    if (config.worlds.some((world) => world.worldId === trimmedWorldId)) {
      setWorldFeedback({
        kind: 'error',
        message: `World "${trimmedWorldId}" already exists in your configuration.`,
      });
      return;
    }

    if (trimmedServerDir.length === 0) {
      setWorldFeedback({ kind: 'error', message: 'Server folder path is required.' });
      return;
    }

    let parsedHeapMin: number | undefined;
    if (trimmedHeapMin.length > 0) {
      const value = Number(trimmedHeapMin);
      if (!Number.isInteger(value) || value < 128 || value > 131072) {
        setWorldFeedback({
          kind: 'error',
          message: 'Minimum heap (MB) must be an integer between 128 and 131072.',
        });
        return;
      }
      parsedHeapMin = value;
    }

    let parsedHeapMax: number | undefined;
    if (trimmedHeapMax.length > 0) {
      const value = Number(trimmedHeapMax);
      if (!Number.isInteger(value) || value < 256 || value > 131072) {
        setWorldFeedback({
          kind: 'error',
          message: 'Maximum heap (MB) must be an integer between 256 and 131072.',
        });
        return;
      }
      parsedHeapMax = value;
    }

    if (
      parsedHeapMin !== undefined &&
      parsedHeapMax !== undefined &&
      parsedHeapMin > parsedHeapMax
    ) {
      setWorldFeedback({
        kind: 'error',
        message: 'Minimum heap (MB) must be less than or equal to maximum heap (MB).',
      });
      return;
    }

    if (trimmedAccountId.length > 0 !== trimmedBucket.length > 0) {
      setWorldFeedback({
        kind: 'error',
        message: 'Provide both R2 Account ID and R2 Bucket Name, or leave both blank.',
      });
      return;
    }

    if (trimmedAccessKeyId.length > 0 !== trimmedSecretAccessKey.length > 0) {
      setWorldFeedback({
        kind: 'error',
        message: 'Provide both R2 Access Key ID and R2 Secret Access Key, or leave both blank.',
      });
      return;
    }

    const hasR2Secrets = trimmedAccessKeyId.length > 0 && trimmedSecretAccessKey.length > 0;
    if (trimmedPlayitSecretKey.length > 0 && !hasR2Secrets) {
      setWorldFeedback({
        kind: 'error',
        message:
          'Provide R2 Access Key ID and R2 Secret Access Key along with playit.gg Secret Key.',
      });
      return;
    }

    if (hasR2Secrets && (trimmedAccountId.length === 0 || trimmedBucket.length === 0)) {
      setWorldFeedback({
        kind: 'error',
        message: 'Provide R2 Account ID and R2 Bucket Name when saving R2 credentials.',
      });
      return;
    }

    const entry: LocalWorldEntry = {
      worldId: trimmedWorldId,
      serverDir: trimmedServerDir,
      ...(trimmedDisplayName.length > 0 ? { displayName: trimmedDisplayName } : {}),
      ...(trimmedJavaPath.length > 0 ? { javaPath: trimmedJavaPath } : {}),
      ...(trimmedPlayitPath.length > 0 ? { playitPath: trimmedPlayitPath } : {}),
      ...(parsedHeapMin !== undefined ? { heapMinMb: parsedHeapMin } : {}),
      ...(parsedHeapMax !== undefined ? { heapMaxMb: parsedHeapMax } : {}),
      ...(trimmedAccountId.length > 0 && trimmedBucket.length > 0
        ? { r2: { accountId: trimmedAccountId, bucket: trimmedBucket } }
        : {}),
    };

    const nextConfig: LocalConfig = {
      ...config,
      activeWorldId: config.activeWorldId ?? entry.worldId,
      worlds: [...config.worlds, entry],
    };

    setWorldBusy(true);
    setWorldFeedback(null);
    try {
      const result = await window.worldpass.config.saveConfig(nextConfig);
      if (!result.ok) {
        setWorldFeedback({ kind: 'error', message: result.error.message });
        return;
      }
      onConfigUpdated(result.data);

      if (hasR2Secrets) {
        const secretsResult = await window.worldpass.worlds.setSecrets({
          worldId: entry.worldId,
          accessKeyId: trimmedAccessKeyId,
          secretAccessKey: trimmedSecretAccessKey,
          ...(trimmedPlayitSecretKey.length > 0 ? { playitSecretKey: trimmedPlayitSecretKey } : {}),
        });
        setNewR2AccessKeyId('');
        setNewR2SecretAccessKey('');
        setNewPlayitSecretKey('');
        if (!secretsResult.ok) {
          setNewWorldId('');
          setNewDisplayName('');
          setNewServerDir('');
          setNewJavaPath('');
          setNewPlayitPath('');
          setNewHeapMinMb('');
          setNewHeapMaxMb('');
          setNewR2AccountId('');
          setNewR2Bucket('');
          setWorldFeedback({
            kind: 'error',
            message: `Added world "${entry.worldId}", but failed to store credentials: ${secretsResult.error.message}`,
          });
          return;
        }
        onSecretsUpdated?.(entry.worldId);
      }

      setNewWorldId('');
      setNewDisplayName('');
      setNewServerDir('');
      setNewJavaPath('');
      setNewPlayitPath('');
      setNewHeapMinMb('');
      setNewHeapMaxMb('');
      setNewR2AccountId('');
      setNewR2Bucket('');
      setNewR2AccessKeyId('');
      setNewR2SecretAccessKey('');
      setNewPlayitSecretKey('');
      setWorldFeedback({
        kind: 'success',
        message: hasR2Secrets
          ? `Added world "${entry.worldId}" and saved credentials to OS keyring.`
          : `Added world "${entry.worldId}".`,
      });
      notify(`Added world "${entry.worldId}".`);
    } catch (error) {
      setWorldFeedback({
        kind: 'error',
        message: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setWorldBusy(false);
    }
  };

  // --- Import Invite ---
  const handleImportInvite = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    const trimmedInvite = importInviteValue.trim();
    const trimmedServerDir = importServerDir.trim();

    if (trimmedInvite.length === 0) {
      setImportFeedback({
        kind: 'error',
        message: `Paste a ${INVITE_CODE_PREFIX}<code> invite string or pick a .worldpass file.`,
      });
      return;
    }

    if (importPassphrase.length === 0) {
      setImportFeedback({ kind: 'error', message: 'Passphrase is required.' });
      return;
    }

    if (trimmedServerDir.length === 0) {
      setImportFeedback({ kind: 'error', message: 'Local server folder is required.' });
      return;
    }

    setImportBusy(true);
    setImportFeedback(null);
    try {
      const result = await window.worldpass.worlds.importInvite({
        invite: trimmedInvite,
        passphrase: importPassphrase,
        serverDir: trimmedServerDir,
        selectAfterImport: true,
      });
      if (!result.ok) {
        setImportFeedback({ kind: 'error', message: result.error.message });
        return;
      }
      onConfigUpdated(result.data.config);
      onSecretsUpdated?.(result.data.world.worldId);
      setImportInviteValue('');
      setImportPassphrase('');
      setImportServerDir('');
      const importedLabel = result.data.world.displayName ?? result.data.world.worldId;
      setImportFeedback({
        kind: 'success',
        message: `Imported world "${importedLabel}" successfully.`,
      });
      notify(`Imported world "${importedLabel}".`);
    } catch (error) {
      setImportFeedback({
        kind: 'error',
        message: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setImportBusy(false);
    }
  };

  // --- Export Invite ---
  const exportPassphraseTooShort =
    exportPassphrase.length > 0 && exportPassphrase.length < INVITE_MIN_PASSPHRASE_LENGTH;

  const handleExportInvite = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (effectiveExportWorldId.length === 0) {
      setExportFeedback({ kind: 'error', message: 'Select a world to export.' });
      return;
    }

    if (exportPassphrase.length < INVITE_MIN_PASSPHRASE_LENGTH) {
      setExportFeedback({
        kind: 'error',
        message: `Passphrase must be at least ${INVITE_MIN_PASSPHRASE_LENGTH} characters.`,
      });
      return;
    }

    setExportBusy(true);
    setExportFeedback(null);
    try {
      const result = await window.worldpass.worlds.exportInvite({
        worldId: effectiveExportWorldId,
        passphrase: exportPassphrase,
      });
      if (!result.ok) {
        setExportFeedback({ kind: 'error', message: result.error.message });
        return;
      }
      setExportedInviteCode(result.data.inviteCode);
      setExportedForWorldId(effectiveExportWorldId);
      setExportFeedback({
        kind: 'success',
        message: `Encrypted invite generated for "${effectiveExportWorldId}".`,
      });
      notify('Encrypted invite generated.');
    } catch (error) {
      setExportFeedback({
        kind: 'error',
        message: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setExportBusy(false);
    }
  };

  const handleCopyInviteCode = async (): Promise<void> => {
    if (!exportedInviteCode) {
      return;
    }
    try {
      await navigator.clipboard.writeText(exportedInviteCode);
      setExportFeedback({ kind: 'success', message: 'Invite code copied to clipboard.' });
      notify('Invite code copied to clipboard.');
    } catch (error) {
      setExportFeedback({
        kind: 'error',
        message:
          error instanceof Error
            ? `Failed to copy invite code: ${error.message}`
            : 'Failed to copy invite code.',
      });
    }
  };

  const handleSaveInviteFile = (): void => {
    if (!exportedInviteCode) {
      return;
    }
    const worldSlug = exportedForWorldId ?? (effectiveExportWorldId || 'world');
    const filename = `${worldSlug}.worldpass`;
    const blob = new Blob([exportedInviteCode], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setExportFeedback({ kind: 'success', message: `Saved ${filename}.` });
    notify(`Saved ${filename}.`);
  };

  return (
    <section className="wp-settings" aria-label="Settings">
      <header className="wp-settings-header">
        <div>
          <h1>Settings &amp; Onboarding</h1>
          <p>
            Configure your display profile, local Minecraft worlds, and encrypted{' '}
            <code>.worldpass</code> friend invites.
          </p>
        </div>
        <span
          className={`wp-settings-pill ${disabled ? 'wp-settings-pill--ok' : 'wp-settings-pill--sky'}`}
        >
          {disabled ? 'Session Active · World Edits Locked' : 'OS Keyring Protected'}
        </span>
      </header>

      <div className="wp-settings-workbench">
        <aside className="wp-settings-rail" aria-label="Settings categories">
          <span className="wp-settings-rail-label">Sections</span>
          <div
            className="wp-settings-tablist"
            role="tablist"
            aria-label="Settings sections"
            aria-orientation="vertical"
            onKeyDown={handleTabKeyDown}
          >
            {SETTINGS_TABS.map((tab) => {
              const selected = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  ref={(node) => {
                    tabRefs.current[tab.id] = node;
                  }}
                  id={`${baseId}-tab-${tab.id}`}
                  type="button"
                  role="tab"
                  aria-label={tab.label}
                  aria-selected={selected}
                  tabIndex={selected ? 0 : -1}
                  className="wp-settings-tab"
                  onClick={() => setActiveTab(tab.id)}
                >
                  <SettingsTabIcon tabId={tab.id} />
                  <span className="wp-settings-tab-text">
                    <span className="wp-settings-tab-title">{tab.label}</span>
                    <span className="wp-settings-tab-sub" aria-hidden="true">
                      {tab.sub}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>

          <span className="wp-settings-rail-label">Keyring &amp; R2 Status</span>
          <div className="wp-settings-status-row" data-testid="r2-status">
            <div className="wp-settings-status-head">
              <span
                className={`wp-settings-pill ${
                  activeWorld?.r2 ? 'wp-settings-pill--ok' : 'wp-settings-pill--muted'
                }`}
              >
                {activeWorld?.r2 ? 'R2 Configured' : 'Not Configured'}
              </span>
            </div>
            <div className="wp-settings-status-lines">
              {activeWorld?.r2 ? (
                <>
                  <span>
                    <strong>R2 Bucket:</strong> {activeWorld.r2.bucket}
                  </span>
                  <span>
                    <strong>Account:</strong> {activeWorld.r2.accountId}
                  </span>
                </>
              ) : (
                <span>Not configured</span>
              )}
            </div>
          </div>

          <div className={`wp-settings-banner${disabled ? ' wp-settings-banner--locked' : ''}`}>
            <strong>Security Reminder:</strong> Always scope your Cloudflare R2 API token to a
            single bucket. Secrets are stored encrypted in your OS keyring.
            {disabled ? ' Destructive world changes are disabled while hosting.' : ''}
          </div>
        </aside>

        <div className="wp-settings-stage">
          {/* Tab 1: Profile & Worlds */}
          <div
            role="tabpanel"
            aria-labelledby={`${baseId}-tab-profile`}
            hidden={activeTab !== 'profile'}
          >
            <div className="wp-settings-panel-inner">
              <section className="wp-settings-section" aria-label="Local profile">
                <div className="wp-settings-section-head">
                  <h2>Local Profile</h2>
                  <span className="wp-hint">Shown in topbar &amp; snapshot author metadata</span>
                </div>
                <form className="wp-form-grid" onSubmit={handleSaveProfile}>
                  <label className="wp-field" htmlFor={`${baseId}-display-name`}>
                    <span className="wp-field-label">Display Name</span>
                    <input
                      id={`${baseId}-display-name`}
                      className="wp-input"
                      type="text"
                      value={displayNameValue}
                      onChange={(event) => setDisplayNameDraft(event.target.value)}
                      placeholder="Your display name"
                      disabled={disabled || config === null || profileBusy}
                    />
                  </label>

                  <div className="wp-field wp-field--end">
                    <div className="wp-actions-row">
                      <button
                        type="submit"
                        className="wp-btn wp-btn--primary"
                        disabled={disabled || config === null || profileBusy}
                      >
                        {profileBusy ? 'Saving…' : 'Save Profile'}
                      </button>
                    </div>
                  </div>
                </form>

                {profileFeedback !== null ? (
                  <div
                    className={`wp-feedback wp-feedback--${profileFeedback.kind}`}
                    role={profileFeedback.kind === 'error' ? 'alert' : 'status'}
                  >
                    {profileFeedback.message}
                  </div>
                ) : null}
              </section>

              <section className="wp-settings-section" aria-label="Configured worlds">
                <div className="wp-settings-section-head">
                  <h2>Configured Worlds</h2>
                  <span className="wp-settings-pill">
                    {config?.worlds.length ?? 0}{' '}
                    {(config?.worlds.length ?? 0) === 1 ? 'World' : 'Worlds'}
                  </span>
                </div>
                {config && config.worlds.length > 0 ? (
                  <ul className="wp-worlds-list">
                    {config.worlds.map((world) => {
                      const isActive = config.activeWorldId === world.worldId;
                      const isEditing = editingWorldId === world.worldId;
                      const isConfirmingRemove = confirmRemoveWorldId === world.worldId;
                      return (
                        <li
                          key={world.worldId}
                          className={`wp-world-item ${isActive ? 'wp-world-item--active' : ''}`}
                        >
                          <div className="wp-world-item-header">
                            <div className="wp-world-identity">
                              <div className="wp-world-thumb">
                                <WorldThumbIcon active={isActive} />
                              </div>
                              <div className="wp-world-meta">
                                <div className="wp-world-name-row">
                                  <span className="wp-world-name">
                                    {world.displayName ?? world.worldId}
                                  </span>
                                  <span className="wp-settings-pill">{world.worldId}</span>
                                </div>
                                <span className="wp-world-detail">{world.serverDir}</span>
                              </div>
                            </div>
                            <div className="wp-world-actions">
                              {isActive ? (
                                <span className="wp-settings-pill wp-settings-pill--ok">
                                  Active
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  className="wp-btn wp-btn--compact"
                                  disabled={disabled || worldBusy}
                                  onClick={() => void handleSelectWorld(world.worldId)}
                                >
                                  Select World
                                </button>
                              )}
                              <button
                                type="button"
                                className="wp-btn wp-btn--compact"
                                disabled={disabled || worldBusy}
                                onClick={() => handleStartEditWorld(world)}
                              >
                                Edit
                              </button>
                              {isConfirmingRemove ? (
                                <>
                                  <button
                                    type="button"
                                    className="wp-btn wp-btn--danger-solid wp-btn--compact"
                                    disabled={disabled || worldBusy}
                                    onClick={() => void handleConfirmRemoveWorld(world.worldId)}
                                  >
                                    Confirm Remove
                                  </button>
                                  <button
                                    type="button"
                                    className="wp-btn wp-btn--compact"
                                    disabled={worldBusy}
                                    onClick={() => setConfirmRemoveWorldId(null)}
                                  >
                                    Cancel
                                  </button>
                                </>
                              ) : (
                                <button
                                  type="button"
                                  className="wp-btn wp-btn--danger wp-btn--compact"
                                  disabled={disabled || worldBusy}
                                  onClick={() => {
                                    setEditingWorldId(null);
                                    setConfiguredWorldFeedback(null);
                                    setConfirmRemoveWorldId(world.worldId);
                                  }}
                                >
                                  Remove
                                </button>
                              )}
                            </div>
                          </div>

                          <WorldSpecsGrid world={world} />

                          {isEditing ? (
                            <form
                              className="wp-form-grid wp-world-edit-form"
                              aria-label={`Edit world ${world.worldId}`}
                              onSubmit={handleSaveEditWorld}
                            >
                              <label
                                className="wp-field"
                                htmlFor={`${baseId}-edit-display-name-${world.worldId}`}
                              >
                                <span className="wp-field-label">Edit Display Name</span>
                                <input
                                  id={`${baseId}-edit-display-name-${world.worldId}`}
                                  className="wp-input"
                                  type="text"
                                  value={editDisplayName}
                                  onChange={(event) => setEditDisplayName(event.target.value)}
                                  placeholder="e.g. Create Modded"
                                  disabled={disabled || worldBusy}
                                />
                              </label>

                              <label
                                className="wp-field wp-field--full"
                                htmlFor={`${baseId}-edit-server-dir-${world.worldId}`}
                              >
                                <span className="wp-field-label">Edit Server Directory</span>
                                <div className="wp-input-row">
                                  <input
                                    id={`${baseId}-edit-server-dir-${world.worldId}`}
                                    className="wp-input"
                                    type="text"
                                    value={editServerDir}
                                    onChange={(event) => setEditServerDir(event.target.value)}
                                    placeholder="/path/to/minecraft-server"
                                    disabled={disabled || worldBusy}
                                  />
                                  <button
                                    type="button"
                                    className="wp-btn"
                                    onClick={() => void handlePickEditServerDir()}
                                    disabled={disabled || worldBusy}
                                  >
                                    Browse Folder
                                  </button>
                                </div>
                              </label>

                              <label
                                className="wp-field"
                                htmlFor={`${baseId}-edit-java-path-${world.worldId}`}
                              >
                                <span className="wp-field-label">Edit Java Path</span>
                                <div className="wp-input-row">
                                  <input
                                    id={`${baseId}-edit-java-path-${world.worldId}`}
                                    className="wp-input"
                                    type="text"
                                    value={editJavaPath}
                                    onChange={(event) => setEditJavaPath(event.target.value)}
                                    placeholder="Auto-detect java"
                                    disabled={disabled || worldBusy}
                                  />
                                  <button
                                    type="button"
                                    className="wp-btn"
                                    onClick={() => void handlePickEditJavaPath()}
                                    disabled={disabled || worldBusy}
                                  >
                                    Browse Java
                                  </button>
                                </div>
                              </label>

                              <label
                                className="wp-field"
                                htmlFor={`${baseId}-edit-playit-path-${world.worldId}`}
                              >
                                <span className="wp-field-label">Edit playit.gg Path</span>
                                <div className="wp-input-row">
                                  <input
                                    id={`${baseId}-edit-playit-path-${world.worldId}`}
                                    className="wp-input"
                                    type="text"
                                    value={editPlayitPath}
                                    onChange={(event) => setEditPlayitPath(event.target.value)}
                                    placeholder="Auto-detect playit"
                                    disabled={disabled || worldBusy}
                                  />
                                  <button
                                    type="button"
                                    className="wp-btn"
                                    onClick={() => void handlePickEditPlayitPath()}
                                    disabled={disabled || worldBusy}
                                  >
                                    Browse playit
                                  </button>
                                </div>
                              </label>

                              <label
                                className="wp-field"
                                htmlFor={`${baseId}-edit-heap-min-${world.worldId}`}
                              >
                                <span className="wp-field-label">Edit Heap Min MB</span>
                                <input
                                  id={`${baseId}-edit-heap-min-${world.worldId}`}
                                  className="wp-input"
                                  type="number"
                                  min={128}
                                  max={131072}
                                  step={1}
                                  value={editHeapMinMb}
                                  onChange={(event) => setEditHeapMinMb(event.target.value)}
                                  placeholder="e.g. 2048"
                                  disabled={disabled || worldBusy}
                                />
                              </label>

                              <label
                                className="wp-field"
                                htmlFor={`${baseId}-edit-heap-max-${world.worldId}`}
                              >
                                <span className="wp-field-label">Edit Heap Max MB</span>
                                <input
                                  id={`${baseId}-edit-heap-max-${world.worldId}`}
                                  className="wp-input"
                                  type="number"
                                  min={256}
                                  max={131072}
                                  step={1}
                                  value={editHeapMaxMb}
                                  onChange={(event) => setEditHeapMaxMb(event.target.value)}
                                  placeholder="e.g. 4096"
                                  disabled={disabled || worldBusy}
                                />
                              </label>

                              <label
                                className="wp-field"
                                htmlFor={`${baseId}-edit-r2-account-${world.worldId}`}
                              >
                                <span className="wp-field-label">Edit R2 Account ID</span>
                                <input
                                  id={`${baseId}-edit-r2-account-${world.worldId}`}
                                  className="wp-input"
                                  type="text"
                                  value={editR2AccountId}
                                  onChange={(event) => setEditR2AccountId(event.target.value)}
                                  placeholder="Cloudflare account ID"
                                  disabled={disabled || worldBusy}
                                />
                              </label>

                              <label
                                className="wp-field"
                                htmlFor={`${baseId}-edit-r2-bucket-${world.worldId}`}
                              >
                                <span className="wp-field-label">Edit R2 Bucket</span>
                                <input
                                  id={`${baseId}-edit-r2-bucket-${world.worldId}`}
                                  className="wp-input"
                                  type="text"
                                  value={editR2Bucket}
                                  onChange={(event) => setEditR2Bucket(event.target.value)}
                                  placeholder="worldpass-smp-bucket"
                                  disabled={disabled || worldBusy}
                                />
                              </label>

                              <div className="wp-field wp-field--full">
                                <div className="wp-actions-row">
                                  <button
                                    type="submit"
                                    className="wp-btn wp-btn--primary"
                                    disabled={disabled || worldBusy}
                                  >
                                    {worldBusy ? 'Saving…' : 'Save Changes'}
                                  </button>
                                  <button
                                    type="button"
                                    className="wp-btn"
                                    disabled={worldBusy}
                                    onClick={handleCancelEditWorld}
                                  >
                                    Cancel
                                  </button>
                                </div>
                              </div>
                            </form>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <p className="wp-worlds-empty">
                    No worlds configured yet. Add a world below or import a <code>.worldpass</code>{' '}
                    invite.
                  </p>
                )}

                {configuredWorldFeedback !== null ? (
                  <div
                    className={`wp-feedback wp-feedback--${configuredWorldFeedback.kind}`}
                    role={configuredWorldFeedback.kind === 'error' ? 'alert' : 'status'}
                  >
                    {configuredWorldFeedback.message}
                  </div>
                ) : null}
              </section>

              <section className="wp-settings-section" aria-label="Configure or update credentials">
                <div>
                  <h2>Configure / Update Credentials</h2>
                  <p className="wp-settings-section-sub">
                    Store or rotate Cloudflare R2 API credentials and your playit.gg secret key in
                    the OS keyring. Secrets are never saved in plaintext config files.
                  </p>
                </div>
                <form className="wp-form-grid" onSubmit={handleSaveCredentials}>
                  <label className="wp-field wp-field--full" htmlFor={`${baseId}-cred-world`}>
                    <span className="wp-field-label">Target World</span>
                    <div className="wp-select-wrap">
                      <select
                        id={`${baseId}-cred-world`}
                        className="wp-select"
                        value={effectiveCredWorldId}
                        onChange={(event) => setCredWorldSelection(event.target.value)}
                        disabled={disabled || !config || config.worlds.length === 0 || credBusy}
                      >
                        {config && config.worlds.length > 0 ? (
                          config.worlds.map((world) => (
                            <option key={world.worldId} value={world.worldId}>
                              {world.displayName ?? world.worldId} ({world.worldId})
                            </option>
                          ))
                        ) : (
                          <option value="">No worlds available</option>
                        )}
                      </select>
                    </div>
                  </label>

                  {selectedCredWorld !== null ? (
                    <div className="wp-field wp-field--full">
                      <div className="wp-cred-summary">
                        <div>
                          {selectedCredWorld.r2 ? (
                            <>
                              <strong>Current R2 Bucket:</strong> {selectedCredWorld.r2.bucket}{' '}
                              &middot; <strong>Account:</strong> {selectedCredWorld.r2.accountId}
                            </>
                          ) : (
                            <span>
                              <strong>Current R2 Bucket:</strong> Not configured yet for{' '}
                              {selectedCredWorld.worldId}
                            </span>
                          )}
                        </div>
                        <span className="wp-cred-summary-note">
                          Secrets are stored encrypted in your OS keyring. Enter new keys below to
                          save or rotate.
                        </span>
                      </div>
                    </div>
                  ) : null}

                  <label className="wp-field" htmlFor={`${baseId}-cred-access-key`}>
                    <span className="wp-field-label">R2 Access Key ID</span>
                    <input
                      id={`${baseId}-cred-access-key`}
                      className="wp-input"
                      type="password"
                      autoComplete="off"
                      value={credAccessKeyId}
                      onChange={(event) => setCredAccessKeyId(event.target.value)}
                      placeholder="Enter R2 Access Key ID"
                      disabled={disabled || !config || config.worlds.length === 0 || credBusy}
                    />
                  </label>

                  <label className="wp-field" htmlFor={`${baseId}-cred-secret-key`}>
                    <span className="wp-field-label">R2 Secret Access Key</span>
                    <input
                      id={`${baseId}-cred-secret-key`}
                      className="wp-input"
                      type="password"
                      autoComplete="off"
                      value={credSecretAccessKey}
                      onChange={(event) => setCredSecretAccessKey(event.target.value)}
                      placeholder="Enter R2 Secret Access Key"
                      disabled={disabled || !config || config.worlds.length === 0 || credBusy}
                    />
                  </label>

                  <label className="wp-field wp-field--full" htmlFor={`${baseId}-cred-playit-key`}>
                    <span className="wp-field-label">playit.gg Secret Key (optional)</span>
                    <input
                      id={`${baseId}-cred-playit-key`}
                      className="wp-input"
                      type="password"
                      autoComplete="off"
                      value={credPlayitSecretKey}
                      onChange={(event) => setCredPlayitSecretKey(event.target.value)}
                      placeholder="Enter playit.gg Secret Key"
                      disabled={disabled || !config || config.worlds.length === 0 || credBusy}
                    />
                  </label>

                  <div className="wp-field wp-field--full">
                    <div className="wp-actions-row">
                      <button
                        type="submit"
                        className="wp-btn wp-btn--primary"
                        disabled={disabled || !config || config.worlds.length === 0 || credBusy}
                      >
                        {credBusy ? 'Saving…' : 'Save Credentials'}
                      </button>
                    </div>
                  </div>
                </form>

                {credFeedback !== null ? (
                  <div
                    className={`wp-feedback wp-feedback--${credFeedback.kind}`}
                    role={credFeedback.kind === 'error' ? 'alert' : 'status'}
                  >
                    {credFeedback.message}
                  </div>
                ) : null}
              </section>

              <section className="wp-settings-section" aria-label="Add world">
                <div className="wp-settings-section-head">
                  <h2>Add World</h2>
                  <span className="wp-hint">
                    Register a local server directory &amp; optional R2 keyring credentials
                  </span>
                </div>
                <form className="wp-form-grid" onSubmit={handleAddWorld}>
                  <label className="wp-field" htmlFor={`${baseId}-world-id`}>
                    <span className="wp-field-label">World ID (slug)</span>
                    <input
                      id={`${baseId}-world-id`}
                      className="wp-input"
                      type="text"
                      value={newWorldId}
                      onChange={(event) => setNewWorldId(event.target.value)}
                      placeholder="e.g. create-modded"
                      disabled={disabled || config === null || worldBusy}
                    />
                  </label>

                  <label className="wp-field" htmlFor={`${baseId}-world-display-name`}>
                    <span className="wp-field-label">World Display Name</span>
                    <input
                      id={`${baseId}-world-display-name`}
                      className="wp-input"
                      type="text"
                      value={newDisplayName}
                      onChange={(event) => setNewDisplayName(event.target.value)}
                      placeholder="e.g. Create Modded"
                      disabled={disabled || config === null || worldBusy}
                    />
                  </label>

                  <label className="wp-field wp-field--full" htmlFor={`${baseId}-server-dir`}>
                    <span className="wp-field-label">Server Directory</span>
                    <div className="wp-input-row">
                      <input
                        id={`${baseId}-server-dir`}
                        className="wp-input"
                        type="text"
                        value={newServerDir}
                        onChange={(event) => setNewServerDir(event.target.value)}
                        placeholder="/path/to/minecraft-server"
                        disabled={disabled || config === null || worldBusy}
                      />
                      <button
                        type="button"
                        className="wp-btn"
                        onClick={() => void handlePickAddServerDir()}
                        disabled={disabled || config === null || worldBusy}
                      >
                        Browse Folder
                      </button>
                    </div>
                  </label>

                  <label className="wp-field" htmlFor={`${baseId}-java-path`}>
                    <span className="wp-field-label">Java Path (optional)</span>
                    <div className="wp-input-row">
                      <input
                        id={`${baseId}-java-path`}
                        className="wp-input"
                        type="text"
                        value={newJavaPath}
                        onChange={(event) => setNewJavaPath(event.target.value)}
                        placeholder="Auto-detect java"
                        disabled={disabled || config === null || worldBusy}
                      />
                      <button
                        type="button"
                        className="wp-btn"
                        onClick={() => void handlePickJavaPath()}
                        disabled={disabled || config === null || worldBusy}
                      >
                        Browse Java
                      </button>
                    </div>
                  </label>

                  <label className="wp-field" htmlFor={`${baseId}-playit-path`}>
                    <span className="wp-field-label">playit.gg Path (optional)</span>
                    <div className="wp-input-row">
                      <input
                        id={`${baseId}-playit-path`}
                        className="wp-input"
                        type="text"
                        value={newPlayitPath}
                        onChange={(event) => setNewPlayitPath(event.target.value)}
                        placeholder="Auto-detect playit"
                        disabled={disabled || config === null || worldBusy}
                      />
                      <button
                        type="button"
                        className="wp-btn"
                        onClick={() => void handlePickPlayitPath()}
                        disabled={disabled || config === null || worldBusy}
                      >
                        Browse playit
                      </button>
                    </div>
                  </label>

                  <label className="wp-field" htmlFor={`${baseId}-heap-min`}>
                    <span className="wp-field-label">Heap Min MB (optional)</span>
                    <input
                      id={`${baseId}-heap-min`}
                      className="wp-input"
                      type="number"
                      min={128}
                      max={131072}
                      step={1}
                      value={newHeapMinMb}
                      onChange={(event) => setNewHeapMinMb(event.target.value)}
                      placeholder="e.g. 2048"
                      disabled={disabled || config === null || worldBusy}
                    />
                  </label>

                  <label className="wp-field" htmlFor={`${baseId}-heap-max`}>
                    <span className="wp-field-label">Heap Max MB (optional)</span>
                    <input
                      id={`${baseId}-heap-max`}
                      className="wp-input"
                      type="number"
                      min={256}
                      max={131072}
                      step={1}
                      value={newHeapMaxMb}
                      onChange={(event) => setNewHeapMaxMb(event.target.value)}
                      placeholder="e.g. 4096"
                      disabled={disabled || config === null || worldBusy}
                    />
                  </label>

                  <label className="wp-field" htmlFor={`${baseId}-r2-account`}>
                    <span className="wp-field-label">R2 Account ID (optional)</span>
                    <input
                      id={`${baseId}-r2-account`}
                      className="wp-input"
                      type="text"
                      value={newR2AccountId}
                      onChange={(event) => setNewR2AccountId(event.target.value)}
                      placeholder="Cloudflare account ID"
                      disabled={disabled || config === null || worldBusy}
                    />
                  </label>

                  <label className="wp-field" htmlFor={`${baseId}-r2-bucket`}>
                    <span className="wp-field-label">R2 Bucket (optional)</span>
                    <input
                      id={`${baseId}-r2-bucket`}
                      className="wp-input"
                      type="text"
                      value={newR2Bucket}
                      onChange={(event) => setNewR2Bucket(event.target.value)}
                      placeholder="worldpass-smp-bucket"
                      disabled={disabled || config === null || worldBusy}
                    />
                  </label>

                  <label className="wp-field" htmlFor={`${baseId}-new-r2-access-key`}>
                    <span className="wp-field-label">R2 Access Key ID (optional)</span>
                    <input
                      id={`${baseId}-new-r2-access-key`}
                      className="wp-input"
                      type="password"
                      autoComplete="off"
                      value={newR2AccessKeyId}
                      onChange={(event) => setNewR2AccessKeyId(event.target.value)}
                      placeholder="Stored in OS keyring"
                      disabled={disabled || config === null || worldBusy}
                    />
                  </label>

                  <label className="wp-field" htmlFor={`${baseId}-new-r2-secret-key`}>
                    <span className="wp-field-label">R2 Secret Access Key (optional)</span>
                    <input
                      id={`${baseId}-new-r2-secret-key`}
                      className="wp-input"
                      type="password"
                      autoComplete="off"
                      value={newR2SecretAccessKey}
                      onChange={(event) => setNewR2SecretAccessKey(event.target.value)}
                      placeholder="Stored in OS keyring"
                      disabled={disabled || config === null || worldBusy}
                    />
                  </label>

                  <label
                    className="wp-field wp-field--full"
                    htmlFor={`${baseId}-new-playit-secret-key`}
                  >
                    <span className="wp-field-label">
                      New World playit.gg Secret Key (optional)
                    </span>
                    <input
                      id={`${baseId}-new-playit-secret-key`}
                      className="wp-input"
                      type="password"
                      autoComplete="off"
                      value={newPlayitSecretKey}
                      onChange={(event) => setNewPlayitSecretKey(event.target.value)}
                      placeholder="Stored in OS keyring"
                      disabled={disabled || config === null || worldBusy}
                    />
                  </label>

                  <div className="wp-field wp-field--full">
                    <div className="wp-actions-row">
                      <button
                        type="submit"
                        className="wp-btn wp-btn--primary"
                        disabled={disabled || config === null || worldBusy}
                      >
                        {worldBusy ? 'Adding…' : 'Add World'}
                      </button>
                    </div>
                  </div>
                </form>

                {worldFeedback !== null ? (
                  <div
                    className={`wp-feedback wp-feedback--${worldFeedback.kind}`}
                    role={worldFeedback.kind === 'error' ? 'alert' : 'status'}
                  >
                    {worldFeedback.message}
                  </div>
                ) : null}
              </section>
            </div>
          </div>

          {/* Tab 2: .worldpass Invite Import */}
          <div
            role="tabpanel"
            aria-labelledby={`${baseId}-tab-import`}
            hidden={activeTab !== 'import'}
          >
            <div className="wp-settings-panel-inner">
              <section className="wp-settings-section" aria-label="Import .worldpass invite">
                <h2>Import .worldpass Invite</h2>
                <p className="wp-settings-section-sub">
                  Paste a <code>{INVITE_CODE_PREFIX}&lt;code&gt;</code> string or pick a{' '}
                  <code>.worldpass</code> file, enter the shared passphrase, and choose your local
                  Minecraft server folder.
                </p>

                <form className="wp-form-grid" onSubmit={handleImportInvite}>
                  <label className="wp-field wp-field--full" htmlFor={`${baseId}-import-invite`}>
                    <span className="wp-field-label">Invite Code or .worldpass File</span>
                    <div className="wp-input-row">
                      <textarea
                        id={`${baseId}-import-invite`}
                        className="wp-textarea"
                        value={importInviteValue}
                        onChange={(event) => setImportInviteValue(event.target.value)}
                        placeholder={`${INVITE_CODE_PREFIX}... or pick a .worldpass file`}
                        disabled={disabled || importBusy}
                      />
                    </div>
                    <div className="wp-actions-row">
                      <button
                        type="button"
                        className="wp-btn"
                        onClick={() => void handlePickInviteFile()}
                        disabled={disabled || importBusy}
                      >
                        Pick .worldpass File
                      </button>
                    </div>
                  </label>

                  <label className="wp-field" htmlFor={`${baseId}-import-passphrase`}>
                    <span className="wp-field-label">Invite Passphrase</span>
                    <input
                      id={`${baseId}-import-passphrase`}
                      className="wp-input"
                      type="password"
                      value={importPassphrase}
                      onChange={(event) => setImportPassphrase(event.target.value)}
                      placeholder="Enter shared passphrase"
                      disabled={disabled || importBusy}
                    />
                  </label>

                  <label className="wp-field" htmlFor={`${baseId}-import-server-dir`}>
                    <span className="wp-field-label">Destination Server Directory</span>
                    <div className="wp-input-row">
                      <input
                        id={`${baseId}-import-server-dir`}
                        className="wp-input"
                        type="text"
                        value={importServerDir}
                        onChange={(event) => setImportServerDir(event.target.value)}
                        placeholder="/path/to/minecraft-server"
                        disabled={disabled || importBusy}
                      />
                      <button
                        type="button"
                        className="wp-btn"
                        onClick={() => void handlePickImportServerDir()}
                        disabled={disabled || importBusy}
                      >
                        Browse Destination
                      </button>
                    </div>
                  </label>

                  <div className="wp-field wp-field--full">
                    <div className="wp-actions-row">
                      <button
                        type="submit"
                        className="wp-btn wp-btn--primary"
                        disabled={disabled || importBusy}
                      >
                        {importBusy ? 'Importing…' : 'Import Invite'}
                      </button>
                    </div>
                  </div>
                </form>

                {importFeedback !== null ? (
                  <div
                    className={`wp-feedback wp-feedback--${importFeedback.kind}`}
                    role={importFeedback.kind === 'error' ? 'alert' : 'status'}
                  >
                    {importFeedback.message}
                  </div>
                ) : null}
              </section>
            </div>
          </div>

          {/* Tab 3: .worldpass Invite Export */}
          <div
            role="tabpanel"
            aria-labelledby={`${baseId}-tab-export`}
            hidden={activeTab !== 'export'}
          >
            <div className="wp-settings-panel-inner">
              <section className="wp-settings-section" aria-label="Export .worldpass invite">
                <h2>Export .worldpass Invite</h2>
                <p className="wp-settings-section-sub">
                  Encrypt your world&apos;s R2 credentials and shared tunnel configuration into a
                  password-protected <code>{INVITE_CODE_PREFIX}</code> invite code or{' '}
                  <code>.worldpass</code> file.
                </p>

                <form className="wp-form-grid" onSubmit={handleExportInvite}>
                  <label className="wp-field" htmlFor={`${baseId}-export-world`}>
                    <span className="wp-field-label">World to Export</span>
                    <div className="wp-select-wrap">
                      <select
                        id={`${baseId}-export-world`}
                        className="wp-select"
                        value={effectiveExportWorldId}
                        onChange={(event) => setExportWorldSelection(event.target.value)}
                        disabled={!config || config.worlds.length === 0 || exportBusy}
                      >
                        {config && config.worlds.length > 0 ? (
                          config.worlds.map((world) => (
                            <option key={world.worldId} value={world.worldId}>
                              {world.displayName ?? world.worldId} ({world.worldId})
                            </option>
                          ))
                        ) : (
                          <option value="">No worlds available</option>
                        )}
                      </select>
                    </div>
                  </label>

                  <label className="wp-field" htmlFor={`${baseId}-export-passphrase`}>
                    <span className="wp-field-label">
                      Encryption Passphrase (min {INVITE_MIN_PASSPHRASE_LENGTH} chars)
                    </span>
                    <input
                      id={`${baseId}-export-passphrase`}
                      className="wp-input"
                      type="password"
                      value={exportPassphrase}
                      onChange={(event) => setExportPassphrase(event.target.value)}
                      placeholder={`At least ${INVITE_MIN_PASSPHRASE_LENGTH} characters`}
                      disabled={!config || config.worlds.length === 0 || exportBusy}
                    />
                    {exportPassphraseTooShort ? (
                      <span className="wp-hint wp-hint--error" role="alert">
                        Passphrase must be at least {INVITE_MIN_PASSPHRASE_LENGTH} characters.
                      </span>
                    ) : (
                      <span className="wp-hint">
                        Encrypted with AES-256-GCM + scrypt. Share the passphrase separately.
                      </span>
                    )}
                  </label>

                  <div className="wp-field wp-field--full">
                    <div className="wp-actions-row">
                      <button
                        type="submit"
                        className="wp-btn wp-btn--primary"
                        disabled={
                          !config ||
                          config.worlds.length === 0 ||
                          exportBusy ||
                          exportPassphrase.length < INVITE_MIN_PASSPHRASE_LENGTH
                        }
                      >
                        {exportBusy ? 'Generating…' : 'Generate Invite'}
                      </button>
                    </div>
                  </div>
                </form>

                {exportedInviteCode !== null ? (
                  <div className="wp-export-box">
                    <label className="wp-field" htmlFor={`${baseId}-exported-code`}>
                      <span className="wp-field-label">Generated Invite Code</span>
                      <textarea
                        id={`${baseId}-exported-code`}
                        className="wp-textarea"
                        readOnly
                        value={exportedInviteCode}
                      />
                    </label>
                    <div className="wp-actions-row">
                      <button
                        type="button"
                        className="wp-btn wp-btn--primary"
                        onClick={() => void handleCopyInviteCode()}
                      >
                        Copy Invite Code
                      </button>
                      <button type="button" className="wp-btn" onClick={handleSaveInviteFile}>
                        Save .worldpass File
                      </button>
                    </div>
                  </div>
                ) : null}

                {exportFeedback !== null ? (
                  <div
                    className={`wp-feedback wp-feedback--${exportFeedback.kind}`}
                    role={exportFeedback.kind === 'error' ? 'alert' : 'status'}
                  >
                    {exportFeedback.message}
                  </div>
                ) : null}
              </section>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
