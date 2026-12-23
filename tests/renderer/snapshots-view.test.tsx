// @vitest-environment jsdom

import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { IpcHostState, SnapshotEntry, SnapshotManifest } from '../../src/shared';
import { SnapshotsView } from '../../src/renderer/src/views/SnapshotsView';
import { createMockWorldPass } from './mock-worldpass';

const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);
const HASH_C = 'c'.repeat(64);

function makeSnapshot(overrides: Partial<SnapshotEntry> = {}): SnapshotEntry {
  return {
    snapshotId: 'snap-001',
    epoch: 1,
    createdAt: '2026-12-20T10:00:00.000Z',
    createdBy: 'Kaushik',
    sizeBytes: 1024 * 1024 * 12,
    sha256: HASH_A,
    pinned: false,
    driftFingerprint: {
      serverJarSha256: HASH_B,
      mods: [
        { filename: 'fabric-api.jar', sha256: HASH_C },
        { filename: 'lithium.jar', sha256: HASH_A },
      ],
    },
    ...overrides,
  };
}

function makeManifest(snapshots: SnapshotEntry[]): SnapshotManifest {
  return {
    schemaVersion: 1,
    worldId: 'survival-smp',
    snapshots,
    updatedAt: '2026-12-23T12:00:00.000Z',
  };
}

