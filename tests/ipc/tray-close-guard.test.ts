import type { MenuItemConstructorOptions } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import type { HostControllerSnapshot, HostState } from '../../src/main/controller';
import {
  CLOSE_GUARD_STATES,
  createTrayController,
  getTrayStatusLabel,
  handleCloseGuard,
  isCloseGuardActive,
  type CloseGuardAction,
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
    expect(CLOSE_GUARD_STATES).toEqual(['hosting', 'stopping', 'uploading', 'upload_failed']);

    const activeStates: HostState[] = ['hosting', 'stopping', 'uploading', 'upload_failed'];
    const inactiveStates: HostState[] = [
      'idle',
      'checking',
      'conflict',
      'downloading',
      'starting',
      'fenced',
      'error',
    ];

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
