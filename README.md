# WorldPass

**Serverless peer-hosted Minecraft Java world sharing for friend groups.**

WorldPass lets anyone in your friend group spin up your shared Minecraft server on their own PC—no paid monthly server hosting, no router port forwarding, and no accidental duplicate worlds or overwritten saves.

---

## 1. What WorldPass Does

Instead of paying for a 24/7 cloud VPS or trusting one person's PC to always be online, WorldPass coordinates three simple moving parts:

1. **WorldPass Desktop App** — An Electron + React desktop app that manages distributed world locks, downloads/uploads world snapshots, runs your local Minecraft Java server (`nogui`), and manages the tunnel lifecycle from one dashboard.
2. **Cloudflare R2** — Shared S3-compatible object storage (with a generous free tier) that holds the distributed world lock, compressed `.tar.gz` world snapshots, snapshot manifest, and world metadata.
3. **Shared `playit.gg` Tunnel** — Gives your friends one stable Minecraft Java server address without opening router ports, no matter which friend is currently hosting.

### Built-in Safety Mechanisms

- **120-second R2 lease lock with 30-second heartbeats & epoch fencing:** Only one friend can hold the world lock at a time. While you host, WorldPass renews a `120s` lease every `30s` and tags each lock takeover with an incrementing fencing epoch (`Epoch #1`, `#2`, ...) so a stale host can never overwrite newer cloud progress.
- **Automatic snapshot retention (up to 10 unpinned snapshots):** Every clean **Stop & Upload** flushes Minecraft saves (`save-off` -> `save-all flush` -> `save-on`), archives the world, verifies its SHA-256 checksum, and prunes older unpinned snapshots beyond `10`. Any snapshot you **Pin** in the **Snapshots** view is exempt from retention pruning.
- **Safe Close Guard & System Tray:** Closing the window while `hosting`, `stopping`, `uploading`, or `upload_failed` triggers a Close Guard prompt letting you **Hide to Tray** (keeping the server and lock heartbeat alive) or **Stop & Upload** before exiting.

---

## 2. One-Time Cloudflare R2 Setup

One person in the group sets up a free Cloudflare R2 bucket to store the world snapshots and lock file:

