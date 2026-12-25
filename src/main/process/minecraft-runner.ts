/**
 * Java detection, Minecraft EULA management, and Minecraft server process runner.
 *
 * Cross-platform (Windows & Linux): always spawns with `shell: false` and communicates
 * via piped stdio (`stop\n`, `save-off\n`, `save-all flush\n`, `save-on\n`).
 */

import { spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { ValidationError, WorldPassError } from '../../shared/errors';

export const DEFAULT_SAVE_FLUSH_TIMEOUT_MS = 30_000;
export const DEFAULT_STOP_TIMEOUT_MS = 60_000;
export const DEFAULT_FORCE_KILL_TIMEOUT_MS = 5_000;
export const DEFAULT_JAVA_DETECT_TIMEOUT_MS = 10_000;
export const DEFAULT_HEAP_MIN_MB = 1024;
export const DEFAULT_HEAP_MAX_MB = 2048;
export const DEFAULT_SERVER_JAR = 'server.jar';

const MAX_LINE_BUFFER_CHARS = 65_536;
const MAX_JAVA_PROBE_OUTPUT_BYTES = 65_536;
const MAX_EULA_BYTES = 65_536;
const TRUNCATED_LINE_SUFFIX = ' [TRUNCATED]';

const ANSI_ESCAPE_PATTERN = new RegExp(`${String.fromCharCode(0x1b)}\\[[0-9;]*[a-zA-Z]`, 'g');
const SAVE_COMPLETE_MARKER = 'Saved the game';
const TIMESTAMP_PART =
  '(?:(?:\\d{1,2}[A-Za-z]{3}\\d{4}|\\d{4}-\\d{2}-\\d{2})\\s+)?\\d{2}:\\d{2}:\\d{2}(?:\\.\\d+)?';
const SERVER_INFO_PREFIX = `(?:\\[${TIMESTAMP_PART}\\]\\s+\\[[^\\]]*INFO[^\\]]*\\](?:\\s+\\[[^\\]]+\\])?:\\s+|\\[${TIMESTAMP_PART}\\s+INFO\\]:\\s+|\\[${TIMESTAMP_PART}\\]\\s+)`;
const READY_LINE_PATTERN = new RegExp(
  `^(?:${SERVER_INFO_PREFIX})?Done \\([^)]+\\)! For help, type "help"`,
);
const SAVE_COMPLETE_LINE_PATTERN = new RegExp(`^(?:${SERVER_INFO_PREFIX})?Saved the game\\s*$`);

function normalizeConsoleLine(line: string): string {
  const withoutAnsi = line.replace(ANSI_ESCAPE_PATTERN, '');
  if (!withoutAnsi.includes('\r')) {
    return withoutAnsi;
  }

  const segments = withoutAnsi.split('\r');
  for (let i = segments.length - 1; i >= 0; i -= 1) {
    const candidate = segments[i];
    if (candidate !== undefined && candidate.trim().length > 0) {
      return candidate;
    }
  }

  return withoutAnsi.replace(/\r/g, '');
}

export type SpawnFunction = (
  command: string,
  args: readonly string[],
  options: SpawnOptions,
) => ChildProcess;

export interface JavaDetectionResult {
  readonly executablePath: string;
  readonly versionRaw: string;
  readonly majorVersion: number | null;
}

export interface DetectJavaOptions {
  readonly spawnFn?: SpawnFunction;
  readonly timeoutMs?: number;
}

export interface EulaStatus {
  readonly accepted: boolean;
  readonly exists: boolean;
}

export interface MinecraftLogLine {
  readonly stream: 'stdout' | 'stderr';
  readonly line: string;
  readonly timestamp: string;
}

export interface MinecraftExitEvent {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly expected: boolean;
}

export interface MinecraftRunnerOptions {
  readonly spawnFn?: SpawnFunction;
  readonly saveFlushTimeoutMs?: number;
  readonly stopTimeoutMs?: number;
  readonly forceKillTimeoutMs?: number;
  readonly javaDetectTimeoutMs?: number;
}

export interface MinecraftStartOptions {
  readonly serverDir: string;
  readonly javaPath?: string;
  readonly heapMinMb?: number;
  readonly heapMaxMb?: number;
  readonly extraJvmArgs?: readonly string[];
  readonly jarName?: string;
}

interface PendingSaveWaiter {
  readonly resolve: () => void;
  readonly reject: (error: Error) => void;
}

const defaultSpawn: SpawnFunction = (command, args, options) =>
  nodeSpawn(command, [...args], options);

function assertPositiveFinite(value: number, name: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new ValidationError(`${name} must be a positive finite number.`);
  }
}

