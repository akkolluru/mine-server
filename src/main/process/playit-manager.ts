/**
 * playit.gg CLI tunnel manager with binary detection, secret redaction,
 * line-buffered output streaming, tunnel address extraction, and clean lifecycle control.
 */

import { spawn, type SpawnOptions } from 'node:child_process';
import { homedir } from 'node:os';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import { ValidationError, WorldPassError } from '../../shared/errors';
import {
  deriveLifecycleUpdate,
  extractSocketPathArg,
  getDefaultPlayitSocketPath,
  PlayitV2IpcClient,
  type PlayitSocketConnectFn,
  type PlayitV2Lifecycle,
} from './playit-v2-ipc';

const DEFAULT_STOP_TIMEOUT_MS = 10_000;
const DEFAULT_FORCE_KILL_TIMEOUT_MS = 5_000;
const DEFAULT_DETECT_TIMEOUT_MS = 5_000;
const DEFAULT_DAEMON_START_TIMEOUT_MS = 5_000;
const MAX_VERSION_OUTPUT_BYTES = 64 * 1024;
const MAX_LINE_BUFFER_CHARS = 65_536;
const TRUNCATED_LINE_SUFFIX = ' [TRUNCATED]';
const REDACTED_TOKEN = '[REDACTED]';

const PLAYIT_INFRA_SUBDOMAINS = new Set([
  'api',
  'control',
  'agent',
  'www',
  'claim',
  'docs',
  'status',
  'auth',
  'ping',
  'relay',
]);

