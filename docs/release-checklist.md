# WorldPass v0.1.0 — Release Readiness Checklist

**Version:** `0.1.0`  
**Target Platforms:** Windows 10/11 (NSIS `.exe`) & Linux (`AppImage`, `.deb`)  
**Auto-Updater:** Explicitly **deferred / out of scope for v1** (no code-signing certificate or update server configured in v0.1.0).

---

## 1. Automated Verification Matrix (All 10 Architecture Layers)

All 10 architecture layers defined in `docs/sprint-5-spec.md` must have passing automated Vitest coverage before cutting a release:

| Layer | Scope | Test Directory & Suites | Verification Focus |
| --- | --- | --- | --- |
| 1. Shared Contracts | Zod schemas, error codes, constants & R2 key builders | `tests/shared/` (`keys.test.ts`, `schemas.test.ts`) | Slug/ID validation, `worlds/<worldId>/...` key layout, schema round-trips |
| 2. Invite Crypto | `.worldpass` envelope & `WP1.<base64url>` invite codes | `tests/crypto/` (`invite.test.ts`) | `scrypt` + AES-256-GCM encryption/decryption, >=8-char passphrase rule, tamper/version rejection |
| 3. Storage Adapters | `StorageAdapter`, `InMemoryStorageAdapter`, `R2StorageAdapter` | `tests/storage/` (`memory-adapter.test.ts`, `r2-adapter.test.ts`) | Conditional ETags (`If-None-Match`, `If-Match`), server `Date` header parsing, timeouts |
| 4. Distributed Lock | `LockManager` lease lifecycle & fencing | `tests/lock/` (`lock-manager.test.ts`) | Monotonic `epoch`, server-clock lease expiry, 30s heartbeat renewal, `LOCK_HELD_BY_OTHER` |
| 5. Sync & Archive Safety | Snapshot tarballs, upload/download/prune, drift fingerprinting & release hygiene | `tests/sync/` (`archive.test.ts`, `drift.test.ts`, `snapshot.test.ts`), `tests/integration/` (`lock-sync.test.ts`, `release-hygiene.test.ts`) | Tar-slip / symlink / device blocks, `.bak-<ts>` atomic swap, retention pruning, secret hygiene |
| 6. Process Runners | `MinecraftRunner` & `PlayitManager` | `tests/process/` (`minecraft-runner.test.ts`, `playit-manager.test.ts`) | `shell: false`, `save-off`/`save-all flush`/`stop` lifecycle, EULA detection, `playit` secret redaction |
| 7. Config & Secrets | `ConfigStore` & `SecretStore` (`safeStorage`) | `tests/config/` (`store.test.ts`) | Atomic writes, `0o600` secret file permissions, refusal to write plaintext (`KEYRING_UNAVAILABLE`) |
| 8. Host Controller | `HostController` state machine | `tests/controller/` (`host-controller.test.ts`) | All 11 host states (`idle` through `upload_failed`/`fenced`/`error`), drift & conflict gating, recovery |
| 9. IPC, Preload & Tray | Typed IPC handlers, preload bridge, system tray & close guard | `tests/ipc/` (`ipc-handlers.test.ts`, `tray-close-guard.test.ts`) | Zod-validated IPC channels, safe error serialization, Close Guard states, tray quick actions |
| 10. Renderer UI | React views, console ring buffer & 7 safety modals | `tests/renderer/` (`app-integration.test.tsx`, `console-view.test.tsx`, `dashboard-view.test.tsx`, `safety-modals.test.tsx`, `settings-view.test.tsx`, `sidebar.test.tsx`, `snapshots-view.test.tsx`) | 1000-line log ring buffer (`MAX_CONSOLE_LOG_LINES`), Dashboard/Snapshots/Console/Settings flows, all 7 safety modals |

---

## 2. Build, Lint, Format & Packaging Gate

Run inside the repository root before tagging or packaging a release:

