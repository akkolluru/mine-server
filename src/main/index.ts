import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, Tray } from 'electron';
import { join } from 'node:path';
import { ConfigStore, createElectronSafeStorageAdapter, SecretStore } from './config';
import { HostController } from './controller';
import { registerIpcHandlers, type IpcHandlerRegistration } from './ipc';
import {
  createCloseGuardStopAction,
  createTrayController,
  handleCloseGuard,
  isCloseGuardActive,
  promptCloseGuardDialog,
  type TrayController,
} from './tray';

let mainWindow: BrowserWindow | null = null;
let hostController: HostController | null = null;
let ipcRegistration: IpcHandlerRegistration | null = null;
let trayController: TrayController | null = null;
let isQuitting = false;
let closeGuardInFlight = false;

function showOrFocusMainWindow(): void {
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
        const message = error instanceof Error ? error.message : String(error);
        showOrFocusMainWindow();
        dialog.showErrorBox(
          'Stop & Upload Failed',
          `${message}\n\nWorldPass stayed open so you can retry the upload or inspect the server status.`,
        );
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

  const rendererUrl = process.env['ELECTRON_RENDERER_URL'];
  if (rendererUrl) {
    void win.loadURL(rendererUrl);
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

void app.whenReady().then(() => {
  const userDataDir = app.getPath('userData');
  const configStore = new ConfigStore(userDataDir);
  const secretStore = new SecretStore(userDataDir, createElectronSafeStorageAdapter());

  const controller = new HostController({
    configStore,
    secretStore,
  });
  hostController = controller;

  ipcRegistration = registerIpcHandlers({
    ipcMain,
    dialog,
    hostController: controller,
    configStore,
    secretStore,
    getMainWindow: () => mainWindow,
  });

  trayController = createTrayController({
    createTray: () => new Tray(nativeImage.createEmpty()),
    buildMenu: (template) => Menu.buildFromTemplate([...template]),
    hostController: controller,
    showWindow: showOrFocusMainWindow,
    onStopAndUpload: async () => {
      await controller.stopAndUpload();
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

app.on('before-quit', () => {
  if (hostController === null || !isCloseGuardActive(hostController.getSnapshot().state)) {
    isQuitting = true;
  }
});

app.on('will-quit', () => {
  disposeRuntime();
});

app.on('window-all-closed', () => {
  const active = hostController !== null && isCloseGuardActive(hostController.getSnapshot().state);
  if (process.platform !== 'darwin' && !active) {
    app.quit();
  }
});