const ANSI_ESCAPE_PATTERN = new RegExp(`${String.fromCharCode(0x1b)}\\[[0-9;?]*[A-Za-z]`, 'g');
const TUNNEL_ADDRESS_PATTERN =
  /(?:^|[\s(=>"'[`])((?:[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?\.)+(?:gl\.joinmc\.link|gl\.at\.ply\.gg|tun\.ply\.gg|playit\.gg)(?::\d{1,5})?)(?=$|[\s,.)=>"'[\]`])/g;
const CONNECTED_MARKER_PATTERN = /\btunnels?\s+(?:running|ready|connected|established)\b/i;

export type PlayitStatus = 'stopped' | 'starting' | 'connected' | 'error';
export type PlayitLogStream = 'stdout' | 'stderr';

export interface PlayitChildProcess {
  readonly stdout: Readable | null;
  readonly stderr: Readable | null;
  readonly exitCode: number | null;
  readonly signalCode: NodeJS.Signals | null;
  readonly killed: boolean;
  kill(signal?: NodeJS.Signals | number): boolean;
  on(event: 'close', listener: (code: number | null, signal: NodeJS.Signals | null) => void): this;
  on(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): this;
  on(event: 'error', listener: (error: Error) => void): this;
  once(
    event: 'close',
    listener: (code: number | null, signal: NodeJS.Signals | null) => void,
  ): this;
  once(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): this;
  once(event: 'error', listener: (error: Error) => void): this;
  removeListener(
    event: 'close' | 'exit',
    listener: (code: number | null, signal: NodeJS.Signals | null) => void,
  ): this;
  removeListener(event: 'error', listener: (error: Error) => void): this;
}

export type PlayitSpawnFn = (
  command: string,
  args: readonly string[],
  options: SpawnOptions,
) => PlayitChildProcess;

export interface PlayitDetectionResult {
  readonly binaryPath: string;
  readonly version: string;
}

export interface DetectPlayitOptions {
  readonly spawn?: PlayitSpawnFn | undefined;
  readonly timeoutMs?: number | undefined;
  readonly platform?: NodeJS.Platform | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly homeDir?: string | undefined;
  readonly fallbackPaths?: readonly string[] | undefined;
  readonly signal?: AbortSignal | undefined;
}

export interface PlayitManagerOptions {
  readonly spawn?: PlayitSpawnFn | undefined;
  readonly stopTimeoutMs?: number | undefined;
  readonly forceKillTimeoutMs?: number | undefined;
  readonly connectSocket?: PlayitSocketConnectFn | undefined;
  readonly ipcHandshakeTimeoutMs?: number | undefined;
}

export interface PlayitStartOptions {
  readonly playitPath?: string | undefined;
  readonly secretKey?: string | null | undefined;
  readonly extraArgs?: readonly string[] | undefined;
  readonly socketPath?: string | undefined;
}

export interface PlayitUnexpectedExitEvent {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly message: string;
}

export type PlayitLineListener = (line: string, stream: PlayitLogStream) => void;
export type PlayitStatusListener = (status: PlayitStatus) => void;
export type PlayitTunnelAddressListener = (address: string | null) => void;
export type PlayitUnexpectedExitListener = (event: PlayitUnexpectedExitEvent) => void;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Replaces every occurrence of `secretKey` (case-insensitively and URL-encoded) with `[REDACTED]`.
 */
export function redactSecret(text: string, secretKey?: string | null): string {
  if (secretKey === undefined || secretKey === null) {
    return text;
  }
  const trimmed = secretKey.trim();
  if (trimmed.length === 0) {
    return text;
  }

  let redacted = text;
  const encoded = encodeURIComponent(trimmed);
  if (encoded.toLowerCase() !== trimmed.toLowerCase()) {
    redacted = redacted.replace(new RegExp(escapeRegExp(encoded), 'gi'), REDACTED_TOKEN);
  }
  return redacted.replace(new RegExp(escapeRegExp(trimmed), 'gi'), REDACTED_TOKEN);
}

/**
 * Extracts a playit.gg tunnel domain (e.g. `*.gl.joinmc.link`, `*.gl.at.ply.gg`,
 * `*.tun.ply.gg`, or non-infrastructure `*.playit.gg`) from a log line.
 */
function extractTunnelAddress(line: string): string | null {
  const cleaned = line.replace(ANSI_ESCAPE_PATTERN, '');
  for (const match of cleaned.matchAll(TUNNEL_ADDRESS_PATTERN)) {
    const candidate = match[1];
    if (candidate === undefined) {
      continue;
    }

    const host = candidate.split(':')[0]?.toLowerCase() ?? '';
    if (host.endsWith('.playit.gg')) {
      const subdomainPart = host.slice(0, -'.playit.gg'.length);
      const labels = subdomainPart.split('.');
      if (labels.some((label) => PLAYIT_INFRA_SUBDOMAINS.has(label))) {
        continue;
      }
    }

    return candidate;
  }
  return null;
}

function buildCandidates(playitPath?: string): string[] {
  const trimmed = playitPath?.trim();
  if (trimmed !== undefined && trimmed.length > 0 && trimmed !== 'playit') {
    return [trimmed, 'playit'];
  }
  return ['playit'];
}

/**
 * Returns well-known OS install locations for the `playit` CLI binary.
 * Used as a fallback when GUI-launched Electron apps have a minimal `PATH`
 * (e.g. macOS Finder launches omitting `/usr/local/bin` and `/opt/homebrew/bin`).
 */
export function getDefaultPlayitFallbackPaths(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  homeDir: string = homedir(),
): string[] {
  const trimmedHome = homeDir.trim();
  const candidates: string[] = [];

  const addIfNonEmpty = (candidate: string | undefined): void => {
    if (candidate === undefined) {
      return;
    }
    const trimmed = candidate.trim();
    if (trimmed.length === 0 || candidates.includes(trimmed)) {
      return;
    }
    candidates.push(trimmed);
  };

  if (platform === 'darwin') {
    addIfNonEmpty('/opt/homebrew/bin/playit');
    addIfNonEmpty('/usr/local/bin/playit');
    if (trimmedHome.length > 0) {
      addIfNonEmpty(path.posix.join(trimmedHome, '.local', 'bin', 'playit'));
      addIfNonEmpty(path.posix.join(trimmedHome, 'bin', 'playit'));
    }
    return candidates;
  }

  if (platform === 'linux') {
    addIfNonEmpty('/usr/local/bin/playit');
    addIfNonEmpty('/usr/bin/playit');
    addIfNonEmpty('/snap/bin/playit');
    if (trimmedHome.length > 0) {
      addIfNonEmpty(path.posix.join(trimmedHome, '.local', 'bin', 'playit'));
      addIfNonEmpty(path.posix.join(trimmedHome, 'bin', 'playit'));
    }
    return candidates;
  }

  if (platform === 'win32') {
    const localAppData = env['LOCALAPPDATA']?.trim();
    const programFiles = env['ProgramFiles']?.trim();
    const programFilesX86 = env['ProgramFiles(x86)']?.trim();
    const programData = env['ProgramData']?.trim();
    const userProfile = env['USERPROFILE']?.trim() || trimmedHome;

    if (localAppData !== undefined && localAppData.length > 0) {
      addIfNonEmpty(path.win32.join(localAppData, 'Programs', 'playit_gg', 'bin', 'playit.exe'));
    }
    if (programFiles !== undefined && programFiles.length > 0) {
      addIfNonEmpty(path.win32.join(programFiles, 'playit_gg', 'bin', 'playit.exe'));
      addIfNonEmpty(path.win32.join(programFiles, 'playit_gg', 'playit.exe'));
    }
    if (programFilesX86 !== undefined && programFilesX86.length > 0) {
      addIfNonEmpty(path.win32.join(programFilesX86, 'playit_gg', 'bin', 'playit.exe'));
    }
    if (programData !== undefined && programData.length > 0) {
      addIfNonEmpty(path.win32.join(programData, 'chocolatey', 'bin', 'playit.exe'));
    }
    if (userProfile.length > 0) {
      addIfNonEmpty(path.win32.join(userProfile, 'scoop', 'shims', 'playit.exe'));
    }
    return candidates;
  }

  return candidates;
}

function normalizeSecretKey(secretKey?: string | null): string | null {
  if (secretKey === undefined || secretKey === null) {
    return null;
  }
  const trimmed = secretKey.trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (trimmed.startsWith('-')) {
    throw new ValidationError('playit secret key must not start with "-".');
  }
  for (let i = 0; i < trimmed.length; i += 1) {
    const code = trimmed.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f) {
      throw new ValidationError(
        'playit secret key must not contain whitespace or control characters.',
      );
    }
  }
  return trimmed;
}

function toErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

function isPlayitV2Version(version: string): boolean {
  return /^(?:playit\s+)?v?2\./i.test(version.trim());
}

function getErrorCode(error: unknown): string | null {
  if (typeof error !== 'object' || error === null) {
    return null;
  }
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code : null;
}

function isRetryableDaemonSocketError(error: unknown): boolean {
  const directCode = getErrorCode(error);
  if (directCode === 'ENOENT' || directCode === 'ECONNREFUSED') {
    return true;
  }
  if (typeof error === 'object' && error !== null && 'cause' in error) {
    const causeCode = getErrorCode((error as { cause?: unknown }).cause);
    if (causeCode === 'ENOENT' || causeCode === 'ECONNREFUSED') {
      return true;
    }
  }
  return false;
}

function shouldRetryVersionSubcommand(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  const code = (error as { code?: unknown }).code;
  if (code === 'ENOENT' || code === 'EACCES' || code === 'EPERM' || code === 'PROBE_TIMEOUT') {
    return false;
  }
  return error.message.includes('exited with code');
}

async function probeBinary(
  binaryPath: string,
  spawnFn: PlayitSpawnFn,
  timeoutMs: number,
  versionArg: '--version' | 'version' = '--version',
): Promise<PlayitDetectionResult> {
  return new Promise<PlayitDetectionResult>((resolve, reject) => {
    let child: PlayitChildProcess;
    try {
      child = spawnFn(binaryPath, [versionArg], {
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      reject(error instanceof Error ? error : new Error(toErrorMessage(error)));
      return;
    }

    let settled = false;
    let outputBytes = 0;
    let stdoutText = '';
    let stderrText = '';
    let stdoutEnded = child.stdout === null;
    let stderrEnded = child.stderr === null;

    const stdoutDecoder = new StringDecoder('utf8');
    const stderrDecoder = new StringDecoder('utf8');

    const cleanup = (): void => {
      clearTimeout(timer);
      child.removeListener('error', onError);
      child.removeListener('close', onClose);
      child.removeListener('exit', onExit);
      child.stdout?.removeListener('data', onStdoutData);
      child.stdout?.removeListener('end', onStdoutEnd);
      child.stderr?.removeListener('data', onStderrData);
      child.stderr?.removeListener('end', onStderrEnd);
    };

    const finishSuccess = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();

      stdoutText += stdoutDecoder.end();
      stderrText += stderrDecoder.end();

      const combined = `${stdoutText}\n${stderrText}`
        .split(/\r?\n/)
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0);
      const version = combined[0] ?? 'unknown';

      resolve({ binaryPath, version });
    };

    const finishFailure = (error: Error): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      reject(error);
    };

    const appendBounded = (current: string, chunk: string): string => {
      if (outputBytes >= MAX_VERSION_OUTPUT_BYTES) {
        return current;
      }
      const remaining = MAX_VERSION_OUTPUT_BYTES - outputBytes;
      const slice = chunk.slice(0, remaining);
      outputBytes += slice.length;
      return current + slice;
    };

    const onStdoutData = (chunk: Buffer | string): void => {
      const text = typeof chunk === 'string' ? chunk : stdoutDecoder.write(chunk);
      stdoutText = appendBounded(stdoutText, text);
    };

    const onStderrData = (chunk: Buffer | string): void => {
      const text = typeof chunk === 'string' ? chunk : stderrDecoder.write(chunk);
      stderrText = appendBounded(stderrText, text);
    };

    const onStdoutEnd = (): void => {
      stdoutEnded = true;
    };

    const onStderrEnd = (): void => {
      stderrEnded = true;
    };

    const handleExitResult = (code: number | null, signal: NodeJS.Signals | null): void => {
      if (code === 0 && signal === null) {
        finishSuccess();
        return;
      }
      const detail = stderrText.trim() || stdoutText.trim();
      const reason =
        signal !== null
          ? `terminated by signal ${signal}`
          : `exited with code ${code ?? 'unknown'}`;
      finishFailure(
        new Error(
          detail.length > 0
            ? `${binaryPath} ${versionArg} ${reason}: ${detail}`
            : `${binaryPath} ${versionArg} ${reason}`,
        ),
      );
    };

    const onClose = (code: number | null, signal: NodeJS.Signals | null): void => {
      handleExitResult(code, signal);
    };

    const onExit = (code: number | null, signal: NodeJS.Signals | null): void => {
      // Fallback for mocked processes that emit 'exit' without 'close'.
      queueMicrotask(() => {
        if (!settled && stdoutEnded && stderrEnded) {
          handleExitResult(code, signal);
        }
      });
    };

    const onError = (error: Error): void => {
      finishFailure(error);
    };

    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // Ignore kill failures for already-exited processes.
      }
      const timeoutError = new Error(
        `${binaryPath} ${versionArg} timed out after ${timeoutMs}ms`,
      ) as Error & { code?: string };
      timeoutError.code = 'PROBE_TIMEOUT';
      finishFailure(timeoutError);
    }, timeoutMs);

    child.stdout?.on('data', onStdoutData);
    child.stdout?.once('end', onStdoutEnd);
    child.stderr?.on('data', onStderrData);
    child.stderr?.once('end', onStderrEnd);
    child.once('error', onError);
    child.once('close', onClose);
    child.once('exit', onExit);
  });
}

