# WorldPass — Sprint 2 Specification (Locked)

**Status:** Locked  
**Sprint:** Sprint 2 — Distributed Locking & Sync Engine (2 tasks)  
**Target Branch:** `main` (sprint integration branch: `sprint/2-lock-sync`)  
**Depends On:** Sprint 1 (`src/shared/*`, `src/main/storage/*`)

---

## 1. Distributed Lock Manager (`src/main/lock/lock-manager.ts`)

### 1.1 Core Guarantees
- **Fencing Epoch:** Monotonic positive integer (`epoch >= 1`). Every new acquire increments `epoch` (`prevEpoch + 1`, or `1` when no lock exists).
- **Clock Source:** Lease expiry is **always** evaluated against R2 HTTP `Date` (`serverDate` from `StorageAdapter`), **never** against the local system clock.
- **Conditional Writes:**
  - Fresh lock (no object exists): `putObject(lockKey, bytes, { ifNoneMatch: '*' })`.
  - Takeover or renewal or release: `putObject(lockKey, bytes, { ifMatch: currentEtag })` (or conditional delete/release verifying `epoch` & `ownerId`).
  - HTTP 412 (`STORAGE_PRECONDITION_FAILED`) indicates a lost race; caller must never retry blindly without re-reading lock state and verifying fencing `epoch`.

### 1.2 Operations
- `acquire(options?: { force?: boolean })`:
  - Reads `lock.json` via `getObject`.
  - If `STORAGE_NOT_FOUND`: creates lock with `epoch: LOCK_INITIAL_EPOCH` (`1`), `state: 'hosting'`, `leaseExpiresAt = serverDate + 120s`, using `ifNoneMatch: '*'`.
  - If exists and owned by this `ownerId`: renews only if caller expects ownership or returns active lease error appropriately.
  - If exists and owned by another `ownerId`:
    - If `serverDate > lock.leaseExpiresAt` (expired): auto-takeover with `epoch = lock.epoch + 1` using `ifMatch: etag`.
    - If active and `force !== true`: throws typed `LOCK_HELD_BY_OTHER` error containing `{ ownerName, epoch, leaseExpiresAt, serverDate }`.
    - If active and `force === true`: explicit Force Takeover with `epoch = lock.epoch + 1` using `ifMatch: etag`.
- `heartbeat(lease)`:
  - Verifies local lease `epoch` and `ownerId` still match remote lock; updates `leaseExpiresAt = serverDate + 120s` using `ifMatch: lease.etag`.
  - If remote `epoch > lease.epoch` or `ownerId` changed or HTTP 412 occurs: marks lease **fenced/revoked** and throws `LOCK_LOST` immediately so the host stops uploading/overwriting.
- `setState(lease, state: 'hosting' | 'uploading' | 'releasing')`:
  - Updates lock state using `ifMatch: lease.etag` and refreshes `leaseExpiresAt`.
