/**
 * playit.gg v2.x daemon (`playitd`) IPC v3 protocol parser and NDJSON socket client.
 */

import { createConnection } from 'node:net';
import { homedir } from 'node:os';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { ValidationError, WorldPassError } from '../../shared/errors';

export const PLAYIT_IPC_VERSION = 3;
export const DEFAULT_HANDSHAKE_TIMEOUT_MS = 5_000;
export const MAX_LINE_BUFFER_CHARS = 65_536;

const REDACTED_TOKEN = '[REDACTED]';
const MINECRAFT_DEFAULT_PORT_SUFFIX = ':25565';
const WINDOWS_PIPE_PATH = '\\\\.\\pipe\\playitd-system';
const LINUX_SOCKET_PATH = '/run/playit/playitd.sock';

export interface PlayitIpcSocket {
  readonly destroyed: boolean;
  write(data: string | Uint8Array): boolean;
  end(): this;
  destroy(error?: Error): this;
  on(event: 'data', listener: (chunk: Buffer | string) => void): this;
  on(event: 'close', listener: (hadError: boolean) => void): this;
  on(event: 'end', listener: () => void): this;
  on(event: 'error', listener: (error: Error) => void): this;
  once(event: 'connect', listener: () => void): this;
  once(event: 'close', listener: (hadError: boolean) => void): this;
  once(event: 'end', listener: () => void): this;
  once(event: 'error', listener: (error: Error) => void): this;
  removeListener(event: 'data', listener: (chunk: Buffer | string) => void): this;
  removeListener(event: 'connect', listener: () => void): this;
  removeListener(event: 'close', listener: (hadError: boolean) => void): this;
  removeListener(event: 'end', listener: () => void): this;
  removeListener(event: 'error', listener: (error: Error) => void): this;
}

export type PlayitSocketConnectFn = (socketPath: string) => PlayitIpcSocket;

export interface PlayitV2TunnelState {
  readonly id: string;
  readonly display_address: string;
  readonly destination: string;
  readonly is_disabled: boolean;
  readonly disabled_reason?: string | null | undefined;
}

export interface PlayitV2ServiceError {
  readonly code: string;
  readonly message: string;
  readonly retryable?: boolean | undefined;
  readonly details?: unknown;
}

export interface PlayitV2AgentState {
  readonly tunnels: readonly PlayitV2TunnelState[];
  readonly pending_tunnels?: readonly PlayitV2TunnelState[] | undefined;
  readonly account_status?: string | null | undefined;
  readonly agent_id?: string | null | undefined;
}

export type PlayitV2LifecycleState =
  | 'starting'
  | 'waiting_for_secret'
  | 'running'
  | 'stopping'
  | 'has_invalid_secret'
  | 'disabled_over_limit'
  | 'error'
  | (string & {});

export interface PlayitV2Lifecycle {
  readonly state: PlayitV2LifecycleState;
  readonly data?: PlayitV2AgentState | PlayitV2ServiceError | string | null | undefined;
}

export interface PlayitV2ServiceStatus {
  readonly phase?: string | null | undefined;
  readonly version?: string | null | undefined;
  readonly socket_path?: string | null | undefined;
  readonly has_secret?: boolean | undefined;
  readonly last_error?: PlayitV2ServiceError | string | null | undefined;
}

export interface PlayitV2Snapshot {
  readonly status?: PlayitV2ServiceStatus | undefined;
  readonly lifecycle?: PlayitV2Lifecycle | undefined;
}

export interface PlayitV2LogEvent {
  readonly timestamp?: string | number | undefined;
  readonly level?: string | undefined;
  readonly target?: string | undefined;
  readonly message: string;
}

export type PlayitIpcFrame =
  | {
      readonly kind: 'hello';
      readonly ipcVersion: number;
      readonly version?: string | undefined;
    }
  | {
      readonly kind: 'subscribe_response';
      readonly requestId: number | null;
      readonly snapshot: PlayitV2Snapshot;
    }
  | {
      readonly kind: 'error_response';
      readonly requestId: number | null;
      readonly error: PlayitV2ServiceError;
    }
  | {
      readonly kind: 'lifecycle_event';
      readonly lifecycle: PlayitV2Lifecycle;
    }
  | {
      readonly kind: 'status_event';
      readonly status: PlayitV2ServiceStatus;
    }
  | {
      readonly kind: 'log_event';
      readonly log: PlayitV2LogEvent;
    }
  | {
      readonly kind: 'unknown';
      readonly messageKind?: string | undefined;
      readonly eventType?: string | undefined;
    };

