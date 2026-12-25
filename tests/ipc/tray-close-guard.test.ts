import type { BrowserWindow, Dialog, MenuItemConstructorOptions } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import type { HostControllerSnapshot, HostState } from '../../src/main/controller';
import {
  CLOSE_GUARD_STATES,
  createCloseGuardStopAction,
  createTrayController,
  getTrayStatusLabel,
  handleCloseGuard,
  isCloseGuardActive,
  promptCloseGuardDialog,
  type CloseGuardAction,
  type CloseGuardControllerLike,
  type TrayHostControllerLike,
  type TrayLike,
} from '../../src/main/tray';

function makeSnapshot(state: HostState): HostControllerSnapshot {
  return {
    state,
    worldId: 'smp-main',
    lock: null,
    tunnelStatus: 'stopped',
    tunnelAddress: null,
    drift: null,
    conflict: null,
    stopTimedOut: false,
    lastError: null,
    latestMetadata: null,
    serverReady: false,
  };
}

describe('tray status labels and close guard state classification', () => {
  it('classifies CLOSE_GUARD_STATES accurately', () => {
    expect(CLOSE_GUARD_STATES).toEqual([
      'checking',
      'conflict',
      'downloading',
      'starting',
      'hosting',
      'stopping',
      'uploading',
      'upload_failed',
      'fenced',
    ]);

    const activeStates: HostState[] = [
      'checking',
      'conflict',
      'downloading',
      'starting',
      'hosting',
      'stopping',
      'uploading',
      'upload_failed',
      'fenced',
    ];
    const inactiveStates: HostState[] = ['idle', 'error'];

    for (const state of activeStates) {
      expect(isCloseGuardActive(state)).toBe(true);
    }
    for (const state of inactiveStates) {
      expect(isCloseGuardActive(state)).toBe(false);
    }
  });

  it('maps every HostState to its expected tray label', () => {
    const expected: Record<HostState, string> = {
      idle: 'Idle',
      checking: 'Checking',
      conflict: 'Conflict',
      downloading: 'Downloading',
      starting: 'Starting',
      hosting: 'Hosting',
      stopping: 'Stopping',
      uploading: 'Uploading',
      upload_failed: 'Retry Required',
      fenced: 'Fenced',
      error: 'Error',
    };

    for (const [state, label] of Object.entries(expected) as Array<[HostState, string]>) {
      expect(getTrayStatusLabel(state)).toBe(label);
    }
  });
});

