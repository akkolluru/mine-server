import { useState, type ReactElement } from 'react';
import type { IpcLockSnapshot } from '../../../../shared';
import { ModalFrame } from './ModalFrame';

export interface ForceTakeoverModalProps {
  readonly open: boolean;
  readonly lock: IpcLockSnapshot | null;
  readonly busy?: boolean | undefined;
  readonly onConfirmTakeover: () => void;
  readonly onCancel: () => void;
}

interface ForceTakeoverDialogBodyProps {
  readonly lock: IpcLockSnapshot | null;
  readonly busy: boolean;
  readonly onConfirmTakeover: () => void;
  readonly onCancel: () => void;
}

function ForceTakeoverDialogBody({
  lock,
  busy,
  onConfirmTakeover,
  onCancel,
}: ForceTakeoverDialogBodyProps): ReactElement {
  const [confirmed, setConfirmed] = useState(false);

  const currentEpoch = lock?.epoch ?? 1;
  const nextEpoch = currentEpoch + 1;

  return (
    <ModalFrame
      open
      title="Force Takeover Active Lock?"
      description="Overriding a lock increments the fencing epoch so the previous host cannot upload or overwrite your world."
      variant="danger"
      dismissible={!busy}
      onClose={onCancel}
      testId="force-takeover-modal"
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
            className="wp-modal-btn wp-modal-btn--danger"
            onClick={onConfirmTakeover}
            disabled={busy || !confirmed}
          >
            Force Takeover
          </button>
        </>
      }
    >
      <div className="wp-modal-callout wp-modal-callout--danger">
        {lock !== null ? (
          <>
            Current lock holder: <strong>{lock.ownerName}</strong> ({lock.state}). Fencing
            transition:{' '}
            <code>
              Epoch #{currentEpoch} -&gt; #{nextEpoch}
            </code>
            . Any unsynced progress on {lock.ownerName}&apos;s machine will be fenced out and
            rejected by R2.
          </>
        ) : (
          <>
            Taking over increments the fencing epoch (
            <code>
              Epoch #{currentEpoch} -&gt; #{nextEpoch}
            </code>
            ) and fences out any previous host instance.
          </>
        )}
      </div>

      <label className="wp-modal-checkbox">
        <input
          type="checkbox"
          checked={confirmed}
          onChange={(event) => setConfirmed(event.target.checked)}
          disabled={busy}
        />
        <span>
          I understand this increments the fencing epoch to <strong>#{nextEpoch}</strong> and fences
          out the previous host.
        </span>
      </label>
    </ModalFrame>
  );
}

export function ForceTakeoverModal({
  open,
  lock,
  busy = false,
  onConfirmTakeover,
  onCancel,
}: ForceTakeoverModalProps): ReactElement | null {
  if (!open) {
    return null;
  }

  return (
    <ForceTakeoverDialogBody
      lock={lock}
      busy={busy}
      onConfirmTakeover={onConfirmTakeover}
      onCancel={onCancel}
    />
  );
}