function assertPositiveInteger(value: number, name: string): void {
  if (!Number.isInteger(value) || value <= 0) {
    throw new ValidationError(`${name} must be a positive integer.`);
  }
}

/**
 * Parses `java -version` output into raw version line and major version number.
 */
export function parseJavaVersionOutput(output: string): {
  readonly versionRaw: string;
  readonly majorVersion: number | null;
} {
  const lines = output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  const versionLine =
    lines.find((line) => /version\s+"[^"]+"/i.test(line)) ?? lines[0] ?? 'unknown';

  const quotedMatch = /version\s+"(\d+)(?:\.(\d+))?/i.exec(output);
  if (quotedMatch !== null && quotedMatch[1] !== undefined) {
    const first = Number.parseInt(quotedMatch[1], 10);
    if (first === 1 && quotedMatch[2] !== undefined) {
      const legacyMajor = Number.parseInt(quotedMatch[2], 10);
      return {
        versionRaw: versionLine,
        majorVersion: Number.isNaN(legacyMajor) ? null : legacyMajor,
      };
    }
    return {
      versionRaw: versionLine,
      majorVersion: Number.isNaN(first) ? null : first,
    };
  }

  const fallbackMatch = /\b(?:openjdk|java)\s+(\d+)/i.exec(output);
  if (fallbackMatch !== null && fallbackMatch[1] !== undefined) {
    const major = Number.parseInt(fallbackMatch[1], 10);
    return {
      versionRaw: versionLine,
      majorVersion: Number.isNaN(major) ? null : major,
    };
  }

  return { versionRaw: versionLine, majorVersion: null };
}

async function probeJavaBinary(
  executablePath: string,
  spawnFn: SpawnFunction,
  timeoutMs: number,
): Promise<JavaDetectionResult> {
  return new Promise<JavaDetectionResult>((resolve, reject) => {
    let child: ChildProcess;
    try {
      child = spawnFn(executablePath, ['-version'], {
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      reject(error instanceof Error ? error : new Error(String(error)));
      return;
    }

    let stdout = '';
    let stderr = '';
    let outputBytes = 0;
    let settled = false;

    const stdoutDecoder = new StringDecoder('utf8');
    const stderrDecoder = new StringDecoder('utf8');

    const appendBounded = (current: string, text: string): string => {
      if (outputBytes >= MAX_JAVA_PROBE_OUTPUT_BYTES || text.length === 0) {
        return current;
      }
      const remaining = MAX_JAVA_PROBE_OUTPUT_BYTES - outputBytes;
      const slice = text.slice(0, remaining);
      outputBytes += slice.length;
      return current + slice;
    };

    const timer = setTimeout(() => {
      if (settled) {
        return;
      }
      settled = true;
      try {
        child.kill('SIGKILL');
      } catch {
        // Ignore kill failures during timeout cleanup.
      }
      reject(new Error(`Timed out after ${timeoutMs}ms while checking "${executablePath}".`));
    }, timeoutMs);

    const finishError = (error: Error): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      reject(error);
    };

    const finishExit = (code: number | null, signal: NodeJS.Signals | null): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);

      stdout = appendBounded(stdout, stdoutDecoder.end());
      stderr = appendBounded(stderr, stderrDecoder.end());

      if (code !== 0) {
        const reason =
          signal !== null
            ? `terminated by signal ${signal}`
            : `exited with code ${code ?? 'unknown'}`;
        reject(new Error(`"${executablePath} -version" ${reason}.`));
        return;
      }

      const combined = [stderr.trim(), stdout.trim()].filter((part) => part.length > 0).join('\n');
      const parsed = parseJavaVersionOutput(combined);
      resolve({
        executablePath,
        versionRaw: parsed.versionRaw,
        majorVersion: parsed.majorVersion,
      });
    };

    child.stdout?.on('data', (chunk: Buffer | string) => {
      const text = typeof chunk === 'string' ? chunk : stdoutDecoder.write(chunk);
      stdout = appendBounded(stdout, text);
    });

    child.stderr?.on('data', (chunk: Buffer | string) => {
      const text = typeof chunk === 'string' ? chunk : stderrDecoder.write(chunk);
      stderr = appendBounded(stderr, text);
    });

    child.once('error', (error: Error) => {
      finishError(error);
    });

    child.once('close', (code, signal) => {
      finishExit(code, signal);
    });
  });
}

