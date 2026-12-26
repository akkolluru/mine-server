import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ChangeEvent, ReactElement } from 'react';
import { BaselineFrame } from './baseline/BaselineFrame';
import type {
  CatalogGroup,
  CatalogItem,
  CatalogReviewMap,
  CatalogReviewRecord,
  CatalogReviewStatus,
  CatalogViewMode,
  CatalogViewportWidth,
} from './catalog-types';
import { ALL_CATALOG_ITEMS, CATALOG_GROUPS, findCatalogItemById } from './registry';

const REVIEWS_STORAGE_KEY = 'worldpass.catalog.reviews.v1';
const BASELINES_STORAGE_KEY = 'worldpass.catalog.baselines.v1';
const TOAST_DURATION_MS = 3200;

type StatusFilterValue = 'all' | CatalogReviewStatus;

interface ToastState {
  readonly id: number;
  readonly message: string;
}

const VIEW_MODE_OPTIONS: readonly { readonly value: CatalogViewMode; readonly label: string }[] = [
  { value: 'live', label: 'Live' },
  { value: 'split', label: 'Split (Before vs Live)' },
  { value: 'baseline', label: 'Baseline (Before)' },
];

const VIEWPORT_OPTIONS: readonly {
  readonly value: CatalogViewportWidth;
  readonly label: string;
}[] = [
  { value: 'full', label: 'Full' },
  { value: '1280', label: '1280px' },
  { value: '960', label: '960px' },
  { value: '760', label: '760px' },
];

const STATUS_FILTER_OPTIONS: readonly {
  readonly value: StatusFilterValue;
  readonly label: string;
}[] = [
  { value: 'all', label: 'All' },
  { value: 'not_started', label: 'Not Started' },
  { value: 'in_progress', label: 'In Progress' },
  { value: 'approved', label: 'Approved' },
];

const REVIEW_STATUS_LABELS: Readonly<Record<CatalogReviewStatus, string>> = {
  not_started: 'Not Started',
  in_progress: 'In Progress',
  approved: 'Approved',
};

function isReviewStatus(value: unknown): value is CatalogReviewStatus {
  return value === 'not_started' || value === 'in_progress' || value === 'approved';
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function loadReviews(): CatalogReviewMap {
  try {
    const raw = window.localStorage.getItem(REVIEWS_STORAGE_KEY);
    if (raw === null) {
      return {};
    }
    const parsed: unknown = JSON.parse(raw);
    if (!isPlainRecord(parsed)) {
      return {};
    }
    const result: Record<string, CatalogReviewRecord> = {};
    for (const [key, entry] of Object.entries(parsed)) {
      if (!isPlainRecord(entry)) {
        continue;
      }
      const { status, note, updatedAt } = entry;
      if (isReviewStatus(status) && typeof note === 'string' && typeof updatedAt === 'string') {
        result[key] = { status, note, updatedAt };
      }
    }
    return result;
  } catch {
    return {};
  }
}

function saveReviews(reviews: CatalogReviewMap): void {
  try {
    window.localStorage.setItem(REVIEWS_STORAGE_KEY, JSON.stringify(reviews));
  } catch {
    // Ignore storage quota or private browsing errors.
  }
}

function loadBaselines(): Readonly<Record<string, string>> {
  try {
    const raw = window.localStorage.getItem(BASELINES_STORAGE_KEY);
    if (raw === null) {
      return {};
    }
    const parsed: unknown = JSON.parse(raw);
    if (!isPlainRecord(parsed)) {
      return {};
    }
    const result: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === 'string') {
        result[key] = value;
      }
    }
    return result;
  } catch {
    return {};
  }
}

function saveBaselines(baselines: Readonly<Record<string, string>>): void {
  try {
    window.localStorage.setItem(BASELINES_STORAGE_KEY, JSON.stringify(baselines));
  } catch {
    // Ignore storage quota errors; in-memory state still retains the snapshot.
  }
}

function makeBaselineKey(itemId: string, presetId: string): string {
  return `${itemId}::${presetId}`;
}

function getDefaultPresetId(item: CatalogItem): string {
  const presets = item.presets;
  if (presets === undefined || presets.length === 0) {
    return 'default';
  }
  if (
    item.defaultPresetId !== undefined &&
    presets.some((preset) => preset.id === item.defaultPresetId)
  ) {
    return item.defaultPresetId;
  }
  return presets[0]?.id ?? 'default';
}