export interface PlayitLifecycleUpdate {
  readonly status: 'stopped' | 'starting' | 'connected' | 'error';
  readonly address: string | null;
  readonly errorMessage: string | null;
}

export interface PlayitV2IpcClientOptions {
  readonly socketPath: string;
  readonly connectSocket?: PlayitSocketConnectFn | undefined;
  readonly handshakeTimeoutMs?: number | undefined;
  readonly secretKey?: string | null | undefined;
  readonly onLifecycle?: ((lifecycle: PlayitV2Lifecycle) => void) | undefined;
  readonly onLog?: ((line: string) => void) | undefined;
  readonly onDisconnect?: ((reason: string) => void) | undefined;
  readonly onError?: ((error: Error) => void) | undefined;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function redactIpcSecret(text: string, secretKey?: string | null): string {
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function toOptionalNullableString(value: unknown): string | null | undefined {
  if (value === null) {
    return null;
  }
  return typeof value === 'string' ? value : undefined;
}

function toOptionalBoolean(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

function parseServiceError(value: unknown): PlayitV2ServiceError | null {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.length === 0) {
      return null;
    }
    return { code: 'daemon_error', message: trimmed };
  }

  if (!isRecord(value)) {
    return null;
  }

  const code = toOptionalString(value['code']) ?? toOptionalString(value['error_code']);
  const message =
    toOptionalString(value['message']) ??
    toOptionalString(value['reason']) ??
    toOptionalString(value['error']);

  if (code === undefined && message === undefined) {
    return null;
  }

  const retryable = toOptionalBoolean(value['retryable']);
  const hasDetails = 'details' in value && value['details'] !== undefined;

  return {
    code: code ?? 'daemon_error',
    message: message ?? code ?? 'playit daemon error',
    ...(retryable !== undefined ? { retryable } : {}),
    ...(hasDetails ? { details: value['details'] } : {}),
  };
}

function parseTunnelState(value: unknown): PlayitV2TunnelState | null {
  if (!isRecord(value)) {
    return null;
  }

  const displayAddress = toOptionalString(value['display_address']);
  if (displayAddress === undefined) {
    return null;
  }

  const id = toOptionalString(value['id']) ?? '';
  const destination = toOptionalString(value['destination']) ?? '';
  const isDisabled = value['is_disabled'] === true;
  const disabledReason = toOptionalNullableString(value['disabled_reason']);

  return {
    id,
    display_address: displayAddress,
    destination,
    is_disabled: isDisabled,
    ...(disabledReason !== undefined ? { disabled_reason: disabledReason } : {}),
  };
}

function parseTunnelArray(value: unknown): readonly PlayitV2TunnelState[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const tunnels: PlayitV2TunnelState[] = [];
  for (const item of value) {
    const parsed = parseTunnelState(item);
    if (parsed !== null) {
      tunnels.push(parsed);
    }
  }
  return tunnels;
}

/**
 * Parses agent state while intentionally stripping sensitive fields like `login_link`.
 */
function parseAgentState(value: unknown): PlayitV2AgentState | null {
  if (!isRecord(value)) {
    return null;
  }

  const tunnels = parseTunnelArray(value['tunnels']);
  if (tunnels === undefined) {
    return null;
  }

  const pendingTunnels = parseTunnelArray(value['pending_tunnels']);
  const accountStatus = toOptionalNullableString(value['account_status']);
  const agentId = toOptionalNullableString(value['agent_id']);

  return {
    tunnels,
    ...(pendingTunnels !== undefined ? { pending_tunnels: pendingTunnels } : {}),
    ...(accountStatus !== undefined ? { account_status: accountStatus } : {}),
    ...(agentId !== undefined ? { agent_id: agentId } : {}),
  };
}

function parseLifecycle(value: unknown): PlayitV2Lifecycle | null {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? { state: trimmed } : null;
  }

  if (!isRecord(value)) {
    return null;
  }

  const state = toOptionalString(value['state']) ?? toOptionalString(value['type']);
  if (state === undefined || state.trim().length === 0) {
    return null;
  }