1. Create or sign in to a [Cloudflare](https://dash.cloudflare.com/) account and open **R2 Object Storage** in the sidebar.
2. Click **Create bucket**, enter a bucket name (for example, `worldpass-minecraft`), and create the bucket.
3. Go to **R2 Object Storage -> Manage R2 API Tokens** and click **Create API Token** (or **Create User API Token**).
4. Set permissions to **Object Read & Write** and **scope the token specifically to your world bucket** (do not grant account-wide admin access to all buckets).
5. Copy and save these four values:
   - **Account ID** (shown in the R2 overview sidebar / S3 endpoint URL)
   - **Bucket Name** (e.g. `worldpass-minecraft`)
   - **Access Key ID**
   - **Secret Access Key**

> **Security note:** WorldPass never writes R2 access keys or tunnel keys in plaintext to `config.json`. All secrets are encrypted with your OS keyring (`safeStorage`) and stored in `secrets.enc.json` (`0600` permissions on Linux).

---

## 3. One-Time `playit.gg` Setup

A shared `playit.gg` tunnel lets every host reuse the same Minecraft server address so friends never need to update their multiplayer server entry.

1. Create a free account at [playit.gg](https://playit.gg/).
2. Install the **`playit` CLI agent** on each host machine and verify `playit --version` works in a terminal (or note its executable path).
3. In the `playit.gg` dashboard, create an agent and add a **Minecraft Java (TCP)** tunnel pointing to local port `25565`. Note the generated public tunnel address (for example, `your-world.gl.joinmc.link`).
4. Copy the agent's **shared tunnel secret key** (`playitSecretKey`) from `playit.gg`.

- **Optional for LAN-only play:** If you only play on a local network (or already run `playit` separately), the tunnel secret key is optional.
- **Secret handling:** WorldPass stores the `playit.gg` secret key encrypted via your OS keyring (`safeStorage`) and automatically replaces every literal occurrence of the key with `[REDACTED]` in logs and error messages.

---

## 4. Creating & Sharing a `.worldpass` Invite

Once the world creator has configured the world in WorldPass (via **Settings & Onboarding -> Profile & Worlds -> Add World** and saved credentials), you can onboard friends without them ever touching the Cloudflare dashboard:

1. Open **Settings & Onboarding** and switch to the **`.worldpass Invite Export`** tab.
2. Select the world under **World to Export**.
3. Enter an **Encryption Passphrase** (minimum **8 characters**). WorldPass encrypts the R2 credentials and optional `playit.gg` secret key using **`AES-256-GCM`** with a **`scrypt`** key derivation function.
4. Click **Generate Invite**.
5. Share the invite using either option:
   - Click **Copy Invite Code** to copy the `WP1.<code>` string.
   - Click **Save .worldpass File** to download a `<worldId>.worldpass` file.

> **Best practice:** Send the `.worldpass` file or `WP1.<code>` string in one message (e.g., Discord) and share the **passphrase over a separate channel** (e.g., voice chat or SMS).

---

## 5. Friend Onboarding (~2-Minute Flow)

Once your friend sends you an invite and passphrase, getting ready to host takes about two minutes:

1. **Install prerequisites:**
   - Install **WorldPass** (Windows NSIS `.exe` installer, or Linux `AppImage` / `.deb`).
   - Install **Java** matching your Minecraft server version (e.g., OpenJDK 21 for modern Minecraft).
   - Install the **`playit` CLI** so it is available on your `PATH` (or configure its custom path later in Settings).
2. **Import the invite:**
   - Open WorldPass and go to **Settings & Onboarding -> `.worldpass Invite Import`**.
   - Paste the `WP1.<code>` string or click **Pick .worldpass File** to choose the `.worldpass` file.
   - Enter the **Invite Passphrase**.
   - Choose your **Destination Server Directory** (click **Browse Destination**).
   - Click **Import Invite**. WorldPass validates the invite, stores the secrets in your OS keyring, and selects the world as active.
3. **Prepare your server folder:**
   - Place your matching `server.jar` in the selected folder (and copy the matching `mods/` folder if you are playing modded Minecraft). WorldPass syncs world saves and server JSON lists (`whitelist.json`, `ops.json`, `banned-players.json`, `banned-ips.json`) via R2—not `server.jar` or `mods/`.
4. **Start Hosting:**
   - Open **Dashboard** and click **Start Hosting**.
   - If `eula.txt` is missing or not accepted yet, WorldPass opens the **Accept Minecraft EULA** dialog—click **Accept EULA** to write `eula=true` and continue.
   - Once running, share or copy the **Server Address & Tunnel** endpoint from the Dashboard so friends can join.
   - When you finish playing, click **Stop & Upload** so your latest world changes are saved to R2 and the lock is released.

---

## 6. Troubleshooting

### Linux Keyring / `safeStorage` (`KEYRING_UNAVAILABLE`)

WorldPass refuses to fall back to plaintext secret storage. On Linux, Electron's `safeStorage` requires an unlocked system keyring service (`libsecret` via **GNOME Keyring** or **KWallet**).

- **Standard desktop environments (GNOME / KDE):** Ensure `gnome-keyring` (or `kwallet`) is installed, running, and unlocked on login.
- **Minimal window managers / headless setups (i3, Sway, Hyprland, etc.):** Start a D-Bus session and unlock `gnome-keyring-daemon` (for example via `gnome-keyring-daemon --start --components=secrets` and PAM/login unlock) before launching WorldPass.

### `Retry Upload` Recovery (`upload_failed` / `UPLOAD_FAILED`)

If your internet drops or Cloudflare R2 errors out while uploading a snapshot after stopping the Minecraft server:

- **Your local world is safe** in your server directory.
- **Your R2 lock stays held** so another friend cannot accidentally boot an older cloud snapshot and overwrite your session.
- Once your internet connection or R2 access recovers, click **Retry Upload** on the Dashboard (or in the **World Upload Failed — Lock Safely Held** modal) to finish uploading and release the lock.

### Conflict `.bak` Folders (`conflict` / `CONFLICT_REQUIRED`)

If your local world state differs from the latest snapshot in R2 when you click **Start Hosting**, WorldPass pauses in the `conflict` state and opens the **Local & Cloud Worlds Differ** dialog:

- **`Use Cloud (backs up local to .bak)`**: Downloads the latest cloud snapshot. Before replacing any existing local world directories (`world`, `world_nether`, `world_the_end`, etc.) or server JSON files, WorldPass automatically moves them to timestamped backup paths (`<name>.bak-<timestamp>`) in your server folder so local data is never silently lost.
- **`Keep Local`**: Keeps your local files on disk and launches with them, overwriting the cloud state on your next **Stop & Upload**.

### Drift Warnings (`drift` / `DRIFT_DETECTED`)

Before starting, WorldPass computes SHA-256 hashes for `server.jar` and every `*.jar` file inside `mods/` (while **ignoring `server.properties`** so host-local settings never trigger false alarms) and compares them against the last host's metadata:

- **When to stop and sync first:** If `server.jar` changed or mods were added, removed, or changed unexpectedly, click **Cancel** in the **server.jar or Mods Drift Detected** dialog and sync your `server.jar` / `mods/` folder with your friends to avoid corrupted modded chunks.
- **When to proceed:** If you intentionally updated a server-side optimization or utility mod (or matched your friends' update), click **Continue Anyway**.

### `java` or `playit` Not Found (`JAVA_NOT_FOUND` / `PLAYIT_NOT_FOUND`)

If WorldPass cannot find `java` or `playit` on your system `PATH`:

- Verify `java -version` and `playit --version` work in a terminal.
- Or open **Settings & Onboarding -> Profile & Worlds**, use **Browse Java** / **Browse playit** (or enter an explicit **Java Path** / **playit.gg Path**) for your world configuration.

### Stuck / Expired Lock & Force Takeover

WorldPass leases automatically expire after **120 seconds** (`LOCK_LEASE_TTL_SECONDS = 120`) if a host crashes or loses power without running **Stop & Upload**.

- **When Force Takeover is safe:** If the Dashboard shows the lock lease countdown as **Expired** (or you have confirmed with your friend that their game/PC crashed and is offline), click **Force Takeover** and confirm the fencing checkbox.
- **How it protects you:** Force Takeover increments the fencing epoch (`Epoch #N -> #N+1`), which invalidates the previous host's lock and causes R2 to reject any late upload from the old session.

---

## 7. Developer Guide

### Prerequisites

- **Node.js** (LTS recommended) and **npm**
- Git

### Common Commands

```bash
# Install dependencies
npm install

# Start Electron + Vite in development mode
npm run dev

# Run the automated test suite (Vitest)
npm test

# Type-check Main, Preload, Renderer, and Shared code
npm run typecheck

# Run ESLint across the repository
npm run lint

# Check Prettier formatting
npm run format:check

# Build production Main, Preload, and Renderer bundles (electron-vite)
npm run build

# Build unpacked app directory for local packaging smoke verification
npm run dist:dir

# Build Linux installers (AppImage + deb)
npm run dist:linux

# Build Windows NSIS installer (.exe)
npm run dist:win
```

> **Note:** Auto-updater support is explicitly **deferred / out of scope for v1** (no code-signing certificates or update feed server are configured in this release).

### Repository Structure

```text
src/
  main/       # Electron main process, HostController, LockManager, R2/memory storage, sync/tar, process runners, IPC & tray
  preload/    # Secure contextBridge preload API exposing typed IPC channels to the renderer
  renderer/   # React 19 UI (Dashboard, Console, Snapshots, Settings & Onboarding, and 7 safety modals)
  shared/     # Shared Zod schemas, constants, typed WorldPassError codes, R2 key helpers, and IPC contracts
tests/        # Vitest unit, integration, IPC, and React Testing Library UI tests
docs/         # Sprint specifications and design prototypes
```
