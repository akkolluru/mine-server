import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, shell, Tray } from 'electron';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ConfigStore, createElectronSafeStorageAdapter, SecretStore } from './config';
import { HostController } from './controller';
import { registerIpcHandlers, type IpcHandlerRegistration } from './ipc';
import { IPC_CHANNELS } from '../shared/channels';
import {
  createCloseGuardStopAction,
  createTrayController,
  handleCloseGuard,
  isCloseGuardActive,
  promptCloseGuardDialog,
  type TrayController,
} from './tray';
import { UpdateManager } from './updates';

let mainWindow: BrowserWindow | null = null;
let hostController: HostController | null = null;
let ipcRegistration: IpcHandlerRegistration | null = null;
let trayController: TrayController | null = null;
let isQuitting = false;
let closeGuardInFlight = false;
let shutdownInFlight = false;
let shutdownCompleted = false;

function isAllowedDevRendererUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
    );
  } catch {
    return false;
  }
}

function loadTrayIcon(): Electron.NativeImage {
  const iconPath = app.isPackaged
    ? join(process.resourcesPath, 'tray-icon.png')
    : join(__dirname, '../../build/icon.png');
  const image = nativeImage.createFromPath(iconPath);
  if (image.isEmpty()) {
    return nativeImage.createEmpty();
  }
  const size = process.platform === 'darwin' ? 16 : 22;
  return image.resize({ width: size, height: size });
}

function showStopUploadErrorDialog(error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  showOrFocusMainWindow();
  dialog.showErrorBox(
    'Stop & Upload Failed',
    `${message}\n\nWorldPass stayed open so you can retry the upload or inspect the server status.`,
  );
}

function showOrFocusMainWindow(): void {
  if (
    !app.isReady() ||
    hostController === null ||
    isQuitting ||
    shutdownInFlight ||
    shutdownCompleted
  ) {
    return;
  }
  if (mainWindow === null || mainWindow.isDestroyed()) {
    mainWindow = createMainWindow();
    return;
  }
  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  mainWindow.show();
  mainWindow.focus();
}

function createMainWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1080,
    height: 720,
    show: false,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  win.once('ready-to-show', () => {
    win.show();
  });

  win.on('close', (event) => {
    const controller = hostController;
    if (controller === null) {
      return;
    }

    const currentState = controller.getSnapshot().state;
    if (isQuitting || !isCloseGuardActive(currentState)) {
      return;
    }

    event.preventDefault();
    if (closeGuardInFlight) {
      return;
    }

    closeGuardInFlight = true;
    void handleCloseGuard({
      event: { preventDefault: () => undefined },
      state: currentState,
      isQuitting,
      promptAction: (state) => promptCloseGuardDialog(dialog, win, state),
      hideWindow: () => {
        if (!win.isDestroyed()) {
          win.hide();
        }
      },
      stopAndUpload: createCloseGuardStopAction(controller),
      closeWindow: () => {
        isQuitting = true;
        if (!win.isDestroyed()) {
          win.close();
        }
        app.quit();
      },
      onStopError: (error) => {
        showStopUploadErrorDialog(error);
      },
    }).finally(() => {
      closeGuardInFlight = false;
    });
  });

  win.on('closed', () => {
    if (mainWindow === win) {
      mainWindow = null;
    }
  });

  const rawRendererUrl = process.env['ELECTRON_RENDERER_URL'];
  const allowedDevUrl =
    !app.isPackaged && rawRendererUrl !== undefined && isAllowedDevRendererUrl(rawRendererUrl)
      ? rawRendererUrl
      : null;
  const allowedDevOrigin = allowedDevUrl !== null ? new URL(allowedDevUrl).origin : null;

  const packagedRendererPath = resolve(__dirname, '../renderer/index.html');
  const isAllowedNavigationUrl = (targetUrl: string): boolean => {
    try {
      const parsed = new URL(targetUrl);
      if (!app.isPackaged) {
        return allowedDevOrigin !== null && parsed.origin === allowedDevOrigin;
      }
      if (parsed.protocol === 'file:') {
        return resolve(fileURLToPath(parsed)) === packagedRendererPath;
      }
      return false;
    } catch {
      return false;
    }
  };

  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event, targetUrl) => {
    if (!isAllowedNavigationUrl(targetUrl)) {
      event.preventDefault();
    }
  });
  win.webContents.on('will-redirect', (event, targetUrl) => {
    if (!isAllowedNavigationUrl(targetUrl)) {
      event.preventDefault();
    }
  });

  if (allowedDevUrl !== null) {
    void win.loadURL(allowedDevUrl);
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'));
  }

  return win;
}

