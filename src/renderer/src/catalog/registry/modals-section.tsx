import { useState, type ReactElement, type ReactNode } from 'react';
import type { IpcDriftComparison, IpcErrorShape } from '../../../../shared';
import {
  CloseGuardModal,
  ConflictModal,
  DriftWarningModal,
  EulaModal,
  ForceKillModal,
  ForceTakeoverModal,
  ModalFrame,
  RetryUploadModal,
} from '../../components/modals';
import type { CatalogGroup, CatalogRenderContext } from '../catalog-types';
import { CATALOG_CONFLICT_INFO, CATALOG_DRIFT_MISMATCH, CATALOG_LOCK_FRIEND } from '../mock-bridge';

interface ModalStageChildArgs {
  readonly poppedOut: boolean;
  readonly onDismiss: (reason?: string) => void;
}

interface ModalPreviewStageProps {
  readonly modalLabel: string;
  readonly notify: (message: string) => void;
  readonly children: (args: ModalStageChildArgs) => ReactNode;
}

function ModalPreviewStage({ modalLabel, notify, children }: ModalPreviewStageProps): ReactElement {
  const [poppedOut, setPoppedOut] = useState(false);

  const handleDismiss = (reason?: string): void => {
    if (poppedOut) {
      setPoppedOut(false);
      notify(reason ?? `Closed "${modalLabel}" full-viewport overlay.`);
      return;
    }
    notify(reason ?? `Dismissed "${modalLabel}" (inline catalog preview remains open).`);
  };

  const handleTogglePopOut = (): void => {
    setPoppedOut((prev) => {
      const next = !prev;
      notify(
        next
          ? `Opened "${modalLabel}" as full-viewport overlay. Press Escape or click backdrop to return.`
          : `Returned "${modalLabel}" to inline stage.`,
      );
      return next;
    });
  };

  const renderedModal = children({ poppedOut, onDismiss: handleDismiss });

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '10px',
        }}
      >
        <span style={{ fontSize: '12.5px', color: 'var(--muted, #93a1b8)' }}>
          {poppedOut
            ? 'Full-viewport overlay active — press Escape, click backdrop, or dismiss to return inline.'
            : 'Inline stage active — backdrop is scoped inside the preview container.'}
        </span>
        <button
          type="button"
          className={poppedOut ? 'wp-modal-btn wp-modal-btn--primary' : 'wp-modal-btn'}
          aria-pressed={poppedOut}
          onClick={handleTogglePopOut}
        >
          {poppedOut ? 'Return to Inline Stage' : 'Pop Out Full Overlay'}
        </button>
      </div>

      {poppedOut ? (
        <>
          <div
            className="wp-catalog-modal-stage"
            style={{
              display: 'grid',
              placeItems: 'center',
              minHeight: '160px',
              borderRadius: '12px',
              border: '1px dashed var(--border, #253045)',
              color: 'var(--muted, #93a1b8)',
              fontSize: '13px',
              padding: '16px',
            }}
          >
            <span>Viewing &ldquo;{modalLabel}&rdquo; in full-viewport overlay mode.</span>
          </div>
          {renderedModal}
        </>
      ) : (
        <div className="wp-catalog-modal-stage">{renderedModal}</div>
      )}
    </div>
  );
}

const DRIFT_MODS_ONLY: IpcDriftComparison = {
  ...CATALOG_DRIFT_MISMATCH,
  jarChanged: false,
};

const RETRY_UPLOAD_ERROR: IpcErrorShape = {
  code: 'STORAGE_NETWORK_ERROR',
  message: 'Upload timed out after 30s while streaming snapshot archive to Cloudflare R2.',
};