  const rawData = value['data'];
  if (rawData === undefined) {
    return { state };
  }
  if (rawData === null) {
    return { state, data: null };
  }
  if (typeof rawData === 'string') {
    return { state, data: rawData };
  }

  const agentState = parseAgentState(rawData);
  if (agentState !== null) {
    return { state, data: agentState };
  }

  const serviceError = parseServiceError(rawData);
  if (serviceError !== null) {
    return { state, data: serviceError };
  }

  return { state };
}

function parseServiceStatus(value: unknown): PlayitV2ServiceStatus | null {
  if (!isRecord(value)) {
    return null;
  }

  const phase = toOptionalNullableString(value['phase']);
  const version = toOptionalNullableString(value['version']);
  const socketPath = toOptionalNullableString(value['socket_path']);
  const hasSecret = toOptionalBoolean(value['has_secret']);

  let lastError: PlayitV2ServiceError | string | null | undefined;
  if ('last_error' in value) {
    const rawLastError = value['last_error'];
    if (rawLastError === null) {
      lastError = null;
    } else if (typeof rawLastError === 'string') {
      lastError = rawLastError;
    } else {
      lastError = parseServiceError(rawLastError) ?? undefined;
    }
  }

  return {
    ...(phase !== undefined ? { phase } : {}),
    ...(version !== undefined ? { version } : {}),
    ...(socketPath !== undefined ? { socket_path: socketPath } : {}),
    ...(hasSecret !== undefined ? { has_secret: hasSecret } : {}),
    ...(lastError !== undefined ? { last_error: lastError } : {}),
  };
}

function parseLogEvent(value: unknown): PlayitV2LogEvent | null {
  if (typeof value === 'string') {
    return { message: value };
  }

  if (!isRecord(value)) {
    return null;
  }

  const message =
    toOptionalString(value['message']) ??
    toOptionalString(value['line']) ??
    toOptionalString(value['text']);

  if (message === undefined) {
    return null;
  }

  const rawTimestamp = value['timestamp'];
  const timestamp =
    typeof rawTimestamp === 'string' || typeof rawTimestamp === 'number' ? rawTimestamp : undefined;
  const level = toOptionalString(value['level']);
  const target = toOptionalString(value['target']);

  return {
    ...(timestamp !== undefined ? { timestamp } : {}),
    ...(level !== undefined ? { level } : {}),
    ...(target !== undefined ? { target } : {}),
    message,
  };
}

function isAgentState(data: PlayitV2Lifecycle['data']): data is PlayitV2AgentState {
  return isRecord(data) && Array.isArray(data['tunnels']);
}

function extractLifecycleErrorMessage(data: PlayitV2Lifecycle['data']): string | null {
  if (typeof data === 'string') {
    const trimmed = data.trim();
    return trimmed.length > 0 ? trimmed : null;
  }

  if (isRecord(data)) {
    const message = toOptionalString(data['message']);
    if (message !== undefined && message.trim().length > 0) {
      return message.trim();
    }
    const code = toOptionalString(data['code']);
    if (code !== undefined && code.trim().length > 0) {
      return code.trim();
    }
  }

  return null;
}

/**
 * Returns the platform-default `playitd` IPC socket / named pipe path.
 */
export function getDefaultPlayitSocketPath(
  platform: NodeJS.Platform = process.platform,
  homeDir: string = homedir(),
): string {
  if (platform === 'darwin') {
    return path.posix.join(homeDir, 'Library', 'Application Support', 'playit_gg', 'playitd.sock');
  }
  if (platform === 'win32') {
    return WINDOWS_PIPE_PATH;
  }
  return LINUX_SOCKET_PATH;
}

/**
 * Extracts a `--socket-path` value from CLI extra arguments, supporting both
 * `--socket-path <value>` and `--socket-path=<value>`.
 */
export function extractSocketPathArg(extraArgs?: readonly string[]): string | null {
  if (extraArgs === undefined || extraArgs.length === 0) {
    return null;
  }

  let resolved: string | null = null;
  for (let i = 0; i < extraArgs.length; i += 1) {
    const arg = extraArgs[i];
    if (arg === undefined) {
      continue;
    }

    if (arg === '--socket-path') {
      const next = extraArgs[i + 1];
      if (next !== undefined) {
        const trimmed = next.trim();
        if (trimmed.length > 0) {
          resolved = trimmed;
        }
        i += 1;
      }
      continue;
    }

    if (arg.startsWith('--socket-path=')) {
      const value = arg.slice('--socket-path='.length).trim();
      if (value.length > 0) {
        resolved = value;
      }
    }
  }

  return resolved;
}

