import type { ReactElement } from 'react';
import type { IpcHostState } from '../../../../shared';
import { ModalFrame } from './ModalFrame';

export interface CloseGuardModalProps {
  readonly open: boolean;
  readonly hostState: IpcHostState;
  readonly busy?: boolean | undefined;
  readonly onHideToTray: () => void;
  readonly onStopAndUpload: () => void;
  readonly onCancel: () => void;
}

export function CloseGuardModal({
  open,
  hostState,
  busy = false,
  onHideToTray,
  onStopAndUpload,
  onCancel,
}: CloseGuardModalProps): ReactElement | null {
  if (!open) {
    return null;
  }

  const isUploading = hostState === 'uploading';
  const title = isUploading ? 'World Upload In Progress' : 'Server Is Currently Running';
  const description = isUploading
    ? 'Closing WorldPass while uploading risks leaving your cloud snapshot incomplete and your lock held.'
    : 'Closing WorldPass while hosting risks unsynced progress and a stale lock. Choose how to proceed.';

  return (
    <ModalFrame
      open={open}
      title={title}
      description={description}
      variant="warn"
      dismissible={!busy}
      onClose={onCancel}
      testId="close-guard-modal"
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
          <button type="button" className="wp-modal-btn" onClick={onHideToTray} disabled={busy}>
            Hide to Tray
          </button>
          <button
            type="button"
            className="wp-modal-btn wp-modal-btn--danger"
            onClick={onStopAndUpload}
            disabled={busy}
          >
            Stop &amp; Upload
          </button>
        </>
      }
    >
      <div className="wp-modal-callout wp-modal-callout--warn">
        Current state: <code>{hostState}</code>. Hiding to tray keeps the server and heartbeat
        running safely in the background.
      </div>
    </ModalFrame>
  );
}
