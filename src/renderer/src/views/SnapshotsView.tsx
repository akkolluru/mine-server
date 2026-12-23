/// <reference types="vite/client" />

import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactElement,
  type SyntheticEvent,
} from 'react';
import {
  MAX_UNPINNED_SNAPSHOTS,
  type DriftFingerprint,
  type IpcHostState,
  type SnapshotEntry,
} from '../../../shared';
import { formatBytes } from '../types';
import './SnapshotsView.css';

const NOTE_MAX_LENGTH = 280;

const RESTORE_DISABLED_STATES: ReadonlySet<IpcHostState> = new Set<IpcHostState>([
  'checking',
  'conflict',
  'downloading',
  'starting',
  'hosting',
  'stopping',
  'uploading',
  'upload_failed',
  'fenced',
]);

export interface SnapshotsViewProps {
  readonly worldId: string | null;
  readonly hostState: IpcHostState;
  readonly snapshots?: readonly SnapshotEntry[];
  readonly onSnapshotsChange?: (snapshots: SnapshotEntry[]) => void;
  readonly onNotify?: (message: string) => void;
  readonly onRestoringChange?: ((restoring: boolean) => void) | undefined;
  readonly onSnapshotRestored?: (() => void) | undefined;
}

interface ScopedSnapshotResult {
  readonly worldId: string;
  readonly entries: SnapshotEntry[];
  readonly error: string | null;
}

interface ScopedActionError {
  readonly worldId: string | null;
  readonly message: string;
}

interface ScopedEditingNote {
  readonly worldId: string | null;
  readonly snapshotId: string;
  readonly draft: string;
}

interface ScopedRestoreTarget {
  readonly worldId: string | null;
  readonly entry: SnapshotEntry;
}

/**
 * Sorts snapshots newest-first by `createdAt` descending, breaking ties by `epoch` descending.
 */
export function sortSnapshotsNewestFirst(entries: readonly SnapshotEntry[]): SnapshotEntry[] {
  return [...entries].sort((a, b) => {
    const timeA = Date.parse(a.createdAt);
    const timeB = Date.parse(b.createdAt);
    if (!Number.isNaN(timeA) && !Number.isNaN(timeB) && timeA !== timeB) {
      return timeB - timeA;
    }
    if (a.createdAt !== b.createdAt) {
      return b.createdAt.localeCompare(a.createdAt);
    }
    return b.epoch - a.epoch;
  });
}

function formatDriftSummary(drift: DriftFingerprint | null): string {
  if (drift === null) {
    return 'No fingerprint';
  }
  const modCount = drift.mods.length;
  const modLabel = `${modCount} ${modCount === 1 ? 'mod' : 'mods'}`;
  const jarPrefix = drift.serverJarSha256.slice(0, 8);
  return `${modLabel} · jar ${jarPrefix}`;
}

function formatTimestamp(isoTimestamp: string): string {
  const parsed = Date.parse(isoTimestamp);
  if (Number.isNaN(parsed)) {
    return isoTimestamp;
  }
  return new Date(parsed).toLocaleString();
}

