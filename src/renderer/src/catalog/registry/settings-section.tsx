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
} from '../../../../shared';
import { SettingsView } from '../../views/SettingsView';
import '../../views/SettingsView.css';
import type { CatalogGroup, CatalogRenderContext } from '../catalog-types';
import {
  CATALOG_CONFIG,
  CATALOG_DEFAULT_WORLD,
  CATALOG_EMPTY_CONFIG,
  CATALOG_SECONDARY_WORLD,
} from '../mock-bridge';

type SettingsTabId = 'profile' | 'import' | 'export';

interface FeedbackState {
  readonly kind: 'success' | 'error';
  readonly message: string;
}

const SETTINGS_TABS: ReadonlyArray<{
  readonly id: SettingsTabId;
  readonly label: string;
  readonly summary: string;
}> = [
  {
    id: 'profile',
    label: 'Profile & Worlds',
    summary:
      'Display profile, R2 keyring status, configured worlds, credentials, and add-world form.',
  },
  {
    id: 'import',
    label: '.worldpass Invite Import',
    summary:
      'Paste an encrypted WP1. invite string or select a .worldpass file to join a friend’s world.',
  },
  {
    id: 'export',
    label: '.worldpass Invite Export',
    summary: 'Encrypt a world’s R2 credentials and tunnel settings with a shared passphrase.',
  },
];

const MOCK_GENERATED_INVITE_CODE =
  `${INVITE_CODE_PREFIX}eyJzY2hlbWFWZXJzaW9uIjoxLCJjaXBoZXIiOiJhZXMtMjU2LWdjbSIsIndvcmxkSWQiOiJzbXAtc2Vhc29uLTQiLCJtb2NrIjp0cnVlfQ`;

function cloneConfig(config: LocalConfig): LocalConfig {
  return {
    ...config,
    worlds: config.worlds.map((world) => ({
      ...world,
      ...(world.r2 !== undefined ? { r2: { ...world.r2 } } : {}),
    })),
  };
}

function SettingsFullPreview({ presetId, notify }: CatalogRenderContext): ReactElement {
  const initialConfig =
    presetId === 'no_worlds' ? cloneConfig(CATALOG_EMPTY_CONFIG) : cloneConfig(CATALOG_CONFIG);
  const [config, setConfig] = useState<LocalConfig>(initialConfig);
  const disabled = presetId === 'disabled_session_active';

  return (
    <SettingsView
      config={config}
      disabled={disabled}
      onConfigUpdated={(next) => {
        setConfig(next);
        notify('Settings configuration updated.');
      }}
      onSecretsUpdated={(worldId) => {
        notify(`Updated OS keyring secrets for "${worldId}".`);
      }}
      onNotify={notify}
    />
  );
}

function SettingsHeaderBannerPreview({ presetId }: CatalogRenderContext): ReactElement {
  const disabled = presetId === 'session_active';

  return (
    <section className="wp-settings" aria-label="Settings header and security banner preview">
      <header className="wp-settings-header">
        <h1>Settings &amp; Onboarding</h1>
        <p>
          Configure your display profile, local Minecraft worlds, and encrypted{' '}
          <code>.worldpass</code> friend invites.
        </p>
      </header>

      <div className="wp-settings-banner">
        <strong>Security Reminder:</strong> Always scope your Cloudflare R2 API token to a single
        bucket. Secrets are stored encrypted in your OS keyring.
        {disabled ? ' Destructive world changes are disabled while hosting.' : ''}
      </div>
    </section>
  );
}

function SettingsTablistPreview({ notify }: CatalogRenderContext): ReactElement {
  const baseId = useId();
  const [activeTab, setActiveTab] = useState<SettingsTabId>('profile');
  const tabRefs = useRef<Record<SettingsTabId, HTMLButtonElement | null>>({
    profile: null,
    import: null,
    export: null,
  });

  const handleTabKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const currentIndex = SETTINGS_TABS.findIndex((tab) => tab.id === activeTab);
    if (currentIndex === -1) {
      return;
    }

    let nextIndex: number | null = null;
    if (event.key === 'ArrowRight') {
      nextIndex = (currentIndex + 1) % SETTINGS_TABS.length;
    } else if (event.key === 'ArrowLeft') {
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
    notify(`Switched settings tab to "${nextTab.label}".`);
  };

  return (
    <div className="wp-settings">
      <div className="wp-settings-card">
        <div
          className="wp-settings-tablist"
          role="tablist"
          aria-label="Settings sections"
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
                aria-selected={selected}
                tabIndex={selected ? 0 : -1}
                className="wp-settings-tab"
                onClick={() => {
                  setActiveTab(tab.id);
                  notify(`Selected "${tab.label}" tab.`);
                }}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        {SETTINGS_TABS.map((tab) => (
          <div
            key={tab.id}
            role="tabpanel"
            aria-labelledby={`${baseId}-tab-${tab.id}`}
            hidden={activeTab !== tab.id}
          >
            <p className="wp-settings-section-sub">{tab.summary}</p>
          </div>
        ))}
      </div>
    </div>
  );
}

