import type { ReactElement } from 'react';
import { ModalFrame } from './ModalFrame';

export interface ForceKillModalProps {
  readonly open: boolean;
  readonly busy?: boolean | undefined;
  readonly onForceKill: () => void;
  readonly onKeepWaiting: () => void;
}

export function ForceKillModal({
  open,
  busy = false,
  onForceKill,
  onKeepWaiting,
}: ForceKillModalProps): ReactElement | null {
  if (!open) {
    return null;
  }

  return (
    <ModalFrame
      open={open}
      title="Graceful Stop Timed Out (60s)"
      description="The Minecraft server has not exited after receiving the graceful stop command for over 60 seconds."
      variant="danger"
      dismissible={!busy}
      onClose={onKeepWaiting}
      testId="force-kill-modal"
      actions={
        <>
          <button
            type="button"
            className="wp-modal-btn"
            onClick={onKeepWaiting}
            disabled={busy}
            autoFocus
          >
            Keep Waiting
          </button>
          <button
            type="button"
            className="wp-modal-btn wp-modal-btn--danger"
            onClick={onForceKill}
            disabled={busy}
          >
            Force Kill Server
          </button>
        </>
      }
    >
      <div className="wp-modal-callout wp-modal-callout--danger">
        <strong>Warning:</strong> Force killing the Java process immediately terminates the server
        and may risk unsaved chunks if it is still flushing data to disk. Keep waiting if the server
        is saving a large modded world.
      </div>
    </ModalFrame>
  );
}
