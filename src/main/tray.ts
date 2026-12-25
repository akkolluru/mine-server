/**
 * System Tray controller and Close Guard for WorldPass.
 *
 * Prevents accidental window closure while hosting/stopping/uploading/upload_failed
 * and keeps the system tray status & quick actions synchronized with HostController.
 */

import type { BrowserWindow, Dialog, MenuItemConstructorOptions } from 'electron';
import type { HostControllerSnapshot, HostState } from './controller';

export const CLOSE_GUARD_STATES: readonly HostState[] = [
  'checking',
  'conflict',
  'downloading',
  'starting',
  'hosting',
  'stopping',
  'uploading',
  'upload_failed',
  'fenced',
] as const;

const CLOSE_GUARD_STATE_SET: ReadonlySet<HostState> = new Set(CLOSE_GUARD_STATES);

/**
 * Returns `true` when closing the main window must be intercepted by the Close Guard.
 */
export function isCloseGuardActive(state: HostState): boolean {
  return CLOSE_GUARD_STATE_SET.has(state);
}

/**
 * Maps a `HostState` to its concise user-facing tray status label.
 */
export function getTrayStatusLabel(state: HostState): string {
  switch (state) {
    case 'idle':
      return 'Idle';
    case 'checking':
      return 'Checking';
    case 'conflict':
      return 'Conflict';
    case 'downloading':
      return 'Downloading';
    case 'starting':
      return 'Starting';
    case 'hosting':
      return 'Hosting';
    case 'stopping':
      return 'Stopping';
    case 'uploading':
      return 'Uploading';
    case 'upload_failed':
      return 'Retry Required';
    case 'fenced':
      return 'Fenced';
    case 'error':
      return 'Error';
  }
}

export interface TrayLike {
  setToolTip(tooltip: string): void;
  setContextMenu(menu: unknown): void;
  on?(event: string, listener: () => void): void;
  destroy(): void;
}

export interface TrayHostControllerLike {
  getSnapshot(): Pick<HostControllerSnapshot, 'state'>;
  onStateChange(listener: (snapshot: HostControllerSnapshot) => void): () => void;
}

export interface TrayControllerDeps {
  readonly createTray: () => TrayLike;
  readonly buildMenu: (template: readonly MenuItemConstructorOptions[]) => unknown;
  readonly hostController: TrayHostControllerLike;
  readonly showWindow: () => void;
  readonly onStopAndUpload: () => void | Promise<unknown>;
  readonly onStopError?: (error: unknown) => void;
  readonly onQuit: () => void;
}

export interface TrayController {
  refresh(): void;
  getCurrentMenuTemplate(): readonly MenuItemConstructorOptions[];
  dispose(): void;
}

/**
 * Creates a system tray controller that displays live hosting status and quick actions
 * (`Status: <label>`, `Show Window`, `Stop & Upload`, `Quit`) and automatically updates
 * whenever `HostController` state changes.
 */
export function createTrayController(deps: TrayControllerDeps): TrayController {
  const tray = deps.createTray();
  let disposed = false;
  let currentTemplate: MenuItemConstructorOptions[] = [];

  const renderForState = (state: HostState): void => {
    if (disposed) {
      return;
    }
    const label = getTrayStatusLabel(state);
    const canStopAndUpload = state === 'hosting';

    currentTemplate = [
      {
        label: `Status: ${label}`,
        enabled: false,
      },
      { type: 'separator' },
      {
        label: 'Show Window',
        click: () => {
          deps.showWindow();
        },
      },
      {
        label: 'Stop & Upload',
        enabled: canStopAndUpload,
        click: () => {
          try {
            void Promise.resolve(deps.onStopAndUpload()).catch((error: unknown) => {
              deps.onStopError?.(error);
            });
          } catch (error: unknown) {
            deps.onStopError?.(error);
          }
        },
      },
      { type: 'separator' },
      {
        label: 'Quit',
        click: () => {
          deps.onQuit();
        },
      },
    ];

    tray.setToolTip(`WorldPass — ${label}`);
    tray.setContextMenu(deps.buildMenu(currentTemplate));
  };

  tray.on?.('double-click', () => {
    deps.showWindow();
  });

  renderForState(deps.hostController.getSnapshot().state);

  const unsubscribe = deps.hostController.onStateChange((snapshot) => {
    renderForState(snapshot.state);
  });

  return {
    refresh(): void {
      renderForState(deps.hostController.getSnapshot().state);
    },
    getCurrentMenuTemplate(): readonly MenuItemConstructorOptions[] {
      return currentTemplate;
    },
    dispose(): void {
      if (disposed) {
        return;
      }
      disposed = true;
      unsubscribe();
      tray.destroy();
    },
  };
}

export type CloseGuardAction = 'hide' | 'stop_and_upload' | 'cancel';
export type CloseGuardOutcome = 'allow' | 'hide' | 'stop_and_upload' | 'stop_failed' | 'cancel';

export interface CloseGuardEventLike {
  preventDefault(): void;
}

export interface HandleCloseGuardDeps {
  readonly event: CloseGuardEventLike;
  readonly state: HostState;
  readonly isQuitting?: boolean;
  readonly promptAction: (state: HostState) => Promise<CloseGuardAction>;
  readonly hideWindow: () => void;
  readonly stopAndUpload: () => Promise<unknown>;
  readonly closeWindow: () => void;
  readonly onStopError?: (error: unknown) => void;
}

