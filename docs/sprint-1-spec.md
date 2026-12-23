# WorldPass — Sprint 1 Specification (Locked)

**Status:** Locked  
**Sprint:** Sprint 1 — Foundation, Contracts & Crypto (4 tasks)  
**Target Branch:** `main` (sprint integration branch: `sprint/1-foundation`)  
**Remote:** `https://github.com/akkolluru/mine-server.git`  
**Scope Boundary:** Electron IPC channel contracts are **deferred to Sprint 3**. Sprint 1 delivers repo scaffolding, strict shared schemas/types/errors, `.worldpass` invite crypto, and the Cloudflare R2 / S3 storage adapter with an offline in-memory fake for tests.

---

## 1. Architecture & Toolchain

- **Runtime / Package Manager:** Node.js + `npm`
- **App Bundler:** `electron-vite` (Electron + React + TypeScript)
- **Language:** Strict TypeScript (`strict: true`, `noUncheckedIndexedAccess: true`, `exactOptionalPropertyTypes: true` where practical)
- **Validation:** `zod`
- **Storage SDK:** `@aws-sdk/client-s3`
- **Crypto:** Node built-in `node:crypto` (`scrypt` + `aes-256-gcm`, zero native dependencies)
- **Testing:** `vitest` (`vitest run`)
- **Linting & Formatting:** `eslint` + `prettier`

### Directory Layout

```text
src/
  shared/
    constants.ts       # Lock defaults, format versions, limits
    errors.ts          # Typed WorldPassError hierarchy & error codes
    keys.ts            # Slug validation + R2 object key builders
    schemas.ts         # Zod schemas & inferred TS types
    index.ts           # Barrel export
  main/
    index.ts           # Minimal Electron main entry placeholder
    crypto/
      invite.ts        # scrypt + AES-256-GCM .worldpass & WP1.<code> encode/decode
      index.ts
    storage/
      adapter.ts       # StorageAdapter interface & result types
      r2-adapter.ts    # Cloudflare R2 (@aws-sdk/client-s3) implementation
      memory-adapter.ts # Deterministic in-memory StorageAdapter fake for tests
      index.ts
  preload/
    index.ts           # Minimal preload placeholder (IPC deferred to Sprint 3)
  renderer/
    index.html
    src/
      main.tsx         # Minimal React placeholder shell (UI built in Sprint 4)
      App.tsx
tests/
  shared/
    schemas.test.ts
    keys.test.ts
  crypto/
    invite.test.ts
  storage/
    memory-adapter.test.ts
    r2-adapter.test.ts
docs/
  worldpass-deck.html
  worldpass-prototype.html
  sprint-1-spec.md
```

### Standard Verification Scripts (`package.json`)

- `npm run typecheck` — `tsc --noEmit`
- `npm run lint` — `eslint .`
- `npm run format:check` — `prettier --check .`
- `npm test` — `vitest run`
- `npm run build` — `electron-vite build`

---

## 2. Constants & Defaults (`src/shared/constants.ts`)

| Constant | Value | Purpose |
| --- | --- | --- |
| `SCHEMA_VERSION` | `1` | Current schema version for lock, metadata, manifest, and invite envelopes |
| `INVITE_CODE_PREFIX` | `'WP1.'` | Prefix for copy-paste `.worldpass` invite codes |
| `INVITE_MIN_PASSPHRASE_LENGTH` | `8` | Minimum passphrase length (code points / characters) |
| `LOCK_LEASE_TTL_SECONDS` | `120` | Default lock lease duration evaluated against R2 HTTP `Date` |
| `LOCK_HEARTBEAT_INTERVAL_SECONDS` | `30` | Default lease renewal heartbeat interval |
| `LOCK_INITIAL_EPOCH` | `1` | Minimum / initial monotonic fencing epoch |
| `MAX_UNPINNED_SNAPSHOTS` | `10` | Retention limit enforced by Sprint 2 sync engine |
| `DEFAULT_STORAGE_TIMEOUT_MS` | `30_000` | Default timeout per R2/S3 request |
| `SCRYPT_PARAMS` | `{ N: 16384, r: 8, p: 1, keyLen: 32, saltLen: 16 }` | Default KDF parameters embedded in invite envelopes |
| `AES_GCM_IV_LEN` | `12` | AES-256-GCM nonce length in bytes |
| `AES_GCM_TAG_LEN` | `16` | AES-256-GCM authentication tag length in bytes |

---

## 3. Multi-World R2 Bucket Key Layout (`src/shared/keys.ts`)