/**
 * Safely parses a single NDJSON line from `playitd` IPC v3 into a typed frame.
 * Returns `null` for blank or malformed lines.
 */
export function parsePlayitIpcFrame(line: string): PlayitIpcFrame | null {
  const trimmed = line.trim();
  if (trimmed.length === 0) {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }

  if (!isRecord(parsed)) {
    return null;
  }

  const messageKind = toOptionalString(parsed['message_kind']);
  const data = parsed['data'];

  if (messageKind === 'hello' && isRecord(data)) {
    const protocol = isRecord(data['protocol']) ? data['protocol'] : undefined;
    const rawIpcVersion = protocol?.['ipc_version'] ?? data['ipc_version'];
    const ipcVersion = typeof rawIpcVersion === 'number' ? rawIpcVersion : 0;
    const version =
      toOptionalString(data['version']) ??
      toOptionalString(data['service_version']) ??
      toOptionalString(protocol?.['version']);

    return {
      kind: 'hello',
      ipcVersion,
      ...(version !== undefined ? { version } : {}),
    };
  }

  if (messageKind === 'response' && isRecord(data)) {
    const requestId = typeof data['request_id'] === 'number' ? data['request_id'] : null;
    const response = data['response'];

    if (isRecord(response)) {
      const responseType = toOptionalString(response['type']);
      const responseData = response['data'];

      if (responseType === 'subscribe') {
        const rawSnapshot =
          isRecord(responseData) && isRecord(responseData['snapshot'])
            ? responseData['snapshot']
            : isRecord(response['snapshot'])
              ? response['snapshot']
              : isRecord(responseData)
                ? responseData
                : {};

        const status = parseServiceStatus(rawSnapshot['status']);
        const lifecycle = parseLifecycle(rawSnapshot['lifecycle']);

        return {
          kind: 'subscribe_response',
          requestId,
          snapshot: {
            ...(status !== null ? { status } : {}),
            ...(lifecycle !== null ? { lifecycle } : {}),
          },
        };
      }

      if (responseType === 'error') {
        const error = parseServiceError(responseData) ??
          parseServiceError(response['error']) ??
          parseServiceError(response) ?? {
            code: 'daemon_error',
            message: 'playit daemon returned an error response.',
          };
        return {
          kind: 'error_response',
          requestId,
          error,
        };
      }

      return {
        kind: 'unknown',
        messageKind: 'response',
        ...(responseType !== undefined ? { eventType: responseType } : {}),
      };
    }

    const fallbackError = parseServiceError(data['error']) ?? parseServiceError(data);
    if (fallbackError !== null) {
      return {
        kind: 'error_response',
        requestId,
        error: fallbackError,
      };
    }

    return { kind: 'unknown', messageKind: 'response' };
  }

  if (messageKind === 'event' && isRecord(data)) {
    const event = data['event'];
    if (!isRecord(event)) {
      return { kind: 'unknown', messageKind: 'event' };
    }

    const eventType = toOptionalString(event['type']);
    const eventData = event['data'];

    if (eventType === 'lifecycle') {
      const lifecycle = parseLifecycle(eventData ?? event['lifecycle']);
      if (lifecycle !== null) {
        return { kind: 'lifecycle_event', lifecycle };
      }
    }

    if (eventType === 'status') {
      const status = parseServiceStatus(eventData ?? event['status']);
      if (status !== null) {
        return { kind: 'status_event', status };
      }
    }

    if (eventType === 'log') {
      const log = parseLogEvent(eventData ?? event['log']);
      if (log !== null) {
        return { kind: 'log_event', log };
      }
    }

    return {
      kind: 'unknown',
      messageKind: 'event',
      ...(eventType !== undefined ? { eventType } : {}),
    };
  }

  // Handle top-level ServiceResponse::Error frames (e.g. Linux `access_denied`).
  if (messageKind === 'error' || parsed['type'] === 'error') {
    const error = parseServiceError(data) ??
      parseServiceError(parsed['error']) ??
      parseServiceError(parsed) ?? {
        code: 'daemon_error',
        message: 'playit daemon returned an error.',
      };
    return {
      kind: 'error_response',
      requestId: typeof parsed['request_id'] === 'number' ? parsed['request_id'] : null,
      error,
    };
  }

  if ('error' in parsed || ('code' in parsed && 'message' in parsed)) {
    const error = parseServiceError(parsed['error']) ?? parseServiceError(parsed);
    if (error !== null) {
      return {
        kind: 'error_response',
        requestId: typeof parsed['request_id'] === 'number' ? parsed['request_id'] : null,
        error,
      };
    }
  }

  return {
    kind: 'unknown',
    ...(messageKind !== undefined ? { messageKind } : {}),
  };
}

