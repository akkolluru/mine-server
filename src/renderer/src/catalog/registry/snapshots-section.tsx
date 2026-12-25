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

interface SnapshotsAlertPreviewProps {
  readonly notify: (message: string) => void;
}

function SnapshotsAlertPreview({ notify }: SnapshotsAlertPreviewProps): ReactElement {
  const [dismissed, setDismissed] = useState(false);

  return (
    <div className="snapshots-view">
      {dismissed ? (
        <div className="snapshots-card">
          <div className="snapshots-state">
            Alert dismissed.{' '}
            <button type="button" className="snapshots-btn" onClick={() => setDismissed(false)}>
              Show Alert Again
            </button>
          </div>
        </div>
      ) : (
        <div className="snapshots-alert" role="alert">
          <span className="snapshots-alert-message">
            Failed to load manifest from Cloudflare R2: Request timed out after 30s.
          </span>
          <button
            type="button"
            className="snapshots-btn"
            onClick={() => {
              setDismissed(true);
              notify('Dismissed snapshot error alert.');
            }}
          >
            Dismiss
          </button>
        </div>
      )}
    </div>
  );
}

interface SnapshotsNoteEditorPreviewProps {
  readonly notify: (message: string) => void;
}

function SnapshotsNoteEditorPreview({ notify }: SnapshotsNoteEditorPreviewProps): ReactElement {
  const [draft, setDraft] = useState<string>(
    CATALOG_SNAPSHOTS[0]?.note ?? 'Finished Nether hub ice highway and guardian farm perimeter',
  );
  const inputId = useId();

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const trimmed = draft.trim();
    notify(
      trimmed.length > 0
        ? `Saved snapshot note (${trimmed.length}/${NOTE_MAX_LENGTH} chars).`
        : 'Cleared snapshot note.',
    );
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.keyCode === 229)) {
      event.preventDefault();
    }
  };

  return (
    <div className="snapshots-view">
      <div className="snapshots-card">
        <div style={{ maxWidth: '340px' }}>
          <form className="snapshots-note-form" onSubmit={handleSubmit}>
            <label htmlFor={inputId} className="snapshots-sr-only">
              Note for {CATALOG_SNAPSHOTS[0]?.snapshotId ?? 'snapshot'}
            </label>
            <input
              id={inputId}
              name="snapshotNote"
              type="text"
              className="snapshots-note-input"
              maxLength={NOTE_MAX_LENGTH}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="Add a note (leave blank to clear)"
            />
            <div className="snapshots-note-form-footer">
              <span className="snapshots-note-count">
                {draft.length}/{NOTE_MAX_LENGTH}
              </span>
              <div className="snapshots-note-actions">
                <button type="submit" className="snapshots-btn snapshots-btn--primary">
                  Save
                </button>
                <button
                  type="button"
                  className="snapshots-btn"
                  onClick={() => {
                    setDraft(CATALOG_SNAPSHOTS[0]?.note ?? '');
                    notify('Cancelled note edit.');
                  }}
                >
                  Cancel
                </button>
              </div>
            </div>
          </form>
        </div>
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
          borderRadius: '14px',
          border: '1px solid var(--border, #253045)',
          background: 'rgba(5, 8, 13, 0.72)',
        }}
      >
        <dialog
          open
          className="snapshots-dialog"
          aria-labelledby={titleId}
          style={{ position: 'relative', margin: '0 auto' }}
        >
          <h1 id={titleId}>Restore Snapshot {target.snapshotId}?</h1>
          <p>
            Restoring this snapshot will overwrite your local world files. Existing local files will
            be backed up to <code>.bak</code> before extracting the archive.
          </p>
          <div className="snapshots-dialog-meta">
            <div>Snapshot: {target.snapshotId}</div>
            <div>
              Epoch #{target.epoch} &middot; {target.createdBy} &middot;{' '}
              {formatBytes(target.sizeBytes)}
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
    'Snapshots & Rollback page view and isolated header, alert, data table, inline note editor, and restore dialog sections.',
  items: [
    {
      id: 'snapshots-full',
      title: 'SnapshotsView (Full Page)',
      kind: 'page',
      description:
        'Complete snapshots management page supporting pin/unpin, note editing, rollback confirmation, and retention states.',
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
      id: 'snapshots-header',
      title: 'Snapshots Header & Retention Pill',
      kind: 'section',
      description:
        'Header row with title, auto-prune subtitle, retention status pill (.snapshots-retention / --full), and Refresh button.',
      sourceFile: 'src/renderer/src/views/SnapshotsView.tsx',
      defaultPresetId: 'normal',
      presets: [
        {
          id: 'normal',
          label: 'Normal Capacity',
          description: '2 / 10 unpinned · 2 pinned (emerald retention pill).',
        },
        {
          id: 'retention_full',
          label: 'Retention Full',
          description: '10 / 10 unpinned · 2 pinned (.snapshots-retention--full amber pill).',
        },
      ],
      render: (ctx) => {
        const isFull = ctx.presetId === 'retention_full';
        const unpinnedCount = isFull ? MAX_UNPINNED_SNAPSHOTS : 2;
        const pinnedCount = 2;

        return (
          <div className="snapshots-view">
            <header className="snapshots-header">
              <div>
                <h1 className="snapshots-title">Snapshots &amp; Rollback</h1>
                <p className="snapshots-subtitle">
                  Auto-prune keeps the latest {MAX_UNPINNED_SNAPSHOTS} unpinned snapshots. Pinned
                  snapshots are never deleted.
                </p>
              </div>

              <div className="snapshots-header-controls">
                <div
                  className={`snapshots-retention${isFull ? ' snapshots-retention--full' : ''}`}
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
                  onClick={() => ctx.notify('Refreshed snapshot manifest.')}
                >
                  Refresh
                </button>
              </div>
            </header>
          </div>
        );
      },
    },
    {
      id: 'snapshots-alert',
      title: 'Snapshot Error Alert Banner',
      kind: 'section',
      description: 'Dismissible inline error alert banner (.snapshots-alert) with role="alert".',
      sourceFile: 'src/renderer/src/views/SnapshotsView.tsx',
      render: (ctx) => <SnapshotsAlertPreview notify={ctx.notify} />,
    },
    {
      id: 'snapshots-table',
      title: 'Snapshots Data Table & Badges',
      kind: 'section',
      description:
        'Responsive snapshot table card displaying Snapshot ID, Author, Size, Epoch, Drift, Protection badges, Note, and row actions.',
      sourceFile: 'src/renderer/src/views/SnapshotsView.tsx',
      defaultPresetId: 'populated',
      presets: [
        {
          id: 'populated',
          label: 'Idle (Restore Enabled)',
          description: 'Row actions active with Epoch, Drift, Pinned, and Rolling badges.',
        },
        {
          id: 'hosting_locked',
          label: 'Hosting (Restore Disabled)',
          description: 'Danger Restore buttons disabled while server is hosting.',
        },
      ],
      render: (ctx) => {
        const isHosting = ctx.presetId === 'hosting_locked';

        return (
          <div className="snapshots-view">
            <div className="snapshots-card">
              <div
                className="snapshots-table-wrapper"
                tabIndex={0}
                role="region"
                aria-label="Snapshots"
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
                    {CATALOG_SNAPSHOTS.map((entry) => {
                      const labelId = `catalog-snap-${entry.snapshotId}`;
                      return (
                        <tr key={entry.snapshotId}>
                          <th scope="row" className="snapshots-id-cell">
                            <code className="snapshots-id" id={labelId}>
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
                                entry.pinned
                                  ? 'snapshots-badge--pinned'
                                  : 'snapshots-badge--rolling'
                              }`}
                            >
                              {entry.pinned ? 'Pinned' : 'Rolling'}
                            </span>
                          </td>
                          <td data-label="Note" className="snapshots-note-cell">
                            {entry.note ? (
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
                                aria-describedby={labelId}
                                onClick={() =>
                                  ctx.notify(
                                    `${entry.pinned ? 'Unpinned' : 'Pinned'} ${entry.snapshotId}.`,
                                  )
                                }
                              >
                                {entry.pinned ? 'Unpin' : 'Pin'}
                              </button>
                              <button
                                type="button"
                                className="snapshots-btn"
                                aria-describedby={labelId}
                                onClick={() =>
                                  ctx.notify(`Opened note editor for ${entry.snapshotId}.`)
                                }
                              >
                                Edit Note
                              </button>
                              <button
                                type="button"
                                className="snapshots-btn snapshots-btn--danger"
                                aria-describedby={labelId}
                                disabled={isHosting}
                                onClick={() =>
                                  ctx.notify(`Requested restore for ${entry.snapshotId}.`)
                                }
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
            </div>
          </div>
        );
      },
    },
    {
      id: 'snapshots-note-editor',
      title: 'Inline Note Editor Form',
      kind: 'section',
      description:
        'Inline table cell note editor (.snapshots-note-form) with live N/280 counter and Save/Cancel buttons.',
      sourceFile: 'src/renderer/src/views/SnapshotsView.tsx',
      render: (ctx) => <SnapshotsNoteEditorPreview notify={ctx.notify} />,
    },
    {
      id: 'snapshots-restore-dialog',
      title: 'Restore Confirmation Dialog',
      kind: 'modal',
      description:
        'Inline preview of .snapshots-dialog inside a safe backdrop container so it does not block the catalog.',
      sourceFile: 'src/renderer/src/views/SnapshotsView.tsx',
      render: (ctx) => <SnapshotsRestoreDialogPreview notify={ctx.notify} />,
    },
  ],
};