export function SnapshotsView({
  worldId,
  hostState,
  snapshots,
  onSnapshotsChange,
  onNotify,
  onRestoringChange,
  onSnapshotRestored,
}: SnapshotsViewProps): ReactElement {
  const isControlled = snapshots !== undefined;

  const [uncontrolledResult, setUncontrolledResult] = useState<ScopedSnapshotResult | null>(null);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [actionError, setActionError] = useState<ScopedActionError | null>(null);
  const [busySnapshotId, setBusySnapshotId] = useState<string | null>(null);

  const [editingNote, setEditingNote] = useState<ScopedEditingNote | null>(null);
  const [savingNote, setSavingNote] = useState<boolean>(false);

  const [restoreState, setRestoreState] = useState<ScopedRestoreTarget | null>(null);
  const [restoring, setRestoring] = useState<boolean>(false);

  const [prevWorldId, setPrevWorldId] = useState<string | null>(worldId);
  if (prevWorldId !== worldId) {
    setPrevWorldId(worldId);
    setRefreshing(false);
    setBusySnapshotId(null);
    setSavingNote(false);
  }

  const currentWorldIdRef = useRef<string | null>(worldId);
  const listRequestIdRef = useRef<number>(0);
  const dialogRef = useRef<HTMLDialogElement | null>(null);

  const tableCaptionId = useId();
  const noteInputId = useId();
  const restoreDialogTitleId = useId();

  const editingSnapshotId =
    editingNote !== null && editingNote.worldId === worldId ? editingNote.snapshotId : null;
  const noteDraft =
    editingNote !== null && editingNote.worldId === worldId ? editingNote.draft : '';
  const restoreTarget =
    restoreState !== null && restoreState.worldId === worldId ? restoreState.entry : null;

  const currentWorldResult =
    !isControlled &&
    worldId !== null &&
    uncontrolledResult !== null &&
    uncontrolledResult.worldId === worldId
      ? uncontrolledResult
      : null;

  const initialLoading = !isControlled && worldId !== null && currentWorldResult === null;
  const loading = initialLoading || refreshing;

  const errorMessage =
    actionError !== null && actionError.worldId === worldId
      ? actionError.message
      : (currentWorldResult?.error ?? null);

  useEffect(() => {
    currentWorldIdRef.current = worldId;
    const requestId = listRequestIdRef.current + 1;
    listRequestIdRef.current = requestId;

    if (isControlled || worldId === null) {
      return;
    }

    let cancelled = false;

    window.worldpass.snapshots
      .list({ worldId })
      .then((result) => {
        if (cancelled || listRequestIdRef.current !== requestId) {
          return;
        }
        if (!result.ok) {
          setUncontrolledResult({
            worldId,
            entries: [],
            error: result.error.message,
          });
          return;
        }
        setUncontrolledResult({
          worldId,
          entries: sortSnapshotsNewestFirst(result.data),
          error: null,
        });
      })
      .catch((error: unknown) => {
        if (cancelled || listRequestIdRef.current !== requestId) {
          return;
        }
        setUncontrolledResult({
          worldId,
          entries: [],
          error: error instanceof Error ? error.message : 'Failed to load snapshots.',
        });
      });

    return () => {
      cancelled = true;
    };
  }, [isControlled, worldId]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || restoreTarget === null) {
      return;
    }

    if (typeof dialog.showModal === 'function') {
      if (!dialog.open) {
        dialog.showModal();
      }
    } else {
      dialog.setAttribute('open', '');
    }

    return () => {
      if (typeof dialog.close === 'function') {
        if (dialog.open) {
          dialog.close();
        }
      } else {
        dialog.removeAttribute('open');
      }
    };
  }, [restoreTarget]);

  const activeSnapshots = useMemo(() => {
    if (snapshots !== undefined) {
      return sortSnapshotsNewestFirst(snapshots);
    }
    if (currentWorldResult !== null) {
      return sortSnapshotsNewestFirst(currentWorldResult.entries);
    }
    return [];
  }, [currentWorldResult, snapshots]);

  const { pinnedCount, unpinnedCount } = useMemo(() => {
    let pinned = 0;
    for (const entry of activeSnapshots) {
      if (entry.pinned) {
        pinned += 1;
      }
    }
    return {
      pinnedCount: pinned,
      unpinnedCount: activeSnapshots.length - pinned,
    };
  }, [activeSnapshots]);

  const isRestoreDisabled = RESTORE_DISABLED_STATES.has(hostState);

  const setError = (message: string | null): void => {
    if (message === null) {
      setActionError(null);
      if (currentWorldResult !== null && currentWorldResult.error !== null) {
        setUncontrolledResult({
          worldId: currentWorldResult.worldId,
          entries: currentWorldResult.entries,
          error: null,
        });
      }
      return;
    }
    setActionError({ worldId, message });
  };

  const applyManifestSnapshots = (manifestSnapshots: readonly SnapshotEntry[]): void => {
    const next = sortSnapshotsNewestFirst(manifestSnapshots);
    if (!isControlled && worldId !== null) {
      setUncontrolledResult({ worldId, entries: next, error: null });
    }
    onSnapshotsChange?.(next);
  };

  const handleRefresh = async (): Promise<void> => {
    if (worldId === null || refreshing) {
      return;
    }

    const requestId = listRequestIdRef.current + 1;
    listRequestIdRef.current = requestId;
    setRefreshing(true);
    setActionError(null);

    try {
      const result = await window.worldpass.snapshots.list({ worldId });
      if (listRequestIdRef.current !== requestId) {
        return;
      }

      if (!result.ok) {
        setActionError({ worldId, message: result.error.message });
        return;
      }

      const sorted = sortSnapshotsNewestFirst(result.data);
      if (isControlled) {
        onSnapshotsChange?.(sorted);
      } else {
        setUncontrolledResult({ worldId, entries: sorted, error: null });
      }
    } catch (error) {
      if (listRequestIdRef.current !== requestId) {
        return;
      }
      setActionError({
        worldId,
        message: error instanceof Error ? error.message : 'Failed to load snapshots.',
      });
    } finally {
      if (listRequestIdRef.current === requestId) {
        setRefreshing(false);
      }
    }
  };

  const handleTogglePin = async (entry: SnapshotEntry): Promise<void> => {
    if (busySnapshotId !== null || restoring) {
      return;
    }
    const targetWorldId = worldId;
    setBusySnapshotId(entry.snapshotId);
    setActionError(null);

    try {
      const request =
        targetWorldId !== null
          ? { worldId: targetWorldId, snapshotId: entry.snapshotId, pinned: !entry.pinned }
          : { snapshotId: entry.snapshotId, pinned: !entry.pinned };

      const result = await window.worldpass.snapshots.setPinned(request);
      if (currentWorldIdRef.current !== targetWorldId) {
        return;
      }
      if (!result.ok) {
        setActionError({ worldId: targetWorldId, message: result.error.message });
        return;
      }

      applyManifestSnapshots(result.data.snapshots);
      onNotify?.(
        !entry.pinned
          ? `Pinned ${entry.snapshotId} (protected from auto-prune).`
          : `Unpinned ${entry.snapshotId}.`,
      );
    } catch (error) {
      if (currentWorldIdRef.current !== targetWorldId) {
        return;
      }
      setActionError({
        worldId: targetWorldId,
        message: error instanceof Error ? error.message : 'Failed to update pin status.',
      });
    } finally {
      if (currentWorldIdRef.current === targetWorldId) {
        setBusySnapshotId(null);
      }
    }
  };

  const handleStartEditNote = (entry: SnapshotEntry): void => {
    if (busySnapshotId !== null || restoring) {
      return;
    }
    if (editingSnapshotId === entry.snapshotId) {
      setEditingNote(null);
      return;
    }
    setEditingNote({
      worldId,
      snapshotId: entry.snapshotId,
      draft: entry.note ?? '',
    });
    setActionError(null);
  };

  const handleCancelEditNote = (): void => {
    if (savingNote) {
      return;
    }
    setEditingNote(null);
  };

  const handleNoteInputKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Escape') {
      event.preventDefault();
      handleCancelEditNote();
      return;
    }
    if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.keyCode === 229)) {
      event.preventDefault();
    }
  };

  const handleSaveNote = async (
    event: FormEvent<HTMLFormElement>,
    entry: SnapshotEntry,
  ): Promise<void> => {
    event.preventDefault();
    if (savingNote) {
      return;
    }

    const targetWorldId = worldId;
    const trimmed = noteDraft.trim();
    const nextNote = trimmed.length > 0 ? trimmed : null;

    setSavingNote(true);
    setBusySnapshotId(entry.snapshotId);
    setActionError(null);

    try {
      const request =
        targetWorldId !== null
          ? { worldId: targetWorldId, snapshotId: entry.snapshotId, note: nextNote }
          : { snapshotId: entry.snapshotId, note: nextNote };

      const result = await window.worldpass.snapshots.updateNote(request);
      if (currentWorldIdRef.current !== targetWorldId) {
        return;
      }
      if (!result.ok) {
        setActionError({ worldId: targetWorldId, message: result.error.message });
        return;
      }

      applyManifestSnapshots(result.data.snapshots);
      setEditingNote(null);
      onNotify?.(
        nextNote !== null
          ? `Saved note for ${entry.snapshotId}.`
          : `Cleared note for ${entry.snapshotId}.`,
      );
    } catch (error) {
      if (currentWorldIdRef.current !== targetWorldId) {
        return;
      }
      setActionError({
        worldId: targetWorldId,
        message: error instanceof Error ? error.message : 'Failed to update note.',
      });
    } finally {
      if (currentWorldIdRef.current === targetWorldId) {
        setSavingNote(false);
        setBusySnapshotId(null);
      }
    }
  };

  const handleOpenRestoreConfirm = (entry: SnapshotEntry): void => {
    if (isRestoreDisabled || busySnapshotId !== null || restoring) {
      return;
    }
    setActionError(null);
    setRestoreState({ worldId, entry });
  };

  const handleCancelRestore = (): void => {
    if (restoring) {
      return;
    }
    setRestoreState(null);
  };

  const handleDialogCancel = (event: SyntheticEvent<HTMLDialogElement>): void => {
    event.preventDefault();
    handleCancelRestore();
  };

  const handleDialogKeyDown = (event: KeyboardEvent<HTMLDialogElement>): void => {
    if (event.key === 'Escape') {
      event.preventDefault();
      handleCancelRestore();
    }
  };

  const handleConfirmRestore = async (): Promise<void> => {
    if (restoreTarget === null || restoring) {
      return;
    }

    const target = restoreTarget;
    setRestoring(true);
    onRestoringChange?.(true);
    setActionError(null);

    try {
      const request =
        worldId !== null
          ? { worldId, snapshotId: target.snapshotId, backupExisting: true }
          : { snapshotId: target.snapshotId, backupExisting: true };

      const result = await window.worldpass.snapshots.restore(request);
      if (!result.ok) {
        setActionError({ worldId, message: result.error.message });
        setRestoreState(null);
        return;
      }

      setRestoreState(null);
      onSnapshotRestored?.();
      onNotify?.(`Restored ${target.snapshotId} (previous local files backed up to .bak).`);
    } catch (error) {
      setActionError({
        worldId,
        message: error instanceof Error ? error.message : 'Failed to restore snapshot.',
      });
      setRestoreState(null);
    } finally {
      setRestoring(false);
      onRestoringChange?.(false);
    }
  };

  return (
    <section className="snapshots-view" aria-labelledby={tableCaptionId}>
      <header className="snapshots-header">
        <div>
          <h1 className="snapshots-title" id={tableCaptionId}>
            Snapshots &amp; Rollback
          </h1>
          <p className="snapshots-subtitle">
            Auto-prune keeps the latest {MAX_UNPINNED_SNAPSHOTS} unpinned snapshots. Pinned
            snapshots are never deleted.
          </p>
        </div>

        <div className="snapshots-header-controls">
          <div
            className={`snapshots-retention${
              unpinnedCount >= MAX_UNPINNED_SNAPSHOTS ? ' snapshots-retention--full' : ''
            }`}
            aria-label="Snapshot retention count"
          >
            <span>
              {unpinnedCount} / {MAX_UNPINNED_SNAPSHOTS} unpinned
            </span>
            <span className="snapshots-retention-sep" aria-hidden="true">
              &middot;
            </span>
            <span>{pinnedCount} pinned</span>
          </div>

          <button
            type="button"
            className="snapshots-btn"
            onClick={() => void handleRefresh()}
            disabled={loading || worldId === null}
          >
            {loading ? 'Refreshing...' : 'Refresh'}
          </button>
        </div>
      </header>

      {errorMessage !== null && (
        <div className="snapshots-alert" role="alert">
          <span className="snapshots-alert-message">{errorMessage}</span>
          <button type="button" className="snapshots-btn" onClick={() => setError(null)}>
            Dismiss
          </button>
        </div>
      )}

      <div className="snapshots-card">
        {loading && activeSnapshots.length === 0 ? (
          <div className="snapshots-state" role="status">
            Loading snapshots...
          </div>
        ) : activeSnapshots.length === 0 ? (
          <div className="snapshots-state">No snapshots found</div>
        ) : (
          <div
            className="snapshots-table-wrapper"
            tabIndex={0}
            role="region"
            aria-labelledby={tableCaptionId}
          >
            <table className="snapshots-table">
              <thead>
                <tr>
                  <th scope="col">Snapshot</th>
                  <th scope="col">Author</th>
                  <th scope="col">Size</th>
                  <th scope="col">Epoch</th>
                  <th scope="col">Drift</th>
                  <th scope="col">Protection</th>
                  <th scope="col">Note</th>
                  <th scope="col">Actions</th>
                </tr>
              </thead>
              <tbody>
                {activeSnapshots.map((entry) => {
                  const isEditing = editingSnapshotId === entry.snapshotId;
                  const isBusy = busySnapshotId !== null || restoring;
                  const snapshotLabelId = `snapshot-id-${entry.snapshotId}`;

                  return (
                    <tr key={entry.snapshotId}>
                      <th scope="row" className="snapshots-id-cell">
                        <code className="snapshots-id" id={snapshotLabelId}>
                          {entry.snapshotId}
                        </code>
                        <time className="snapshots-timestamp" dateTime={entry.createdAt}>
                          {formatTimestamp(entry.createdAt)}
                        </time>
                      </th>
                      <td data-label="Author">{entry.createdBy}</td>
                      <td data-label="Size" className="snapshots-mono">
                        {formatBytes(entry.sizeBytes)}
                      </td>
                      <td data-label="Epoch">
                        <span className="snapshots-badge snapshots-badge--epoch">
                          #{entry.epoch}
                        </span>
                      </td>
                      <td data-label="Drift">
                        <span
                          className={`snapshots-badge ${
                            entry.driftFingerprint !== null
                              ? 'snapshots-badge--drift'
                              : 'snapshots-badge--drift-empty'
                          }`}
                        >
                          {formatDriftSummary(entry.driftFingerprint)}
                        </span>
                      </td>
                      <td data-label="Protection">
                        <span
                          className={`snapshots-badge ${
                            entry.pinned ? 'snapshots-badge--pinned' : 'snapshots-badge--rolling'
                          }`}
                        >
                          {entry.pinned ? 'Pinned' : 'Rolling'}
                        </span>
                      </td>
                      <td data-label="Note" className="snapshots-note-cell">
                        {isEditing ? (
                          <form
                            className="snapshots-note-form"
                            onSubmit={(event) => void handleSaveNote(event, entry)}
                          >
                            <label htmlFor={noteInputId} className="snapshots-sr-only">
                              Note for {entry.snapshotId}
                            </label>
                            <input
                              id={noteInputId}
                              type="text"
                              className="snapshots-note-input"
                              maxLength={NOTE_MAX_LENGTH}
                              value={noteDraft}
                              onChange={(event) =>
                                setEditingNote({
                                  worldId,
                                  snapshotId: entry.snapshotId,
                                  draft: event.target.value,
                                })
                              }
                              onKeyDown={handleNoteInputKeyDown}
                              placeholder="Add a note (leave blank to clear)"
                              disabled={savingNote}
                              autoFocus
                            />
                            <div className="snapshots-note-form-footer">
                              <span className="snapshots-note-count">
                                {noteDraft.length}/{NOTE_MAX_LENGTH}
                              </span>
                              <div className="snapshots-note-actions">
                                <button
                                  type="submit"
                                  className="snapshots-btn snapshots-btn--primary"
                                  disabled={savingNote}
                                >
                                  {savingNote ? 'Saving...' : 'Save'}
                                </button>
                                <button
                                  type="button"
                                  className="snapshots-btn"
                                  onClick={handleCancelEditNote}
                                  disabled={savingNote}
                                >
                                  Cancel
                                </button>
                              </div>
                            </div>
                          </form>
                        ) : entry.note ? (
                          <p className="snapshots-note-text">{entry.note}</p>
                        ) : (
                          <span className="snapshots-note-empty">No note</span>
                        )}
                      </td>
                      <td data-label="Actions">
                        <div className="snapshots-actions">
                          <button
                            type="button"
                            className={`snapshots-btn${
                              entry.pinned ? ' snapshots-btn--active-pin' : ''
                            }`}
                            aria-describedby={snapshotLabelId}
                            onClick={() => void handleTogglePin(entry)}
                            disabled={isBusy}
                          >
                            {entry.pinned ? 'Unpin' : 'Pin'}
                          </button>

                          <button
                            type="button"
                            className="snapshots-btn"
                            aria-describedby={snapshotLabelId}
                            onClick={() => handleStartEditNote(entry)}
                            disabled={isBusy}
                          >
                            Edit Note
                          </button>

                          <button
                            type="button"
                            className="snapshots-btn snapshots-btn--danger"
                            aria-describedby={snapshotLabelId}
                            onClick={() => handleOpenRestoreConfirm(entry)}
                            disabled={isRestoreDisabled || isBusy}
                          >
                            Restore
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {restoreTarget !== null && (
        <dialog
          ref={dialogRef}
          className="snapshots-dialog"
          aria-labelledby={restoreDialogTitleId}
          onCancel={handleDialogCancel}
          onKeyDown={handleDialogKeyDown}
        >
          <h1 id={restoreDialogTitleId}>Restore Snapshot {restoreTarget.snapshotId}?</h1>
          <p>
            Restoring this snapshot will overwrite your local world files. Existing local files will
            be backed up to <code>.bak</code> before extracting the archive.
          </p>
          <div className="snapshots-dialog-meta">
            <div>Snapshot: {restoreTarget.snapshotId}</div>
            <div>
              Epoch #{restoreTarget.epoch} &middot; {restoreTarget.createdBy} &middot;{' '}
              {formatBytes(restoreTarget.sizeBytes)}
            </div>
          </div>
          <div className="snapshots-dialog-actions">
            <button
              type="button"
              className="snapshots-btn"
              onClick={handleCancelRestore}
              disabled={restoring}
              autoFocus
            >
              Cancel
            </button>
            <button
              type="button"
              className="snapshots-btn snapshots-btn--danger"
              onClick={() => void handleConfirmRestore()}
              disabled={restoring}
            >
              {restoring ? 'Restoring...' : 'Confirm Restore'}
            </button>
          </div>
        </dialog>
      )}
    </section>
  );
}
