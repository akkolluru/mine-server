import type { ReactElement } from 'react';
import type { IpcDriftComparison } from '../../../../shared';
import { ModalFrame } from './ModalFrame';

export interface DriftWarningModalProps {
  readonly open: boolean;
  readonly drift: IpcDriftComparison | null;
  readonly busy?: boolean | undefined;
  readonly onContinueAnyway: () => void;
  readonly onCancel: () => void;
}

export function DriftWarningModal({
  open,
  drift,
  busy = false,
  onContinueAnyway,
  onCancel,
}: DriftWarningModalProps): ReactElement | null {
  if (!open || drift === null || drift.matches) {
    return null;
  }

  return (
    <ModalFrame
      open={open}
      title="server.jar or Mods Drift Detected"
      description="Your local server.jar or mods/*.jar files differ from the last cloud snapshot. Starting with mismatched versions can corrupt modded chunks."
      variant="warn"
      dismissible={!busy}
      onClose={onCancel}
      testId="drift-warning-modal"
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
            onClick={onContinueAnyway}
            disabled={busy}
          >
            Continue Anyway
          </button>
        </>
      }
    >
      {drift.jarChanged ? (
        <div className="wp-modal-callout wp-modal-callout--warn">
          <strong>server.jar</strong> hash differs from the last cloud snapshot.
        </div>
      ) : null}

      {drift.addedMods.length > 0 ? (
        <div className="wp-drift-section">
          <h3 className="wp-drift-heading">Added Mods ({drift.addedMods.length})</h3>
          <ul className="wp-drift-list">
            {drift.addedMods.map((mod) => (
              <li key={`added-${mod}`} className="wp-drift-item">
                <span className="wp-drift-badge wp-drift-badge--added">Added</span>
                <span>{mod}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {drift.removedMods.length > 0 ? (
        <div className="wp-drift-section">
          <h3 className="wp-drift-heading">Removed Mods ({drift.removedMods.length})</h3>
          <ul className="wp-drift-list">
            {drift.removedMods.map((mod) => (
              <li key={`removed-${mod}`} className="wp-drift-item">
                <span className="wp-drift-badge wp-drift-badge--removed">Removed</span>
                <span>{mod}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {drift.changedMods.length > 0 ? (
        <div className="wp-drift-section">
          <h3 className="wp-drift-heading">Changed Mods ({drift.changedMods.length})</h3>
          <ul className="wp-drift-list">
            {drift.changedMods.map((mod) => (
              <li key={`changed-${mod}`} className="wp-drift-item">
                <span className="wp-drift-badge wp-drift-badge--changed">Changed</span>
                <span>{mod}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </ModalFrame>
  );
}