async function probeCandidateWithVersionFallback(
  candidate: string,
  spawnFn: PlayitSpawnFn,
  timeoutMs: number,
): Promise<PlayitDetectionResult> {
  try {
    return await probeBinary(candidate, spawnFn, timeoutMs, '--version');
  } catch (error) {
    if (!shouldRetryVersionSubcommand(error)) {
      throw error;
    }
    return await probeBinary(candidate, spawnFn, timeoutMs, 'version');
  }
}

/**
 * Resolves and verifies a user-installed `playit` CLI binary without auto-downloading.
 * Checks `playitPath` first (if provided), then `'playit'` on `PATH`, and finally
 * well-known OS install locations when `'playit'` is not found on `PATH`.
 */
export async function detectPlayit(
  playitPath?: string,
  spawnOrOptions?: PlayitSpawnFn | DetectPlayitOptions,
): Promise<PlayitDetectionResult> {
  const resolvedOptions: DetectPlayitOptions =
    typeof spawnOrOptions === 'function' ? { spawn: spawnOrOptions } : (spawnOrOptions ?? {});
  const spawnFn = resolvedOptions.spawn ?? (spawn as unknown as PlayitSpawnFn);
  const timeoutMs = resolvedOptions.timeoutMs ?? DEFAULT_DETECT_TIMEOUT_MS;

  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new ValidationError('timeoutMs must be a positive finite number.');
  }

  const primaryCandidates = buildCandidates(playitPath);
  const signal = resolvedOptions.signal;
  const tried = new Set<string>();
  let lastError: unknown;
  let pathLookupMissed = false;

  for (const candidate of primaryCandidates) {
    if (signal?.aborted) {
      break;
    }
    tried.add(candidate);
    try {
      return await probeCandidateWithVersionFallback(candidate, spawnFn, timeoutMs);
    } catch (error) {
      lastError = error;
      if (candidate === 'playit' && getErrorCode(error) === 'ENOENT') {
        pathLookupMissed = true;
      }
    }
  }

  if (pathLookupMissed && !signal?.aborted) {
    const fallbackCandidates =
      resolvedOptions.fallbackPaths ??
      getDefaultPlayitFallbackPaths(
        resolvedOptions.platform,
        resolvedOptions.env,
        resolvedOptions.homeDir,
      );

    for (const candidate of fallbackCandidates) {
      if (signal?.aborted) {
        break;
      }
      const trimmed = candidate.trim();
      if (trimmed.length === 0 || tried.has(trimmed)) {
        continue;
      }
      tried.add(trimmed);
      try {
        return await probeCandidateWithVersionFallback(trimmed, spawnFn, timeoutMs);
      } catch (error) {
        lastError = error;
      }
    }
  }

  throw new WorldPassError(
    'PLAYIT_NOT_FOUND',
    'playit.gg CLI binary was not found or failed verification. Install the playit.gg CLI and ensure "playit" is on your PATH, or set a custom playitPath in Settings.',
    { cause: lastError },
  );
}