/**
 * Selects the primary active tunnel address from a `playitd` tunnel list.
 * Skips disabled tunnels and blank addresses, preferring tunnels targeting `:25565`.
 */
export function selectPrimaryTunnelAddress(tunnels: readonly PlayitV2TunnelState[]): string | null {
  let firstEnabled: string | null = null;

  for (const tunnel of tunnels) {
    if (tunnel.is_disabled) {
      continue;
    }
    const address = tunnel.display_address.trim();
    if (address.length === 0) {
      continue;
    }

    if (tunnel.destination.trim().endsWith(MINECRAFT_DEFAULT_PORT_SUFFIX)) {
      return address;
    }

    if (firstEnabled === null) {
      firstEnabled = address;
    }
  }

  return firstEnabled;
}

/**
 * Maps a `playitd` IPC v3 lifecycle state into WorldPass tunnel status, address, and error message.
 */
export function deriveLifecycleUpdate(lifecycle: PlayitV2Lifecycle): PlayitLifecycleUpdate {
  switch (lifecycle.state) {
    case 'running': {
      const tunnels = isAgentState(lifecycle.data) ? lifecycle.data.tunnels : [];
      return {
        status: 'connected',
        address: selectPrimaryTunnelAddress(tunnels),
        errorMessage: null,
      };
    }

    case 'starting':
    case 'waiting_for_secret':
      return {
        status: 'starting',
        address: null,
        errorMessage: null,
      };

    case 'stopping':
      return {
        status: 'stopped',
        address: null,
        errorMessage: null,
      };

    case 'has_invalid_secret':
      return {
        status: 'error',
        address: null,
        errorMessage:
          extractLifecycleErrorMessage(lifecycle.data) ??
          'playit daemon rejected the configured secret key.',
      };

    case 'disabled_over_limit':
      return {
        status: 'error',
        address: null,
        errorMessage:
          extractLifecycleErrorMessage(lifecycle.data) ??
          'playit tunnel is disabled because the account tunnel limit was exceeded.',
      };

    case 'error':
      return {
        status: 'error',
        address: null,
        errorMessage:
          extractLifecycleErrorMessage(lifecycle.data) ?? 'playit daemon reported an error.',
      };

    default:
      return {
        status: 'starting',
        address: null,
        errorMessage: null,
      };
  }
}

/**
 * Formats a `playitd` log event for console display, or returns `null` if blank.
 */
export function formatPlayitV2LogEvent(log: PlayitV2LogEvent): string | null {
  const message = log.message.trim();
  if (message.length === 0) {
    return null;
  }

  const level = log.level?.trim().toUpperCase();
  const target = log.target?.trim();

  const prefixParts: string[] = [];
  if (level !== undefined && level.length > 0) {
    prefixParts.push(`[${level}]`);
  }
  if (target !== undefined && target.length > 0) {
    prefixParts.push(`${target}:`);
  }

  if (prefixParts.length === 0) {
    return message;
  }
  return `${prefixParts.join(' ')} ${message}`;
}

const noopSocketErrorListener = (): void => undefined;

function defaultConnectSocket(socketPath: string): PlayitIpcSocket {
  return createConnection(socketPath) as unknown as PlayitIpcSocket;
}

/**
 * NDJSON IPC v3 client for the `playit` v2.x background daemon (`playitd`).
 */