describe('SnapshotsView', () => {
  it('sorts snapshots newest-first by createdAt and tie-breaks by epoch descending', () => {
    createMockWorldPass();

    const oldest = makeSnapshot({
      snapshotId: 'snap-oldest',
      epoch: 1,
      createdAt: '2026-12-20T08:00:00.000Z',
    });
    const tieLowerEpoch = makeSnapshot({
      snapshotId: 'snap-tie-low',
      epoch: 3,
      createdAt: '2026-12-22T12:00:00.000Z',
    });
    const tieHigherEpoch = makeSnapshot({
      snapshotId: 'snap-tie-high',
      epoch: 4,
      createdAt: '2026-12-22T12:00:00.000Z',
    });
    const newest = makeSnapshot({
      snapshotId: 'snap-newest',
      epoch: 5,
      createdAt: '2026-12-23T09:00:00.000Z',
    });

    render(
      <SnapshotsView
        worldId="survival-smp"
        hostState="idle"
        snapshots={[oldest, tieLowerEpoch, newest, tieHigherEpoch]}
      />,
    );

    const rows = screen.getAllByRole('row').slice(1);
    expect(rows).toHaveLength(4);
    expect(within(rows[0]!).getByText('snap-newest')).toBeInTheDocument();
    expect(within(rows[1]!).getByText('snap-tie-high')).toBeInTheDocument();
    expect(within(rows[2]!).getByText('snap-tie-low')).toBeInTheDocument();
    expect(within(rows[3]!).getByText('snap-oldest')).toBeInTheDocument();
  });

  it('displays the retention counter and snapshot metadata badges', () => {
    createMockWorldPass();

    const entries: SnapshotEntry[] = [
      makeSnapshot({ snapshotId: 'snap-1', epoch: 1, pinned: true }),
      makeSnapshot({ snapshotId: 'snap-2', epoch: 2, pinned: false, driftFingerprint: null }),
      makeSnapshot({ snapshotId: 'snap-3', epoch: 3, pinned: true }),
      makeSnapshot({ snapshotId: 'snap-4', epoch: 4, pinned: false }),
      makeSnapshot({ snapshotId: 'snap-5', epoch: 5, pinned: false }),
    ];

    render(<SnapshotsView worldId="survival-smp" hostState="idle" snapshots={entries} />);

    expect(screen.getByText('3 / 10 unpinned')).toBeInTheDocument();
    expect(screen.getByText('2 pinned')).toBeInTheDocument();
    expect(screen.getByText('#5')).toBeInTheDocument();
    expect(screen.getByText('No fingerprint')).toBeInTheDocument();
    expect(screen.getAllByText('2 mods · jar bbbbbbbb').length).toBeGreaterThan(0);
    expect(screen.getAllByText('12.0 MB').length).toBeGreaterThan(0);
  });

  it('fetches snapshots via IPC when snapshots prop is omitted and reloads on Refresh', async () => {
    const user = userEvent.setup();
    const { mocks } = createMockWorldPass();
    const initial = [makeSnapshot({ snapshotId: 'snap-10', epoch: 10 })];
    const refreshed = [
      makeSnapshot({ snapshotId: 'snap-11', epoch: 11, createdAt: '2026-12-23T11:00:00.000Z' }),
      ...initial,
    ];

    mocks.snapshotsList
      .mockResolvedValueOnce({ ok: true, data: initial })
      .mockResolvedValueOnce({ ok: true, data: refreshed });

    render(<SnapshotsView worldId="survival-smp" hostState="idle" />);

    expect(await screen.findByText('snap-10')).toBeInTheDocument();
    expect(mocks.snapshotsList).toHaveBeenCalledWith({ worldId: 'survival-smp' });

    await user.click(screen.getByRole('button', { name: 'Refresh' }));

    expect(await screen.findByText('snap-11')).toBeInTheDocument();
    expect(mocks.snapshotsList).toHaveBeenCalledTimes(2);
  });

  it('toggles Pin / Unpin via IPC and updates the UI from the returned manifest', async () => {
    const user = userEvent.setup();
    const { mocks } = createMockWorldPass();
    const onNotify = vi.fn();

    const snap = makeSnapshot({ snapshotId: 'snap-020', epoch: 20, pinned: false });
    const pinnedSnap = { ...snap, pinned: true };

    mocks.snapshotsList.mockResolvedValueOnce({ ok: true, data: [snap] });
    mocks.snapshotsSetPinned
      .mockResolvedValueOnce({ ok: true, data: makeManifest([pinnedSnap]) })
      .mockResolvedValueOnce({ ok: true, data: makeManifest([snap]) });

    render(<SnapshotsView worldId="survival-smp" hostState="idle" onNotify={onNotify} />);

    expect(await screen.findByText('snap-020')).toBeInTheDocument();
    expect(screen.getByText('1 / 10 unpinned')).toBeInTheDocument();
    expect(screen.getByText('0 pinned')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Pin' }));

    await waitFor(() => {
      expect(mocks.snapshotsSetPinned).toHaveBeenCalledWith({
        worldId: 'survival-smp',
        snapshotId: 'snap-020',
        pinned: true,
      });
    });

    expect(await screen.findByText('Pinned')).toBeInTheDocument();
    expect(screen.getByText('0 / 10 unpinned')).toBeInTheDocument();
    expect(screen.getByText('1 pinned')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Unpin' }));

    await waitFor(() => {
      expect(mocks.snapshotsSetPinned).toHaveBeenCalledWith({
        worldId: 'survival-smp',
        snapshotId: 'snap-020',
        pinned: false,
      });
    });

    expect(await screen.findByText('Rolling')).toBeInTheDocument();
    expect(screen.getByText('1 / 10 unpinned')).toBeInTheDocument();
    expect(screen.getByText('0 pinned')).toBeInTheDocument();
    expect(onNotify).toHaveBeenCalledTimes(2);
  });

  it('edits and clears a snapshot note via inline editor and sends null when cleared', async () => {
    const user = userEvent.setup();
    const { mocks } = createMockWorldPass();

    const initial = makeSnapshot({ snapshotId: 'snap-030', epoch: 30, note: 'Old note' });
    const withNewNote = makeSnapshot({
      snapshotId: 'snap-030',
      epoch: 30,
      note: 'Before Ender Dragon',
    });
    const cleared = makeSnapshot({ snapshotId: 'snap-030', epoch: 30 });

    mocks.snapshotsList.mockResolvedValueOnce({ ok: true, data: [initial] });
    mocks.snapshotsUpdateNote
      .mockResolvedValueOnce({ ok: true, data: makeManifest([withNewNote]) })
      .mockResolvedValueOnce({ ok: true, data: makeManifest([cleared]) });

    render(<SnapshotsView worldId="survival-smp" hostState="idle" />);

    expect(await screen.findByText('Old note')).toBeInTheDocument();

    // Cancel path does not call IPC
    await user.click(screen.getByRole('button', { name: 'Edit Note' }));
    const input = screen.getByLabelText('Note for snap-030');
    expect(input).toHaveAttribute('maxLength', '280');
    await user.clear(input);
    await user.type(input, 'Unsaved draft');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(mocks.snapshotsUpdateNote).not.toHaveBeenCalled();
    expect(screen.getByText('Old note')).toBeInTheDocument();

    // Save updated note
    await user.click(screen.getByRole('button', { name: 'Edit Note' }));
    const input2 = screen.getByLabelText('Note for snap-030');
    await user.clear(input2);
    await user.type(input2, '  Before Ender Dragon  ');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(mocks.snapshotsUpdateNote).toHaveBeenCalledWith({
        worldId: 'survival-smp',
        snapshotId: 'snap-030',
        note: 'Before Ender Dragon',
      });
    });
    expect(await screen.findByText('Before Ender Dragon')).toBeInTheDocument();

    // Clear note -> sends null
    await user.click(screen.getByRole('button', { name: 'Edit Note' }));
    const input3 = screen.getByLabelText('Note for snap-030');
    await user.clear(input3);
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(mocks.snapshotsUpdateNote).toHaveBeenLastCalledWith({
        worldId: 'survival-smp',
        snapshotId: 'snap-030',
        note: null,
      });
    });
    expect(await screen.findByText('No note')).toBeInTheDocument();
  });

  it.each<IpcHostState>([
    'checking',
    'conflict',
    'downloading',
    'starting',
    'hosting',
    'stopping',
    'uploading',
    'upload_failed',
    'fenced',
  ])('disables Restore button when hostState is "%s"', (activeState) => {
    createMockWorldPass();
    const entry = makeSnapshot({ snapshotId: 'snap-040', epoch: 40 });

    render(<SnapshotsView worldId="survival-smp" hostState={activeState} snapshots={[entry]} />);

    expect(screen.getByRole('button', { name: 'Restore' })).toBeDisabled();
  });

  it.each<IpcHostState>(['idle', 'error'])(
    'enables Restore button when hostState is "%s"',
    (allowedState) => {
      createMockWorldPass();
      const entry = makeSnapshot({ snapshotId: 'snap-040', epoch: 40 });

      render(<SnapshotsView worldId="survival-smp" hostState={allowedState} snapshots={[entry]} />);

      expect(screen.getByRole('button', { name: 'Restore' })).toBeEnabled();
    },
  );

  it('disables Pin, Edit Note, and Restore across all rows while any snapshot action is in-flight', async () => {
    const user = userEvent.setup();
    const { mocks } = createMockWorldPass();

    const snap1 = makeSnapshot({
      snapshotId: 'snap-101',
      epoch: 101,
      createdAt: '2026-12-23T11:00:00.000Z',
    });
    const snap2 = makeSnapshot({
      snapshotId: 'snap-102',
      epoch: 102,
      createdAt: '2026-12-23T10:00:00.000Z',
    });

    let resolvePin!: (value: unknown) => void;
    const pinPromise = new Promise((resolve) => {
      resolvePin = resolve;
    });
    mocks.snapshotsSetPinned.mockImplementationOnce(() => pinPromise);

    render(<SnapshotsView worldId="survival-smp" hostState="idle" snapshots={[snap1, snap2]} />);

    const rows = screen.getAllByRole('row').slice(1);
    const row1 = rows[0]!;
    const row2 = rows[1]!;

    await user.click(within(row1).getByRole('button', { name: 'Pin' }));

    // Row 2 buttons must all be disabled while Row 1 is busy
    expect(within(row2).getByRole('button', { name: 'Pin' })).toBeDisabled();
    expect(within(row2).getByRole('button', { name: 'Edit Note' })).toBeDisabled();
    expect(within(row2).getByRole('button', { name: 'Restore' })).toBeDisabled();

    resolvePin({ ok: true, data: makeManifest([{ ...snap1, pinned: true }, snap2]) });

    await waitFor(() => {
      expect(within(row2).getByRole('button', { name: 'Pin' })).toBeEnabled();
    });
  });

  it('notifies onRestoringChange(true/false) around snapshot restore', async () => {
    const user = userEvent.setup();
    const { mocks } = createMockWorldPass();
    const onRestoringChange = vi.fn();
    const entry = makeSnapshot({ snapshotId: 'snap-099', epoch: 99 });

    mocks.snapshotsRestore.mockResolvedValueOnce({
      ok: true,
      data: { entry, backups: ['/mc/survival-smp/world.bak'] },
    });

    render(
      <SnapshotsView
        worldId="survival-smp"
        hostState="idle"
        snapshots={[entry]}
        onRestoringChange={onRestoringChange}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Restore' }));
    await user.click(screen.getByRole('button', { name: 'Confirm Restore' }));

    await waitFor(() => {
      expect(onRestoringChange).toHaveBeenNthCalledWith(1, true);
      expect(onRestoringChange).toHaveBeenNthCalledWith(2, false);
    });
  });

  it('requires confirmation before restoring and does not restore when cancelled', async () => {
    const user = userEvent.setup();
    const { mocks } = createMockWorldPass();
    const onNotify = vi.fn();
    const entry = makeSnapshot({ snapshotId: 'snap-042', epoch: 42 });

    mocks.snapshotsRestore.mockResolvedValueOnce({
      ok: true,
      data: { entry, backups: ['/mc/survival-smp/world.bak'] },
    });

    render(
      <SnapshotsView
        worldId="survival-smp"
        hostState="idle"
        snapshots={[entry]}
        onNotify={onNotify}
      />,
    );

    const restoreBtn = screen.getByRole('button', { name: 'Restore' });
    expect(restoreBtn).toBeEnabled();

    // Open confirmation dialog and cancel
    await user.click(restoreBtn);
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText(/overwrite your local world files/i)).toBeInTheDocument();
    expect(within(dialog).getByText(/\.bak/i)).toBeInTheDocument();
    expect(mocks.snapshotsRestore).not.toHaveBeenCalled();

    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(mocks.snapshotsRestore).not.toHaveBeenCalled();

    // Open confirmation dialog and confirm restore
    await user.click(screen.getByRole('button', { name: 'Restore' }));
    const dialogAgain = screen.getByRole('dialog');
    await user.click(within(dialogAgain).getByRole('button', { name: 'Confirm Restore' }));

    await waitFor(() => {
      expect(mocks.snapshotsRestore).toHaveBeenCalledWith({
        worldId: 'survival-smp',
        snapshotId: 'snap-042',
        backupExisting: true,
      });
    });

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(onNotify).toHaveBeenCalledWith(expect.stringContaining('snap-042'));
  });

  it('renders empty state and IPC error banners cleanly', async () => {
    const user = userEvent.setup();
    const { mocks } = createMockWorldPass();

    mocks.snapshotsList.mockResolvedValueOnce({ ok: true, data: [] }).mockResolvedValueOnce({
      ok: false,
      error: { code: 'STORAGE_ERROR', message: 'Failed to reach R2 bucket' },
    });

    render(<SnapshotsView worldId="survival-smp" hostState="idle" />);

    expect(await screen.findByText('No snapshots found')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Refresh' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Failed to reach R2 bucket');

    await user.click(within(alert).getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
