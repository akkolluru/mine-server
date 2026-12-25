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

const LOCK_SESSION_LABELS: Readonly<Record<string, string>> = {
  close_guard_hosting: 'CloseGuardModal (Hosting)',
  close_guard_uploading: 'CloseGuardModal (Uploading)',
  force_takeover_lock: 'ForceTakeoverModal (With Lock)',
  force_takeover_no_lock: 'ForceTakeoverModal (No Lock)',
  force_kill: 'ForceKillModal',
};

function LockSessionModalsPreview({ presetId, notify }: CatalogRenderContext): ReactElement {
  const modalLabel = LOCK_SESSION_LABELS[presetId] ?? 'CloseGuardModal';

  return (
    <ModalPreviewStage key={presetId} modalLabel={modalLabel} notify={notify}>
      {({ onDismiss }) => {
        switch (presetId) {
          case 'close_guard_uploading':
            return (
              <CloseGuardModal
                open
                hostState="uploading"
                onHideToTray={() => notify('Clicked "Hide to Tray" in CloseGuardModal.')}
                onStopAndUpload={() => notify('Clicked "Stop & Upload" in CloseGuardModal.')}
                onCancel={() => onDismiss('Cancelled close guard dialog.')}
              />
            );
          case 'force_takeover_lock':
            return (
              <ForceTakeoverModal
                open
                lock={CATALOG_LOCK_FRIEND}
                onConfirmTakeover={() => notify('Clicked "Force Takeover" in ForceTakeoverModal.')}
                onCancel={() => onDismiss('Cancelled force takeover dialog.')}
              />
            );
          case 'force_takeover_no_lock':
            return (
              <ForceTakeoverModal
                open
                lock={null}
                onConfirmTakeover={() => notify('Clicked "Force Takeover" in ForceTakeoverModal.')}
                onCancel={() => onDismiss('Cancelled force takeover dialog.')}
              />
            );
          case 'force_kill':
            return (
              <ForceKillModal
                open
                onForceKill={() => notify('Clicked "Force Kill Server" in ForceKillModal.')}
                onKeepWaiting={() => onDismiss('Clicked "Keep Waiting" in ForceKillModal.')}
              />
            );
          case 'close_guard_hosting':
          default:
            return (
              <CloseGuardModal
                open
                hostState="hosting"
                onHideToTray={() => notify('Clicked "Hide to Tray" in CloseGuardModal.')}
                onStopAndUpload={() => notify('Clicked "Stop & Upload" in CloseGuardModal.')}
                onCancel={() => onDismiss('Cancelled close guard dialog.')}
              />
            );
        }
      }}
    </ModalPreviewStage>
  );
}

const SYNC_SAFETY_LABELS: Readonly<Record<string, string>> = {
  conflict: 'ConflictModal',
  drift_jar_and_mods: 'DriftWarningModal (Jar & Mods)',
  drift_mods_only: 'DriftWarningModal (Mods Only)',
  retry_upload_error: 'RetryUploadModal (With Error)',
  retry_upload_no_error: 'RetryUploadModal (Without Error)',
};

function SyncSafetyModalsPreview({ presetId, notify }: CatalogRenderContext): ReactElement {
  const modalLabel = SYNC_SAFETY_LABELS[presetId] ?? 'ConflictModal';

  return (
    <ModalPreviewStage key={presetId} modalLabel={modalLabel} notify={notify}>
      {({ onDismiss }) => {
        switch (presetId) {
          case 'drift_jar_and_mods':
            return (
              <DriftWarningModal
                open
                drift={CATALOG_DRIFT_MISMATCH}
                onContinueAnyway={() => notify('Clicked "Continue Anyway" in DriftWarningModal.')}
                onCancel={() => onDismiss('Cancelled drift warning dialog.')}
              />
            );
          case 'drift_mods_only':
            return (
              <DriftWarningModal
                open
                drift={DRIFT_MODS_ONLY}
                onContinueAnyway={() => notify('Clicked "Continue Anyway" in DriftWarningModal.')}
                onCancel={() => onDismiss('Cancelled drift warning dialog.')}
              />
            );
          case 'retry_upload_error':
            return (
              <RetryUploadModal
                open
                error={RETRY_UPLOAD_ERROR}
                onRetryUpload={() => notify('Clicked "Retry Upload" in RetryUploadModal.')}
                onDismiss={() => onDismiss('Dismissed RetryUploadModal.')}
              />
            );
          case 'retry_upload_no_error':
            return (
              <RetryUploadModal
                open
                error={null}
                onRetryUpload={() => notify('Clicked "Retry Upload" in RetryUploadModal.')}
                onDismiss={() => onDismiss('Dismissed RetryUploadModal.')}
              />
            );
          case 'conflict':
          default:
            return (
              <ConflictModal
                open
                conflict={CATALOG_CONFLICT_INFO}
                onUseCloud={() => notify('Clicked "Use Cloud" in ConflictModal.')}
                onKeepLocal={() => notify('Clicked "Keep Local" in ConflictModal.')}
                onCancel={() => onDismiss('Cancelled conflict resolution dialog.')}
              />
            );
        }
      }}
    </ModalPreviewStage>
  );
}