function ModalFramePreview({ presetId, notify }: CatalogRenderContext): ReactElement {
  const variant = presetId === 'warn' || presetId === 'danger' ? presetId : 'default';

  const variantMeta: Readonly<
    Record<
      'default' | 'warn' | 'danger',
      {
        readonly title: string;
        readonly description: string;
        readonly calloutClass: string;
        readonly calloutText: string;
        readonly primaryBtnClass: string;
        readonly primaryLabel: string;
      }
    >
  > = {
    default: {
      title: 'Standard Confirmation Dialog',
      description:
        'Default ModalFrame variant used for neutral confirmations and onboarding steps.',
      calloutClass: 'wp-modal-callout wp-modal-callout--info',
      calloutText:
        'Includes accessible aria-labelledby/aria-describedby wiring, Escape handling, and backdrop click dismiss.',
      primaryBtnClass: 'wp-modal-btn wp-modal-btn--primary',
      primaryLabel: 'Confirm Action',
    },
    warn: {
      title: 'Warning Confirmation Dialog',
      description:
        'Warn ModalFrame variant highlighting amber border emphasis for reversible caution prompts.',
      calloutClass: 'wp-modal-callout wp-modal-callout--warn',
      calloutText:
        'Use the warn variant when proceeding may skip a backup or ignore version drift.',
      primaryBtnClass: 'wp-modal-btn wp-modal-btn--amber',
      primaryLabel: 'Proceed Carefully',
    },
    danger: {
      title: 'Destructive Action Dialog',
      description:
        'Danger ModalFrame variant highlighting rose border emphasis for irreversible actions.',
      calloutClass: 'wp-modal-callout wp-modal-callout--danger',
      calloutText:
        'Use the danger variant when force-killing processes or fencing out another host.',
      primaryBtnClass: 'wp-modal-btn wp-modal-btn--danger',
      primaryLabel: 'Confirm Destructive',
    },
  };

  const meta = variantMeta[variant];

  return (
    <ModalPreviewStage modalLabel={`ModalFrame (${variant})`} notify={notify}>
      {({ onDismiss }) => (
        <ModalFrame
          open
          title={meta.title}
          description={meta.description}
          variant={variant}
          dismissible
          onClose={() => onDismiss()}
          testId={`catalog-modal-frame-${variant}`}
          actions={
            <>
              <button type="button" className="wp-modal-btn" onClick={() => onDismiss()}>
                Cancel
              </button>
              <button
                type="button"
                className={meta.primaryBtnClass}
                onClick={() => {
                  notify(`Triggered "${meta.primaryLabel}" on ModalFrame (${variant}).`);
                }}
              >
                {meta.primaryLabel}
              </button>
            </>
          }
        >
          <div className={meta.calloutClass}>{meta.calloutText}</div>
        </ModalFrame>
      )}
    </ModalPreviewStage>
  );
}

function CloseGuardModalPreview({ presetId, notify }: CatalogRenderContext): ReactElement {
  const hostState = presetId === 'uploading' ? 'uploading' : 'hosting';
  const busy = presetId === 'busy';

  return (
    <ModalPreviewStage modalLabel="CloseGuardModal" notify={notify}>
      {({ onDismiss }) => (
        <CloseGuardModal
          open
          hostState={hostState}
          busy={busy}
          onHideToTray={() => {
            notify('Clicked "Hide to Tray" in CloseGuardModal.');
          }}
          onStopAndUpload={() => {
            notify('Clicked "Stop & Upload" in CloseGuardModal.');
          }}
          onCancel={() => onDismiss('Cancelled close guard dialog.')}
        />
      )}
    </ModalPreviewStage>
  );
}

function ConflictModalPreview({ presetId, notify }: CatalogRenderContext): ReactElement {
  const busy = presetId === 'busy';

  return (
    <ModalPreviewStage modalLabel="ConflictModal" notify={notify}>
      {({ onDismiss }) => (
        <ConflictModal
          open
          conflict={CATALOG_CONFLICT_INFO}
          busy={busy}
          onUseCloud={() => {
            notify('Clicked "Use Cloud" in ConflictModal.');
          }}
          onKeepLocal={() => {
            notify('Clicked "Keep Local" in ConflictModal.');
          }}
          onCancel={() => onDismiss('Cancelled conflict resolution dialog.')}
        />
      )}
    </ModalPreviewStage>
  );
}

