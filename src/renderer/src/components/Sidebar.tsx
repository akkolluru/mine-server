import { useEffect, useId, useRef, useState, type ReactElement } from 'react';
import type { IpcUpdateInfo, IpcUpdateProgress, LocalWorldEntry } from '../../../shared';
import type { NavView, StatusBadgeInfo, StatusVariant } from '../types';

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
  readonly updateProgress?: IpcUpdateProgress | null;
  readonly checkingUpdates?: boolean;
  readonly updateError?: string | null;
  readonly sessionActive?: boolean;
  readonly onCheckForUpdates?: () => void;
  readonly onDownloadUpdate?: (url: string) => void;
  readonly onDownloadAndInstall?: () => void;
  readonly onRestartToUpdate?: () => void;
}

interface NavItem {
  readonly id: NavView;
  readonly label: string;
  readonly slot: '1' | '2' | '3' | '4';
}

const NAV_ITEMS: readonly NavItem[] = [
  { id: 'dashboard', label: 'Dashboard', slot: '1' },
  { id: 'console', label: 'Live Console', slot: '2' },
  { id: 'snapshots', label: 'Snapshots', slot: '3' },
  { id: 'settings', label: 'Settings', slot: '4' },
];

const SHORTCUT_TO_VIEW: Readonly<Record<string, NavView>> = {
  '1': 'dashboard',
  '2': 'console',
  '3': 'snapshots',
  '4': 'settings',
};

const XP_SEGMENT_COUNT = 18;
const XP_SEGMENTS: readonly number[] = Array.from({ length: XP_SEGMENT_COUNT }, (_, idx) => idx);

type XpBarVariant = 'idle' | 'hosting' | 'diamond' | 'amber' | 'rose';

function getXpBarState(variant: StatusVariant): {
  readonly xpVariant: XpBarVariant;
  readonly litSegments: number;
} {
  switch (variant) {
    case 'hosting':
      return { xpVariant: 'hosting', litSegments: 18 };
    case 'busy':
    case 'uploading':
    case 'friend':
      return { xpVariant: 'diamond', litSegments: 12 };
    case 'retry':
      return { xpVariant: 'amber', litSegments: 9 };
    case 'fenced':
    case 'error':
      return { xpVariant: 'rose', litSegments: 18 };
    case 'idle':
      return { xpVariant: 'idle', litSegments: 4 };
  }
}

function getProfileInitials(displayName: string): string {
  const trimmed = displayName.trim();
  if (trimmed.length === 0) {
    return 'WP';
  }
  const parts = trimmed.split(/\s+/);
  if (parts.length >= 2) {
    const first = parts[0]?.[0] ?? '';
    const second = parts[1]?.[0] ?? '';
    return `${first}${second}`.toUpperCase();
  }
  return trimmed.slice(0, 2).toUpperCase();
}

function isEditableEventTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const tagName = target.tagName;
  if (tagName === 'INPUT' || tagName === 'TEXTAREA' || tagName === 'SELECT') {
    return true;
  }
  if (target.isContentEditable || target.getAttribute('contenteditable') === 'true') {
    return true;
  }
  return target.closest('[contenteditable="true"]') !== null;
}

function GrassBlockIcon(): ReactElement {
  return (
    <svg width="20" height="20" viewBox="0 0 16 16" shapeRendering="crispEdges" aria-hidden="true">
      <rect x="1" y="1" width="14" height="14" fill="#5c3c24" />
      <rect x="1" y="1" width="14" height="5" fill="#17dd62" />
      <rect x="1" y="1" width="14" height="2" fill="#58f38f" />
      <rect x="2" y="6" width="3" height="2" fill="#17a34b" />
      <rect x="7" y="6" width="2" height="3" fill="#17a34b" />
      <rect x="11" y="6" width="3" height="2" fill="#17a34b" />
      <rect x="5" y="5" width="2" height="2" fill="#0c7834" />
      <rect x="9" y="5" width="2" height="2" fill="#0c7834" />
      <rect x="3" y="9" width="2" height="2" fill="#7a5133" />
      <rect x="9" y="10" width="3" height="2" fill="#472d1a" />
      <rect x="12" y="8" width="2" height="2" fill="#7a5133" />
      <rect x="4" y="12" width="3" height="2" fill="#472d1a" />
      <rect x="1" y="14" width="14" height="1" fill="#362112" />
    </svg>
  );
}

function PixelCaretIcon(): ReactElement {
  return (
    <svg
      width="10"
      height="10"
      viewBox="0 0 10 10"
      shapeRendering="crispEdges"
      fill="currentColor"
      aria-hidden="true"
    >
      <rect x="1" y="3" width="8" height="2" />
      <rect x="3" y="5" width="4" height="2" />
      <rect x="4" y="7" width="2" height="1" />
    </svg>
  );
}