const FRAME_VARIANT_META: Readonly<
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
    description: 'Default ModalFrame variant used for neutral confirmations and onboarding steps.',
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
    calloutText: 'Use the warn variant when proceeding may skip a backup or ignore version drift.',
    primaryBtnClass: 'wp-modal-btn wp-modal-btn--amber',
    primaryLabel: 'Proceed Carefully',
  },
  danger: {
    title: 'Destructive Action Dialog',
    description:
      'Danger ModalFrame variant highlighting rose border emphasis for irreversible actions.',
    calloutClass: 'wp-modal-callout wp-modal-callout--danger',
    calloutText: 'Use the danger variant when force-killing processes or fencing out another host.',
    primaryBtnClass: 'wp-modal-btn wp-modal-btn--danger',
    primaryLabel: 'Confirm Destructive',
  },
};

const EULA_FRAME_LABELS: Readonly<Record<string, string>> = {
  eula_default: 'EulaModal',
  eula_busy: 'EulaModal (Busy)',
  frame_default: 'ModalFrame (default)',
  frame_warn: 'ModalFrame (warn)',
  frame_danger: 'ModalFrame (danger)',
};

function EulaFrameModalsPreview({ presetId, notify }: CatalogRenderContext): ReactElement {
  const modalLabel = EULA_FRAME_LABELS[presetId] ?? 'EulaModal';

  return (
    <ModalPreviewStage key={presetId} modalLabel={modalLabel} notify={notify}>
      {({ onDismiss }) => {
        if (
          presetId === 'frame_default' ||
          presetId === 'frame_warn' ||
          presetId === 'frame_danger'
        ) {
          const variant =
            presetId === 'frame_warn' ? 'warn' : presetId === 'frame_danger' ? 'danger' : 'default';
          const meta = FRAME_VARIANT_META[variant];

          return (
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
          );
        }

        const busy = presetId === 'eula_busy';
        return (
          <EulaModal
            open
            busy={busy}
            onAcceptEula={() => notify('Clicked "Accept EULA" in EulaModal.')}
            onCancel={() => onDismiss('Cancelled EULA acceptance dialog.')}
          />
        );
      }}
    </ModalPreviewStage>
  );
}

export const modalsCatalogGroup: CatalogGroup = {
  id: 'modals',
  title: 'Modals & Safety Dialogs',
  description:
    'ModalFrame base primitive and all seven WorldPass safety dialogs grouped into lock/session, sync/safety, and EULA/frame previews with inline staging and full-viewport overlay testing.',
  items: [
    {
      id: 'modals-lock-session',
      title: 'Lock & Session Modals',
      kind: 'modal',
      description:
        'Session close guard, fencing-epoch force takeover, and 60s graceful stop timeout force-kill dialogs.',
      sourceFile: 'src/renderer/src/components/modals/CloseGuardModal.tsx',
      defaultPresetId: 'close_guard_hosting',
      presets: [
        { id: 'close_guard_hosting', label: 'Close Guard (Hosting)' },
        { id: 'close_guard_uploading', label: 'Close Guard (Uploading)' },
        { id: 'force_takeover_lock', label: 'Force Takeover (With Lock)' },
        { id: 'force_takeover_no_lock', label: 'Force Takeover (No Lock)' },
        { id: 'force_kill', label: 'Force Kill (60s Timeout)' },
      ],
      render: (ctx) => <LockSessionModalsPreview key={ctx.presetId} {...ctx} />,
    },
    {
      id: 'modals-sync-safety',
      title: 'Sync & Safety Modals',
      kind: 'modal',
      description:
        'Local vs. Cloudflare R2 conflict resolution, server.jar/mods drift warning, and upload failure recovery dialogs.',
      sourceFile: 'src/renderer/src/components/modals/ConflictModal.tsx',
      defaultPresetId: 'conflict',
      presets: [
        { id: 'conflict', label: 'Conflict' },
        { id: 'drift_jar_and_mods', label: 'Drift (Jar & Mods)' },
        { id: 'drift_mods_only', label: 'Drift (Mods Only)' },
        { id: 'retry_upload_error', label: 'Retry Upload (Error)' },
        { id: 'retry_upload_no_error', label: 'Retry Upload (No Error)' },
      ],
      render: (ctx) => <SyncSafetyModalsPreview key={ctx.presetId} {...ctx} />,
    },
    {
      id: 'modals-eula-frame',
      title: 'EULA & Base Modal Frame',
      kind: 'modal',
      description:
        'Minecraft EULA acceptance dialog and ModalFrame base primitive across default, warn, and danger variants.',
      sourceFile: 'src/renderer/src/components/modals/EulaModal.tsx',
      defaultPresetId: 'eula_default',
      presets: [
        { id: 'eula_default', label: 'EULA (Default)' },
        { id: 'eula_busy', label: 'EULA (Busy)' },
        { id: 'frame_default', label: 'ModalFrame (Default)' },
        { id: 'frame_warn', label: 'ModalFrame (Warn)' },
        { id: 'frame_danger', label: 'ModalFrame (Danger)' },
      ],
      render: (ctx) => <EulaFrameModalsPreview key={ctx.presetId} {...ctx} />,
    },
  ],
};