function disposeRuntime(): void {
  ipcRegistration?.dispose();
  ipcRegistration = null;

  trayController?.dispose();
  trayController = null;

  hostController?.dispose();
  hostController = null;
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();

if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    showOrFocusMainWindow();
  });

  void app.whenReady().then(() => {
    const userDataDir = app.getPath('userData');
    const configStore = new ConfigStore(userDataDir);
    const secretStore = new SecretStore(userDataDir, createElectronSafeStorageAdapter());

    const controller = new HostController({
      configStore,
      secretStore,
    });
    hostController = controller;

    const updateManager = new UpdateManager({
      currentVersion: app.getVersion(),
      isPackaged: app.isPackaged,
      execPath: process.execPath,
      isSessionActive: () => isCloseGuardActive(controller.getSnapshot().state),
      quitForUpdate: (quitApp = true) => {
        isQuitting = true;
        if (quitApp) {
          app.quit();
        }
      },
    });

    ipcRegistration = registerIpcHandlers({
      ipcMain,
      dialog,
      hostController: controller,
      configStore,
      secretStore,
      getMainWindow: () => mainWindow,
      checkForUpdates: () => updateManager.check(),
      downloadUpdate: () =>
        updateManager.download((progress) => {
          if (mainWindow !== null && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send(IPC_CHANNELS.updatesProgress, progress);
          }
        }),
      installUpdate: () => updateManager.install(),
      openExternal: (url) => shell.openExternal(url),
    });

    trayController = createTrayController({
      createTray: () => new Tray(loadTrayIcon()),
      buildMenu: (template) => Menu.buildFromTemplate([...template]),
      hostController: controller,
      showWindow: showOrFocusMainWindow,
      onStopAndUpload: async () => {
        await controller.stopAndUpload();
      },
      onStopError: (error) => {
        showStopUploadErrorDialog(error);
      },
      onQuit: () => {
        const currentState = controller.getSnapshot().state;
        if (!isCloseGuardActive(currentState)) {
          isQuitting = true;
          app.quit();
          return;
        }
        showOrFocusMainWindow();
        if (mainWindow !== null && !mainWindow.isDestroyed()) {
          mainWindow.close();
        }
      },
    });

    mainWindow = createMainWindow();

    app.on('activate', () => {
      showOrFocusMainWindow();
    });
  });

  app.on('before-quit', (event) => {
    if (isQuitting) {
      return;
    }
    const controller = hostController;
    if (controller === null || !isCloseGuardActive(controller.getSnapshot().state)) {
      isQuitting = true;
      return;
    }
    event.preventDefault();
    showOrFocusMainWindow();
    if (mainWindow !== null && !mainWindow.isDestroyed()) {
      mainWindow.close();
    }
  });

  app.on('will-quit', (event) => {
    if (shutdownCompleted) {
      return;
    }
    if (shutdownInFlight) {
      event.preventDefault();
      return;
    }
    const controller = hostController;
    if (controller === null) {
      disposeRuntime();
      shutdownCompleted = true;
      return;
    }
    event.preventDefault();
    shutdownInFlight = true;
    void controller
      .shutdownForQuit()
      .catch(() => undefined)
      .finally(() => {
        disposeRuntime();
        shutdownCompleted = true;
        shutdownInFlight = false;
        app.quit();
      });
  });

  app.on('window-all-closed', () => {
    const active =
      hostController !== null && isCloseGuardActive(hostController.getSnapshot().state);
    if (process.platform !== 'darwin' && !active) {
      app.quit();
    }
  });
}