- `release(lease)`:
  - Re-reads lock, confirms `ownerId` and `epoch` match, then deletes `lock.json` (never deletes a newer host's lock).

### 1.3 Heartbeat Scheduler
- Uses `LOCK_HEARTBEAT_INTERVAL_SECONDS` (`30s`) timer, unref'd or cleanly stoppable via `stop()`.
- Exposes `onLockLost(callback)` so Sprint 3's `HostController` can warn/halt safely if fenced.

---

## 2. Snapshot & Sync Engine (`src/main/sync/`)

### 2.1 Drift Fingerprint (`src/main/sync/drift.ts`)
- Computes `DriftFingerprint`:
  - `serverJarSha256`: streaming SHA-256 of `<serverDir>/server.jar` (throws typed error if missing).
  - `mods`: if `<serverDir>/mods` exists, hashes every `*.jar` file inside it and sorts deterministically by POSIX `filename`.
  - Explicitly **ignores** `server.properties`.
- `compareDrift(local, remote)` returns `{ matches: boolean, jarChanged: boolean, addedMods: string[], removedMods: string[], changedMods: string[] }`.

### 2.2 Snapshot Contents (`src/main/sync/snapshot.ts`)
- Parses `level-name` from `<serverDir>/server.properties` (defaults to `'world'` if absent or blank).
- Includes only:
  - `<level-name>/`
  - `<level-name>_nether/` (if present)
  - `<level-name>_the_end/` (if present)
  - `whitelist.json`, `ops.json`, `banned-players.json`, `banned-ips.json` (each if present)
- Explicitly **excludes** `server.jar`, `mods/`, `logs/`, `cache/`, `libraries/`, `crash-reports/`.

### 2.3 Archive Engine & Cross-Platform Safety (`tar` npm package)
- Uses `tar` (`portable: true`, POSIX `/` entry paths).
- **Pre-extraction validation (before modifying disk):**
  - Rejects any entry that is absolute (`/` or Windows drive letter `C:`), contains `..` path traversal segments (zip-slip), or is a symlink/hardlink/device/FIFO.
  - Detects **case-insensitive filename collisions** across all archive entries (e.g. `World/Foo.dat` vs `World/foo.dat`) and aborts before extracting on Windows/Linux safety check.
  - Extracts into a temporary sibling staging directory before swapping into place.

### 2.4 Conflict Recovery (`.bak` Backup)
- Before extracting a cloud snapshot over an existing local world ("Use Cloud"), renames existing target world folder(s) to `<name>.bak-<ISO-safe-timestamp>` so local progress is never destroyed.

### 2.5 Upload, Download & Pinned Retention
- **Upload (`uploadSnapshot`):**
  1. Verifies lock lease is still held and not fenced (`epoch` matches).
  2. Streams archive to temp file, computes SHA-256 and `sizeBytes`.
  3. Uploads `worlds/<worldId>/snapshots/<snapshotId>.tar.gz`.
  4. Re-checks lock fencing before updating `manifest.json` and `metadata.json` (`ifMatch` on manifest/metadata ETags).
  5. **Only after** snapshot upload + manifest + metadata commit succeed: prunes oldest **unpinned** snapshots beyond `MAX_UNPINNED_SNAPSHOTS` (`10`). Pinned snapshots are **never** auto-pruned.
  6. Deletion failures during pruning are logged/returned as non-fatal warnings and never fail the already-committed snapshot.
- **Pin / Unpin (`setSnapshotPinned(worldId, snapshotId, pinned)`):**
  - Updates `manifest.json` using `ifMatch` retry guard (no full re-upload required).
- **Download (`downloadSnapshot`):**
  - Streams snapshot to temp file, verifies SHA-256 matches manifest entry before extracting (deletes temp file and throws `SNAPSHOT_CHECKSUM_MISMATCH` on mismatch).

---

## 3. Sprint 2 Task Breakdown (2 Tasks)

1. **Task 1 — Distributed Lock Manager & Heartbeat**
   - Implement `src/main/lock/{lock-manager,index}.ts` + tests using `InMemoryStorageAdapter` with injectable clock.
   - **Acceptance:** Covers fresh acquire (`epoch: 1`), active-lock rejection (`LOCK_HELD_BY_OTHER`), R2-clock expiry auto-takeover (`epoch + 1`), explicit Force Takeover (`epoch + 1`), concurrent race 412 handling, heartbeat renewal, fenced/lost-lock detection, and safe release that never deletes a newer host's lock.

2. **Task 2 — Drift Fingerprint, Safe `tar.gz` Archive & Sync Engine**
   - Implement `src/main/sync/{drift,archive,snapshot,index}.ts` + unit tests.
   - **Acceptance:** Covers `level-name` parsing + JSON include/exclude rules, drift comparison (ignoring `server.properties`), zip-slip/absolute/symlink rejection, case-collision rejection, `.bak-<timestamp>` backup before extract, SHA-256 verification on download, pinned retention (>10 unpinned pruned *only after* manifest commit, pinned never pruned), and all Sprint 1 verification commands passing.

---

## 4. Definition of Done

- Both task branches pass blind per-task QA (`flash` tier)
- Merged into `sprint/2-lock-sync`
- Final Integration QA (`inherit` tier) passes `typecheck`, `lint`, `format:check`, `test`, `build`
- Merged into `main`