function NavSlotIcon({ view }: { readonly view: NavView }): ReactElement {
  if (view === 'console') {
    return (
      <svg
        className="hotbar-slot-icon"
        viewBox="0 0 16 16"
        shapeRendering="crispEdges"
        fill="currentColor"
        aria-hidden="true"
      >
        <rect
          x="1"
          y="2"
          width="14"
          height="12"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
        />
        <rect x="4" y="5" width="2" height="2" />
        <rect x="6" y="7" width="2" height="2" />
        <rect x="4" y="9" width="2" height="2" />
        <rect x="9" y="9" width="4" height="2" />
      </svg>
    );
  }

  if (view === 'snapshots') {
    return (
      <svg
        className="hotbar-slot-icon"
        viewBox="0 0 16 16"
        shapeRendering="crispEdges"
        fill="currentColor"
        aria-hidden="true"
      >
        <rect
          x="2"
          y="3"
          width="12"
          height="10"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
        />
        <rect x="2" y="6" width="12" height="2" />
        <rect x="7" y="6" width="2" height="4" fill="#fcee4b" />
      </svg>
    );
  }

  if (view === 'settings') {
    return (
      <svg
        className="hotbar-slot-icon"
        viewBox="0 0 16 16"
        shapeRendering="crispEdges"
        fill="currentColor"
        aria-hidden="true"
      >
        <rect x="6" y="1" width="4" height="3" />
        <rect x="6" y="12" width="4" height="3" />
        <rect x="1" y="6" width="3" height="4" />
        <rect x="12" y="6" width="3" height="4" />
        <rect
          x="3"
          y="3"
          width="10"
          height="10"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
        />
        <rect x="6" y="6" width="4" height="4" />
      </svg>
    );
  }

  return (
    <svg
      className="hotbar-slot-icon"
      viewBox="0 0 16 16"
      shapeRendering="crispEdges"
      fill="currentColor"
      aria-hidden="true"
    >
      <rect x="2" y="2" width="5" height="5" />
      <rect x="9" y="2" width="5" height="5" />
      <rect x="2" y="9" width="5" height="5" />
      <rect x="9" y="9" width="5" height="5" />
    </svg>
  );
}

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
  updateProgress = null,
  checkingUpdates = false,
  updateError = null,
  sessionActive = false,
  onCheckForUpdates,
  onDownloadUpdate,
  onDownloadAndInstall,
  onRestartToUpdate,
}: SidebarProps): ReactElement {
  const [popoverOpen, setPopoverOpen] = useState(false);
  const utilityRef = useRef<HTMLDivElement | null>(null);
  const popoverId = useId();

  const hasWorlds = worlds.length > 0;
  const hasMatchingWorld =
    activeWorldId !== null && worlds.some((world) => world.worldId === activeWorldId);
  const selectedValue = hasMatchingWorld && activeWorldId !== null ? activeWorldId : '';

  const hasUpdateError = updateError !== null && updateError.length > 0;
  const utilityDotVariant = hasUpdateError
    ? 'rose'
    : updateInfo?.updateAvailable === true
      ? 'emerald'
      : checkingUpdates
        ? 'amber'
        : 'idle';

  const { xpVariant, litSegments } = getXpBarState(status.variant);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.metaKey || event.ctrlKey || event.altKey) {
        return;
      }
      if (isEditableEventTarget(event.target)) {
        return;
      }
      const nextView = SHORTCUT_TO_VIEW[event.key];
      if (!nextView) {
        return;
      }
      onSelectView(nextView);
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [onSelectView]);

  useEffect(() => {
    if (!popoverOpen) {
      return;
    }

    const handleEscape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        setPopoverOpen(false);
      }
    };

    const handlePointerDown = (event: MouseEvent): void => {
      if (
        utilityRef.current !== null &&
        event.target instanceof Node &&
        !utilityRef.current.contains(event.target)
      ) {
        setPopoverOpen(false);
      }
    };

    document.addEventListener('keydown', handleEscape);
    document.addEventListener('mousedown', handlePointerDown);

    return () => {
      document.removeEventListener('keydown', handleEscape);
      document.removeEventListener('mousedown', handlePointerDown);
    };
  }, [popoverOpen]);

  return (
    <>
      <header className="shell-topbar">
        <div className="shell-topbar-left">
          <div className="brand">
            <div className="brand-icon" aria-hidden="true">
              <GrassBlockIcon />
            </div>
            <span className="brand-name">WorldPass</span>
          </div>

          <span className="shell-topbar-divider" aria-hidden="true" />

          <div className="world-switcher">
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
            <span className="world-switcher-caret" aria-hidden="true">
              <PixelCaretIcon />
            </span>
          </div>
        </div>

        <div className="shell-topbar-right">
          <span
            className={`status-pill ${status.variant}`}
            data-status-variant={status.variant}
            role="status"
          >
            {status.label}
          </span>

          <div className="shell-utility" ref={utilityRef}>
            <button
              type="button"
              className="shell-utility-btn"
              aria-expanded={popoverOpen}
              aria-controls={popoverId}
              onClick={() => setPopoverOpen((prev) => !prev)}
            >
              <span
                className={`shell-utility-dot ${utilityDotVariant}`}
                data-dot-variant={utilityDotVariant}
                aria-hidden="true"
              />
              <span>{displayName}</span>
              <span className="shell-utility-sep" aria-hidden="true">
                &middot;
              </span>
              <span>Updates</span>
            </button>

            {popoverOpen && (
              <section
                id={popoverId}
                className="shell-utility-popover"
                aria-label="Local Profile and App Updates"
              >
                <div className="shell-popover-head">
                  <div className="shell-popover-avatar" aria-hidden="true">
                    {getProfileInitials(displayName)}
                  </div>
                  <div className="shell-popover-profile">
                    <span className="shell-popover-label">Local Profile</span>
                    <strong className="shell-popover-name">{displayName}</strong>
                  </div>
                </div>

                <div className="shell-popover-updates">
                  <span className="shell-popover-label">App Updates</span>
                  <button
                    type="button"
                    className="btn shell-popover-btn"
                    disabled={checkingUpdates}
                    onClick={() => onCheckForUpdates?.()}
                  >
                    {checkingUpdates ? 'Checking...' : 'Check for Updates'}
                  </button>

                  {updateInfo?.updateAvailable === true && (
                    <div className="shell-update-notice">
                      <span className="shell-update-badge">
                        {`Update available: v${updateInfo.latestVersion}`}
                      </span>
                      {updateInfo.canAutoInstall === true ? (
                        (() => {
                          if (
                            updateProgress?.stage === 'downloading' ||
                            updateProgress?.stage === 'verifying' ||
                            updateProgress?.stage === 'extracting'
                          ) {
                            const percent =
                              updateProgress.percent !== null
                                ? Math.max(0, Math.min(100, Math.round(updateProgress.percent)))
                                : updateProgress.stage === 'downloading'
                                  ? 0
                                  : 100;
                            const label =
                              updateProgress.stage === 'verifying'
                                ? 'Verifying checksum...'
                                : updateProgress.stage === 'extracting'
                                  ? 'Extracting update...'
                                  : `Downloading... ${percent}%`;

                            return (
                              <>
                                <span className="shell-update-status">{label}</span>
                                <div
                                  className="shell-update-progress"
                                  role="progressbar"
                                  aria-valuemin={0}
                                  aria-valuemax={100}
                                  aria-valuenow={percent}
                                  aria-label={label}
                                >
                                  <div
                                    className="shell-update-progress-fill"
                                    style={{ width: `${percent}%` }}
                                  />
                                </div>
                              </>
                            );
                          }

                          if (
                            updateProgress?.stage === 'ready' ||
                            updateProgress?.stage === 'installing'
                          ) {
                            return (
                              <button
                                type="button"
                                className="btn primary shell-popover-btn"
                                disabled={sessionActive || updateProgress.stage === 'installing'}
                                onClick={() => onRestartToUpdate?.()}
                              >
                                Restart to Update
                              </button>
                            );
                          }

                          return (
                            <button
                              type="button"
                              className="btn primary shell-popover-btn"
                              onClick={() => onDownloadAndInstall?.()}
                            >
                              Download &amp; Install
                            </button>
                          );
                        })()
                      ) : (
                        <button
                          type="button"
                          className="btn primary shell-popover-btn"
                          onClick={() =>
                            onDownloadUpdate?.(updateInfo.downloadUrl ?? updateInfo.releaseUrl)
                          }
                        >
                          Download Update
                        </button>
                      )}
                      {sessionActive && (
                        <span className="shell-update-reminder">
                          Stop &amp; Upload before installing.
                        </span>
                      )}
                    </div>
                  )}

                  {updateInfo !== null && !updateInfo.updateAvailable && (
                    <span className="shell-update-status">
                      {updateInfo.noReleaseFound === true
                        ? `No releases published yet (v${updateInfo.currentVersion})`
                        : `Up to date (v${updateInfo.currentVersion})`}
                    </span>
                  )}

                  {hasUpdateError && (
                    <span className="shell-update-error" role="alert">
                      {updateError}
                    </span>
                  )}
                </div>
              </section>
            )}
          </div>
        </div>
      </header>

      <div className="hotbar-dock">
        <div className="hotbar-shell">
          <div className={`xp-bar ${xpVariant}`} data-xp-variant={xpVariant} aria-hidden="true">
            {XP_SEGMENTS.map((segmentIndex) => (
              <span
                key={segmentIndex}
                className={segmentIndex < litSegments ? 'xp-seg lit' : 'xp-seg'}
              />
            ))}
          </div>

          <nav className="hotbar-nav" aria-label="Main navigation">
            {NAV_ITEMS.map((item) => {
              const isActive = activeView === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  className="hotbar-slot"
                  aria-current={isActive ? 'page' : undefined}
                  onClick={() => onSelectView(item.id)}
                >
                  <span className="hotbar-slot-index" aria-hidden="true">
                    {item.slot}
                  </span>
                  <NavSlotIcon view={item.id} />
                  <span className="hotbar-slot-label">{item.label}</span>
                </button>
              );
            })}
          </nav>
        </div>
      </div>
    </>
  );
}
