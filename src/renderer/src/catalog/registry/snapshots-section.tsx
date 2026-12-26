/// <reference types="vite/client" />
import { useId, useState, type FormEvent, type KeyboardEvent, type ReactElement } from 'react';
import {
  MAX_UNPINNED_SNAPSHOTS,
  type DriftFingerprint,
  type IpcHostState,
  type SnapshotEntry,
} from '../../../../shared';
import { formatBytes } from '../../types';
import { SnapshotsView } from '../../views/SnapshotsView';
import '../../views/SnapshotsView.css';
import type { CatalogGroup } from '../catalog-types';
import { CATALOG_SNAPSHOTS } from '../mock-bridge';

const NOTE_MAX_LENGTH = 280;

type CatalogSnapshotFilter = 'all' | 'pinned' | 'rolling';

const EXTRA_UNPINNED_AUTHORS = ['Alex', 'Maya', 'Sam', 'Jordan'] as const;

function buildRetentionFullSnapshots(): readonly SnapshotEntry[] {
  const baseDrift = CATALOG_SNAPSHOTS[0]?.driftFingerprint ?? null;
  const extraEntries: SnapshotEntry[] = [];

  for (let index = 0; index < 8; index += 1) {
    const epoch = 10 - index;
    const day = String(7 - index).padStart(2, '0');
    const hexChar = epoch.toString(16);
    const author = EXTRA_UNPINNED_AUTHORS[index % EXTRA_UNPINNED_AUTHORS.length] ?? 'Alex';
    extraEntries.push({
      snapshotId: `202604${day}T180000Z-e${epoch}`,
      epoch,
      createdAt: `2026-04-${day}T18:00:00.000Z`,
      createdBy: author,
      sizeBytes: 360_000_000 + epoch * 2_400_000,
      sha256: hexChar.repeat(64).slice(0, 64),
      pinned: false,
      note: index % 2 === 0 ? `Session checkpoint #${epoch}` : undefined,
      driftFingerprint: index === 7 ? null : baseDrift,
    });
  }

  return [...CATALOG_SNAPSHOTS, ...extraEntries];
}

const RETENTION_FULL_SNAPSHOTS: readonly SnapshotEntry[] = buildRetentionFullSnapshots();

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

