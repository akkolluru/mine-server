/// <reference types="vite/client" />
import { useState, type ReactElement } from 'react';
import '../../styles/tokens.css';
import '../../styles/layout.css';
import { AppShell } from '../../components/AppShell';
import { Sidebar, type SidebarProps } from '../../components/Sidebar';
import { getHostStatusBadge, type NavView, type StatusBadgeInfo } from '../../types';
import type { CatalogGroup, CatalogRenderContext } from '../catalog-types';
import {
  CATALOG_CLIENT_ID,
  CATALOG_CONFIG,
  CATALOG_DISPLAY_NAME,
  CATALOG_EMPTY_CONFIG,
  CATALOG_HOST_SNAPSHOTS,
  CATALOG_UPDATE_AVAILABLE,
  CATALOG_UPDATE_CURRENT,
} from '../mock-bridge';

const NAV_ITEMS: ReadonlyArray<{ readonly id: NavView; readonly label: string }> = [
  { id: 'dashboard', label: 'Dashboard' },
  { id: 'console', label: 'Live Console' },
  { id: 'snapshots', label: 'Snapshots' },
  { id: 'settings', label: 'Settings' },
];

const SIDEBAR_STATUS_PRESETS: Readonly<Record<string, StatusBadgeInfo>> = {
  idle: getHostStatusBadge(CATALOG_HOST_SNAPSHOTS.idle, CATALOG_CLIENT_ID),
  hosting: getHostStatusBadge(CATALOG_HOST_SNAPSHOTS.hosting, CATALOG_CLIENT_ID),
  friend: getHostStatusBadge(CATALOG_HOST_SNAPSHOTS.friend_hosting, CATALOG_CLIENT_ID),
  uploading: getHostStatusBadge(CATALOG_HOST_SNAPSHOTS.uploading, CATALOG_CLIENT_ID),
  retry: getHostStatusBadge(CATALOG_HOST_SNAPSHOTS.upload_failed, CATALOG_CLIENT_ID),
  fenced: getHostStatusBadge(CATALOG_HOST_SNAPSHOTS.fenced, CATALOG_CLIENT_ID),
  error: getHostStatusBadge(CATALOG_HOST_SNAPSHOTS.error, CATALOG_CLIENT_ID),
};

