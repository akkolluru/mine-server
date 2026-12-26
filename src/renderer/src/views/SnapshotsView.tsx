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

type SnapshotFilter = 'all' | 'pinned' | 'rolling';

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

function ChestIcon({ pinned }: { readonly pinned: boolean }): ReactElement {
  if (pinned) {
    return (
      <svg
        width="24"
        height="24"
        viewBox="0 0 16 16"
        shapeRendering="crispEdges"
        aria-hidden="true"
      >
        <rect x="2" y="3" width="12" height="11" fill="#8f6333" />
        <rect x="2" y="3" width="12" height="4" fill="#b47e43" />
        <rect x="1" y="2" width="14" height="2" fill="#fcee4b" />
        <rect x="1" y="6" width="14" height="2" fill="#c7ae1c" />
        <rect x="1" y="13" width="14" height="1" fill="#9c8f10" />
        <rect x="6" y="6" width="4" height="4" fill="#fff68a" />
        <rect x="7" y="7" width="2" height="2" fill="#1b1815" />
      </svg>
    );
  }

  return (
    <svg width="24" height="24" viewBox="0 0 16 16" shapeRendering="crispEdges" aria-hidden="true">
      <rect x="2" y="3" width="12" height="11" fill="#59534a" />
      <rect x="2" y="3" width="12" height="4" fill="#787064" />
      <rect x="1" y="2" width="14" height="2" fill="#948b7d" />
      <rect x="1" y="6" width="14" height="2" fill="#3f3a33" />
      <rect x="1" y="13" width="14" height="1" fill="#292521" />
      <rect x="6" y="6" width="4" height="4" fill="#cfc7b8" />
      <rect x="7" y="7" width="2" height="2" fill="#1b1815" />
    </svg>
  );
}

function RedstoneWarningIcon({ size }: { readonly size: number }): ReactElement {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      shapeRendering="crispEdges"
      aria-hidden="true"
    >
      <rect x="7" y="1" width="2" height="2" fill="#ff3b30" />
      <rect x="5" y="3" width="6" height="2" fill="#ff3b30" />
      <rect x="3" y="5" width="10" height="3" fill="#cc2e25" />
      <rect x="2" y="8" width="12" height="4" fill="#cc2e25" />
      <rect x="1" y="12" width="14" height="3" fill="#941912" />
      <rect x="7" y="5" width="2" height="5" fill="#fff68a" />
      <rect x="7" y="11" width="2" height="2" fill="#fff68a" />
    </svg>
  );
}

