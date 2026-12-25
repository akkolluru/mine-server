/// <reference types="vite/client" />
import { useState, type ReactElement } from 'react';
import '../../styles/tokens.css';
import '../../views/DashboardView.css';
import type {
  IpcDriftComparison,
  IpcHostControllerSnapshot,
  IpcPlayitStatus,
} from '../../../../shared';
import {
  formatLeaseCountdown,
  getHostStatusBadge,
  getLeaseRemainingMs,
  isFriendHosting,
} from '../../types';
import { DashboardView } from '../../views/DashboardView';
import type { CatalogGroup, CatalogRenderContext, CatalogStatePreset } from '../catalog-types';
import {
  CATALOG_CLIENT_ID,
  CATALOG_DEFAULT_WORLD,
  CATALOG_DRIFT_MATCH,
  CATALOG_DRIFT_MISMATCH,
  CATALOG_HOST_SNAPSHOTS,
  CATALOG_METADATA,
  type CatalogHostPresetKey,
} from '../mock-bridge';

const FULL_DASHBOARD_PRESETS: readonly CatalogStatePreset[] = [
  { id: 'idle', label: 'Idle (Ready)' },
  { id: 'idle_no_world', label: 'Idle (No World)' },
  { id: 'hosting', label: 'Hosting' },
  { id: 'hosting_drift', label: 'Hosting (Drift)' },
  { id: 'friend_hosting', label: 'Friend Hosting' },
  { id: 'checking', label: 'Checking Lock' },
  { id: 'downloading', label: 'Downloading' },
  { id: 'starting', label: 'Starting Server' },
  { id: 'stopping_timeout', label: 'Stopping (Timeout)' },
  { id: 'uploading', label: 'Uploading' },
  { id: 'upload_failed', label: 'Upload Failed' },
  { id: 'conflict', label: 'Conflict' },
  { id: 'fenced', label: 'Fenced' },
  { id: 'error', label: 'Error' },
];

const TUNNEL_STATUS_LABELS: Readonly<Record<IpcPlayitStatus, string>> = {
  stopped: 'Stopped',
  starting: 'Starting',
  connected: 'Connected',
  error: 'Error',
};