- [ ] `npm run typecheck` — `tsc --noEmit` completes with 0 errors.
- [ ] `npm run lint` — `eslint .` completes with 0 errors and 0 warnings.
- [ ] `npm run format:check` — `prettier --check .` passes cleanly.
- [ ] `npm test` — `vitest run` passes 100% of test suites across all 10 layers (plus `tests/smoke.test.ts` and `tests/integration/release-hygiene.test.ts`).
- [ ] `npm run build` — `electron-vite build` cleanly emits `out/main/`, `out/preload/`, and `out/renderer/`.
- [ ] `npm run dist:dir` — Unpacked directory packaging smoke test succeeds on the host OS; inspect packaged resources to confirm `docs/`, `tests/`, `.git/`, and dev configs are excluded and app icon assets are included.
- [ ] `npm run dist:win` — Produces Windows NSIS installer (`.exe`).
- [ ] `npm run dist:linux` — Produces Linux `AppImage` and `.deb` packages.
- [ ] Confirm auto-updater remains disabled/deferred for v1 (no update server or signing certificate shipped).

---

## 3. Security & Secret Hygiene Verification

Automated checks (enforced by `tests/integration/release-hygiene.test.ts`) and code-level controls:

- [ ] **No Hardcoded Credentials:** Zero real AWS/R2 access keys (`AKIA...`), PEM private keys, live 32-hex Cloudflare R2 endpoint URLs, or embedded `WP1.` invite codes in `src/` (and only clearly synthetic placeholders in `tests/`).
- [ ] **OS Keyring Secret Encryption:** `SecretStore` (`src/main/config/store.ts`) encrypts `accessKeyId`, `secretAccessKey`, and `playitSecretKey` via Electron `safeStorage`, writes `secrets.enc.json` atomically with mode `0o600` on POSIX, and fails closed with `KEYRING_UNAVAILABLE` if OS encryption is unavailable.
- [ ] **`playit.gg` Secret Redaction:** `PlayitManager` (`src/main/process/playit-manager.ts`) strips every literal occurrence of `secretKey` with `[REDACTED]` via `redactSecret` across stdout/stderr log lines, startup errors, and unexpected-exit events.
- [ ] **Archive Extraction Hardening:** `validateArchiveSafety` & `validateEntryPath` (`src/main/sync/archive.ts`) block null bytes, absolute/root-relative paths, Windows drive letters, `..` traversal (tar-slip), non-`File`/`Directory` entries (symlinks, hardlinks, FIFOs, devices), and case-insensitive or prefix collisions before staging/swapping.
- [ ] **Electron Window & Preload Isolation:**
  - `src/main/index.ts` configures `BrowserWindow` `webPreferences` with `contextIsolation: true`, `nodeIntegration: false`, and `sandbox: true`.
  - `src/preload/index.ts` exposes only typed methods on `window.worldpass` via `contextBridge.exposeInMainWorld('worldpass', worldpassApi)` and never exposes raw `ipcRenderer`.
- [ ] **Process Spawning Safety:** `MinecraftRunner` (`src/main/process/minecraft-runner.ts`) and `PlayitManager` (`src/main/process/playit-manager.ts`) spawn subprocesses with `shell: false`.

---

## 4. Manual Physical Host Verification Checklist

> **IMPORTANT:** The items below **CANNOT** be verified in headless/mocked CI alone and **MUST** be executed manually on physical **Windows 10/11** and **Linux** desktop hosts using live **Cloudflare R2** and **`playit.gg`** credentials prior to public distribution.

### 4.1 Windows 10/11 Installer & Runtime (Physical Windows Host)
- [ ] **NSIS Install / Launch / Uninstall:** Run the Windows NSIS `.exe` installer, launch WorldPass from Start Menu/Desktop shortcut, verify clean startup, and verify clean uninstall removes app binaries without touching unrelated user files.
- [ ] **Unsigned Warning / SmartScreen Expectation:** Confirm behavior when launching an unsigned v0.1.0 installer/binary (Windows Defender SmartScreen "Windows protected your PC" prompt is expected for v1 because no code-signing certificate is configured; document "More info -> Run anyway" in user notes).
- [ ] **Windows Credential Manager (`safeStorage`):** Import a `.worldpass` / `WP1.` invite, restart WorldPass, and confirm encrypted R2 and `playit.gg` secrets persist and decrypt cleanly.