/**
 * Intercepts window close when hosting/stopping/uploading/upload_failed is active,
 * preventing abrupt termination and executing the user's explicit choice.
 */
export async function handleCloseGuard(deps: HandleCloseGuardDeps): Promise<CloseGuardOutcome> {
  if (deps.isQuitting === true || !isCloseGuardActive(deps.state)) {
    return 'allow';
  }

  deps.event.preventDefault();

  const choice = await deps.promptAction(deps.state);
  switch (choice) {
    case 'hide': {
      deps.hideWindow();
      return 'hide';
    }
    case 'stop_and_upload': {
      try {
        await deps.stopAndUpload();
      } catch (error) {
        deps.onStopError?.(error);
        return 'stop_failed';
      }
      deps.closeWindow();
      return 'stop_and_upload';
    }
    case 'cancel': {
      return 'cancel';
    }
  }
}

export interface CloseGuardControllerLike {
  getSnapshot(): Pick<HostControllerSnapshot, 'state' | 'stopTimedOut' | 'lastError'>;
  onStateChange(listener: (snapshot: HostControllerSnapshot) => void): () => void;
  stopAndUpload(): Promise<unknown>;
  retryUpload(): Promise<unknown>;
}

/**
 * Returns a state-aware async action for the Close Guard's "Stop & Upload" choice:
 * - `hosting`: invokes `stopAndUpload()`.
 * - `upload_failed`: invokes `retryUpload()`.
 * - `stopping` / `uploading`: awaits the in-progress transition until `idle` (resolves)
 *   or a failure/timeout state (`upload_failed`, `fenced`, `error`, or `stopTimedOut`).
 */
export function createCloseGuardStopAction(
  controller: CloseGuardControllerLike,
): () => Promise<void> {
  return async (): Promise<void> => {
    const initial = controller.getSnapshot();
    if (initial.state === 'idle') {
      return;
    }

    if (initial.state === 'hosting') {
      await controller.stopAndUpload();
      return;
    }

    if (initial.state === 'upload_failed') {
      await controller.retryUpload();
      return;
    }

    if (initial.state !== 'stopping' && initial.state !== 'uploading') {
      throw new Error(
        initial.lastError?.message ??
          `Cannot Stop & Upload while in state "${initial.state}". Please resolve the current state before closing.`,
      );
    }

    const isFailureSnapshot = (
      snapshot: Pick<HostControllerSnapshot, 'state' | 'stopTimedOut'>,
    ): boolean =>
      snapshot.stopTimedOut ||
      snapshot.state === 'upload_failed' ||
      snapshot.state === 'fenced' ||
      snapshot.state === 'error';

    if (isFailureSnapshot(initial)) {
      throw new Error(
        initial.lastError?.message ??
          `Stop & Upload cannot complete while in state "${initial.state}".`,
      );
    }

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const finish = (fn: () => void): void => {
        if (settled) {
          return;
        }
        settled = true;
        unsubscribe();
        fn();
      };

      const checkSnapshot = (
        snapshot: Pick<HostControllerSnapshot, 'state' | 'stopTimedOut' | 'lastError'>,
      ): void => {
        if (snapshot.state === 'idle') {
          finish(resolve);
          return;
        }
        if (isFailureSnapshot(snapshot)) {
          const message =
            snapshot.lastError?.message ??
            (snapshot.stopTimedOut
              ? 'Minecraft server stop timed out. Use Force Kill or wait before closing.'
              : `Stop & Upload did not complete (state: ${snapshot.state}).`);
          finish(() => reject(new Error(message)));
        }
      };

      const unsubscribe = controller.onStateChange((snapshot) => {
        checkSnapshot(snapshot);
      });

      // Re-check immediately in case state transitioned before subscription attached.
      checkSnapshot(controller.getSnapshot());
    });
  };
}

const CLOSE_GUARD_STOPPABLE_STATES: ReadonlySet<HostState> = new Set<HostState>([
  'hosting',
  'stopping',
  'uploading',
  'upload_failed',
]);

/**
 * Default Electron message-box prompt for the Close Guard.
 */
export async function promptCloseGuardDialog(
  dialog: Pick<Dialog, 'showMessageBox'>,
  window: BrowserWindow,
  state: HostState,
): Promise<CloseGuardAction> {
  const statusLabel = getTrayStatusLabel(state);
  const canStopAndUpload = CLOSE_GUARD_STOPPABLE_STATES.has(state);

  if (canStopAndUpload) {
    const result = await dialog.showMessageBox(window, {
      type: 'warning',
      title: 'WorldPass is Active',
      message: `WorldPass is currently "${statusLabel}".`,
      detail:
        'Closing the app now could interrupt your Minecraft server or lose unsaved world progress. Choose how you want to proceed:',
      buttons: ['Hide to Tray', 'Stop & Upload', 'Cancel'],
      defaultId: 0,
      cancelId: 2,
      noLink: true,
    });

    if (result.response === 0) {
      return 'hide';
    }
    if (result.response === 1) {
      return 'stop_and_upload';
    }
    return 'cancel';
  }

  const result = await dialog.showMessageBox(window, {
    type: 'warning',
    title: 'WorldPass is Active',
    message: `WorldPass is currently "${statusLabel}".`,
    detail:
      'Closing the app now could interrupt an active operation. Choose how you want to proceed:',
    buttons: ['Hide to Tray', 'Cancel'],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  });

  if (result.response === 0) {
    return 'hide';
  }
  return 'cancel';
}