/**
 * Manages the `playit.gg` tunnel subprocess lifecycle, redacting secret keys
 * from all relayed output and reporting unexpected exits.
 */
export class PlayitManager {
  private readonly spawnFn: PlayitSpawnFn;
  private readonly stopTimeoutMs: number;
  private readonly forceKillTimeoutMs: number;
  private readonly connectSocket: PlayitSocketConnectFn | undefined;
  private readonly ipcHandshakeTimeoutMs: number | undefined;

  private readonly lineListeners = new Set<PlayitLineListener>();
  private readonly statusListeners = new Set<PlayitStatusListener>();
  private readonly tunnelAddressListeners = new Set<PlayitTunnelAddressListener>();
  private readonly unexpectedExitListeners = new Set<PlayitUnexpectedExitListener>();

  private process: PlayitChildProcess | null = null;
  private v2Client: PlayitV2IpcClient | null = null;
  private status: PlayitStatus = 'stopped';
  private tunnelAddress: string | null = null;
  private activeSecretKey: string | null = null;
  private startInProgress = false;
  private stopRequested = false;
  private detectAbortController: AbortController | null = null;
  private activeStartPromise: Promise<PlayitDetectionResult> | null = null;
  private activeStopPromise: Promise<void> | null = null;

  constructor(options: PlayitManagerOptions = {}) {
    const stopTimeoutMs = options.stopTimeoutMs ?? DEFAULT_STOP_TIMEOUT_MS;
    if (!Number.isFinite(stopTimeoutMs) || stopTimeoutMs <= 0) {
      throw new ValidationError('stopTimeoutMs must be a positive finite number.');
    }

    const forceKillTimeoutMs = options.forceKillTimeoutMs ?? DEFAULT_FORCE_KILL_TIMEOUT_MS;
    if (!Number.isFinite(forceKillTimeoutMs) || forceKillTimeoutMs <= 0) {
      throw new ValidationError('forceKillTimeoutMs must be a positive finite number.');
    }

    if (
      options.ipcHandshakeTimeoutMs !== undefined &&
      (!Number.isFinite(options.ipcHandshakeTimeoutMs) || options.ipcHandshakeTimeoutMs <= 0)
    ) {
      throw new ValidationError('ipcHandshakeTimeoutMs must be a positive finite number.');
    }

    this.spawnFn = options.spawn ?? (spawn as unknown as PlayitSpawnFn);
    this.stopTimeoutMs = stopTimeoutMs;
    this.forceKillTimeoutMs = forceKillTimeoutMs;
    this.connectSocket = options.connectSocket;
    this.ipcHandshakeTimeoutMs = options.ipcHandshakeTimeoutMs;
  }