describe('createTrayController', () => {
  it('builds menu, updates dynamically on state changes, invokes actions, and cleans up on dispose', () => {
    let currentState: HostState = 'idle';
    const listeners = new Set<(snapshot: HostControllerSnapshot) => void>();
    const trayListeners = new Map<string, () => void>();

    const hostController: TrayHostControllerLike = {
      getSnapshot: () => ({ state: currentState }),
      onStateChange: (listener) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    };

    const setToolTip = vi.fn();
    const setContextMenu = vi.fn();
    const destroy = vi.fn();

    const tray: TrayLike = {
      setToolTip,
      setContextMenu,
      on: (event, listener) => {
        trayListeners.set(event, listener);
      },
      destroy,
    };

    const showWindow = vi.fn();
    const onStopAndUpload = vi.fn();
    const onQuit = vi.fn();

    const controller = createTrayController({
      createTray: () => tray,
      buildMenu: (template) => template,
      hostController,
      showWindow,
      onStopAndUpload,
      onQuit,
    });

    // Initial state: idle
    expect(setToolTip).toHaveBeenLastCalledWith('WorldPass — Idle');
    const idleItems = controller.getCurrentMenuTemplate();
    expect(idleItems.find((item) => item.label === 'Status: Idle')?.enabled).toBe(false);
    expect(idleItems.find((item) => item.label === 'Stop & Upload')?.enabled).toBe(false);

    // Transition to hosting -> Stop & Upload enabled
    currentState = 'hosting';
    for (const listener of listeners) {
      listener(makeSnapshot('hosting'));
    }
    expect(setToolTip).toHaveBeenLastCalledWith('WorldPass — Hosting');
    const hostingItems = controller.getCurrentMenuTemplate();
    expect(hostingItems.find((item) => item.label === 'Status: Hosting')?.enabled).toBe(false);
    const stopItem = hostingItems.find((item) => item.label === 'Stop & Upload');
    expect(stopItem?.enabled).toBe(true);

    // Click menu items & double-click tray
    const triggerClick = (item: MenuItemConstructorOptions | undefined) => {
      if (item?.click !== undefined) {
        (item.click as () => void)();
      }
    };

    triggerClick(hostingItems.find((item) => item.label === 'Show Window'));
    triggerClick(stopItem);
    triggerClick(hostingItems.find((item) => item.label === 'Quit'));
    trayListeners.get('double-click')?.();

    expect(showWindow).toHaveBeenCalledTimes(2);
    expect(onStopAndUpload).toHaveBeenCalledTimes(1);
    expect(onQuit).toHaveBeenCalledTimes(1);

    // Transition to upload_failed -> Retry Required
    currentState = 'upload_failed';
    for (const listener of listeners) {
      listener(makeSnapshot('upload_failed'));
    }
    expect(setToolTip).toHaveBeenLastCalledWith('WorldPass — Retry Required');
    expect(
      controller.getCurrentMenuTemplate().find((item) => item.label === 'Status: Retry Required'),
    ).toBeDefined();

    // Dispose unsubscribes and destroys tray
    controller.dispose();
    expect(listeners.size).toBe(0);
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it('reports errors from tray Stop & Upload via onStopError instead of swallowing them', async () => {
    const onStopError = vi.fn();
    const tray: TrayLike = {
      setToolTip: vi.fn(),
      setContextMenu: vi.fn(),
      destroy: vi.fn(),
    };

    const controller = createTrayController({
      createTray: () => tray,
      buildMenu: (template) => template,
      hostController: {
        getSnapshot: () => ({ state: 'hosting' }),
        onStateChange: () => () => undefined,
      },
      showWindow: vi.fn(),
      onStopAndUpload: async () => {
        throw new Error('R2 upload failed');
      },
      onStopError,
      onQuit: vi.fn(),
    });

    const stopItem = controller
      .getCurrentMenuTemplate()
      .find((item) => item.label === 'Stop & Upload');
    expect(stopItem?.enabled).toBe(true);
    (stopItem?.click as () => void)();

    await Promise.resolve();
    await Promise.resolve();
    expect(onStopError).toHaveBeenCalledTimes(1);
    expect((onStopError.mock.calls[0]?.[0] as Error).message).toBe('R2 upload failed');

    controller.dispose();
  });
});

describe('handleCloseGuard', () => {
  it('allows closing immediately when state is idle or isQuitting is true', async () => {
    const preventDefault = vi.fn();
    const promptAction = vi.fn<() => Promise<CloseGuardAction>>(async () => 'cancel');
    const hideWindow = vi.fn();
    const stopAndUpload = vi.fn(async () => undefined);
    const closeWindow = vi.fn();

    const idleOutcome = await handleCloseGuard({
      event: { preventDefault },
      state: 'idle',
      promptAction,
      hideWindow,
      stopAndUpload,
      closeWindow,
    });
    expect(idleOutcome).toBe('allow');
    expect(preventDefault).not.toHaveBeenCalled();
    expect(promptAction).not.toHaveBeenCalled();

    const quittingOutcome = await handleCloseGuard({
      event: { preventDefault },
      state: 'hosting',
      isQuitting: true,
      promptAction,
      hideWindow,
      stopAndUpload,
      closeWindow,
    });
    expect(quittingOutcome).toBe('allow');
    expect(preventDefault).not.toHaveBeenCalled();
    expect(promptAction).not.toHaveBeenCalled();
  });

  it('prevents close and hides to tray when user selects "hide"', async () => {
    const preventDefault = vi.fn();
    const hideWindow = vi.fn();
    const stopAndUpload = vi.fn(async () => undefined);
    const closeWindow = vi.fn();

    const outcome = await handleCloseGuard({
      event: { preventDefault },
      state: 'hosting',
      promptAction: async () => 'hide',
      hideWindow,
      stopAndUpload,
      closeWindow,
    });

    expect(outcome).toBe('hide');
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(hideWindow).toHaveBeenCalledTimes(1);
    expect(stopAndUpload).not.toHaveBeenCalled();
    expect(closeWindow).not.toHaveBeenCalled();
  });

  it('prevents close, runs stopAndUpload, and closes window on "stop_and_upload"', async () => {
    const preventDefault = vi.fn();
    const hideWindow = vi.fn();
    const order: string[] = [];
    const stopAndUpload = vi.fn(async () => {
      order.push('stop');
    });
    const closeWindow = vi.fn(() => {
      order.push('close');
    });

    const outcome = await handleCloseGuard({
      event: { preventDefault },
      state: 'hosting',
      promptAction: async () => 'stop_and_upload',
      hideWindow,
      stopAndUpload,
      closeWindow,
    });

    expect(outcome).toBe('stop_and_upload');
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(order).toEqual(['stop', 'close']);
    expect(hideWindow).not.toHaveBeenCalled();
  });

  it('keeps window open and reports error if stopAndUpload fails during close guard', async () => {
    const preventDefault = vi.fn();
    const hideWindow = vi.fn();
    const closeWindow = vi.fn();
    const onStopError = vi.fn();
    const failure = new Error('network down');

    const outcome = await handleCloseGuard({
      event: { preventDefault },
      state: 'uploading',
      promptAction: async () => 'stop_and_upload',
      hideWindow,
      stopAndUpload: async () => {
        throw failure;
      },
      closeWindow,
      onStopError,
    });

    expect(outcome).toBe('stop_failed');
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(onStopError).toHaveBeenCalledWith(failure);
    expect(closeWindow).not.toHaveBeenCalled();
  });

  it('prevents close and keeps window open on "cancel"', async () => {
    const preventDefault = vi.fn();
    const hideWindow = vi.fn();
    const stopAndUpload = vi.fn(async () => undefined);
    const closeWindow = vi.fn();

    const outcome = await handleCloseGuard({
      event: { preventDefault },
      state: 'upload_failed',
      promptAction: async () => 'cancel',
      hideWindow,
      stopAndUpload,
      closeWindow,
    });

    expect(outcome).toBe('cancel');
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(hideWindow).not.toHaveBeenCalled();
    expect(stopAndUpload).not.toHaveBeenCalled();
    expect(closeWindow).not.toHaveBeenCalled();
  });
});

describe('createCloseGuardStopAction (state-aware Close Guard stop/upload)', () => {
  function createMockCloseGuardController(initial: HostControllerSnapshot) {
    let current = initial;
    const listeners = new Set<(snapshot: HostControllerSnapshot) => void>();
    const stopAndUpload = vi.fn(async () => {
      current = makeSnapshot('idle');
    });
    const retryUpload = vi.fn(async () => {
      current = makeSnapshot('idle');
    });

    const controller: CloseGuardControllerLike = {
      getSnapshot: () => current,
      onStateChange: (listener) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      stopAndUpload,
      retryUpload,
    };

    return {
      controller,
      stopAndUpload,
      retryUpload,
      emit(next: HostControllerSnapshot) {
        current = next;
        for (const listener of listeners) {
          listener(next);
        }
      },
      listenerCount: () => listeners.size,
    };
  }

  it('invokes retryUpload() in upload_failed state and closes window on success', async () => {
    const mock = createMockCloseGuardController(makeSnapshot('upload_failed'));
    const preventDefault = vi.fn();
    const closeWindow = vi.fn();
    const onStopError = vi.fn();

    const outcome = await handleCloseGuard({
      event: { preventDefault },
      state: 'upload_failed',
      promptAction: async () => 'stop_and_upload',
      hideWindow: vi.fn(),
      stopAndUpload: createCloseGuardStopAction(mock.controller),
      closeWindow,
      onStopError,
    });

    expect(outcome).toBe('stop_and_upload');
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(mock.retryUpload).toHaveBeenCalledTimes(1);
    expect(mock.stopAndUpload).not.toHaveBeenCalled();
    expect(closeWindow).toHaveBeenCalledTimes(1);
    expect(onStopError).not.toHaveBeenCalled();
  });

  it('waits for in-progress uploading state to reach idle and then closes window', async () => {
    const mock = createMockCloseGuardController(makeSnapshot('uploading'));
    const preventDefault = vi.fn();
    const closeWindow = vi.fn();
    const onStopError = vi.fn();

    const guardPromise = handleCloseGuard({
      event: { preventDefault },
      state: 'uploading',
      promptAction: async () => 'stop_and_upload',
      hideWindow: vi.fn(),
      stopAndUpload: createCloseGuardStopAction(mock.controller),
      closeWindow,
      onStopError,
    });

    // Wait a tick for subscription to attach, then transition to idle
    await Promise.resolve();
    await Promise.resolve();
    expect(mock.listenerCount()).toBe(1);

    mock.emit(makeSnapshot('idle'));

    const outcome = await guardPromise;
    expect(outcome).toBe('stop_and_upload');
    expect(mock.stopAndUpload).not.toHaveBeenCalled();
    expect(mock.retryUpload).not.toHaveBeenCalled();
    expect(closeWindow).toHaveBeenCalledTimes(1);
    expect(onStopError).not.toHaveBeenCalled();
    expect(mock.listenerCount()).toBe(0);
  });

  it('reports error and keeps window open if in-progress uploading transitions to upload_failed', async () => {
    const mock = createMockCloseGuardController(makeSnapshot('uploading'));
    const preventDefault = vi.fn();
    const closeWindow = vi.fn();
    const onStopError = vi.fn();

    const guardPromise = handleCloseGuard({
      event: { preventDefault },
      state: 'uploading',
      promptAction: async () => 'stop_and_upload',
      hideWindow: vi.fn(),
      stopAndUpload: createCloseGuardStopAction(mock.controller),
      closeWindow,
      onStopError,
    });

    await Promise.resolve();
    await Promise.resolve();

    mock.emit({
      ...makeSnapshot('upload_failed'),
      lastError: { code: 'UPLOAD_FAILED', message: 'R2 unreachable' },
    });

    const outcome = await guardPromise;
    expect(outcome).toBe('stop_failed');
    expect(closeWindow).not.toHaveBeenCalled();
    expect(onStopError).toHaveBeenCalledTimes(1);
    expect((onStopError.mock.calls[0]?.[0] as Error).message).toContain('R2 unreachable');
    expect(mock.listenerCount()).toBe(0);
  });

  it('reports error and keeps window open if stopping times out', async () => {
    const mock = createMockCloseGuardController(makeSnapshot('stopping'));
    const closeWindow = vi.fn();
    const onStopError = vi.fn();

    const guardPromise = handleCloseGuard({
      event: { preventDefault: vi.fn() },
      state: 'stopping',
      promptAction: async () => 'stop_and_upload',
      hideWindow: vi.fn(),
      stopAndUpload: createCloseGuardStopAction(mock.controller),
      closeWindow,
      onStopError,
    });

    await Promise.resolve();
    await Promise.resolve();

    mock.emit({
      ...makeSnapshot('stopping'),
      stopTimedOut: true,
    });

    const outcome = await guardPromise;
    expect(outcome).toBe('stop_failed');
    expect(closeWindow).not.toHaveBeenCalled();
    expect(onStopError).toHaveBeenCalledTimes(1);
    expect(mock.listenerCount()).toBe(0);
  });

  it('returns cleanly for idle and throws explicit errors for non-stoppable active states (no TOCTOU silent quit)', async () => {
    const idleMock = createMockCloseGuardController(makeSnapshot('idle'));
    await expect(createCloseGuardStopAction(idleMock.controller)()).resolves.toBeUndefined();

    const nonStoppableStates: HostState[] = [
      'fenced',
      'error',
      'conflict',
      'checking',
      'downloading',
      'starting',
    ];

    for (const state of nonStoppableStates) {
      const mock = createMockCloseGuardController(makeSnapshot(state));
      await expect(createCloseGuardStopAction(mock.controller)()).rejects.toThrow(
        new RegExp(`state "${state}"`),
      );
    }
  });
});

describe('promptCloseGuardDialog', () => {
  const fakeWindow = {} as BrowserWindow;

  it('offers Hide to Tray, Stop & Upload, Cancel for stoppable states', async () => {
    const stoppableStates: HostState[] = ['hosting', 'stopping', 'uploading', 'upload_failed'];

    for (const state of stoppableStates) {
      const showMessageBox = vi
        .fn()
        .mockResolvedValueOnce({ response: 0, checkboxChecked: false })
        .mockResolvedValueOnce({ response: 1, checkboxChecked: false })
        .mockResolvedValueOnce({ response: 2, checkboxChecked: false });
      const fakeDialog = {
        showMessageBox: showMessageBox as unknown as Dialog['showMessageBox'],
      };

      expect(await promptCloseGuardDialog(fakeDialog, fakeWindow, state)).toBe('hide');
      expect(await promptCloseGuardDialog(fakeDialog, fakeWindow, state)).toBe('stop_and_upload');
      expect(await promptCloseGuardDialog(fakeDialog, fakeWindow, state)).toBe('cancel');

      expect(showMessageBox).toHaveBeenCalledWith(
        fakeWindow,
        expect.objectContaining({
          buttons: ['Hide to Tray', 'Stop & Upload', 'Cancel'],
          cancelId: 2,
        }),
      );
    }
  });

  it('offers only Hide to Tray and Cancel for non-stoppable guarded states', async () => {
    const nonStoppableGuardedStates: HostState[] = [
      'checking',
      'conflict',
      'downloading',
      'starting',
      'fenced',
    ];

    for (const state of nonStoppableGuardedStates) {
      const showMessageBox = vi
        .fn()
        .mockResolvedValueOnce({ response: 0, checkboxChecked: false })
        .mockResolvedValueOnce({ response: 1, checkboxChecked: false });
      const fakeDialog = {
        showMessageBox: showMessageBox as unknown as Dialog['showMessageBox'],
      };

      expect(await promptCloseGuardDialog(fakeDialog, fakeWindow, state)).toBe('hide');
      expect(await promptCloseGuardDialog(fakeDialog, fakeWindow, state)).toBe('cancel');

      expect(showMessageBox).toHaveBeenCalledWith(
        fakeWindow,
        expect.objectContaining({
          buttons: ['Hide to Tray', 'Cancel'],
          cancelId: 1,
        }),
      );
    }
  });
});
