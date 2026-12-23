// @vitest-environment jsdom
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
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

    expect(await screen.findByRole('button', { name: /Force Kill/i })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Force Kill/i }));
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
});