function DriftWarningModalPreview({ presetId, notify }: CatalogRenderContext): ReactElement {
  const drift = presetId === 'mods_only' ? DRIFT_MODS_ONLY : CATALOG_DRIFT_MISMATCH;
  const busy = presetId === 'busy';

  return (
    <ModalPreviewStage modalLabel="DriftWarningModal" notify={notify}>
      {({ onDismiss }) => (
        <DriftWarningModal
          open
          drift={drift}
          busy={busy}
          onContinueAnyway={() => {
            notify('Clicked "Continue Anyway" in DriftWarningModal.');
          }}
          onCancel={() => onDismiss('Cancelled drift warning dialog.')}
        />
      )}
    </ModalPreviewStage>
  );
}

function EulaModalPreview({ presetId, notify }: CatalogRenderContext): ReactElement {
  const busy = presetId === 'busy';

  return (
    <ModalPreviewStage modalLabel="EulaModal" notify={notify}>
      {({ onDismiss }) => (
        <EulaModal
          open
          busy={busy}
          onAcceptEula={() => {
            notify('Clicked "Accept EULA" in EulaModal.');
          }}
          onCancel={() => onDismiss('Cancelled EULA acceptance dialog.')}
        />
      )}
    </ModalPreviewStage>
  );
}

function ForceKillModalPreview({ presetId, notify }: CatalogRenderContext): ReactElement {
  const busy = presetId === 'busy';

  return (
    <ModalPreviewStage modalLabel="ForceKillModal" notify={notify}>
      {({ onDismiss }) => (
        <ForceKillModal
          open
          busy={busy}
          onForceKill={() => {
            notify('Clicked "Force Kill Server" in ForceKillModal.');
          }}
          onKeepWaiting={() => onDismiss('Clicked "Keep Waiting" in ForceKillModal.')}
        />
      )}
    </ModalPreviewStage>
  );
}

function ForceTakeoverModalPreview({ presetId, notify }: CatalogRenderContext): ReactElement {
  const lock = presetId === 'no_lock' ? null : CATALOG_LOCK_FRIEND;
  const busy = presetId === 'busy';

  return (
    <ModalPreviewStage modalLabel="ForceTakeoverModal" notify={notify}>
      {({ onDismiss }) => (
        <ForceTakeoverModal
          open
          lock={lock}
          busy={busy}
          onConfirmTakeover={() => {
            notify('Clicked "Force Takeover" in ForceTakeoverModal.');
          }}
          onCancel={() => onDismiss('Cancelled force takeover dialog.')}
        />
      )}
    </ModalPreviewStage>
  );
}

function RetryUploadModalPreview({ presetId, notify }: CatalogRenderContext): ReactElement {
  const error = presetId === 'without_error' ? null : RETRY_UPLOAD_ERROR;
  const busy = presetId === 'busy';

  return (
    <ModalPreviewStage modalLabel="RetryUploadModal" notify={notify}>
      {({ onDismiss }) => (
        <RetryUploadModal
          open
          error={error}
          busy={busy}
          onRetryUpload={() => {
            notify('Clicked "Retry Upload" in RetryUploadModal.');
          }}
          onDismiss={() => onDismiss('Dismissed RetryUploadModal.')}
        />
      )}
    </ModalPreviewStage>
  );
}