  isRunning(): boolean {
    return this.process !== null || this.v2Client !== null || this.startInProgress;
  }

  getStatus(): PlayitStatus {
    return this.status;
  }

  getTunnelAddress(): string | null {
    return this.tunnelAddress;
  }

  onLine(callback: PlayitLineListener): () => void {
    this.lineListeners.add(callback);
    return () => {
      this.lineListeners.delete(callback);
    };
  }

  onStatusChange(callback: PlayitStatusListener): () => void {
    this.statusListeners.add(callback);
    return () => {
      this.statusListeners.delete(callback);
    };
  }

  onTunnelAddressChange(callback: PlayitTunnelAddressListener): () => void {
    this.tunnelAddressListeners.add(callback);
    return () => {
      this.tunnelAddressListeners.delete(callback);
    };
  }

  onUnexpectedExit(callback: PlayitUnexpectedExitListener): () => void {
    this.unexpectedExitListeners.add(callback);
    return () => {
      this.unexpectedExitListeners.delete(callback);
    };
  }

  async start(options: PlayitStartOptions = {}): Promise<PlayitDetectionResult> {
    if (this.isRunning() || this.activeStopPromise !== null) {
      throw new WorldPassError(
        'INVALID_STATE_TRANSITION',
        'playit tunnel manager is already starting, running, or stopping.',
      );
    }

    const startPromise = this.runStart(options);
    this.activeStartPromise = startPromise;
    try {
      return await startPromise;
    } finally {
      if (this.activeStartPromise === startPromise) {
        this.activeStartPromise = null;
      }
    }
  }

  async stop(): Promise<void> {
    if (this.activeStopPromise !== null) {
      return this.activeStopPromise;
    }

    this.stopRequested = true;
    this.detectAbortController?.abort();

    this.activeStopPromise = this.performStop().finally(() => {
      this.activeStopPromise = null;
    });

    return this.activeStopPromise;
  }

