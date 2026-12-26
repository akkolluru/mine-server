// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { LocalConfig } from '../../src/shared';
import { SettingsView } from '../../src/renderer/src/views/SettingsView';
import { createMockWorldPass, DEFAULT_TEST_CONFIG } from './mock-worldpass';

describe('SettingsView', () => {
  it('saves updated display name and displays R2 connection status', async () => {
    const user = userEvent.setup();
    const updatedConfig: LocalConfig = {
      ...DEFAULT_TEST_CONFIG,
      displayName: 'Kaushik Dev',
    };
    const mock = createMockWorldPass({ initialConfig: DEFAULT_TEST_CONFIG });
    mock.mocks.configSaveConfig.mockResolvedValueOnce({ ok: true, data: updatedConfig });

    const onConfigUpdated = vi.fn();
    const onNotify = vi.fn();

    render(
      <SettingsView
        config={DEFAULT_TEST_CONFIG}
        onConfigUpdated={onConfigUpdated}
        onNotify={onNotify}
      />,
    );

    expect(screen.getByTestId('r2-status')).toHaveTextContent('worldpass-smp');
    expect(screen.getByTestId('r2-status')).toHaveTextContent('acc123');

    const nameInput = screen.getByLabelText('Display Name');
    await user.clear(nameInput);
    await user.type(nameInput, 'Kaushik Dev');
    await user.click(screen.getByRole('button', { name: 'Save Profile' }));

    await waitFor(() => {
      expect(mock.mocks.configSaveConfig).toHaveBeenCalledWith(updatedConfig);
    });
    expect(onConfigUpdated).toHaveBeenCalledWith(updatedConfig);
    expect(onNotify).toHaveBeenCalledWith('Profile saved.');
  });

  it('shows Not configured when active world has no R2 metadata', () => {
    createMockWorldPass();
    const configWithoutR2: LocalConfig = {
      ...DEFAULT_TEST_CONFIG,
      worlds: [
        {
          worldId: 'local-only',
          displayName: 'Local Only',
          serverDir: '/mc/local-only',
        },
      ],
      activeWorldId: 'local-only',
    };

    render(<SettingsView config={configWithoutR2} onConfigUpdated={vi.fn()} />);
    expect(screen.getByTestId('r2-status')).toHaveTextContent(/Not configured/i);
  });

  it('uses native directory/file pickers to add a world and supports selecting another world', async () => {
    const user = userEvent.setup();
    const multiWorldConfig: LocalConfig = {
      ...DEFAULT_TEST_CONFIG,
      worlds: [
        ...DEFAULT_TEST_CONFIG.worlds,
        {
          worldId: 'create-modded',
          displayName: 'Create Modded',
          serverDir: '/mc/create-modded',
        },
      ],
    };

    const mock = createMockWorldPass({ initialConfig: multiWorldConfig });
    mock.mocks.worldsSelectWorld.mockResolvedValueOnce({
      ok: true,
      data: { ...multiWorldConfig, activeWorldId: 'create-modded' },
    });
    mock.mocks.configPickDirectory.mockResolvedValueOnce({ ok: true, data: '/mc/skyblock' });
    mock.mocks.configPickFile
      .mockResolvedValueOnce({ ok: true, data: '/usr/bin/java' })
      .mockResolvedValueOnce({ ok: true, data: '/usr/local/bin/playit' });
    mock.mocks.configSaveConfig.mockImplementationOnce(async (cfg: LocalConfig) => ({
      ok: true,
      data: cfg,
    }));

    const onConfigUpdated = vi.fn();

    render(<SettingsView config={multiWorldConfig} onConfigUpdated={onConfigUpdated} />);

    await user.click(screen.getByRole('button', { name: 'Select World' }));
    await waitFor(() => {
      expect(mock.mocks.worldsSelectWorld).toHaveBeenCalledWith({ worldId: 'create-modded' });
    });
    expect(onConfigUpdated).toHaveBeenCalledWith({
      ...multiWorldConfig,
      activeWorldId: 'create-modded',
    });

    await user.type(screen.getByLabelText('World ID (slug)'), 'skyblock');
    await user.type(screen.getByLabelText('World Display Name'), 'Skyblock');
    await user.click(screen.getByRole('button', { name: 'Browse Folder' }));
    await user.click(screen.getByRole('button', { name: 'Browse Java' }));
    await user.click(screen.getByRole('button', { name: 'Browse playit' }));
    await user.type(screen.getByLabelText('R2 Account ID (optional)'), 'acc999');
    await user.type(screen.getByLabelText('R2 Bucket (optional)'), 'skyblock-bucket');

    await user.click(screen.getByRole('button', { name: 'Add World' }));

    await waitFor(() => {
      expect(mock.mocks.configSaveConfig).toHaveBeenCalledTimes(1);
    });

    const savedConfig = mock.mocks.configSaveConfig.mock.calls[0]?.[0] as LocalConfig;
    expect(savedConfig.worlds).toContainEqual({
      worldId: 'skyblock',
      displayName: 'Skyblock',
      serverDir: '/mc/skyblock',
      javaPath: '/usr/bin/java',
      playitPath: '/usr/local/bin/playit',
      r2: { accountId: 'acc999', bucket: 'skyblock-bucket' },
    });
  });

  it('imports a .worldpass invite with pickers and updates config', async () => {
    const user = userEvent.setup();
    const importedConfig: LocalConfig = {
      ...DEFAULT_TEST_CONFIG,
      activeWorldId: 'friends-smp',
      worlds: [
        ...DEFAULT_TEST_CONFIG.worlds,
        {
          worldId: 'friends-smp',
          displayName: 'Friends SMP',
          serverDir: '/mc/friends-smp',
        },
      ],
    };

    const mock = createMockWorldPass({ initialConfig: DEFAULT_TEST_CONFIG });
    mock.mocks.configPickDirectory.mockResolvedValueOnce({ ok: true, data: '/mc/friends-smp' });
    mock.mocks.worldsImportInvite.mockResolvedValueOnce({
      ok: true,
      data: {
        world: {
          worldId: 'friends-smp',
          displayName: 'Friends SMP',
          serverDir: '/mc/friends-smp',
        },
        config: importedConfig,
      },
    });

    const onConfigUpdated = vi.fn();
    render(<SettingsView config={DEFAULT_TEST_CONFIG} onConfigUpdated={onConfigUpdated} />);

    await user.click(screen.getByRole('tab', { name: '.worldpass Invite Import' }));

    await user.type(screen.getByLabelText('Invite Code or .worldpass File'), 'WP1.encodedpayload');
    await user.type(screen.getByLabelText('Invite Passphrase'), 'super-secret');
    await user.click(screen.getByRole('button', { name: 'Browse Destination' }));
    await user.click(screen.getByRole('button', { name: 'Import Invite' }));

    await waitFor(() => {
      expect(mock.mocks.worldsImportInvite).toHaveBeenCalledWith({
        invite: 'WP1.encodedpayload',
        passphrase: 'super-secret',
        serverDir: '/mc/friends-smp',
        selectAfterImport: true,
      });
    });

    expect(onConfigUpdated).toHaveBeenCalledWith(importedConfig);
    expect(screen.getByRole('status')).toHaveTextContent(/Imported world "Friends SMP"/i);
  });

  it('validates min 8-char passphrase on export, copies invite code, and saves .worldpass file', async () => {
    const user = userEvent.setup();
    const mock = createMockWorldPass({ initialConfig: DEFAULT_TEST_CONFIG });
    mock.mocks.worldsExportInvite.mockResolvedValueOnce({
      ok: true,
      data: { inviteCode: 'WP1.generatedcode123' },
    });

    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      writable: true,
      configurable: true,
    });

    const createObjectURL = vi.fn().mockReturnValue('blob:mock-worldpass-url');
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', {
      value: createObjectURL,
      writable: true,
      configurable: true,
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      value: revokeObjectURL,
      writable: true,
      configurable: true,
    });

    const anchorClickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => {});

    render(<SettingsView config={DEFAULT_TEST_CONFIG} onConfigUpdated={vi.fn()} />);

    await user.click(screen.getByRole('tab', { name: '.worldpass Invite Export' }));

    const passInput = screen.getByLabelText(/Encryption Passphrase/i);
    const generateBtn = screen.getByRole('button', { name: 'Generate Invite' });

    await user.type(passInput, 'short');
    expect(screen.getByRole('alert')).toHaveTextContent(/at least 8 characters/i);
    expect(generateBtn).toBeDisabled();

    await user.clear(passInput);
    await user.type(passInput, 'strongpass123');
    expect(generateBtn).toBeEnabled();

    await user.click(generateBtn);

    await waitFor(() => {
      expect(mock.mocks.worldsExportInvite).toHaveBeenCalledWith({
        worldId: 'survival-smp',
        passphrase: 'strongpass123',
      });
    });

    expect(screen.getByLabelText('Generated Invite Code')).toHaveValue('WP1.generatedcode123');

    await user.click(screen.getByRole('button', { name: 'Copy Invite Code' }));
    expect(writeText).toHaveBeenCalledWith('WP1.generatedcode123');

    await user.click(screen.getByRole('button', { name: 'Save .worldpass File' }));
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(anchorClickSpy).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).not.toHaveBeenCalled();

    await waitFor(
      () => {
        expect(revokeObjectURL).toHaveBeenCalledWith('blob:mock-worldpass-url');
      },
      { timeout: 2000 },
    );

    anchorClickSpy.mockRestore();
  });

  it('disables destructive world edits when disabled prop is true', () => {
    createMockWorldPass();
    render(<SettingsView config={DEFAULT_TEST_CONFIG} onConfigUpdated={vi.fn()} disabled />);

    expect(screen.getByRole('button', { name: 'Add World' })).toBeDisabled();
    expect(screen.getByLabelText('World ID (slug)')).toBeDisabled();
  });

  it('saves R2 and playit.gg secrets via worlds.setSecrets when adding a world without storing secrets in LocalConfig', async () => {
    const user = userEvent.setup();
    const mock = createMockWorldPass({ initialConfig: DEFAULT_TEST_CONFIG });
    mock.mocks.configSaveConfig.mockImplementationOnce(async (cfg: LocalConfig) => ({
      ok: true,
      data: cfg,
    }));

    const onConfigUpdated = vi.fn();
    render(<SettingsView config={DEFAULT_TEST_CONFIG} onConfigUpdated={onConfigUpdated} />);

    await user.type(screen.getByLabelText('World ID (slug)'), 'modded-smp');
    await user.type(screen.getByLabelText('Server Directory'), '/mc/modded-smp');
    await user.type(screen.getByLabelText('R2 Account ID (optional)'), 'acc555');
    await user.type(screen.getByLabelText('R2 Bucket (optional)'), 'modded-bucket');
    await user.type(screen.getByLabelText('R2 Access Key ID (optional)'), 'key-id-123');
    await user.type(screen.getByLabelText('R2 Secret Access Key (optional)'), 'secret-abc');
    await user.type(
      screen.getByLabelText('New World playit.gg Secret Key (optional)'),
      'playit-secret-xyz',
    );

    await user.click(screen.getByRole('button', { name: 'Add World' }));

    await waitFor(() => {
      expect(mock.mocks.configSaveConfig).toHaveBeenCalledTimes(1);
      expect(mock.mocks.worldsSetSecrets).toHaveBeenCalledWith({
        worldId: 'modded-smp',
        accessKeyId: 'key-id-123',
        secretAccessKey: 'secret-abc',
        playitSecretKey: 'playit-secret-xyz',
      });
    });

    const savedConfig = mock.mocks.configSaveConfig.mock.calls[0]?.[0] as LocalConfig;
    expect(JSON.stringify(savedConfig)).not.toContain('key-id-123');
    expect(JSON.stringify(savedConfig)).not.toContain('secret-abc');
    expect(JSON.stringify(savedConfig)).not.toContain('playit-secret-xyz');

    // Secret inputs are cleared immediately after saving
    expect(screen.getByLabelText('R2 Access Key ID (optional)')).toHaveValue('');
    expect(screen.getByLabelText('R2 Secret Access Key (optional)')).toHaveValue('');
    expect(screen.getByLabelText('New World playit.gg Secret Key (optional)')).toHaveValue('');
  });

  it('updates credentials for an existing world via Configure / Update Credentials and clears inputs', async () => {
    const user = userEvent.setup();
    const mock = createMockWorldPass({ initialConfig: DEFAULT_TEST_CONFIG });
    const onNotify = vi.fn();

    render(
      <SettingsView config={DEFAULT_TEST_CONFIG} onConfigUpdated={vi.fn()} onNotify={onNotify} />,
    );

    const accessKeyInput = screen.getByLabelText('R2 Access Key ID');
    const secretKeyInput = screen.getByLabelText('R2 Secret Access Key');
    const playitKeyInput = screen.getByLabelText('playit.gg Secret Key (optional)');

    await user.type(accessKeyInput, 'rotated-key-id');
    await user.type(secretKeyInput, 'rotated-secret');
    await user.type(playitKeyInput, 'rotated-playit');

    await user.click(screen.getByRole('button', { name: 'Save Credentials' }));

    await waitFor(() => {
      expect(mock.mocks.worldsSetSecrets).toHaveBeenCalledWith({
        worldId: 'survival-smp',
        accessKeyId: 'rotated-key-id',
        secretAccessKey: 'rotated-secret',
        playitSecretKey: 'rotated-playit',
      });
    });

    expect(accessKeyInput).toHaveValue('');
    expect(secretKeyInput).toHaveValue('');
    expect(playitKeyInput).toHaveValue('');
    expect(onNotify).toHaveBeenCalledWith('Saved credentials for "survival-smp".');
  });

  it('validates heapMinMb <= heapMaxMb before saving a world', async () => {
    const user = userEvent.setup();
    const mock = createMockWorldPass({ initialConfig: DEFAULT_TEST_CONFIG });

    render(<SettingsView config={DEFAULT_TEST_CONFIG} onConfigUpdated={vi.fn()} />);

    await user.type(screen.getByLabelText('World ID (slug)'), 'heap-test');
    await user.type(screen.getByLabelText('Server Directory'), '/mc/heap-test');
    await user.type(screen.getByLabelText('Heap Min MB (optional)'), '8192');
    await user.type(screen.getByLabelText('Heap Max MB (optional)'), '4096');

    await user.click(screen.getByRole('button', { name: 'Add World' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      /Minimum heap \(MB\) must be less than or equal to maximum heap \(MB\)/i,
    );
    expect(mock.mocks.configSaveConfig).not.toHaveBeenCalled();
  });

  it('surfaces native picker IPC errors and rejections via feedback alerts', async () => {
    const user = userEvent.setup();
    const mock = createMockWorldPass({ initialConfig: DEFAULT_TEST_CONFIG });
    mock.mocks.configPickDirectory.mockResolvedValueOnce({
      ok: false,
      error: { code: 'DIALOG_FAILED', message: 'Directory picker canceled with error' },
    });
    mock.mocks.configPickFile.mockRejectedValueOnce(new Error('Native dialog crashed'));

    render(<SettingsView config={DEFAULT_TEST_CONFIG} onConfigUpdated={vi.fn()} />);

    await user.click(screen.getByRole('button', { name: 'Browse Folder' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Directory picker canceled with error',
    );

    await user.click(screen.getByRole('button', { name: 'Browse Java' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Native dialog crashed');
  });

  it('displays R2 Configured badge instead of Keyring Ready when R2 is configured', () => {
    createMockWorldPass();
    render(<SettingsView config={DEFAULT_TEST_CONFIG} onConfigUpdated={vi.fn()} />);

    const r2Status = screen.getByTestId('r2-status');
    expect(r2Status).toHaveTextContent('R2 Configured');
    expect(r2Status).not.toHaveTextContent('Keyring Ready');
  });

  it('disables Local Profile inputs and Edit/Remove world buttons when disabled is true', () => {
    createMockWorldPass();
    render(<SettingsView config={DEFAULT_TEST_CONFIG} onConfigUpdated={vi.fn()} disabled />);

    expect(screen.getByLabelText('Display Name')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Save Profile' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Edit' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Remove' })).toBeDisabled();
  });

  it('edits an existing world inline, validates heapMinMb <= heapMaxMb, and preserves sync metadata', async () => {
    const user = userEvent.setup();
    const syncedConfig: LocalConfig = {
      ...DEFAULT_TEST_CONFIG,
      worlds: [
        {
          worldId: 'survival-smp',
          displayName: 'Survival SMP',
          serverDir: '/mc/survival-smp',
          heapMinMb: 2048,
          heapMaxMb: 4096,
          r2: { accountId: 'acc123', bucket: 'worldpass-smp' },
          lastSyncedSnapshotId: 'snap-042',
          lastSyncedEpoch: 42,
        },
      ],
    };
    const mock = createMockWorldPass({ initialConfig: syncedConfig });
    mock.mocks.configSaveConfig.mockImplementation(async (cfg: LocalConfig) => ({
      ok: true,
      data: cfg,
    }));

    const onConfigUpdated = vi.fn();
    render(<SettingsView config={syncedConfig} onConfigUpdated={onConfigUpdated} />);

    await user.click(screen.getByRole('button', { name: 'Edit' }));

    const displayNameInput = screen.getByLabelText('Edit Display Name');
    const heapMinInput = screen.getByLabelText('Edit Heap Min MB');
    const heapMaxInput = screen.getByLabelText('Edit Heap Max MB');

    expect(displayNameInput).toHaveValue('Survival SMP');
    expect(heapMinInput).toHaveValue(2048);
    expect(heapMaxInput).toHaveValue(4096);

    // Invalid heap range rejected before saving
    await user.clear(heapMinInput);
    await user.type(heapMinInput, '8192');
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /Minimum heap \(MB\) must be less than or equal to maximum heap \(MB\)/i,
    );
    expect(mock.mocks.configSaveConfig).not.toHaveBeenCalled();

    // Valid edit preserves lastSyncedSnapshotId and lastSyncedEpoch
    await user.clear(heapMinInput);
    await user.type(heapMinInput, '3072');
    await user.clear(displayNameInput);
    await user.type(displayNameInput, 'Survival SMP v2');
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));

    await waitFor(() => {
      expect(mock.mocks.configSaveConfig).toHaveBeenCalledTimes(1);
    });

    const saved = mock.mocks.configSaveConfig.mock.calls[0]?.[0] as LocalConfig;
    expect(saved.worlds[0]).toEqual({
      worldId: 'survival-smp',
      displayName: 'Survival SMP v2',
      serverDir: '/mc/survival-smp',
      heapMinMb: 3072,
      heapMaxMb: 4096,
      r2: { accountId: 'acc123', bucket: 'worldpass-smp' },
      lastSyncedSnapshotId: 'snap-042',
      lastSyncedEpoch: 42,
    });
    expect(onConfigUpdated).toHaveBeenCalledWith(saved);
  });

  it('removes a world after inline confirmation and updates activeWorldId', async () => {
    const user = userEvent.setup();
    const multiWorldConfig: LocalConfig = {
      ...DEFAULT_TEST_CONFIG,
      activeWorldId: 'survival-smp',
      worlds: [
        ...DEFAULT_TEST_CONFIG.worlds,
        {
          worldId: 'create-modded',
          displayName: 'Create Modded',
          serverDir: '/mc/create-modded',
        },
      ],
    };
    const mock = createMockWorldPass({ initialConfig: multiWorldConfig });
    mock.mocks.configSaveConfig.mockImplementation(async (cfg: LocalConfig) => ({
      ok: true,
      data: cfg,
    }));

    const onConfigUpdated = vi.fn();
    render(<SettingsView config={multiWorldConfig} onConfigUpdated={onConfigUpdated} />);

    const removeButtons = screen.getAllByRole('button', { name: 'Remove' });
    await user.click(removeButtons[0]!);

    // Cancel does not call saveConfig
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(mock.mocks.configSaveConfig).not.toHaveBeenCalled();

    // Confirm Remove removes the active world and promotes the next remaining world
    await user.click(screen.getAllByRole('button', { name: 'Remove' })[0]!);
    await user.click(screen.getByRole('button', { name: 'Confirm Remove' }));

    await waitFor(() => {
      expect(mock.mocks.configSaveConfig).toHaveBeenCalledTimes(1);
    });

    const saved = mock.mocks.configSaveConfig.mock.calls[0]?.[0] as LocalConfig;
    expect(saved.activeWorldId).toBe('create-modded');
    expect(saved.worlds).toHaveLength(1);
    expect(saved.worlds[0]?.worldId).toBe('create-modded');
    expect(onConfigUpdated).toHaveBeenCalledWith(saved);
  });

  it('clears stale credential and export <select> state when the selected world is removed', async () => {
    const user = userEvent.setup();
    const multiWorldConfig: LocalConfig = {
      ...DEFAULT_TEST_CONFIG,
      activeWorldId: 'survival-smp',
      worlds: [
        ...DEFAULT_TEST_CONFIG.worlds,
        {
          worldId: 'create-modded',
          displayName: 'Create Modded',
          serverDir: '/mc/create-modded',
        },
      ],
    };
    const mock = createMockWorldPass({ initialConfig: multiWorldConfig });
    mock.mocks.configSaveConfig.mockImplementation(async (cfg: LocalConfig) => ({
      ok: true,
      data: cfg,
    }));

    let latestConfig: LocalConfig = multiWorldConfig;
    const onConfigUpdated = vi.fn((cfg: LocalConfig) => {
      latestConfig = cfg;
    });

    const { rerender } = render(
      <SettingsView config={multiWorldConfig} onConfigUpdated={onConfigUpdated} />,
    );

    // Explicitly select 'create-modded' in Credentials dropdown
    const credSelect = screen.getByLabelText('Target World') as HTMLSelectElement;
    await user.selectOptions(credSelect, 'create-modded');
    expect(credSelect.value).toBe('create-modded');

    // Explicitly select 'create-modded' in Export dropdown
    await user.click(screen.getByRole('tab', { name: '.worldpass Invite Export' }));
    const exportSelect = screen.getByLabelText('World to Export') as HTMLSelectElement;
    await user.selectOptions(exportSelect, 'create-modded');
    expect(exportSelect.value).toBe('create-modded');

    // Switch back to Profile & Worlds and remove 'create-modded'
    await user.click(screen.getByRole('tab', { name: 'Profile & Worlds' }));
    const removeButtons = screen.getAllByRole('button', { name: 'Remove' });
    await user.click(removeButtons[1]!);
    await user.click(screen.getByRole('button', { name: 'Confirm Remove' }));

    await waitFor(() => {
      expect(onConfigUpdated).toHaveBeenCalledTimes(1);
    });

    rerender(<SettingsView config={latestConfig} onConfigUpdated={onConfigUpdated} />);

    // Both selects must now fall back to 'survival-smp' instead of holding stale 'create-modded'
    expect((screen.getByLabelText('Target World') as HTMLSelectElement).value).toBe('survival-smp');

    await user.click(screen.getByRole('tab', { name: '.worldpass Invite Export' }));
    expect((screen.getByLabelText('World to Export') as HTMLSelectElement).value).toBe(
      'survival-smp',
    );
  });

  it('invokes onSecretsUpdated when worlds.setSecrets succeeds', async () => {
    const user = userEvent.setup();
    createMockWorldPass({ initialConfig: DEFAULT_TEST_CONFIG });
    const onSecretsUpdated = vi.fn();

    render(
      <SettingsView
        config={DEFAULT_TEST_CONFIG}
        onConfigUpdated={vi.fn()}
        onSecretsUpdated={onSecretsUpdated}
      />,
    );

    await user.type(screen.getByLabelText('R2 Access Key ID'), 'key-123');
    await user.type(screen.getByLabelText('R2 Secret Access Key'), 'secret-456');
    await user.click(screen.getByRole('button', { name: 'Save Credentials' }));

    await waitFor(() => {
      expect(onSecretsUpdated).toHaveBeenCalledWith('survival-smp');
    });
  });

  it('calls onSecretsUpdated on invite import and restricts invite file picker to .worldpass', async () => {
    const user = userEvent.setup();
    const importedConfig: LocalConfig = {
      ...DEFAULT_TEST_CONFIG,
      activeWorldId: 'survival-smp',
    };
    const mock = createMockWorldPass({ initialConfig: DEFAULT_TEST_CONFIG });
    mock.mocks.configPickFile.mockResolvedValueOnce({
      ok: true,
      data: '/tmp/survival-smp.worldpass',
    });
    mock.mocks.configPickDirectory.mockResolvedValueOnce({
      ok: true,
      data: '/mc/survival-smp',
    });
    mock.mocks.worldsImportInvite.mockResolvedValueOnce({
      ok: true,
      data: {
        world: {
          worldId: 'survival-smp',
          displayName: 'Survival SMP',
          serverDir: '/mc/survival-smp',
        },
        config: importedConfig,
      },
    });

    const onConfigUpdated = vi.fn();
    const onSecretsUpdated = vi.fn();

    render(
      <SettingsView
        config={DEFAULT_TEST_CONFIG}
        onConfigUpdated={onConfigUpdated}
        onSecretsUpdated={onSecretsUpdated}
      />,
    );

    await user.click(screen.getByRole('tab', { name: '.worldpass Invite Import' }));
    await user.click(screen.getByRole('button', { name: 'Pick .worldpass File' }));

    expect(mock.mocks.configPickFile).toHaveBeenCalledWith({
      title: 'Select .worldpass Invite File',
      filters: [{ name: 'WorldPass Invite', extensions: ['worldpass'] }],
    });

    await user.type(screen.getByLabelText('Invite Passphrase'), 'rotated-passphrase');
    await user.click(screen.getByRole('button', { name: 'Browse Destination' }));
    await user.click(screen.getByRole('button', { name: 'Import Invite' }));

    await waitFor(() => {
      expect(onConfigUpdated).toHaveBeenCalledWith(importedConfig);
      expect(onSecretsUpdated).toHaveBeenCalledWith('survival-smp');
    });
  });

  it('displays configured server details visibly on each Configured World row without opening Edit', () => {
    createMockWorldPass();
    const detailedConfig: LocalConfig = {
      ...DEFAULT_TEST_CONFIG,
      activeWorldId: 'survival-smp',
      worlds: [
        {
          worldId: 'survival-smp',
          displayName: 'Survival SMP',
          serverDir: '/mc/survival-smp',
          javaPath: '/opt/temurin-21/bin/java',
          playitPath: '/usr/local/bin/playit',
          heapMinMb: 2048,
          heapMaxMb: 4096,
          r2: { accountId: 'acc-visible-1', bucket: 'visible-bucket' },
          lastSyncedEpoch: 42,
          lastSyncedSnapshotId: 'snap-042',
        },
        {
          worldId: 'vanilla-default',
          displayName: 'Vanilla Default',
          serverDir: '/mc/vanilla-default',
        },
      ],
    };

    render(<SettingsView config={detailedConfig} onConfigUpdated={vi.fn()} />);

    const survivalSpecs = screen.getByLabelText('Server details for survival-smp');
    expect(survivalSpecs).toHaveTextContent('/mc/survival-smp');
    expect(survivalSpecs).toHaveTextContent('/opt/temurin-21/bin/java');
    expect(survivalSpecs).toHaveTextContent('/usr/local/bin/playit');
    expect(survivalSpecs).toHaveTextContent('2048 – 4096 MB');
    expect(survivalSpecs).toHaveTextContent('visible-bucket (acc-visible-1)');
    expect(survivalSpecs).toHaveTextContent('Epoch #42 · snap-042');

    const vanillaSpecs = screen.getByLabelText('Server details for vanilla-default');
    expect(vanillaSpecs).toHaveTextContent('/mc/vanilla-default');
    expect(vanillaSpecs).toHaveTextContent('Auto-detect');
    expect(vanillaSpecs).toHaveTextContent('Default');
    expect(vanillaSpecs).toHaveTextContent('Not configured');
    expect(vanillaSpecs).not.toHaveTextContent('Last Sync');
  });

  it('supports vertical keyboard navigation (ArrowDown/ArrowUp/Home/End) in the Settings tablist', async () => {
    const user = userEvent.setup();
    createMockWorldPass({ initialConfig: DEFAULT_TEST_CONFIG });

    render(<SettingsView config={DEFAULT_TEST_CONFIG} onConfigUpdated={vi.fn()} />);

    const profileTab = screen.getByRole('tab', { name: 'Profile & Worlds' });
    const importTab = screen.getByRole('tab', { name: '.worldpass Invite Import' });
    const exportTab = screen.getByRole('tab', { name: '.worldpass Invite Export' });

    profileTab.focus();
    await user.keyboard('{ArrowDown}');
    expect(importTab).toHaveAttribute('aria-selected', 'true');
    expect(importTab).toHaveFocus();

    await user.keyboard('{End}');
    expect(exportTab).toHaveAttribute('aria-selected', 'true');
    expect(exportTab).toHaveFocus();

    await user.keyboard('{ArrowUp}');
    expect(importTab).toHaveAttribute('aria-selected', 'true');

    await user.keyboard('{Home}');
    expect(profileTab).toHaveAttribute('aria-selected', 'true');
  });
});
