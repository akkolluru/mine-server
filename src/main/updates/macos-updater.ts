import { execFile, spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { WorldPassError, isWorldPassError } from '../../shared/errors';
import type { IpcUpdateProgress } from '../../shared/ipc';
import { isAllowedGitHubDownloadUrl } from './github-updater';

const execFileAsyncDefault = promisify(execFile);

const DEFAULT_CHECKSUM_TIMEOUT_MS = 15_000;
const DEFAULT_DOWNLOAD_TIMEOUT_MS = 10 * 60 * 1000;
const SHA256_LINE_REGEX = /^([0-9a-fA-F]{64})\s+\*?(.+)$/;

export type ExecFileImpl = (
  file: string,
  args: readonly string[],
) => Promise<{ stdout: string; stderr: string }>;

export type AccessImpl = (targetPath: string, mode: number) => Promise<void>;

export type SpawnImpl = (
  command: string,
  args: readonly string[],
  options: SpawnOptions,
) => Pick<ChildProcess, 'unref'>;

export interface DownloadAndStageMacUpdateOptions {
  readonly zipUrl: string;
  readonly zipName: string;
  readonly checksumUrl: string;
  readonly onProgress?: (progress: IpcUpdateProgress) => void;
  readonly fetchImpl?: typeof fetch;
  readonly execFileImpl?: ExecFileImpl;
  readonly tmpDir?: string;
  readonly checksumTimeoutMs?: number;
  readonly downloadTimeoutMs?: number;
}

export interface StagedMacUpdate {
  readonly stagedAppPath: string;
  readonly stagingDir: string;
}

export interface MacUpdateScriptParams {
  readonly currentAppPath: string;
  readonly stagedAppPath: string;
  readonly stagingDir: string;
  readonly pid: number;
}

export interface SpawnMacUpdateHelperParams extends MacUpdateScriptParams {
  readonly tmpDir?: string;
  readonly spawnImpl?: SpawnImpl;
}

/**
 * Resolves the enclosing macOS `.app` bundle path from an executable path
 * (e.g. `/Applications/WorldPass.app/Contents/MacOS/WorldPass` -> `/Applications/WorldPass.app`).
 *
 * Returns `null` if `execPath` is not inside an `.app` bundle or if the bundle
 * resides under `/Volumes/` (e.g., running directly from a mounted `.dmg`).
 */
export function resolveCurrentMacAppBundlePath(execPath: string): string | null {
  const trimmed = execPath.trim();
  if (trimmed.length === 0) {
    return null;
  }

  const normalized = path.posix.normalize(trimmed);
  if (!normalized.startsWith('/')) {
    return null;
  }

  let outermostApp: string | null = null;
  let current = normalized;

  while (true) {
    if (current.toLowerCase().endsWith('.app')) {
      outermostApp = current;
    }

    const parent = path.posix.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }

  if (outermostApp === null) {
    return null;
  }

  if (outermostApp === '/Volumes' || outermostApp.startsWith('/Volumes/')) {
    return null;
  }

  return outermostApp;
}

/**
 * Checks whether the given macOS `.app` bundle path can be replaced in place
 * (not null, not on `/Volumes/`, and parent directory is writable).
 */
export async function canSelfUpdateMacApp(
  appPath: string | null,
  accessImpl: AccessImpl = (targetPath, mode) => fs.promises.access(targetPath, mode),
): Promise<boolean> {
  if (appPath === null) {
    return false;
  }

  const trimmed = appPath.trim();
  if (trimmed.length === 0) {
    return false;
  }

  const normalized = path.posix.normalize(trimmed);
  if (
    !normalized.startsWith('/') ||
    normalized === '/Volumes' ||
    normalized.startsWith('/Volumes/')
  ) {
    return false;
  }

  const parentDir = path.posix.dirname(normalized);
  try {
    await accessImpl(parentDir, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Parses a standard `SHA256SUMS.txt` manifest and returns the lowercase
 * 64-character hex digest for `targetFileName`, or `null` if not found.
 */
export function parseSha256Sums(content: string, targetFileName: string): string | null {
  const normalizedTarget = targetFileName.trim().replace(/^\.\//, '');
  if (normalizedTarget.length === 0) {
    return null;
  }

  const lines = content.split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.length === 0) {
      continue;
    }

    const match = SHA256_LINE_REGEX.exec(trimmed);
    if (match === null) {
      continue;
    }

    const digest = match[1];
    const fileName = match[2]?.trim().replace(/^\.\//, '');
    if (digest !== undefined && fileName === normalizedTarget) {
      return digest.toLowerCase();
    }
  }

  return null;
}

function isSafeArchiveFileName(fileName: string): boolean {
  const trimmed = fileName.trim();
  if (trimmed.length === 0 || trimmed === '.' || trimmed === '..') {
    return false;
  }
  if (trimmed.includes('/') || trimmed.includes('\\') || trimmed.includes('\0')) {
    return false;
  }
  return path.basename(trimmed) === trimmed;
}

function parseContentLength(headerValue: string | null): number | null {
  if (headerValue === null) {
    return null;
  }
  const parsed = Number.parseInt(headerValue, 10);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    return null;
  }
  return parsed;
}

/**
 * Downloads, SHA-256 verifies, extracts via `ditto`, and `codesign`-verifies
 * a macOS `.zip` update archive into a temporary staging directory.
 */
export async function downloadAndStageMacUpdate(
  options: DownloadAndStageMacUpdateOptions,
): Promise<StagedMacUpdate> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const execFileImpl: ExecFileImpl =
    options.execFileImpl ??
    (async (file, args) => {
      const result = await execFileAsyncDefault(file, [...args]);
      return { stdout: result.stdout, stderr: result.stderr };
    });
  const tmpDir = options.tmpDir ?? os.tmpdir();
  const checksumTimeoutMs = options.checksumTimeoutMs ?? DEFAULT_CHECKSUM_TIMEOUT_MS;
  const downloadTimeoutMs = options.downloadTimeoutMs ?? DEFAULT_DOWNLOAD_TIMEOUT_MS;

  if (!isAllowedGitHubDownloadUrl(options.zipUrl)) {
    throw new WorldPassError(
      'UPDATE_INSTALL_FAILED',
      'Update archive URL is not an allowed GitHub HTTPS download URL.',
    );
  }

  if (!isAllowedGitHubDownloadUrl(options.checksumUrl)) {
    throw new WorldPassError(
      'UPDATE_INSTALL_FAILED',
      'Checksum manifest URL is not an allowed GitHub HTTPS download URL.',
    );
  }

  if (!isSafeArchiveFileName(options.zipName)) {
    throw new WorldPassError(
      'UPDATE_INSTALL_FAILED',
      `Invalid update archive filename: ${options.zipName}`,
    );
  }

  // 1. Fetch and parse SHA256SUMS.txt
  let checksumResponse: Response;
  try {
    checksumResponse = await fetchImpl(options.checksumUrl, {
      signal: AbortSignal.timeout(checksumTimeoutMs),
    });
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new WorldPassError('UPDATE_INSTALL_FAILED', `Failed to fetch SHA256SUMS.txt: ${detail}`, {
      cause: error,
    });
  }

  if (!checksumResponse.ok) {
    throw new WorldPassError(
      'UPDATE_INSTALL_FAILED',
      `Failed to fetch SHA256SUMS.txt (HTTP ${checksumResponse.status} ${checksumResponse.statusText}).`,
    );
  }

  const checksumText = await checksumResponse.text();
  const expectedSha256 = parseSha256Sums(checksumText, options.zipName);
  if (expectedSha256 === null) {
    throw new WorldPassError(
      'UPDATE_INSTALL_FAILED',
      `SHA256SUMS.txt does not contain an entry for ${options.zipName}.`,
    );
  }

  // 2. Create staging directory
  const stagingDir = await fs.promises.mkdtemp(path.join(tmpDir, 'worldpass-update-'));

  try {
    // 3. Stream download zip while computing SHA-256
    let zipResponse: Response;
    try {
      zipResponse = await fetchImpl(options.zipUrl, {
        signal: AbortSignal.timeout(downloadTimeoutMs),
      });
    } catch (error: unknown) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new WorldPassError(
        'UPDATE_INSTALL_FAILED',
        `Failed to download update archive: ${detail}`,
        { cause: error },
      );
    }

    if (!zipResponse.ok) {
      throw new WorldPassError(
        'UPDATE_INSTALL_FAILED',
        `Failed to download update archive (HTTP ${zipResponse.status} ${zipResponse.statusText}).`,
      );
    }

    if (zipResponse.body === null) {
      throw new WorldPassError(
        'UPDATE_INSTALL_FAILED',
        'Update archive download response had an empty body.',
      );
    }

    const totalBytes = parseContentLength(zipResponse.headers.get('content-length'));
    const zipPath = path.join(stagingDir, options.zipName);
    const hash = crypto.createHash('sha256');
    let bytesDownloaded = 0;

    options.onProgress?.({
      stage: 'downloading',
      percent: totalBytes !== null ? 0 : null,
      bytesDownloaded: 0,
      totalBytes,
    });

    const reader = zipResponse.body.getReader();
    const fileHandle = await fs.promises.open(zipPath, 'w');
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        if (value !== undefined && value.byteLength > 0) {
          hash.update(value);
          await fileHandle.write(value);
          bytesDownloaded += value.byteLength;
          const percent =
            totalBytes !== null
              ? Math.min(100, Math.round((bytesDownloaded / totalBytes) * 100))
              : null;
          options.onProgress?.({
            stage: 'downloading',
            percent,
            bytesDownloaded,
            totalBytes,
          });
        }
      }
    } finally {
      reader.releaseLock();
      await fileHandle.close();
    }

    // 4. Verify SHA-256 digest
    options.onProgress?.({
      stage: 'verifying',
      percent: 100,
      bytesDownloaded,
      totalBytes,
    });

    const actualSha256 = hash.digest('hex').toLowerCase();
    if (actualSha256 !== expectedSha256) {
      throw new WorldPassError(
        'UPDATE_INSTALL_FAILED',
        `SHA-256 mismatch for ${options.zipName}: expected ${expectedSha256}, got ${actualSha256}.`,
      );
    }

    // 5. Extract via ditto
    options.onProgress?.({
      stage: 'extracting',
      percent: null,
    });

    const extractDir = path.join(stagingDir, 'extracted');
    await fs.promises.mkdir(extractDir, { recursive: true });
    await execFileImpl('ditto', ['-xk', zipPath, extractDir]);

    // 6. Locate .app bundle and verify code signature
    const entries = await fs.promises.readdir(extractDir, { withFileTypes: true });
    const appBundles = entries.filter(
      (entry) => entry.isDirectory() && entry.name.toLowerCase().endsWith('.app'),
    );

    const preferredApp =
      appBundles.find((entry) => entry.name.toLowerCase() === 'worldpass.app') ?? appBundles[0];

    if (preferredApp === undefined) {
      throw new WorldPassError(
        'UPDATE_INSTALL_FAILED',
        'Extracted update archive does not contain a macOS .app bundle.',
      );
    }

    const stagedAppPath = path.join(extractDir, preferredApp.name);
    await execFileImpl('codesign', ['--verify', '--deep', '--strict', stagedAppPath]);

    options.onProgress?.({
      stage: 'ready',
      percent: 100,
    });

    return { stagedAppPath, stagingDir };
  } catch (error: unknown) {
    await fs.promises.rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
    if (isWorldPassError(error)) {
      throw error;
    }
    const detail = error instanceof Error ? error.message : String(error);
    throw new WorldPassError('UPDATE_INSTALL_FAILED', `Failed to prepare macOS update: ${detail}`, {
      cause: error,
    });
  }
}