export class PlayitV2IpcClient {
  private readonly socketPath: string;
  private readonly connectSocket: PlayitSocketConnectFn;
  private readonly handshakeTimeoutMs: number;
  private readonly secretKey: string | null;
  private readonly onLifecycle: ((lifecycle: PlayitV2Lifecycle) => void) | undefined;
  private readonly onLog: ((line: string) => void) | undefined;
  private readonly onDisconnect: ((reason: string) => void) | undefined;
  private readonly onError: ((error: Error) => void) | undefined;

  private socket: PlayitIpcSocket | null = null;
  private connecting = false;
  private connected = false;
  private closed = false;
  private handshakeTimer: ReturnType<typeof setTimeout> | null = null;
  private cleanupListeners: (() => void) | null = null;
  private rejectPendingConnect: ((error: Error) => void) | null = null;
  private secretProvisioned = false;
  private lastKnownHasSecret: boolean | undefined;

  constructor(options: PlayitV2IpcClientOptions) {
    const socketPath = options.socketPath.trim();
    if (socketPath.length === 0) {
      throw new ValidationError('playit IPC socketPath must not be empty.');
    }

    const handshakeTimeoutMs = options.handshakeTimeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS;
    if (!Number.isFinite(handshakeTimeoutMs) || handshakeTimeoutMs <= 0) {
      throw new ValidationError('handshakeTimeoutMs must be a positive finite number.');
    }

    const normalizedSecret = options.secretKey?.trim() ?? '';

    this.socketPath = socketPath;
    this.connectSocket = options.connectSocket ?? defaultConnectSocket;
    this.handshakeTimeoutMs = handshakeTimeoutMs;
    this.secretKey = normalizedSecret.length > 0 ? normalizedSecret : null;
    this.onLifecycle = options.onLifecycle;
    this.onLog = options.onLog;
    this.onDisconnect = options.onDisconnect;
    this.onError = options.onError;
  }

