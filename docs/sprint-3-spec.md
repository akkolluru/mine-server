# WorldPass — Sprint 3 Specification (Locked)

**Status:** Locked  
**Sprint:** Sprint 3 — Processes, Orchestrator & Tray/IPC (5 tasks)  
**Target Branch:** `main` (sprint integration branch: `sprint/3-processes-ipc`)  
**Depends On:** Sprints 1 & 2

---

## 1. Java / Minecraft Server Runner (`src/main/process/minecraft-runner.ts`)

- **Java Detection:** Checks configured `javaPath` first, then `java` on `PATH`; parses version via `java -version`. Returns clear typed error if missing.
- **EULA Check:** Reads `<serverDir>/eula.txt`. Never auto-accepts `eula=true` silently; provides `acceptEula()` invoked only after explicit user action in UI.
- **Start:** Spawns `java` with configured heap args (e.g. `-Xms`/`-Xmx`) + `-jar server.jar nogui` in `serverDir` with piped `stdin`/`stdout`/`stderr` (cross-platform Windows & Linux, `shell: false`).
- **Line Buffering:** Streams stdout/stderr line-by-line to listeners and detects readiness markers (e.g. `Done (`) and save completion (`Saved the game`).
- **Safe Save Flush Sequence:**
  1. Send `save-off\n`
  2. Send `save-all flush\n`
  3. Wait for `"Saved the game"` (timeout: **30s**)
  4. Execute archive callback
  5. **Always** send `save-on\n` inside a `finally` block (if process is still alive)
- **Graceful Shutdown:**
  - Sends `stop\n` via `stdin` (never blind `SIGTERM` on Windows).
  - Waits up to **60s** for clean process exit.
  - If hung past 60s, emits timeout warning/state and exposes explicit `forceKill()` (never auto-kills silently).

---

## 2. `playit.gg` Tunnel Manager (`src/main/process/playit-manager.ts`)

- **Binary Resolution:** Expects a user-installed `playit` binary (configured custom path or `playit` on `PATH`). Reports clear actionable error if not found (does **not** auto-download binaries).
- **Secret Handling:** Passes shared `playitSecretKey` to the spawned process while **redacting the secret key** from all emitted logs, stdout/stderr relays, and error messages.
- **Lifecycle:** Starts/stops cleanly alongside hosting; detects unexpected exit and surfaces status to `HostController`.

---

## 3. Config & `safeStorage` Secret Store (`src/main/config/store.ts`)

- **Non-Secret Config:** Stored in Electron `app.getPath('userData')/config.json`, validated with `LocalConfigSchema`. Writes atomically (temp file + rename).
- **Secrets Store:** R2 credentials (`accessKeyId`, `secretAccessKey`) and `playitSecretKey` stored encrypted via Electron `safeStorage.encryptString` in `userData/secrets.enc.json` (`0600` mode on POSIX).
- **No Plaintext Fallback:** If `safeStorage.isEncryptionAvailable()` returns `false` (e.g. unavailable Linux keyring), **refuse to write plaintext secrets** and throw a typed `KEYRING_UNAVAILABLE` error with remediation message.

---

## 4. `HostController` Orchestrator (`src/main/controller/host-controller.ts`)

Single state machine coordinating lock, sync, Java runner, `playit`, and drift checks:

- **States:** `idle` | `checking` | `conflict` | `downloading` | `starting` | `hosting` | `stopping` | `uploading` | `upload_failed` | `fenced` | `error`
- **Start Hosting Flow:**
  1. Verify Java, `eula.txt`, and `playit` binary.
  2. Acquire distributed lock (supports optional `force` flag after user confirmation).
  3. Fetch remote `metadata.json` and `manifest.json`; compute local drift fingerprint and emit drift warning if mismatched.
  4. Compare local vs cloud snapshot state; pause in `conflict` state if mismatched until user picks **Use Cloud** (with `.bak-<timestamp>` backup) or **Keep Local**.
  5. Download latest cloud snapshot if needed, start `playit` tunnel, start Minecraft server, begin lock heartbeat (`30s`).
- **Stop & Upload Flow:**
  1. Transition to `stopping`, gracefully stop Minecraft (`stop\n`, 60s timeout).
  2. Stop `playit` tunnel.
  3. Transition lock state to `uploading`, create snapshot, upload + commit manifest/metadata + prune >10 unpinned.
  4. On upload failure (e.g. internet dropped): **keep the lock**, stay in `upload_failed`, expose `retryUpload()` so progress is never lost.
  5. On success: stop heartbeat, release lock, return to `idle`.
- **Fencing Protection:** If heartbeat reports `LOCK_LOST`, immediately transition to `fenced`, block further uploads, and notify the renderer.

---

## 5. Electron IPC, Tray & Close Guard (`src/main/ipc/`, `src/main/tray.ts`)

- **Security:** `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`. Preload exposes only typed named methods on `window.worldpass.*` (never raw `ipcRenderer`).
- **IPC Contract Validation:** Every IPC request validated with Zod in `src/shared/ipc.ts` (added in Sprint 3). Errors serialized cleanly as `{ code, message }`.
- **Channel Groups:**
  - `state`: get snapshot state, subscribe to state/log/warning push events
  - `host`: `start`, `stop`, `retryUpload`, `resolveConflict`, `forceTakeover`, `sendCommand`, `forceKill`, `acceptEula`
  - `snapshots`: `list`, `setPinned`, `restore`, `updateNote`
  - `worlds` / `config`: `getConfig`, `saveConfig`, `selectWorld`, `importInvite`, `exportInvite`, `pickDirectory`, `pickFile`
- **System Tray:** Shows live status (`Idle`, `Hosting`, `Uploading`, `Retry Required`), quick actions (`Show Window`, `Stop & Upload`, `Quit`).
- **Close Guard:** Attempting to close the main window while in `hosting`, `stopping`, `uploading`, or `upload_failed` prevents abrupt close and offers:
  1. **Hide to Tray** (keep hosting)
  2. **Stop & Upload**
  3. **Cancel**

---

## 6. Sprint 3 Task Breakdown (5 Tasks)

1. **Task 1 — Java/Minecraft Server Runner** (`src/main/process/minecraft-runner.ts` + tests)
2. **Task 2 — `playit.gg` Tunnel Manager** (`src/main/process/playit-manager.ts` + tests with secret redaction)
3. **Task 3 — Config & `safeStorage` Secret Store** (`src/main/config/store.ts` + tests with mocked `safeStorage`)
4. **Task 4 — `HostController` State Machine** (`src/main/controller/host-controller.ts` + tests covering full lifecycle, conflict, retry-upload, fencing)
5. **Task 5 — Typed IPC Layer, Preload Bridge, Tray & Close Guard** (`src/shared/ipc.ts`, `src/main/ipc/*`, `src/main/tray.ts`, `src/preload/index.ts`, `src/main/index.ts`)

---

## 7. Definition of Done

- All 5 task branches pass blind per-task QA (`flash` tier)
- Merged into `sprint/3-processes-ipc`
- Final Integration QA (`inherit` tier) passes `typecheck`, `lint`, `format:check`, `test`, `build`
- Merged into `main`