/**
 * Safely quotes a string for POSIX `/bin/sh` single-quoted literals.
 */
export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

/**
 * Builds the detached POSIX shell script that waits for the current app process
 * to exit, atomically swaps the `.app` bundle with rollback on failure, cleans
 * up temporary files, and relaunches the updated app.
 */
export function buildMacUpdateScript(params: MacUpdateScriptParams): string {
  if (!Number.isSafeInteger(params.pid) || params.pid <= 0) {
    throw new WorldPassError(
      'UPDATE_INSTALL_FAILED',
      `Invalid process ID for update helper: ${String(params.pid)}`,
    );
  }

  const targetApp = shellQuote(params.currentAppPath);
  const stagedApp = shellQuote(params.stagedAppPath);
  const stagingDir = shellQuote(params.stagingDir);
  const backupApp = shellQuote(`${params.currentAppPath}.bak-${params.pid}`);

  return [
    '#!/bin/sh',
    'set -eu',
    '',
    `PID=${params.pid}`,
    `TARGET_APP=${targetApp}`,
    `STAGED_APP=${stagedApp}`,
    `STAGING_DIR=${stagingDir}`,
    `BACKUP_APP=${backupApp}`,
    '',
    'i=0',
    'while kill -0 "$PID" 2>/dev/null; do',
    '  i=$((i + 1))',
    '  if [ "$i" -ge 60 ]; then',
    '    break',
    '  fi',
    '  sleep 0.5',
    'done',
    '',
    'mv "$TARGET_APP" "$BACKUP_APP"',
    'if ! mv "$STAGED_APP" "$TARGET_APP"; then',
    '  mv "$BACKUP_APP" "$TARGET_APP" 2>/dev/null || true',
    '  exit 1',
    'fi',
    '',
    'rm -rf "$BACKUP_APP" "$STAGING_DIR" || true',
    'rm -f "$0" || true',
    'open "$TARGET_APP"',
    '',
  ].join('\n');
}

/**
 * Writes the macOS update swap script to a temporary file and spawns it as a
 * detached `/bin/sh` process so it survives the Electron app quitting.
 */
export async function spawnMacUpdateHelper(params: SpawnMacUpdateHelperParams): Promise<string> {
  const scriptContent = buildMacUpdateScript(params);
  const tmpDir = params.tmpDir ?? os.tmpdir();
  const spawnImpl: SpawnImpl = params.spawnImpl ?? spawn;

  const scriptPath = path.join(tmpDir, `worldpass-apply-update-${params.pid}-${Date.now()}.sh`);

  try {
    await fs.promises.writeFile(scriptPath, scriptContent, { mode: 0o700 });
    const child = spawnImpl('/bin/sh', [scriptPath], {
      detached: true,
      stdio: 'ignore',
    });
    child.unref();
    return scriptPath;
  } catch (error: unknown) {
    await fs.promises.rm(scriptPath, { force: true }).catch(() => undefined);
    if (isWorldPassError(error)) {
      throw error;
    }
    const detail = error instanceof Error ? error.message : String(error);
    throw new WorldPassError(
      'UPDATE_INSTALL_FAILED',
      `Failed to launch macOS update helper: ${detail}`,
      { cause: error },
    );
  }
}