  async connect(): Promise<void> {
    if (this.connecting || this.connected) {
      throw new WorldPassError(
        'INVALID_STATE_TRANSITION',
        'playit IPC client is already connecting or connected.',
      );
    }

    this.connecting = true;
    this.closed = false;
    this.secretProvisioned = false;
    this.lastKnownHasSecret = undefined;

    let socket: PlayitIpcSocket;
    try {
      socket = this.connectSocket(this.socketPath);
    } catch (error) {
      this.connecting = false;
      throw this.createRedactedStartError(
        `Failed to connect to playit daemon socket: ${error instanceof Error ? error.message : String(error)}`,
        error,
      );
    }

    this.socket = socket;

    return new Promise<void>((resolve, reject) => {
      const decoder = new StringDecoder('utf8');
      let buffer = '';
      let droppingOversizedLine = false;
      let settled = false;
      let subscribeSent = false;
      let disconnectEmitted = false;
      let lastSocketErrorMessage: string | null = null;

      const clearHandshakeTimer = (): void => {
        if (this.handshakeTimer !== null) {
          clearTimeout(this.handshakeTimer);
          this.handshakeTimer = null;
        }
      };

      const detachListeners = (): void => {
        socket.removeListener('data', onData);
        socket.removeListener('error', onSocketError);
        socket.removeListener('close', onSocketClose);
        if (this.cleanupListeners === detachListeners) {
          this.cleanupListeners = null;
        }
      };

      const destroySocketQuietly = (): void => {
        socket.on('error', noopSocketErrorListener);
        try {
          socket.end();
        } catch {
          // Ignore errors when closing an already-closed socket.
        }
        try {
          if (!socket.destroyed) {
            socket.destroy();
          }
        } catch {
          // Ignore destroy errors.
        }
        if (this.socket === socket) {
          this.socket = null;
        }
      };

      const failHandshake = (error: Error): void => {
        if (settled) {
          return;
        }
        settled = true;
        this.connecting = false;
        this.connected = false;
        this.rejectPendingConnect = null;
        clearHandshakeTimer();
        detachListeners();
        destroySocketQuietly();
        reject(error);
      };

      const succeedHandshake = (): void => {
        if (settled) {
          return;
        }
        settled = true;
        this.connecting = false;
        this.connected = true;
        this.rejectPendingConnect = null;
        clearHandshakeTimer();
        resolve();
      };

      this.rejectPendingConnect = failHandshake;
      this.cleanupListeners = detachListeners;

      const sendRequest = (requestId: number, request: Record<string, unknown>): void => {
        const payload = `${JSON.stringify({
          ipc_version: PLAYIT_IPC_VERSION,
          request_id: requestId,
          request,
        })}\n`;
        socket.write(payload);
      };

      const maybeProvisionSecret = (lifecycleState?: string): void => {
        if (this.secretKey === null || this.secretProvisioned) {
          return;
        }
        const shouldProvision =
          this.lastKnownHasSecret === false ||
          (this.lastKnownHasSecret !== true && lifecycleState === 'waiting_for_secret');
        if (!shouldProvision) {
          return;
        }
        this.secretProvisioned = true;
        sendRequest(2, { type: 'set_secret', secret: this.secretKey });
      };

      const handleFrame = (frame: PlayitIpcFrame): void => {
        if (!settled) {
          if (frame.kind === 'hello') {
            if (frame.ipcVersion !== PLAYIT_IPC_VERSION) {
              failHandshake(
                new WorldPassError(
                  'UNSUPPORTED_VERSION',
                  `Unsupported playit daemon IPC protocol version: ${frame.ipcVersion}. Expected version ${PLAYIT_IPC_VERSION}.`,
                ),
              );
              return;
            }

            if (!subscribeSent) {
              subscribeSent = true;
              try {
                sendRequest(1, { type: 'subscribe' });
              } catch (error) {
                failHandshake(
                  this.createRedactedStartError(
                    `Failed to send subscribe request to playit daemon: ${error instanceof Error ? error.message : String(error)}`,
                    error,
                  ),
                );
              }
            }
            return;
          }

          if (frame.kind === 'subscribe_response') {
            if (frame.snapshot.status?.has_secret !== undefined) {
              this.lastKnownHasSecret = frame.snapshot.status.has_secret;
            }
            if (frame.snapshot.lifecycle !== undefined) {
              this.onLifecycle?.(frame.snapshot.lifecycle);
            }
            try {
              maybeProvisionSecret(frame.snapshot.lifecycle?.state);
            } catch (error) {
              failHandshake(
                this.createRedactedStartError(
                  `Failed to provision playit secret key: ${error instanceof Error ? error.message : String(error)}`,
                  error,
                ),
              );
              return;
            }
            succeedHandshake();
            return;
          }

          if (frame.kind === 'error_response') {
            failHandshake(
              this.createRedactedStartError(
                `playit daemon rejected IPC request (${frame.error.code}): ${frame.error.message}`,
              ),
            );
            return;
          }

          return;
        }

        // Post-handshake live event handling
        switch (frame.kind) {
          case 'lifecycle_event':
            this.onLifecycle?.(frame.lifecycle);
            try {
              maybeProvisionSecret(frame.lifecycle.state);
            } catch (error) {
              this.onError?.(
                this.createRedactedStartError(
                  `Failed to provision playit secret key: ${error instanceof Error ? error.message : String(error)}`,
                  error,
                ),
              );
            }
            break;

          case 'status_event':
            if (frame.status.has_secret !== undefined) {
              this.lastKnownHasSecret = frame.status.has_secret;
            }
            break;

          case 'log_event': {
            const formatted = formatPlayitV2LogEvent(frame.log);
            if (formatted !== null) {
              this.onLog?.(redactIpcSecret(formatted, this.secretKey));
            }
            break;
          }

          case 'error_response':
            this.onError?.(
              this.createRedactedStartError(
                `playit daemon IPC error (${frame.error.code}): ${frame.error.message}`,
              ),
            );
            break;

          default:
            break;
        }
      };

      const processLine = (rawLine: string): void => {
        if (this.closed) {
          return;
        }
        const frame = parsePlayitIpcFrame(rawLine);
        if (frame !== null) {
          handleFrame(frame);
        }
      };

      const drainBuffer = (): void => {
        let newlineIndex = buffer.indexOf('\n');
        while (newlineIndex !== -1) {
          const rawLine = buffer.slice(0, newlineIndex);
          buffer = buffer.slice(newlineIndex + 1);

          if (droppingOversizedLine) {
            droppingOversizedLine = false;
          } else if (rawLine.length <= MAX_LINE_BUFFER_CHARS) {
            processLine(rawLine);
          }

          newlineIndex = buffer.indexOf('\n');
        }

        if (buffer.length > MAX_LINE_BUFFER_CHARS) {
          buffer = '';
          droppingOversizedLine = true;
        }
      };

      const onData = (chunk: Buffer | string): void => {
        if (this.closed) {
          return;
        }
        buffer += typeof chunk === 'string' ? chunk : decoder.write(chunk);
        drainBuffer();
      };

      const onSocketError = (error: Error): void => {
        const redactedMessage = redactIpcSecret(error.message, this.secretKey);
        lastSocketErrorMessage = redactedMessage;

        if (!settled) {
          failHandshake(
            this.createRedactedStartError(
              `playit daemon IPC socket error: ${redactedMessage}`,
              error,
            ),
          );
          return;
        }

        if (!this.closed) {
          const redactedError = this.redactErrorInstance(error);
          this.onError?.(redactedError);
        }
      };

      const onSocketClose = (hadError: boolean): void => {
        const trailing = decoder.end();
        if (trailing.length > 0 && !this.closed) {
          buffer += trailing;
          drainBuffer();
        }

        clearHandshakeTimer();
        detachListeners();

        if (this.socket === socket) {
          this.socket = null;
        }
        this.connected = false;
        this.connecting = false;

        if (!settled) {
          failHandshake(
            this.createRedactedStartError(
              lastSocketErrorMessage !== null
                ? `playit daemon IPC connection closed during handshake: ${lastSocketErrorMessage}`
                : 'playit daemon IPC connection closed before handshake completed.',
            ),
          );
          return;
        }

        if (!this.closed && !disconnectEmitted) {
          disconnectEmitted = true;
          const reason =
            lastSocketErrorMessage !== null
              ? `playit daemon IPC connection lost: ${lastSocketErrorMessage}`
              : hadError
                ? 'playit daemon IPC connection closed with an error.'
                : 'playit daemon IPC connection closed unexpectedly.';
          this.onDisconnect?.(redactIpcSecret(reason, this.secretKey));
        }
      };

      this.handshakeTimer = setTimeout(() => {
        failHandshake(
          new WorldPassError(
            'PROCESS_START_FAILED',
            `Timed out waiting for playit daemon IPC handshake after ${this.handshakeTimeoutMs}ms.`,
          ),
        );
      }, this.handshakeTimeoutMs);

      socket.on('data', onData);
      socket.on('error', onSocketError);
      socket.on('close', onSocketClose);
    });
  }

