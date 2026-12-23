import type { ReactElement } from 'react';
import type { IpcErrorShape } from '../../../../shared';
import { ModalFrame } from './ModalFrame';

export interface RetryUploadModalProps {
  readonly open: boolean;
  readonly error: IpcErrorShape | null;
  readonly busy?: boolean | undefined;
  readonly onRetryUpload: () => void;
  readonly onDismiss?: (() => void) | undefined;
}

export function RetryUploadModal({
  open,
  error,
  busy = false,
  onRetryUpload,
  onDismiss,
}: RetryUploadModalProps): ReactElement | null {
  if (!open) {
    return null;
  }

  return (
    <ModalFrame
      open={open}
      title="World Upload Failed — Lock Safely Held"
      description="Your server stopped cleanly, but uploading the latest world snapshot to Cloudflare R2 failed."
      variant="danger"
      dismissible={!busy && onDismiss !== undefined}
      onClose={onDismiss}
      testId="retry-upload-modal"
      actions={
        <>
          {onDismiss !== undefined ? (
            <button type="button" className="wp-modal-btn" onClick={onDismiss} disabled={busy}>
              Dismiss
            </button>
          ) : null}
          <button
            type="button"
            className="wp-modal-btn wp-modal-btn--primary"
            onClick={onRetryUpload}
            disabled={busy}
            autoFocus
          >
            {busy ? 'Retrying Upload…' : 'Retry Upload'}
          </button>
        </>
      }
    >
      <div className="wp-modal-callout wp-modal-callout--info">
        <strong>Your lock is safely held</strong> so friends cannot boot a stale cloud world while
        your local changes are still pending upload. Once your connection is restored, retry the
        upload to sync and release the lock.
      </div>

      {error !== null ? (
        <div className="wp-modal-callout wp-modal-callout--danger" role="alert">
          <strong>{error.code}:</strong> {error.message}
        </div>
      ) : null}
    </ModalFrame>
  );
}