  private async runStart(options: PlayitStartOptions): Promise<PlayitDetectionResult> {
    const secretKey = normalizeSecretKey(options.secretKey);
    this.startInProgress = true;
    this.stopRequested = false;
    this.setTunnelAddress(null);
    this.activeSecretKey = secretKey;

    try {
      this.setStatus('starting');

      let detection: PlayitDetectionResult;
      const detectAbortController = new AbortController();
      this.detectAbortController = detectAbortController;
      try {
        detection = await detectPlayit(options.playitPath, {
          spawn: this.spawnFn,
          signal: detectAbortController.signal,
        });
      } catch (error) {
        this.activeSecretKey = null;
        this.setStatus(this.stopRequested ? 'stopped' : 'error');
        throw this.redactError(error, secretKey);
      } finally {
        if (this.detectAbortController === detectAbortController) {
          this.detectAbortController = null;
        }
      }

      if (this.stopRequested) {
        this.activeSecretKey = null;
        this.setTunnelAddress(null);
        this.setStatus('stopped');
        return detection;
      }

      if (isPlayitV2Version(detection.version)) {
        await this.startV2IpcClient(detection, options, secretKey);
        return detection;
      }

      const extraArgs = options.extraArgs !== undefined ? [...options.extraArgs] : [];
      const args = secretKey !== null ? ['--secret', secretKey, ...extraArgs] : extraArgs;

      let child: PlayitChildProcess;
      try {
        child = this.spawnFn(detection.binaryPath, args, {
          shell: false,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch (error) {
        this.activeSecretKey = null;
        this.setStatus('error');
        const startError = new WorldPassError(
          'PROCESS_START_FAILED',
          redactSecret(`Failed to start playit process: ${toErrorMessage(error)}`, secretKey),
        );
        if (startError.stack !== undefined) {
          startError.stack = redactSecret(startError.stack, secretKey);
        }
        throw startError;
      }

      this.process = child;
      this.attachProcessListeners(child);
      return detection;
    } catch (error) {
      if (this.process === null && this.v2Client === null) {
        this.activeSecretKey = null;
      }
      throw this.redactError(error, secretKey);
    } finally {
      this.startInProgress = false;
    }
  }

  private async startV2IpcClient(
    detection: PlayitDetectionResult,
    options: PlayitStartOptions,
    secretKey: string | null,
  ): Promise<void> {
    const explicitSocketPath = options.socketPath?.trim();
    const socketPath =
      explicitSocketPath !== undefined && explicitSocketPath.length > 0
        ? explicitSocketPath
        : (extractSocketPathArg(options.extraArgs) ?? getDefaultPlayitSocketPath());

    const attemptConnect = async (): Promise<void> => {
      let initialConnectComplete = false;
      let initialErrorPendingClose = false;
      let terminated = false;

      const emitUnexpectedV2Termination = (rawMessage: string, closeNow: boolean): void => {
        if (terminated) {
          return;
        }
        terminated = true;

        const secretForRedaction = this.activeSecretKey;
        if (this.v2Client === client) {
          this.v2Client = null;
        }
        this.activeSecretKey = null;
        this.setTunnelAddress(null);
        this.setStatus('error');

        if (closeNow) {
          client.close();
        } else {
          initialErrorPendingClose = true;
        }

        if (this.stopRequested) {
          return;
        }

        const event: PlayitUnexpectedExitEvent = {
          code: null,
          signal: null,
          message: redactSecret(rawMessage, secretForRedaction),
        };
        for (const listener of [...this.unexpectedExitListeners]) {
          listener(event);
        }
      };

      const handleLifecycle = (lifecycle: PlayitV2Lifecycle): void => {
        if (this.stopRequested || terminated || this.v2Client !== client) {
          return;
        }

        const update = deriveLifecycleUpdate(lifecycle);
        if (update.status === 'error') {
          emitUnexpectedV2Termination(
            update.errorMessage ?? 'playit daemon reported an error.',
            initialConnectComplete,
          );
          return;
        }

        if (update.status === 'stopped') {
          this.setTunnelAddress(null);
          this.setStatus('stopped');
          return;
        }

        this.setTunnelAddress(update.address);
        this.setStatus(update.status);
      };

      const client = new PlayitV2IpcClient({
        socketPath,
        connectSocket: this.connectSocket,
        handshakeTimeoutMs: this.ipcHandshakeTimeoutMs,
        secretKey,
        onLifecycle: handleLifecycle,
        onLog: (line) => {
          if (this.stopRequested || terminated || this.v2Client !== client) {
            return;
          }
          const redactedLine = redactSecret(line, this.activeSecretKey);
          for (const listener of [...this.lineListeners]) {
            listener(redactedLine, 'stdout');
          }
        },
        onDisconnect: (reason) => {
          if (this.stopRequested || terminated || this.v2Client !== client) {
            return;
          }
          emitUnexpectedV2Termination(reason, true);
        },
        onError: (error) => {
          if (this.stopRequested || terminated || this.v2Client !== client) {
            return;
          }
          emitUnexpectedV2Termination(`playit daemon IPC error: ${error.message}`, true);
        },
      });

      this.v2Client = client;

      try {
        await client.connect();
      } catch (error) {
        if (this.v2Client === client) {
          this.v2Client = null;
        }
        client.close();
        throw error;
      }

      initialConnectComplete = true;

      if (this.stopRequested) {
        if (this.v2Client === client) {
          this.v2Client = null;
        }
        client.close();
        this.activeSecretKey = null;
        this.setTunnelAddress(null);
        this.setStatus('stopped');
        return;
      }

      if (initialErrorPendingClose) {
        client.close();
      }
    };

    try {
      await attemptConnect();
      return;
    } catch (firstError) {
      if (this.stopRequested) {
        this.v2Client = null;
        this.activeSecretKey = null;
        this.setTunnelAddress(null);
        this.setStatus('stopped');
        return;
      }

      if (isRetryableDaemonSocketError(firstError)) {
        const daemonStarted = await this.runPlayitDaemonStart(detection.binaryPath);
        if (this.stopRequested) {
          this.v2Client = null;
          this.activeSecretKey = null;
          this.setTunnelAddress(null);
          this.setStatus('stopped');
          return;
        }

        if (daemonStarted) {
          try {
            await attemptConnect();
            return;
          } catch (retryError) {
            if (this.stopRequested) {
              this.v2Client = null;
              this.activeSecretKey = null;
              this.setTunnelAddress(null);
              this.setStatus('stopped');
              return;
            }
            this.throwV2StartFailed(socketPath, retryError, secretKey);
          }
        }
      }

      this.throwV2StartFailed(socketPath, firstError, secretKey);
    }
  }

  private throwV2StartFailed(socketPath: string, error: unknown, secretKey: string | null): never {
    this.v2Client = null;
    this.activeSecretKey = null;
    this.setTunnelAddress(null);
    this.setStatus('error');

    const startError = new WorldPassError(
      'PROCESS_START_FAILED',
      redactSecret(
        `Failed to connect to playit v2 daemon at ${socketPath}: ${toErrorMessage(error)}. Ensure the playit daemon is running ("playit start") and accessible.`,
        secretKey,
      ),
    );
    if (startError.stack !== undefined) {
      startError.stack = redactSecret(startError.stack, secretKey);
    }
    throw startError;
  }

  private async runPlayitDaemonStart(binaryPath: string): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      let child: PlayitChildProcess;
      try {
        child = this.spawnFn(binaryPath, ['start'], {
          shell: false,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch {
        resolve(false);
        return;
      }

      let settled = false;
      let stdoutEnded = child.stdout === null;
      let stderrEnded = child.stderr === null;

      const cleanup = (): void => {
        clearTimeout(timer);
        child.removeListener('error', onError);
        child.removeListener('close', onClose);
        child.removeListener('exit', onExit);
        child.stdout?.removeListener('end', onStdoutEnd);
        child.stderr?.removeListener('end', onStderrEnd);
      };

      const finish = (success: boolean): void => {
        if (settled) {
          return;
        }
        settled = true;
        cleanup();
        resolve(success);
      };

      const onStdoutEnd = (): void => {
        stdoutEnded = true;
      };

      const onStderrEnd = (): void => {
        stderrEnded = true;
      };

      const onClose = (code: number | null, signal: NodeJS.Signals | null): void => {
        finish(code === 0 && signal === null);
      };

      const onExit = (code: number | null, signal: NodeJS.Signals | null): void => {
        queueMicrotask(() => {
          if (!settled && stdoutEnded && stderrEnded) {
            finish(code === 0 && signal === null);
          }
        });
      };

      const onError = (): void => {
        finish(false);
      };

      const timer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // Ignore kill errors for already-exited processes.
        }
        finish(false);
      }, DEFAULT_DAEMON_START_TIMEOUT_MS);

      child.stdout?.resume();
      child.stderr?.resume();
      child.stdout?.once('end', onStdoutEnd);
      child.stderr?.once('end', onStderrEnd);
      child.once('error', onError);
      child.once('close', onClose);
      child.once('exit', onExit);
    });
  }

