/// <reference types="vite/client" />
import { useId, useState, type FormEvent, type ReactElement } from 'react';
import {
  INVITE_CODE_PREFIX,
  INVITE_MIN_PASSPHRASE_LENGTH,
  isValidWorldId,
  type LocalConfig,
  type LocalWorldEntry,
} from '../../../../shared';
import { SettingsView, WorldSpecsGrid, WorldThumbIcon } from '../../views/SettingsView';
import '../../views/SettingsView.css';
import type { CatalogGroup, CatalogRenderContext } from '../catalog-types';
import {
  CATALOG_CONFIG,
  CATALOG_DEFAULT_WORLD,
  CATALOG_EMPTY_CONFIG,
  CATALOG_SECONDARY_WORLD,
} from '../mock-bridge';

interface FeedbackState {
  readonly kind: 'success' | 'error';
  readonly message: string;
}

const MOCK_GENERATED_INVITE_CODE = `${INVITE_CODE_PREFIX}eyJzY2hlbWFWZXJzaW9uIjoxLCJjaXBoZXIiOiJhZXMtMjU2LWdjbSIsIndvcmxkSWQiOiJzbXAtc2Vhc29uLTQiLCJtb2NrIjp0cnVlfQ`;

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

function SettingsProfileWorldsPreview({ presetId, notify }: CatalogRenderContext): ReactElement {
  const baseId = useId();
  const initialConfig =
    presetId === 'empty' ? cloneConfig(CATALOG_EMPTY_CONFIG) : cloneConfig(CATALOG_CONFIG);
  const initialEditWorld = presetId === 'inline_edit' ? CATALOG_DEFAULT_WORLD : null;
  const initialConfirmRemoveId =
    presetId === 'confirm_remove' ? CATALOG_SECONDARY_WORLD.worldId : null;

  const [config, setConfig] = useState<LocalConfig>(initialConfig);
  const [displayName, setDisplayName] = useState(initialConfig.displayName);
  const [profileFeedback, setProfileFeedback] = useState<FeedbackState | null>(null);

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
  const [worldFeedback, setWorldFeedback] = useState<FeedbackState | null>(null);

  const activeWorld = config.worlds.find((world) => world.worldId === config.activeWorldId) ?? null;

  const handleSaveProfile = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const trimmed = displayName.trim();
    if (trimmed.length === 0) {
      setProfileFeedback({ kind: 'error', message: 'Display name cannot be empty.' });
      return;
    }

    setDisplayName(trimmed);
    setConfig((prev) => ({ ...prev, displayName: trimmed }));
    setProfileFeedback({ kind: 'success', message: 'Profile saved.' });
    notify(`Saved profile display name "${trimmed}".`);
  };

  const handleSelectWorld = (worldId: string): void => {
    setConfig((prev) => ({ ...prev, activeWorldId: worldId }));
    setWorldFeedback({ kind: 'success', message: `Switched active world to "${worldId}".` });
    notify(`Switched active world to ${worldId}.`);
  };

  const handleStartEdit = (world: LocalWorldEntry): void => {
    setConfirmRemoveWorldId(null);
    setWorldFeedback(null);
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
      setWorldFeedback({ kind: 'error', message: 'Selected world no longer exists.' });
      setEditingWorldId(null);
      return;
    }

    const trimmedServerDir = editServerDir.trim();
    if (trimmedServerDir.length === 0) {
      setWorldFeedback({ kind: 'error', message: 'Server folder path is required.' });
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
    setWorldFeedback({ kind: 'success', message: `Updated world "${existingWorld.worldId}".` });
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
    setWorldFeedback({ kind: 'success', message: `Removed world "${worldId}".` });
    notify(`Removed world "${worldId}".`);
  };

  return (
    <section className="wp-settings" aria-label="Profile, R2 status, and configured worlds">
      <header className="wp-settings-header">
        <div>
          <h1>Settings &amp; Onboarding</h1>
          <p>
            Configure your display profile, local Minecraft worlds, and encrypted{' '}
            <code>.worldpass</code> friend invites.
          </p>
        </div>
        <span className="wp-settings-pill wp-settings-pill--sky">OS Keyring Protected</span>
      </header>

      <div className="wp-settings-workbench">
        <aside className="wp-settings-rail" aria-label="Settings categories">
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

          <div className="wp-settings-banner">
            <strong>Security Reminder:</strong> Always scope your Cloudflare R2 API token to a
            single bucket. Secrets are stored encrypted in your OS keyring.
          </div>
        </aside>

        <div className="wp-settings-stage">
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
                    value={displayName}
                    onChange={(event) => setDisplayName(event.target.value)}
                    placeholder="Your display name"
                  />
                </label>

                <div className="wp-field wp-field--end">
                  <div className="wp-actions-row">
                    <button type="submit" className="wp-btn wp-btn--primary">
                      Save Profile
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
                  {config.worlds.length} {config.worlds.length === 1 ? 'World' : 'Worlds'}
                </span>
              </div>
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
                              <span className="wp-settings-pill wp-settings-pill--ok">Active</span>
                            ) : (
                              <button
                                type="button"
                                className="wp-btn wp-btn--compact"
                                onClick={() => handleSelectWorld(world.worldId)}
                              >
                                Select World
                              </button>
                            )}
                            <button
                              type="button"
                              className="wp-btn wp-btn--compact"
                              onClick={() => handleStartEdit(world)}
                            >
                              Edit
                            </button>
                            {isConfirmingRemove ? (
                              <>
                                <button
                                  type="button"
                                  className="wp-btn wp-btn--danger-solid wp-btn--compact"
                                  onClick={() => handleConfirmRemove(world.worldId)}
                                >
                                  Confirm Remove
                                </button>
                                <button
                                  type="button"
                                  className="wp-btn wp-btn--compact"
                                  onClick={() => setConfirmRemoveWorldId(null)}
                                >
                                  Cancel
                                </button>
                              </>
                            ) : (
                              <button
                                type="button"
                                className="wp-btn wp-btn--danger wp-btn--compact"
                                onClick={() => {
                                  setEditingWorldId(null);
                                  setWorldFeedback(null);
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
                <p className="wp-worlds-empty">
                  No worlds configured yet. Add a world below or import a <code>.worldpass</code>{' '}
                  invite.
                </p>
              )}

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
      </div>
    </section>
  );
}