function isCatalogHostPresetKey(value: string): value is CatalogHostPresetKey {
  return value in CATALOG_HOST_SNAPSHOTS;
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

function FullDashboardPreview({ ctx }: { readonly ctx: CatalogRenderContext }): ReactElement {
  const [snapshotAtMs] = useState<number>(() => Date.now());
  const presetKey: CatalogHostPresetKey = isCatalogHostPresetKey(ctx.presetId)
    ? ctx.presetId
    : 'idle';
  const snapshot = CATALOG_HOST_SNAPSHOTS[presetKey];
  const activeWorld = presetKey === 'idle_no_world' ? null : CATALOG_DEFAULT_WORLD;

  return (
    <DashboardView
      snapshot={snapshot}
      activeWorld={activeWorld}
      clientId={CATALOG_CLIENT_ID}
      lastSnapshotAtMs={snapshotAtMs}
      onStartHosting={() => ctx.notify('Action: Start Hosting')}
      onStopHosting={() => ctx.notify('Action: Stop & Upload')}
      onRetryUpload={() => ctx.notify('Action: Retry Upload')}
      onRequestForceTakeover={() => ctx.notify('Opened modal: Force Takeover')}
      onResetSession={() => ctx.notify('Action: Reset Session')}
      onRefreshStatus={() => ctx.notify('Action: Refresh Status')}
      onOpenForceKill={() => ctx.notify('Opened modal: Force Kill Server')}
      onOpenConflict={() => ctx.notify('Opened modal: Resolve Conflict')}
      onOpenDrift={() => ctx.notify('Opened modal: Inspect Drift')}
      onCopyAddress={(address) => {
        ctx.notify(`Copied server address: ${address}`);
        return true;
      }}
    />
  );
}

function DashboardTopPreview({ ctx }: { readonly ctx: CatalogRenderContext }): ReactElement {
  const presetKey: CatalogHostPresetKey = isCatalogHostPresetKey(ctx.presetId)
    ? ctx.presetId
    : 'idle';
  const snapshot: IpcHostControllerSnapshot = CATALOG_HOST_SNAPSHOTS[presetKey];
  const badge = getHostStatusBadge(snapshot, CATALOG_CLIENT_ID);
  const friendHosting = isFriendHosting(snapshot, CATALOG_CLIENT_ID);
  const worldDisplayName = CATALOG_DEFAULT_WORLD.displayName ?? CATALOG_DEFAULT_WORLD.worldId;

  const leaseRemainingMs = snapshot.lock !== null ? getLeaseRemainingMs(snapshot.lock, 0) : null;
  const leaseCountdown =
    leaseRemainingMs !== null ? formatLeaseCountdown(leaseRemainingMs) : 'No active lease';

  const displayEpoch =
    snapshot.lock !== null && snapshot.lock.epoch > 0
      ? snapshot.lock.epoch
      : snapshot.latestMetadata !== null && snapshot.latestMetadata.latestEpoch > 0
        ? snapshot.latestMetadata.latestEpoch
        : null;

  const ownerLabel = snapshot.lock !== null ? snapshot.lock.ownerName : 'Unlocked / None';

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
  } else if (snapshot.state === 'hosting') {
    heroTitle = `You are hosting ${worldDisplayName}`;
    heroDescription =
      'Minecraft server is online and accepting connections. Lock heartbeat is active.';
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
            onClick={() => ctx.notify('Opened modal: Force Takeover')}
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
          onClick={() => ctx.notify('Action: Stop & Upload')}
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
          onClick={() => ctx.notify('Action: Retry Upload')}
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
          onClick={() => ctx.notify('Opened modal: Resolve Conflict')}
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
          onClick={() => ctx.notify('Action: Reset Session')}
        >
          Reset Session
        </button>
      );
    }
    return (
      <button
        type="button"
        className="dashboard-btn dashboard-btn--primary"
        onClick={() => ctx.notify('Action: Start Hosting')}
      >
        Start Hosting
      </button>
    );
  };

  return (
    <section className="dashboard-view" aria-label="Dashboard top section">
      <header className="dashboard-header">
        <div>
          <h1 className="dashboard-title">{worldDisplayName}</h1>
          <p className="dashboard-subtitle">
            Zero-overlap hosting via Cloudflare R2 atomic lease locks &amp; shared playit.gg tunnel.
          </p>
        </div>
        <div className="dashboard-header-actions">
          {(snapshot.state === 'idle' || snapshot.state === 'error') && (
            <button
              type="button"
              className="dashboard-btn dashboard-btn--compact"
              onClick={() => ctx.notify('Action: Refresh Status')}
            >
              Refresh Status
            </button>
          )}
          <span className={`dashboard-pill dashboard-pill--${badge.variant}`}>{badge.label}</span>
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
            <span className="dashboard-metric-value">{ownerLabel}</span>
          </div>
          <div className="dashboard-metric">
            <span className="dashboard-metric-label">Lease Countdown (R2)</span>
            <span
              className={`dashboard-metric-value${leaseCountdown === 'Expired' ? ' dashboard-metric-value--expired' : ''}`}
            >
              {leaseCountdown}
            </span>
          </div>
          <div className="dashboard-metric">
            <span className="dashboard-metric-label">Fencing Epoch</span>
            <span className="dashboard-metric-value">
              {displayEpoch !== null ? `Epoch #${displayEpoch}` : '—'}
            </span>
          </div>
        </div>
      </div>
    </section>
  );
}