  private async performStop(): Promise<void> {
    if (this.activeStartPromise !== null) {
      await this.activeStartPromise.catch(() => undefined);
    }

    if (this.v2Client !== null) {
      const client = this.v2Client;
      this.v2Client = null;
      client.close();
      this.activeSecretKey = null;
      this.setTunnelAddress(null);
      this.setStatus('stopped');
      return;
    }

    const child = this.process;
    if (child !== null) {
      await this.stopChildProcess(child);
      return;
    }

    this.activeSecretKey = null;
    this.setTunnelAddress(null);
    this.setStatus('stopped');
  }

  private async stopChildProcess(child: PlayitChildProcess): Promise<void> {
    await new Promise<void>((resolve) => {
      let finished = false;
      let stdoutEnded = child.stdout === null;
      let stderrEnded = child.stderr === null;
      let forceKillFallbackTimer: ReturnType<typeof setTimeout> | undefined;

      const onStdoutEnd = (): void => {
        stdoutEnded = true;
      };
      const onStderrEnd = (): void => {
        stderrEnded = true;
      };

      const finish = (): void => {
        if (finished) {
          return;
        }
        finished = true;
        clearTimeout(killTimer);
        if (forceKillFallbackTimer !== undefined) {
          clearTimeout(forceKillFallbackTimer);
        }
        child.removeListener('close', onCloseOrError);
        child.removeListener('exit', onExit);
        child.removeListener('error', onCloseOrError);
        child.stdout?.removeListener('end', onStdoutEnd);
        child.stderr?.removeListener('end', onStderrEnd);

        if (this.process === child) {
          this.process = null;
        }
        this.activeSecretKey = null;
        this.setTunnelAddress(null);
        this.setStatus('stopped');
        resolve();
      };

      const onCloseOrError = (): void => {
        finish();
      };

      const onExit = (): void => {
        queueMicrotask(() => {
          if (!finished && stdoutEnded && stderrEnded) {
            finish();
          }
        });
      };

      child.stdout?.once('end', onStdoutEnd);
      child.stderr?.once('end', onStderrEnd);
      child.once('close', onCloseOrError);
      child.once('exit', onExit);
      child.once('error', onCloseOrError);

      const killTimer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // Process may have exited between timer scheduling and execution.
          finish();
          return;
        }
        forceKillFallbackTimer = setTimeout(() => {
          finish();
        }, this.forceKillTimeoutMs);
      }, this.stopTimeoutMs);