/**
 * Detects a working Java installation. Checks configured `javaPath` first (if provided),
 * then falls back to `java` on `PATH`.
 */
export async function detectJava(
  javaPath?: string,
  options?: DetectJavaOptions,
): Promise<JavaDetectionResult> {
  const spawnFn = options?.spawnFn ?? defaultSpawn;
  const timeoutMs = options?.timeoutMs ?? DEFAULT_JAVA_DETECT_TIMEOUT_MS;
  assertPositiveFinite(timeoutMs, 'timeoutMs');

  const candidates: string[] = [];
  const trimmedPath = javaPath?.trim();
  if (trimmedPath !== undefined && trimmedPath.length > 0) {
    candidates.push(trimmedPath);
  }
  if (!candidates.includes('java')) {
    candidates.push('java');
  }

  let lastError: unknown;
  for (const candidate of candidates) {
    try {
      return await probeJavaBinary(candidate, spawnFn, timeoutMs);
    } catch (error) {
      lastError = error;
    }
  }

  const tried = candidates.map((c) => `"${c}"`).join(', ');
  throw new WorldPassError(
    'JAVA_NOT_FOUND',
    `Java runtime not found (tried ${tried}). Install Java (e.g. OpenJDK 21) and ensure it is on PATH or configure a valid Java executable path in settings.`,
    lastError !== undefined ? { cause: lastError } : undefined,
  );
}

async function statExistingEula(eulaPath: string): Promise<boolean> {
  let stats: Awaited<ReturnType<typeof lstat>>;
  try {
    stats = await lstat(eulaPath);
  } catch (error) {
    if (isNodeError(error) && error.code === 'ENOENT') {
      return false;
    }
    throw error;
  }

  if (stats.isSymbolicLink() || !stats.isFile()) {
    throw new ValidationError('Refusing to read/write non-regular or symlinked eula.txt');
  }

  if (stats.size > MAX_EULA_BYTES) {
    throw new ValidationError(
      `Refusing to read eula.txt exceeding maximum size of ${MAX_EULA_BYTES} bytes.`,
    );
  }

  return true;
}

/**
 * Reads `<serverDir>/eula.txt` without modifying it and checks whether `eula=true`.
 */