### 4.2 Linux Packaging & Keyring (Physical Linux Desktop Host)
- [ ] **`AppImage` Execution:** `chmod +x` and launch the `.AppImage` on a Linux desktop session; verify icon rendering, window startup, and world hosting controls.
- [ ] **`.deb` Package Install / Launch / Remove:** Install the `.deb` via `apt` / `dpkg`, launch WorldPass from the desktop menu/CLI, and verify clean removal.
- [ ] **GNOME Keyring / KWallet (`safeStorage`):** Verify `SecretStore` succeeds on desktop sessions with unlocked **GNOME Keyring (`libsecret`)** and **KWallet**, and verify `KEYRING_UNAVAILABLE` surfaces clearly if the keyring is locked/unavailable without writing plaintext secrets.

### 4.3 Live Cloudflare R2 Integration
- [ ] **Conditional Lock Operations (`If-None-Match` / `If-Match`):** Start hosting on a live Cloudflare R2 bucket and verify `worlds/<worldId>/lock.json` is created conditionally (`If-None-Match: *`) and renewed every 30s with conditional `If-Match` ETag rotation.
- [ ] **Snapshot Upload, Download & Retention Pruning:** Stop hosting and confirm tarball + manifest upload, `metadata.json` pointer update, snapshot download/restore from the Snapshots view, and unpinned snapshot pruning (`MAX_UNPINNED_SNAPSHOTS = 10`, pinned snapshots preserved).

### 4.4 Live `playit.gg` Tunnel & Remote Friend Join
- [ ] **Tunnel Startup & Address Parsing:** Start hosting with a live `playit.gg` secret key, confirm `PlayitManager` detects the `playit` CLI, transitions to `connected`, and displays the live `*.gl.joinmc.link` / `*.playit.gg` tunnel address in the Dashboard.
- [ ] **Secret Redaction Check:** Inspect the live Console view and exported `.log` output to verify the `playit` secret key never appears unredacted.
- [ ] **Remote Join Test:** Join the hosted Minecraft server from a second physical machine over the internet using the displayed `playit.gg` address and verify gameplay connectivity.

### 4.5 Two-Host Handoff, Conflict & Recovery Flows
- [ ] **Two-Host Handoff (Host A -> Host B):**
  1. Host A starts hosting, places/edits blocks in the Minecraft world, and runs **Stop & Upload**.
  2. Host B starts hosting on the same world, downloads Host A's snapshot, and launches Minecraft.
  3. Confirm Host A's world edits are present on Host B and `.bak-*` backup handling works as expected.
- [ ] **Two-Host Conflict & Force Takeover:**
  1. While Host A is actively hosting, attempt **Start Hosting** on Host B.
  2. Confirm Host B displays `ConflictModal` with Host A's owner name, epoch, and live lease expiry countdown.
  3. Simulate a Host A crash (terminate Host A without stopping/releasing the lock), wait for the 120s lease expiry (or test `ForceTakeoverModal` after expiry), and verify Host B acquires the lock at `epoch + 1` and fences any stale Host A heartbeat/upload.
- [ ] **Network Disconnect & `Retry Upload` Recovery:**
  1. Disconnect the host's network right as **Stop & Upload** begins uploading the snapshot.
  2. Confirm `HostController` enters `upload_failed` and presents `RetryUploadModal` without discarding the local world or backup.
  3. Reconnect network and click **Retry Upload**; confirm upload completes, `metadata.json` updates, and lock releases cleanly.

### 4.6 Close Guard & System Tray (Windows & Linux)
- [ ] **Close Guard Prompt:** Attempt to close the main window while in `hosting`, `stopping`, `uploading`, or `upload_failed`; verify `CloseGuardModal` / native close guard prompts with **Hide to Tray**, **Stop & Upload**, and **Cancel** and behaves accurately for each option.
- [ ] **System Tray Quick Actions:** Verify tray tooltip/status label (`Idle`, `Hosting`, `Uploading`, `Retry Required`, etc.), **Show Window**, **Stop & Upload**, and **Quit** actions on both Windows taskbar tray and Linux desktop tray.
