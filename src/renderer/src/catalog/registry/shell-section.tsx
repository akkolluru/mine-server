/// <reference types="vite/client" />
import { useState, type ReactElement } from 'react';
import '../../styles/tokens.css';
import '../../styles/layout.css';
import { AppShell } from '../../components/AppShell';
import { Sidebar, type SidebarProps } from '../../components/Sidebar';
import { getHostStatusBadge, type NavView } from '../../types';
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

function FullShellPreview({ ctx }: { readonly ctx: CatalogRenderContext }): ReactElement {
  const [activeView, setActiveView] = useState<NavView>('dashboard');
  const [activeWorldId, setActiveWorldId] = useState<string | null>(CATALOG_CONFIG.activeWorldId);
  const [bannerVisible, setBannerVisible] = useState<boolean>(ctx.presetId === 'with_banner_toast');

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
              Contained AppShell preview (preset: {ctx.presetId}, world: {activeWorldId ?? 'none'}).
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

export const shellCatalogGroup: CatalogGroup = {
  id: 'shell',
  title: 'App Shell & Navigation',
  description:
    'Top-level AppShell grid layout, Sidebar navigation rail, world switcher, update card, and global alert surfaces.',
  items: [
    {
      id: 'shell-full',
      title: 'Full App Frame',
      kind: 'page',
      description:
        'Complete AppShell layout rendered inside a contained 540px+ viewport frame with Sidebar, warning banner, and toast.',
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
      title: 'Sidebar Panel',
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
  ],
};