export async function checkEula(serverDir: string): Promise<EulaStatus> {
  const trimmedDir = serverDir.trim();
  if (trimmedDir.length === 0) {
    throw new ValidationError('serverDir must not be empty.');
  }

  const eulaPath = path.join(trimmedDir, 'eula.txt');
  const exists = await statExistingEula(eulaPath);
  if (!exists) {
    return { accepted: false, exists: false };
  }

  let contents: string;
  try {
    contents = await readFile(eulaPath, 'utf8');
  } catch (error) {
    if (isNodeError(error) && error.code === 'ENOENT') {
      return { accepted: false, exists: false };
    }
    throw error;
  }

  let accepted = false;
  for (const rawLine of contents.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0 || trimmed.startsWith('#') || trimmed.startsWith('!')) {
      continue;
    }
    const match = /^eula\s*=\s*(.*)$/i.exec(trimmed);
    if (match !== null && match[1] !== undefined) {
      accepted = match[1].trim().toLowerCase() === 'true';
    }
  }

  return { accepted, exists: true };
}

export interface AcceptEulaOptions {
  readonly renameFn?: (oldPath: string, newPath: string) => Promise<void>;
}

const RETRYABLE_RENAME_ERROR_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);
const RENAME_RETRY_BACKOFF_MS = [20, 40, 80] as const;

async function renameWithRetry(
  oldPath: string,
  newPath: string,
  renameFn: (oldPath: string, newPath: string) => Promise<void> = rename,
): Promise<void> {
  const maxAttempts = RENAME_RETRY_BACKOFF_MS.length + 1;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      await renameFn(oldPath, newPath);
      return;
    } catch (error) {
      const retryable =
        isNodeError(error) &&
        error.code !== undefined &&
        RETRYABLE_RENAME_ERROR_CODES.has(error.code);
      const backoffMs = RENAME_RETRY_BACKOFF_MS[attempt];
      if (!retryable || backoffMs === undefined) {
        throw error;
      }
      await new Promise<void>((resolve) => {
        setTimeout(resolve, backoffMs);
      });
    }
  }
}

/**
 * Explicitly writes or updates `<serverDir>/eula.txt` with `eula=true`.
 * Must only be invoked after explicit user confirmation.
 */
export async function acceptEula(serverDir: string, options?: AcceptEulaOptions): Promise<void> {
  const trimmedDir = serverDir.trim();
  if (trimmedDir.length === 0) {
    throw new ValidationError('serverDir must not be empty.');
  }

  const eulaPath = path.join(trimmedDir, 'eula.txt');
  const exists = await statExistingEula(eulaPath);

  let existing: string | null = null;
  if (exists) {
    try {
      existing = await readFile(eulaPath, 'utf8');
    } catch (error) {
      if (!isNodeError(error) || error.code !== 'ENOENT') {
        throw error;
      }
    }
  }

  let nextContent: string;
  if (existing === null) {
    await mkdir(trimmedDir, { recursive: true });
    nextContent = '# Accepted via WorldPass\neula=true\n';
  } else {
    const eol = existing.includes('\r\n') ? '\r\n' : '\n';
    const lines = existing.split(/\r?\n/);
    // Remove trailing empty element created by a trailing newline before rejoining.
    if (lines.length > 0 && lines[lines.length - 1] === '') {
      lines.pop();
    }

    let replaced = false;
    const updatedLines = lines.map((line) => {
      const trimmed = line.trim();
      if (trimmed.length === 0 || trimmed.startsWith('#') || trimmed.startsWith('!')) {
        return line;
      }
      if (/^eula\s*=/i.test(trimmed)) {
        replaced = true;
        return 'eula=true';
      }
      return line;
    });

    if (!replaced) {
      updatedLines.push('eula=true');
    }

    nextContent = `${updatedLines.join(eol)}${eol}`;
  }

  const tmpPath = path.join(trimmedDir, `eula.txt.tmp-${randomUUID()}`);
  try {
    await writeFile(tmpPath, nextContent, { encoding: 'utf8', flag: 'wx' });
    await renameWithRetry(tmpPath, eulaPath, options?.renameFn ?? rename);
  } catch (error) {
    await unlink(tmpPath).catch(() => undefined);
    throw error;
  }
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && 'code' in error;
}

/**
 * Manages the lifecycle of a local Minecraft Java server child process.
 */
