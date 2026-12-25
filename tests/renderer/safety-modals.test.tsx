// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import {
  CloseGuardModal,
  ConflictModal,
  DriftWarningModal,
  EulaModal,
  ForceKillModal,
  ForceTakeoverModal,
  ModalFrame,
  RetryUploadModal,
} from '../../src/renderer/src/components/modals';
import './mock-worldpass';

describe('ModalFrame', () => {
  it('renders null when open is false', () => {
    const { container } = render(<ModalFrame open={false} title="Hidden Modal" />);
    expect(container.firstChild).toBeNull();
  });

  it('renders accessible dialog attributes and closes on Escape when dismissible', () => {
    const onClose = vi.fn();
    render(
      <ModalFrame open title="Accessible Modal" description="Helpful description" onClose={onClose}>
        <p>Body content</p>
      </ModalFrame>,
    );

    const dialog = screen.getByRole('dialog', { name: 'Accessible Modal' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveAttribute('aria-labelledby');

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('does not close on Escape when dismissible is false', () => {
    const onClose = vi.fn();
    render(<ModalFrame open title="Locked Modal" dismissible={false} onClose={onClose} />);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('ConflictModal', () => {
  const sampleConflict = {
    localSnapshotId: 'snap-041',
    localEpoch: 41,
    cloudSnapshotId: 'snap-042',
    cloudEpoch: 42,
    cloudUpdatedAt: '2026-12-23T09:30:00Z',
    cloudCreatedBy: 'Rohan',
  };

  it('shows local vs cloud summary and triggers Use Cloud, Keep Local, and Cancel', async () => {
    const user = userEvent.setup();
    const onUseCloud = vi.fn();
    const onKeepLocal = vi.fn();
    const onCancel = vi.fn();

    render(
      <ConflictModal
        open
        conflict={sampleConflict}
        onUseCloud={onUseCloud}
        onKeepLocal={onKeepLocal}
        onCancel={onCancel}
      />,
    );

    expect(screen.getByText('snap-041')).toBeInTheDocument();
    expect(screen.getByText('#41')).toBeInTheDocument();
    expect(screen.getByText('snap-042')).toBeInTheDocument();
    expect(screen.getByText('#42')).toBeInTheDocument();
    expect(screen.getByText('Rohan')).toBeInTheDocument();

    await user.click(
      screen.getByRole('button', { name: /Use Cloud \(backs up local to \.bak\)/i }),
    );
    expect(onUseCloud).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: 'Keep Local' }));
    expect(onKeepLocal).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});

describe('RetryUploadModal', () => {
  it('explains lock is safely held, displays error detail, and triggers Retry Upload / Dismiss', async () => {
    const user = userEvent.setup();
    const onRetryUpload = vi.fn();
    const onDismiss = vi.fn();

    render(
      <RetryUploadModal
        open
        error={{ code: 'NETWORK_ERROR', message: 'R2 upload timed out' }}
        onRetryUpload={onRetryUpload}
        onDismiss={onDismiss}
      />,
    );

    expect(screen.getByText(/Your lock is safely held/i)).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('NETWORK_ERROR: R2 upload timed out');

    await user.click(screen.getByRole('button', { name: 'Retry Upload' }));
    expect(onRetryUpload).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});

describe('DriftWarningModal', () => {
  it('lists server.jar change and added/removed/changed mods with Continue Anyway and Cancel', async () => {
    const user = userEvent.setup();
    const onContinueAnyway = vi.fn();
    const onCancel = vi.fn();

    render(
      <DriftWarningModal
        open
        drift={{
          matches: false,
          jarChanged: true,
          addedMods: ['sodium-0.6.jar'],
          removedMods: ['optifine-old.jar'],
          changedMods: ['lithium-0.14.jar'],
        }}
        onContinueAnyway={onContinueAnyway}
        onCancel={onCancel}
      />,
    );

    expect(screen.getByText(/server\.jar/i, { selector: 'strong' })).toBeInTheDocument();
    expect(screen.getByText('sodium-0.6.jar')).toBeInTheDocument();
    expect(screen.getByText('optifine-old.jar')).toBeInTheDocument();
    expect(screen.getByText('lithium-0.14.jar')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Continue Anyway' }));
    expect(onContinueAnyway).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('renders null when drift.matches is true', () => {
    const { container } = render(
      <DriftWarningModal
        open
        drift={{
          matches: true,
          jarChanged: false,
          addedMods: [],
          removedMods: [],
          changedMods: [],
        }}
        onContinueAnyway={vi.fn()}
        onCancel={vi.fn()}
      />,
    );

    expect(container.firstChild).toBeNull();
  });
});

describe('ForceTakeoverModal', () => {
  const sampleLock = {
    ownerId: 'client-friend',
    ownerName: 'Rohan',
    epoch: 4,
    leaseExpiresAt: '2026-12-23T10:02:00Z',
    state: 'hosting' as const,
    serverDateIso: '2026-12-23T10:05:00Z',
  };

  it('requires confirmation checkbox before enabling Force Takeover and displays epoch + 1', async () => {
    const user = userEvent.setup();
    const onConfirmTakeover = vi.fn();
    const onCancel = vi.fn();

    render(
      <ForceTakeoverModal
        open
        lock={sampleLock}
        onConfirmTakeover={onConfirmTakeover}
        onCancel={onCancel}
      />,
    );

    expect(screen.getByText(/Epoch #4 -> #5/i)).toBeInTheDocument();
    expect(screen.getByText('Rohan')).toBeInTheDocument();

    const confirmBtn = screen.getByRole('button', { name: 'Force Takeover' });
    expect(confirmBtn).toBeDisabled();

    const checkbox = screen.getByRole('checkbox');
    await user.click(checkbox);
    expect(confirmBtn).toBeEnabled();

    await user.click(confirmBtn);
    expect(onConfirmTakeover).toHaveBeenCalledTimes(1);
  });
});

describe('EulaModal', () => {
  it('renders EULA prompt and handles Accept EULA and Cancel', async () => {
    const user = userEvent.setup();
    const onAcceptEula = vi.fn();
    const onCancel = vi.fn();

    render(<EulaModal open onAcceptEula={onAcceptEula} onCancel={onCancel} />);

    expect(screen.getByRole('dialog', { name: 'Accept Minecraft EULA' })).toBeInTheDocument();
    expect(screen.getByText(/eula=true/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Accept EULA' }));
    expect(onAcceptEula).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});

describe('CloseGuardModal', () => {
  it('offers Hide to Tray, Stop & Upload, and Cancel actions', async () => {
    const user = userEvent.setup();
    const onHideToTray = vi.fn();
    const onStopAndUpload = vi.fn();
    const onCancel = vi.fn();

    render(
      <CloseGuardModal
        open
        hostState="hosting"
        onHideToTray={onHideToTray}
        onStopAndUpload={onStopAndUpload}
        onCancel={onCancel}
      />,
    );

    expect(screen.getByText('hosting')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Hide to Tray' }));
    expect(onHideToTray).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: 'Stop & Upload' }));
    expect(onStopAndUpload).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});

describe('ForceKillModal', () => {
  it('renders 60s timeout warning and handles Force Kill Server and Keep Waiting', async () => {
    const user = userEvent.setup();
    const onForceKill = vi.fn();
    const onKeepWaiting = vi.fn();

    render(<ForceKillModal open onForceKill={onForceKill} onKeepWaiting={onKeepWaiting} />);

    expect(screen.getByRole('dialog', { name: /60s/i })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Force Kill Server' }));
    expect(onForceKill).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: 'Keep Waiting' }));
    expect(onKeepWaiting).toHaveBeenCalledTimes(1);
  });
});
