import type { ReactElement } from 'react';
import type { LocalWorldEntry } from '../../../shared';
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

      <div className="side-footer">
        <strong>Local Profile</strong>
        <span>{displayName}</span>
      </div>
    </aside>
  );
}