Every `worldId` MUST match the slug pattern:

```text
/^[a-z0-9][a-z0-9-]{0,62}$/
```

Invalid `worldId` or `snapshotId` values throw `ValidationError` (never silently sanitize into colliding keys).

Key builders:

- `worlds/<worldId>/lock.json`
- `worlds/<worldId>/metadata.json`
- `worlds/<worldId>/snapshots/manifest.json`
- `worlds/<worldId>/snapshots/<snapshotId>.tar.gz`

`snapshotId` MUST also be path-safe (`/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,126}$/`, rejecting `/`, `\`, and `..`).

---

## 4. Data Models & Zod Contracts (`src/shared/schemas.ts`)

All top-level persisted JSON objects include `schemaVersion: z.literal(1)`.

### 4.1 Primitives
- `WorldIdSchema`: slug string matching `/^[a-z0-9][a-z0-9-]{0,62}$/`
- `SnapshotIdSchema`: path-safe ID matching `/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,126}$/`
- `Sha256HexSchema`: lowercase 64-char hex string `/^[a-f0-9]{64}$/`
- `IsoTimestampSchema`: ISO 8601 datetime string (`z.string().datetime({ offset: true })`)
- `EpochSchema`: positive integer (`z.number().int().min(1)`)

### 4.2 Drift Fingerprint (`DriftFingerprintSchema`)
Hashes `server.jar` SHA-256 + sorted `mods/*.jar` SHA-256 hashes (explicitly ignores `server.properties`):
- `serverJarSha256`: `Sha256HexSchema`
- `mods`: array of `{ filename: string, sha256: Sha256HexSchema }` sorted deterministically by `filename` (POSIX lexicographical order)

### 4.3 Distributed Lock (`LockFileSchema`)
- `schemaVersion`: `1`
- `worldId`: `WorldIdSchema`
- `epoch`: `EpochSchema` (monotonic fencing counter, >= 1)
- `ownerId`: non-empty string (unique client instance ID)
- `ownerName`: non-empty display name string
- `leaseExpiresAt`: `IsoTimestampSchema` (compared strictly against R2 HTTP `Date`)
- `updatedAt`: `IsoTimestampSchema`
- `state`: `'hosting' | 'uploading' | 'releasing'`

### 4.4 World Metadata (`WorldMetadataSchema`)
- `schemaVersion`: `1`
- `worldId`: `WorldIdSchema`
- `displayName`: non-empty string
- `latestSnapshotId`: `SnapshotIdSchema | null`
- `latestEpoch`: `EpochSchema | 0`
- `driftFingerprint`: `DriftFingerprintSchema | null`
- `updatedAt`: `IsoTimestampSchema`

### 4.5 Snapshot Manifest (`SnapshotEntrySchema` & `SnapshotManifestSchema`)
`SnapshotEntrySchema`:
- `snapshotId`: `SnapshotIdSchema`
- `epoch`: `EpochSchema`
- `createdAt`: `IsoTimestampSchema`
- `createdBy`: non-empty string
- `sizeBytes`: non-negative integer
- `sha256`: `Sha256HexSchema`
- `pinned`: `boolean`
- `note`: optional string (max 280 chars)
- `driftFingerprint`: `DriftFingerprintSchema | null`

`SnapshotManifestSchema`:
- `schemaVersion`: `1`
- `worldId`: `WorldIdSchema`
- `snapshots`: `SnapshotEntrySchema[]` (newest first by convention)
- `updatedAt`: `IsoTimestampSchema`

### 4.6 `.worldpass` Invite Payload & Envelope
`InvitePayloadSchema` (decrypted contents):
- `schemaVersion`: `1`
- `worldId`: `WorldIdSchema`
- `worldDisplayName`: non-empty string
- `r2`:
  - `accountId`: non-empty string
  - `bucket`: non-empty string
  - `accessKeyId`: non-empty string
  - `secretAccessKey`: non-empty string
- `playitSecretKey`: non-empty string (optional/nullable if not configured yet)
- `createdAt`: `IsoTimestampSchema`

`InviteEnvelopeSchema` (encrypted outer JSON stored in `.worldpass` file and base64url-encoded inside `WP1.<code>`):
- `schemaVersion`: `1`
- `cipher`: `'aes-256-gcm'`
- `kdf`:
  - `algorithm`: `'scrypt'`
  - `N`: positive integer power of 2
  - `r`: positive integer
  - `p`: positive integer
  - `salt`: base64 string
- `iv`: base64 string (12 bytes decoded)
- `tag`: base64 string (16 bytes decoded)
- `ciphertext`: base64 string

### 4.7 Local Config (`LocalConfigSchema`)
Non-secret config + reference shape for `safeStorage`-backed secrets (Electron `safeStorage` wrapper itself is implemented in Sprint 3):
- `schemaVersion`: `1`
- `clientId`: non-empty string
- `displayName`: non-empty string
- `activeWorldId`: `WorldIdSchema | null`
- `worlds`: array of `{ worldId: WorldIdSchema, serverDir: string, javaPath?: string }`

---

## 5. Error Hierarchy (`src/shared/errors.ts`)

Base class `WorldPassError extends Error` with typed `code: WorldPassErrorCode` and optional `cause?: unknown`:

- `VALIDATION_ERROR` — Zod parse failure, invalid `worldId`/`snapshotId`
- `INVALID_INVITE_FORMAT` — Malformed JSON, missing `WP1.` prefix, invalid base64url, or invalid envelope structure
- `UNSUPPORTED_VERSION` — `schemaVersion !== 1` or unsupported cipher/KDF algorithm
- `PASSPHRASE_TOO_SHORT` — Passphrase shorter than 8 characters
- `DECRYPTION_FAILED` — Wrong passphrase or tampered ciphertext/IV/tag
- `STORAGE_NOT_FOUND` — HTTP 404 / `NoSuchKey`
- `STORAGE_PRECONDITION_FAILED` — HTTP 412 (`If-Match` / `If-None-Match` mismatch)
- `STORAGE_TIMEOUT` — Request aborted due to timeout
- `STORAGE_ERROR` — Other R2/S3 transport or service error

---

## 6. `.worldpass` Invite Crypto (`src/main/crypto/invite.ts`)

- **Same envelope for both formats:**
  - `.worldpass` file: UTF-8 JSON matching `InviteEnvelopeSchema`.
  - Copy-paste invite code: `WP1.<base64url(JSON)>` where the decoded UTF-8 JSON matches the exact same `InviteEnvelopeSchema`.
- **Encryption (`encryptInvite(payload, passphrase)` / `encodeInviteCode(payload, passphrase)`):**
  - Validates `payload` against `InvitePayloadSchema`.
  - Rejects passphrases shorter than `INVITE_MIN_PASSPHRASE_LENGTH` (8) with `PASSPHRASE_TOO_SHORT`.
  - Generates fresh random 16-byte salt and 12-byte IV via `crypto.randomBytes`.
  - Derives 32-byte key via `crypto.scrypt` using `SCRYPT_PARAMS`.
  - Encrypts UTF-8 JSON payload with `aes-256-gcm` and stores 16-byte auth tag.
- **Decryption (`decryptInvite(envelopeOrJson, passphrase)` / `decodeInviteCode(code, passphrase)`):**
  - Validates `WP1.` prefix for invite codes (`INVALID_INVITE_FORMAT` if missing/corrupt).
  - Parses JSON and checks `schemaVersion` / `cipher` / `kdf.algorithm` (`UNSUPPORTED_VERSION` on mismatch).
  - Re-derives key using the envelope's embedded `kdf` parameters.
  - Verifies GCM auth tag; any auth failure throws `DECRYPTION_FAILED` (never leaks raw crypto internals).
  - Validates decrypted JSON against `InvitePayloadSchema`.

---

## 7. R2 / S3 Storage Adapter (`src/main/storage/`)

### 7.1 `StorageAdapter` Interface (`adapter.ts`)
- `getObject(key: string, options?: RequestOptions): Promise<GetObjectResult>`
  - Returns `{ body: Uint8Array, etag: string, serverDate: Date, contentType?: string }`
  - Throws `STORAGE_NOT_FOUND` if missing
- `headObject(key: string, options?: RequestOptions): Promise<HeadObjectResult>`
  - Returns `{ etag: string, contentLength: number, serverDate: Date, contentType?: string }`
  - Throws `STORAGE_NOT_FOUND` if missing
- `putObject(key: string, body: Uint8Array, options?: PutObjectOptions): Promise<PutObjectResult>`
  - `PutObjectOptions`: `{ contentType?: string, ifMatch?: string, ifNoneMatch?: string, signal?: AbortSignal, timeoutMs?: number }`
  - Returns `{ etag: string, serverDate: Date }`
  - Throws `STORAGE_PRECONDITION_FAILED` on HTTP 412 / `PreconditionFailed`
- `deleteObject(key: string, options?: RequestOptions): Promise<{ serverDate: Date }>`
- `listObjects(prefix: string, options?: RequestOptions): Promise<ListObjectsResult>`
  - Returns `{ keys: Array<{ key: string, sizeBytes: number, etag: string, lastModified?: Date }>, serverDate: Date }`
  - Handles pagination internally via `ContinuationToken`
- `getServerTime(options?: RequestOptions): Promise<Date>`
  - Queries R2 server clock from HTTP `Date` header (never falls back silently to local `new Date()` when header is absent—throws `STORAGE_ERROR` instead).

### 7.2 `R2StorageAdapter` (`r2-adapter.ts`)
- Backed by `@aws-sdk/client-s3` (`S3Client`)
- Configured with `region: 'auto'`, `endpoint: https://<accountId>.r2.cloudflarestorage.com`, `forcePathStyle: false`
- Supports injectable `S3Client` (or mock sender) for deterministic unit testing
- Enforces request timeout (default `30_000ms`) via `AbortController` composed with any caller `AbortSignal`
- Maps AWS SDK / HTTP errors into `WorldPassError` codes (`STORAGE_NOT_FOUND`, `STORAGE_PRECONDITION_FAILED`, `STORAGE_TIMEOUT`, `STORAGE_ERROR`)
- Extracts HTTP `Date` header via S3 middleware or response metadata; normalizes quoted ETags consistently

### 7.3 `InMemoryStorageAdapter` (`memory-adapter.ts`)
- Deterministic offline implementation of `StorageAdapter` for Sprint 1 & Sprint 2 tests
- Tracks objects, byte copies (no caller mutation aliasing), ETags, and supports configurable clock function `now: () => Date` for deterministic lease TTL tests
- Enforces `ifMatch` and `ifNoneMatch: '*'` semantics matching S3/R2 (throwing `STORAGE_PRECONDITION_FAILED`)
- Handles prefix listing and `STORAGE_NOT_FOUND`

---

## 8. Sprint 1 Task Breakdown (4 Tasks)

1. **Task 1 — Repo & Toolchain Setup**
   - Initialize `package.json`, `electron-vite` config, strict `tsconfig.json`, `eslint`, `prettier`, `vitest`, and minimal `src/main`, `src/preload`, `src/renderer` placeholders.
   - **Acceptance:** `npm run typecheck`, `npm run lint`, `npm run format:check`, `npm test`, and `npm run build` all pass cleanly.

2. **Task 2 — Shared Contracts, Zod Schemas, Keys & Errors**
   - Implement `src/shared/{constants,errors,keys,schemas,index}.ts` + comprehensive unit tests in `tests/shared/`.
   - **Acceptance:** Valid/invalid fixtures covered for every schema, slug/key traversal rejection tested, drift fingerprint ordering validated, all verification commands pass.

3. **Task 3 — `.worldpass` Invite Crypto (`scrypt` + AES-256-GCM)**
   - Implement `src/main/crypto/{invite,index}.ts` + unit tests in `tests/crypto/`.
   - **Acceptance:** Round-trip `.worldpass` JSON and `WP1.<base64url>` code tests pass; wrong passphrase, tampered ciphertext/IV/tag, short passphrase (< 8 chars), missing prefix, and unsupported version all throw exact `WorldPassErrorCode`s.

4. **Task 4 — Cloudflare R2 / S3 Storage Adapter & In-Memory Fake**
   - Implement `src/main/storage/{adapter,r2-adapter,memory-adapter,index}.ts` + unit tests in `tests/storage/`.
   - **Acceptance:** `InMemoryStorageAdapter` tests cover CRUD, `ifMatch`, `ifNoneMatch: '*'`, pagination/prefix listing, byte isolation, and injectable clock. `R2StorageAdapter` tests (with mocked `S3Client`) cover endpoint/region config, conditional headers, HTTP `Date` extraction, pagination, timeout mapping, 404 → `STORAGE_NOT_FOUND`, and 412 → `STORAGE_PRECONDITION_FAILED`.

---

## 9. Definition of Done (Sprint 1 Gate)

- All 4 task branches pass blind per-task QA (`flash` tier)
- All 4 task branches merged into `sprint/1-foundation`
- Final Integration QA (`inherit` tier) passes:
  - `npm run typecheck`
  - `npm run lint`
  - `npm run format:check`
  - `npm test`
  - `npm run build`
- Merged into `main`
