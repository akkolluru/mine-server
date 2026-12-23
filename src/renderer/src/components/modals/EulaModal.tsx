import type { ReactElement } from 'react';
import { ModalFrame } from './ModalFrame';

export interface EulaModalProps {
  readonly open: boolean;
  readonly busy?: boolean | undefined;
  readonly onAcceptEula: () => void;
  readonly onCancel: () => void;
}

export function EulaModal({
  open,
  busy = false,
  onAcceptEula,
  onCancel,
}: EulaModalProps): ReactElement | null {
  if (!open) {
    return null;
  }

  return (
    <ModalFrame
      open={open}
      title="Accept Minecraft EULA"
      description="Your server folder is missing eula.txt or has eula=false. Minecraft requires accepting the End User License Agreement before starting."
      variant="default"
      dismissible={!busy}
      onClose={onCancel}
      testId="eula-modal"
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
            className="wp-modal-btn wp-modal-btn--primary"
            onClick={onAcceptEula}
            disabled={busy}
          >
            {busy ? 'Saving EULA…' : 'Accept EULA'}
          </button>
        </>
      }
    >
      <div className="wp-modal-callout">
        By clicking <strong>Accept EULA</strong>, WorldPass will write <code>eula=true</code> to{' '}
        <code>eula.txt</code> in your local server directory so the Minecraft server can boot.
      </div>
    </ModalFrame>
  );
}