function readItemIdFromHash(): string | undefined {
  const rawHash = window.location.hash.replace(/^#/, '');
  if (rawHash.length === 0) {
    return undefined;
  }
  try {
    const decoded = decodeURIComponent(rawHash);
    return findCatalogItemById(decoded)?.id;
  } catch {
    return undefined;
  }
}

function getInitialSelectedItemId(): string {
  return readItemIdFromHash() ?? ALL_CATALOG_ITEMS[0]?.id ?? '';
}

function findGroupForItem(itemId: string): CatalogGroup | undefined {
  return CATALOG_GROUPS.find((group) => group.items.some((item) => item.id === itemId));
}

function getViewportMaxWidth(viewportWidth: CatalogViewportWidth): string {
  switch (viewportWidth) {
    case 'full':
      return '100%';
    case '1280':
      return '1280px';
    case '960':
      return '960px';
    case '760':
      return '760px';
  }
}

function formatReviewNotesMarkdown(reviews: CatalogReviewMap): string | null {
  const sections: string[] = [];
  let reviewedItemCount = 0;
  let approvedCount = 0;

  for (const item of ALL_CATALOG_ITEMS) {
    if (reviews[item.id]?.status === 'approved') {
      approvedCount += 1;
    }
  }

  for (const group of CATALOG_GROUPS) {
    const groupLines: string[] = [];
    for (const item of group.items) {
      const record = reviews[item.id];
      if (record === undefined) {
        continue;
      }
      const trimmedNote = record.note.trim();
      if (record.status === 'not_started' && trimmedNote.length === 0) {
        continue;
      }
      reviewedItemCount += 1;
      const statusLabel = REVIEW_STATUS_LABELS[record.status];
      groupLines.push(
        `- **${item.title}** (\`${item.id}\` · \`${item.sourceFile}\`) — **${statusLabel}**`,
      );
      if (trimmedNote.length > 0) {
        groupLines.push(`  - Note: ${trimmedNote}`);
      }
    }
    if (groupLines.length > 0) {
      sections.push(`## ${group.title}\n${groupLines.join('\n')}`);
    }
  }

  if (reviewedItemCount === 0) {
    return null;
  }

  return `# WorldPass UI Catalog Review Notes (${approvedCount}/${ALL_CATALOG_ITEMS.length} Approved)\n\n${sections.join('\n\n')}`;
}

export function CatalogApp(): ReactElement {
  const [selectedItemId, setSelectedItemId] = useState<string>(getInitialSelectedItemId);
  const [presetByItem, setPresetByItem] = useState<Readonly<Record<string, string>>>({});
  const [viewMode, setViewMode] = useState<CatalogViewMode>('live');
  const [viewportWidth, setViewportWidth] = useState<CatalogViewportWidth>('full');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<StatusFilterValue>('all');
  const [collapsedGroups, setCollapsedGroups] = useState<Readonly<Record<string, boolean>>>({});
  const [reviews, setReviews] = useState<CatalogReviewMap>(loadReviews);
  const [baselines, setBaselines] = useState<Readonly<Record<string, string>>>(loadBaselines);
  const [toast, setToast] = useState<ToastState | null>(null);

  const liveContainerRef = useRef<HTMLDivElement | null>(null);

  const selectedItem = useMemo<CatalogItem | undefined>(
    () => findCatalogItemById(selectedItemId) ?? ALL_CATALOG_ITEMS[0],
    [selectedItemId],
  );

  const selectedGroup = useMemo<CatalogGroup | undefined>(
    () => (selectedItem !== undefined ? findGroupForItem(selectedItem.id) : undefined),
    [selectedItem],
  );

  const activePresetId = useMemo<string>(() => {
    if (selectedItem === undefined) {
      return 'default';
    }
    const storedPreset = presetByItem[selectedItem.id];
    if (
      storedPreset !== undefined &&
      selectedItem.presets?.some((preset) => preset.id === storedPreset)
    ) {
      return storedPreset;
    }
    return getDefaultPresetId(selectedItem);
  }, [presetByItem, selectedItem]);

  const baselineKey =
    selectedItem !== undefined ? makeBaselineKey(selectedItem.id, activePresetId) : '';
  const baselineHtml = baselineKey.length > 0 ? baselines[baselineKey] : undefined;

  const notify = useCallback((message: string): void => {
    setToast({ id: Date.now(), message });
  }, []);

  useEffect(() => {
    if (toast === null) {
      return;
    }
    const timerId = window.setTimeout(() => {
      setToast(null);
    }, TOAST_DURATION_MS);
    return () => {
      window.clearTimeout(timerId);
    };
  }, [toast]);

  useEffect(() => {
    const handleHashChange = (): void => {
      const nextId = readItemIdFromHash();
      if (nextId !== undefined) {
        setSelectedItemId(nextId);
      }
    };
    window.addEventListener('hashchange', handleHashChange);
    return () => {
      window.removeEventListener('hashchange', handleHashChange);
    };
  }, []);

  useEffect(() => {
    if (baselineKey.length === 0 || baselineHtml !== undefined) {
      return;
    }
    const frameId = window.requestAnimationFrame(() => {
      const container = liveContainerRef.current;
      if (container === null) {
        return;
      }
      const capturedHtml = container.innerHTML;
      if (capturedHtml.trim().length === 0) {
        return;
      }
      setBaselines((prev) => {
        if (prev[baselineKey] !== undefined) {
          return prev;
        }
        const next: Readonly<Record<string, string>> = { ...prev, [baselineKey]: capturedHtml };
        saveBaselines(next);
        return next;
      });
    });
    return () => {
      window.cancelAnimationFrame(frameId);
    };
  }, [baselineKey, baselineHtml]);

  const approvedCount = useMemo<number>(() => {
    let count = 0;
    for (const item of ALL_CATALOG_ITEMS) {
      if (reviews[item.id]?.status === 'approved') {
        count += 1;
      }
    }
    return count;
  }, [reviews]);

  const totalItems = ALL_CATALOG_ITEMS.length;
  const progressPercent = totalItems > 0 ? Math.round((approvedCount / totalItems) * 100) : 0;

  const filteredGroups = useMemo<readonly CatalogGroup[]>(() => {
    const normalizedQuery = searchQuery.trim().toLowerCase();
    return CATALOG_GROUPS.map((group) => {
      const matchingItems = group.items.filter((item) => {
        const itemStatus: CatalogReviewStatus = reviews[item.id]?.status ?? 'not_started';
        if (statusFilter !== 'all' && itemStatus !== statusFilter) {
          return false;
        }
        if (normalizedQuery.length === 0) {
          return true;
        }
        const haystack =
          `${item.title} ${item.description} ${item.sourceFile} ${item.kind} ${group.title}`.toLowerCase();
        return haystack.includes(normalizedQuery);
      });
      return {
        ...group,
        items: matchingItems,
      };
    }).filter((group) => group.items.length > 0);
  }, [reviews, searchQuery, statusFilter]);

  const handleSelectItem = (itemId: string): void => {
    setSelectedItemId(itemId);
    const nextHash = `#${encodeURIComponent(itemId)}`;
    if (window.location.hash !== nextHash) {
      window.history.replaceState(null, '', nextHash);
    }
  };

  const handleToggleGroup = (groupId: string): void => {
    setCollapsedGroups((prev) => ({
      ...prev,
      [groupId]: !(prev[groupId] ?? false),
    }));
  };

  const handleSelectPreset = (presetId: string): void => {
    if (selectedItem === undefined) {
      return;
    }
    setPresetByItem((prev) => ({
      ...prev,
      [selectedItem.id]: presetId,
    }));
  };

  const updateCurrentReview = (patch: {
    readonly status?: CatalogReviewStatus;
    readonly note?: string;
  }): void => {
    if (selectedItem === undefined) {
      return;
    }
    const itemId = selectedItem.id;
    setReviews((prev) => {
      const existing = prev[itemId];
      const nextRecord: CatalogReviewRecord = {
        status: patch.status ?? existing?.status ?? 'not_started',
        note: patch.note ?? existing?.note ?? '',
        updatedAt: new Date().toISOString(),
      };
      const next: CatalogReviewMap = {
        ...prev,
        [itemId]: nextRecord,
      };
      saveReviews(next);
      return next;
    });
  };

  const handleStatusChange = (event: ChangeEvent<HTMLSelectElement>): void => {
    const value = event.target.value;
    if (isReviewStatus(value)) {
      updateCurrentReview({ status: value });
    }
  };

  const handleNoteChange = (event: ChangeEvent<HTMLInputElement>): void => {
    updateCurrentReview({ note: event.target.value });
  };

  const handleResnapshotBaseline = (): void => {
    if (baselineKey.length === 0) {
      return;
    }
    const container = liveContainerRef.current;
    if (container === null) {
      notify('Switch to Live or Split view to re-snapshot the baseline.');
      return;
    }
    const capturedHtml = container.innerHTML;
    setBaselines((prev) => {
      const next: Readonly<Record<string, string>> = { ...prev, [baselineKey]: capturedHtml };
      saveBaselines(next);
      return next;
    });
    notify('Updated baseline snapshot');
  };

  const handleCopyReviewNotes = (): void => {
    const markdown = formatReviewNotesMarkdown(reviews);
    if (markdown === null) {
      notify('No review notes or status updates to copy yet.');
      return;
    }
    if (typeof navigator.clipboard?.writeText !== 'function') {
      notify('Clipboard API is unavailable in this browser context.');
      return;
    }
    void navigator.clipboard
      .writeText(markdown)
      .then(() => {
        notify('Copied review notes to clipboard');
      })
      .catch(() => {
        notify('Failed to copy review notes to clipboard');
      });
  };

  const handleClearFilters = (): void => {
    setSearchQuery('');
    setStatusFilter('all');
  };

  if (selectedItem === undefined) {
    return (
      <div className="wp-cat-empty-app">
        <h1>WorldPass UI Catalog</h1>
        <p>No catalog items are registered.</p>
      </div>
    );
  }

  const currentReview = reviews[selectedItem.id];
  const currentStatus: CatalogReviewStatus = currentReview?.status ?? 'not_started';
  const currentNote = currentReview?.note ?? '';
  const presets = selectedItem.presets ?? [];
  const activePreset = presets.find((preset) => preset.id === activePresetId);
  const viewportMaxWidth = getViewportMaxWidth(viewportWidth);
  const canvasNoPadding = selectedItem.canvasPadding === 'none';
  const needsOffscreenCapture = viewMode === 'baseline' && baselineHtml === undefined;
  const canResnapshot = viewMode !== 'baseline' || needsOffscreenCapture;

  const renderedLivePreview = (
    <div key={baselineKey} className="wp-cat-live-mount">
      {selectedItem.render({ presetId: activePresetId, notify })}
    </div>
  );

  return (
    <div className="wp-cat-shell">
      <aside className="wp-cat-sidebar" aria-label="Catalog navigation">
        <div className="wp-cat-brand">
          <div className="wp-cat-brand-row">
            <h1 className="wp-cat-brand-title">WorldPass UI Catalog</h1>
            <span className="wp-cat-progress-pill">
              {approvedCount} / {totalItems} Approved
            </span>
          </div>
          <div
            className="wp-cat-progress-track"
            role="progressbar"
            aria-label="Catalog approval progress"
            aria-valuenow={approvedCount}
            aria-valuemin={0}
            aria-valuemax={totalItems}
          >
            <div className="wp-cat-progress-fill" style={{ width: `${progressPercent}%` }} />
          </div>
        </div>

        <div className="wp-cat-filters">
          <label className="wp-cat-sr-only" htmlFor="wp-cat-search">
            Search catalog items
          </label>
          <input
            id="wp-cat-search"
            type="search"
            className="wp-cat-search-input"
            placeholder="Filter by name, file, or kind..."
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
          />
          <div className="wp-cat-status-filters" role="group" aria-label="Filter by review status">
            {STATUS_FILTER_OPTIONS.map((option) => (
              <button
                key={option.value}
                type="button"
                className={
                  statusFilter === option.value
                    ? 'wp-cat-filter-pill wp-cat-filter-pill--active'
                    : 'wp-cat-filter-pill'
                }
                aria-pressed={statusFilter === option.value}
                onClick={() => setStatusFilter(option.value)}
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>

        <nav className="wp-cat-nav" aria-label="Catalog sections">
          {filteredGroups.length === 0 ? (
            <div className="wp-cat-nav-empty">
              <p>No catalog items match your current filter.</p>
              <button
                type="button"
                className="wp-cat-btn wp-cat-btn--subtle"
                onClick={handleClearFilters}
              >
                Clear filters
              </button>
            </div>
          ) : (
            filteredGroups.map((group) => {
              const isCollapsed = collapsedGroups[group.id] ?? false;
              return (
                <div key={group.id} className="wp-cat-group">
                  <button
                    type="button"
                    className="wp-cat-group-toggle"
                    aria-expanded={!isCollapsed}
                    onClick={() => handleToggleGroup(group.id)}
                  >
                    <span
                      className={
                        isCollapsed ? 'wp-cat-chevron wp-cat-chevron--collapsed' : 'wp-cat-chevron'
                      }
                      aria-hidden="true"
                    >
                      ▾
                    </span>
                    <span className="wp-cat-group-title">{group.title}</span>
                    <span className="wp-cat-group-count">{group.items.length}</span>
                  </button>
                  {!isCollapsed && (
                    <ul className="wp-cat-item-list">
                      {group.items.map((item) => {
                        const isSelected = item.id === selectedItem.id;
                        const itemStatus: CatalogReviewStatus =
                          reviews[item.id]?.status ?? 'not_started';
                        return (
                          <li key={item.id}>
                            <button
                              type="button"
                              className={
                                isSelected
                                  ? 'wp-cat-item-btn wp-cat-item-btn--active'
                                  : 'wp-cat-item-btn'
                              }
                              aria-current={isSelected ? 'page' : undefined}
                              onClick={() => handleSelectItem(item.id)}
                            >
                              <span
                                className={`wp-cat-status-dot wp-cat-status-dot--${itemStatus}`}
                                title={REVIEW_STATUS_LABELS[itemStatus]}
                                aria-hidden="true"
                              />
                              <span className="wp-cat-item-title">{item.title}</span>
                              <span className={`wp-cat-kind-badge wp-cat-kind-badge--${item.kind}`}>
                                {item.kind}
                              </span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              );
            })
          )}
        </nav>

        <div className="wp-cat-sidebar-footer">
          <button
            type="button"
            className="wp-cat-btn wp-cat-btn--primary wp-cat-btn--full"
            onClick={handleCopyReviewNotes}
          >
            Copy Review Notes
          </button>
        </div>
      </aside>

      <main className="wp-cat-main">
        <header className="wp-cat-toolbar">
          <div className="wp-cat-toolbar-top">
            <div className="wp-cat-toolbar-info">
              <div className="wp-cat-breadcrumb-row">
                <span className="wp-cat-breadcrumb">
                  <span className="wp-cat-breadcrumb-group">
                    {selectedGroup?.title ?? 'Catalog'}
                  </span>
                  <span className="wp-cat-breadcrumb-sep" aria-hidden="true">
                    /
                  </span>
                  <span className="wp-cat-breadcrumb-item">{selectedItem.title}</span>
                </span>
                <code className="wp-cat-source-badge">{selectedItem.sourceFile}</code>
              </div>
              <p className="wp-cat-item-desc">{selectedItem.description}</p>
            </div>

            <div className="wp-cat-toolbar-controls">
              <div className="wp-cat-segmented" role="group" aria-label="View mode">
                {VIEW_MODE_OPTIONS.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    className={
                      viewMode === option.value
                        ? 'wp-cat-seg-btn wp-cat-seg-btn--active'
                        : 'wp-cat-seg-btn'
                    }
                    aria-pressed={viewMode === option.value}
                    onClick={() => setViewMode(option.value)}
                  >
                    {option.label}
                  </button>
                ))}
              </div>

              <div className="wp-cat-segmented" role="group" aria-label="Viewport width">
                {VIEWPORT_OPTIONS.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    className={
                      viewportWidth === option.value
                        ? 'wp-cat-seg-btn wp-cat-seg-btn--active'
                        : 'wp-cat-seg-btn'
                    }
                    aria-pressed={viewportWidth === option.value}
                    onClick={() => setViewportWidth(option.value)}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {presets.length > 0 && (
            <div className="wp-cat-presets-bar">
              <span className="wp-cat-bar-label">State Preset</span>
              <div className="wp-cat-preset-pills" role="group" aria-label="State presets">
                {presets.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    className={
                      activePresetId === preset.id
                        ? 'wp-cat-preset-pill wp-cat-preset-pill--active'
                        : 'wp-cat-preset-pill'
                    }
                    aria-pressed={activePresetId === preset.id}
                    title={preset.description}
                    onClick={() => handleSelectPreset(preset.id)}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
              {activePreset?.description !== undefined && (
                <span className="wp-cat-preset-hint">{activePreset.description}</span>
              )}
            </div>
          )}

          <div className="wp-cat-review-bar">
            <div className="wp-cat-field">
              <label htmlFor="wp-cat-review-status" className="wp-cat-bar-label">
                Status
              </label>
              <select
                id="wp-cat-review-status"
                className="wp-cat-select"
                value={currentStatus}
                onChange={handleStatusChange}
              >
                <option value="not_started">Not Started</option>
                <option value="in_progress">In Progress</option>
                <option value="approved">Approved</option>
              </select>
            </div>

            <div className="wp-cat-field wp-cat-field--grow">
              <label htmlFor="wp-cat-review-note" className="wp-cat-bar-label">
                Review Note
              </label>
              <input
                id="wp-cat-review-note"
                type="text"
                className="wp-cat-note-input"
                placeholder="Add design feedback, spacing tweaks, or follow-ups..."
                value={currentNote}
                onChange={handleNoteChange}
              />
            </div>

            <button
              type="button"
              className="wp-cat-btn wp-cat-btn--subtle"
              disabled={!canResnapshot}
              title={
                canResnapshot
                  ? 'Replace the stored baseline HTML snapshot with the current live DOM'
                  : 'Switch to Live or Split view to re-snapshot the baseline'
              }
              onClick={handleResnapshotBaseline}
            >
              Re-snapshot Baseline
            </button>
          </div>
        </header>

        <section className="wp-cat-stage" aria-label="Preview stage">
          <div className="wp-cat-viewport-frame" style={{ maxWidth: viewportMaxWidth }}>
            {viewMode === 'live' && (
              <div className="wp-cat-pane">
                <div className="wp-cat-pane-header">
                  <span className="wp-cat-pane-title wp-cat-pane-title--live">LIVE (WORKING)</span>
                  <span className="wp-cat-pane-meta">
                    {viewportWidth === 'full' ? 'Full width' : `${viewportWidth}px`}
                    {presets.length > 0 ? ` · ${activePreset?.label ?? activePresetId}` : ''}
                  </span>
                </div>
                <div
                  ref={liveContainerRef}
                  className={
                    canvasNoPadding
                      ? 'wp-cat-pane-body wp-cat-pane-body--flush'
                      : 'wp-cat-pane-body'
                  }
                >
                  {renderedLivePreview}
                </div>
              </div>
            )}

            {viewMode === 'baseline' && (
              <>
                <div className="wp-cat-pane">
                  <div className="wp-cat-pane-header">
                    <span className="wp-cat-pane-title wp-cat-pane-title--baseline">
                      BASELINE (BEFORE)
                    </span>
                    <span className="wp-cat-pane-meta">
                      {baselineHtml !== undefined ? 'Frozen baseline CSS' : 'Capturing baseline…'}
                    </span>
                  </div>
                  <div className="wp-cat-pane-body wp-cat-pane-body--frame">
                    <BaselineFrame
                      html={baselineHtml ?? ''}
                      title={`${selectedItem.title} — Baseline`}
                    />
                  </div>
                </div>
                {needsOffscreenCapture && (
                  <div
                    ref={liveContainerRef}
                    className="wp-cat-offscreen-capture"
                    aria-hidden="true"
                  >
                    {renderedLivePreview}
                  </div>
                )}
              </>
            )}

            {viewMode === 'split' && (
              <div className="wp-cat-split-grid">
                <div className="wp-cat-pane">
                  <div className="wp-cat-pane-header">
                    <span className="wp-cat-pane-title wp-cat-pane-title--baseline">
                      BASELINE (BEFORE)
                    </span>
                    <span className="wp-cat-pane-meta">
                      {baselineHtml !== undefined ? 'Frozen baseline CSS' : 'Capturing…'}
                    </span>
                  </div>
                  <div className="wp-cat-pane-body wp-cat-pane-body--frame">
                    <BaselineFrame
                      html={baselineHtml ?? ''}
                      title={`${selectedItem.title} — Baseline`}
                    />
                  </div>
                </div>

                <div className="wp-cat-pane">
                  <div className="wp-cat-pane-header">
                    <span className="wp-cat-pane-title wp-cat-pane-title--live">
                      LIVE (WORKING)
                    </span>
                    <span className="wp-cat-pane-meta">
                      {presets.length > 0 ? (activePreset?.label ?? activePresetId) : 'Interactive'}
                    </span>
                  </div>
                  <div
                    ref={liveContainerRef}
                    className={
                      canvasNoPadding
                        ? 'wp-cat-pane-body wp-cat-pane-body--flush'
                        : 'wp-cat-pane-body'
                    }
                  >
                    {renderedLivePreview}
                  </div>
                </div>
              </div>
            )}
          </div>
        </section>
      </main>

      <div className="wp-cat-toast-region" role="status" aria-live="polite" aria-atomic="true">
        {toast !== null && (
          <div key={toast.id} className="wp-cat-toast">
            {toast.message}
          </div>
        )}
      </div>
    </div>
  );
}
