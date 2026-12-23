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
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:mock-worldpass-url');

    anchorClickSpy.mockRestore();
  });

  it('disables destructive world edits when disabled prop is true', () => {
    createMockWorldPass();
    render(<SettingsView config={DEFAULT_TEST_CONFIG} onConfigUpdated={vi.fn()} disabled />);

    expect(screen.getByRole('button', { name: 'Add World' })).toBeDisabled();
    expect(screen.getByLabelText('World ID (slug)')).toBeDisabled();
  });
});