  close(): void {
    this.closed = true;

    if (this.handshakeTimer !== null) {
      clearTimeout(this.handshakeTimer);
      this.handshakeTimer = null;
    }

    if (this.cleanupListeners !== null) {
      this.cleanupListeners();
      this.cleanupListeners = null;
    }

    const pendingReject = this.rejectPendingConnect;
    this.rejectPendingConnect = null;

    const socket = this.socket;
    this.socket = null;
    this.connecting = false;
    this.connected = false;

    if (socket !== null) {
      // Absorb any late 'error' events emitted during socket teardown.
      socket.on('error', noopSocketErrorListener);
      try {
        socket.end();
      } catch {
        // Ignore close errors.
      }
      try {
        if (!socket.destroyed) {
          socket.destroy();
        }
      } catch {
        // Ignore destroy errors.
      }
    }

    if (pendingReject !== null) {
      pendingReject(
        new WorldPassError('PROCESS_START_FAILED', 'playit daemon IPC client was closed.'),
      );
    }
  }

  private createRedactedStartError(message: string, cause?: unknown): WorldPassError {
    const redactedMessage = redactIpcSecret(message, this.secretKey);
    const redactedCause = cause instanceof Error ? this.redactErrorInstance(cause) : cause;
    const error = new WorldPassError(
      'PROCESS_START_FAILED',
      redactedMessage,
      redactedCause !== undefined ? { cause: redactedCause } : undefined,
    );
    if (error.stack !== undefined) {
      error.stack = redactIpcSecret(error.stack, this.secretKey);
    }
    return error;
  }

  private redactErrorInstance(error: Error): Error {
    if (this.secretKey === null) {
      return error;
    }
    const redacted = new Error(
      redactIpcSecret(error.message, this.secretKey),
    ) as NodeJS.ErrnoException;
    redacted.name = error.name;
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== undefined) {
      redacted.code = code;
    }
    if (error.stack !== undefined) {
      redacted.stack = redactIpcSecret(error.stack, this.secretKey);
    }
    return redacted;
  }
}