function CatalogChestIcon({ pinned }: { readonly pinned: boolean }): ReactElement {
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

function CatalogRedstoneWarningIcon({ size }: { readonly size: number }): ReactElement {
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

function CatalogRefreshIcon(): ReactElement {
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

function getInitialSnapshotsForPreset(presetId: string): SnapshotEntry[] {
  switch (presetId) {
    case 'retention_full':
      return RETENTION_FULL_SNAPSHOTS.map((entry) => ({ ...entry }));
    case 'empty':
    case 'no_world':
      return [];
    case 'hosting_locked':
    case 'populated':
    default:
      return CATALOG_SNAPSHOTS.map((entry) => ({ ...entry }));
  }
}

interface SnapshotsFullPreviewProps {
  readonly presetId: string;
  readonly notify: (message: string) => void;
}

function SnapshotsFullPreview({ presetId, notify }: SnapshotsFullPreviewProps): ReactElement {
  const [snapshots, setSnapshots] = useState<SnapshotEntry[]>(() =>
    getInitialSnapshotsForPreset(presetId),
  );

  const worldId: string | null = presetId === 'no_world' ? null : 'survival-smp';
  const hostState: IpcHostState = presetId === 'hosting_locked' ? 'hosting' : 'idle';

  return (
    <SnapshotsView
      worldId={worldId}
      hostState={hostState}
      snapshots={snapshots}
      onSnapshotsChange={setSnapshots}
      onNotify={notify}
      onSnapshotRestored={() => notify('Snapshot restore completed.')}
    />
  );
}

interface SnapshotsTableNotesPreviewProps {
  readonly presetId: string;
  readonly notify: (message: string) => void;
}

function SnapshotsTableNotesPreview({
  presetId,
  notify,
}: SnapshotsTableNotesPreviewProps): ReactElement {
  const [snapshots, setSnapshots] = useState<SnapshotEntry[]>(() =>
    presetId === 'retention_full'
      ? RETENTION_FULL_SNAPSHOTS.map((entry) => ({ ...entry }))
      : CATALOG_SNAPSHOTS.map((entry) => ({ ...entry })),
  );
  const [filter, setFilter] = useState<CatalogSnapshotFilter>('all');
  const [showError, setShowError] = useState<boolean>(presetId === 'with_error');
  const [editingSnapshotId, setEditingSnapshotId] = useState<string | null>(
    () => snapshots[0]?.snapshotId ?? null,
  );
  const [noteDraft, setNoteDraft] = useState<string>(() => snapshots[0]?.note ?? '');

  const headingId = useId();
  const noteInputId = useId();

  let pinnedCount = 0;
  for (const entry of snapshots) {
    if (entry.pinned) {
      pinnedCount += 1;
    }
  }
  const unpinnedCount = snapshots.length - pinnedCount;
  const isRetentionFull = unpinnedCount >= MAX_UNPINNED_SNAPSHOTS;

  const visibleSnapshots =
    filter === 'pinned'
      ? snapshots.filter((entry) => entry.pinned)
      : filter === 'rolling'
        ? snapshots.filter((entry) => !entry.pinned)
        : snapshots;

  const handleTogglePin = (target: SnapshotEntry): void => {
    setSnapshots((prev) =>
      prev.map((entry) =>
        entry.snapshotId === target.snapshotId ? { ...entry, pinned: !entry.pinned } : entry,
      ),
    );
    notify(`${target.pinned ? 'Unpinned' : 'Pinned'} ${target.snapshotId}.`);
  };

  const handleStartEditNote = (entry: SnapshotEntry): void => {
    setEditingSnapshotId(entry.snapshotId);
    setNoteDraft(entry.note ?? '');
    notify(`Editing note for ${entry.snapshotId}.`);
  };

  const handleCancelEditNote = (): void => {
    setEditingSnapshotId(null);
    setNoteDraft('');
    notify('Cancelled note edit.');
  };

  const handleSaveNote = (event: FormEvent<HTMLFormElement>, target: SnapshotEntry): void => {
    event.preventDefault();
    const trimmed = noteDraft.trim();

    setSnapshots((prev) =>
      prev.map((entry) => {
        if (entry.snapshotId !== target.snapshotId) {
          return entry;
        }
        return {
          ...entry,
          note: trimmed.length > 0 ? trimmed : undefined,
        };
      }),
    );
    setEditingSnapshotId(null);
    setNoteDraft('');
    notify(
      trimmed.length > 0
        ? `Saved note for ${target.snapshotId} (${trimmed.length}/${NOTE_MAX_LENGTH} chars).`
        : `Cleared note for ${target.snapshotId}.`,
    );
  };

  const handleNoteKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.keyCode === 229)) {
      event.preventDefault();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      handleCancelEditNote();
    }
  };

  return (
    <div className="snapshots-view">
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
          onClick={() => notify('Refreshed snapshot manifest.')}
        >
          <CatalogRefreshIcon />
          <span>Refresh</span>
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
            All ({snapshots.length})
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

      {showError ? (
        <div className="snapshots-alert" role="alert">
          <div className="snapshots-alert-left">
            <CatalogRedstoneWarningIcon size={18} />
            <span className="snapshots-alert-message">
              Failed to load manifest from Cloudflare R2: Request timed out after 30s.
            </span>
          </div>
          <button
            type="button"
            className="snapshots-btn"
            onClick={() => {
              setShowError(false);
              notify('Dismissed snapshot error alert.');
            }}
          >
            Dismiss
          </button>
        </div>
      ) : null}

      <div className="snapshots-slot-list" role="list" aria-labelledby={headingId}>
        {visibleSnapshots.map((entry) => {
          const isEditing = editingSnapshotId === entry.snapshotId;
          const labelId = `catalog-snap-${entry.snapshotId}`;

          return (
            <article
              key={entry.snapshotId}
              className={`snapshots-slot${entry.pinned ? ' snapshots-slot--pinned' : ''}`}
              role="listitem"
            >
              <div className="snapshots-chest-box">
                <CatalogChestIcon pinned={entry.pinned} />
              </div>

              <div className="snapshots-slot-identity">
                <div className="snapshots-slot-id-row">
                  <code className="snapshots-id" id={labelId}>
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
                      onSubmit={(event) => handleSaveNote(event, entry)}
                    >
                      <label htmlFor={noteInputId} className="snapshots-sr-only">
                        Note for {entry.snapshotId}
                      </label>
                      <input
                        id={noteInputId}
                        name="snapshotNote"
                        type="text"
                        className="snapshots-note-input"
                        maxLength={NOTE_MAX_LENGTH}
                        value={noteDraft}
                        onChange={(event) => setNoteDraft(event.target.value)}
                        onKeyDown={handleNoteKeyDown}
                        placeholder="Add a note (leave blank to clear)"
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
                          <button type="submit" className="snapshots-btn snapshots-btn--primary">
                            Save
                          </button>
                          <button
                            type="button"
                            className="snapshots-btn"
                            onClick={handleCancelEditNote}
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
                  aria-describedby={labelId}
                  onClick={() => handleTogglePin(entry)}
                >
                  {entry.pinned ? 'Unpin' : 'Pin'}
                </button>
                <button
                  type="button"
                  className="snapshots-btn"
                  aria-describedby={labelId}
                  onClick={() => handleStartEditNote(entry)}
                >
                  Edit Note
                </button>
                <button
                  type="button"
                  className="snapshots-btn snapshots-btn--danger-subtle"
                  aria-describedby={labelId}
                  onClick={() => notify(`Requested restore for ${entry.snapshotId}.`)}
                >
                  Restore
                </button>
              </div>
            </article>
          );
        })}
      </div>
    </div>
  );
}

