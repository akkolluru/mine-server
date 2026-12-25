/**
 * Frozen baseline CSS snapshot captured from the live WorldPass stylesheets.
 * Stored as a literal string so future edits to live CSS files never alter baseline previews.
 */
export const BASELINE_CAPTURED_AT = '2026-12-25';

export const BASELINE_CSS_TEXT: string = `
/* ==========================================================================
 * 1. src/renderer/src/styles/tokens.css
 * ========================================================================== */

:root {
  color-scheme: dark;
  --bg: #0a0d12;
  --window: #0f131b;
  --sidebar: #0c1017;
  --card: #151b26;
  --card-2: #1b2332;
  --border: #253045;
  --text: #eef2f9;
  --muted: #93a1b8;
  --emerald: #34d399;
  --emerald-dim: rgba(52, 211, 153, 0.14);
  --sky: #38bdf8;
  --sky-dim: rgba(56, 189, 248, 0.14);
  --amber: #fbbf24;
  --amber-dim: rgba(251, 191, 36, 0.15);
  --rose: #fb7185;
  --rose-dim: rgba(251, 113, 133, 0.15);
  --font: -apple-system, BlinkMacSystemFont, 'Segoe UI', Inter, Roboto, sans-serif;
  --mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  scrollbar-color: #313f59 #0c1017;
  accent-color: #34d399;
}

@supports not (scrollbar-color: auto) {
  *::-webkit-scrollbar {
    width: 10px;
    height: 10px;
  }

  *::-webkit-scrollbar-track {
    background: #0c1017;
  }

  *::-webkit-scrollbar-thumb {
    background: #313f59;
    border-radius: 6px;
  }
}

* {
  box-sizing: border-box;
}

body {
  margin: 0;
  min-height: 100vh;
  background:
    radial-gradient(900px 420px at 18% -5%, rgba(52, 211, 153, 0.11), transparent 60%),
    radial-gradient(900px 420px at 88% 0%, rgba(56, 189, 248, 0.09), transparent 60%), var(--bg);
  color: var(--text);
  font-family: var(--font);
  -webkit-font-smoothing: antialiased;
}

:focus-visible {
  outline: 2px solid var(--emerald);
  outline-offset: 2px;
}

.card {
  background: var(--card);
  border: 1px solid var(--border);
  border-radius: 14px;
  padding: 18px;
}

.card.warn {
  border-color: rgba(251, 191, 36, 0.45);
  background: rgba(54, 41, 14, 0.35);
}

.card.danger {
  border-color: rgba(251, 113, 133, 0.45);
  background: rgba(56, 20, 30, 0.35);
}

.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 10px 16px;
  border-radius: 10px;
  border: 1px solid var(--border);
  background: var(--card-2);
  color: var(--text);
  font: 600 13.5px / 1 var(--font);
  cursor: pointer;
  transition:
    background-color 140ms ease,
    border-color 140ms ease;
}

.btn:hover:not(:disabled) {
  background: #242f42;
}

.btn.primary {
  background: var(--emerald);
  border-color: var(--emerald);
  color: #052219;
  font-weight: 700;
}

.btn.primary:hover:not(:disabled) {
  background: #4be4ab;
}

.btn.danger {
  background: var(--rose);
  border-color: var(--rose);
  color: #2a0710;
  font-weight: 700;
}

.btn.danger:hover:not(:disabled) {
  background: #fc8da0;
}

.btn.amber {
  background: var(--amber);
  border-color: var(--amber);
  color: #261a04;
  font-weight: 700;
}

.btn.amber:hover:not(:disabled) {
  background: #fcd056;
}

.btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.status-pill {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font: 700 12px / 1 var(--mono);
  padding: 6px 12px;
  border-radius: 999px;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  white-space: nowrap;
}

.status-pill.idle {
  background: rgba(148, 163, 184, 0.14);
  color: #cbd5e1;
}

.status-pill.hosting {
  background: var(--emerald-dim);
  color: var(--emerald);
}

.status-pill.friend {
  background: var(--sky-dim);
  color: var(--sky);
}

.status-pill.uploading {
  background: var(--sky-dim);
  color: var(--sky);
}

.status-pill.busy {
  background: var(--sky-dim);
  color: var(--sky);
}

.status-pill.retry {
  background: var(--amber-dim);
  color: var(--amber);
}

.status-pill.fenced {
  background: var(--rose-dim);
  color: var(--rose);
}

.status-pill.error {
  background: var(--rose-dim);
  color: var(--rose);
}

.input {
  width: 100%;
  background: #0b0f17;
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 10px 12px;
  color: var(--text);
  font: 13px var(--mono);
}

.input:focus {
  border-color: var(--emerald);
}

.input:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.page-head {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  justify-content: space-between;
  gap: 12px;
}

.page-head h1 {
  margin: 0;
  font-size: 24px;
  letter-spacing: -0.02em;
}

.page-head p {
  margin: 4px 0 0;
  color: var(--muted);
  font-size: 13.5px;
}

.toast {
  position: fixed;
  bottom: 20px;
  right: 20px;
  z-index: 50;
  background: #14261f;
  border: 1px solid rgba(52, 211, 153, 0.5);
  color: #b8f5da;
  padding: 10px 14px;
  border-radius: 10px;
  font: 600 13px / 1.3 var(--font);
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
}

/* ==========================================================================
 * 2. src/renderer/src/styles/layout.css
 * ========================================================================== */

.app-shell {
  display: grid;
  grid-template-columns: 248px 1fr;
  min-height: 100vh;
  background: var(--window);
}

.sidebar {
  background: var(--sidebar);
  border-right: 1px solid var(--border);
  padding: 16px 12px;
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.brand {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 0 8px;
  font-weight: 800;
  font-size: 16px;
  letter-spacing: -0.02em;
  color: var(--text);
}

.brand-icon {
  width: 28px;
  height: 28px;
  border-radius: 8px;
  display: grid;
  place-items: center;
  background: linear-gradient(135deg, #10b981, #0ea5e9);
  color: #05161a;
  font-weight: 900;
  flex-shrink: 0;
}

.side-section-label {
  display: block;
  font: 700 10px / 1 var(--mono);
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: #6b7b96;
  padding: 0 10px;
  margin-bottom: 6px;
}

.world-switcher {
  display: grid;
  gap: 6px;
}

.world-switcher select {
  width: 100%;
  background: var(--card);
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 10px 12px;
  color: var(--text);
  font: 600 13px / 1.2 var(--font);
  cursor: pointer;
}

.world-switcher select:hover:not(:disabled) {
  background: var(--card-2);
}

.world-switcher select:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.side-nav {
  display: grid;
  gap: 4px;
}

.nav-btn {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 10px 12px;
  border-radius: 10px;
  border: 0;
  background: transparent;
  color: var(--muted);
  font: 600 13.5px / 1 var(--font);
  cursor: pointer;
  text-align: left;
  position: relative;
}

.nav-btn:hover {
  background: rgba(255, 255, 255, 0.04);
  color: var(--text);
}

.nav-btn[aria-current='page'] {
  background: var(--emerald-dim);
  color: var(--emerald);
}

.nav-btn[aria-current='page']::before {
  content: '';
  position: absolute;
  inset: 8px auto 8px 0;
  border-inline-start: 3px solid var(--emerald);
}

.sidebar-status {
  padding: 0 8px;
}

.sidebar-updates {
  margin-top: auto;
  display: grid;
  gap: 8px;
  padding: 12px;
  border-radius: 12px;
  background: var(--card);
  border: 1px solid var(--border);
}

.sidebar-updates .side-section-label {
  padding: 0;
  margin-bottom: 0;
}

.sidebar-update-btn {
  width: 100%;
  padding: 8px 12px;
  font-size: 12.5px;
}

.sidebar-update-notice {
  display: grid;
  gap: 6px;
}

.sidebar-update-badge {
  display: inline-flex;
  align-items: center;
  padding: 4px 8px;
  border-radius: 8px;
  background: var(--emerald-dim);
  color: var(--emerald);
  font: 700 11px / 1.3 var(--mono);
}

.sidebar-update-status {
  font-size: 12px;
  color: var(--muted);
  line-height: 1.35;
}

.sidebar-update-reminder {
  font-size: 11.5px;
  color: var(--amber);
  line-height: 1.35;
}

.sidebar-update-error {
  font-size: 11.5px;
  color: var(--rose);
  background: var(--rose-dim);
  border-radius: 8px;
  padding: 6px 8px;
  line-height: 1.35;
}

.side-footer {
  margin-top: 0;
  padding: 12px;
  border-radius: 12px;
  background: var(--card);
  border: 1px solid var(--border);
  font-size: 12px;
  color: var(--muted);
}

.side-footer strong {
  color: var(--text);
  display: block;
  margin-bottom: 4px;
}

.main-content {
  padding: 24px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 18px;
  min-width: 0;
}

@media (max-width: 820px) {
  .app-shell {
    grid-template-columns: 1fr;
  }

  .sidebar {
    border-right: 0;
    border-bottom: 1px solid var(--border);
  }
}

/* ==========================================================================
 * 3. src/renderer/src/components/modals/modals.css
 * ========================================================================== */

/* Safety Modal styles using WorldPass dark-theme design tokens */

.wp-modal-backdrop {
  position: fixed;
  inset: 0;
  z-index: 1000;
  display: grid;
  place-items: center;
  padding: 16px;
  background: rgba(5, 8, 13, 0.74);
  backdrop-filter: blur(4px);
  overflow: auto;
  overscroll-behavior: contain;
}

.wp-modal-dialog {
  width: min(540px, calc(100vw - 32px));
  max-height: calc(100vh - 32px);
  overflow-y: auto;
  overscroll-behavior: contain;
  background: var(--card, #141a25);
  color: var(--text, #eef2f9);
  border: 1px solid var(--border, #33435f);
  border-radius: 16px;
  padding: 22px;
  box-shadow: 0 28px 90px rgba(0, 0, 0, 0.72);
  font-family: var(
    --font,
    -apple-system,
    BlinkMacSystemFont,
    'Segoe UI',
    Inter,
    Roboto,
    sans-serif
  );
}

.wp-modal-dialog--warn {
  border-color: rgba(251, 191, 36, 0.5);
}

.wp-modal-dialog--danger {
  border-color: rgba(251, 113, 133, 0.55);
}

.wp-modal-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 10px;
}

.wp-modal-title {
  margin: 0;
  font-size: 19px;
  line-height: 1.25;
  letter-spacing: -0.01em;
  color: var(--text, #eef2f9);
}

.wp-modal-close {
  flex: none;
  width: 28px;
  height: 28px;
  border-radius: 8px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--muted, #93a1b8);
  font-size: 18px;
  line-height: 1;
  cursor: pointer;
  display: grid;
  place-items: center;
}

.wp-modal-close:hover {
  background: var(--card-2, #1b2332);
  color: var(--text, #eef2f9);
}

.wp-modal-close:focus-visible {
  outline: 2px solid var(--emerald, #34d399);
  outline-offset: 2px;
}

.wp-modal-description {
  margin: 0 0 16px;
  font-size: 13.5px;
  line-height: 1.55;
  color: var(--muted, #93a1b8);
}

.wp-modal-body {
  display: flex;
  flex-direction: column;
  gap: 14px;
  margin-bottom: 18px;
  font-size: 13.5px;
  line-height: 1.55;
  color: var(--muted, #93a1b8);
}

.wp-modal-body strong {
  color: var(--text, #eef2f9);
}

.wp-modal-body code {
  font-family: var(--mono, ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace);
  font-size: 12.5px;
  color: var(--text, #eef2f9);
  background: rgba(255, 255, 255, 0.06);
  padding: 2px 6px;
  border-radius: 6px;
}

.wp-modal-callout {
  border-radius: 12px;
  padding: 12px 14px;
  border: 1px solid var(--border, #253045);
  background: #0d121b;
  font-size: 13px;
}

.wp-modal-callout--warn {
  border-color: rgba(251, 191, 36, 0.45);
  background: rgba(54, 41, 14, 0.35);
  color: #fde68a;
}

.wp-modal-callout--danger {
  border-color: rgba(251, 113, 133, 0.45);
  background: rgba(56, 20, 30, 0.35);
  color: #fecdd3;
}

.wp-modal-callout--info {
  border-color: rgba(56, 189, 248, 0.4);
  background: rgba(14, 42, 58, 0.35);
  color: #bae6fd;
}

/* Conflict side-by-side columns */
.wp-conflict-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.wp-conflict-col {
  background: #101520;
  border: 1px solid var(--border, #253045);
  border-radius: 12px;
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.wp-conflict-col--cloud {
  border-color: rgba(52, 211, 153, 0.4);
}

.wp-conflict-col--local {
  border-color: rgba(251, 191, 36, 0.4);
}

.wp-conflict-col-title {
  font: 700 11px/1 var(--mono, ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace);
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--muted, #93a1b8);
}

.wp-conflict-dl {
  margin: 0;
  display: grid;
  gap: 6px;
}

.wp-conflict-row {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.wp-conflict-row dt {
  font-size: 11.5px;
  color: var(--muted, #93a1b8);
}

.wp-conflict-row dd {
  margin: 0;
  font: 600 12.5px/1.35
    var(--mono, ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace);
  color: var(--text, #eef2f9);
  word-break: break-word;
}

/* Drift file diff lists */
.wp-drift-section {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.wp-drift-heading {
  margin: 0;
  font: 700 11px/1.2 var(--mono, ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace);
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--muted, #93a1b8);
}

.wp-drift-list {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 160px;
  overflow-y: auto;
}

.wp-drift-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  border-radius: 8px;
  background: #0d121b;
  border: 1px solid var(--border, #253045);
  font: 600 12px/1.3 var(--mono, ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace);
  color: var(--text, #eef2f9);
}

.wp-drift-badge {
  font-size: 10px;
  font-weight: 700;
  text-transform: uppercase;
  padding: 2px 6px;
  border-radius: 999px;
}

.wp-drift-badge--added {
  background: var(--emerald-dim, rgba(52, 211, 153, 0.14));
  color: var(--emerald, #34d399);
}

.wp-drift-badge--removed {
  background: var(--rose-dim, rgba(251, 113, 133, 0.15));
  color: var(--rose, #fb7185);
}

.wp-drift-badge--changed {
  background: var(--amber-dim, rgba(251, 191, 36, 0.15));
  color: var(--amber, #fbbf24);
}

/* Confirmation checkbox */
.wp-modal-checkbox {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid var(--border, #253045);
  background: #101520;
  color: var(--text, #eef2f9);
  font-size: 13px;
  cursor: pointer;
}

.wp-modal-checkbox input[type='checkbox'] {
  margin-top: 2px;
  accent-color: var(--rose, #fb7185);
  width: 16px;
  height: 16px;
  cursor: pointer;
}

/* Footer actions */
.wp-modal-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 10px;
}

.wp-modal-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 10px 16px;
  border-radius: 10px;
  border: 1px solid var(--border, #253045);
  background: var(--card-2, #1b2332);
  color: var(--text, #eef2f9);
  font: 600 13.5px/1
    var(--font, -apple-system, BlinkMacSystemFont, 'Segoe UI', Inter, Roboto, sans-serif);
  cursor: pointer;
}

.wp-modal-btn:hover:not(:disabled) {
  background: #242f42;
}

.wp-modal-btn:focus-visible {
  outline: 2px solid var(--emerald, #34d399);
  outline-offset: 2px;
}

.wp-modal-btn--primary {
  background: var(--emerald, #34d399);
  border-color: var(--emerald, #34d399);
  color: #052219;
  font-weight: 700;
}

.wp-modal-btn--primary:hover:not(:disabled) {
  background: #4be4ab;
}

.wp-modal-btn--amber {
  background: var(--amber, #fbbf24);
  border-color: var(--amber, #fbbf24);
  color: #261a04;
  font-weight: 700;
}

.wp-modal-btn--amber:hover:not(:disabled) {
  background: #fcd34d;
}

.wp-modal-btn--danger {
  background: var(--rose, #fb7185);
  border-color: var(--rose, #fb7185);
  color: #2a0710;
  font-weight: 700;
}

.wp-modal-btn--danger:hover:not(:disabled) {
  background: #fda4af;
}

.wp-modal-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

@media (max-width: 560px) {
  .wp-conflict-grid {
    grid-template-columns: 1fr;
  }
}

/* ==========================================================================
 * 4. src/renderer/src/views/DashboardView.css
 * ========================================================================== */

.dashboard-view {
  display: flex;
  flex-direction: column;
  gap: 18px;
  color: var(--text, #eef2f9);
  font-family: var(
    --font,
    -apple-system,
    BlinkMacSystemFont,
    'Segoe UI',
    Inter,
    Roboto,
    sans-serif
  );
}

.dashboard-header {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  justify-content: space-between;
  gap: 12px;
}

.dashboard-header-actions {
  display: flex;
  align-items: center;
  gap: 10px;
}

.dashboard-title {
  margin: 0;
  font-size: 24px;
  font-weight: 700;
  letter-spacing: -0.02em;
  color: var(--text, #eef2f9);
}

.dashboard-subtitle {
  margin: 4px 0 0;
  font-size: 13.5px;
  color: var(--muted, #93a1b8);
}

/* Status Pills & Badges */
.dashboard-pill {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 6px 12px;
  border-radius: 999px;
  font-family: var(--mono, ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace);
  font-size: 11.5px;
  font-weight: 700;
  line-height: 1;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  white-space: nowrap;
}

.dashboard-pill--idle {
  background: rgba(148, 163, 184, 0.14);
  color: #cbd5e1;
}

.dashboard-pill--hosting {
  background: var(--emerald-dim, rgba(52, 211, 153, 0.14));
  color: var(--emerald, #34d399);
}

.dashboard-pill--friend {
  background: var(--sky-dim, rgba(56, 189, 248, 0.14));
  color: var(--sky, #38bdf8);
}

.dashboard-pill--uploading,
.dashboard-pill--busy {
  background: var(--sky-dim, rgba(56, 189, 248, 0.14));
  color: var(--sky, #38bdf8);
}

.dashboard-pill--retry,
.dashboard-pill--fenced {
  background: var(--amber-dim, rgba(251, 191, 36, 0.15));
  color: var(--amber, #fbbf24);
}

.dashboard-pill--error {
  background: var(--rose-dim, rgba(251, 113, 133, 0.15));
  color: var(--rose, #fb7185);
}

.dashboard-epoch-badge {
  display: inline-flex;
  align-items: center;
  padding: 4px 9px;
  border-radius: 8px;
  border: 1px solid var(--border, #253045);
  background: var(--card-2, #1b2332);
  color: var(--sky, #38bdf8);
  font-family: var(--mono, ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace);
  font-size: 11.5px;
  font-weight: 700;
  line-height: 1;
}

/* Error & Warning Banners */
.dashboard-banner {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 14px 16px;
  border-radius: 12px;
  border: 1px solid var(--border, #253045);
  font-size: 13px;
  line-height: 1.45;
}

.dashboard-banner--error {
  border-color: rgba(251, 113, 133, 0.45);
  background: rgba(56, 20, 30, 0.42);
  color: #ffd6de;
}

.dashboard-banner--warn {
  border-color: rgba(251, 191, 36, 0.45);
  background: rgba(54, 41, 14, 0.4);
  color: #fde68a;
}

.dashboard-banner-head {
  display: flex;
  align-items: center;
  gap: 8px;
  font-weight: 700;
}

.dashboard-banner-code {
  padding: 2px 7px;
  border-radius: 6px;
  background: rgba(0, 0, 0, 0.35);
  font-family: var(--mono, ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace);
  font-size: 11px;
  color: var(--rose, #fb7185);
}

/* Cards */
.dashboard-card {
  background: var(--card, #151b26);
  border: 1px solid var(--border, #253045);
  border-radius: 14px;
  padding: 18px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.dashboard-card--warn {
  border-color: rgba(251, 191, 36, 0.45);
  background: rgba(54, 41, 14, 0.32);
}

.dashboard-card--danger {
  border-color: rgba(251, 113, 133, 0.45);
  background: rgba(56, 20, 30, 0.32);
}

/* Hero Card */
.dashboard-hero-top {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}

.dashboard-hero-copy {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 240px;
  flex: 1;
}

.dashboard-hero-title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}

.dashboard-hero-title {
  margin: 0;
  font-size: 19px;
  font-weight: 700;
  color: var(--text, #eef2f9);
}

.dashboard-hero-desc {
  margin: 0;
  font-size: 13.5px;
  line-height: 1.5;
  color: var(--muted, #93a1b8);
}

.dashboard-hero-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}

/* Lock Metrics inside Hero */
.dashboard-lock-metrics {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
  gap: 12px;
}

.dashboard-metric {
  background: #101520;
  border: 1px solid var(--border, #253045);
  border-radius: 12px;
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.dashboard-metric-label {
  font-size: 11.5px;
  color: var(--muted, #93a1b8);
  text-transform: uppercase;
  letter-spacing: 0.05em;
  font-family: var(--mono, ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace);
  font-weight: 700;
}

.dashboard-metric-value {
  font-family: var(--mono, ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace);
  font-size: 16px;
  font-weight: 700;
  color: var(--text, #eef2f9);
}

.dashboard-metric-value--expired {
  color: var(--amber, #fbbf24);
}

/* Quick Summary Cards Grid */
.dashboard-summary-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(250px, 1fr));
  gap: 14px;
}

.dashboard-summary-card {
  background: var(--card, #151b26);
  border: 1px solid var(--border, #253045);
  border-radius: 14px;
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.dashboard-summary-card--warn {
  border-color: rgba(251, 191, 36, 0.45);
  background: rgba(54, 41, 14, 0.28);
}

.dashboard-summary-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.dashboard-summary-title {
  margin: 0;
  font-family: var(--mono, ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace);
  font-size: 11.5px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--muted, #93a1b8);
}

.dashboard-summary-main {
  font-family: var(--mono, ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace);
  font-size: 14.5px;
  font-weight: 700;
  color: var(--text, #eef2f9);
  word-break: break-word;
}

.dashboard-summary-main--address {
  color: var(--sky, #38bdf8);
}

.dashboard-summary-meta {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.45;
  color: var(--muted, #93a1b8);
}

.dashboard-address-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 12px;
  border-radius: 10px;
  background: #0d121b;
  border: 1px solid var(--border, #253045);
}

/* Buttons */
.dashboard-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 10px 16px;
  border-radius: 10px;
  border: 1px solid var(--border, #253045);
  background: var(--card-2, #1b2332);
  color: var(--text, #eef2f9);
  font-family: var(
    --font,
    -apple-system,
    BlinkMacSystemFont,
    'Segoe UI',
    Inter,
    Roboto,
    sans-serif
  );
  font-size: 13.5px;
  font-weight: 600;
  line-height: 1;
  cursor: pointer;
  transition:
    background-color 140ms ease,
    border-color 140ms ease,
    opacity 140ms ease;
}

.dashboard-btn:hover:not(:disabled) {
  background: #242f42;
}

.dashboard-btn:focus-visible {
  outline: 2px solid var(--emerald, #34d399);
  outline-offset: 2px;
}

.dashboard-btn:disabled {
  opacity: 0.48;
  cursor: not-allowed;
}

.dashboard-btn--primary {
  background: var(--emerald, #34d399);
  border-color: var(--emerald, #34d399);
  color: #052219;
  font-weight: 700;
}

.dashboard-btn--primary:hover:not(:disabled) {
  background: #4be4ab;
}

.dashboard-btn--danger {
  background: var(--rose, #fb7185);
  border-color: var(--rose, #fb7185);
  color: #2a0710;
  font-weight: 700;
}

.dashboard-btn--danger:hover:not(:disabled) {
  background: #fc8b9c;
}

.dashboard-btn--amber {
  background: var(--amber, #fbbf24);
  border-color: var(--amber, #fbbf24);
  color: #261a04;
  font-weight: 700;
}

.dashboard-btn--amber:hover:not(:disabled) {
  background: #fcd056;
}

.dashboard-btn--compact {
  padding: 7px 12px;
  font-size: 12.5px;
}

/* Tunnel status badges */
.dashboard-tunnel-badge {
  display: inline-flex;
  align-items: center;
  padding: 4px 8px;
  border-radius: 999px;
  font-family: var(--mono, ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace);
  font-size: 11px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.05em;
}

.dashboard-tunnel-badge--connected {
  background: var(--emerald-dim, rgba(52, 211, 153, 0.14));
  color: var(--emerald, #34d399);
}

.dashboard-tunnel-badge--starting {
  background: var(--sky-dim, rgba(56, 189, 248, 0.14));
  color: var(--sky, #38bdf8);
}

.dashboard-tunnel-badge--stopped {
  background: rgba(148, 163, 184, 0.14);
  color: #cbd5e1;
}

.dashboard-tunnel-badge--error {
  background: var(--rose-dim, rgba(251, 113, 133, 0.15));
  color: var(--rose, #fb7185);
}

/* Drift badges */
.dashboard-drift-badge {
  display: inline-flex;
  align-items: center;
  padding: 4px 8px;
  border-radius: 999px;
  font-family: var(--mono, ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace);
  font-size: 11px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.05em;
}

.dashboard-drift-badge--matched {
  background: var(--emerald-dim, rgba(52, 211, 153, 0.14));
  color: var(--emerald, #34d399);
}

.dashboard-drift-badge--drift {
  background: var(--amber-dim, rgba(251, 191, 36, 0.15));
  color: var(--amber, #fbbf24);
}

.dashboard-drift-badge--unchecked {
  background: rgba(148, 163, 184, 0.14);
  color: #cbd5e1;
}

/* ==========================================================================
 * 5. src/renderer/src/views/ConsoleView.css
 * ========================================================================== */

.console-view {
  display: flex;
  flex-direction: column;
  gap: 16px;
  color: var(--text, #eef2f9);
  font-family: var(
    --font,
    -apple-system,
    BlinkMacSystemFont,
    'Segoe UI',
    Inter,
    Roboto,
    sans-serif
  );
}

.console-view .visually-hidden:where(:not(:focus-within, :active)) {
  position: absolute;
  clip-path: inset(50%);
  overflow: hidden;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  border: 0;
  white-space: nowrap;
}

.console-header {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  justify-content: space-between;
  gap: 12px;
}

.console-heading-group {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.console-title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}

.console-title-row h1 {
  margin: 0;
  font-size: 24px;
  letter-spacing: -0.02em;
  color: var(--text, #eef2f9);
}

.console-subtitle {
  margin: 0;
  color: var(--muted, #93a1b8);
  font-size: 13.5px;
}

.console-count-badge {
  display: inline-flex;
  align-items: center;
  padding: 5px 10px;
  border-radius: 999px;
  border: 1px solid var(--border, #253045);
  background: var(--card, #151b26);
  color: var(--muted, #93a1b8);
  font: 700 11.5px/1 var(--mono, ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace);
  letter-spacing: 0.03em;
}

.console-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.console-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-block-size: 36px;
  padding: 8px 14px;
  border-radius: 10px;
  border: 1px solid var(--border, #253045);
  background: var(--card-2, #1b2332);
  color: var(--text, #eef2f9);
  font: 600 13px/1
    var(--font, -apple-system, BlinkMacSystemFont, 'Segoe UI', Inter, Roboto, sans-serif);
  cursor: pointer;
}

.console-btn:hover:not(:disabled) {
  background: #242f42;
}

.console-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.console-btn:focus-visible,
.console-input:focus-visible,
.console-output:focus-visible {
  outline: 2px solid var(--emerald, #34d399);
  outline-offset: 2px;
}

.console-btn--primary {
  background: var(--emerald, #34d399);
  border-color: var(--emerald, #34d399);
  color: #052219;
  font-weight: 700;
}

.console-btn--primary:hover:not(:disabled) {
  background: #4be4ab;
}

.console-btn--toggle[aria-pressed='true'] {
  background: var(--emerald-dim, rgba(52, 211, 153, 0.14));
  border-color: rgba(52, 211, 153, 0.5);
  color: var(--emerald, #34d399);
}

.console-toggle-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--muted, #93a1b8);
}

.console-btn--toggle[aria-pressed='true'] .console-toggle-dot {
  background: var(--emerald, #34d399);
}

.console-output {
  background: #090c11;
  border: 1px solid var(--border, #253045);
  border-radius: 12px;
  padding: 14px;
  font: 12.5px/1.6 var(--mono, ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace);
  color: #c5d1e6;
  height: 360px;
  min-height: 240px;
  overflow-y: auto;
  scrollbar-gutter: stable;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.console-empty {
  color: var(--muted, #93a1b8);
  font-style: italic;
}

.console-line {
  display: flex;
  align-items: baseline;
  gap: 8px;
  padding: 1px 4px;
  border-radius: 4px;
  white-space: pre-wrap;
  word-break: break-word;
}

.console-line__time {
  flex-shrink: 0;
  color: var(--muted, #93a1b8);
}

.console-line__tag {
  flex-shrink: 0;
  font-weight: 700;
}

.console-line__text {
  min-width: 0;
  flex: 1;
}

.console-line--minecraft {
  color: #c5d1e6;
}

.console-line--minecraft .console-line__tag {
  color: #93a1b8;
}

.console-line--playit {
  color: #bae6fd;
}

.console-line--playit .console-line__tag {
  color: var(--sky, #38bdf8);
}

.console-line--system {
  color: #a7f3d0;
}

.console-line--system .console-line__tag {
  color: var(--emerald, #34d399);
}

.console-line--stderr {
  color: var(--rose, #fb7185);
  background: var(--rose-dim, rgba(251, 113, 133, 0.1));
}

.console-line--stderr .console-line__tag {
  color: var(--rose, #fb7185);
}

.console-command-area {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.console-form {
  display: flex;
  align-items: center;
  gap: 8px;
}

.console-input {
  flex: 1;
  min-block-size: 38px;
  background: #0b0f17;
  border: 1px solid var(--border, #253045);
  border-radius: 10px;
  padding: 9px 12px;
  color: var(--text, #eef2f9);
  font: 13px/1.3 var(--mono, ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace);
}

.console-input::placeholder {
  color: var(--muted, #93a1b8);
}

.console-input:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.console-input[aria-invalid='true'] {
  border-color: var(--rose, #fb7185);
}

.console-error {
  margin: 0;
  padding: 8px 12px;
  border-radius: 8px;
  border: 1px solid rgba(251, 113, 133, 0.45);
  background: var(--rose-dim, rgba(251, 113, 133, 0.15));
  color: var(--rose, #fb7185);
  font-size: 12.5px;
  line-height: 1.4;
}

/* ==========================================================================
 * 6. src/renderer/src/views/SnapshotsView.css
 * ========================================================================== */

.snapshots-view {
  display: flex;
  flex-direction: column;
  gap: 16px;
  color: var(--text, #eef2f9);
  font-family: var(
    --font,
    -apple-system,
    BlinkMacSystemFont,
    'Segoe UI',
    Inter,
    Roboto,
    sans-serif
  );
}

.snapshots-header {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  justify-content: space-between;
  gap: 12px;
}

.snapshots-title {
  margin: 0;
  font-size: 24px;
  letter-spacing: -0.02em;
  color: var(--text, #eef2f9);
}

.snapshots-subtitle {
  margin: 4px 0 0;
  color: var(--muted, #93a1b8);
  font-size: 13.5px;
}

.snapshots-header-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}

.snapshots-retention {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 6px 12px;
  border-radius: 999px;
  background: var(--emerald-dim, rgba(52, 211, 153, 0.14));
  color: var(--emerald, #34d399);
  border: 1px solid rgba(52, 211, 153, 0.35);
  font: 700 12px/1.2 var(--mono, ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace);
}

.snapshots-retention--full {
  background: var(--amber-dim, rgba(251, 191, 36, 0.15));
  color: var(--amber, #fbbf24);
  border-color: rgba(251, 191, 36, 0.4);
}

.snapshots-retention-sep {
  opacity: 0.7;
}

.snapshots-alert {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 14px;
  border-radius: 12px;
  border: 1px solid rgba(251, 113, 133, 0.45);
  background: rgba(56, 20, 30, 0.35);
  color: var(--text, #eef2f9);
  font-size: 13px;
}

.snapshots-alert-message {
  color: #fecdd3;
}

.snapshots-card {
  background: var(--card, #151b26);
  border: 1px solid var(--border, #253045);
  border-radius: 14px;
  padding: 12px 14px;
}

.snapshots-state {
  padding: 28px 16px;
  text-align: center;
  color: var(--muted, #93a1b8);
  font-size: 13.5px;
}

.snapshots-table-wrapper {
  overflow: auto;
  max-inline-size: 100%;
  max-block-size: min(620px, 72vh);
  container-type: inline-size;
  border-radius: 8px;
}

.snapshots-table-wrapper:focus-visible {
  outline: 2px solid var(--emerald, #34d399);
  outline-offset: 2px;
}

.snapshots-table {
  width: 100%;
  border-collapse: separate;
  border-spacing: 0;
  font-size: 13px;
}

.snapshots-table thead {
  position: sticky;
  inset-block-start: 0;
  z-index: 1;
  background: var(--card, #151b26);
}

.snapshots-table th,
.snapshots-table td {
  text-align: left;
  padding: 12px 10px;
  border-bottom: 1px solid var(--border, #253045);
  vertical-align: top;
}

.snapshots-table th {
  font: 700 11px/1.2 var(--mono, ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace);
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--muted, #93a1b8);
  white-space: nowrap;
}

.snapshots-table tbody tr:last-child th,
.snapshots-table tbody tr:last-child td {
  border-bottom: 0;
}

.snapshots-id-cell {
  font-weight: 400;
}

.snapshots-id {
  display: inline-block;
  font: 700 12.5px/1.3 var(--mono, ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace);
  color: var(--text, #eef2f9);
}

.snapshots-timestamp {
  display: block;
  margin-top: 4px;
  font-size: 12px;
  color: var(--muted, #93a1b8);
}

.snapshots-mono {
  font-family: var(--mono, ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace);
  font-size: 12.5px;
  white-space: nowrap;
}

.snapshots-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 8px;
  border-radius: 999px;
  font: 700 11px/1 var(--mono, ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace);
  white-space: nowrap;
}

.snapshots-badge--epoch {
  background: var(--sky-dim, rgba(56, 189, 248, 0.14));
  color: var(--sky, #38bdf8);
}

.snapshots-badge--drift {
  background: rgba(148, 163, 184, 0.14);
  color: #cbd5e1;
}

.snapshots-badge--drift-empty {
  background: rgba(148, 163, 184, 0.08);
  color: var(--muted, #93a1b8);
}

.snapshots-badge--pinned {
  background: var(--amber-dim, rgba(251, 191, 36, 0.15));
  color: var(--amber, #fbbf24);
}

.snapshots-badge--rolling {
  background: rgba(148, 163, 184, 0.12);
  color: var(--muted, #93a1b8);
}

.snapshots-note-cell {
  min-width: 180px;
  max-width: 300px;
}

.snapshots-note-text {
  margin: 0;
  color: var(--text, #eef2f9);
  word-break: break-word;
  line-height: 1.4;
}

.snapshots-note-empty {
  color: var(--muted, #93a1b8);
  font-style: italic;
}

.snapshots-note-form {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.snapshots-note-input {
  width: 100%;
  min-width: 160px;
  background: #0b0f17;
  border: 1px solid var(--border, #253045);
  border-radius: 8px;
  padding: 7px 10px;
  color: var(--text, #eef2f9);
  font: 12.5px/1.4
    var(--font, -apple-system, BlinkMacSystemFont, 'Segoe UI', Inter, Roboto, sans-serif);
}

.snapshots-note-input:focus-visible {
  outline: 2px solid var(--emerald, #34d399);
  outline-offset: 1px;
  border-color: var(--emerald, #34d399);
}

.snapshots-note-form-footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.snapshots-note-count {
  font: 11px/1 var(--mono, ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace);
  color: var(--muted, #93a1b8);
}

.snapshots-note-actions {
  display: flex;
  gap: 6px;
}

.snapshots-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.snapshots-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-block-size: 28px;
  padding: 6px 11px;
  border-radius: 8px;
  border: 1px solid var(--border, #253045);
  background: var(--card-2, #1b2332);
  color: var(--text, #eef2f9);
  font: 600 12px/1
    var(--font, -apple-system, BlinkMacSystemFont, 'Segoe UI', Inter, Roboto, sans-serif);
  cursor: pointer;
  white-space: nowrap;
}

.snapshots-btn:hover:not(:disabled) {
  background: #242f42;
}

.snapshots-btn:focus-visible {
  outline: 2px solid var(--emerald, #34d399);
  outline-offset: 2px;
}

.snapshots-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.snapshots-btn--primary {
  background: var(--emerald, #34d399);
  border-color: var(--emerald, #34d399);
  color: #052219;
  font-weight: 700;
}

.snapshots-btn--primary:hover:not(:disabled) {
  background: #4be4ab;
}

.snapshots-btn--danger {
  background: var(--rose, #fb7185);
  border-color: var(--rose, #fb7185);
  color: #2a0710;
  font-weight: 700;
}

.snapshots-btn--danger:hover:not(:disabled) {
  background: #fda4af;
}

.snapshots-btn--active-pin {
  border-color: rgba(251, 191, 36, 0.5);
  color: var(--amber, #fbbf24);
}

.snapshots-sr-only:where(:not(:focus-within, :active)) {
  position: absolute !important;
  clip-path: inset(50%) !important;
  overflow: hidden !important;
  width: 1px !important;
  height: 1px !important;
  margin: -1px !important;
  padding: 0 !important;
  border: 0 !important;
  white-space: nowrap !important;
}

/* Native Restore Confirmation Dialog */
.snapshots-dialog {
  width: min(480px, calc(100vw - 32px));
  background: #141a25;
  color: var(--text, #eef2f9);
  border: 1px solid #33435f;
  border-radius: 16px;
  padding: 22px;
  box-shadow: 0 28px 90px rgba(0, 0, 0, 0.72);
}

.snapshots-dialog:modal {
  overscroll-behavior: contain;
}

.snapshots-dialog::backdrop {
  background: rgba(5, 8, 13, 0.72);
  backdrop-filter: blur(4px);
  overflow: hidden;
  overscroll-behavior: contain;
}

.snapshots-dialog h1 {
  margin: 0 0 10px;
  font-size: 19px;
}

.snapshots-dialog p {
  margin: 0 0 14px;
  font-size: 13.5px;
  line-height: 1.55;
  color: var(--muted, #93a1b8);
}

.snapshots-dialog-meta {
  margin: 0 0 16px;
  padding: 10px 12px;
  border-radius: 10px;
  background: #0d121b;
  border: 1px solid var(--border, #253045);
  font: 12.5px/1.5 var(--mono, ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace);
  color: var(--text, #eef2f9);
}

.snapshots-dialog-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 10px;
}

@container (width < 700px) {
  .snapshots-table,
  .snapshots-table thead,
  .snapshots-table tbody,
  .snapshots-table tr,
  .snapshots-table th,
  .snapshots-table td {
    display: block;
  }

  .snapshots-table thead {
    display: none;
  }

  .snapshots-table tbody tr {
    margin-block-end: 12px;
    padding: 10px;
    border: 1px solid var(--border, #253045);
    border-radius: 10px;
    background: #101520;
  }

  .snapshots-table tbody tr:last-child {
    margin-block-end: 0;
  }

  .snapshots-table th,
  .snapshots-table td {
    padding: 6px 4px;
    border-bottom: 0;
  }

  .snapshots-table td::before {
    content: attr(data-label) ': ';
    font: 700 11px/1.2 var(--mono, ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace);
    text-transform: uppercase;
    color: var(--muted, #93a1b8);
    margin-inline-end: 6px;
  }
}

/* ==========================================================================
 * 7. src/renderer/src/views/SettingsView.css
 * ========================================================================== */

/* SettingsView styles using WorldPass dark-theme design tokens */

.wp-settings {
  display: flex;
  flex-direction: column;
  gap: 16px;
  color: var(--text, #eef2f9);
  font-family: var(
    --font,
    -apple-system,
    BlinkMacSystemFont,
    'Segoe UI',
    Inter,
    Roboto,
    sans-serif
  );
}

.wp-settings-header h1 {
  margin: 0;
  font-size: 24px;
  letter-spacing: -0.02em;
}

.wp-settings-header p {
  margin: 4px 0 0;
  color: var(--muted, #93a1b8);
  font-size: 13.5px;
}

.wp-settings-banner {
  border-radius: 14px;
  padding: 14px 16px;
  font-size: 13px;
  line-height: 1.5;
  border: 1px solid rgba(251, 191, 36, 0.45);
  background: rgba(54, 41, 14, 0.35);
  color: #fde68a;
}

.wp-settings-banner strong {
  color: var(--text, #eef2f9);
}

.wp-settings-card {
  background: var(--card, #151b26);
  border: 1px solid var(--border, #253045);
  border-radius: 14px;
  padding: 18px;
}

/* Accessible Tabs */
.wp-settings-tablist {
  display: flex;
  gap: 4px;
  overflow-x: auto;
  border-bottom: 1px solid var(--border, #253045);
  margin-bottom: 16px;
}

.wp-settings-tab {
  position: relative;
  flex: none;
  padding: 10px 14px;
  border: 0;
  background: transparent;
  color: var(--muted, #93a1b8);
  font: 600 13px/1
    var(--font, -apple-system, BlinkMacSystemFont, 'Segoe UI', Inter, Roboto, sans-serif);
  cursor: pointer;
}

.wp-settings-tab:hover {
  color: var(--text, #eef2f9);
}

.wp-settings-tab:focus-visible {
  outline: 2px solid var(--emerald, #34d399);
  outline-offset: -2px;
  border-radius: 6px;
}

.wp-settings-tab[aria-selected='true'] {
  color: var(--emerald, #34d399);
}

.wp-settings-tab[aria-selected='true']::after {
  content: '';
  position: absolute;
  inset: auto 0 0 0;
  border-block-end: 3px solid var(--emerald, #34d399);
}

.wp-settings-panel-inner {
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.wp-settings-section {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding-bottom: 18px;
  border-bottom: 1px solid var(--border, #253045);
}

.wp-settings-section:last-child {
  padding-bottom: 0;
  border-bottom: 0;
}

.wp-settings-section h2 {
  margin: 0;
  font-size: 16px;
  letter-spacing: -0.01em;
}

.wp-settings-section-sub {
  margin: 0;
  font-size: 13px;
  color: var(--muted, #93a1b8);
}

/* Status indicator */
.wp-settings-status-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 12px 14px;
  border-radius: 12px;
  background: #101520;
  border: 1px solid var(--border, #253045);
  font-size: 13px;
}

.wp-settings-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border-radius: 999px;
  font: 700 11px/1 var(--mono, ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace);
  text-transform: uppercase;
  letter-spacing: 0.05em;
}

.wp-settings-pill--ok {
  background: var(--emerald-dim, rgba(52, 211, 153, 0.14));
  color: var(--emerald, #34d399);
}

.wp-settings-pill--muted {
  background: rgba(148, 163, 184, 0.14);
  color: #cbd5e1;
}

/* Worlds list */
.wp-worlds-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.wp-world-item {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 12px 14px;
  border-radius: 12px;
  background: #101520;
  border: 1px solid var(--border, #253045);
}

.wp-world-item-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.wp-world-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.wp-world-edit-form {
  padding-top: 12px;
  border-top: 1px solid var(--border, #253045);
}

.wp-world-item--active {
  border-color: rgba(52, 211, 153, 0.45);
}

.wp-world-meta {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.wp-world-name {
  font-size: 14px;
  font-weight: 700;
  color: var(--text, #eef2f9);
}

.wp-world-detail {
  font: 12px/1.4 var(--mono, ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace);
  color: var(--muted, #93a1b8);
}

/* Forms */
.wp-form-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(230px, 1fr));
  gap: 12px;
}

.wp-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 12.5px;
  color: var(--muted, #93a1b8);
}

.wp-field--full {
  grid-column: 1 / -1;
}

.wp-field-label {
  font-weight: 600;
  color: var(--muted, #93a1b8);
}

.wp-input-row {
  display: flex;
  gap: 8px;
  align-items: stretch;
}

.wp-input,
.wp-select,
.wp-textarea {
  width: 100%;
  background: #0b0f17;
  border: 1px solid var(--border, #253045);
  border-radius: 10px;
  padding: 10px 12px;
  color: var(--text, #eef2f9);
  font: 13px/1.4 var(--mono, ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace);
}

.wp-textarea {
  min-height: 84px;
  resize: vertical;
}

.wp-input:focus,
.wp-select:focus,
.wp-textarea:focus {
  outline: 2px solid rgba(52, 211, 153, 0.45);
  border-color: var(--emerald, #34d399);
}

.wp-input:disabled,
.wp-select:disabled,
.wp-textarea:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.wp-hint {
  font-size: 12px;
  color: var(--muted, #93a1b8);
}

.wp-hint--error {
  color: var(--rose, #fb7185);
}

.wp-feedback {
  padding: 10px 12px;
  border-radius: 10px;
  font-size: 13px;
  border: 1px solid var(--border, #253045);
}

.wp-feedback--success {
  background: var(--emerald-dim, rgba(52, 211, 153, 0.14));
  border-color: rgba(52, 211, 153, 0.45);
  color: #a7f3d0;
}

.wp-feedback--error {
  background: var(--rose-dim, rgba(251, 113, 133, 0.15));
  border-color: rgba(251, 113, 133, 0.45);
  color: #fecdd3;
}

.wp-actions-row {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  align-items: center;
}

.wp-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 10px 16px;
  border-radius: 10px;
  border: 1px solid var(--border, #253045);
  background: var(--card-2, #1b2332);
  color: var(--text, #eef2f9);
  font: 600 13px/1
    var(--font, -apple-system, BlinkMacSystemFont, 'Segoe UI', Inter, Roboto, sans-serif);
  cursor: pointer;
  white-space: nowrap;
}

.wp-btn:hover:not(:disabled) {
  background: #242f42;
}

.wp-btn:focus-visible {
  outline: 2px solid var(--emerald, #34d399);
  outline-offset: 2px;
}

.wp-btn--primary {
  background: var(--emerald, #34d399);
  border-color: var(--emerald, #34d399);
  color: #052219;
  font-weight: 700;
}

.wp-btn--primary:hover:not(:disabled) {
  background: #4be4ab;
}

.wp-btn--danger {
  background: var(--rose-dim, rgba(251, 113, 133, 0.15));
  border-color: rgba(251, 113, 133, 0.45);
  color: #fecdd3;
}

.wp-btn--danger:hover:not(:disabled) {
  background: rgba(251, 113, 133, 0.25);
}

.wp-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.wp-export-box {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px;
  border-radius: 12px;
  background: #0d121b;
  border: 1px solid rgba(52, 211, 153, 0.35);
}
`;