function DashboardBottomPreview({ ctx }: { readonly ctx: CatalogRenderContext }): ReactElement {
  const [copied, setCopied] = useState<boolean>(false);
  const isOffline = ctx.presetId === 'empty_offline';
  const isDriftDetected = ctx.presetId === 'drift_detected';

  const latestMetadata = isOffline ? null : CATALOG_METADATA;
  const tunnelStatus: IpcPlayitStatus = isOffline ? 'stopped' : 'connected';
  const tunnelAddress = isOffline ? null : 'smp-season4.gl.joinmc.link:25565';
  const drift: IpcDriftComparison | null = isOffline
    ? null
    : isDriftDetected
      ? CATALOG_DRIFT_MISMATCH
      : CATALOG_DRIFT_MATCH;

  return (
    <section className="dashboard-view" aria-label="Dashboard summary grid">
      <div className="dashboard-summary-grid">
        <article className="dashboard-summary-card" aria-label="Latest Snapshot">
          <div className="dashboard-summary-head">
            <h3 className="dashboard-summary-title">Latest Snapshot</h3>
            {latestMetadata !== null && latestMetadata.latestEpoch > 0 && (
              <span className="dashboard-epoch-badge">Epoch #{latestMetadata.latestEpoch}</span>
            )}
          </div>
          {latestMetadata !== null && latestMetadata.latestSnapshotId !== null ? (
            <>
              <div className="dashboard-summary-main">{latestMetadata.latestSnapshotId}</div>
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

        <article className="dashboard-summary-card" aria-label="Server Address and Tunnel Status">
          <div className="dashboard-summary-head">
            <h3 className="dashboard-summary-title">Server Address &amp; Tunnel</h3>
            <span className={`dashboard-tunnel-badge dashboard-tunnel-badge--${tunnelStatus}`}>
              {TUNNEL_STATUS_LABELS[tunnelStatus]}
            </span>
          </div>
          <div className="dashboard-address-row">
            <span
              className={`dashboard-summary-main${tunnelAddress !== null ? ' dashboard-summary-main--address' : ''}`}
            >
              {tunnelAddress ?? 'Not connected'}
            </span>
            <button
              type="button"
              className="dashboard-btn dashboard-btn--compact"
              disabled={tunnelAddress === null}
              onClick={() => {
                if (tunnelAddress !== null) {
                  setCopied(true);
                  ctx.notify(`Copied server address: ${tunnelAddress}`);
                }
              }}
            >
              {copied ? 'Copied' : 'Copy Address'}
            </button>
          </div>
          <p className="dashboard-summary-meta">
            Shared playit.gg endpoint for friends to join the active host.
          </p>
        </article>

        <article
          className={`dashboard-summary-card${drift !== null && !drift.matches ? ' dashboard-summary-card--warn' : ''}`}
          aria-label="Drift Status"
        >
          <div className="dashboard-summary-head">
            <h3 className="dashboard-summary-title">Drift Status</h3>
            {drift === null ? (
              <span className="dashboard-drift-badge dashboard-drift-badge--unchecked">
                Not Checked
              </span>
            ) : drift.matches ? (
              <span className="dashboard-drift-badge dashboard-drift-badge--matched">Matched</span>
            ) : (
              <span className="dashboard-drift-badge dashboard-drift-badge--drift">
                Drift Detected
              </span>
            )}
          </div>

          {drift === null ? (
            <p className="dashboard-summary-meta">
              Server JAR and mod hashes will be compared with R2 metadata on start.
            </p>
          ) : drift.matches ? (
            <p className="dashboard-summary-meta">
              Local server.jar and mods match the latest cloud snapshot.
            </p>
          ) : (
            <>
              <p className="dashboard-summary-meta">{formatDriftSummary(drift)}</p>
              <div>
                <button
                  type="button"
                  className="dashboard-btn dashboard-btn--amber dashboard-btn--compact"
                  onClick={() => ctx.notify('Opened modal: Inspect Drift')}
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

export const dashboardCatalogGroup: CatalogGroup = {
  id: 'dashboard',
  title: 'Page: Dashboard',
  description:
    'Complete DashboardView across all 14 host controller states plus consolidated top and bottom visual sections.',
  items: [
    {
      id: 'dashboard-full',
      title: 'Full Dashboard Page',
      kind: 'page',
      description:
        'Live DashboardView covering every state in CATALOG_HOST_SNAPSHOTS with interactive action callbacks.',
      sourceFile: 'src/renderer/src/views/DashboardView.tsx',
      defaultPresetId: 'idle',
      presets: FULL_DASHBOARD_PRESETS,
      render: (ctx) => <FullDashboardPreview key={ctx.presetId} ctx={ctx} />,
    },
    {
      id: 'dashboard-top',
      title: 'Top Section: Header, Alerts & Hero Lock Card',
      kind: 'section',
      description:
        'Dashboard header, conditional error/lock-held banners, and hero host & lock card rendered together inside .dashboard-view.',
      sourceFile: 'src/renderer/src/views/DashboardView.tsx',
      defaultPresetId: 'idle',
      presets: [
        { id: 'idle', label: 'Idle' },
        { id: 'hosting', label: 'Hosting' },
        { id: 'friend_hosting', label: 'Friend Hosting' },
        { id: 'upload_failed', label: 'Upload Failed' },
        { id: 'conflict', label: 'Conflict' },
        { id: 'fenced', label: 'Fenced' },
        { id: 'error', label: 'Error' },
      ],
      render: (ctx) => <DashboardTopPreview ctx={ctx} />,
    },
    {
      id: 'dashboard-bottom',
      title: 'Bottom Section: 3-Card Summary Grid',
      kind: 'section',
      description:
        'Latest Snapshot, Server Address & Tunnel, and Drift Status cards rendered side-by-side inside .dashboard-view > .dashboard-summary-grid.',
      sourceFile: 'src/renderer/src/views/DashboardView.tsx',
      defaultPresetId: 'connected_healthy',
      presets: [
        { id: 'connected_healthy', label: 'Connected & Healthy' },
        { id: 'drift_detected', label: 'Drift Detected' },
        { id: 'empty_offline', label: 'Empty / Offline' },
      ],
      render: (ctx) => <DashboardBottomPreview key={ctx.presetId} ctx={ctx} />,
    },
  ],
};