interface SnapshotsRestoreDialogPreviewProps {
  readonly notify: (message: string) => void;
}

function SnapshotsRestoreDialogPreview({
  notify,
}: SnapshotsRestoreDialogPreviewProps): ReactElement {
  const titleId = useId();
  const target = CATALOG_SNAPSHOTS[1] ?? CATALOG_SNAPSHOTS[0];

  if (target === undefined) {
    return <div className="snapshots-view" />;
  }

  return (
    <div className="snapshots-view">
      <div
        style={{
          padding: '28px 16px',
          borderRadius: 'var(--radius-none)',
          border: '1px solid var(--border)',
          background: 'rgba(8, 7, 6, 0.76)',
        }}
      >
        <dialog
          open
          className="snapshots-dialog"
          aria-labelledby={titleId}
          style={{ position: 'relative', margin: '0 auto' }}
        >
          <div className="snapshots-dialog-header">
            <div className="snapshots-dialog-title-wrap">
              <div className="snapshots-dialog-icon">
                <CatalogRedstoneWarningIcon size={20} />
              </div>
              <h1 id={titleId} className="snapshots-dialog-title">
                Restore Snapshot {target.snapshotId}?
              </h1>
            </div>
            <button
              type="button"
              className="snapshots-dialog-close"
              onClick={() => notify('Cancelled snapshot restore.')}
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
                <span className="snapshots-dialog-meta-val">{target.snapshotId}</span>
              </div>
              <div className="snapshots-dialog-meta-item">
                <span className="snapshots-dialog-meta-label">Epoch</span>
                <span className="snapshots-dialog-meta-val">#{target.epoch}</span>
              </div>
              <div className="snapshots-dialog-meta-item">
                <span className="snapshots-dialog-meta-label">Author</span>
                <span className="snapshots-dialog-meta-val">{target.createdBy}</span>
              </div>
              <div className="snapshots-dialog-meta-item">
                <span className="snapshots-dialog-meta-label">Size</span>
                <span className="snapshots-dialog-meta-val">{formatBytes(target.sizeBytes)}</span>
              </div>
            </div>
          </div>

          <div className="snapshots-dialog-actions">
            <button
              type="button"
              className="snapshots-btn"
              onClick={() => notify('Cancelled snapshot restore.')}
            >
              Cancel
            </button>
            <button
              type="button"
              className="snapshots-btn snapshots-btn--danger"
              onClick={() => notify(`Confirmed restore for ${target.snapshotId}.`)}
            >
              Confirm Restore
            </button>
          </div>
        </dialog>
      </div>
    </div>
  );
}

