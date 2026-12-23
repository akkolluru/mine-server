import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import type { IpcHostState, LocalWorldEntry } from '../../shared';
import { AppShell } from './components/AppShell';
import { Sidebar } from './components/Sidebar';
import {
  CloseGuardModal,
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
  'downloading',
  'starting',
  'hosting',
  'stopping',
  'uploading',
  'upload_failed',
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
    setConfig,
  } = useWorldPassState();

  const [activeView, setActiveView] = useState<NavView>('dashboard');
  const [busy, setBusy] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [conflictDismissed, setConflictDismissed] = useState(false);
  const [retryDismissed, setRetryDismissed] = useState(false);
  const [forceKillDismissed, setForceKillDismissed] = useState(false);
  const [prevHostState, setPrevHostState] = useState<IpcHostState>(snapshot.state);
  const [prevStopTimedOut, setPrevStopTimedOut] = useState<boolean>(snapshot.stopTimedOut);
  const [driftModalOpen, setDriftModalOpen] = useState(false);
  const [takeoverModalOpen, setTakeoverModalOpen] = useState(false);
  const [eulaModalOpen, setEulaModalOpen] = useState(false);
  const [closeGuardModalOpen, setCloseGuardModalOpen] = useState(false);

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

  const worlds: readonly LocalWorldEntry[] = config?.worlds ?? EMPTY_WORLDS;
  const activeWorldId = config?.activeWorldId ?? snapshot.worldId;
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
            setEulaModalOpen(true);
            return;
          }
          if (result.error.code === 'CONFLICT_REQUIRED') {
            setConflictDismissed(false);
            return;
          }
          notify(result.error.message);
          return;
        }
        if (result.data.drift !== null && !result.data.drift.matches && !options?.allowDrift) {
          setDriftModalOpen(true);
        }
      } finally {
        setBusy(false);
      }
    },
    [activeWorldId, notify],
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
      notify('Server stopped and world snapshot uploaded.');
    } finally {
      setBusy(false);
    }
  }, [notify]);

  const handleRetryUpload = useCallback(async () => {
    setBusy(true);
    try {
      const result = await window.worldpass.host.retryUpload();
      if (!result.ok) {
        notify(result.error.message);
        return;
      }
      setRetryDismissed(false);
      notify('Upload succeeded and lock released.');
    } finally {
      setBusy(false);
    }
  }, [notify]);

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
        notify(
          resolution === 'use_cloud'
            ? 'Resolved conflict using cloud world.'
            : 'Resolved conflict keeping local world.',
        );
      } finally {
        setBusy(false);
      }
    },
    [notify],
  );

  const handleForceTakeover = useCallback(async () => {
    setBusy(true);
    setConflictDismissed(false);
    try {
      const request = activeWorldId !== null ? { worldId: activeWorldId } : undefined;
      const result = await window.worldpass.host.forceTakeover(request);
      if (!result.ok) {
        notify(result.error.message);
        return;
      }
      setTakeoverModalOpen(false);
      notify('Force takeover succeeded.');
    } finally {
      setBusy(false);
    }
  }, [activeWorldId, notify]);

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
    await handleStartHosting();
  }, [activeWorldId, handleStartHosting, notify]);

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
    (address: string) => {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(address).catch(() => undefined);
      }
      notify(`Copied ${address}`);
    },
    [notify],
  );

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
            disabledWorldSwitch={sessionActive || busy}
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
            onOpenConflict={() => setConflictDismissed(false)}
            onOpenDrift={() => setDriftModalOpen(true)}
            onCopyAddress={handleCopyAddress}
            busy={busy}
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
          <SnapshotsView worldId={activeWorldId} hostState={snapshot.state} onNotify={notify} />
        )}

        {activeView === 'settings' && (
          <SettingsView
            config={config}
            onConfigUpdated={setConfig}
            onNotify={notify}
            disabled={sessionActive}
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
        onCancel={() => setConflictDismissed(true)}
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
            void handleStartHosting({ allowDrift: true });
          }
        }}
        onCancel={() => setDriftModalOpen(false)}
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
        onCancel={() => setEulaModalOpen(false)}
      />

      <CloseGuardModal
        open={closeGuardModalOpen}
        hostState={snapshot.state}
        busy={busy}
        onHideToTray={() => {
          setCloseGuardModalOpen(false);
          notify('WorldPass minimized to tray.');
        }}
        onStopAndUpload={() => {
          setCloseGuardModalOpen(false);
          void handleStopHosting();
        }}
        onCancel={() => setCloseGuardModalOpen(false)}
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
