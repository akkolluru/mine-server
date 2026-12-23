/// <reference types="vite/client" />
import { useEffect, useId, type MouseEvent, type ReactElement, type ReactNode } from 'react';
import './modals.css';

export interface ModalFrameProps {
  readonly open: boolean;
  readonly title: string;
  readonly description?: string | undefined;
  readonly variant?: 'default' | 'warn' | 'danger' | undefined;
  readonly dismissible?: boolean | undefined;
  readonly onClose?: (() => void) | undefined;
  readonly actions?: ReactNode;
  readonly children?: ReactNode;
  readonly testId?: string | undefined;
}

export function ModalFrame({
  open,
  title,
  description,
  variant = 'default',
  dismissible = true,
  onClose,
  actions,
  children,
  testId,
}: ModalFrameProps): ReactElement | null {
  const titleId = useId();
  const descriptionId = useId();

  useEffect(() => {
    if (!open || !dismissible || !onClose) {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [open, dismissible, onClose]);

  if (!open) {
    return null;
  }

  const handleBackdropClick = (event: MouseEvent<HTMLDivElement>): void => {
    if (event.target === event.currentTarget && dismissible && onClose) {
      onClose();
    }
  };

  const dialogClass =
    variant === 'default' ? 'wp-modal-dialog' : `wp-modal-dialog wp-modal-dialog--${variant}`;

  return (
    <div className="wp-modal-backdrop" onClick={handleBackdropClick}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description !== undefined ? descriptionId : undefined}
        className={dialogClass}
        data-testid={testId}
      >
        <div className="wp-modal-header">
          <h2 id={titleId} className="wp-modal-title">
            {title}
          </h2>
          {dismissible && onClose ? (
            <button
              type="button"
              className="wp-modal-close"
              onClick={onClose}
              aria-label="Close dialog"
            >
              &times;
            </button>
          ) : null}
        </div>

        {description !== undefined ? (
          <p id={descriptionId} className="wp-modal-description">
            {description}
          </p>
        ) : null}

        {children !== undefined ? <div className="wp-modal-body">{children}</div> : null}

        {actions !== undefined ? <div className="wp-modal-actions">{actions}</div> : null}
      </div>
    </div>
  );
}
