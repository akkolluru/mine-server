/// <reference types="vite/client" />
import { useEffect, useRef, useState, type ReactElement } from 'react';
import type {
  IpcDriftComparison,
  IpcHostControllerSnapshot,
  IpcHostState,
  IpcPlayitStatus,
  LocalWorldEntry,
} from '../../../shared';
import {
  formatLeaseCountdown,
  getHostStatusBadge,
  getLeaseRemainingMs,
  isFriendHosting,
} from '../types';
import './DashboardView.css';

export interface DashboardViewProps {
  readonly snapshot: IpcHostControllerSnapshot;
  readonly activeWorld: LocalWorldEntry | null;
  readonly clientId: string | null;
  readonly lastSnapshotAtMs: number;
  readonly onStartHosting: () => void | Promise<void>;
  readonly onStopHosting: () => void | Promise<void>;
  readonly onRetryUpload: () => void | Promise<void>;
  readonly onRequestForceTakeover: () => void;
  readonly onResetSession?: () => void | Promise<void>;
  readonly onRefreshStatus?: () => void | Promise<void>;
  readonly onOpenForceKill?: () => void;
  readonly onOpenConflict?: () => void;
  readonly onOpenDrift?: () => void;
  readonly onCopyAddress?: (address: string) => boolean | void | Promise<boolean | void>;
  readonly busy?: boolean;
}

type TransitionalHostState = 'checking' | 'downloading' | 'starting' | 'stopping' | 'uploading';

const TRANSITIONAL_LABELS: Readonly<Record<TransitionalHostState, string>> = {
  checking: 'Checking Lock...',
  downloading: 'Downloading World...',
  starting: 'Starting Server...',
  stopping: 'Stopping Server...',
  uploading: 'Uploading Snapshot...',
};

const TRANSITIONAL_DESCRIPTIONS: Readonly<Record<TransitionalHostState, string>> = {
  checking: 'Verifying remote lock state and cloud metadata on Cloudflare R2.',
  downloading: 'Pulling the latest world snapshot from Cloudflare R2.',
  starting: 'Launching the local Minecraft server and playit.gg tunnel.',
  stopping: 'Gracefully shutting down the Minecraft server before snapshot upload.',
  uploading: 'Compressing and uploading the latest world snapshot to Cloudflare R2.',
};

const TUNNEL_STATUS_LABELS: Readonly<Record<IpcPlayitStatus, string>> = {
  stopped: 'Stopped',
  starting: 'Starting',
  connected: 'Connected',
  error: 'Error',
};

function isTransitionalState(state: IpcHostState): state is TransitionalHostState {
  return (
    state === 'checking' ||
    state === 'downloading' ||
    state === 'starting' ||
    state === 'stopping' ||
    state === 'uploading'
  );
}

function formatDriftSummary(drift: IpcDriftComparison): string {
  const parts: string[] = [];
  if (drift.jarChanged) {
    parts.push('server.jar changed');
  }
  if (drift.addedMods.length > 0) {
    parts.push(`${drift.addedMods.length} added mod${drift.addedMods.length === 1 ? '' : 's'}`);
  }
  if (drift.removedMods.length > 0) {
    parts.push(
      `${drift.removedMods.length} removed mod${drift.removedMods.length === 1 ? '' : 's'}`,
    );
  }
  if (drift.changedMods.length > 0) {
    parts.push(
      `${drift.changedMods.length} changed mod${drift.changedMods.length === 1 ? '' : 's'}`,
    );
  }
  return parts.length > 0
    ? parts.join(', ')
    : 'Local server files differ from the last cloud snapshot.';
}

function formatUpdatedAt(isoTimestamp: string): string {
  const parsed = Date.parse(isoTimestamp);
  if (Number.isNaN(parsed)) {
    return isoTimestamp;
  }
  return new Date(parsed).toLocaleString();
}