      try {
        child.kill('SIGTERM');
      } catch {
        finish();
      }
    });
  }

  private attachProcessListeners(child: PlayitChildProcess): void {
    let handledTermination = false;
    let lastStderrLine: string | null = null;
    let stdoutEnded = child.stdout === null;
    let stderrEnded = child.stderr === null;

    const handleLine = (rawLine: string, stream: PlayitLogStream): void => {
      const redactedLine = redactSecret(rawLine, this.activeSecretKey);
      if (stream === 'stderr' && redactedLine.trim().length > 0) {
        lastStderrLine = redactedLine.trim();
      }

      const detectedAddress = extractTunnelAddress(redactedLine);
      if (detectedAddress !== null) {
        this.setTunnelAddress(detectedAddress);
        this.setStatus('connected');
      } else if (this.status === 'starting' && CONNECTED_MARKER_PATTERN.test(redactedLine)) {
        this.setStatus('connected');
      }

      for (const listener of [...this.lineListeners]) {
        listener(redactedLine, stream);
      }
    };

    const attachStream = (stream: Readable | null, kind: PlayitLogStream): (() => void) => {
      if (stream === null) {
        return () => undefined;
      }

      const decoder = new StringDecoder('utf8');
      let buffer = '';
      let lastEndedWithCR = false;

      const emitBounded = (rawLine: string): void => {
        if (rawLine.length > MAX_LINE_BUFFER_CHARS) {
          handleLine(`${rawLine.slice(0, MAX_LINE_BUFFER_CHARS)}${TRUNCATED_LINE_SUFFIX}`, kind);
          return;
        }
        handleLine(rawLine, kind);
      };

      const drainLines = (): void => {
        if (lastEndedWithCR && buffer.startsWith('\n')) {
          buffer = buffer.slice(1);
        }
        lastEndedWithCR = false;

        if (buffer.length === 0) {
          return;
        }

        const endsWithCR = buffer.endsWith('\r');
        const parts = buffer.split(/\r\n|\n|\r/);
        let remainder = parts.pop() ?? '';

        for (const line of parts) {
          emitBounded(line);
        }

        if (endsWithCR && remainder.length === 0) {
          lastEndedWithCR = true;
        }

        if (remainder.length > MAX_LINE_BUFFER_CHARS) {
          handleLine(`${remainder.slice(0, MAX_LINE_BUFFER_CHARS)}${TRUNCATED_LINE_SUFFIX}`, kind);
          remainder = '';
        }

        buffer = remainder;
      };

      const onData = (chunk: Buffer | string): void => {
        buffer += typeof chunk === 'string' ? chunk : decoder.write(chunk);
        drainLines();
      };

      const flush = (): void => {
        stream.removeListener('data', onData);
        buffer += decoder.end();
        drainLines();
        if (buffer.length > 0) {
          const trailing = buffer;
          buffer = '';
          emitBounded(trailing);
        }
        if (kind === 'stdout') {
          stdoutEnded = true;
        } else {
          stderrEnded = true;
        }
      };

      stream.on('data', onData);
      stream.once('end', flush);
      return flush;
    };

    const flushStdout = attachStream(child.stdout, 'stdout');
    const flushStderr = attachStream(child.stderr, 'stderr');

    const handleUnexpectedTermination = (
      code: number | null,
      signal: NodeJS.Signals | null,
      spawnError?: Error,
    ): void => {
      if (handledTermination) {
        return;
      }
      handledTermination = true;

      flushStdout();
      flushStderr();

      if (this.stopRequested) {
        return;
      }

      const secretForRedaction = this.activeSecretKey;
      if (this.process === child) {
        this.process = null;
      }
      this.activeSecretKey = null;
      this.setTunnelAddress(null);
      this.setStatus('error');

      let rawMessage: string;
      if (spawnError !== undefined) {
        rawMessage = `playit process error: ${spawnError.message}`;
      } else if (signal !== null) {
        rawMessage = `playit exited unexpectedly with signal ${signal}`;
      } else {
        rawMessage = `playit exited unexpectedly with code ${code ?? 'unknown'}`;
      }

      if (lastStderrLine !== null) {
        rawMessage = `${rawMessage}: ${lastStderrLine}`;
      }

      const event: PlayitUnexpectedExitEvent = {
        code,
        signal,
        message: redactSecret(rawMessage, secretForRedaction),
      };

      for (const listener of [...this.unexpectedExitListeners]) {
        listener(event);
      }
    };

    child.once('close', (code, signal) => {
      handleUnexpectedTermination(code, signal);
    });

    child.once('exit', (code, signal) => {
      queueMicrotask(() => {
        if (!handledTermination && stdoutEnded && stderrEnded) {
          handleUnexpectedTermination(code, signal);
        }
      });
    });

    child.once('error', (error) => {
      handleUnexpectedTermination(child.exitCode, child.signalCode, error);
    });
  }

  private setStatus(nextStatus: PlayitStatus): void {
    if (this.status === nextStatus) {
      return;
    }
    this.status = nextStatus;
    for (const listener of [...this.statusListeners]) {
      listener(nextStatus);
    }
  }

  private setTunnelAddress(nextAddress: string | null): void {
    if (this.tunnelAddress === nextAddress) {
      return;
    }
    this.tunnelAddress = nextAddress;
    for (const listener of [...this.tunnelAddressListeners]) {
      listener(nextAddress);
    }
  }

  private redactError(
    error: unknown,
    secretKey: string | null,
    seen: Set<unknown> = new Set(),
  ): unknown {
    if (secretKey === null) {
      return error;
    }

    if (typeof error === 'object' && error !== null) {
      if (seen.has(error)) {
        return '[Circular]';
      }
      seen.add(error);
    }

    if (error instanceof ValidationError) {
      const redactedMessage = redactSecret(error.message, secretKey);
      const redactedCause =
        error.cause !== undefined ? this.redactError(error.cause, secretKey, seen) : undefined;
      const wrapped = new ValidationError(
        redactedMessage,
        redactedCause !== undefined ? { cause: redactedCause } : undefined,
      );
      if (wrapped.stack !== undefined) {
        wrapped.stack = redactSecret(wrapped.stack, secretKey);
      }
      return wrapped;
    }

    if (error instanceof WorldPassError) {
      const redactedMessage = redactSecret(error.message, secretKey);
      const redactedCause =
        error.cause !== undefined ? this.redactError(error.cause, secretKey, seen) : undefined;
      const wrapped = new WorldPassError(
        error.code,
        redactedMessage,
        redactedCause !== undefined ? { cause: redactedCause } : undefined,
      );
      if (wrapped.stack !== undefined) {
        wrapped.stack = redactSecret(wrapped.stack, secretKey);
      }
      return wrapped;
    }

    if (error instanceof Error) {
      const redactedMessage = redactSecret(error.message, secretKey);
      const rawCause = 'cause' in error ? error.cause : undefined;
      const redactedCause =
        rawCause !== undefined ? this.redactError(rawCause, secretKey, seen) : undefined;
      const wrapped = new Error(
        redactedMessage,
        redactedCause !== undefined ? { cause: redactedCause } : undefined,
      );
      wrapped.name = error.name;
      if (wrapped.stack !== undefined) {
        wrapped.stack = redactSecret(wrapped.stack, secretKey);
      }
      return wrapped;
    }

    return redactSecret(String(error), secretKey);
  }
}
