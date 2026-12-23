# WorldPass — Sprint 5 Specification (Locked)

**Status:** Locked  
**Sprint:** Sprint 5 — Packaging, Setup Guide & Final QA (3 tasks)  
**Target Branch:** `main` (sprint integration branch: `sprint/5-packaging-qa`)  
**Depends On:** Sprints 1–4

---

## 1. Packaging & Installers (`electron-builder`)

- **Tool:** `electron-builder` configured in `electron-builder.yml` (or `package.json` `build` field).
- **Target Platforms:**
  - **Windows:** `nsis` installer (`.exe`)
  - **Linux:** `AppImage` and `deb`
- **Auto-Updater:** Explicitly **deferred / out of scope for v1** (no code-signing certificate or update server configured yet).
- **Packaging Scripts:**
  - `npm run dist:win` — build Windows NSIS installer
  - `npm run dist:linux` — build Linux AppImage + deb
  - `npm run dist:dir` — unpacked directory build for smoke verification
- **Hygiene:** Exclude `docs/`, `tests/`, `.git/`, and dev configs from packaged app resources; include app icon assets and verify `asar` unpacks nothing unexpected.

---

## 2. Documentation & Setup Guide (`README.md`)

Clear plain-English setup and operations guide covering:
1. **What WorldPass Does** (3 moving parts: Desktop App, Cloudflare R2, shared `playit.gg` tunnel).
2. **One-Time Cloudflare R2 Setup** (create bucket, create R2 API token with read/write scoped to bucket, find Account ID).
3. **One-Time `playit.gg` Setup** (install `playit`, obtain shared tunnel secret key).
4. **Creating & Sharing a `.worldpass` Invite** (file export or `WP1.<code>` copy-paste, minimum 8-char passphrase).
5. **Friend Onboarding** (~2-minute flow: install app, import invite, select `server.jar` folder).
6. **Troubleshooting** (Linux keyring/`safeStorage` requirements, `Retry Upload` recovery, conflict `.bak` folders, drift warnings, `playit`/`java` not found).
7. **Developer Guide** (`npm install`, `npm run dev`, `npm test`, `npm run typecheck`, `npm run lint`, `npm run build`, `npm run dist:linux` / `dist:win`).

---

## 3. Final End-to-End Verification Pass

- Verify full automated test suite across all layers (shared schemas, invite crypto, R2/in-memory storage, lock manager, sync/tar safety, process runners, secret store, `HostController`, IPC, React UI).
- Verify clean production build (`electron-vite build`) and unpacked packaging check (`npm run dist:dir` on host OS).
- Verify zero TypeScript errors, zero ESLint errors, formatting clean, and no hardcoded secrets or unredacted keys in repo/logs.
- Publish release readiness checklist documenting what requires manual verification on physical Windows/Linux hosts with live R2 and `playit.gg` credentials.

---

## 4. Sprint 5 Task Breakdown (3 Tasks)

1. **Task 1 — `electron-builder` Config & Icons (Windows NSIS + Linux AppImage/deb)**
2. **Task 2 — Plain-English `README.md` (R2, `playit.gg`, `.worldpass`, Troubleshooting, Dev Guide)**
3. **Task 3 — Final Verification Pass & Release Checklist**

---

## 5. Definition of Done

- All 3 task branches pass blind per-task QA (`flash` tier)
- Merged into `sprint/5-packaging-qa`
- Final Integration QA (`inherit` tier) passes `typecheck`, `lint`, `format:check`, `test`, `build`, and host-OS `dist:dir` check
- Merged into `main`