function FullShellPreview({ ctx }: { readonly ctx: CatalogRenderContext }): ReactElement {
  const [activeView, setActiveView] = useState<NavView>('dashboard');
  const [activeWorldId, setActiveWorldId] = useState<string | null>(CATALOG_CONFIG.activeWorldId);
  const [bannerVisible, setBannerVisible] = useState<boolean>(
    ctx.presetId === 'with_banner_toast',
  );

  const isSessionActive = ctx.presetId === 'session_active';
  const showUpdate = ctx.presetId === 'update_available' || ctx.presetId === 'session_active';
  const snapshot = isSessionActive ? CATALOG_HOST_SNAPSHOTS.hosting : CATALOG_HOST_SNAPSHOTS.idle;
  const status = getHostStatusBadge(snapshot, CATALOG_CLIENT_ID);

  const banner = bannerVisible ? (
    <div className="card warn" role="alert">
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '12px',
        }}
      >
        <span>R2_RATE_LIMIT: Lock heartbeat retried after transient 429 response.</span>
        <button
          type="button"
          className="btn"
          onClick={() => {
            setBannerVisible(false);
            ctx.notify('Dismissed global warning banner');
          }}
        >
          Dismiss
        </button>
      </div>
    </div>
  ) : null;

  const toastMessage =
    ctx.presetId === 'with_banner_toast' ? 'Uploaded snapshot 20260412T183000Z-e14 to R2.' : null;

  return (
    <div
      style={{
        minHeight: '540px',
        maxHeight: '620px',
        overflow: 'auto',
        position: 'relative',
        transform: 'translateZ(0)',
        borderRadius: '12px',
        border: '1px solid var(--border)',
      }}
    >
      <AppShell
        sidebar={
          <Sidebar
            worlds={CATALOG_CONFIG.worlds}
            activeWorldId={activeWorldId}
            activeView={activeView}
            status={status}
            displayName={CATALOG_DISPLAY_NAME}
            disabledWorldSwitch={isSessionActive}
            updateInfo={showUpdate ? CATALOG_UPDATE_AVAILABLE : null}
            sessionActive={isSessionActive}
            onSelectWorld={(worldId) => {
              setActiveWorldId(worldId);
              ctx.notify(`Selected world: ${worldId}`);
            }}
            onSelectView={(view) => {
              setActiveView(view);
              ctx.notify(`Navigated to: ${view}`);
            }}
            onCheckForUpdates={() => ctx.notify('Checked for updates')}
            onDownloadUpdate={(url) => ctx.notify(`Opened update download: ${url}`)}
          />
        }
        banner={banner}
        toastMessage={toastMessage}
      >
        <div className="page-head">
          <div>
            <h1>{NAV_ITEMS.find((item) => item.id === activeView)?.label ?? 'Dashboard'}</h1>
            <p>
              Contained AppShell preview (preset: {ctx.presetId}, world:{' '}
              {activeWorldId ?? 'none'}).
            </p>
          </div>
          <span className={`status-pill ${status.variant}`} role="status">
            {status.label}
          </span>
        </div>

        <div className="card">
          <strong style={{ display: 'block', marginBottom: '6px' }}>Main Content Slot</strong>
          <span style={{ fontSize: '13px', color: 'var(--muted)' }}>
            Active views (DashboardView, ConsoleView, SnapshotsView, SettingsView) mount inside{' '}
            <code>main.main-content</code> alongside optional warning banners and fixed toast
            notifications.
          </span>
        </div>
      </AppShell>
    </div>
  );
}

function SidebarPreview({ ctx }: { readonly ctx: CatalogRenderContext }): ReactElement {
  const isNoWorlds = ctx.presetId === 'no_worlds';
  const [activeView, setActiveView] = useState<NavView>('dashboard');
  const [activeWorldId, setActiveWorldId] = useState<string | null>(
    isNoWorlds ? CATALOG_EMPTY_CONFIG.activeWorldId : CATALOG_CONFIG.activeWorldId,
  );

  const isSessionActive = ctx.presetId === 'session_active';
  const status = getHostStatusBadge(
    isSessionActive ? CATALOG_HOST_SNAPSHOTS.hosting : CATALOG_HOST_SNAPSHOTS.idle,
    CATALOG_CLIENT_ID,
  );

  const updateProps: Pick<
    SidebarProps,
    'updateInfo' | 'checkingUpdates' | 'updateError' | 'sessionActive'
  > = {
    updateInfo:
      ctx.presetId === 'update_available' || ctx.presetId === 'session_active'
        ? CATALOG_UPDATE_AVAILABLE
        : ctx.presetId === 'update_current'
          ? CATALOG_UPDATE_CURRENT
          : null,
    checkingUpdates: ctx.presetId === 'update_checking',
    updateError:
      ctx.presetId === 'update_error'
        ? 'GitHub Releases API returned HTTP 403 rate limit exceeded.'
        : null,
    sessionActive: isSessionActive,
  };

  return (
    <div
      style={{
        width: '248px',
        minHeight: '540px',
        display: 'flex',
        borderRadius: '12px',
        overflow: 'hidden',
        border: '1px solid var(--border)',
      }}
    >
      <Sidebar
        worlds={isNoWorlds ? CATALOG_EMPTY_CONFIG.worlds : CATALOG_CONFIG.worlds}
        activeWorldId={activeWorldId}
        activeView={activeView}
        status={status}
        displayName={CATALOG_DISPLAY_NAME}
        disabledWorldSwitch={isSessionActive}
        {...updateProps}
        onSelectWorld={(worldId) => {
          setActiveWorldId(worldId);
          ctx.notify(`Selected world: ${worldId}`);
        }}
        onSelectView={(view) => {
          setActiveView(view);
          ctx.notify(`Selected view: ${view}`);
        }}
        onCheckForUpdates={() => ctx.notify('Triggered Check for Updates')}
        onDownloadUpdate={(url) => ctx.notify(`Triggered Download Update: ${url}`)}
      />
    </div>
  );
}

