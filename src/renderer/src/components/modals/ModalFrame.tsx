/// <reference types="vite/client" />
import { useEffect, useId, type MouseEvent, type ReactElement, type ReactNode } from 'react';
import './modals.css';

type ModalVariant = 'default' | 'warn' | 'danger';

export interface ModalFrameProps {
  readonly open: boolean;
  readonly title: string;
  readonly description?: string | undefined;
  readonly variant?: ModalVariant | undefined;
  readonly dismissible?: boolean | undefined;
  readonly onClose?: (() => void) | undefined;
  readonly actions?: ReactNode;
  readonly children?: ReactNode;
  readonly testId?: string | undefined;
}

function ModalVariantIcon({ variant }: { readonly variant: ModalVariant }): ReactElement {
  if (variant === 'warn') {
    return (
      <svg
        width="16"
        height="16"
        viewBox="0 0 16 16"
        shapeRendering="crispEdges"
        aria-hidden="true"
      >
        <rect x="7" y="1" width="2" height="2" fill="#fcee4b" />
        <rect x="6" y="3" width="4" height="2" fill="#fcee4b" />
        <rect x="5" y="5" width="6" height="2" fill="#fcee4b" />
        <rect x="4" y="7" width="8" height="2" fill="#fcee4b" />
        <rect x="3" y="9" width="10" height="2" fill="#fcee4b" />
        <rect x="2" y="11" width="12" height="3" fill="#e5d435" />
        <rect x="7" y="5" width="2" height="5" fill="#171405" />
        <rect x="7" y="11" width="2" height="2" fill="#171405" />
      </svg>
    );
  }

  if (variant === 'danger') {
    return (
      <svg
        width="16"
        height="16"
        viewBox="0 0 16 16"
        shapeRendering="crispEdges"
        aria-hidden="true"
      >
        <rect x="4" y="1" width="8" height="2" fill="#ff3b30" />
        <rect x="2" y="3" width="12" height="10" fill="#ff3b30" />
        <rect x="4" y="13" width="8" height="2" fill="#cc2e25" />
        <rect x="7" y="4" width="2" height="5" fill="#fff6f5" />
        <rect x="7" y="10" width="2" height="2" fill="#fff6f5" />
      </svg>
    );
  }

  return (
    <svg width="16" height="16" viewBox="0 0 16 16" shapeRendering="crispEdges" aria-hidden="true">
      <rect x="6" y="1" width="4" height="2" fill="#58f38f" />
      <rect x="4" y="3" width="8" height="3" fill="#17dd62" />
      <rect x="3" y="6" width="10" height="4" fill="#17dd62" />
      <rect x="4" y="10" width="8" height="3" fill="#12b34f" />
      <rect x="6" y="13" width="4" height="2" fill="#0c7834" />
      <rect x="6" y="4" width="2" height="4" fill="#9bffbe" />
    </svg>
  );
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
          <div className="wp-modal-title-wrap">
            <span className="wp-modal-icon" aria-hidden="true">
              <ModalVariantIcon variant={variant} />
            </span>
            <h2 id={titleId} className="wp-modal-title">
              {title}
            </h2>
          </div>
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

        {description !== undefined || children !== undefined ? (
          <div className="wp-modal-content">
            {description !== undefined ? (
              <p id={descriptionId} className="wp-modal-description">
                {description}
              </p>
            ) : null}

            {children !== undefined ? <div className="wp-modal-body">{children}</div> : null}
          </div>
        ) : null}

        {actions !== undefined ? <div className="wp-modal-actions">{actions}</div> : null}
      </div>
    </div>
  );
}