function SettingsLocalProfilePreview({ presetId, notify }: CatalogRenderContext): ReactElement {
  const inputId = useId();
  const initialName = presetId === 'validation_error' ? '   ' : CATALOG_CONFIG.displayName;
  const initialFeedback: FeedbackState | null =
    presetId === 'saved_success'
      ? { kind: 'success', message: 'Profile saved.' }
      : presetId === 'validation_error'
        ? { kind: 'error', message: 'Display name cannot be empty.' }
        : null;

  const [displayName, setDisplayName] = useState(initialName);
  const [feedback, setFeedback] = useState<FeedbackState | null>(initialFeedback);

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const trimmed = displayName.trim();
    if (trimmed.length === 0) {
      setFeedback({ kind: 'error', message: 'Display name cannot be empty.' });
      return;
    }
    setDisplayName(trimmed);
    setFeedback({ kind: 'success', message: 'Profile saved.' });
    notify(`Saved profile display name "${trimmed}".`);
  };

  return (
    <div className="wp-settings">
      <div className="wp-settings-card">
        <section className="wp-settings-section" aria-label="Local profile">
          <h2>Local Profile</h2>
          <form className="wp-form-grid" onSubmit={handleSubmit}>
            <label className="wp-field" htmlFor={inputId}>
              <span className="wp-field-label">Display Name</span>
              <input
                id={inputId}
                className="wp-input"
                type="text"
                value={displayName}
                onChange={(event) => setDisplayName(event.target.value)}
                placeholder="Your display name"
              />
            </label>

            <div className="wp-field" style={{ justifyContent: 'flex-end' }}>
              <button type="submit" className="wp-btn wp-btn--primary">
                Save Profile
              </button>
            </div>
          </form>

          {feedback !== null ? (
            <div
              className={`wp-feedback wp-feedback--${feedback.kind}`}
              role={feedback.kind === 'error' ? 'alert' : 'status'}
            >
              {feedback.message}
            </div>
          ) : null}
        </section>
      </div>
    </div>
  );
}

function SettingsKeyringR2Preview({ presetId }: CatalogRenderContext): ReactElement {
  const r2 = presetId === 'configured' ? CATALOG_DEFAULT_WORLD.r2 : undefined;

  return (
    <div className="wp-settings">
      <div className="wp-settings-card">
        <section className="wp-settings-section" aria-label="Keyring and R2 status">
          <h2>Keyring &amp; R2 Connection Status</h2>
          <div className="wp-settings-status-row" data-testid="r2-status">
            <div>
              {r2 !== undefined ? (
                <>
                  <strong>R2 Bucket:</strong> <code>{r2.bucket}</code> &middot;{' '}
                  <strong>Account:</strong> <code>{r2.accountId}</code>
                </>
              ) : (
                <span>Not configured</span>
              )}
            </div>
            <span
              className={`wp-settings-pill ${
                r2 !== undefined ? 'wp-settings-pill--ok' : 'wp-settings-pill--muted'
              }`}
            >
              {r2 !== undefined ? 'R2 Configured' : 'Not Configured'}
            </span>
          </div>
        </section>
      </div>
    </div>
  );
}