function SettingsCredentialsAddPreview({ notify }: CatalogRenderContext): ReactElement {
  const baseId = useId();
  const [worlds, setWorlds] = useState<readonly LocalWorldEntry[]>(
    () => cloneConfig(CATALOG_CONFIG).worlds,
  );

  // Credentials form state
  const [credWorldId, setCredWorldId] = useState<string>(CATALOG_DEFAULT_WORLD.worldId);
  const [accessKeyId, setAccessKeyId] = useState('');
  const [secretAccessKey, setSecretAccessKey] = useState('');
  const [playitSecretKey, setPlayitSecretKey] = useState('');
  const [credFeedback, setCredFeedback] = useState<FeedbackState | null>(null);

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
  const [addFeedback, setAddFeedback] = useState<FeedbackState | null>(null);

  const handleSaveCredentials = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (credWorldId.trim().length === 0) {
      setCredFeedback({ kind: 'error', message: 'Select a world to configure credentials.' });
      return;
    }
    if (accessKeyId.trim().length === 0 || secretAccessKey.trim().length === 0) {
      setCredFeedback({
        kind: 'error',
        message: 'Both R2 Access Key ID and R2 Secret Access Key are required.',
      });
      return;
    }

    setAccessKeyId('');
    setSecretAccessKey('');
    setPlayitSecretKey('');
    setCredFeedback({
      kind: 'success',
      message: `Saved credentials for "${credWorldId}" to OS keyring.`,
    });
    notify(`Saved credentials for "${credWorldId}".`);
  };

  const handleAddWorld = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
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
      setAddFeedback({
        kind: 'error',
        message: 'World ID must be lowercase letters, numbers, or hyphens (e.g. survival-smp).',
      });
      return;
    }

    if (worlds.some((world) => world.worldId === trimmedWorldId)) {
      setAddFeedback({
        kind: 'error',
        message: `World "${trimmedWorldId}" already exists in your configuration.`,
      });
      return;
    }

    if (trimmedServerDir.length === 0) {
      setAddFeedback({ kind: 'error', message: 'Server folder path is required.' });
      return;
    }

    let parsedHeapMin: number | undefined;
    if (trimmedHeapMin.length > 0) {
      const value = Number(trimmedHeapMin);
      if (!Number.isInteger(value) || value < 128 || value > 131072) {
        setAddFeedback({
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
        setAddFeedback({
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
      setAddFeedback({
        kind: 'error',
        message: 'Minimum heap (MB) must be less than or equal to maximum heap (MB).',
      });
      return;
    }

    if (trimmedAccountId.length > 0 !== trimmedBucket.length > 0) {
      setAddFeedback({
        kind: 'error',
        message: 'Provide both R2 Account ID and R2 Bucket Name, or leave both blank.',
      });
      return;
    }

    if (trimmedAccessKeyId.length > 0 !== trimmedSecretAccessKey.length > 0) {
      setAddFeedback({
        kind: 'error',
        message: 'Provide both R2 Access Key ID and R2 Secret Access Key, or leave both blank.',
      });
      return;
    }

    const hasR2Secrets = trimmedAccessKeyId.length > 0 && trimmedSecretAccessKey.length > 0;
    if (trimmedPlayitSecretKey.length > 0 && !hasR2Secrets) {
      setAddFeedback({
        kind: 'error',
        message:
          'Provide R2 Access Key ID and R2 Secret Access Key along with playit.gg Secret Key.',
      });
      return;
    }

    if (hasR2Secrets && (trimmedAccountId.length === 0 || trimmedBucket.length === 0)) {
      setAddFeedback({
        kind: 'error',
        message: 'Provide R2 Account ID and R2 Bucket Name when saving R2 credentials.',
      });
      return;
    }

    const newEntry: LocalWorldEntry = {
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

    setWorlds((prev) => [...prev, newEntry]);
    setCredWorldId(newEntry.worldId);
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
    setAddFeedback({ kind: 'success', message: `Added world "${trimmedWorldId}".` });
    notify(`Added world "${trimmedWorldId}".`);
  };

  const selectedCredWorld = worlds.find((world) => world.worldId === credWorldId) ?? null;

  return (
    <div className="wp-settings">
      <div className="wp-settings-stage">
        <div className="wp-settings-panel-inner">
          <section className="wp-settings-section" aria-label="Configure or update credentials">
            <div>
              <h2>Configure / Update Credentials</h2>
              <p className="wp-settings-section-sub">
                Store or rotate Cloudflare R2 API credentials and your playit.gg secret key in the
                OS keyring. Secrets are never saved in plaintext config files.
              </p>
            </div>

            <form className="wp-form-grid" onSubmit={handleSaveCredentials}>
              <label className="wp-field wp-field--full" htmlFor={`${baseId}-cred-world`}>
                <span className="wp-field-label">Target World</span>
                <div className="wp-select-wrap">
                  <select
                    id={`${baseId}-cred-world`}
                    className="wp-select"
                    value={credWorldId}
                    onChange={(event) => setCredWorldId(event.target.value)}
                  >
                    {worlds.map((world) => (
                      <option key={world.worldId} value={world.worldId}>
                        {world.displayName ?? world.worldId} ({world.worldId})
                      </option>
                    ))}
                  </select>
                </div>
              </label>

              {selectedCredWorld !== null ? (
                <div className="wp-field wp-field--full">
                  <div className="wp-cred-summary">
                    <div>
                      {selectedCredWorld.r2 ? (
                        <>
                          <strong>Current R2 Bucket:</strong> {selectedCredWorld.r2.bucket} &middot;{' '}
                          <strong>Account:</strong> {selectedCredWorld.r2.accountId}
                        </>
                      ) : (
                        <span>
                          <strong>Current R2 Bucket:</strong> Not configured yet for{' '}
                          {selectedCredWorld.worldId}
                        </span>
                      )}
                    </div>
                    <span className="wp-cred-summary-note">
                      Secrets are stored encrypted in your OS keyring. Enter new keys below to save
                      or rotate.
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
            <h2>Add World</h2>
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
                  />
                  <button
                    type="button"
                    className="wp-btn"
                    onClick={() => {
                      setNewServerDir('/Users/alex/minecraft/create-modded');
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
                    value={newJavaPath}
                    onChange={(event) => setNewJavaPath(event.target.value)}
                    placeholder="Auto-detect java"
                  />
                  <button
                    type="button"
                    className="wp-btn"
                    onClick={() => {
                      setNewJavaPath(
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
                    value={newPlayitPath}
                    onChange={(event) => setNewPlayitPath(event.target.value)}
                    placeholder="Auto-detect playit"
                  />
                  <button
                    type="button"
                    className="wp-btn"
                    onClick={() => {
                      setNewPlayitPath('/usr/local/bin/playit');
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
                  value={newHeapMinMb}
                  onChange={(event) => setNewHeapMinMb(event.target.value)}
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
                  value={newHeapMaxMb}
                  onChange={(event) => setNewHeapMaxMb(event.target.value)}
                  placeholder="e.g. 4096"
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
                />
              </label>

              <label
                className="wp-field wp-field--full"
                htmlFor={`${baseId}-new-playit-secret-key`}
              >
                <span className="wp-field-label">New World playit.gg Secret Key (optional)</span>
                <input
                  id={`${baseId}-new-playit-secret-key`}
                  className="wp-input"
                  type="password"
                  autoComplete="off"
                  value={newPlayitSecretKey}
                  onChange={(event) => setNewPlayitSecretKey(event.target.value)}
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

            {addFeedback !== null ? (
              <div
                className={`wp-feedback wp-feedback--${addFeedback.kind}`}
                role={addFeedback.kind === 'error' ? 'alert' : 'status'}
              >
                {addFeedback.message}
              </div>
            ) : null}
          </section>
        </div>
      </div>
    </div>
  );
}

function SettingsInvitesPreview({ presetId, notify }: CatalogRenderContext): ReactElement {
  const baseId = useId();

  // Import state
  const [importInviteValue, setImportInviteValue] = useState('');
  const [importPassphrase, setImportPassphrase] = useState('');
  const [importServerDir, setImportServerDir] = useState('');
  const [importFeedback, setImportFeedback] = useState<FeedbackState | null>(null);

  // Export state
  const initialExportPassphrase =
    presetId === 'generated_code'
      ? 'correct-horse-battery'
      : presetId === 'validation_error'
        ? 'short'
        : '';
  const initialExportedCode = presetId === 'generated_code' ? MOCK_GENERATED_INVITE_CODE : null;
  const initialExportFeedback: FeedbackState | null =
    presetId === 'generated_code'
      ? {
          kind: 'success',
          message: `Encrypted invite generated for "${CATALOG_DEFAULT_WORLD.worldId}".`,
        }
      : presetId === 'validation_error'
        ? {
            kind: 'error',
            message: `Passphrase must be at least ${INVITE_MIN_PASSPHRASE_LENGTH} characters.`,
          }
        : null;

  const [exportWorldId, setExportWorldId] = useState<string>(CATALOG_DEFAULT_WORLD.worldId);
  const [exportPassphrase, setExportPassphrase] = useState(initialExportPassphrase);
  const [exportedCode, setExportedCode] = useState<string | null>(initialExportedCode);
  const [exportFeedback, setExportFeedback] = useState<FeedbackState | null>(initialExportFeedback);

  const exportPassphraseTooShort =
    exportPassphrase.length > 0 && exportPassphrase.length < INVITE_MIN_PASSPHRASE_LENGTH;

  const handleImportSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (importInviteValue.trim().length === 0) {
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
    if (importServerDir.trim().length === 0) {
      setImportFeedback({ kind: 'error', message: 'Local server folder is required.' });
      return;
    }

    setImportFeedback({
      kind: 'success',
      message: 'Imported world "Imported Realm" successfully.',
    });
    notify('Imported world "Imported Realm".');
  };

  const handleExportSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (exportPassphrase.length < INVITE_MIN_PASSPHRASE_LENGTH) {
      setExportFeedback({
        kind: 'error',
        message: `Passphrase must be at least ${INVITE_MIN_PASSPHRASE_LENGTH} characters.`,
      });
      return;
    }

    setExportedCode(MOCK_GENERATED_INVITE_CODE);
    setExportFeedback({
      kind: 'success',
      message: `Encrypted invite generated for "${exportWorldId}".`,
    });
    notify(`Encrypted invite generated for "${exportWorldId}".`);
  };

  return (
    <div className="wp-settings">
      <div className="wp-settings-stage">
        <div className="wp-settings-panel-inner">
          <section className="wp-settings-section" aria-label="Import .worldpass invite">
            <h2>Import .worldpass Invite</h2>
            <p className="wp-settings-section-sub">
              Paste a <code>{INVITE_CODE_PREFIX}&lt;code&gt;</code> string or pick a{' '}
              <code>.worldpass</code> file, enter the shared passphrase, and choose your local
              Minecraft server folder.
            </p>

            <form className="wp-form-grid" onSubmit={handleImportSubmit}>
              <label className="wp-field wp-field--full" htmlFor={`${baseId}-import-invite`}>
                <span className="wp-field-label">Invite Code or .worldpass File</span>
                <div className="wp-input-row">
                  <textarea
                    id={`${baseId}-import-invite`}
                    className="wp-textarea"
                    value={importInviteValue}
                    onChange={(event) => setImportInviteValue(event.target.value)}
                    placeholder={`${INVITE_CODE_PREFIX}... or pick a .worldpass file`}
                  />
                </div>
                <div className="wp-actions-row">
                  <button
                    type="button"
                    className="wp-btn"
                    onClick={() => {
                      setImportInviteValue('/Users/alex/Downloads/smp-season-4.worldpass');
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
                  value={importPassphrase}
                  onChange={(event) => setImportPassphrase(event.target.value)}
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
                    value={importServerDir}
                    onChange={(event) => setImportServerDir(event.target.value)}
                    placeholder="/path/to/minecraft-server"
                  />
                  <button
                    type="button"
                    className="wp-btn"
                    onClick={() => {
                      setImportServerDir('/Users/alex/minecraft/imported-realm');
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

            {importFeedback !== null ? (
              <div
                className={`wp-feedback wp-feedback--${importFeedback.kind}`}
                role={importFeedback.kind === 'error' ? 'alert' : 'status'}
              >
                {importFeedback.message}
              </div>
            ) : null}
          </section>

          <section className="wp-settings-section" aria-label="Export .worldpass invite">
            <h2>Export .worldpass Invite</h2>
            <p className="wp-settings-section-sub">
              Encrypt your world&apos;s R2 credentials and shared tunnel configuration into a
              password-protected <code>{INVITE_CODE_PREFIX}</code> invite code or{' '}
              <code>.worldpass</code> file.
            </p>

            <form className="wp-form-grid" onSubmit={handleExportSubmit}>
              <label className="wp-field" htmlFor={`${baseId}-export-world`}>
                <span className="wp-field-label">World to Export</span>
                <div className="wp-select-wrap">
                  <select
                    id={`${baseId}-export-world`}
                    className="wp-select"
                    value={exportWorldId}
                    onChange={(event) => setExportWorldId(event.target.value)}
                  >
                    {CATALOG_CONFIG.worlds.map((world) => (
                      <option key={world.worldId} value={world.worldId}>
                        {world.displayName ?? world.worldId} ({world.worldId})
                      </option>
                    ))}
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
                    disabled={exportPassphrase.length < INVITE_MIN_PASSPHRASE_LENGTH}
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
                      setExportFeedback({
                        kind: 'success',
                        message: 'Invite code copied to clipboard.',
                      });
                      notify('Invite code copied to clipboard.');
                    }}
                  >
                    Copy Invite Code
                  </button>
                  <button
                    type="button"
                    className="wp-btn"
                    onClick={() => {
                      setExportFeedback({
                        kind: 'success',
                        message: `Saved ${exportWorldId}.worldpass.`,
                      });
                      notify(`Saved ${exportWorldId}.worldpass.`);
                    }}
                  >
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
  );
}

export const settingsCatalogGroup: CatalogGroup = {
  id: 'settings',
  title: 'Page: Settings & Onboarding',
  description:
    'SettingsView full-page states and cohesive section slices covering profile, R2 status, worlds CRUD, credentials, and encrypted .worldpass invite import/export.',
  items: [
    {
      id: 'settings-full',
      title: 'Full Settings Page',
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
      id: 'settings-profile-worlds',
      title: 'Profile, R2 Status & Configured Worlds',
      kind: 'section',
      description:
        'Settings header, security reminder banner, local profile form, Keyring/R2 status row, and interactive configured worlds list.',
      sourceFile: 'src/renderer/src/views/SettingsView.tsx',
      defaultPresetId: 'default',
      presets: [
        { id: 'default', label: 'Default' },
        { id: 'inline_edit', label: 'Inline Edit Open' },
        { id: 'confirm_remove', label: 'Confirm Remove Open' },
        { id: 'empty', label: 'Empty State' },
      ],
      render: (ctx) => <SettingsProfileWorldsPreview key={ctx.presetId} {...ctx} />,
    },
    {
      id: 'settings-credentials-add',
      title: 'Credentials & Add World Forms',
      kind: 'section',
      description:
        'OS keyring credential rotation form paired with the full Add World creation form.',
      sourceFile: 'src/renderer/src/views/SettingsView.tsx',
      render: (ctx) => <SettingsCredentialsAddPreview {...ctx} />,
    },
    {
      id: 'settings-invites',
      title: '.worldpass Invite Import & Export',
      kind: 'section',
      description:
        'Encrypted .worldpass invite import form paired with invite export, validation, and generated code box.',
      sourceFile: 'src/renderer/src/views/SettingsView.tsx',
      defaultPresetId: 'default',
      presets: [
        { id: 'default', label: 'Default' },
        { id: 'generated_code', label: 'Generated Code Box' },
        { id: 'validation_error', label: 'Validation Error' },
      ],
      render: (ctx) => <SettingsInvitesPreview key={ctx.presetId} {...ctx} />,
    },
  ],
};
