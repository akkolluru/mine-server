/// <reference types="vite/client" />
import { useState, type ReactElement } from 'react';
import '../../styles/tokens.css';
import '../../views/DashboardView.css';
import type { IpcDriftComparison, IpcHostControllerSnapshot, IpcPlayitStatus } from '../../../../shared';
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

function HeroCardPreview({ ctx }: { readonly ctx: CatalogRenderContext }): ReactElement {
  const presetKey: CatalogHostPresetKey = isCatalogHostPresetKey(ctx.presetId)
    ? ctx.presetId
    : 'idle';
  const snapshot: IpcHostControllerSnapshot = CATALOG_HOST_SNAPSHOTS[presetKey];
  const friendHosting = isFriendHosting(snapshot, CATALOG_CLIENT_ID);
  const worldDisplayName = CATALOG_DEFAULT_WORLD.displayName ?? CATALOG_DEFAULT_WORLD.worldId;

  const leaseRemainingMs =
    snapshot.lock !== null ? getLeaseRemainingMs(snapshot.lock, 0) : null;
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
  }

  const renderActions = (): ReactElement => {
    if (friendHosting && snapshot.lock !== null) {
      return (
        <>
          <button type="button" className="dashboard-btn" disabled>
            Locked by {snapshot.lock.ownerName}
          </button>
          <button
            type="button"
            className="dashboard-btn dashboard-btn--amber"
            onClick={() => ctx.notify('Action: Force Takeover')}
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
          onClick={() => ctx.notify('Action: Resolve Conflict')}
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
    <div className="dashboard-view">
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
          <div className="dashboard-hero-actions">{renderActions()}</div>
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
    </div>
  );
}

function TunnelCardPreview({ ctx }: { readonly ctx: CatalogRenderContext }): ReactElement {
  const [copied, setCopied] = useState<boolean>(false);
  const tunnelStatus: IpcPlayitStatus =
    ctx.presetId === 'connected' ||
    ctx.presetId === 'starting' ||
    ctx.presetId === 'stopped' ||
    ctx.presetId === 'error'
      ? ctx.presetId
      : 'connected';
  const tunnelAddress =
    tunnelStatus === 'connected' ? 'smp-season4.gl.joinmc.link:25565' : null;

  return (
    <div className="dashboard-view" style={{ maxWidth: '420px' }}>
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
    </div>
  );
}

export const dashboardCatalogGroup: CatalogGroup = {
  id: 'dashboard',
  title: 'Page: Dashboard',
  description:
    'Complete DashboardView across all 14 host controller states plus isolated sub-sections.',
  items: [
    {
      id: 'dashboard-full',
      title: 'Full DashboardView',
      kind: 'page',
      description:
        'Live DashboardView covering every state in CATALOG_HOST_SNAPSHOTS with interactive action callbacks.',
      sourceFile: 'src/renderer/src/views/DashboardView.tsx',
      defaultPresetId: 'idle',
      presets: FULL_DASHBOARD_PRESETS,
      render: (ctx) => <FullDashboardPreview key={ctx.presetId} ctx={ctx} />,
    },
    {
      id: 'dashboard-header',
      title: 'Dashboard: Header',
      kind: 'section',
      description: 'World title, subtitle, Refresh Status action, and status badge pill.',
      sourceFile: 'src/renderer/src/views/DashboardView.tsx',
      defaultPresetId: 'idle',
      presets: [
        { id: 'idle', label: 'Idle' },
        { id: 'hosting', label: 'Hosting' },
        { id: 'no_world', label: 'No World Selected' },
      ],
      render: (ctx) => {
        const isNoWorld = ctx.presetId === 'no_world';
        const isHosting = ctx.presetId === 'hosting';
        const snapshot = isNoWorld
          ? CATALOG_HOST_SNAPSHOTS.idle_no_world
          : isHosting
            ? CATALOG_HOST_SNAPSHOTS.hosting
            : CATALOG_HOST_SNAPSHOTS.idle;
        const badge = getHostStatusBadge(snapshot, CATALOG_CLIENT_ID);
        const worldDisplayName = isNoWorld
          ? 'No World Selected'
          : (CATALOG_DEFAULT_WORLD.displayName ?? CATALOG_DEFAULT_WORLD.worldId);

        return (
          <div className="dashboard-view">
            <header className="dashboard-header">
              <div>
                <h1 className="dashboard-title">{worldDisplayName}</h1>
                <p className="dashboard-subtitle">
                  {!isNoWorld
                    ? 'Zero-overlap hosting via Cloudflare R2 atomic lease locks & shared playit.gg tunnel.'
                    : 'No world selected. Open Settings to configure a world or import a .worldpass invite.'}
                </p>
              </div>
              <div className="dashboard-header-actions">
                {!isNoWorld && !isHosting && (
                  <button
                    type="button"
                    className="dashboard-btn dashboard-btn--compact"
                    onClick={() => ctx.notify('Action: Refresh Status')}
                  >
                    Refresh Status
                  </button>
                )}
                <span className={`dashboard-pill dashboard-pill--${badge.variant}`}>
                  {badge.label}
                </span>
              </div>
            </header>
          </div>
        );
      },
    },
    {
      id: 'dashboard-banners',
      title: 'Dashboard: Error & Lock-Held Banners',
      kind: 'section',
      description: 'Error (.dashboard-banner--error) and lock-held (.dashboard-banner--warn) alerts.',
      sourceFile: 'src/renderer/src/views/DashboardView.tsx',
      render: () => {
        const uploadError = CATALOG_HOST_SNAPSHOTS.upload_failed.lastError;
        return (
          <div className="dashboard-view">
            {uploadError !== null && (
              <div className="dashboard-banner dashboard-banner--error" role="alert">
                <div className="dashboard-banner-head">
                  <span className="dashboard-banner-code">{uploadError.code}</span>
                  <span>Action required</span>
                </div>
                <div>{uploadError.message}</div>
              </div>
            )}

            <div className="dashboard-banner dashboard-banner--warn" role="status">
              <div className="dashboard-banner-head">Lock Safely Held</div>
              <div>
                Your local world changes are preserved and WorldPass is still holding the lock so no
                one else boots a stale snapshot. Click Retry Upload when ready.
              </div>
            </div>
          </div>
        );
      },
    },
    {
      id: 'dashboard-hero-card',
      title: 'Dashboard: Hero Host & Lock Status Card',
      kind: 'section',
      description:
        'Primary .dashboard-card with fencing epoch badge, primary action buttons, and 3 lock metrics.',
      sourceFile: 'src/renderer/src/views/DashboardView.tsx',
      defaultPresetId: 'idle',
      presets: [
        { id: 'idle', label: 'Idle' },
        { id: 'hosting', label: 'Hosting' },
        { id: 'friend_hosting', label: 'Friend Hosting' },
        { id: 'upload_failed', label: 'Upload Failed' },
        { id: 'conflict', label: 'Conflict' },
        { id: 'fenced', label: 'Fenced' },
      ],
      render: (ctx) => <HeroCardPreview ctx={ctx} />,
    },
    {
      id: 'dashboard-latest-snapshot',
      title: 'Dashboard: Latest Snapshot Card',
      kind: 'section',
      description: 'Summary card displaying the latest R2 snapshot ID, epoch badge, and timestamp.',
      sourceFile: 'src/renderer/src/views/DashboardView.tsx',
      defaultPresetId: 'populated',
      presets: [
        { id: 'populated', label: 'Populated' },
        { id: 'empty', label: 'Empty (No Snapshots)' },
      ],
      render: (ctx) => {
        const populated = ctx.presetId !== 'empty';
        return (
          <div className="dashboard-view" style={{ maxWidth: '420px' }}>
            <article className="dashboard-summary-card" aria-label="Latest Snapshot">
              <div className="dashboard-summary-head">
                <h3 className="dashboard-summary-title">Latest Snapshot</h3>
                {populated && (
                  <span className="dashboard-epoch-badge">
                    Epoch #{CATALOG_METADATA.latestEpoch}
                  </span>
                )}
              </div>
              {populated ? (
                <>
                  <div className="dashboard-summary-main">
                    {CATALOG_METADATA.latestSnapshotId}
                  </div>
                  <p className="dashboard-summary-meta">
                    Updated {new Date(CATALOG_METADATA.updatedAt).toLocaleString()}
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
          </div>
        );
      },
    },
    {
      id: 'dashboard-tunnel-card',
      title: 'Dashboard: Server Address & Tunnel Card',
      kind: 'section',
      description: 'Summary card for the playit.gg tunnel status badge, endpoint address, and copy action.',
      sourceFile: 'src/renderer/src/views/DashboardView.tsx',
      defaultPresetId: 'connected',
      presets: [
        { id: 'connected', label: 'Connected' },
        { id: 'starting', label: 'Starting' },
        { id: 'stopped', label: 'Stopped' },
        { id: 'error', label: 'Error' },
      ],
      render: (ctx) => <TunnelCardPreview key={ctx.presetId} ctx={ctx} />,
    },
    {
      id: 'dashboard-drift-card',
      title: 'Dashboard: Drift Status Card',
      kind: 'section',
      description: 'Summary card comparing local server.jar & mods against R2 snapshot metadata.',
      sourceFile: 'src/renderer/src/views/DashboardView.tsx',
      defaultPresetId: 'unchecked',
      presets: [
        { id: 'unchecked', label: 'Not Checked' },
        { id: 'matched', label: 'Matched' },
        { id: 'drift_detected', label: 'Drift Detected' },
      ],
      render: (ctx) => {
        const drift =
          ctx.presetId === 'matched'
            ? CATALOG_DRIFT_MATCH
            : ctx.presetId === 'drift_detected'
              ? CATALOG_DRIFT_MISMATCH
              : null;

        return (
          <div className="dashboard-view" style={{ maxWidth: '420px' }}>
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
                  <span className="dashboard-drift-badge dashboard-drift-badge--matched">
                    Matched
                  </span>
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
                      onClick={() => ctx.notify('Action: Inspect Drift')}
                    >
                      Inspect Drift
                    </button>
                  </div>
                </>
              )}
            </article>
          </div>
        );
      },
    },
  ],
};