function SettingsConfiguredWorldsPreview({ presetId, notify }: CatalogRenderContext): ReactElement {
  const baseId = useId();
  const initialConfig =
    presetId === 'empty' ? cloneConfig(CATALOG_EMPTY_CONFIG) : cloneConfig(CATALOG_CONFIG);
  const initialEditWorld = presetId === 'inline_edit' ? CATALOG_DEFAULT_WORLD : null;
  const initialConfirmRemoveId =
    presetId === 'confirm_remove' ? CATALOG_SECONDARY_WORLD.worldId : null;

  const [config, setConfig] = useState<LocalConfig>(initialConfig);
  const [editingWorldId, setEditingWorldId] = useState<string | null>(
    initialEditWorld?.worldId ?? null,
  );
  const [editDisplayName, setEditDisplayName] = useState(initialEditWorld?.displayName ?? '');
  const [editServerDir, setEditServerDir] = useState(initialEditWorld?.serverDir ?? '');
  const [editJavaPath, setEditJavaPath] = useState(initialEditWorld?.javaPath ?? '');
  const [editPlayitPath, setEditPlayitPath] = useState(initialEditWorld?.playitPath ?? '');
  const [editHeapMinMb, setEditHeapMinMb] = useState(
    initialEditWorld?.heapMinMb !== undefined ? String(initialEditWorld.heapMinMb) : '',
  );
  const [editHeapMaxMb, setEditHeapMaxMb] = useState(
    initialEditWorld?.heapMaxMb !== undefined ? String(initialEditWorld.heapMaxMb) : '',
  );
  const [editR2AccountId, setEditR2AccountId] = useState(initialEditWorld?.r2?.accountId ?? '');
  const [editR2Bucket, setEditR2Bucket] = useState(initialEditWorld?.r2?.bucket ?? '');
  const [confirmRemoveWorldId, setConfirmRemoveWorldId] = useState<string | null>(
    initialConfirmRemoveId,
  );
  const [feedback, setFeedback] = useState<FeedbackState | null>(null);

  const handleSelectWorld = (worldId: string): void => {
    setConfig((prev) => ({ ...prev, activeWorldId: worldId }));
    setFeedback({ kind: 'success', message: `Switched active world to "${worldId}".` });
    notify(`Switched active world to ${worldId}.`);
  };

  const handleStartEdit = (world: LocalWorldEntry): void => {
    setConfirmRemoveWorldId(null);
    setFeedback(null);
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

  const handleSaveEdit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (editingWorldId === null) {
      return;
    }

    const existingWorld = config.worlds.find((world) => world.worldId === editingWorldId);
    if (!existingWorld) {
      setFeedback({ kind: 'error', message: 'Selected world no longer exists.' });
      setEditingWorldId(null);
      return;
    }

    const trimmedServerDir = editServerDir.trim();
    if (trimmedServerDir.length === 0) {
      setFeedback({ kind: 'error', message: 'Server folder path is required.' });
      return;
    }

    const trimmedDisplayName = editDisplayName.trim();
    const trimmedJavaPath = editJavaPath.trim();
    const trimmedPlayitPath = editPlayitPath.trim();
    const trimmedHeapMin = editHeapMinMb.trim();
    const trimmedHeapMax = editHeapMaxMb.trim();
    const trimmedAccountId = editR2AccountId.trim();
    const trimmedBucket = editR2Bucket.trim();

    let parsedHeapMin: number | undefined;
    if (trimmedHeapMin.length > 0) {
      const value = Number(trimmedHeapMin);
      if (!Number.isInteger(value) || value < 128 || value > 131072) {
        setFeedback({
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
        setFeedback({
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
      setFeedback({
        kind: 'error',
        message: 'Minimum heap (MB) must be less than or equal to maximum heap (MB).',
      });
      return;
    }

    if (trimmedAccountId.length > 0 !== trimmedBucket.length > 0) {
      setFeedback({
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

    setConfig((prev) => ({
      ...prev,
      worlds: prev.worlds.map((world) =>
        world.worldId === existingWorld.worldId ? updatedWorld : world,
      ),
    }));
    setEditingWorldId(null);
    setFeedback({ kind: 'success', message: `Updated world "${existingWorld.worldId}".` });
    notify(`Updated world "${existingWorld.worldId}".`);
  };

  const handleConfirmRemove = (worldId: string): void => {
    setConfig((prev) => {
      const remaining = prev.worlds.filter((world) => world.worldId !== worldId);
      return {
        ...prev,
        activeWorldId:
          prev.activeWorldId === worldId ? (remaining[0]?.worldId ?? null) : prev.activeWorldId,
        worlds: remaining,
      };
    });
    setConfirmRemoveWorldId(null);
    if (editingWorldId === worldId) {
      setEditingWorldId(null);
    }
    setFeedback({ kind: 'success', message: `Removed world "${worldId}".` });
    notify(`Removed world "${worldId}".`);
  };

  return (
    <div className="wp-settings">
      <div className="wp-settings-card">
        <section className="wp-settings-section" aria-label="Configured worlds">
          <h2>Configured Worlds</h2>
          {config.worlds.length > 0 ? (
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
                      <div className="wp-world-meta">
                        <span className="wp-world-name">{world.displayName ?? world.worldId}</span>
                        <span className="wp-world-detail">
                          {world.worldId} &middot; {world.serverDir}
                          {world.r2 ? ` · R2: ${world.r2.bucket}` : ''}
                        </span>
                      </div>
                      <div className="wp-world-actions">
                        {isActive ? (
                          <span className="wp-settings-pill wp-settings-pill--ok">Active</span>
                        ) : (
                          <button
                            type="button"
                            className="wp-btn"
                            onClick={() => handleSelectWorld(world.worldId)}
                          >
                            Select World
                          </button>
                        )}
                        <button
                          type="button"
                          className="wp-btn"
                          onClick={() => handleStartEdit(world)}
                        >
                          Edit
                        </button>
                        {isConfirmingRemove ? (
                          <>
                            <button
                              type="button"
                              className="wp-btn wp-btn--danger"
                              onClick={() => handleConfirmRemove(world.worldId)}
                            >
                              Confirm Remove
                            </button>
                            <button
                              type="button"
                              className="wp-btn"
                              onClick={() => setConfirmRemoveWorldId(null)}
                            >
                              Cancel
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            className="wp-btn wp-btn--danger"
                            onClick={() => {
                              setEditingWorldId(null);
                              setFeedback(null);
                              setConfirmRemoveWorldId(world.worldId);
                            }}
                          >
                            Remove
                          </button>
                        )}
                      </div>
                    </div>

                    {isEditing ? (
                      <form
                        className="wp-form-grid wp-world-edit-form"
                        aria-label={`Edit world ${world.worldId}`}
                        onSubmit={handleSaveEdit}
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
                            />
                            <button
                              type="button"
                              className="wp-btn"
                              onClick={() => {
                                setEditServerDir('/Users/alex/minecraft/selected-world');
                                notify('Selected Minecraft server directory.');
                              }}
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
                            />
                            <button
                              type="button"
                              className="wp-btn"
                              onClick={() => {
                                setEditJavaPath(
                                  '/Library/Java/JavaVirtualMachines/temurin-21.jdk/Contents/Home/bin/java',
                                );
                                notify('Selected Java binary.');
                              }}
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
                            />
                            <button
                              type="button"
                              className="wp-btn"
                              onClick={() => {
                                setEditPlayitPath('/usr/local/bin/playit');
                                notify('Selected playit.gg binary.');
                              }}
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
                          />
                        </label>

                        <div className="wp-field wp-field--full">
                          <div className="wp-actions-row">
                            <button type="submit" className="wp-btn wp-btn--primary">
                              Save Changes
                            </button>
                            <button
                              type="button"
                              className="wp-btn"
                              onClick={() => setEditingWorldId(null)}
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
            <p className="wp-settings-section-sub">
              No worlds configured yet. Add a world below or import a <code>.worldpass</code>{' '}
              invite.
            </p>
          )}

          {feedback !== null ? (
            <div
              className={`wp-feedback wp-feedback--${feedback.kind}`}
              role={feedback.kind === 'error' ? 'alert' : 'status'}
            >
              {feedback.message}
            </div>
          ) : null}
        </section>
      </div>
    </div>
  );
}

function SettingsCredentialsFormPreview({ notify }: CatalogRenderContext): ReactElement {
  const baseId = useId();
  const [worldId, setWorldId] = useState<string>(CATALOG_DEFAULT_WORLD.worldId);
  const [accessKeyId, setAccessKeyId] = useState('');
  const [secretAccessKey, setSecretAccessKey] = useState('');
  const [playitSecretKey, setPlayitSecretKey] = useState('');
  const [feedback, setFeedback] = useState<FeedbackState | null>(null);

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (accessKeyId.trim().length === 0 || secretAccessKey.trim().length === 0) {
      setFeedback({
        kind: 'error',
        message: 'Both R2 Access Key ID and R2 Secret Access Key are required.',
      });
      return;
    }

    setAccessKeyId('');
    setSecretAccessKey('');
    setPlayitSecretKey('');
    setFeedback({
      kind: 'success',
      message: `Saved credentials for "${worldId}" to OS keyring.`,
    });
    notify(`Saved credentials for "${worldId}".`);
  };

  return (
    <div className="wp-settings">
      <div className="wp-settings-card">
        <section className="wp-settings-section" aria-label="Configure or update credentials">
          <h2>Configure / Update Credentials</h2>
          <p className="wp-settings-section-sub">
            Store or rotate Cloudflare R2 API credentials and your playit.gg secret key in the OS
            keyring. Secrets are never saved in plaintext config files.
          </p>

          <form className="wp-form-grid" onSubmit={handleSubmit}>
            <label className="wp-field" htmlFor={`${baseId}-cred-world`}>
              <span className="wp-field-label">Target World</span>
              <select
                id={`${baseId}-cred-world`}
                className="wp-select"
                value={worldId}
                onChange={(event) => setWorldId(event.target.value)}
              >
                {CATALOG_CONFIG.worlds.map((world) => (
                  <option key={world.worldId} value={world.worldId}>
                    {world.displayName ?? world.worldId} ({world.worldId})
                  </option>
                ))}
              </select>
            </label>

            <label className="wp-field" htmlFor={`${baseId}-cred-access-key`}>
              <span className="wp-field-label">R2 Access Key ID</span>
              <input
                id={`${baseId}-cred-access-key`}
                className="wp-input"
                type="password"
                autoComplete="off"
                value={accessKeyId}
                onChange={(event) => setAccessKeyId(event.target.value)}
                placeholder="Enter R2 Access Key ID"
              />
            </label>

            <label className="wp-field" htmlFor={`${baseId}-cred-secret-key`}>
              <span className="wp-field-label">R2 Secret Access Key</span>
              <input
                id={`${baseId}-cred-secret-key`}
                className="wp-input"
                type="password"
                autoComplete="off"
                value={secretAccessKey}
                onChange={(event) => setSecretAccessKey(event.target.value)}
                placeholder="Enter R2 Secret Access Key"
              />
            </label>

            <label className="wp-field" htmlFor={`${baseId}-cred-playit-key`}>
              <span className="wp-field-label">playit.gg Secret Key (optional)</span>
              <input
                id={`${baseId}-cred-playit-key`}
                className="wp-input"
                type="password"
                autoComplete="off"
                value={playitSecretKey}
                onChange={(event) => setPlayitSecretKey(event.target.value)}
                placeholder="Enter playit.gg Secret Key"
              />
            </label>

            <div className="wp-field wp-field--full">
              <div className="wp-actions-row">
                <button type="submit" className="wp-btn wp-btn--primary">
                  Save Credentials
                </button>
              </div>
            </div>
          </form>

          {feedback !== null ? (
            <div
              className={`wp-feedback wp-feedback--${feedback.kind}`}
              role={feedback.kind === 'error' ? 'alert' : 'status'}
            >
              {feedback.message}
            </div>
          ) : null}
        </section>
      </div>
    </div>
  );
}

function SettingsAddWorldFormPreview({ notify }: CatalogRenderContext): ReactElement {
  const baseId = useId();
  const [worldId, setWorldId] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [serverDir, setServerDir] = useState('');
  const [javaPath, setJavaPath] = useState('');
  const [playitPath, setPlayitPath] = useState('');
  const [heapMinMb, setHeapMinMb] = useState('');
  const [heapMaxMb, setHeapMaxMb] = useState('');
  const [r2AccountId, setR2AccountId] = useState('');
  const [r2Bucket, setR2Bucket] = useState('');
  const [r2AccessKeyId, setR2AccessKeyId] = useState('');
  const [r2SecretAccessKey, setR2SecretAccessKey] = useState('');
  const [playitSecretKey, setPlayitSecretKey] = useState('');
  const [feedback, setFeedback] = useState<FeedbackState | null>(null);

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const trimmedWorldId = worldId.trim();
    const trimmedServerDir = serverDir.trim();

    if (!isValidWorldId(trimmedWorldId)) {
      setFeedback({
        kind: 'error',
        message: 'World ID must be lowercase letters, numbers, or hyphens (e.g. survival-smp).',
      });
      return;
    }

    if (trimmedServerDir.length === 0) {
      setFeedback({ kind: 'error', message: 'Server folder path is required.' });
      return;
    }

    setFeedback({ kind: 'success', message: `Added world "${trimmedWorldId}".` });
    notify(`Added world "${trimmedWorldId}".`);
  };

  return (
    <div className="wp-settings">
      <div className="wp-settings-card">
        <section className="wp-settings-section" aria-label="Add world">
          <h2>Add World</h2>
          <form className="wp-form-grid" onSubmit={handleSubmit}>
            <label className="wp-field" htmlFor={`${baseId}-world-id`}>
              <span className="wp-field-label">World ID (slug)</span>
              <input
                id={`${baseId}-world-id`}
                className="wp-input"
                type="text"
                value={worldId}
                onChange={(event) => setWorldId(event.target.value)}
                placeholder="e.g. create-modded"
              />
            </label>

            <label className="wp-field" htmlFor={`${baseId}-world-display-name`}>
              <span className="wp-field-label">World Display Name</span>
              <input
                id={`${baseId}-world-display-name`}
                className="wp-input"
                type="text"
                value={displayName}
                onChange={(event) => setDisplayName(event.target.value)}
                placeholder="e.g. Create Modded"
              />
            </label>

            <label className="wp-field wp-field--full" htmlFor={`${baseId}-server-dir`}>
              <span className="wp-field-label">Server Directory</span>
              <div className="wp-input-row">
                <input
                  id={`${baseId}-server-dir`}
                  className="wp-input"
                  type="text"
                  value={serverDir}
                  onChange={(event) => setServerDir(event.target.value)}
                  placeholder="/path/to/minecraft-server"
                />
                <button
                  type="button"
                  className="wp-btn"
                  onClick={() => {
                    setServerDir('/Users/alex/minecraft/create-modded');
                    notify('Selected server folder.');
                  }}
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
                  value={javaPath}
                  onChange={(event) => setJavaPath(event.target.value)}
                  placeholder="Auto-detect java"
                />
                <button
                  type="button"
                  className="wp-btn"
                  onClick={() => {
                    setJavaPath(
                      '/Library/Java/JavaVirtualMachines/temurin-21.jdk/Contents/Home/bin/java',
                    );
                    notify('Selected Java binary.');
                  }}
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
                  value={playitPath}
                  onChange={(event) => setPlayitPath(event.target.value)}
                  placeholder="Auto-detect playit"
                />
                <button
                  type="button"
                  className="wp-btn"
                  onClick={() => {
                    setPlayitPath('/usr/local/bin/playit');
                    notify('Selected playit.gg binary.');
                  }}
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
                value={heapMinMb}
                onChange={(event) => setHeapMinMb(event.target.value)}
                placeholder="e.g. 2048"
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
                value={heapMaxMb}
                onChange={(event) => setHeapMaxMb(event.target.value)}
                placeholder="e.g. 4096"
              />
            </label>

            <label className="wp-field" htmlFor={`${baseId}-r2-account`}>
              <span className="wp-field-label">R2 Account ID (optional)</span>
              <input
                id={`${baseId}-r2-account`}
                className="wp-input"
                type="text"
                value={r2AccountId}
                onChange={(event) => setR2AccountId(event.target.value)}
                placeholder="Cloudflare account ID"
              />
            </label>

            <label className="wp-field" htmlFor={`${baseId}-r2-bucket`}>
              <span className="wp-field-label">R2 Bucket (optional)</span>
              <input
                id={`${baseId}-r2-bucket`}
                className="wp-input"
                type="text"
                value={r2Bucket}
                onChange={(event) => setR2Bucket(event.target.value)}
                placeholder="worldpass-smp-bucket"
              />
            </label>

            <label className="wp-field" htmlFor={`${baseId}-new-r2-access-key`}>
              <span className="wp-field-label">R2 Access Key ID (optional)</span>
              <input
                id={`${baseId}-new-r2-access-key`}
                className="wp-input"
                type="password"
                autoComplete="off"
                value={r2AccessKeyId}
                onChange={(event) => setR2AccessKeyId(event.target.value)}
                placeholder="Stored in OS keyring"
              />
            </label>

            <label className="wp-field" htmlFor={`${baseId}-new-r2-secret-key`}>
              <span className="wp-field-label">R2 Secret Access Key (optional)</span>
              <input
                id={`${baseId}-new-r2-secret-key`}
                className="wp-input"
                type="password"
                autoComplete="off"
                value={r2SecretAccessKey}
                onChange={(event) => setR2SecretAccessKey(event.target.value)}
                placeholder="Stored in OS keyring"
              />
            </label>

            <label className="wp-field wp-field--full" htmlFor={`${baseId}-new-playit-secret-key`}>
              <span className="wp-field-label">New World playit.gg Secret Key (optional)</span>
              <input
                id={`${baseId}-new-playit-secret-key`}
                className="wp-input"
                type="password"
                autoComplete="off"
                value={playitSecretKey}
                onChange={(event) => setPlayitSecretKey(event.target.value)}
                placeholder="Stored in OS keyring"
              />
            </label>

            <div className="wp-field wp-field--full">
              <div className="wp-actions-row">
                <button type="submit" className="wp-btn wp-btn--primary">
                  Add World
                </button>
              </div>
            </div>
          </form>

          {feedback !== null ? (
            <div
              className={`wp-feedback wp-feedback--${feedback.kind}`}
              role={feedback.kind === 'error' ? 'alert' : 'status'}
            >
              {feedback.message}
            </div>
          ) : null}
        </section>
      </div>
    </div>
  );
}

function SettingsInviteImportPreview({ notify }: CatalogRenderContext): ReactElement {
  const baseId = useId();
  const [inviteValue, setInviteValue] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [serverDir, setServerDir] = useState('');
  const [feedback, setFeedback] = useState<FeedbackState | null>(null);

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (inviteValue.trim().length === 0) {
      setFeedback({
        kind: 'error',
        message: `Paste a ${INVITE_CODE_PREFIX}<code> invite string or pick a .worldpass file.`,
      });
      return;
    }
    if (passphrase.length === 0) {
      setFeedback({ kind: 'error', message: 'Passphrase is required.' });
      return;
    }
    if (serverDir.trim().length === 0) {
      setFeedback({ kind: 'error', message: 'Local server folder is required.' });
      return;
    }

    setFeedback({ kind: 'success', message: 'Imported world "Imported Realm" successfully.' });
    notify('Imported world "Imported Realm".');
  };

  return (
    <div className="wp-settings">
      <div className="wp-settings-card">
        <section className="wp-settings-section" aria-label="Import .worldpass invite">
          <h2>Import .worldpass Invite</h2>
          <p className="wp-settings-section-sub">
            Paste a <code>{INVITE_CODE_PREFIX}&lt;code&gt;</code> string or pick a{' '}
            <code>.worldpass</code> file, enter the shared passphrase, and choose your local
            Minecraft server folder.
          </p>

          <form className="wp-form-grid" onSubmit={handleSubmit}>
            <label className="wp-field wp-field--full" htmlFor={`${baseId}-import-invite`}>
              <span className="wp-field-label">Invite Code or .worldpass File</span>
              <div className="wp-input-row">
                <textarea
                  id={`${baseId}-import-invite`}
                  className="wp-textarea"
                  value={inviteValue}
                  onChange={(event) => setInviteValue(event.target.value)}
                  placeholder={`${INVITE_CODE_PREFIX}... or pick a .worldpass file`}
                />
              </div>
              <div className="wp-actions-row">
                <button
                  type="button"
                  className="wp-btn"
                  onClick={() => {
                    setInviteValue('/Users/alex/Downloads/smp-season-4.worldpass');
                    notify('Picked .worldpass invite file.');
                  }}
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
                value={passphrase}
                onChange={(event) => setPassphrase(event.target.value)}
                placeholder="Enter shared passphrase"
              />
            </label>

            <label className="wp-field" htmlFor={`${baseId}-import-server-dir`}>
              <span className="wp-field-label">Destination Server Directory</span>
              <div className="wp-input-row">
                <input
                  id={`${baseId}-import-server-dir`}
                  className="wp-input"
                  type="text"
                  value={serverDir}
                  onChange={(event) => setServerDir(event.target.value)}
                  placeholder="/path/to/minecraft-server"
                />
                <button
                  type="button"
                  className="wp-btn"
                  onClick={() => {
                    setServerDir('/Users/alex/minecraft/imported-realm');
                    notify('Selected destination directory.');
                  }}
                >
                  Browse Destination
                </button>
              </div>
            </label>

            <div className="wp-field wp-field--full">
              <div className="wp-actions-row">
                <button type="submit" className="wp-btn wp-btn--primary">
                  Import Invite
                </button>
              </div>
            </div>
          </form>

          {feedback !== null ? (
            <div
              className={`wp-feedback wp-feedback--${feedback.kind}`}
              role={feedback.kind === 'error' ? 'alert' : 'status'}
            >
              {feedback.message}
            </div>
          ) : null}
        </section>
      </div>
    </div>
  );
}

function SettingsInviteExportPreview({ presetId, notify }: CatalogRenderContext): ReactElement {
  const baseId = useId();
  const initialPassphrase =
    presetId === 'generated_code'
      ? 'correct-horse-battery'
      : presetId === 'short_passphrase_error'
        ? 'short'
        : '';
  const initialCode = presetId === 'generated_code' ? MOCK_GENERATED_INVITE_CODE : null;
  const initialFeedback: FeedbackState | null =
    presetId === 'generated_code'
      ? {
          kind: 'success',
          message: `Encrypted invite generated for "${CATALOG_DEFAULT_WORLD.worldId}".`,
        }
      : presetId === 'short_passphrase_error'
        ? {
            kind: 'error',
            message: `Passphrase must be at least ${INVITE_MIN_PASSPHRASE_LENGTH} characters.`,
          }
        : null;

  const [worldId, setWorldId] = useState<string>(CATALOG_DEFAULT_WORLD.worldId);
  const [passphrase, setPassphrase] = useState(initialPassphrase);
  const [exportedCode, setExportedCode] = useState<string | null>(initialCode);
  const [feedback, setFeedback] = useState<FeedbackState | null>(initialFeedback);

  const passphraseTooShort =
    passphrase.length > 0 && passphrase.length < INVITE_MIN_PASSPHRASE_LENGTH;

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (passphrase.length < INVITE_MIN_PASSPHRASE_LENGTH) {
      setFeedback({
        kind: 'error',
        message: `Passphrase must be at least ${INVITE_MIN_PASSPHRASE_LENGTH} characters.`,
      });
      return;
    }

    setExportedCode(MOCK_GENERATED_INVITE_CODE);
    setFeedback({
      kind: 'success',
      message: `Encrypted invite generated for "${worldId}".`,
    });
    notify(`Encrypted invite generated for "${worldId}".`);
  };

  return (
    <div className="wp-settings">
      <div className="wp-settings-card">
        <section className="wp-settings-section" aria-label="Export .worldpass invite">
          <h2>Export .worldpass Invite</h2>
          <p className="wp-settings-section-sub">
            Encrypt your world&apos;s R2 credentials and shared tunnel configuration into a
            password-protected <code>{INVITE_CODE_PREFIX}</code> invite code or{' '}
            <code>.worldpass</code> file.
          </p>

          <form className="wp-form-grid" onSubmit={handleSubmit}>
            <label className="wp-field" htmlFor={`${baseId}-export-world`}>
              <span className="wp-field-label">World to Export</span>
              <select
                id={`${baseId}-export-world`}
                className="wp-select"
                value={worldId}
                onChange={(event) => setWorldId(event.target.value)}
              >
                {CATALOG_CONFIG.worlds.map((world) => (
                  <option key={world.worldId} value={world.worldId}>
                    {world.displayName ?? world.worldId} ({world.worldId})
                  </option>
                ))}
              </select>
            </label>

            <label className="wp-field" htmlFor={`${baseId}-export-passphrase`}>
              <span className="wp-field-label">
                Encryption Passphrase (min {INVITE_MIN_PASSPHRASE_LENGTH} chars)
              </span>
              <input
                id={`${baseId}-export-passphrase`}
                className="wp-input"
                type="password"
                value={passphrase}
                onChange={(event) => setPassphrase(event.target.value)}
                placeholder={`At least ${INVITE_MIN_PASSPHRASE_LENGTH} characters`}
              />
              {passphraseTooShort ? (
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
                  disabled={passphrase.length < INVITE_MIN_PASSPHRASE_LENGTH}
                >
                  Generate Invite
                </button>
              </div>
            </div>
          </form>

          {exportedCode !== null ? (
            <div className="wp-export-box">
              <label className="wp-field" htmlFor={`${baseId}-exported-code`}>
                <span className="wp-field-label">Generated Invite Code</span>
                <textarea
                  id={`${baseId}-exported-code`}
                  className="wp-textarea"
                  readOnly
                  value={exportedCode}
                />
              </label>
              <div className="wp-actions-row">
                <button
                  type="button"
                  className="wp-btn wp-btn--primary"
                  onClick={() => {
                    setFeedback({ kind: 'success', message: 'Invite code copied to clipboard.' });
                    notify('Invite code copied to clipboard.');
                  }}
                >
                  Copy Invite Code
                </button>
                <button
                  type="button"
                  className="wp-btn"
                  onClick={() => {
                    setFeedback({ kind: 'success', message: `Saved ${worldId}.worldpass.` });
                    notify(`Saved ${worldId}.worldpass.`);
                  }}
                >
                  Save .worldpass File
                </button>
              </div>
            </div>
          ) : null}

          {feedback !== null ? (
            <div
              className={`wp-feedback wp-feedback--${feedback.kind}`}
              role={feedback.kind === 'error' ? 'alert' : 'status'}
            >
              {feedback.message}
            </div>
          ) : null}
        </section>
      </div>
    </div>
  );
}

export const settingsCatalogGroup: CatalogGroup = {
  id: 'settings',
  title: 'Page: Settings & Onboarding',
  description:
    'SettingsView full-page states and isolated sub-sections covering profile, R2 keyring, worlds CRUD, and encrypted .worldpass invite import/export.',
  items: [
    {
      id: 'settings-full',
      title: 'Full SettingsView',
      kind: 'page',
      description:
        'Complete SettingsView wrapped in stateful local config so edits, world selection, and invite actions update live.',
      sourceFile: 'src/renderer/src/views/SettingsView.tsx',
      defaultPresetId: 'populated',
      presets: [
        {
          id: 'populated',
          label: 'Populated (2 worlds, R2 configured)',
          description: 'Default CATALOG_CONFIG with two configured worlds and R2 bucket info.',
        },
        {
          id: 'no_worlds',
          label: 'No Worlds Configured',
          description: 'CATALOG_EMPTY_CONFIG showing onboarding empty state.',
        },
        {
          id: 'disabled_session_active',
          label: 'Disabled (Session Active)',
          description: 'Settings controls locked while Minecraft server hosting is active.',
        },
      ],
      render: (ctx) => <SettingsFullPreview key={ctx.presetId} {...ctx} />,
    },
    {
      id: 'settings-header-banner',
      title: 'Settings Header & Security Reminder Banner',
      kind: 'section',
      description: 'Page header paired with the single-bucket R2 security reminder banner.',
      sourceFile: 'src/renderer/src/views/SettingsView.tsx',
      defaultPresetId: 'default',
      presets: [
        { id: 'default', label: 'Default' },
        {
          id: 'session_active',
          label: 'Session Active Warning',
          description:
            'Includes the notice that destructive world changes are disabled while hosting.',
        },
      ],
      render: (ctx) => <SettingsHeaderBannerPreview {...ctx} />,
    },
    {
      id: 'settings-tablist',
      title: 'Settings Tablist',
      kind: 'section',
      description:
        'Accessible ARIA tablist with arrow/Home/End keyboard navigation across Profile & Worlds, Invite Import, and Invite Export.',
      sourceFile: 'src/renderer/src/views/SettingsView.tsx',
      render: (ctx) => <SettingsTablistPreview {...ctx} />,
    },
    {
      id: 'settings-local-profile',
      title: 'Local Profile Form & Feedback',
      kind: 'section',
      description: 'Display name form with success and validation error feedback banners.',
      sourceFile: 'src/renderer/src/views/SettingsView.tsx',
      defaultPresetId: 'default',
      presets: [
        { id: 'default', label: 'Default' },
        { id: 'saved_success', label: 'Saved Success' },
        { id: 'validation_error', label: 'Validation Error' },
      ],
      render: (ctx) => <SettingsLocalProfilePreview key={ctx.presetId} {...ctx} />,
    },
    {
      id: 'settings-keyring-r2',
      title: 'Keyring & R2 Connection Status',
      kind: 'section',
      description:
        'Status row showing active world Cloudflare R2 bucket/account or unconfigured pill.',
      sourceFile: 'src/renderer/src/views/SettingsView.tsx',
      defaultPresetId: 'configured',
      presets: [
        { id: 'configured', label: 'Configured' },
        { id: 'not_configured', label: 'Not Configured' },
      ],
      render: (ctx) => <SettingsKeyringR2Preview {...ctx} />,
    },
    {
      id: 'settings-configured-worlds',
      title: 'Configured Worlds List',
      kind: 'section',
      description:
        'World list supporting active world selection, inline edit form, remove confirmation, and empty onboarding state.',
      sourceFile: 'src/renderer/src/views/SettingsView.tsx',
      defaultPresetId: 'default',
      presets: [
        { id: 'default', label: 'Default' },
        { id: 'inline_edit', label: 'Inline Edit Open' },
        { id: 'confirm_remove', label: 'Confirm Remove Open' },
        { id: 'empty', label: 'Empty State' },
      ],
      render: (ctx) => <SettingsConfiguredWorldsPreview key={ctx.presetId} {...ctx} />,
    },
    {
      id: 'settings-credentials-form',
      title: 'Configure / Update Credentials Form',
      kind: 'section',
      description:
        'OS keyring credential rotation form for Cloudflare R2 keys and playit.gg secret.',
      sourceFile: 'src/renderer/src/views/SettingsView.tsx',
      render: (ctx) => <SettingsCredentialsFormPreview {...ctx} />,
    },
    {
      id: 'settings-add-world-form',
      title: 'Add World Form',
      kind: 'section',
      description:
        'Full world creation form including directory/binary pickers, JVM heap bounds, and optional R2 secrets.',
      sourceFile: 'src/renderer/src/views/SettingsView.tsx',
      render: (ctx) => <SettingsAddWorldFormPreview {...ctx} />,
    },
    {
      id: 'settings-invite-import',
      title: '.worldpass Invite Import Form',
      kind: 'section',
      description:
        'Import encrypted WP1. invite strings or .worldpass files with passphrase and local folder picker.',
      sourceFile: 'src/renderer/src/views/SettingsView.tsx',
      render: (ctx) => <SettingsInviteImportPreview {...ctx} />,
    },
    {
      id: 'settings-invite-export',
      title: '.worldpass Invite Export Form & Generated Code Box',
      kind: 'section',
      description:
        'Export form with passphrase length validation and copy/save generated invite code box.',
      sourceFile: 'src/renderer/src/views/SettingsView.tsx',
      defaultPresetId: 'default',
      presets: [
        { id: 'default', label: 'Default' },
        { id: 'generated_code', label: 'Generated Code Box' },
        { id: 'short_passphrase_error', label: 'Short Passphrase Error' },
      ],
      render: (ctx) => <SettingsInviteExportPreview key={ctx.presetId} {...ctx} />,
    },
  ],
};