export const snapshotsCatalogGroup: CatalogGroup = {
  id: 'snapshots',
  title: 'Page: Snapshots & Rollback',
  description:
    'Full Snapshots page (Option 2 World-Select Save Slots), 10-pip retention gauge + inline note editor section, and Priority 4 Carved Stone restore confirmation dialog.',
  items: [
    {
      id: 'snapshots-full',
      title: 'Full Snapshots Page',
      kind: 'page',
      description:
        'Complete snapshots management page supporting pin/unpin, note editing, filter tabs, rollback confirmation, and retention states.',
      sourceFile: 'src/renderer/src/views/SnapshotsView.tsx',
      defaultPresetId: 'populated',
      presets: [
        {
          id: 'populated',
          label: 'Populated (Idle)',
          description: 'Controlled snapshot list for survival-smp while host is idle.',
        },
        {
          id: 'retention_full',
          label: 'Retention Full (10/10)',
          description: '10 unpinned + 2 pinned snapshots triggering .snapshots-retention--full.',
        },
        {
          id: 'hosting_locked',
          label: 'Hosting Locked',
          description: 'Server is hosting so Restore actions are disabled.',
        },
        {
          id: 'empty',
          label: 'Empty List',
          description: 'Active world selected with zero snapshots in manifest.',
        },
        {
          id: 'no_world',
          label: 'No World Selected',
          description: 'worldId is null; Refresh disabled and empty state displayed.',
        },
      ],
      render: (ctx) => (
        <SnapshotsFullPreview key={ctx.presetId} presetId={ctx.presetId} notify={ctx.notify} />
      ),
    },
    {
      id: 'snapshots-table-notes',
      title: 'Save Slots & Inline Note Editor',
      kind: 'section',
      description:
        'Snapshots header, 10-pip retention gauge + filter strip, optional role="alert" error banner, and Save Slot rows with an active inline .snapshots-note-form.',
      sourceFile: 'src/renderer/src/views/SnapshotsView.tsx',
      defaultPresetId: 'with_note_editor',
      presets: [
        {
          id: 'with_note_editor',
          label: 'With Inline Note Editor',
          description:
            'Normal capacity with active inline .snapshots-note-form rendered in the first Save Slot row.',
        },
        {
          id: 'retention_full',
          label: 'Retention Full (10/10)',
          description:
            'Gold/amber 10-pip .snapshots-retention--full gauge at 10/10 unpinned capacity with active inline note editor.',
        },
        {
          id: 'with_error',
          label: 'With Error Alert',
          description:
            'Displays dismissible Redstone .snapshots-alert banner above the Save Slot list and inline note editor.',
        },
      ],
      render: (ctx) => (
        <SnapshotsTableNotesPreview
          key={ctx.presetId}
          presetId={ctx.presetId}
          notify={ctx.notify}
        />
      ),
    },
    {
      id: 'snapshots-restore-dialog',
      title: 'Restore Confirmation Dialog',
      kind: 'modal',
      description:
        'Inline preview of the Priority 4 Carved Stone GUI .snapshots-dialog inside a safe backdrop container.',
      sourceFile: 'src/renderer/src/views/SnapshotsView.tsx',
      render: (ctx) => <SnapshotsRestoreDialogPreview notify={ctx.notify} />,
    },
  ],
};