export const modalsCatalogGroup: CatalogGroup = {
  id: 'modals',
  title: 'Modals & Safety Dialogs',
  description:
    'ModalFrame base primitive and all seven WorldPass safety dialogs with inline staging and full-viewport overlay testing.',
  items: [
    {
      id: 'modal-frame',
      title: 'ModalFrame',
      kind: 'modal',
      description:
        'Base accessible dialog frame supporting default, warn, and danger visual variants.',
      sourceFile: 'src/renderer/src/components/modals/ModalFrame.tsx',
      defaultPresetId: 'default',
      presets: [
        { id: 'default', label: 'Default' },
        { id: 'warn', label: 'Warn' },
        { id: 'danger', label: 'Danger' },
      ],
      render: (ctx) => <ModalFramePreview {...ctx} />,
    },
    {
      id: 'modal-close-guard',
      title: 'CloseGuardModal',
      kind: 'modal',
      description:
        'Window-close safety guard offering Hide to Tray or Stop & Upload when hosting or uploading.',
      sourceFile: 'src/renderer/src/components/modals/CloseGuardModal.tsx',
      defaultPresetId: 'hosting',
      presets: [
        { id: 'hosting', label: 'Hosting' },
        { id: 'uploading', label: 'Uploading' },
        { id: 'busy', label: 'Busy' },
      ],
      render: (ctx) => <CloseGuardModalPreview {...ctx} />,
    },
    {
      id: 'modal-conflict',
      title: 'ConflictModal',
      kind: 'modal',
      description: 'Side-by-side local vs. Cloudflare R2 snapshot conflict resolution dialog.',
      sourceFile: 'src/renderer/src/components/modals/ConflictModal.tsx',
      defaultPresetId: 'default',
      presets: [
        { id: 'default', label: 'Default' },
        { id: 'busy', label: 'Busy' },
      ],
      render: (ctx) => <ConflictModalPreview {...ctx} />,
    },
    {
      id: 'modal-drift-warning',
      title: 'DriftWarningModal',
      kind: 'modal',
      description:
        'Lists server.jar hash mismatch and added, removed, or modified mods/*.jar entries.',
      sourceFile: 'src/renderer/src/components/modals/DriftWarningModal.tsx',
      defaultPresetId: 'jar_and_mods',
      presets: [
        { id: 'jar_and_mods', label: 'Jar & Mods Drift' },
        { id: 'mods_only', label: 'Mods Only Drift' },
        { id: 'busy', label: 'Busy' },
      ],
      render: (ctx) => <DriftWarningModalPreview {...ctx} />,
    },
    {
      id: 'modal-eula',
      title: 'EulaModal',
      kind: 'modal',
      description: 'Minecraft EULA acceptance prompt writing eula=true to eula.txt.',
      sourceFile: 'src/renderer/src/components/modals/EulaModal.tsx',
      defaultPresetId: 'default',
      presets: [
        { id: 'default', label: 'Default' },
        { id: 'busy', label: 'Busy' },
      ],
      render: (ctx) => <EulaModalPreview {...ctx} />,
    },
    {
      id: 'modal-force-kill',
      title: 'ForceKillModal',
      kind: 'modal',
      description:
        '60-second graceful stop timeout warning with Keep Waiting and Force Kill actions.',
      sourceFile: 'src/renderer/src/components/modals/ForceKillModal.tsx',
      defaultPresetId: 'default',
      presets: [
        { id: 'default', label: 'Default' },
        { id: 'busy', label: 'Busy' },
      ],
      render: (ctx) => <ForceKillModalPreview {...ctx} />,
    },
    {
      id: 'modal-force-takeover',
      title: 'ForceTakeoverModal',
      kind: 'modal',
      description: 'Fencing-epoch takeover dialog with explicit confirmation checkbox.',
      sourceFile: 'src/renderer/src/components/modals/ForceTakeoverModal.tsx',
      defaultPresetId: 'with_lock',
      presets: [
        { id: 'with_lock', label: 'With Active Lock' },
        { id: 'no_lock', label: 'No Active Lock' },
        { id: 'busy', label: 'Busy' },
      ],
      render: (ctx) => <ForceTakeoverModalPreview {...ctx} />,
    },
    {
      id: 'modal-retry-upload',
      title: 'RetryUploadModal',
      kind: 'modal',
      description:
        'Upload failure recovery modal showing held lock status and optional error callout.',
      sourceFile: 'src/renderer/src/components/modals/RetryUploadModal.tsx',
      defaultPresetId: 'with_error',
      presets: [
        { id: 'with_error', label: 'With Error' },
        { id: 'without_error', label: 'Without Error' },
        { id: 'busy', label: 'Busy' },
      ],
      render: (ctx) => <RetryUploadModalPreview {...ctx} />,
    },
  ],
};
