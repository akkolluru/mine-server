# WorldPass — Sprint 4 Specification (Locked)

**Status:** Locked  
**Sprint:** Sprint 4 — React UI & Safety Modals (5 tasks)  
**Target Branch:** `main` (sprint integration branch: `sprint/4-react-ui`)  
**Depends On:** Sprint 3 (`window.worldpass.*` IPC bridge)  
**Visual Reference:** [worldpass-prototype.html](file:///Users/kaushik/Projects/minecraft_server/docs/worldpass-prototype.html)

---

## 1. Styling & Design Tokens

- **Approach:** Vanilla CSS with CSS custom properties (`src/renderer/src/styles/tokens.css` & component stylesheets) matching the dark theme, spacing, badges, and typography of [worldpass-prototype.html](file:///Users/kaushik/Projects/minecraft_server/docs/worldpass-prototype.html).
- Zero Tailwind or heavy third-party UI component library overhead.
- Accessible focus outlines, keyboard navigation (`Escape` closes dismissible modals, proper `aria-*` roles/labels).

---

## 2. Views & Navigation

1. **Sidebar (`Sidebar.tsx`)**
   - World switcher dropdown (multi-world support)
   - Nav items: Dashboard, Live Console, Snapshots, Settings
   - Compact live status pill (`Idle`, `Hosting`, `Friend Hosting`, `Uploading`, `Retry Required`, `Fenced`)

2. **Dashboard (`DashboardView.tsx`)**
   - Current host/lock status card (owner name, epoch badge, lease countdown derived from R2 server time)
   - Primary action button driven by state (`Start Hosting`, `Stop & Upload`, `Retry Upload`, disabled/Force Takeover option when friend holds lock)
   - Quick summary cards: latest snapshot, server address/tunnel status, drift status badge

3. **Live Console (`ConsoleView.tsx`)**
   - **Ring buffer capped at 1,000 lines** in renderer state (drops oldest lines to keep memory bounded on long sessions)
   - Controls: **Clear** button, **Save Log** action (downloads/exports current buffer as `.log`), auto-scroll toggle
   - Command input bar (enabled only while `hosting`; `Enter` sends via `window.worldpass.host.sendCommand`)

4. **Snapshots (`SnapshotsView.tsx`)**
   - List of snapshots sorted newest-first showing timestamp, author, size, epoch, drift badge, pinned state, optional note
   - Actions: **Pin / Unpin**, **Edit Note**, **Restore** (with confirmation; disabled while hosting)
   - Retention indicator showing `X / 10 unpinned` plus pinned count

5. **Settings (`SettingsView.tsx`)**
   - Multi-world management (add/select world, `serverDir` directory picker, optional `javaPath` / `playitPath` pickers)
   - `.worldpass` Invite Import (file picker or paste `WP1.<code>` + passphrase)
   - `.worldpass` Invite Export (passphrase min 8 chars + save file or copy `WP1.<code>`)
   - Display name and keyring/connection status feedback

---

## 3. Safety Modals (`src/renderer/src/components/modals/`)

1. **Conflict Modal:** Shown on `conflict` state. Side-by-side local vs cloud summary with explicit buttons: **Use Cloud (backs up local to `.bak`)** vs **Keep Local**.
2. **Retry Upload Banner/Modal:** Shown on `upload_failed` state. Explains the lock is safely held and offers **Retry Upload** (plus error detail).
3. **Drift Warning Modal:** Shown when `server.jar` or `mods/*.jar` hashes differ from cloud metadata (listing changed/added/removed files) with **Continue Anyway** or **Cancel**.
4. **Force Takeover Modal:** Explicit warning explaining fencing `epoch + 1` impact when overriding an active lock, requiring confirmation checkbox/button.
5. **EULA Acceptance Modal:** Prompted if `eula.txt` is missing or `eula=false`, allowing user to explicitly accept before starting.
6. **Close Guard Dialog / Modal:** Offers **Hide to Tray**, **Stop & Upload**, or **Cancel** when closing while hosting/uploading.
7. **Force Kill Prompt:** Shown only if graceful `stop\n` exceeds the 60s timeout.

---

## 4. Sprint 4 Task Breakdown (5 Tasks)

1. **Task 1 — Design Tokens, App Shell & Sidebar**
2. **Task 2 — Dashboard View & State-Driven Controls**
3. **Task 3 — Live Console View (1,000-line Ring Buffer, Clear, Save Log, Command Input)**
4. **Task 4 — Snapshots View (Pin/Unpin, Notes, Restore, Retention Counter)**
5. **Task 5 — Settings View (`.worldpass` Import/Export, Paths, World Switcher) & Safety Modals**

---

## 5. Definition of Done

- All 5 task branches pass blind per-task QA (`flash` tier) with Vitest + React Testing Library unit/interaction tests
- Merged into `sprint/4-react-ui`
- Final Integration QA (`inherit` tier) passes `typecheck`, `lint`, `format:check`, `test`, `build`
- Merged into `main`