export class MinecraftRunner {
  private readonly spawnFn: SpawnFunction;
  private readonly saveFlushTimeoutMs: number;
  private readonly stopTimeoutMs: number;
  private readonly forceKillTimeoutMs: number;
  private readonly javaDetectTimeoutMs: number;

  private child: ChildProcess | null = null;
  private starting = false;
  private exited = false;
  private ready = false;
  private stopTimedOut = false;
  private expectedShutdown = false;
  private saveFlushInProgress = false;

  private exitPromise: Promise<MinecraftExitEvent> | null = null;
  private resolveExitPromise: ((event: MinecraftExitEvent) => void) | null = null;
  private pendingSaveWaiter: PendingSaveWaiter | null = null;

  private stdoutBuffer = '';
  private stderrBuffer = '';
  private stdoutDecoder = new StringDecoder('utf8');
  private stderrDecoder = new StringDecoder('utf8');

  private readonly lineListeners = new Set<(event: MinecraftLogLine) => void>();
  private readonly readyListeners = new Set<() => void>();
  private readonly exitListeners = new Set<(event: MinecraftExitEvent) => void>();
  private readonly stopTimeoutListeners = new Set<() => void>();

  constructor(options: MinecraftRunnerOptions = {}) {
    this.spawnFn = options.spawnFn ?? defaultSpawn;
    this.saveFlushTimeoutMs = options.saveFlushTimeoutMs ?? DEFAULT_SAVE_FLUSH_TIMEOUT_MS;
    this.stopTimeoutMs = options.stopTimeoutMs ?? DEFAULT_STOP_TIMEOUT_MS;
    this.forceKillTimeoutMs = options.forceKillTimeoutMs ?? DEFAULT_FORCE_KILL_TIMEOUT_MS;
    this.javaDetectTimeoutMs = options.javaDetectTimeoutMs ?? DEFAULT_JAVA_DETECT_TIMEOUT_MS;

    assertPositiveFinite(this.saveFlushTimeoutMs, 'saveFlushTimeoutMs');
    assertPositiveFinite(this.stopTimeoutMs, 'stopTimeoutMs');
    assertPositiveFinite(this.forceKillTimeoutMs, 'forceKillTimeoutMs');
    assertPositiveFinite(this.javaDetectTimeoutMs, 'javaDetectTimeoutMs');
  }

  isRunning(): boolean {
    return this.child !== null && !this.exited;
  }

  isReady(): boolean {
    return this.isRunning() && this.ready;
  }

  isStopTimedOut(): boolean {
    return this.stopTimedOut;
  }

  getPid(): number | null {
    if (!this.isRunning() || this.child?.pid === undefined) {
      return null;
    }
    return this.child.pid;
  }

  onLine(listener: (event: MinecraftLogLine) => void): () => void {
    this.lineListeners.add(listener);
    return () => {
      this.lineListeners.delete(listener);
    };
  }

  onReady(listener: () => void): () => void {
    this.readyListeners.add(listener);
    return () => {
      this.readyListeners.delete(listener);
    };
  }

  onExit(listener: (event: MinecraftExitEvent) => void): () => void {
    this.exitListeners.add(listener);
    return () => {
      this.exitListeners.delete(listener);
    };
  }

  onStopTimeout(listener: () => void): () => void {
    this.stopTimeoutListeners.add(listener);
    return () => {
      this.stopTimeoutListeners.delete(listener);
    };
  }