export function DashboardView({
  snapshot,
  activeWorld,
  clientId,
  lastSnapshotAtMs,
  onStartHosting,
  onStopHosting,
  onRetryUpload,
  onRequestForceTakeover,
  onResetSession,
  onRefreshStatus,
  onOpenForceKill,
  onOpenConflict,
  onOpenDrift,
  onCopyAddress,
  busy = false,
}: DashboardViewProps): ReactElement {
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [copied, setCopied] = useState<boolean>(false);
  const copyTimerRef = useRef<number | null>(null);

  const hasLock = snapshot.lock !== null;

  useEffect(() => {
    if (!hasLock) {
      return;
    }
    const intervalId = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => {
      window.clearInterval(intervalId);
    };
  }, [hasLock]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const badge = getHostStatusBadge(snapshot, clientId);
  const friendHosting = isFriendHosting(snapshot, clientId);
  const worldDisplayName =
    activeWorld !== null ? (activeWorld.displayName ?? activeWorld.worldId) : 'No World Selected';

  const elapsedMs = Math.max(0, nowMs - lastSnapshotAtMs);
  const leaseRemainingMs =
    snapshot.lock !== null ? getLeaseRemainingMs(snapshot.lock, elapsedMs) : null;
  const leaseCountdown =
    leaseRemainingMs !== null ? formatLeaseCountdown(leaseRemainingMs) : 'No active lease';

  const displayEpoch =
    snapshot.lock !== null && snapshot.lock.epoch > 0
      ? snapshot.lock.epoch
      : snapshot.latestMetadata !== null && snapshot.latestMetadata.latestEpoch > 0
        ? snapshot.latestMetadata.latestEpoch
        : null;

  const ownerLabel = snapshot.lock !== null ? snapshot.lock.ownerName : 'Unlocked / None';

  const handleCopyAddress = async (): Promise<void> => {
    const address = snapshot.tunnelAddress;
    if (address === null || address.length === 0) {
      return;
    }
    let didCopy = false;
    try {
      if (onCopyAddress !== undefined) {
        const result = await onCopyAddress(address);
        didCopy = result !== false;
      } else if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(address);
        didCopy = true;
      }
    } catch {
      didCopy = false;
    }
    if (!didCopy) {
      setCopied(false);
      return;
    }
    setCopied(true);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      setCopied(false);
      copyTimerRef.current = null;
    }, 2000);
  };

  let heroCardClass = 'dashboard-card';
  if (snapshot.state === 'upload_failed' || (snapshot.state === 'error' && !friendHosting)) {
    heroCardClass = 'dashboard-card dashboard-card--danger';
  } else if (snapshot.state === 'fenced' || snapshot.state === 'conflict') {
    heroCardClass = 'dashboard-card dashboard-card--warn';
  }

  let heroTitle = 'World is unlocked and ready';
  let heroDescription =
    'Click Start Hosting to acquire the R2 lock and launch your local Minecraft server.';

  if (friendHosting && snapshot.lock !== null) {
    heroTitle = `${snapshot.lock.ownerName} is hosting right now`;
    heroDescription =
      'Start Hosting is disabled while another host holds the lock. Join using the server address below or use Force Takeover if their lease is stale.';
  } else if (activeWorld === null && snapshot.state === 'idle') {
    heroTitle = 'No World Selected';
    heroDescription =
      'Configure a local server folder or import a .worldpass invite in Settings to get started.';
  } else if (snapshot.state === 'hosting') {
    heroTitle = `You are hosting ${worldDisplayName}`;
    heroDescription = snapshot.serverReady
      ? 'Minecraft server is online and accepting connections. Lock heartbeat is active.'
      : 'Minecraft server is running and finishing startup. Lock heartbeat is active.';
  } else if (snapshot.state === 'upload_failed') {
    heroTitle = 'Snapshot upload failed';
    heroDescription =
      'Your lock is safely held so friends cannot start a stale world. Retry the upload once your connection recovers.';
  } else if (snapshot.state === 'conflict') {
    heroTitle = 'Local and cloud worlds differ';
    heroDescription =
      'Resolve the snapshot conflict by choosing whether to use the latest cloud snapshot or keep your local world.';
  } else if (snapshot.state === 'fenced') {
    heroTitle = 'Lock lost — session fenced';
    heroDescription =
      'Another host acquired a newer epoch lock while this session was running. Local hosting stopped to prevent split-brain writes.';
  } else if (isTransitionalState(snapshot.state)) {
    heroTitle = TRANSITIONAL_LABELS[snapshot.state];
    heroDescription = TRANSITIONAL_DESCRIPTIONS[snapshot.state];
  } else if (snapshot.state === 'error') {
    heroTitle = 'Hosting error';
    heroDescription = 'Review the error details above before starting again.';
  }

  const renderPrimaryActions = (): ReactElement => {
    if (friendHosting && snapshot.lock !== null) {
      return (
        <>
          <button type="button" className="dashboard-btn" disabled>
            Locked by {snapshot.lock.ownerName}
          </button>
          <button
            type="button"
            className="dashboard-btn dashboard-btn--amber"
            disabled={busy}
            onClick={onRequestForceTakeover}
          >
            Force Takeover
          </button>
        </>
      );
    }

    if (snapshot.state === 'hosting') {
      return (
        <button
          type="button"
          className="dashboard-btn dashboard-btn--danger"
          disabled={busy}
          onClick={() => {
            void onStopHosting();
          }}
        >
          Stop &amp; Upload
        </button>
      );
    }

    if (snapshot.state === 'upload_failed') {
      return (
        <button
          type="button"
          className="dashboard-btn dashboard-btn--primary"
          disabled={busy}
          onClick={() => {
            void onRetryUpload();
          }}
        >
          Retry Upload
        </button>
      );
    }

    if (snapshot.state === 'conflict') {
      return (
        <button
          type="button"
          className="dashboard-btn dashboard-btn--amber"
          disabled={busy || onOpenConflict === undefined}
          onClick={onOpenConflict}
        >
          Resolve Conflict
        </button>
      );
    }

    if (snapshot.state === 'fenced') {
      return (
        <button
          type="button"
          className="dashboard-btn dashboard-btn--amber"
          disabled={busy || onResetSession === undefined}
          onClick={() => {
            void onResetSession?.();
          }}
        >
          Reset Session
        </button>
      );
    }

    if (snapshot.state === 'stopping' && snapshot.stopTimedOut) {
      return (
        <>
          <button type="button" className="dashboard-btn" disabled>
            {TRANSITIONAL_LABELS.stopping}
          </button>
          <button
            type="button"
            className="dashboard-btn dashboard-btn--danger"
            disabled={busy || onOpenForceKill === undefined}
            onClick={onOpenForceKill}
          >
            Force Kill Server
          </button>
        </>
      );
    }

    if (isTransitionalState(snapshot.state)) {
      return (
        <button type="button" className="dashboard-btn" disabled>
          {TRANSITIONAL_LABELS[snapshot.state]}
        </button>
      );
    }

    return (
      <button
        type="button"
        className="dashboard-btn dashboard-btn--primary"
        disabled={busy || activeWorld === null}
        onClick={() => {
          void onStartHosting();
        }}
      >
        Start Hosting
      </button>
    );
  };

  const latestMetadata = snapshot.latestMetadata;
  const hasLatestSnapshot = latestMetadata !== null && latestMetadata.latestSnapshotId !== null;

  return (
    <section className="dashboard-view" aria-label="Dashboard">
      <header className="dashboard-header">
        <div>
          <h1 className="dashboard-title">{worldDisplayName}</h1>
          <p className="dashboard-subtitle">
            {activeWorld !== null
              ? 'Zero-overlap hosting via Cloudflare R2 atomic lease locks & shared playit.gg tunnel.'
              : 'No world selected. Open Settings to configure a world or import a .worldpass invite.'}
          </p>
        </div>
        <div className="dashboard-header-actions">
          {onRefreshStatus !== undefined &&
            activeWorld !== null &&
            (snapshot.state === 'idle' || snapshot.state === 'error') && (
              <button
                type="button"
                className="dashboard-btn dashboard-btn--compact"
                disabled={busy}
                onClick={() => {
                  void onRefreshStatus();
                }}
              >
                Refresh Status
              </button>
            )}
          <span
            className={`dashboard-pill dashboard-pill--${badge.variant}`}
            data-testid="dashboard-status-badge"
          >
            {badge.label}
          </span>
        </div>
      </header>

      {snapshot.lastError !== null && (
        <div className="dashboard-banner dashboard-banner--error" role="alert">
          <div className="dashboard-banner-head">
            <span className="dashboard-banner-code">{snapshot.lastError.code}</span>
            <span>Action required</span>
          </div>
          <div>{snapshot.lastError.message}</div>
        </div>
      )}

      {snapshot.state === 'upload_failed' && (
        <div className="dashboard-banner dashboard-banner--warn" role="status">
          <div className="dashboard-banner-head">Lock Safely Held</div>
          <div>
            Your local world changes are preserved and WorldPass is still holding the lock so no one
            else boots a stale snapshot. Click Retry Upload when ready.
          </div>
        </div>
      )}

      <div className={heroCardClass} aria-label="Host and lock status">
        <div className="dashboard-hero-top">
          <div className="dashboard-hero-copy">
            <div className="dashboard-hero-title-row">
              <h2 className="dashboard-hero-title">{heroTitle}</h2>
              {displayEpoch !== null && (
                <span className="dashboard-epoch-badge">Epoch #{displayEpoch}</span>
              )}
            </div>
            <p className="dashboard-hero-desc">{heroDescription}</p>
          </div>
          <div className="dashboard-hero-actions">{renderPrimaryActions()}</div>
        </div>

        <div className="dashboard-lock-metrics">
          <div className="dashboard-metric">
            <span className="dashboard-metric-label">Lock Owner</span>
            <span className="dashboard-metric-value" data-testid="lock-owner">
              {ownerLabel}
            </span>
          </div>
          <div className="dashboard-metric">
            <span className="dashboard-metric-label">Lease Countdown (R2)</span>
            <span
              className={`dashboard-metric-value${leaseCountdown === 'Expired' ? ' dashboard-metric-value--expired' : ''}`}
              data-testid="lease-countdown"
            >
              {leaseCountdown}
            </span>
          </div>
          <div className="dashboard-metric">
            <span className="dashboard-metric-label">Fencing Epoch</span>
            <span className="dashboard-metric-value" data-testid="lock-epoch">
              {displayEpoch !== null ? `Epoch #${displayEpoch}` : '—'}
            </span>
          </div>
        </div>
      </div>

      <div className="dashboard-summary-grid">
        {/* 1. Latest Snapshot Card */}
        <article className="dashboard-summary-card" aria-label="Latest Snapshot">
          <div className="dashboard-summary-head">
            <h3 className="dashboard-summary-title">Latest Snapshot</h3>
            {hasLatestSnapshot && latestMetadata.latestEpoch > 0 && (
              <span className="dashboard-epoch-badge">Epoch #{latestMetadata.latestEpoch}</span>
            )}
          </div>
          {hasLatestSnapshot ? (
            <>
              <div className="dashboard-summary-main" data-testid="latest-snapshot-id">
                {latestMetadata.latestSnapshotId}
              </div>
              <p className="dashboard-summary-meta">
                Updated {formatUpdatedAt(latestMetadata.updatedAt)}
              </p>
            </>
          ) : (
            <>
              <div className="dashboard-summary-main">No snapshots yet</div>
              <p className="dashboard-summary-meta">
                A snapshot will be uploaded to R2 after your first hosting session.
              </p>
            </>
          )}
        </article>

        {/* 2. Server Address & Tunnel Status Card */}
        <article className="dashboard-summary-card" aria-label="Server Address and Tunnel Status">
          <div className="dashboard-summary-head">
            <h3 className="dashboard-summary-title">Server Address &amp; Tunnel</h3>
            <span
              className={`dashboard-tunnel-badge dashboard-tunnel-badge--${snapshot.tunnelStatus}`}
              data-testid="tunnel-status-badge"
            >
              {TUNNEL_STATUS_LABELS[snapshot.tunnelStatus]}
            </span>
          </div>
          <div className="dashboard-address-row">
            <span
              className={`dashboard-summary-main${snapshot.tunnelAddress !== null ? ' dashboard-summary-main--address' : ''}`}
              data-testid="tunnel-address"
            >
              {snapshot.tunnelAddress ?? 'Not connected'}
            </span>
            <button
              type="button"
              className="dashboard-btn dashboard-btn--compact"
              disabled={snapshot.tunnelAddress === null}
              onClick={() => {
                void handleCopyAddress();
              }}
            >
              {copied ? 'Copied' : 'Copy Address'}
            </button>
          </div>
          <p className="dashboard-summary-meta">
            Shared playit.gg endpoint for friends to join the active host.
          </p>
        </article>

        {/* 3. Drift Status Card */}
        <article
          className={`dashboard-summary-card${snapshot.drift !== null && !snapshot.drift.matches ? ' dashboard-summary-card--warn' : ''}`}
          aria-label="Drift Status"
        >
          <div className="dashboard-summary-head">
            <h3 className="dashboard-summary-title">Drift Status</h3>
            {snapshot.drift === null ? (
              <span
                className="dashboard-drift-badge dashboard-drift-badge--unchecked"
                data-testid="drift-status-badge"
              >
                Not Checked
              </span>
            ) : snapshot.drift.matches ? (
              <span
                className="dashboard-drift-badge dashboard-drift-badge--matched"
                data-testid="drift-status-badge"
              >
                Matched
              </span>
            ) : (
              <span
                className="dashboard-drift-badge dashboard-drift-badge--drift"
                data-testid="drift-status-badge"
              >
                Drift Detected
              </span>
            )}
          </div>

          {snapshot.drift === null ? (
            <p className="dashboard-summary-meta">
              Server JAR and mod hashes will be compared with R2 metadata on start.
            </p>
          ) : snapshot.drift.matches ? (
            <p className="dashboard-summary-meta">
              Local server.jar and mods match the latest cloud snapshot.
            </p>
          ) : (
            <>
              <p className="dashboard-summary-meta">{formatDriftSummary(snapshot.drift)}</p>
              <div>
                <button
                  type="button"
                  className="dashboard-btn dashboard-btn--amber dashboard-btn--compact"
                  disabled={onOpenDrift === undefined}
                  onClick={onOpenDrift}
                >
                  Inspect Drift
                </button>
              </div>
            </>
          )}
        </article>
      </div>
    </section>
  );
}