function RefreshIcon(): ReactElement {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      shapeRendering="crispEdges"
      fill="currentColor"
      aria-hidden="true"
    >
      <rect x="4" y="2" width="8" height="2" />
      <rect x="10" y="1" width="2" height="4" />
      <rect x="12" y="3" width="2" height="2" />
      <rect x="2" y="4" width="2" height="4" />
      <rect x="12" y="8" width="2" height="4" />
      <rect x="4" y="12" width="8" height="2" />
      <rect x="4" y="11" width="2" height="4" />
      <rect x="2" y="11" width="2" height="2" />
    </svg>
  );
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
  const [filter, setFilter] = useState<SnapshotFilter>('all');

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
    setFilter('all');
  }

  const currentWorldIdRef = useRef<string | null>(worldId);
  const listRequestIdRef = useRef<number>(0);
  const dialogRef = useRef<HTMLDialogElement | null>(null);

  const headingId = useId();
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

  const filteredSnapshots = useMemo(() => {
    if (filter === 'pinned') {
      return activeSnapshots.filter((entry) => entry.pinned);
    }
    if (filter === 'rolling') {
      return activeSnapshots.filter((entry) => !entry.pinned);
    }
    return activeSnapshots;
  }, [activeSnapshots, filter]);

  const isRetentionFull = unpinnedCount >= MAX_UNPINNED_SNAPSHOTS;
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
    <section className="snapshots-view" aria-labelledby={headingId}>
      <header className="snapshots-header">
        <div>
          <h1 className="snapshots-title" id={headingId}>
            Snapshots &amp; Rollback
          </h1>
          <p className="snapshots-subtitle">
            Auto-prune keeps the latest {MAX_UNPINNED_SNAPSHOTS} unpinned snapshots. Pinned
            snapshots are never deleted.
          </p>
        </div>

        <button
          type="button"
          className="snapshots-btn"
          onClick={() => void handleRefresh()}
          disabled={loading || worldId === null}
        >
          <RefreshIcon />
          <span>{loading ? 'Refreshing...' : 'Refresh'}</span>
        </button>
      </header>

      <div className="snapshots-control-bar">
        <div
          className={`snapshots-retention${isRetentionFull ? ' snapshots-retention--full' : ''}`}
          aria-label="Snapshot retention count"
        >
          <div className="snapshots-pip-grid" aria-hidden="true">
            {Array.from({ length: MAX_UNPINNED_SNAPSHOTS }, (_, index) => {
              const isLit = index < unpinnedCount;
              const pipVariant = isLit
                ? isRetentionFull
                  ? ' snapshots-pip--amber'
                  : ' snapshots-pip--emerald'
                : '';
              return <span key={index} className={`snapshots-pip${pipVariant}`} />;
            })}
          </div>
          <div className="snapshots-retention-text">
            <span>
              {unpinnedCount} / {MAX_UNPINNED_SNAPSHOTS} unpinned
            </span>
            <span className="snapshots-retention-sep" aria-hidden="true">
              &middot;
            </span>
            <span>{pinnedCount} pinned</span>
          </div>
        </div>

        <div className="snapshots-filter-tabs" role="group" aria-label="Filter snapshots">
          <button
            type="button"
            className="snapshots-filter-btn"
            aria-pressed={filter === 'all'}
            onClick={() => setFilter('all')}
          >
            All ({activeSnapshots.length})
          </button>
          <button
            type="button"
            className="snapshots-filter-btn"
            aria-pressed={filter === 'pinned'}
            onClick={() => setFilter('pinned')}
          >
            Pinned ({pinnedCount})
          </button>
          <button
            type="button"
            className="snapshots-filter-btn"
            aria-pressed={filter === 'rolling'}
            onClick={() => setFilter('rolling')}
          >
            Rolling ({unpinnedCount})
          </button>
        </div>
      </div>

      {errorMessage !== null && (
        <div className="snapshots-alert" role="alert">
          <div className="snapshots-alert-left">
            <RedstoneWarningIcon size={18} />
            <span className="snapshots-alert-message">{errorMessage}</span>
          </div>
          <button type="button" className="snapshots-btn" onClick={() => setError(null)}>
            Dismiss
          </button>
        </div>
      )}

      {loading && activeSnapshots.length === 0 ? (
        <div className="snapshots-state" role="status">
          Loading snapshots...
        </div>
      ) : activeSnapshots.length === 0 ? (
        <div className="snapshots-state">
          <div className="snapshots-state-icon">
            <ChestIcon pinned={false} />
          </div>
          <div className="snapshots-state-title">No snapshots found</div>
          <p className="snapshots-state-desc">
            WorldPass automatically captures a snapshot when you finish hosting or before any
            rollback.
          </p>
        </div>
      ) : filteredSnapshots.length === 0 ? (
        <div className="snapshots-state">
          <div className="snapshots-state-icon">
            <ChestIcon pinned={filter === 'pinned'} />
          </div>
          <div className="snapshots-state-title">No {filter} snapshots in this view</div>
          <p className="snapshots-state-desc">
            Switch filter tabs back to All to inspect all {activeSnapshots.length} stored snapshots.
          </p>
          <button type="button" className="snapshots-btn" onClick={() => setFilter('all')}>
            Show All Snapshots
          </button>
        </div>
      ) : (
        <div className="snapshots-slot-list" role="list" aria-labelledby={headingId}>
          {filteredSnapshots.map((entry) => {
            const isEditing = editingSnapshotId === entry.snapshotId;
            const isBusy = busySnapshotId !== null || restoring;
            const snapshotLabelId = `snapshot-id-${entry.snapshotId}`;

            return (
              <article
                key={entry.snapshotId}
                className={`snapshots-slot${entry.pinned ? ' snapshots-slot--pinned' : ''}`}
                role="listitem"
              >
                <div className="snapshots-chest-box">
                  <ChestIcon pinned={entry.pinned} />
                </div>

                <div className="snapshots-slot-identity">
                  <div className="snapshots-slot-id-row">
                    <code className="snapshots-id" id={snapshotLabelId}>
                      {entry.snapshotId}
                    </code>
                    <span
                      className={`snapshots-badge ${
                        entry.pinned ? 'snapshots-badge--pinned' : 'snapshots-badge--rolling'
                      }`}
                    >
                      {entry.pinned ? 'Pinned' : 'Rolling'}
                    </span>
                  </div>

                  <div className="snapshots-slot-submeta">
                    <time className="snapshots-timestamp" dateTime={entry.createdAt}>
                      {formatTimestamp(entry.createdAt)}
                    </time>
                    <span className="snapshots-meta-sep" aria-hidden="true">
                      &middot;
                    </span>
                    <span>{entry.createdBy}</span>
                    <span className="snapshots-meta-sep" aria-hidden="true">
                      &middot;
                    </span>
                    <span className="snapshots-mono">{formatBytes(entry.sizeBytes)}</span>
                  </div>
                </div>

                <div className="snapshots-slot-center">
                  <div className="snapshots-slot-tags">
                    <span className="snapshots-badge snapshots-badge--epoch">#{entry.epoch}</span>
                    <span
                      className={`snapshots-badge ${
                        entry.driftFingerprint !== null
                          ? 'snapshots-badge--drift'
                          : 'snapshots-badge--drift-empty'
                      }`}
                    >
                      {formatDriftSummary(entry.driftFingerprint)}
                    </span>
                  </div>

                  <div className="snapshots-note-cell">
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
                          <span
                            className={`snapshots-note-count${
                              noteDraft.length >= 250 ? ' snapshots-note-count--warn' : ''
                            }`}
                          >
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
                  </div>
                </div>

                <div className="snapshots-actions">
                  <button
                    type="button"
                    className={`snapshots-btn${entry.pinned ? ' snapshots-btn--active-pin' : ''}`}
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
                    className="snapshots-btn snapshots-btn--danger-subtle"
                    aria-describedby={snapshotLabelId}
                    onClick={() => handleOpenRestoreConfirm(entry)}
                    disabled={isRestoreDisabled || isBusy}
                  >
                    Restore
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {restoreTarget !== null && (
        <dialog
          ref={dialogRef}
          className="snapshots-dialog"
          aria-labelledby={restoreDialogTitleId}
          onCancel={handleDialogCancel}
          onKeyDown={handleDialogKeyDown}
        >
          <div className="snapshots-dialog-header">
            <div className="snapshots-dialog-title-wrap">
              <div className="snapshots-dialog-icon">
                <RedstoneWarningIcon size={20} />
              </div>
              <h1 id={restoreDialogTitleId} className="snapshots-dialog-title">
                Restore Snapshot {restoreTarget.snapshotId}?
              </h1>
            </div>
            <button
              type="button"
              className="snapshots-dialog-close"
              onClick={handleCancelRestore}
              disabled={restoring}
              aria-label="Close dialog"
            >
              &times;
            </button>
          </div>

          <div className="snapshots-dialog-body">
            <p className="snapshots-dialog-explain">
              Restoring this snapshot will overwrite your local world files. Existing local files
              will be backed up to <code>.bak</code> before extracting the archive.
            </p>
            <div className="snapshots-dialog-meta">
              <div className="snapshots-dialog-meta-item">
                <span className="snapshots-dialog-meta-label">Snapshot</span>
                <span className="snapshots-dialog-meta-val">{restoreTarget.snapshotId}</span>
              </div>
              <div className="snapshots-dialog-meta-item">
                <span className="snapshots-dialog-meta-label">Epoch</span>
                <span className="snapshots-dialog-meta-val">#{restoreTarget.epoch}</span>
              </div>
              <div className="snapshots-dialog-meta-item">
                <span className="snapshots-dialog-meta-label">Author</span>
                <span className="snapshots-dialog-meta-val">{restoreTarget.createdBy}</span>
              </div>
              <div className="snapshots-dialog-meta-item">
                <span className="snapshots-dialog-meta-label">Size</span>
                <span className="snapshots-dialog-meta-val">
                  {formatBytes(restoreTarget.sizeBytes)}
                </span>
              </div>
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
