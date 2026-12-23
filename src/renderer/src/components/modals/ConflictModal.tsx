import type { ReactElement } from 'react';
import type { IpcConflictInfo } from '../../../../shared';
import { ModalFrame } from './ModalFrame';

export interface ConflictModalProps {
  readonly open: boolean;
  readonly conflict: IpcConflictInfo | null;
  readonly busy?: boolean | undefined;
  readonly onUseCloud: () => void;
  readonly onKeepLocal: () => void;
  readonly onCancel: () => void;
}

export function ConflictModal({
  open,
  conflict,
  busy = false,
  onUseCloud,
  onKeepLocal,
  onCancel,
}: ConflictModalProps): ReactElement | null {
  if (!open || conflict === null) {
    return null;
  }

  return (
    <ModalFrame
      open={open}
      title="Local & Cloud Worlds Differ"
      description="Your local world state does not match the latest snapshot in Cloudflare R2. Choose which version to host."
      variant="warn"
      dismissible={!busy}
      onClose={onCancel}
      testId="conflict-modal"
      actions={
        <>
          <button
            type="button"
            className="wp-modal-btn"
            onClick={onCancel}
            disabled={busy}
            autoFocus
          >
            Cancel
          </button>
          <button
            type="button"
            className="wp-modal-btn wp-modal-btn--amber"
            onClick={onKeepLocal}
            disabled={busy}
          >
            Keep Local
          </button>
          <button
            type="button"
            className="wp-modal-btn wp-modal-btn--primary"
            onClick={onUseCloud}
            disabled={busy}
          >
            Use Cloud (backs up local to .bak)
          </button>
        </>
      }
    >
      <div className="wp-conflict-grid">
        <section className="wp-conflict-col wp-conflict-col--local" aria-label="Local world state">
          <div className="wp-conflict-col-title">Local World</div>
          <dl className="wp-conflict-dl">
            <div className="wp-conflict-row">
              <dt>Snapshot</dt>
              <dd>{conflict.localSnapshotId ?? 'Unsynced / None'}</dd>
            </div>
            <div className="wp-conflict-row">
              <dt>Epoch</dt>
              <dd>#{conflict.localEpoch}</dd>
            </div>
          </dl>
        </section>

        <section className="wp-conflict-col wp-conflict-col--cloud" aria-label="Cloud world state">
          <div className="wp-conflict-col-title">Cloud World (R2)</div>
          <dl className="wp-conflict-dl">
            <div className="wp-conflict-row">
              <dt>Snapshot</dt>
              <dd>{conflict.cloudSnapshotId}</dd>
            </div>
            <div className="wp-conflict-row">
              <dt>Epoch</dt>
              <dd>#{conflict.cloudEpoch}</dd>
            </div>
            <div className="wp-conflict-row">
              <dt>Uploaded By</dt>
              <dd>{conflict.cloudCreatedBy}</dd>
            </div>
            <div className="wp-conflict-row">
              <dt>Updated At</dt>
              <dd>{conflict.cloudUpdatedAt}</dd>
            </div>
          </dl>
        </section>
      </div>
    </ModalFrame>
  );
}