function WorldSwitcherPreview({ ctx }: { readonly ctx: CatalogRenderContext }): ReactElement {
  const isEmpty = ctx.presetId === 'empty';
  const isDisabled = ctx.presetId === 'disabled';
  const worlds = isEmpty ? CATALOG_EMPTY_CONFIG.worlds : CATALOG_CONFIG.worlds;
  const [selectedWorldId, setSelectedWorldId] = useState<string>(
    isEmpty ? '' : (CATALOG_CONFIG.activeWorldId ?? ''),
  );

  return (
    <div className="sidebar" style={{ width: '248px', borderRadius: '12px', border: '1px solid var(--border)' }}>
      <div className="world-switcher">
        <span className="side-section-label">Worlds</span>
        <select
          aria-label="Active World"
          value={selectedWorldId}
          disabled={isEmpty || isDisabled}
          onChange={(event) => {
            const nextId = event.target.value;
            setSelectedWorldId(nextId);
            if (nextId.length > 0) {
              ctx.notify(`Switched world to: ${nextId}`);
            }
          }}
        >
          {isEmpty ? (
            <option value="">No worlds configured</option>
          ) : (
            worlds.map((world) => (
              <option key={world.worldId} value={world.worldId}>
                {world.displayName ?? world.worldId}
              </option>
            ))
          )}
        </select>
      </div>
    </div>
  );
}

function WorkspaceNavPreview({ ctx }: { readonly ctx: CatalogRenderContext }): ReactElement {
  const [activeView, setActiveView] = useState<NavView>('dashboard');

  return (
    <div className="sidebar" style={{ width: '248px', borderRadius: '12px', border: '1px solid var(--border)' }}>
      <div>
        <span className="side-section-label">Workspace</span>
        <nav className="side-nav" aria-label="Main navigation">
          {NAV_ITEMS.map((item) => {
            const isActive = activeView === item.id;
            return (
              <button
                key={item.id}
                type="button"
                className="nav-btn"
                aria-current={isActive ? 'page' : undefined}
                onClick={() => {
                  setActiveView(item.id);
                  ctx.notify(`Workspace view: ${item.label}`);
                }}
              >
                {item.label}
              </button>
            );
          })}
        </nav>
      </div>
    </div>
  );
}

