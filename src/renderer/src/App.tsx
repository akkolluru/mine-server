import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import type {
  IpcHostState,
  IpcUpdateInfo,
  IpcUpdateProgress,
  LocalConfig,
  LocalWorldEntry,
} from '../../shared';
import { AppShell } from './components/AppShell';
import { Sidebar } from './components/Sidebar';
import {
  ConflictModal,
  DriftWarningModal,
  EulaModal,
  ForceKillModal,
  ForceTakeoverModal,
  RetryUploadModal,
} from './components/modals';
import { useWorldPassState } from './hooks/useWorldPassState';
import { getHostStatusBadge, type NavView } from './types';
import { ConsoleView } from './views/ConsoleView';
import { DashboardView } from './views/DashboardView';
import { SettingsView } from './views/SettingsView';
import { SnapshotsView } from './views/SnapshotsView';

const EMPTY_WORLDS: readonly LocalWorldEntry[] = [];

const ACTIVE_SESSION_STATES: ReadonlySet<IpcHostState> = new Set<IpcHostState>([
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

export function App(): ReactElement {
  const {
    snapshot,
    config,
    logs,
    lastWarning,
    error: stateLoadError,
    lastSnapshotAtMs,
    clearLogs,
    dismissWarning,
    refreshConfig,
    setConfig,
  } = useWorldPassState();

  const [activeView, setActiveView] = useState<NavView>('dashboard');
  const [busy, setBusy] = useState(false);
  const [restoringSnapshot, setRestoringSnapshot] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [updateInfo, setUpdateInfo] = useState<IpcUpdateInfo | null>(null);
  const [updateProgress, setUpdateProgress] = useState<IpcUpdateProgress | null>(null);
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [conflictDismissed, setConflictDismissed] = useState(false);
  const [retryDismissed, setRetryDismissed] = useState(false);
  const [forceKillDismissed, setForceKillDismissed] = useState(false);
  const [prevHostState, setPrevHostState] = useState<IpcHostState>(snapshot.state);
  const [prevStopTimedOut, setPrevStopTimedOut] = useState<boolean>(snapshot.stopTimedOut);
  const [driftModalOpen, setDriftModalOpen] = useState(false);
  const [takeoverModalOpen, setTakeoverModalOpen] = useState(false);
  const [eulaModalOpen, setEulaModalOpen] = useState(false);
  const pendingActionModeRef = useRef<'start' | 'takeover'>('start');

  if (prevHostState !== snapshot.state) {
    setPrevHostState(snapshot.state);
    if (snapshot.state !== 'conflict') {
      setConflictDismissed(false);
    }
    if (snapshot.state !== 'upload_failed') {
      setRetryDismissed(false);
    }
  }

  if (prevStopTimedOut !== snapshot.stopTimedOut) {
    setPrevStopTimedOut(snapshot.stopTimedOut);
    if (!snapshot.stopTimedOut) {
      setForceKillDismissed(false);
    }
  }

  const notify = useCallback((message: string) => {
    setToastMessage(message);
    if (toastTimerRef.current !== null) {
      clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = setTimeout(() => {
      setToastMessage(null);
      toastTimerRef.current = null;
    }, 3500);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    return window.worldpass.updates.onProgress((progress) => {
      setUpdateProgress(progress);
    });
  }, []);

  const worlds: readonly LocalWorldEntry[] = config?.worlds ?? EMPTY_WORLDS;
  const activeWorldId = config !== null ? config.activeWorldId : snapshot.worldId;
  const activeWorldIdRef = useRef<string | null>(activeWorldId);
  useEffect(() => {
    activeWorldIdRef.current = activeWorldId;
  }, [activeWorldId]);
  const activeWorld = useMemo<LocalWorldEntry | null>(() => {
    if (activeWorldId === null) {
      return null;
    }
    return worlds.find((world) => world.worldId === activeWorldId) ?? null;
  }, [activeWorldId, worlds]);

  const clientId = config?.clientId ?? null;
  const displayName = config?.displayName ?? 'Local User';
  const statusBadge = useMemo(() => getHostStatusBadge(snapshot, clientId), [snapshot, clientId]);
  const sessionActive = ACTIVE_SESSION_STATES.has(snapshot.state);

  const configActiveWorldId = config?.activeWorldId ?? null;
  const prevSnapshotStateRef = useRef<IpcHostState>(snapshot.state);
  const hasRemoteLock = snapshot.lock !== null;

  useEffect(() => {
    if (configActiveWorldId === null) {
      return;
    }
    void window.worldpass.host
      .refreshStatus({ worldId: configActiveWorldId })
      .catch(() => undefined);
  }, [configActiveWorldId]);

  useEffect(() => {
    const previousState = prevSnapshotStateRef.current;
    prevSnapshotStateRef.current = snapshot.state;

    if (previousState !== 'idle' && snapshot.state === 'idle' && activeWorldId !== null) {
      void window.worldpass.host.refreshStatus({ worldId: activeWorldId }).catch(() => undefined);
    }
  }, [snapshot.state, activeWorldId]);

  useEffect(() => {
    if (
      (snapshot.state !== 'idle' && snapshot.state !== 'error') ||
      !hasRemoteLock ||
      activeWorldId === null
    ) {
      return;
    }
    const intervalId = window.setInterval(() => {
      void window.worldpass.host.refreshStatus({ worldId: activeWorldId }).catch(() => undefined);
    }, 30_000);
    return () => {
      window.clearInterval(intervalId);
    };
  }, [snapshot.state, hasRemoteLock, activeWorldId]);

  const handleRefreshStatus = useCallback(async () => {
    if (activeWorldId === null) {
      return;
    }
    setBusy(true);
    try {
      const result = await window.worldpass.host.refreshStatus({ worldId: activeWorldId });
      if (!result.ok) {
        notify(result.error.message);
      }
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }, [activeWorldId, notify]);

  const handleConfigUpdated = useCallback(
    (nextConfig: LocalConfig) => {
      const prevActiveWorld =
        config?.activeWorldId !== null && config?.activeWorldId !== undefined
          ? (config.worlds.find((world) => world.worldId === config.activeWorldId) ?? null)
          : null;
      const nextActiveWorld =
        nextConfig.activeWorldId !== null
          ? (nextConfig.worlds.find((world) => world.worldId === nextConfig.activeWorldId) ?? null)
          : null;

      activeWorldIdRef.current = nextConfig.activeWorldId;
      setConfig(nextConfig);

      if (
        nextActiveWorld !== null &&
        nextActiveWorld.worldId === prevActiveWorld?.worldId &&
        (nextActiveWorld.r2?.accountId !== prevActiveWorld.r2?.accountId ||
          nextActiveWorld.r2?.bucket !== prevActiveWorld.r2?.bucket)
      ) {
        void window.worldpass.host
          .refreshStatus({ worldId: nextActiveWorld.worldId })
          .catch(() => undefined);
      }
    },
    [config, setConfig],
  );

  const handleSecretsUpdated = useCallback((worldId: string) => {
    if (worldId !== activeWorldIdRef.current) {
      return;
    }
    void window.worldpass.host.refreshStatus({ worldId }).catch(() => undefined);
  }, []);

  const handleSelectWorld = useCallback(
    async (worldId: string) => {
      setBusy(true);
      try {
        const result = await window.worldpass.worlds.selectWorld({ worldId });
        if (!result.ok) {
          notify(`Failed to switch world: ${result.error.message}`);
          return;
        }
        setConfig(result.data);
        notify(`Switched to ${worldId}`);
      } finally {
        setBusy(false);
      }
    },
    [notify, setConfig],
  );

  const handleStartHosting = useCallback(
    async (options?: { allowDrift?: boolean }) => {
      setBusy(true);
      setConflictDismissed(false);
      setRetryDismissed(false);
      setForceKillDismissed(false);
      try {
        const request: { worldId?: string; allowDrift?: boolean } = {};
        if (activeWorldId !== null) {
          request.worldId = activeWorldId;
        }
        if (options?.allowDrift === true) {
          request.allowDrift = true;
        }
        const result = await window.worldpass.host.start(request);
        if (!result.ok) {
          if (result.error.code === 'EULA_NOT_ACCEPTED') {
            pendingActionModeRef.current = 'start';
            setEulaModalOpen(true);
            return;
          }
          if (result.error.code === 'CONFLICT_REQUIRED') {
            setConflictDismissed(false);
            return;
          }
          if (result.error.code === 'DRIFT_DETECTED') {
            pendingActionModeRef.current = 'start';
            setDriftModalOpen(true);
            return;
          }
          notify(result.error.message);
          return;
        }
        pendingActionModeRef.current = 'start';
        void refreshConfig();
        if (result.data.drift !== null && !result.data.drift.matches && !options?.allowDrift) {
          setDriftModalOpen(true);
        }
      } finally {
        setBusy(false);
      }
    },
    [activeWorldId, notify, refreshConfig],
  );

  const handleStopHosting = useCallback(async () => {
    setBusy(true);
    setRetryDismissed(false);
    setForceKillDismissed(false);
    try {
      const result = await window.worldpass.host.stop();
      if (!result.ok) {
        notify(result.error.message);
        return;
      }
      void refreshConfig();
      notify('Server stopped and world snapshot uploaded.');
    } finally {
      setBusy(false);
    }
  }, [notify, refreshConfig]);

  const handleRetryUpload = useCallback(async () => {
    setBusy(true);
    try {
      const result = await window.worldpass.host.retryUpload();
      if (!result.ok) {
        notify(result.error.message);
        return;
      }
      setRetryDismissed(false);
      void refreshConfig();
      notify('Upload succeeded and lock released.');
    } finally {
      setBusy(false);
    }
  }, [notify, refreshConfig]);

  const handleResolveConflict = useCallback(
    async (resolution: 'use_cloud' | 'keep_local') => {
      setBusy(true);
      try {
        const result = await window.worldpass.host.resolveConflict({ resolution });
        if (!result.ok) {
          notify(result.error.message);
          return;
        }
        setConflictDismissed(false);
        void refreshConfig();
        notify(
          resolution === 'use_cloud'
            ? 'Resolved conflict using cloud world.'
            : 'Resolved conflict keeping local world.',
        );
      } finally {
        setBusy(false);
      }
    },
    [notify, refreshConfig],
  );

  const handleForceTakeover = useCallback(
    async (options?: { allowDrift?: boolean }) => {
      setBusy(true);
      setConflictDismissed(false);
      try {
        const request: { worldId?: string; allowDrift?: boolean } = {};
        if (activeWorldId !== null) {
          request.worldId = activeWorldId;
        }
        if (options?.allowDrift === true) {
          request.allowDrift = true;
        }
        const result = await window.worldpass.host.forceTakeover(
          Object.keys(request).length > 0 ? request : undefined,
        );
        setTakeoverModalOpen(false);
        if (!result.ok) {
          if (result.error.code === 'EULA_NOT_ACCEPTED') {
            pendingActionModeRef.current = 'takeover';
            setEulaModalOpen(true);
            return;
          }
          if (result.error.code === 'CONFLICT_REQUIRED') {
            setConflictDismissed(false);
            return;
          }
          if (result.error.code === 'DRIFT_DETECTED') {
            pendingActionModeRef.current = 'takeover';
            setDriftModalOpen(true);
            return;
          }
          notify(result.error.message);
          return;
        }
        pendingActionModeRef.current = 'start';
        void refreshConfig();
        notify('Force takeover succeeded.');
      } finally {
        setBusy(false);
      }
    },
    [activeWorldId, notify, refreshConfig],
  );

  const handleAcceptEula = useCallback(async () => {
    setBusy(true);
    try {
      const request = activeWorldId !== null ? { worldId: activeWorldId } : undefined;
      const acceptResult = await window.worldpass.host.acceptEula(request);
      if (!acceptResult.ok) {
        notify(acceptResult.error.message);
        return;
      }
      setEulaModalOpen(false);
      notify('Minecraft EULA accepted.');
    } finally {
      setBusy(false);
    }
    if (pendingActionModeRef.current === 'takeover') {
      await handleForceTakeover();
    } else {
      await handleStartHosting();
    }
  }, [activeWorldId, handleForceTakeover, handleStartHosting, notify]);

  const handleCancelConflict = useCallback(async () => {
    setBusy(true);
    try {
      const result = await window.worldpass.host.cancelConflict();
      if (!result.ok) {
        notify(result.error.message);
        return;
      }
      setConflictDismissed(true);
      notify('Conflict canceled and lock released.');
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }, [notify]);

  const handleResetSession = useCallback(async () => {
    setBusy(true);
    try {
      const result = await window.worldpass.host.reset();
      if (!result.ok) {
        notify(result.error.message);
        return;
      }
      notify('Session reset. Ready to host.');
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }, [notify]);

  const handleForceKill = useCallback(async () => {
    setBusy(true);
    try {
      const result = await window.worldpass.host.forceKill();
      if (!result.ok) {
        notify(result.error.message);
        return;
      }
      setForceKillDismissed(true);
      notify('Force-killed Minecraft server process.');
    } finally {
      setBusy(false);
    }
  }, [notify]);

  const handleCopyAddress = useCallback(
    async (address: string): Promise<boolean> => {
      if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
        notify('Clipboard is unavailable.');
        return false;
      }
      try {
        await navigator.clipboard.writeText(address);
        notify(`Copied ${address}`);
        return true;
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        notify(`Failed to copy address: ${message}`);
        return false;
      }
    },
    [notify],
  );

  const handleCheckForUpdates = useCallback(async () => {
    setCheckingUpdates(true);
    setUpdateError(null);
    try {
      const result = await window.worldpass.updates.check();
      if (!result.ok) {
        setUpdateError(result.error.message);
        notify(result.error.message);
        return;
      }
      setUpdateInfo(result.data);
      setUpdateError(null);
      notify(
        result.data.updateAvailable
          ? `Update v${result.data.latestVersion} is available.`
          : `WorldPass is up to date (v${result.data.currentVersion}).`,
      );
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      setUpdateError(message);
      notify(message);
    } finally {
      setCheckingUpdates(false);
    }
  }, [notify]);

  const handleDownloadUpdate = useCallback(
    async (url: string) => {
      try {
        const result = await window.worldpass.updates.openDownload({ url });
        if (!result.ok) {
          setUpdateError(result.error.message);
          notify(result.error.message);
          return;
        }
        setUpdateError(null);
        notify('Opened update download in your browser.');
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        setUpdateError(message);
        notify(message);
      }
    },
    [notify],
  );

  const handleDownloadAndInstall = useCallback(async () => {
    setUpdateError(null);
    setUpdateProgress({ stage: 'downloading', percent: 0 });
    try {
      const result = await window.worldpass.updates.download();
      if (!result.ok) {
        setUpdateProgress(null);
        setUpdateError(result.error.message);
        notify(result.error.message);
        return;
      }
      setUpdateProgress(result.data);
      setUpdateError(null);
      notify('Update downloaded and ready to install.');
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      setUpdateProgress(null);
      setUpdateError(message);
      notify(message);
    }
  }, [notify]);

  const handleRestartToUpdate = useCallback(async () => {
    setUpdateError(null);
    setUpdateProgress({ stage: 'installing', percent: 100 });
    try {
      const result = await window.worldpass.updates.install();
      if (!result.ok) {
        setUpdateProgress((prev) =>
          prev?.stage === 'installing' ? { stage: 'ready', percent: 100 } : prev,
        );
        setUpdateError(result.error.message);
        notify(result.error.message);
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      setUpdateProgress((prev) =>
        prev?.stage === 'installing' ? { stage: 'ready', percent: 100 } : prev,
      );
      setUpdateError(message);
      notify(message);
    }
  }, [notify]);

  const showConflictModal = snapshot.state === 'conflict' && !conflictDismissed;
  const showRetryModal = snapshot.state === 'upload_failed' && !retryDismissed;
  const showForceKillModal = snapshot.stopTimedOut && !forceKillDismissed;

  const warningBanner =
    lastWarning !== null || stateLoadError !== null ? (
      <div className="card warn" role="alert">
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '12px',
          }}
        >
          <span>{stateLoadError ?? `${lastWarning?.code}: ${lastWarning?.message}`}</span>
          {lastWarning !== null && (
            <button type="button" className="btn" onClick={dismissWarning}>
              Dismiss
            </button>
          )}
        </div>
      </div>
    ) : null;

  return (
    <>
      <AppShell
        sidebar={
          <Sidebar
            worlds={worlds}
            activeWorldId={activeWorldId}
            activeView={activeView}
            status={statusBadge}
            displayName={displayName}
            onSelectWorld={(worldId) => {
              void handleSelectWorld(worldId);
            }}
            onSelectView={setActiveView}
            disabledWorldSwitch={sessionActive || busy || restoringSnapshot}
            updateInfo={updateInfo}
            updateProgress={updateProgress}
            checkingUpdates={checkingUpdates}
            updateError={updateError}
            sessionActive={sessionActive}
            onCheckForUpdates={() => {
              void handleCheckForUpdates();
            }}
            onDownloadUpdate={(url) => {
              void handleDownloadUpdate(url);
            }}
            onDownloadAndInstall={() => {
              void handleDownloadAndInstall();
            }}
            onRestartToUpdate={() => {
              void handleRestartToUpdate();
            }}
          />
        }
        banner={warningBanner}
        toastMessage={toastMessage}
      >
        {activeView === 'dashboard' && (
          <DashboardView
            snapshot={snapshot}
            activeWorld={activeWorld}
            clientId={clientId}
            lastSnapshotAtMs={lastSnapshotAtMs}
            onStartHosting={() => handleStartHosting()}
            onStopHosting={handleStopHosting}
            onRetryUpload={handleRetryUpload}
            onRequestForceTakeover={() => setTakeoverModalOpen(true)}
            onResetSession={handleResetSession}
            onRefreshStatus={handleRefreshStatus}
            onOpenForceKill={() => setForceKillDismissed(false)}
            onOpenConflict={() => setConflictDismissed(false)}
            onOpenDrift={() => {
              pendingActionModeRef.current = 'start';
              setDriftModalOpen(true);
            }}
            onCopyAddress={handleCopyAddress}
            busy={busy || restoringSnapshot}
          />
        )}

        {activeView === 'console' && (
          <ConsoleView
            logs={logs}
            hostState={snapshot.state}
            worldName={activeWorld?.displayName ?? activeWorld?.worldId}
            onClear={clearLogs}
          />
        )}

        {activeView === 'snapshots' && (
          <SnapshotsView
            worldId={activeWorldId}
            hostState={snapshot.state}
            onNotify={notify}
            onRestoringChange={setRestoringSnapshot}
            onSnapshotRestored={() => {
              void refreshConfig();
            }}
          />
        )}

        {activeView === 'settings' && (
          <SettingsView
            config={config}
            onConfigUpdated={handleConfigUpdated}
            onSecretsUpdated={handleSecretsUpdated}
            onNotify={notify}
            disabled={sessionActive || restoringSnapshot}
          />
        )}
      </AppShell>

      <ConflictModal
        open={showConflictModal}
        conflict={snapshot.conflict}
        busy={busy}
        onUseCloud={() => {
          void handleResolveConflict('use_cloud');
        }}
        onKeepLocal={() => {
          void handleResolveConflict('keep_local');
        }}
        onCancel={() => {
          void handleCancelConflict();
        }}
      />

      <RetryUploadModal
        open={showRetryModal}
        error={snapshot.lastError}
        busy={busy}
        onRetryUpload={() => {
          void handleRetryUpload();
        }}
        onDismiss={() => setRetryDismissed(true)}
      />

      <DriftWarningModal
        open={driftModalOpen}
        drift={snapshot.drift}
        busy={busy}
        onContinueAnyway={() => {
          setDriftModalOpen(false);
          if (snapshot.state === 'idle' || snapshot.state === 'error') {
            if (pendingActionModeRef.current === 'takeover') {
              void handleForceTakeover({ allowDrift: true });
            } else {
              void handleStartHosting({ allowDrift: true });
            }
          }
        }}
        onCancel={() => {
          pendingActionModeRef.current = 'start';
          setDriftModalOpen(false);
        }}
      />

      <ForceTakeoverModal
        open={takeoverModalOpen}
        lock={snapshot.lock}
        busy={busy}
        onConfirmTakeover={() => {
          void handleForceTakeover();
        }}
        onCancel={() => setTakeoverModalOpen(false)}
      />

      <EulaModal
        open={eulaModalOpen}
        busy={busy}
        onAcceptEula={() => {
          void handleAcceptEula();
        }}
        onCancel={() => {
          pendingActionModeRef.current = 'start';
          setEulaModalOpen(false);
        }}
      />

      <ForceKillModal
        open={showForceKillModal}
        busy={busy}
        onForceKill={() => {
          void handleForceKill();
        }}
        onKeepWaiting={() => setForceKillDismissed(true)}
      />
    </>
  );
}
