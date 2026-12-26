// @vitest-environment jsdom

import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IpcHostControllerSnapshot, LocalWorldEntry } from '../../src/shared';
import { EMPTY_HOST_SNAPSHOT } from '../../src/renderer/src/types';
import { DashboardView, type DashboardViewProps } from '../../src/renderer/src/views/DashboardView';
import { DEFAULT_TEST_CONFIG } from './mock-worldpass';

const ACTIVE_WORLD: LocalWorldEntry = DEFAULT_TEST_CONFIG.worlds[0]!;
const LOCAL_CLIENT_ID = DEFAULT_TEST_CONFIG.clientId;

function buildSnapshot(overrides: Partial<IpcHostControllerSnapshot>): IpcHostControllerSnapshot {
  return {
    ...EMPTY_HOST_SNAPSHOT,
    worldId: ACTIVE_WORLD.worldId,
    ...overrides,
  };
}

function renderDashboard(overrides?: Partial<DashboardViewProps>) {
  const onStartHosting = vi.fn();
  const onStopHosting = vi.fn();
  const onRetryUpload = vi.fn();
  const onRequestForceTakeover = vi.fn();
  const onResetSession = vi.fn();
  const onRefreshStatus = vi.fn();
  const onOpenForceKill = vi.fn();
  const onOpenConflict = vi.fn();
  const onOpenDrift = vi.fn();
  const onCopyAddress = vi.fn();

  const props: DashboardViewProps = {
    snapshot: buildSnapshot({}),
    activeWorld: ACTIVE_WORLD,
    clientId: LOCAL_CLIENT_ID,
    lastSnapshotAtMs: Date.now(),
    onStartHosting,
    onStopHosting,
    onRetryUpload,
    onRequestForceTakeover,
    onResetSession,
    onRefreshStatus,
    onOpenForceKill,
    onOpenConflict,
    onOpenDrift,
    onCopyAddress,
    ...overrides,
  };

  const view = render(<DashboardView {...props} />);
  return {
    ...view,
    callbacks: {
      onStartHosting,
      onStopHosting,
      onRetryUpload,
      onRequestForceTakeover,
      onResetSession,
      onRefreshStatus,
      onOpenForceKill,
      onOpenConflict,
      onOpenDrift,
      onCopyAddress,
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('DashboardView', () => {
  it('renders empty state when no active world is selected', () => {
    renderDashboard({ activeWorld: null });

    expect(
      screen.getByRole('heading', { level: 1, name: 'No World Selected' }),
    ).toBeInTheDocument();
    expect(screen.getByText(/Open Settings to configure a world/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start Hosting' })).toBeDisabled();
  });

  it('renders idle state and invokes onStartHosting when Start Hosting is clicked', () => {
    const { callbacks } = renderDashboard();

    expect(screen.getByRole('heading', { level: 1, name: 'Survival SMP' })).toBeInTheDocument();
    expect(screen.getByTestId('dashboard-status-badge')).toHaveTextContent('Idle');
    expect(screen.getByTestId('lock-owner')).toHaveTextContent('Unlocked / None');
    expect(screen.getByTestId('lease-countdown')).toHaveTextContent('No active lease');
    expect(screen.getByText('No snapshots yet')).toBeInTheDocument();
    expect(screen.queryByTestId('drift-status-badge')).not.toBeInTheDocument();

    const startBtn = screen.getByRole('button', { name: 'Start Hosting' });
    expect(startBtn).toBeEnabled();
    fireEvent.click(startBtn);
    expect(callbacks.onStartHosting).toHaveBeenCalledTimes(1);
  });

  it('renders hosting state with Stop & Upload, epoch badge, R2 lease countdown, and latest snapshot', () => {
    vi.useFakeTimers();
    const now = new Date('2026-12-23T10:00:00.000Z');
    vi.setSystemTime(now);

    const snapshot = buildSnapshot({
      state: 'hosting',
      serverReady: true,
      tunnelStatus: 'connected',
      tunnelAddress: 'smp-friends.gl.joinmc.link',
      lock: {
        ownerId: LOCAL_CLIENT_ID,
        ownerName: 'Kaushik',
        epoch: 7,
        leaseExpiresAt: '2026-12-23T10:02:00.000Z',
        state: 'hosting',
        serverDateIso: '2026-12-23T10:00:00.000Z',
      },
      latestMetadata: {
        schemaVersion: 1,
        worldId: 'survival-smp',
        displayName: 'Survival SMP',
        latestSnapshotId: 'snap-007',
        latestEpoch: 7,
        driftFingerprint: null,
        updatedAt: '2026-12-23T09:55:00.000Z',
      },
    });

    const { callbacks } = renderDashboard({
      snapshot,
      lastSnapshotAtMs: now.getTime(),
    });

    expect(screen.getByTestId('dashboard-status-badge')).toHaveTextContent('Hosting');
    expect(screen.getByTestId('lock-owner')).toHaveTextContent('Kaushik');
    expect(screen.getByTestId('lock-epoch')).toHaveTextContent('Epoch #7');
    expect(screen.getAllByText('Epoch #7')).toHaveLength(1);
    expect(screen.getByTestId('lease-countdown')).toHaveTextContent('2m 00s');
    expect(screen.getByTestId('latest-snapshot-id')).toHaveTextContent('snap-007');
    expect(screen.getByTestId('tunnel-status-badge')).toHaveTextContent('Connected');
    expect(screen.getByTestId('tunnel-address')).toHaveTextContent('smp-friends.gl.joinmc.link');

    const stopBtn = screen.getByRole('button', { name: 'Stop & Upload' });
    fireEvent.click(stopBtn);
    expect(callbacks.onStopHosting).toHaveBeenCalledTimes(1);
  });

  it('renders friend hosting state with disabled start button and Force Takeover callback', () => {
    const snapshot = buildSnapshot({
      state: 'idle',
      lock: {
        ownerId: 'client-friend-2',
        ownerName: 'Rohan',
        epoch: 12,
        leaseExpiresAt: '2026-12-23T10:01:30.000Z',
        state: 'hosting',
        serverDateIso: '2026-12-23T10:00:00.000Z',
      },
    });

    const { callbacks } = renderDashboard({ snapshot });

    expect(screen.getByTestId('dashboard-status-badge')).toHaveTextContent('Friend Hosting');
    expect(screen.getByRole('button', { name: 'Locked by Rohan' })).toBeDisabled();

    const takeoverBtn = screen.getByRole('button', { name: 'Force Takeover' });
    expect(takeoverBtn).toBeEnabled();
    fireEvent.click(takeoverBtn);
    expect(callbacks.onRequestForceTakeover).toHaveBeenCalledTimes(1);
  });

  it('renders upload_failed state with Retry Upload, lock-held banner, and error details', () => {
    const snapshot = buildSnapshot({
      state: 'upload_failed',
      lock: {
        ownerId: LOCAL_CLIENT_ID,
        ownerName: 'Kaushik',
        epoch: 4,
        leaseExpiresAt: '2026-12-23T10:01:45.000Z',
        state: 'uploading',
        serverDateIso: '2026-12-23T10:00:00.000Z',
      },
      lastError: {
        code: 'R2_UPLOAD_FAILED',
        message: 'Network timeout while uploading snapshot archive',
      },
    });

    const { callbacks } = renderDashboard({ snapshot });

    expect(screen.getByTestId('dashboard-status-badge')).toHaveTextContent('Retry Required');
    expect(screen.getByRole('alert')).toHaveTextContent('R2_UPLOAD_FAILED');
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Network timeout while uploading snapshot archive',
    );
    expect(screen.getByText(/Lock Safely Held/i)).toBeInTheDocument();

    const retryBtn = screen.getByRole('button', { name: 'Retry Upload' });
    fireEvent.click(retryBtn);
    expect(callbacks.onRetryUpload).toHaveBeenCalledTimes(1);
  });

  it('renders fenced state with warning and Reset Session action', () => {
    const snapshot = buildSnapshot({
      state: 'fenced',
      lastError: {
        code: 'LOCK_FENCED',
        message: 'Lease was taken over at epoch 9',
      },
    });

    const { callbacks } = renderDashboard({ snapshot });

    expect(screen.getByTestId('dashboard-status-badge')).toHaveTextContent('Fenced');
    expect(screen.getByText(/Lock lost — session fenced/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Start Hosting' })).not.toBeInTheDocument();

    const resetBtn = screen.getByRole('button', { name: 'Reset Session' });
    expect(resetBtn).toBeEnabled();
    fireEvent.click(resetBtn);
    expect(callbacks.onResetSession).toHaveBeenCalledTimes(1);
  });

  it('renders Force Kill Server escape hatch when stopping and stopTimedOut is true', () => {
    const snapshot = buildSnapshot({
      state: 'stopping',
      stopTimedOut: true,
    });

    const { callbacks } = renderDashboard({ snapshot });

    expect(screen.getByRole('button', { name: 'Stopping Server...' })).toBeDisabled();
    const forceKillBtn = screen.getByRole('button', { name: 'Force Kill Server' });
    expect(forceKillBtn).toBeEnabled();
    fireEvent.click(forceKillBtn);
    expect(callbacks.onOpenForceKill).toHaveBeenCalledTimes(1);
  });

  it('renders conflict state and triggers onOpenConflict', () => {
    const snapshot = buildSnapshot({
      state: 'conflict',
      conflict: {
        localSnapshotId: 'snap-004',
        localEpoch: 4,
        cloudSnapshotId: 'snap-005',
        cloudEpoch: 5,
        cloudUpdatedAt: '2026-12-23T09:50:00.000Z',
        cloudCreatedBy: 'Rohan',
      },
    });

    const { callbacks } = renderDashboard({ snapshot });

    expect(screen.getByTestId('dashboard-status-badge')).toHaveTextContent('Conflict');
    const resolveBtn = screen.getByRole('button', { name: 'Resolve Conflict' });
    fireEvent.click(resolveBtn);
    expect(callbacks.onOpenConflict).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['checking', 'Checking Lock...'],
    ['downloading', 'Downloading World...'],
    ['starting', 'Starting Server...'],
    ['stopping', 'Stopping Server...'],
    ['uploading', 'Uploading Snapshot...'],
  ] as const)('renders disabled transitional button for %s state', (state, expectedLabel) => {
    renderDashboard({ snapshot: buildSnapshot({ state }) });
    expect(screen.getByRole('button', { name: expectedLabel })).toBeDisabled();
  });

  it('omits drift badge when drift is null or matched, and renders conditional drift banner when drift is detected', () => {
    const { rerender, callbacks } = renderDashboard({
      snapshot: buildSnapshot({
        drift: null,
      }),
    });

    expect(screen.queryByTestId('drift-status-badge')).not.toBeInTheDocument();
    expect(screen.queryByRole('status', { name: 'Drift Detected' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Inspect Drift' })).not.toBeInTheDocument();

    rerender(
      <DashboardView
        snapshot={buildSnapshot({
          drift: {
            matches: true,
            jarChanged: false,
            addedMods: [],
            removedMods: [],
            changedMods: [],
          },
        })}
        activeWorld={ACTIVE_WORLD}
        clientId={LOCAL_CLIENT_ID}
        lastSnapshotAtMs={Date.now()}
        onStartHosting={callbacks.onStartHosting}
        onStopHosting={callbacks.onStopHosting}
        onRetryUpload={callbacks.onRetryUpload}
        onRequestForceTakeover={callbacks.onRequestForceTakeover}
        onOpenConflict={callbacks.onOpenConflict}
        onOpenDrift={callbacks.onOpenDrift}
        onCopyAddress={callbacks.onCopyAddress}
      />,
    );

    expect(screen.queryByTestId('drift-status-badge')).not.toBeInTheDocument();
    expect(screen.queryByRole('status', { name: 'Drift Detected' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Inspect Drift' })).not.toBeInTheDocument();

    rerender(
      <DashboardView
        snapshot={buildSnapshot({
          drift: {
            matches: false,
            jarChanged: true,
            addedMods: ['sodium.jar'],
            removedMods: [],
            changedMods: ['lithium.jar'],
          },
        })}
        activeWorld={ACTIVE_WORLD}
        clientId={LOCAL_CLIENT_ID}
        lastSnapshotAtMs={Date.now()}
        onStartHosting={callbacks.onStartHosting}
        onStopHosting={callbacks.onStopHosting}
        onRetryUpload={callbacks.onRetryUpload}
        onRequestForceTakeover={callbacks.onRequestForceTakeover}
        onOpenConflict={callbacks.onOpenConflict}
        onOpenDrift={callbacks.onOpenDrift}
        onCopyAddress={callbacks.onCopyAddress}
      />,
    );

    const driftBanner = screen.getByRole('status', { name: 'Drift Detected' });
    expect(driftBanner).toBeInTheDocument();
    expect(screen.getByTestId('drift-status-badge')).toHaveTextContent('Drift Detected');
    expect(
      screen.getByText(/server\.jar changed, 1 added mod, 1 changed mod/i),
    ).toBeInTheDocument();

    const inspectBtn = screen.getByRole('button', { name: 'Inspect Drift' });
    fireEvent.click(inspectBtn);
    expect(callbacks.onOpenDrift).toHaveBeenCalledTimes(1);
  });

  it('updates the main heading dynamically when activeWorld changes', () => {
    const { rerender, callbacks } = renderDashboard({ activeWorld: ACTIVE_WORLD });

    expect(screen.getByRole('heading', { level: 1, name: 'Survival SMP' })).toBeInTheDocument();

    const secondWorld: LocalWorldEntry = {
      ...ACTIVE_WORLD,
      worldId: 'skyblock-co-op',
      displayName: 'Skyblock Co-op',
    };

    rerender(
      <DashboardView
        snapshot={buildSnapshot({ worldId: secondWorld.worldId })}
        activeWorld={secondWorld}
        clientId={LOCAL_CLIENT_ID}
        lastSnapshotAtMs={Date.now()}
        onStartHosting={callbacks.onStartHosting}
        onStopHosting={callbacks.onStopHosting}
        onRetryUpload={callbacks.onRetryUpload}
        onRequestForceTakeover={callbacks.onRequestForceTakeover}
      />,
    );

    expect(screen.getByRole('heading', { level: 1, name: 'Skyblock Co-op' })).toBeInTheDocument();

    const unnamedWorld: LocalWorldEntry = {
      ...secondWorld,
      displayName: undefined,
    };

    rerender(
      <DashboardView
        snapshot={buildSnapshot({ worldId: unnamedWorld.worldId })}
        activeWorld={unnamedWorld}
        clientId={LOCAL_CLIENT_ID}
        lastSnapshotAtMs={Date.now()}
        onStartHosting={callbacks.onStartHosting}
        onStopHosting={callbacks.onStopHosting}
        onRetryUpload={callbacks.onRetryUpload}
        onRequestForceTakeover={callbacks.onRequestForceTakeover}
      />,
    );

    expect(screen.getByRole('heading', { level: 1, name: 'skyblock-co-op' })).toBeInTheDocument();
  });

  it('copies tunnel address via onCopyAddress or navigator.clipboard fallback and handles clipboard failure', async () => {
    const address = 'smp-friends.gl.joinmc.link';
    const { callbacks, unmount } = renderDashboard({
      snapshot: buildSnapshot({
        tunnelStatus: 'connected',
        tunnelAddress: address,
      }),
    });

    fireEvent.click(screen.getByRole('button', { name: 'Copy Address' }));
    expect(callbacks.onCopyAddress).toHaveBeenCalledWith(address);
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeInTheDocument();

    unmount();

    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    const view2 = render(
      <DashboardView
        snapshot={buildSnapshot({
          tunnelStatus: 'connected',
          tunnelAddress: address,
        })}
        activeWorld={ACTIVE_WORLD}
        clientId={LOCAL_CLIENT_ID}
        lastSnapshotAtMs={Date.now()}
        onStartHosting={vi.fn()}
        onStopHosting={vi.fn()}
        onRetryUpload={vi.fn()}
        onRequestForceTakeover={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Copy Address' }));
    expect(writeText).toHaveBeenCalledWith(address);
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeInTheDocument();

    view2.unmount();

    // Clipboard failure must not show "Copied"
    const failingWriteText = vi.fn().mockRejectedValue(new Error('Clipboard permission denied'));
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: failingWriteText },
      configurable: true,
    });

    render(
      <DashboardView
        snapshot={buildSnapshot({
          tunnelStatus: 'connected',
          tunnelAddress: address,
        })}
        activeWorld={ACTIVE_WORLD}
        clientId={LOCAL_CLIENT_ID}
        lastSnapshotAtMs={Date.now()}
        onStartHosting={vi.fn()}
        onStopHosting={vi.fn()}
        onRetryUpload={vi.fn()}
        onRequestForceTakeover={vi.fn()}
      />,
    );

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy Address' }));
    });
    expect(failingWriteText).toHaveBeenCalledWith(address);
    expect(screen.getByRole('button', { name: 'Copy Address' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Copied' })).not.toBeInTheDocument();
  });

  it('ticks R2 lease countdown every second and cleans up interval on unmount', () => {
    vi.useFakeTimers();
    const startNow = new Date('2026-12-23T10:00:00.000Z');
    vi.setSystemTime(startNow);

    const clearIntervalSpy = vi.spyOn(window, 'clearInterval');

    const snapshot = buildSnapshot({
      state: 'hosting',
      lock: {
        ownerId: LOCAL_CLIENT_ID,
        ownerName: 'Kaushik',
        epoch: 3,
        leaseExpiresAt: '2026-12-23T10:00:10.000Z',
        state: 'hosting',
        serverDateIso: '2026-12-23T10:00:00.000Z',
      },
    });

    const { unmount } = renderDashboard({
      snapshot,
      lastSnapshotAtMs: startNow.getTime(),
    });

    expect(screen.getByTestId('lease-countdown')).toHaveTextContent('10s');

    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(screen.getByTestId('lease-countdown')).toHaveTextContent('7s');

    act(() => {
      vi.advanceTimersByTime(8000);
    });
    expect(screen.getByTestId('lease-countdown')).toHaveTextContent('Expired');

    unmount();
    expect(clearIntervalSpy).toHaveBeenCalled();
  });

  it('renders Refresh Status button in idle and error states when activeWorld is present and disables it when busy', () => {
    const { callbacks, rerender } = renderDashboard({
      snapshot: buildSnapshot({ state: 'idle' }),
      busy: false,
    });

    const refreshBtn = screen.getByRole('button', { name: 'Refresh Status' });
    expect(refreshBtn).toBeEnabled();
    fireEvent.click(refreshBtn);
    expect(callbacks.onRefreshStatus).toHaveBeenCalledTimes(1);

    // Disabled when busy
    rerender(
      <DashboardView
        snapshot={buildSnapshot({ state: 'error' })}
        activeWorld={ACTIVE_WORLD}
        clientId={LOCAL_CLIENT_ID}
        lastSnapshotAtMs={Date.now()}
        onStartHosting={callbacks.onStartHosting}
        onStopHosting={callbacks.onStopHosting}
        onRetryUpload={callbacks.onRetryUpload}
        onRequestForceTakeover={callbacks.onRequestForceTakeover}
        onRefreshStatus={callbacks.onRefreshStatus}
        busy
      />,
    );
    expect(screen.getByRole('button', { name: 'Refresh Status' })).toBeDisabled();

    // Hidden when activeWorld is null
    rerender(
      <DashboardView
        snapshot={buildSnapshot({ state: 'idle' })}
        activeWorld={null}
        clientId={LOCAL_CLIENT_ID}
        lastSnapshotAtMs={Date.now()}
        onStartHosting={callbacks.onStartHosting}
        onStopHosting={callbacks.onStopHosting}
        onRetryUpload={callbacks.onRetryUpload}
        onRequestForceTakeover={callbacks.onRequestForceTakeover}
        onRefreshStatus={callbacks.onRefreshStatus}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Refresh Status' })).not.toBeInTheDocument();

    // Hidden when hosting or fenced
    rerender(
      <DashboardView
        snapshot={buildSnapshot({ state: 'hosting' })}
        activeWorld={ACTIVE_WORLD}
        clientId={LOCAL_CLIENT_ID}
        lastSnapshotAtMs={Date.now()}
        onStartHosting={callbacks.onStartHosting}
        onStopHosting={callbacks.onStopHosting}
        onRetryUpload={callbacks.onRetryUpload}
        onRequestForceTakeover={callbacks.onRequestForceTakeover}
        onRefreshStatus={callbacks.onRefreshStatus}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Refresh Status' })).not.toBeInTheDocument();

    rerender(
      <DashboardView
        snapshot={buildSnapshot({ state: 'fenced' })}
        activeWorld={ACTIVE_WORLD}
        clientId={LOCAL_CLIENT_ID}
        lastSnapshotAtMs={Date.now()}
        onStartHosting={callbacks.onStartHosting}
        onStopHosting={callbacks.onStopHosting}
        onRetryUpload={callbacks.onRetryUpload}
        onRequestForceTakeover={callbacks.onRequestForceTakeover}
        onRefreshStatus={callbacks.onRefreshStatus}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Refresh Status' })).not.toBeInTheDocument();
  });
});