export const shellCatalogGroup: CatalogGroup = {
  id: 'shell',
  title: 'App Shell & Navigation',
  description:
    'Top-level AppShell grid layout, Sidebar navigation rail, world switcher, update card, and global alert surfaces.',
  items: [
    {
      id: 'shell-full',
      title: 'Full AppShell + Sidebar',
      kind: 'page',
      description:
        'Complete AppShell layout rendered inside a contained 540px+ viewport frame with optional warning banner and toast.',
      sourceFile: 'src/renderer/src/components/AppShell.tsx',
      canvasPadding: 'none',
      defaultPresetId: 'default',
      presets: [
        { id: 'default', label: 'Default' },
        { id: 'with_banner_toast', label: 'Banner + Toast' },
        { id: 'update_available', label: 'Update Available' },
        { id: 'session_active', label: 'Session Active' },
      ],
      render: (ctx) => <FullShellPreview key={ctx.presetId} ctx={ctx} />,
    },
    {
      id: 'shell-sidebar',
      title: 'Full Sidebar',
      kind: 'section',
      description:
        'Standalone 248px Sidebar rail across world configuration and auto-update states.',
      sourceFile: 'src/renderer/src/components/Sidebar.tsx',
      defaultPresetId: 'default',
      presets: [
        { id: 'default', label: 'Default' },
        { id: 'no_worlds', label: 'No Worlds' },
        { id: 'update_available', label: 'Update Available' },
        { id: 'update_checking', label: 'Checking Updates' },
        { id: 'update_current', label: 'Up to Date' },
        { id: 'update_error', label: 'Update Error' },
        { id: 'session_active', label: 'Session Active' },
      ],
      render: (ctx) => <SidebarPreview key={ctx.presetId} ctx={ctx} />,
    },
    {
      id: 'shell-brand',
      title: 'Sidebar: Brand Header',
      kind: 'section',
      description: 'WorldPass brand mark (.brand and .brand-icon) at the top of the sidebar.',
      sourceFile: 'src/renderer/src/components/Sidebar.tsx',
      render: () => (
        <div
          className="sidebar"
          style={{ width: '248px', borderRadius: '12px', border: '1px solid var(--border)' }}
        >
          <div className="brand">
            <div className="brand-icon" aria-hidden="true">
              W
            </div>
            <span>WorldPass</span>
          </div>
        </div>
      ),
    },
    {
      id: 'shell-world-switcher',
      title: 'Sidebar: World Switcher',
      kind: 'section',
      description: 'Active world dropdown (.world-switcher) in populated, empty, and locked states.',
      sourceFile: 'src/renderer/src/components/Sidebar.tsx',
      defaultPresetId: 'populated',
      presets: [
        { id: 'populated', label: 'Populated' },
        { id: 'empty', label: 'Empty' },
        { id: 'disabled', label: 'Disabled (Hosting)' },
      ],
      render: (ctx) => <WorldSwitcherPreview key={ctx.presetId} ctx={ctx} />,
    },
    {
      id: 'shell-workspace-nav',
      title: 'Sidebar: Workspace Navigation',
      kind: 'section',
      description: 'Primary navigation stack (.side-nav, .nav-btn, aria-current="page").',
      sourceFile: 'src/renderer/src/components/Sidebar.tsx',
      render: (ctx) => <WorkspaceNavPreview ctx={ctx} />,
    },
    {
      id: 'shell-status-pill',
      title: 'Sidebar: Status Pill',
      kind: 'section',
      description: 'Sidebar host status badge (.sidebar-status) mapped via getHostStatusBadge.',
      sourceFile: 'src/renderer/src/components/Sidebar.tsx',
      defaultPresetId: 'idle',
      presets: [
        { id: 'idle', label: 'Idle' },
        { id: 'hosting', label: 'Hosting' },
        { id: 'friend', label: 'Friend Hosting' },
        { id: 'uploading', label: 'Uploading' },
        { id: 'retry', label: 'Retry Required' },
        { id: 'fenced', label: 'Fenced' },
        { id: 'error', label: 'Error' },
      ],
      render: (ctx) => {
        const badge = SIDEBAR_STATUS_PRESETS[ctx.presetId] ?? SIDEBAR_STATUS_PRESETS.idle;
        if (badge === undefined) {
          return <div />;
        }
        return (
          <div
            className="sidebar"
            style={{ width: '248px', borderRadius: '12px', border: '1px solid var(--border)' }}
          >
            <div className="sidebar-status">
              <span
                className={`status-pill ${badge.variant}`}
                data-status-variant={badge.variant}
                role="status"
              >
                {badge.label}
              </span>
            </div>
          </div>
        );
      },
    },
    {
      id: 'shell-app-updates',
      title: 'Sidebar: App Updates Card',
      kind: 'section',
      description: 'Self-update status card (.sidebar-updates) across check, download, and error states.',
      sourceFile: 'src/renderer/src/components/Sidebar.tsx',
      defaultPresetId: 'idle',
      presets: [
        { id: 'idle', label: 'Idle' },
        { id: 'checking', label: 'Checking' },
        { id: 'available', label: 'Update Available' },
        { id: 'available_active_session', label: 'Available (Session Active)' },
        { id: 'up_to_date', label: 'Up to Date' },
        { id: 'error', label: 'Error' },
      ],
      render: (ctx) => {
        const checking = ctx.presetId === 'checking';
        const showAvailable =
          ctx.presetId === 'available' || ctx.presetId === 'available_active_session';
        const sessionActive = ctx.presetId === 'available_active_session';
        const showUpToDate = ctx.presetId === 'up_to_date';
        const showError = ctx.presetId === 'error';

        return (
          <div
            className="sidebar"
            style={{ width: '248px', borderRadius: '12px', border: '1px solid var(--border)' }}
          >
            <section className="sidebar-updates" aria-label="App Updates" style={{ marginTop: 0 }}>
              <span className="side-section-label">App Updates</span>
              <button
                type="button"
                className="btn sidebar-update-btn"
                disabled={checking}
                onClick={() => ctx.notify('Clicked Check for Updates')}
              >
                {checking ? 'Checking...' : 'Check for Updates'}
              </button>

              {showAvailable && (
                <div className="sidebar-update-notice">
                  <span className="sidebar-update-badge">
                    {`Update available: v${CATALOG_UPDATE_AVAILABLE.latestVersion}`}
                  </span>
                  <button
                    type="button"
                    className="btn primary sidebar-update-btn"
                    onClick={() =>
                      ctx.notify(
                        `Clicked Download Update (${CATALOG_UPDATE_AVAILABLE.downloadUrl ?? CATALOG_UPDATE_AVAILABLE.releaseUrl})`,
                      )
                    }
                  >
                    Download Update
                  </button>
                  {sessionActive && (
                    <span className="sidebar-update-reminder">
                      Stop &amp; Upload before installing.
                    </span>
                  )}
                </div>
              )}

              {showUpToDate && (
                <span className="sidebar-update-status">
                  {`Up to date (v${CATALOG_UPDATE_CURRENT.currentVersion})`}
                </span>
              )}

              {showError && (
                <span className="sidebar-update-error" role="alert">
                  GitHub Releases API returned HTTP 403 rate limit exceeded.
                </span>
              )}
            </section>
          </div>
        );
      },
    },
    {
      id: 'shell-local-profile',
      title: 'Sidebar: Local Profile Footer',
      kind: 'section',
      description: 'Bottom profile summary card (.side-footer) showing the local host display name.',
      sourceFile: 'src/renderer/src/components/Sidebar.tsx',
      render: () => (
        <div
          className="sidebar"
          style={{ width: '248px', borderRadius: '12px', border: '1px solid var(--border)' }}
        >
          <div className="side-footer">
            <strong>Local Profile</strong>
            <span>{CATALOG_DISPLAY_NAME}</span>
          </div>
        </div>
      ),
    },
    {
      id: 'shell-banner-toast',
      title: 'Global Warning Banner & Toast',
      kind: 'section',
      description: 'App-level .card.warn alert banner and inline .toast status notification.',
      sourceFile: 'src/renderer/src/App.tsx',
      render: (ctx) => (
        <div style={{ display: 'grid', gap: '16px' }}>
          <div className="card warn" role="alert">
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: '12px',
              }}
            >
              <span>R2_RATE_LIMIT: Lock heartbeat retried after transient 429 response.</span>
              <button
                type="button"
                className="btn"
                onClick={() => ctx.notify('Dismissed warning banner')}
              >
                Dismiss
              </button>
            </div>
          </div>

          <div
            className="toast"
            role="status"
            aria-live="polite"
            style={{ position: 'static', bottom: 'auto', right: 'auto', justifySelf: 'start' }}
          >
            Saved local configuration for SMP Season 4.
          </div>
        </div>
      ),
    },
  ],
};
