import type { ReactElement } from 'react';
import type { IpcUpdateInfo, LocalWorldEntry } from '../../../shared';
import type { NavView, StatusBadgeInfo } from '../types';

export interface SidebarProps {
  readonly worlds: readonly LocalWorldEntry[];
  readonly activeWorldId: string | null;
  readonly activeView: NavView;
  readonly status: StatusBadgeInfo;
  readonly displayName: string;
  readonly onSelectWorld: (worldId: string) => void;
  readonly onSelectView: (view: NavView) => void;
  readonly disabledWorldSwitch?: boolean;
  readonly updateInfo?: IpcUpdateInfo | null;
  readonly checkingUpdates?: boolean;
  readonly updateError?: string | null;
  readonly sessionActive?: boolean;
  readonly onCheckForUpdates?: () => void;
  readonly onDownloadUpdate?: (url: string) => void;
}

const NAV_ITEMS: ReadonlyArray<{ readonly id: NavView; readonly label: string }> = [
  { id: 'dashboard', label: 'Dashboard' },
  { id: 'console', label: 'Live Console' },
  { id: 'snapshots', label: 'Snapshots' },
  { id: 'settings', label: 'Settings' },
];

export function Sidebar({
  worlds,
  activeWorldId,
  activeView,
  status,
  displayName,
  onSelectWorld,
  onSelectView,
  disabledWorldSwitch = false,
  updateInfo = null,
  checkingUpdates = false,
  updateError = null,
  sessionActive = false,
  onCheckForUpdates,
  onDownloadUpdate,
}: SidebarProps): ReactElement {
  const hasWorlds = worlds.length > 0;
  const hasMatchingWorld =
    activeWorldId !== null && worlds.some((world) => world.worldId === activeWorldId);
  const selectedValue = hasMatchingWorld && activeWorldId !== null ? activeWorldId : '';

  return (
    <aside className="sidebar">
      <div className="brand">
        <div className="brand-icon" aria-hidden="true">
          W
        </div>
        <span>WorldPass</span>
      </div>

      <div className="world-switcher">
        <span className="side-section-label">Worlds</span>
        <select
          aria-label="Active World"
          value={selectedValue}
          disabled={!hasWorlds || disabledWorldSwitch}
          onChange={(event) => {
            const nextWorldId = event.target.value;
            if (nextWorldId.length > 0) {
              onSelectWorld(nextWorldId);
            }
          }}
        >
          {!hasWorlds ? (
            <option value="">No worlds configured</option>
          ) : (
            <>
              {!hasMatchingWorld && (
                <option value="" disabled>
                  Select a world
                </option>
              )}
              {worlds.map((world) => (
                <option key={world.worldId} value={world.worldId}>
                  {world.displayName ?? world.worldId}
                </option>
              ))}
            </>
          )}
        </select>
      </div>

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
                onClick={() => onSelectView(item.id)}
              >
                {item.label}
              </button>
            );
          })}
        </nav>
      </div>

      <div className="sidebar-status">
        <span
          className={`status-pill ${status.variant}`}
          data-status-variant={status.variant}
          role="status"
        >
          {status.label}
        </span>
      </div>

      <section className="sidebar-updates" aria-label="App Updates">
        <span className="side-section-label">App Updates</span>
        <button
          type="button"
          className="btn sidebar-update-btn"
          disabled={checkingUpdates}
          onClick={() => onCheckForUpdates?.()}
        >
          {checkingUpdates ? 'Checking...' : 'Check for Updates'}
        </button>

        {updateInfo?.updateAvailable === true && (
          <div className="sidebar-update-notice">
            <span className="sidebar-update-badge">
              {`Update available: v${updateInfo.latestVersion}`}
            </span>
            <button
              type="button"
              className="btn primary sidebar-update-btn"
              onClick={() => onDownloadUpdate?.(updateInfo.downloadUrl ?? updateInfo.releaseUrl)}
            >
              Download Update
            </button>
            {sessionActive && (
              <span className="sidebar-update-reminder">Stop &amp; Upload before installing.</span>
            )}
          </div>
        )}

        {updateInfo !== null && !updateInfo.updateAvailable && (
          <span className="sidebar-update-status">
            {`Up to date (v${updateInfo.currentVersion})`}
          </span>
        )}

        {updateError !== null && updateError.length > 0 && (
          <span className="sidebar-update-error" role="alert">
            {updateError}
          </span>
        )}
      </section>

      <div className="side-footer">
        <strong>Local Profile</strong>
        <span>{displayName}</span>
      </div>
    </aside>
  );
}
