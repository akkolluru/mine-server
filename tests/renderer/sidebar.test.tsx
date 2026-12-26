// @vitest-environment jsdom

import { act, render, renderHook, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type {
  IpcHostControllerSnapshot,
  IpcUpdateInfo,
  IpcUpdateProgress,
  LocalWorldEntry,
} from '../../src/shared';
import { AppShell } from '../../src/renderer/src/components/AppShell';
import { Sidebar } from '../../src/renderer/src/components/Sidebar';
import { useWorldPassState } from '../../src/renderer/src/hooks/useWorldPassState';
import {
  EMPTY_HOST_SNAPSHOT,
  getHostStatusBadge,
  type NavView,
  type StatusBadgeInfo,
} from '../../src/renderer/src/types';
import { createMockWorldPass, DEFAULT_TEST_CONFIG } from './mock-worldpass';

const TWO_WORLDS: readonly LocalWorldEntry[] = [
  ...DEFAULT_TEST_CONFIG.worlds,
  {
    worldId: 'create-modded',
    displayName: 'Create Modded',
    serverDir: '/mc/create-modded',
    r2: {
      accountId: 'acc123',
      bucket: 'worldpass-create',
    },
  },
];

describe('Sidebar', () => {
  it('renders world switcher options and calls onSelectWorld when changed', async () => {
    const user = userEvent.setup();
    const onSelectWorld = vi.fn();

    render(
      <Sidebar
        worlds={TWO_WORLDS}
        activeWorldId="survival-smp"
        activeView="dashboard"
        status={{ label: 'Idle', variant: 'idle' }}
        displayName="Kaushik"
        onSelectWorld={onSelectWorld}
        onSelectView={vi.fn()}
      />,
    );

    const select = screen.getByRole('combobox', { name: 'Active World' });
    expect(select).toHaveValue('survival-smp');
    expect(select).toBeEnabled();
    expect(screen.getByRole('option', { name: 'Survival SMP' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Create Modded' })).toBeInTheDocument();

    await user.selectOptions(select, 'create-modded');
    expect(onSelectWorld).toHaveBeenCalledTimes(1);
    expect(onSelectWorld).toHaveBeenCalledWith('create-modded');
  });

  it('disables world switcher when disabledWorldSwitch is true or worlds is empty', () => {
    const { rerender } = render(
      <Sidebar
        worlds={TWO_WORLDS}
        activeWorldId="survival-smp"
        activeView="dashboard"
        status={{ label: 'Hosting', variant: 'hosting' }}
        displayName="Kaushik"
        onSelectWorld={vi.fn()}
        onSelectView={vi.fn()}
        disabledWorldSwitch
      />,
    );

    expect(screen.getByRole('combobox', { name: 'Active World' })).toBeDisabled();

    rerender(
      <Sidebar
        worlds={[]}
        activeWorldId={null}
        activeView="dashboard"
        status={{ label: 'Idle', variant: 'idle' }}
        displayName="Kaushik"
        onSelectWorld={vi.fn()}
        onSelectView={vi.fn()}
      />,
    );

    const emptySelect = screen.getByRole('combobox', { name: 'Active World' });
    expect(emptySelect).toBeDisabled();
    expect(screen.getByRole('option', { name: 'No worlds configured' })).toBeInTheDocument();
  });

  it('marks the active navigation item with aria-current="page" and fires onSelectView', async () => {
    const user = userEvent.setup();
    const onSelectView = vi.fn();

    const { rerender } = render(
      <Sidebar
        worlds={TWO_WORLDS}
        activeWorldId="survival-smp"
        activeView="dashboard"
        status={{ label: 'Idle', variant: 'idle' }}
        displayName="Kaushik"
        onSelectWorld={vi.fn()}
        onSelectView={onSelectView}
      />,
    );

    const nav = screen.getByRole('navigation', { name: 'Main navigation' });
    expect(nav).toBeInTheDocument();

    const expectedItems: Array<{ label: string; view: NavView }> = [
      { label: 'Dashboard', view: 'dashboard' },
      { label: 'Live Console', view: 'console' },
      { label: 'Snapshots', view: 'snapshots' },
      { label: 'Settings', view: 'settings' },
    ];

    expect(screen.getByRole('button', { name: 'Dashboard' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(screen.getByRole('button', { name: 'Live Console' })).not.toHaveAttribute(
      'aria-current',
    );

    for (const item of expectedItems) {
      await user.click(screen.getByRole('button', { name: item.label }));
      expect(onSelectView).toHaveBeenCalledWith(item.view);
    }

    rerender(
      <Sidebar
        worlds={TWO_WORLDS}
        activeWorldId="survival-smp"
        activeView="snapshots"
        status={{ label: 'Idle', variant: 'idle' }}
        displayName="Kaushik"
        onSelectWorld={vi.fn()}
        onSelectView={onSelectView}
      />,
    );

    expect(screen.getByRole('button', { name: 'Snapshots' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(screen.getByRole('button', { name: 'Dashboard' })).not.toHaveAttribute('aria-current');
  });

  it.each<{ badge: StatusBadgeInfo }>([
    { badge: getHostStatusBadge(EMPTY_HOST_SNAPSHOT, 'client-local-1') },
    {
      badge: getHostStatusBadge({ ...EMPTY_HOST_SNAPSHOT, state: 'hosting' }, 'client-local-1'),
    },
    {
      badge: getHostStatusBadge(
        {
          ...EMPTY_HOST_SNAPSHOT,
          state: 'idle',
          lock: {
            ownerId: 'client-friend-2',
            ownerName: 'Rohan',
            epoch: 4,
            leaseExpiresAt: '2026-12-23T12:15:00Z',
            state: 'hosting',
            serverDateIso: '2026-12-23T12:10:00Z',
          },
        },
        'client-local-1',
      ),
    },
    {
      badge: getHostStatusBadge({ ...EMPTY_HOST_SNAPSHOT, state: 'uploading' }, 'client-local-1'),
    },
    {
      badge: getHostStatusBadge(
        { ...EMPTY_HOST_SNAPSHOT, state: 'upload_failed' },
        'client-local-1',
      ),
    },
    {
      badge: getHostStatusBadge({ ...EMPTY_HOST_SNAPSHOT, state: 'fenced' }, 'client-local-1'),
    },
  ])('renders status pill "$badge.label" with variant "$badge.variant"', ({ badge }) => {
    render(
      <Sidebar
        worlds={TWO_WORLDS}
        activeWorldId="survival-smp"
        activeView="dashboard"
        status={badge}
        displayName="Kaushik"
        onSelectWorld={vi.fn()}
        onSelectView={vi.fn()}
      />,
    );

    const pill = screen.getByRole('status');
    expect(pill).toHaveTextContent(badge.label);
    expect(pill).toHaveAttribute('data-status-variant', badge.variant);
    expect(screen.getByText('Kaushik')).toBeInTheDocument();
  });

  it('triggers onCheckForUpdates and shows Checking... disabled state when checkingUpdates is true', async () => {
    const user = userEvent.setup();
    const onCheckForUpdates = vi.fn();

    const { rerender } = render(
      <Sidebar
        worlds={TWO_WORLDS}
        activeWorldId="survival-smp"
        activeView="dashboard"
        status={{ label: 'Idle', variant: 'idle' }}
        displayName="Kaushik"
        onSelectWorld={vi.fn()}
        onSelectView={vi.fn()}
        onCheckForUpdates={onCheckForUpdates}
      />,
    );

    await user.click(screen.getByRole('button', { name: /Kaushik/i }));

    const checkBtn = screen.getByRole('button', { name: 'Check for Updates' });
    expect(checkBtn).toBeEnabled();
    await user.click(checkBtn);
    expect(onCheckForUpdates).toHaveBeenCalledTimes(1);

    rerender(
      <Sidebar
        worlds={TWO_WORLDS}
        activeWorldId="survival-smp"
        activeView="dashboard"
        status={{ label: 'Idle', variant: 'idle' }}
        displayName="Kaushik"
        onSelectWorld={vi.fn()}
        onSelectView={vi.fn()}
        checkingUpdates
        onCheckForUpdates={onCheckForUpdates}
      />,
    );

    const checkingBtn = screen.getByRole('button', { name: 'Checking...' });
    expect(checkingBtn).toBeDisabled();
  });

  it('renders up-to-date message when updateAvailable is false', async () => {
    const user = userEvent.setup();
    const upToDateInfo: IpcUpdateInfo = {
      currentVersion: '0.1.0',
      latestVersion: '0.1.0',
      updateAvailable: false,
      releaseUrl: 'https://github.com/kaushik/worldpass/releases/tag/v0.1.0',
      downloadUrl: null,
      assetName: null,
      releaseNotes: null,
      publishedAt: null,
      checkedAt: '2026-12-25T12:00:00.000Z',
    };

    render(
      <Sidebar
        worlds={TWO_WORLDS}
        activeWorldId="survival-smp"
        activeView="dashboard"
        status={{ label: 'Idle', variant: 'idle' }}
        displayName="Kaushik"
        onSelectWorld={vi.fn()}
        onSelectView={vi.fn()}
        updateInfo={upToDateInfo}
      />,
    );

    await user.click(screen.getByRole('button', { name: /Kaushik/i }));

    expect(screen.getByText('Up to date (v0.1.0)')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Download Update' })).not.toBeInTheDocument();
  });

  it('renders no-releases-published message when updateAvailable is false and noReleaseFound is true', async () => {
    const user = userEvent.setup();
    const noReleaseInfo: IpcUpdateInfo = {
      currentVersion: '0.2.0',
      latestVersion: '0.2.0',
      updateAvailable: false,
      noReleaseFound: true,
      releaseUrl: 'https://github.com/kaushik/worldpass/releases',
      downloadUrl: null,
      assetName: null,
      releaseNotes: null,
      publishedAt: null,
      checkedAt: '2026-12-25T12:00:00.000Z',
    };

    render(
      <Sidebar
        worlds={TWO_WORLDS}
        activeWorldId="survival-smp"
        activeView="dashboard"
        status={{ label: 'Idle', variant: 'idle' }}
        displayName="Kaushik"
        onSelectWorld={vi.fn()}
        onSelectView={vi.fn()}
        updateInfo={noReleaseInfo}
      />,
    );

    await user.click(screen.getByRole('button', { name: /Kaushik/i }));

    expect(screen.getByText('No releases published yet (v0.2.0)')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Download Update' })).not.toBeInTheDocument();
  });

  it('renders available update, invokes onDownloadUpdate with downloadUrl or releaseUrl fallback, and warns when sessionActive', async () => {
    const user = userEvent.setup();
    const onDownloadUpdate = vi.fn();

    const updateWithAsset: IpcUpdateInfo = {
      currentVersion: '0.1.0',
      latestVersion: '0.2.0',
      updateAvailable: true,
      releaseUrl: 'https://github.com/kaushik/worldpass/releases/tag/v0.2.0',
      downloadUrl: 'https://github.com/kaushik/worldpass/releases/download/v0.2.0/WorldPass.dmg',
      assetName: 'WorldPass.dmg',
      releaseNotes: null,
      publishedAt: '2026-12-25T10:00:00.000Z',
      checkedAt: '2026-12-25T12:00:00.000Z',
    };

    const { rerender } = render(
      <Sidebar
        worlds={TWO_WORLDS}
        activeWorldId="survival-smp"
        activeView="dashboard"
        status={{ label: 'Hosting', variant: 'hosting' }}
        displayName="Kaushik"
        onSelectWorld={vi.fn()}
        onSelectView={vi.fn()}
        updateInfo={updateWithAsset}
        sessionActive
        onDownloadUpdate={onDownloadUpdate}
      />,
    );

    await user.click(screen.getByRole('button', { name: /Kaushik/i }));

    expect(screen.getByText('Update available: v0.2.0')).toBeInTheDocument();
    expect(screen.getByText('Stop & Upload before installing.')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Download Update' }));
    expect(onDownloadUpdate).toHaveBeenCalledWith(
      'https://github.com/kaushik/worldpass/releases/download/v0.2.0/WorldPass.dmg',
    );

    const updateFallbackOnly: IpcUpdateInfo = {
      ...updateWithAsset,
      downloadUrl: null,
    };

    rerender(
      <Sidebar
        worlds={TWO_WORLDS}
        activeWorldId="survival-smp"
        activeView="dashboard"
        status={{ label: 'Idle', variant: 'idle' }}
        displayName="Kaushik"
        onSelectWorld={vi.fn()}
        onSelectView={vi.fn()}
        updateInfo={updateFallbackOnly}
        sessionActive={false}
        onDownloadUpdate={onDownloadUpdate}
      />,
    );

    expect(screen.queryByText('Stop & Upload before installing.')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Download Update' }));
    expect(onDownloadUpdate).toHaveBeenLastCalledWith(
      'https://github.com/kaushik/worldpass/releases/tag/v0.2.0',
    );
  });

  it('renders auto-install states (Download & Install, progress bar, Restart to Update) when canAutoInstall is true', async () => {
    const user = userEvent.setup();
    const onDownloadAndInstall = vi.fn();
    const onRestartToUpdate = vi.fn();

    const autoInstallInfo: IpcUpdateInfo = {
      currentVersion: '0.1.0',
      latestVersion: '0.2.0',
      updateAvailable: true,
      releaseUrl: 'https://github.com/kaushik/worldpass/releases/tag/v0.2.0',
      downloadUrl: 'https://github.com/kaushik/worldpass/releases/download/v0.2.0/WorldPass.zip',
      assetName: 'WorldPass.zip',
      releaseNotes: null,
      publishedAt: '2026-12-25T10:00:00.000Z',
      checkedAt: '2026-12-25T12:00:00.000Z',
      canAutoInstall: true,
    };

    const { container, rerender } = render(
      <Sidebar
        worlds={TWO_WORLDS}
        activeWorldId="survival-smp"
        activeView="dashboard"
        status={{ label: 'Idle', variant: 'idle' }}
        displayName="Kaushik"
        onSelectWorld={vi.fn()}
        onSelectView={vi.fn()}
        updateInfo={autoInstallInfo}
        updateProgress={null}
        onDownloadAndInstall={onDownloadAndInstall}
        onRestartToUpdate={onRestartToUpdate}
      />,
    );

    await user.click(screen.getByRole('button', { name: /Kaushik/i }));

    // Initial state: Download & Install button
    const downloadInstallBtn = screen.getByRole('button', { name: 'Download & Install' });
    expect(downloadInstallBtn).toBeEnabled();
    await user.click(downloadInstallBtn);
    expect(onDownloadAndInstall).toHaveBeenCalledTimes(1);

    // Downloading stage: progress label + progress bar
    const downloadingProgress: IpcUpdateProgress = {
      stage: 'downloading',
      percent: 45,
    };
    rerender(
      <Sidebar
        worlds={TWO_WORLDS}
        activeWorldId="survival-smp"
        activeView="dashboard"
        status={{ label: 'Idle', variant: 'idle' }}
        displayName="Kaushik"
        onSelectWorld={vi.fn()}
        onSelectView={vi.fn()}
        updateInfo={autoInstallInfo}
        updateProgress={downloadingProgress}
        onDownloadAndInstall={onDownloadAndInstall}
        onRestartToUpdate={onRestartToUpdate}
      />,
    );

    expect(screen.getByText('Downloading... 45%')).toBeInTheDocument();
    const progressBar = container.querySelector('.shell-update-progress');
    const progressFill = container.querySelector('.shell-update-progress-fill');
    expect(progressBar).not.toBeNull();
    expect(progressFill).toHaveStyle({ width: '45%' });

    // Verifying and extracting stages
    rerender(
      <Sidebar
        worlds={TWO_WORLDS}
        activeWorldId="survival-smp"
        activeView="dashboard"
        status={{ label: 'Idle', variant: 'idle' }}
        displayName="Kaushik"
        onSelectWorld={vi.fn()}
        onSelectView={vi.fn()}
        updateInfo={autoInstallInfo}
        updateProgress={{ stage: 'verifying', percent: 100 }}
        onDownloadAndInstall={onDownloadAndInstall}
        onRestartToUpdate={onRestartToUpdate}
      />,
    );
    expect(screen.getByText('Verifying checksum...')).toBeInTheDocument();

    rerender(
      <Sidebar
        worlds={TWO_WORLDS}
        activeWorldId="survival-smp"
        activeView="dashboard"
        status={{ label: 'Idle', variant: 'idle' }}
        displayName="Kaushik"
        onSelectWorld={vi.fn()}
        onSelectView={vi.fn()}
        updateInfo={autoInstallInfo}
        updateProgress={{ stage: 'extracting', percent: null }}
        onDownloadAndInstall={onDownloadAndInstall}
        onRestartToUpdate={onRestartToUpdate}
      />,
    );
    expect(screen.getByText('Extracting update...')).toBeInTheDocument();

    // Ready stage: Restart to Update enabled when session inactive
    rerender(
      <Sidebar
        worlds={TWO_WORLDS}
        activeWorldId="survival-smp"
        activeView="dashboard"
        status={{ label: 'Idle', variant: 'idle' }}
        displayName="Kaushik"
        onSelectWorld={vi.fn()}
        onSelectView={vi.fn()}
        updateInfo={autoInstallInfo}
        updateProgress={{ stage: 'ready', percent: 100 }}
        sessionActive={false}
        onDownloadAndInstall={onDownloadAndInstall}
        onRestartToUpdate={onRestartToUpdate}
      />,
    );

    const restartBtn = screen.getByRole('button', { name: 'Restart to Update' });
    expect(restartBtn).toBeEnabled();
    await user.click(restartBtn);
    expect(onRestartToUpdate).toHaveBeenCalledTimes(1);

    // Ready stage while sessionActive: Restart to Update must be disabled
    rerender(
      <Sidebar
        worlds={TWO_WORLDS}
        activeWorldId="survival-smp"
        activeView="dashboard"
        status={{ label: 'Hosting', variant: 'hosting' }}
        displayName="Kaushik"
        onSelectWorld={vi.fn()}
        onSelectView={vi.fn()}
        updateInfo={autoInstallInfo}
        updateProgress={{ stage: 'ready', percent: 100 }}
        sessionActive
        onDownloadAndInstall={onDownloadAndInstall}
        onRestartToUpdate={onRestartToUpdate}
      />,
    );

    expect(screen.getByRole('button', { name: 'Restart to Update' })).toBeDisabled();
    expect(screen.getByText('Stop & Upload before installing.')).toBeInTheDocument();

    // Installing stage: Restart to Update disabled
    rerender(
      <Sidebar
        worlds={TWO_WORLDS}
        activeWorldId="survival-smp"
        activeView="dashboard"
        status={{ label: 'Idle', variant: 'idle' }}
        displayName="Kaushik"
        onSelectWorld={vi.fn()}
        onSelectView={vi.fn()}
        updateInfo={autoInstallInfo}
        updateProgress={{ stage: 'installing', percent: 100 }}
        sessionActive={false}
        onDownloadAndInstall={onDownloadAndInstall}
        onRestartToUpdate={onRestartToUpdate}
      />,
    );

    expect(screen.getByRole('button', { name: 'Restart to Update' })).toBeDisabled();
  });

  it('renders inline alert when updateError is set', async () => {
    const user = userEvent.setup();

    render(
      <Sidebar
        worlds={TWO_WORLDS}
        activeWorldId="survival-smp"
        activeView="dashboard"
        status={{ label: 'Idle', variant: 'idle' }}
        displayName="Kaushik"
        onSelectWorld={vi.fn()}
        onSelectView={vi.fn()}
        updateError="GitHub API rate limit exceeded"
      />,
    );

    await user.click(screen.getByRole('button', { name: /Kaushik/i }));

    expect(screen.getByRole('alert')).toHaveTextContent('GitHub API rate limit exceeded');
  });

  it('opens and closes the utility popover via toggle, Escape key, and outside click', async () => {
    const user = userEvent.setup();

    render(
      <div>
        <button type="button">Outside target</button>
        <Sidebar
          worlds={TWO_WORLDS}
          activeWorldId="survival-smp"
          activeView="dashboard"
          status={{ label: 'Idle', variant: 'idle' }}
          displayName="Kaushik"
          onSelectWorld={vi.fn()}
          onSelectView={vi.fn()}
        />
      </div>,
    );

    const trigger = screen.getByRole('button', { name: /Kaushik/i });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('button', { name: 'Check for Updates' })).not.toBeInTheDocument();

    // Open popover
    await user.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('Local Profile')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Check for Updates' })).toBeInTheDocument();

    // Dismiss via Escape key
    await user.keyboard('{Escape}');
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('button', { name: 'Check for Updates' })).not.toBeInTheDocument();

    // Reopen and dismiss via outside click
    await user.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    await user.click(screen.getByRole('button', { name: 'Outside target' }));
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('button', { name: 'Check for Updates' })).not.toBeInTheDocument();
  });

  it('switches views with 1-4 keyboard shortcuts and ignores editable inputs/selects', async () => {
    const user = userEvent.setup();
    const onSelectView = vi.fn();

    render(
      <div>
        <input aria-label="Sample input" />
        <Sidebar
          worlds={TWO_WORLDS}
          activeWorldId="survival-smp"
          activeView="dashboard"
          status={{ label: 'Idle', variant: 'idle' }}
          displayName="Kaushik"
          onSelectWorld={vi.fn()}
          onSelectView={onSelectView}
        />
      </div>,
    );

    await user.keyboard('2');
    expect(onSelectView).toHaveBeenLastCalledWith('console');

    await user.keyboard('3');
    expect(onSelectView).toHaveBeenLastCalledWith('snapshots');

    await user.keyboard('4');
    expect(onSelectView).toHaveBeenLastCalledWith('settings');

    await user.keyboard('1');
    expect(onSelectView).toHaveBeenLastCalledWith('dashboard');
    expect(onSelectView).toHaveBeenCalledTimes(4);

    // Typing digits inside an <input> must not trigger navigation
    onSelectView.mockClear();
    const input = screen.getByLabelText('Sample input');
    await user.click(input);
    await user.keyboard('1234');
    expect(onSelectView).not.toHaveBeenCalled();

    // Pressing digits while <select> has focus must not trigger navigation
    const worldSelect = screen.getByRole('combobox', { name: 'Active World' });
    worldSelect.focus();
    await user.keyboard('2');
    expect(onSelectView).not.toHaveBeenCalled();
  });

  it('renders the segmented XP status bar without any LVL text label', () => {
    const { container, rerender } = render(
      <Sidebar
        worlds={TWO_WORLDS}
        activeWorldId="survival-smp"
        activeView="dashboard"
        status={{ label: 'Hosting', variant: 'hosting' }}
        displayName="Kaushik"
        onSelectWorld={vi.fn()}
        onSelectView={vi.fn()}
      />,
    );

    const xpBar = container.querySelector('.xp-bar');
    expect(xpBar).not.toBeNull();
    expect(xpBar).toHaveAttribute('aria-hidden', 'true');
    expect(xpBar).toHaveAttribute('data-xp-variant', 'hosting');
    expect(container.querySelector('.xp-lvl-tag')).toBeNull();
    expect(screen.queryByText(/LVL/i)).not.toBeInTheDocument();

    rerender(
      <Sidebar
        worlds={TWO_WORLDS}
        activeWorldId="survival-smp"
        activeView="dashboard"
        status={{ label: 'Uploading', variant: 'uploading' }}
        displayName="Kaushik"
        onSelectWorld={vi.fn()}
        onSelectView={vi.fn()}
      />,
    );

    expect(container.querySelector('.xp-bar')).toHaveAttribute('data-xp-variant', 'diamond');
    expect(screen.queryByText(/LVL/i)).not.toBeInTheDocument();
  });
});

describe('AppShell', () => {
  it('renders sidebar, optional banner, children, and accessible toast when non-empty', () => {
    const { rerender } = render(
      <AppShell
        sidebar={<aside aria-label="Sidebar stub">Sidebar</aside>}
        banner={<div role="alert">Warning banner</div>}
        toastMessage="Address copied to clipboard"
      >
        <div>Dashboard content</div>
      </AppShell>,
    );

    expect(screen.getByLabelText('Sidebar stub')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Warning banner');
    expect(screen.getByText('Dashboard content')).toBeInTheDocument();

    const toast = screen.getByRole('status');
    expect(toast).toHaveTextContent('Address copied to clipboard');
    expect(toast).toHaveAttribute('aria-live', 'polite');

    rerender(
      <AppShell sidebar={<aside>Sidebar</aside>} toastMessage={null}>
        <div>Dashboard content</div>
      </AppShell>,
    );
    expect(screen.queryByRole('status')).not.toBeInTheDocument();

    rerender(
      <AppShell sidebar={<aside>Sidebar</aside>} toastMessage="">
        <div>Dashboard content</div>
      </AppShell>,
    );
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });
});

describe('useWorldPassState', () => {
  it('loads initial state and config on mount and tracks snapshot timestamp', async () => {
    const initialSnapshot: IpcHostControllerSnapshot = {
      ...EMPTY_HOST_SNAPSHOT,
      state: 'hosting',
      worldId: 'survival-smp',
    };
    const mock = createMockWorldPass({ initialSnapshot });

    const { result } = renderHook(() => useWorldPassState());

    expect(result.current.loading).toBe(true);

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });

    expect(mock.mocks.stateGet).toHaveBeenCalledTimes(1);
    expect(mock.mocks.configGetConfig).toHaveBeenCalledTimes(1);
    expect(result.current.snapshot).toEqual(initialSnapshot);
    expect(result.current.config).toEqual(DEFAULT_TEST_CONFIG);
    expect(result.current.error).toBeNull();
    expect(result.current.lastSnapshotAtMs).toBeGreaterThan(0);
  });

  it('subscribes to state, warning, and log streams with a 1,000-line log cap and cleans up on unmount', async () => {
    const mock = createMockWorldPass();
    const { result, unmount } = renderHook(() => useWorldPassState());

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });

    const prevSnapshotAt = result.current.lastSnapshotAtMs;
    const updatedSnapshot: IpcHostControllerSnapshot = {
      ...EMPTY_HOST_SNAPSHOT,
      state: 'uploading',
      worldId: 'survival-smp',
    };

    act(() => {
      mock.emitStateChange(updatedSnapshot);
    });

    expect(result.current.snapshot).toEqual(updatedSnapshot);
    expect(result.current.lastSnapshotAtMs).toBeGreaterThanOrEqual(prevSnapshotAt);

    act(() => {
      mock.emitWarning({ code: 'LEASE_RENEW_WARN', message: 'Lease renewal slow' });
    });
    expect(result.current.lastWarning).toEqual({
      code: 'LEASE_RENEW_WARN',
      message: 'Lease renewal slow',
    });

    act(() => {
      result.current.dismissWarning();
    });
    expect(result.current.lastWarning).toBeNull();

    act(() => {
      for (let i = 1; i <= 1050; i += 1) {
        mock.emitLog({
          source: 'minecraft',
          stream: 'stdout',
          line: `line-${i}`,
          timestamp: '2026-12-23T12:00:00Z',
        });
      }
    });

    await waitFor(() => {
      expect(result.current.logs).toHaveLength(1000);
    });
    expect(result.current.logs[0]?.line).toBe('line-51');
    expect(result.current.logs[0]?.id).toBe(51);
    expect(result.current.logs[999]?.line).toBe('line-1050');
    expect(result.current.logs[999]?.id).toBe(1050);

    act(() => {
      result.current.clearLogs();
    });
    expect(result.current.logs).toHaveLength(0);

    const updatedConfig = { ...DEFAULT_TEST_CONFIG, displayName: 'UpdatedUser' };
    mock.mocks.configGetConfig.mockResolvedValueOnce({ ok: true, data: updatedConfig });
    await act(async () => {
      await result.current.refreshConfig();
    });
    expect(result.current.config?.displayName).toBe('UpdatedUser');

    unmount();

    act(() => {
      mock.emitLog({
        source: 'system',
        stream: 'info',
        line: 'after-unmount',
        timestamp: '2026-12-23T12:01:00Z',
      });
      mock.emitWarning({ code: 'AFTER', message: 'Should be ignored' });
    });
  });

  it('captures initial load errors without crashing', async () => {
    const mock = createMockWorldPass();
    mock.mocks.stateGet.mockResolvedValueOnce({
      ok: false,
      error: { code: 'STATE_ERR', message: 'Failed to read controller state' },
    });

    const { result } = renderHook(() => useWorldPassState());

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });

    expect(result.current.error).toBe('Failed to read controller state');
  });
});