  async start(options: MinecraftStartOptions): Promise<JavaDetectionResult> {
    if (this.isRunning() || this.starting) {
      throw new WorldPassError(
        'INVALID_STATE_TRANSITION',
        'Minecraft server process is already running.',
      );
    }

    const serverDir = options.serverDir.trim();
    if (serverDir.length === 0) {
      throw new ValidationError('serverDir must not be empty.');
    }

    const heapMinMb = options.heapMinMb ?? DEFAULT_HEAP_MIN_MB;
    const heapMaxMb = options.heapMaxMb ?? Math.max(DEFAULT_HEAP_MAX_MB, heapMinMb);
    assertPositiveInteger(heapMinMb, 'heapMinMb');
    assertPositiveInteger(heapMaxMb, 'heapMaxMb');
    if (heapMinMb > heapMaxMb) {
      throw new ValidationError('heapMinMb cannot exceed heapMaxMb.');
    }

    const jarName = (options.jarName ?? DEFAULT_SERVER_JAR).trim();
    if (jarName.length === 0) {
      throw new ValidationError('jarName must not be empty.');
    }

    const extraJvmArgs = options.extraJvmArgs ?? [];

    this.starting = true;
    try {
      const eulaStatus = await checkEula(serverDir);
      if (!eulaStatus.accepted) {
        throw new WorldPassError(
          'EULA_NOT_ACCEPTED',
          eulaStatus.exists
            ? 'Minecraft EULA is not accepted in eula.txt. Explicitly accept the EULA before starting the server.'
            : 'Minecraft eula.txt was not found in the server directory. Explicitly accept the EULA before starting the server.',
        );
      }

      const javaInfo = await detectJava(options.javaPath, {
        spawnFn: this.spawnFn,
        timeoutMs: this.javaDetectTimeoutMs,
      });

      const args: string[] = [
        `-Xms${heapMinMb}M`,
        `-Xmx${heapMaxMb}M`,
        ...extraJvmArgs,
        '-jar',
        jarName,
        'nogui',
      ];

      let child: ChildProcess;
      try {
        child = this.spawnFn(javaInfo.executablePath, args, {
          cwd: serverDir,
          stdio: ['pipe', 'pipe', 'pipe'],
          shell: false,
        });
      } catch (error) {
        throw new WorldPassError(
          'PROCESS_START_FAILED',
          `Failed to start Minecraft server process: ${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        );
      }

      this.attachChild(child);
      return javaInfo;
    } finally {
      this.starting = false;
    }
  }

  sendCommand(command: string): void {
    if (!this.isRunning() || this.child === null) {
      throw new WorldPassError(
        'PROCESS_NOT_RUNNING',
        'Cannot send command: Minecraft server is not running.',
      );
    }

    if (/[\r\n\0]/.test(command)) {
      throw new ValidationError('Command must not contain newline or null characters.');
    }

    const trimmed = command.trim();
    if (trimmed.length === 0) {
      throw new ValidationError('Command must not be empty.');
    }

    const stdin = this.child.stdin;
    if (stdin === null || stdin === undefined || stdin.destroyed || !stdin.writable) {
      throw new WorldPassError(
        'PROCESS_NOT_RUNNING',
        'Cannot send command: Minecraft server stdin is not available.',
      );
    }

    stdin.write(`${trimmed}\n`, () => {
      // Swallow async write errors (e.g. EPIPE) when the child closes stdin concurrently.
    });
  }

  async runWithSaveFlush<T>(archiveFn: () => Promise<T>): Promise<T> {
    if (!this.isRunning()) {
      throw new WorldPassError(
        'PROCESS_NOT_RUNNING',
        'Cannot flush save: Minecraft server is not running.',
      );
    }

    if (this.saveFlushInProgress) {
      throw new WorldPassError(
        'INVALID_STATE_TRANSITION',
        'A save flush sequence is already in progress.',
      );
    }

    this.saveFlushInProgress = true;
    let saveOffSent = false;

    try {
      this.sendCommand('save-off');
      saveOffSent = true;

      const savePromise = this.waitForSaveComplete();
      this.sendCommand('save-all flush');
      await savePromise;

      return await archiveFn();
    } finally {
      this.pendingSaveWaiter = null;
      this.saveFlushInProgress = false;

      if (saveOffSent && this.isRunning()) {
        try {
          this.sendCommand('save-on');
        } catch {
          // Process or stdin may have closed between check and write.
        }
      }
    }
  }

  async stop(): Promise<void> {
    if (!this.isRunning()) {
      return;
    }

    this.expectedShutdown = true;
    const exitPromise = this.exitPromise;

    if (exitPromise === null) {
      return;
    }

    try {
      this.sendCommand('stop');
    } catch {
      // If stdin already closed while exiting, continue waiting for exit.
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await new Promise<void>((resolve, reject) => {
        timer = setTimeout(() => {
          this.stopTimedOut = true;
          for (const listener of [...this.stopTimeoutListeners]) {
            listener();
          }
          reject(
            new WorldPassError(
              'STOP_TIMEOUT',
              `Minecraft server did not exit within ${this.stopTimeoutMs}ms after sending "stop". Use forceKill() to terminate it manually.`,
            ),
          );
        }, this.stopTimeoutMs);

        void exitPromise.then(() => {
          resolve();
        });
      });
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
  }

  async forceKill(): Promise<void> {
    if (!this.isRunning() || this.child === null) {
      return;
    }

    this.expectedShutdown = true;
    const child = this.child;
    const exitPromise = this.exitPromise;

    if (process.platform === 'win32' && child.pid !== undefined) {
      try {
        const killer = nodeSpawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
          shell: false,
          stdio: 'ignore',
        });
        killer.on('error', () => {
          // Best-effort process tree kill; ignore errors if taskkill is unavailable.
        });
        killer.unref?.();
      } catch {
        // Best-effort process tree kill; ignore spawn failures.
      }
    }

    try {
      child.kill('SIGKILL');
    } catch (error) {
      if (!isNodeError(error) || error.code !== 'ESRCH') {
        // Process may already have exited; ignore kill errors during force termination.
      }
    }

    if (exitPromise === null) {
      return;
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await new Promise<void>((resolve) => {
        timer = setTimeout(() => {
          resolve();
        }, this.forceKillTimeoutMs);

        void exitPromise.then(() => {
          resolve();
        });
      });
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
  }

  private attachChild(child: ChildProcess): void {
    this.child = child;
    this.exited = false;
    this.ready = false;
    this.stopTimedOut = false;
    this.expectedShutdown = false;
    this.stdoutBuffer = '';
    this.stderrBuffer = '';
    this.stdoutDecoder = new StringDecoder('utf8');
    this.stderrDecoder = new StringDecoder('utf8');

    this.exitPromise = new Promise<MinecraftExitEvent>((resolve) => {
      this.resolveExitPromise = resolve;
    });

    child.stdin?.on('error', () => {
      // Swallow EPIPE / broken pipe errors on process exit.
    });

    child.stdout?.on('data', (chunk: Buffer | string) => {
      this.handleStreamChunk('stdout', chunk);
    });
    child.stdout?.on('end', () => {
      this.flushStreamBuffer('stdout');
    });

    child.stderr?.on('data', (chunk: Buffer | string) => {
      this.handleStreamChunk('stderr', chunk);
    });
    child.stderr?.on('end', () => {
      this.flushStreamBuffer('stderr');
    });

    child.once('error', () => {
      this.finalizeExit(child, null, null);
    });

    child.once('exit', (code, signal) => {
      this.finalizeExit(child, code, signal);
    });

    child.once('close', (code, signal) => {
      this.finalizeExit(child, code, signal);
    });
  }

  private handleStreamChunk(stream: 'stdout' | 'stderr', chunk: Buffer | string): void {
    const decoder = stream === 'stdout' ? this.stdoutDecoder : this.stderrDecoder;
    const text = typeof chunk === 'string' ? chunk : decoder.write(chunk);
    const combined = (stream === 'stdout' ? this.stdoutBuffer : this.stderrBuffer) + text;

    const parts = combined.split(/\r?\n/);
    let remainder = parts.pop() ?? '';

    for (const line of parts) {
      this.emitBoundedLine(stream, line);
    }

    if (remainder.length > MAX_LINE_BUFFER_CHARS) {
      this.emitLine(stream, `${remainder.slice(0, MAX_LINE_BUFFER_CHARS)}${TRUNCATED_LINE_SUFFIX}`);
      remainder = '';
    }

    if (stream === 'stdout') {
      this.stdoutBuffer = remainder;
    } else {
      this.stderrBuffer = remainder;
    }
  }

  private flushStreamBuffer(stream: 'stdout' | 'stderr'): void {
    const decoder = stream === 'stdout' ? this.stdoutDecoder : this.stderrDecoder;
    const decodedTail = decoder.end();
    const remaining = (stream === 'stdout' ? this.stdoutBuffer : this.stderrBuffer) + decodedTail;

    if (stream === 'stdout') {
      this.stdoutBuffer = '';
    } else {
      this.stderrBuffer = '';
    }

    if (remaining.length > 0) {
      this.emitBoundedLine(stream, remaining);
    }
  }

  private emitBoundedLine(stream: 'stdout' | 'stderr', line: string): void {
    if (line.length > MAX_LINE_BUFFER_CHARS) {
      this.emitLine(stream, `${line.slice(0, MAX_LINE_BUFFER_CHARS)}${TRUNCATED_LINE_SUFFIX}`);
      return;
    }
    this.emitLine(stream, line);
  }

  private emitLine(stream: 'stdout' | 'stderr', line: string): void {
    const event: MinecraftLogLine = {
      stream,
      line,
      timestamp: new Date().toISOString(),
    };

    for (const listener of [...this.lineListeners]) {
      listener(event);
    }

    if (stream !== 'stdout') {
      return;
    }

    const cleanLine = normalizeConsoleLine(line);

    if (!this.ready && READY_LINE_PATTERN.test(cleanLine)) {
      this.ready = true;
      for (const listener of [...this.readyListeners]) {
        listener();
      }
    }

    if (this.pendingSaveWaiter !== null && SAVE_COMPLETE_LINE_PATTERN.test(cleanLine)) {
      const waiter = this.pendingSaveWaiter;
      this.pendingSaveWaiter = null;
      waiter.resolve();
    }
  }

  private waitForSaveComplete(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pendingSaveWaiter === null) {
          return;
        }
        this.pendingSaveWaiter = null;
        reject(
          new WorldPassError(
            'SAVE_FLUSH_TIMEOUT',
            `Timed out after ${this.saveFlushTimeoutMs}ms waiting for Minecraft server to emit "${SAVE_COMPLETE_MARKER}".`,
          ),
        );
      }, this.saveFlushTimeoutMs);

      this.pendingSaveWaiter = {
        resolve: () => {
          clearTimeout(timer);
          resolve();
        },
        reject: (error: Error) => {
          clearTimeout(timer);
          reject(error);
        },
      };
    });
  }

  private finalizeExit(
    exitingChild: ChildProcess,
    code: number | null,
    signal: NodeJS.Signals | null,
  ): void {
    if (this.child !== exitingChild || this.exited) {
      return;
    }

    this.flushStreamBuffer('stdout');
    this.flushStreamBuffer('stderr');

    this.exited = true;
    this.ready = false;
    this.child = null;

    if (this.pendingSaveWaiter !== null) {
      const waiter = this.pendingSaveWaiter;
      this.pendingSaveWaiter = null;
      waiter.reject(
        new WorldPassError(
          'PROCESS_NOT_RUNNING',
          'Minecraft server exited before save flush completed.',
        ),
      );
    }

    const event: MinecraftExitEvent = {
      code,
      signal,
      expected: this.expectedShutdown,
    };

    const resolveExit = this.resolveExitPromise;
    this.resolveExitPromise = null;
    this.exitPromise = null;
    resolveExit?.(event);

    for (const listener of [...this.exitListeners]) {
      listener(event);
    }
  }
}
