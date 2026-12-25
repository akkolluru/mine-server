// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/renderer/src/App';
import { EMPTY_HOST_SNAPSHOT } from '../../src/renderer/src/types';
import { createMockWorldPass, DEFAULT_TEST_CONFIG } from './mock-worldpass';

describe('App integration', () => {
  it('navigates across Dashboard, Live Console, Snapshots, and Settings views', async () => {
    createMockWorldPass();
    const user = userEvent.setup();

    render(<App />);

    expect(await screen.findByRole('heading', { name: 'Survival SMP' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Live Console' }));
    expect(screen.getByRole('heading', { name: 'Live Console' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Snapshots' }));
    expect(await screen.findByRole('heading', { name: /Snapshots/i })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Settings' }));
    expect(screen.getByRole('heading', { name: /Settings/i })).toBeInTheDocument();
  });

  it('switches worlds via the sidebar dropdown', async () => {
    const multiWorldConfig = {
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
    const handle = createMockWorldPass({ initialConfig: multiWorldConfig });
    handle.mocks.worldsSelectWorld.mockResolvedValueOnce({
      ok: true,
      data: { ...multiWorldConfig, activeWorldId: 'create-modded' },
    });

    const user = userEvent.setup();
    render(<App />);

    const switcher = await screen.findByLabelText('Active World');
    await user.selectOptions(switcher, 'create-modded');

    expect(handle.mocks.worldsSelectWorld).toHaveBeenCalledWith({ worldId: 'create-modded' });
    expect(await screen.findByRole('heading', { name: 'Create Modded' })).toBeInTheDocument();
  });

  it('opens EulaModal on EULA_NOT_ACCEPTED and retries start after acceptance', async () => {
    const handle = createMockWorldPass();
    handle.mocks.hostStart
      .mockResolvedValueOnce({
        ok: false,
        error: { code: 'EULA_NOT_ACCEPTED', message: 'eula.txt not accepted' },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: { ...EMPTY_HOST_SNAPSHOT, state: 'hosting' },
      });

    const user = userEvent.setup();
    render(<App />);

    const startBtn = await screen.findByRole('button', { name: /Start Hosting/i });
    await user.click(startBtn);

    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Accept EULA/i }));

    await waitFor(() => {
      expect(handle.mocks.hostAcceptEula).toHaveBeenCalledWith({ worldId: 'survival-smp' });
      expect(handle.mocks.hostStart).toHaveBeenCalledTimes(2);
    });
  });

  it('opens ConflictModal on conflict state and resolves via Use Cloud', async () => {
    const handle = createMockWorldPass();
    const user = userEvent.setup();
    render(<App />);

    await screen.findByRole('heading', { name: 'Survival SMP' });

    act(() => {
      handle.emitStateChange({
        ...EMPTY_HOST_SNAPSHOT,
        state: 'conflict',
        worldId: 'survival-smp',
        conflict: {
          localSnapshotId: 'snap-41',
          localEpoch: 41,
          cloudSnapshotId: 'snap-42',
          cloudEpoch: 42,
          cloudUpdatedAt: '2026-12-23T10:00:00Z',
          cloudCreatedBy: 'Rohan',
        },
      });
    });

    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Use Cloud/i }));

    expect(handle.mocks.hostResolveConflict).toHaveBeenCalledWith({ resolution: 'use_cloud' });
  });

  it('opens RetryUploadModal on upload_failed and ForceKillModal on stopTimedOut', async () => {
    const handle = createMockWorldPass();
    const user = userEvent.setup();
    render(<App />);

    await screen.findByRole('heading', { name: 'Survival SMP' });

    act(() => {
      handle.emitStateChange({
        ...EMPTY_HOST_SNAPSHOT,
        state: 'upload_failed',
        worldId: 'survival-smp',
        lastError: { code: 'STORAGE_TIMEOUT', message: 'Upload timed out' },
      });
    });

    const retryDialog = await screen.findByRole('dialog');
    expect(retryDialog).toHaveTextContent(/Upload timed out/i);
    await user.click(within(retryDialog).getByRole('button', { name: /^Retry Upload$/i }));
    expect(handle.mocks.hostRetryUpload).toHaveBeenCalledTimes(1);

    act(() => {
      handle.emitStateChange({
        ...EMPTY_HOST_SNAPSHOT,
        state: 'stopping',
        worldId: 'survival-smp',
        stopTimedOut: true,
      });
    });

    const forceKillDialog = await screen.findByRole('dialog');
    await user.click(within(forceKillDialog).getByRole('button', { name: /Force Kill/i }));
    expect(handle.mocks.hostForceKill).toHaveBeenCalledTimes(1);
  });

  it('closes DriftWarningModal without calling host.start when already hosting', async () => {
    const handle = createMockWorldPass({
      initialSnapshot: {
        ...EMPTY_HOST_SNAPSHOT,
        state: 'hosting',
        worldId: 'survival-smp',
        drift: {
          matches: false,
          jarChanged: true,
          addedMods: ['iris.jar'],
          removedMods: [],
          changedMods: [],
        },
      },
    });
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole('button', { name: /Inspect Drift/i }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Continue Anyway/i }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(handle.mocks.hostStart).not.toHaveBeenCalled();
  });

  it('resets modal dismissal flags when state transitions away and re-enters', async () => {
    const handle = createMockWorldPass();
    const user = userEvent.setup();
    render(<App />);

    await screen.findByRole('heading', { name: 'Survival SMP' });

    act(() => {
      handle.emitStateChange({
        ...EMPTY_HOST_SNAPSHOT,
        state: 'upload_failed',
        worldId: 'survival-smp',
        lastError: { code: 'STORAGE_TIMEOUT', message: 'First failure' },
      });
    });

    const firstDialog = await screen.findByRole('dialog');
    await user.click(within(firstDialog).getByRole('button', { name: /Dismiss/i }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    act(() => {
      handle.emitStateChange({ ...EMPTY_HOST_SNAPSHOT, state: 'idle', worldId: 'survival-smp' });
    });

    act(() => {
      handle.emitStateChange({
        ...EMPTY_HOST_SNAPSHOT,
        state: 'upload_failed',
        worldId: 'survival-smp',
        lastError: { code: 'STORAGE_TIMEOUT', message: 'Second failure' },
      });
    });

    expect(await screen.findByRole('dialog')).toHaveTextContent(/Second failure/i);
  });

  it('calls host.refreshStatus on initial mount and after switching worlds', async () => {
    const multiWorldConfig = {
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
    const handle = createMockWorldPass({ initialConfig: multiWorldConfig });
    handle.mocks.worldsSelectWorld.mockResolvedValueOnce({
      ok: true,
      data: { ...multiWorldConfig, activeWorldId: 'create-modded' },
    });

    const user = userEvent.setup();
    render(<App />);

    await waitFor(() => {
      expect(handle.mocks.hostRefreshStatus).toHaveBeenCalledWith({ worldId: 'survival-smp' });
    });

    const switcher = await screen.findByLabelText('Active World');
    await user.selectOptions(switcher, 'create-modded');

    await waitFor(() => {
      expect(handle.mocks.hostRefreshStatus).toHaveBeenCalledWith({ worldId: 'create-modded' });
    });
  });

  it('opens DriftWarningModal on DRIFT_DETECTED and retries host.start with allowDrift: true on Continue Anyway', async () => {
    const handle = createMockWorldPass();
    handle.mocks.hostStart
      .mockImplementationOnce(async () => {
        handle.emitStateChange({
          ...EMPTY_HOST_SNAPSHOT,
          state: 'idle',
          worldId: 'survival-smp',
          drift: {
            matches: false,
            jarChanged: true,
            addedMods: ['sodium.jar'],
            removedMods: [],
            changedMods: [],
          },
        });
        return {
          ok: false,
          error: { code: 'DRIFT_DETECTED', message: 'Local server files differ from cloud.' },
        };
      })
      .mockResolvedValueOnce({
        ok: true,
        data: { ...EMPTY_HOST_SNAPSHOT, state: 'hosting', worldId: 'survival-smp' },
      });

    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole('button', { name: /Start Hosting/i }));

    const driftDialog = await screen.findByRole('dialog');
    expect(driftDialog).toHaveTextContent(/sodium\.jar/i);

    await user.click(within(driftDialog).getByRole('button', { name: /Continue Anyway/i }));

    await waitFor(() => {
      expect(handle.mocks.hostStart).toHaveBeenNthCalledWith(2, {
        worldId: 'survival-smp',
        allowDrift: true,
      });
    });
  });

  it('calls host.cancelConflict when cancelling ConflictModal and disables world switching in conflict state', async () => {
    const handle = createMockWorldPass();
    const user = userEvent.setup();
    render(<App />);

    await screen.findByRole('heading', { name: 'Survival SMP' });

    act(() => {
      handle.emitStateChange({
        ...EMPTY_HOST_SNAPSHOT,
        state: 'conflict',
        worldId: 'survival-smp',
        conflict: {
          localSnapshotId: 'snap-41',
          localEpoch: 41,
          cloudSnapshotId: 'snap-42',
          cloudEpoch: 42,
          cloudUpdatedAt: '2026-12-23T10:00:00Z',
          cloudCreatedBy: 'Rohan',
        },
      });
    });

    const conflictDialog = await screen.findByRole('dialog');
    expect(screen.getByLabelText('Active World')).toBeDisabled();

    await user.click(within(conflictDialog).getByRole('button', { name: 'Cancel' }));

    await waitFor(() => {
      expect(handle.mocks.hostCancelConflict).toHaveBeenCalledTimes(1);
    });
  });

  it('invokes host.reset from Reset Session button when fenced and allows reopening ForceKillModal after Keep Waiting', async () => {
    const handle = createMockWorldPass();
    const user = userEvent.setup();
    render(<App />);

    await screen.findByRole('heading', { name: 'Survival SMP' });

    act(() => {
      handle.emitStateChange({
        ...EMPTY_HOST_SNAPSHOT,
        state: 'fenced',
        worldId: 'survival-smp',
      });
    });

    const resetBtn = await screen.findByRole('button', { name: 'Reset Session' });
    await user.click(resetBtn);
    expect(handle.mocks.hostReset).toHaveBeenCalledTimes(1);

    act(() => {
      handle.emitStateChange({
        ...EMPTY_HOST_SNAPSHOT,
        state: 'stopping',
        worldId: 'survival-smp',
        stopTimedOut: true,
      });
    });

    const forceKillDialog = await screen.findByRole('dialog');
    await user.click(within(forceKillDialog).getByRole('button', { name: /Keep Waiting/i }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    // Dashboard escape hatch reopens ForceKillModal
    const escapeBtn = screen.getByRole('button', { name: 'Force Kill Server' });
    await user.click(escapeBtn);
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });

  it('clears console logs when switching to another world', async () => {
    const multiWorldConfig = {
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
    const handle = createMockWorldPass({ initialConfig: multiWorldConfig });
    handle.mocks.worldsSelectWorld.mockResolvedValueOnce({
      ok: true,
      data: { ...multiWorldConfig, activeWorldId: 'create-modded' },
    });

    const user = userEvent.setup();
    render(<App />);

    await screen.findByRole('heading', { name: 'Survival SMP' });
    await user.click(screen.getByRole('button', { name: 'Live Console' }));

    act(() => {
      handle.emitLog({
        source: 'minecraft',
        stream: 'stdout',
        line: 'World A log line',
        timestamp: '2026-12-23T12:00:00Z',
      });
    });

    expect(await screen.findByText('World A log line')).toBeInTheDocument();

    const switcher = screen.getByLabelText('Active World');
    await user.selectOptions(switcher, 'create-modded');

    await waitFor(() => {
      expect(screen.queryByText('World A log line')).not.toBeInTheDocument();
    });
  });

  it('refreshes config after host.start, host.stop, and snapshot restore', async () => {
    const handle = createMockWorldPass();
    handle.mocks.hostStart.mockResolvedValueOnce({
      ok: true,
      data: { ...EMPTY_HOST_SNAPSHOT, state: 'hosting', worldId: 'survival-smp' },
    });
    handle.mocks.snapshotsList.mockResolvedValueOnce({
      ok: true,
      data: [
        {
          snapshotId: 'snap-050',
          epoch: 50,
          createdAt: '2026-12-23T10:00:00.000Z',
          createdBy: 'Kaushik',
          sizeBytes: 1024,
          sha256: 'a'.repeat(64),
          pinned: false,
          driftFingerprint: null,
        },
      ],
    });
    handle.mocks.snapshotsRestore.mockResolvedValueOnce({
      ok: true,
      data: { entry: { snapshotId: 'snap-050' }, backups: [] },
    });

    const user = userEvent.setup();
    render(<App />);

    await screen.findByRole('heading', { name: 'Survival SMP' });
    const initialCalls = handle.mocks.configGetConfig.mock.calls.length;

    // 1) host.start refreshes config
    await user.click(screen.getByRole('button', { name: /Start Hosting/i }));
    await waitFor(() => {
      expect(handle.mocks.configGetConfig.mock.calls.length).toBeGreaterThan(initialCalls);
    });
    const afterStartCalls = handle.mocks.configGetConfig.mock.calls.length;

    // 2) host.stop refreshes config
    act(() => {
      handle.emitStateChange({
        ...EMPTY_HOST_SNAPSHOT,
        state: 'hosting',
        worldId: 'survival-smp',
      });
    });
    await user.click(await screen.findByRole('button', { name: /Stop & Upload/i }));
    await waitFor(() => {
      expect(handle.mocks.configGetConfig.mock.calls.length).toBeGreaterThan(afterStartCalls);
    });
    const afterStopCalls = handle.mocks.configGetConfig.mock.calls.length;

    // 3) snapshot restore refreshes config
    act(() => {
      handle.emitStateChange({
        ...EMPTY_HOST_SNAPSHOT,
        state: 'idle',
        worldId: 'survival-smp',
      });
    });
    await user.click(screen.getByRole('button', { name: 'Snapshots' }));
    expect(await screen.findByText('snap-050')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Restore' }));
    await user.click(screen.getByRole('button', { name: 'Confirm Restore' }));

    await waitFor(() => {
      expect(handle.mocks.configGetConfig.mock.calls.length).toBeGreaterThan(afterStopCalls);
    });
  });

  it('handles DRIFT_DETECTED during forceTakeover and retries forceTakeover with allowDrift: true', async () => {
    const staleLock = {
      ownerId: 'client-friend',
      ownerName: 'Rohan',
      epoch: 4,
      leaseExpiresAt: '2026-12-23T10:02:00Z',
      state: 'hosting' as const,
      serverDateIso: '2026-12-23T10:10:00Z',
    };
    const handle = createMockWorldPass({
      initialSnapshot: {
        ...EMPTY_HOST_SNAPSHOT,
        state: 'idle',
        worldId: 'survival-smp',
        lock: staleLock,
      },
    });

    handle.mocks.hostForceTakeover
      .mockImplementationOnce(async () => {
        handle.emitStateChange({
          ...EMPTY_HOST_SNAPSHOT,
          state: 'idle',
          worldId: 'survival-smp',
          lock: staleLock,
          drift: {
            matches: false,
            jarChanged: true,
            addedMods: ['lithium.jar'],
            removedMods: [],
            changedMods: [],
          },
        });
        return {
          ok: false,
          error: { code: 'DRIFT_DETECTED', message: 'Local server files differ from cloud.' },
        };
      })
      .mockResolvedValueOnce({
        ok: true,
        data: { ...EMPTY_HOST_SNAPSHOT, state: 'hosting', worldId: 'survival-smp' },
      });

    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole('button', { name: /Force Takeover/i }));
    const takeoverDialog = await screen.findByRole('dialog');
    await user.click(within(takeoverDialog).getByRole('checkbox'));
    await user.click(within(takeoverDialog).getByRole('button', { name: /Force Takeover/i }));

    // ForceTakeoverModal closes and DriftWarningModal opens
    const driftDialog = await screen.findByTestId('drift-warning-modal');
    expect(driftDialog).toHaveTextContent(/lithium\.jar/i);

    await user.click(within(driftDialog).getByRole('button', { name: /Continue Anyway/i }));

    await waitFor(() => {
      expect(handle.mocks.hostForceTakeover).toHaveBeenNthCalledWith(2, {
        worldId: 'survival-smp',
        allowDrift: true,
      });
    });
    expect(handle.mocks.hostStart).not.toHaveBeenCalled();
  });

  it('handles EULA_NOT_ACCEPTED during forceTakeover and retries forceTakeover after EULA acceptance', async () => {
    const staleLock = {
      ownerId: 'client-friend',
      ownerName: 'Rohan',
      epoch: 4,
      leaseExpiresAt: '2026-12-23T10:02:00Z',
      state: 'hosting' as const,
      serverDateIso: '2026-12-23T10:10:00Z',
    };
    const handle = createMockWorldPass({
      initialSnapshot: {
        ...EMPTY_HOST_SNAPSHOT,
        state: 'idle',
        worldId: 'survival-smp',
        lock: staleLock,
      },
    });

    handle.mocks.hostForceTakeover
      .mockResolvedValueOnce({
        ok: false,
        error: { code: 'EULA_NOT_ACCEPTED', message: 'eula.txt not accepted' },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: { ...EMPTY_HOST_SNAPSHOT, state: 'hosting', worldId: 'survival-smp' },
      });

    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole('button', { name: /Force Takeover/i }));
    const takeoverDialog = await screen.findByRole('dialog');
    await user.click(within(takeoverDialog).getByRole('checkbox'));
    await user.click(within(takeoverDialog).getByRole('button', { name: /Force Takeover/i }));

    const eulaDialog = await screen.findByRole('dialog', { name: /Accept Minecraft EULA/i });
    await user.click(within(eulaDialog).getByRole('button', { name: /Accept EULA/i }));

    await waitFor(() => {
      expect(handle.mocks.hostAcceptEula).toHaveBeenCalledWith({ worldId: 'survival-smp' });
      expect(handle.mocks.hostForceTakeover).toHaveBeenCalledTimes(2);
    });
    expect(handle.mocks.hostStart).not.toHaveBeenCalled();
  });

  it('does not swallow non-drift host.start errors into DriftWarningModal after a prior drift failure', async () => {
    const handle = createMockWorldPass({
      initialSnapshot: {
        ...EMPTY_HOST_SNAPSHOT,
        state: 'idle',
        worldId: 'survival-smp',
        drift: {
          matches: false,
          jarChanged: true,
          addedMods: ['sodium.jar'],
          removedMods: [],
          changedMods: [],
        },
      },
    });

    handle.mocks.hostStart.mockResolvedValueOnce({
      ok: false,
      error: { code: 'STORAGE_ERROR', message: 'R2 credentials missing' },
    });

    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole('button', { name: /Start Hosting/i }));

    expect(await screen.findByText('R2 credentials missing')).toBeInTheDocument();
    expect(screen.queryByTestId('drift-warning-modal')).not.toBeInTheDocument();
  });

  it('clears activeWorldId to null when deleting the last world instead of falling back to stale snapshot.worldId', async () => {
    const handle = createMockWorldPass({
      initialSnapshot: {
        ...EMPTY_HOST_SNAPSHOT,
        state: 'idle',
        worldId: 'survival-smp',
      },
    });
    handle.mocks.configSaveConfig.mockImplementationOnce(async (cfg) => ({
      ok: true,
      data: cfg,
    }));

    const user = userEvent.setup();
    render(<App />);

    expect(await screen.findByRole('heading', { name: 'Survival SMP' })).toBeInTheDocument();

    // Navigate to Settings and remove the last remaining world
    await user.click(screen.getByRole('button', { name: 'Settings' }));
    await user.click(screen.getByRole('button', { name: 'Remove' }));
    await user.click(screen.getByRole('button', { name: 'Confirm Remove' }));

    await waitFor(() => {
      expect(handle.mocks.configSaveConfig).toHaveBeenCalledTimes(1);
    });

    // Navigate back to Dashboard — must show No World Selected, not stale Survival SMP
    await user.click(screen.getByRole('button', { name: 'Dashboard' }));
    expect(
      await screen.findByRole('heading', { level: 1, name: 'No World Selected' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start Hosting' })).toBeDisabled();
  });

  it('disables Sidebar world switching and Settings forms while fenced', async () => {
    const handle = createMockWorldPass();
    const user = userEvent.setup();
    render(<App />);

    await screen.findByRole('heading', { name: 'Survival SMP' });

    act(() => {
      handle.emitStateChange({
        ...EMPTY_HOST_SNAPSHOT,
        state: 'fenced',
        worldId: 'survival-smp',
      });
    });

    expect(screen.getByLabelText('Active World')).toBeDisabled();

    await user.click(screen.getByRole('button', { name: 'Settings' }));
    expect(screen.getByLabelText('Display Name')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Save Profile' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Add World' })).toBeDisabled();
  });

  it('triggers host.refreshStatus when transitioning from non-idle back to idle and via manual Refresh Status button', async () => {
    const handle = createMockWorldPass();
    const user = userEvent.setup();
    render(<App />);

    await waitFor(() => {
      expect(handle.mocks.hostRefreshStatus).toHaveBeenCalledWith({ worldId: 'survival-smp' });
    });
    handle.mocks.hostRefreshStatus.mockClear();

    // Transition into fenced, then back to idle (e.g. after reset)
    act(() => {
      handle.emitStateChange({
        ...EMPTY_HOST_SNAPSHOT,
        state: 'fenced',
        worldId: 'survival-smp',
      });
    });
    expect(handle.mocks.hostRefreshStatus).not.toHaveBeenCalled();

    act(() => {
      handle.emitStateChange({
        ...EMPTY_HOST_SNAPSHOT,
        state: 'idle',
        worldId: 'survival-smp',
      });
    });

    await waitFor(() => {
      expect(handle.mocks.hostRefreshStatus).toHaveBeenCalledTimes(1);
      expect(handle.mocks.hostRefreshStatus).toHaveBeenCalledWith({ worldId: 'survival-smp' });
    });

    handle.mocks.hostRefreshStatus.mockClear();

    // Manual Refresh Status button on Dashboard
    await user.click(screen.getByRole('button', { name: 'Refresh Status' }));
    await waitFor(() => {
      expect(handle.mocks.hostRefreshStatus).toHaveBeenCalledTimes(1);
      expect(handle.mocks.hostRefreshStatus).toHaveBeenCalledWith({ worldId: 'survival-smp' });
    });
  });

  it('polls host.refreshStatus every 30s while a friend is hosting and cleans up when lock clears', async () => {
    vi.useFakeTimers();
    try {
      const handle = createMockWorldPass({
        initialSnapshot: {
          ...EMPTY_HOST_SNAPSHOT,
          state: 'idle',
          worldId: 'survival-smp',
          lock: {
            ownerId: 'client-friend',
            ownerName: 'Rohan',
            epoch: 5,
            leaseExpiresAt: '2026-12-23T10:02:00Z',
            state: 'hosting',
            serverDateIso: '2026-12-23T10:00:00Z',
          },
        },
      });

      const { unmount } = render(<App />);

      // Flush initial async state/config load
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(handle.mocks.hostRefreshStatus).toHaveBeenCalledWith({ worldId: 'survival-smp' });
      handle.mocks.hostRefreshStatus.mockClear();

      await act(async () => {
        vi.advanceTimersByTime(30_000);
      });
      expect(handle.mocks.hostRefreshStatus).toHaveBeenCalledTimes(1);
      expect(handle.mocks.hostRefreshStatus).toHaveBeenCalledWith({ worldId: 'survival-smp' });

      await act(async () => {
        vi.advanceTimersByTime(30_000);
      });
      expect(handle.mocks.hostRefreshStatus).toHaveBeenCalledTimes(2);

      // Clear lock -> polling must stop
      act(() => {
        handle.emitStateChange({
          ...EMPTY_HOST_SNAPSHOT,
          state: 'idle',
          worldId: 'survival-smp',
          lock: null,
        });
      });

      handle.mocks.hostRefreshStatus.mockClear();
      await act(async () => {
        vi.advanceTimersByTime(60_000);
      });
      expect(handle.mocks.hostRefreshStatus).not.toHaveBeenCalled();

      unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('triggers host.refreshStatus when updating active world R2 config or secrets in Settings', async () => {
    const handle = createMockWorldPass();
    handle.mocks.configSaveConfig.mockImplementation(async (cfg) => ({
      ok: true,
      data: cfg,
    }));

    const user = userEvent.setup();
    render(<App />);

    await waitFor(() => {
      expect(handle.mocks.hostRefreshStatus).toHaveBeenCalledWith({ worldId: 'survival-smp' });
    });
    handle.mocks.hostRefreshStatus.mockClear();

    await user.click(screen.getByRole('button', { name: 'Settings' }));

    // 1) Update R2 bucket on active world
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    const bucketInput = screen.getByLabelText('Edit R2 Bucket');
    await user.clear(bucketInput);
    await user.type(bucketInput, 'worldpass-smp-v2');
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));

    await waitFor(() => {
      expect(handle.mocks.hostRefreshStatus).toHaveBeenCalledWith({ worldId: 'survival-smp' });
    });

    handle.mocks.hostRefreshStatus.mockClear();

    // 2) Update credentials for active world
    fireEvent.change(screen.getByLabelText('R2 Access Key ID'), {
      target: { value: 'new-access-key' },
    });
    fireEvent.change(screen.getByLabelText('R2 Secret Access Key'), {
      target: { value: 'new-secret-key' },
    });
    await user.click(screen.getByRole('button', { name: 'Save Credentials' }));

    await waitFor(() => {
      expect(handle.mocks.hostRefreshStatus).toHaveBeenCalledWith({ worldId: 'survival-smp' });
    });
  });

  it('polls host.refreshStatus every 30s when snapshot.state is error with a remote lock', async () => {
    vi.useFakeTimers();
    try {
      const handle = createMockWorldPass({
        initialSnapshot: {
          ...EMPTY_HOST_SNAPSHOT,
          state: 'error',
          worldId: 'survival-smp',
          lock: {
            ownerId: 'client-friend',
            ownerName: 'Rohan',
            epoch: 6,
            leaseExpiresAt: '2026-12-23T10:02:00Z',
            state: 'hosting',
            serverDateIso: '2026-12-23T10:00:00Z',
          },
          lastError: { code: 'STORAGE_ERROR', message: 'Transient error' },
        },
      });

      const { unmount } = render(<App />);

      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(handle.mocks.hostRefreshStatus).toHaveBeenCalledWith({ worldId: 'survival-smp' });
      handle.mocks.hostRefreshStatus.mockClear();

      await act(async () => {
        vi.advanceTimersByTime(30_000);
      });
      expect(handle.mocks.hostRefreshStatus).toHaveBeenCalledTimes(1);
      expect(handle.mocks.hostRefreshStatus).toHaveBeenCalledWith({ worldId: 'survival-smp' });

      act(() => {
        handle.emitStateChange({
          ...EMPTY_HOST_SNAPSHOT,
          state: 'error',
          worldId: 'survival-smp',
          lock: null,
        });
      });

      handle.mocks.hostRefreshStatus.mockClear();
      await act(async () => {
        vi.advanceTimersByTime(60_000);
      });
      expect(handle.mocks.hostRefreshStatus).not.toHaveBeenCalled();

      unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('triggers host.refreshStatus after worlds.setSecrets succeeds when adding the first world with R2 credentials', async () => {
    const emptyConfig = {
      ...DEFAULT_TEST_CONFIG,
      activeWorldId: null,
      worlds: [],
    };
    const handle = createMockWorldPass({
      initialConfig: emptyConfig,
      initialSnapshot: { ...EMPTY_HOST_SNAPSHOT, state: 'idle', worldId: null },
    });
    handle.mocks.configSaveConfig.mockImplementationOnce(async (cfg) => ({
      ok: true,
      data: cfg,
    }));

    let resolveSecrets: ((value: { ok: true; data: null }) => void) | null = null;
    handle.mocks.worldsSetSecrets.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSecrets = resolve;
        }),
    );

    const user = userEvent.setup();
    render(<App />);

    await screen.findByRole('heading', { level: 1, name: 'No World Selected' });
    await user.click(screen.getByRole('button', { name: 'Settings' }));

    fireEvent.change(screen.getByLabelText('World ID (slug)'), {
      target: { value: 'first-world' },
    });
    fireEvent.change(screen.getByLabelText('Server Directory'), {
      target: { value: '/mc/first-world' },
    });
    fireEvent.change(screen.getByLabelText('R2 Account ID (optional)'), {
      target: { value: 'acc-first' },
    });
    fireEvent.change(screen.getByLabelText('R2 Bucket (optional)'), {
      target: { value: 'bucket-first' },
    });
    fireEvent.change(screen.getByLabelText('R2 Access Key ID (optional)'), {
      target: { value: 'first-key-id' },
    });
    fireEvent.change(screen.getByLabelText('R2 Secret Access Key (optional)'), {
      target: { value: 'first-secret-key' },
    });

    await user.click(screen.getByRole('button', { name: 'Add World' }));

    await waitFor(() => {
      expect(handle.mocks.worldsSetSecrets).toHaveBeenCalledWith({
        worldId: 'first-world',
        accessKeyId: 'first-key-id',
        secretAccessKey: 'first-secret-key',
      });
    });

    // Wait for the initial activeWorldId effect refresh (before secrets are saved) to settle, then clear
    await waitFor(() => {
      expect(handle.mocks.hostRefreshStatus).toHaveBeenCalledWith({ worldId: 'first-world' });
    });
    handle.mocks.hostRefreshStatus.mockClear();

    // Now complete worlds.setSecrets and verify handleSecretsUpdated triggers refreshStatus
    expect(resolveSecrets).not.toBeNull();
    act(() => {
      resolveSecrets?.({ ok: true, data: null });
    });

    await waitFor(() => {
      expect(handle.mocks.hostRefreshStatus).toHaveBeenCalledTimes(1);
      expect(handle.mocks.hostRefreshStatus).toHaveBeenCalledWith({ worldId: 'first-world' });
    });
  });
});

afterEach(() => {
  vi.useRealTimers();
});
