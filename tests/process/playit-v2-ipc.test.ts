import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isWorldPassError, ValidationError } from '../../src/shared/errors';
import {
  deriveLifecycleUpdate,
  extractSocketPathArg,
  formatPlayitV2LogEvent,
  getDefaultPlayitSocketPath,
  MAX_LINE_BUFFER_CHARS,
  parsePlayitIpcFrame,
  PlayitV2IpcClient,
  selectPrimaryTunnelAddress,
  type PlayitIpcSocket,
  type PlayitV2Lifecycle,
  type PlayitV2TunnelState,
} from '../../src/main/process/playit-v2-ipc';

class MockIpcSocket extends EventEmitter implements PlayitIpcSocket {
  destroyed = false;
  ended = false;
  readonly written: string[] = [];

  write(data: string | Uint8Array): boolean {
    this.written.push(typeof data === 'string' ? data : Buffer.from(data).toString('utf8'));
    return true;
  }

  end(): this {
    this.ended = true;
    return this;
  }

  destroy(): this {
    this.destroyed = true;
    return this;
  }

  sendFrame(frame: unknown): void {
    this.emit('data', Buffer.from(`${JSON.stringify(frame)}\n`, 'utf8'));
  }

  sendRaw(text: string): void {
    this.emit('data', Buffer.from(text, 'utf8'));
  }
}

function makeHelloFrame(ipcVersion = 3): Record<string, unknown> {
  return {
    message_kind: 'hello',
    data: {
      protocol: {
        ipc_version: ipcVersion,
      },
      version: '2.1.1',
    },
  };
}

function makeSubscribeResponseFrame(options: {
  hasSecret?: boolean;
  lifecycle?: Record<string, unknown>;
}): Record<string, unknown> {
  return {
    message_kind: 'response',
    data: {
      ipc_version: 3,
      request_id: 1,
      response: {
        type: 'subscribe',
        data: {
          snapshot: {
            status: {
              phase: 'running',
              version: '2.1.1',
              socket_path: '/tmp/playitd.sock',
              has_secret: options.hasSecret ?? true,
              last_error: null,
            },
            lifecycle: options.lifecycle ?? {
              state: 'running',
              data: {
                agent_id: 'agent-123',
                account_status: 'verified',
                login_link: 'https://playit.gg/claim/super-sensitive-token',
                tunnels: [
                  {
                    id: 'tun-mc',
                    display_address: 'lotion-trickster.tun.ply.gg',
                    destination: '127.0.0.1:25565',
                    is_disabled: false,
                    disabled_reason: null,
                  },
                ],
                pending_tunnels: [],
              },
            },
          },
        },
      },
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('getDefaultPlayitSocketPath', () => {
  it('returns the macOS Application Support socket path for darwin', () => {
    expect(getDefaultPlayitSocketPath('darwin', '/Users/alice')).toBe(
      '/Users/alice/Library/Application Support/playit_gg/playitd.sock',
    );
  });

  it('returns the Windows named pipe path for win32', () => {
    expect(getDefaultPlayitSocketPath('win32', 'C:\\Users\\alice')).toBe(
      '\\\\.\\pipe\\playitd-system',
    );
  });

  it('returns /run/playit/playitd.sock for linux and other platforms', () => {
    expect(getDefaultPlayitSocketPath('linux', '/home/alice')).toBe('/run/playit/playitd.sock');
    expect(getDefaultPlayitSocketPath('freebsd', '/home/alice')).toBe('/run/playit/playitd.sock');
  });
});

describe('extractSocketPathArg', () => {
  it('returns null when extraArgs is missing or contains no --socket-path flag', () => {
    expect(extractSocketPathArg(undefined)).toBeNull();
    expect(extractSocketPathArg([])).toBeNull();
    expect(extractSocketPathArg(['--verbose', '--stdout'])).toBeNull();
  });

  it('extracts value from --socket-path <value>', () => {
    expect(extractSocketPathArg(['--foo', '--socket-path', '/custom/playitd.sock', '--bar'])).toBe(
      '/custom/playitd.sock',
    );
  });

  it('extracts value from --socket-path=<value>', () => {
    expect(extractSocketPathArg(['--socket-path=/custom/eq.sock'])).toBe('/custom/eq.sock');
  });

  it('ignores blank or dangling --socket-path arguments', () => {
    expect(extractSocketPathArg(['--socket-path'])).toBeNull();
    expect(extractSocketPathArg(['--socket-path=   '])).toBeNull();
    expect(extractSocketPathArg(['--socket-path', '   '])).toBeNull();
  });

  it('uses the last valid --socket-path when specified multiple times', () => {
    expect(
      extractSocketPathArg(['--socket-path', '/first.sock', '--socket-path=/second.sock']),
    ).toBe('/second.sock');
  });
});

describe('parsePlayitIpcFrame', () => {
  it('parses a real playitd v2.1.1 hello frame', () => {
    const frame = parsePlayitIpcFrame(JSON.stringify(makeHelloFrame(3)));
    expect(frame).toEqual({
      kind: 'hello',
      ipcVersion: 3,
      version: '2.1.1',
    });
  });

  it('parses a subscribe snapshot response and strips login_link', () => {
    const frame = parsePlayitIpcFrame(JSON.stringify(makeSubscribeResponseFrame({})));
    expect(frame).not.toBeNull();
    expect(frame?.kind).toBe('subscribe_response');
    if (frame?.kind !== 'subscribe_response') {
      return;
    }

    expect(frame.requestId).toBe(1);
    expect(frame.snapshot.status).toEqual({
      phase: 'running',
      version: '2.1.1',
      socket_path: '/tmp/playitd.sock',
      has_secret: true,
      last_error: null,
    });
    expect(frame.snapshot.lifecycle?.state).toBe('running');
    expect(JSON.stringify(frame)).not.toContain('login_link');
    expect(JSON.stringify(frame)).not.toContain('super-sensitive-token');
  });

  it('parses lifecycle, status, log, and stats events', () => {
    const lifecycleFrame = parsePlayitIpcFrame(
      JSON.stringify({
        message_kind: 'event',
        data: {
          ipc_version: 3,
          event: {
            type: 'lifecycle',
            data: {
              state: 'running',
              data: {
                tunnels: [
                  {
                    id: 't1',
                    display_address: 'demo.gl.joinmc.link',
                    destination: '127.0.0.1:25565',
                    is_disabled: false,
                  },
                ],
              },
            },
          },
        },
      }),
    );
    expect(lifecycleFrame).toEqual({
      kind: 'lifecycle_event',
      lifecycle: {
        state: 'running',
        data: {
          tunnels: [
            {
              id: 't1',
              display_address: 'demo.gl.joinmc.link',
              destination: '127.0.0.1:25565',
              is_disabled: false,
            },
          ],
        },
      },
    });

    const statusFrame = parsePlayitIpcFrame(
      JSON.stringify({
        message_kind: 'event',
        data: {
          ipc_version: 3,
          event: {
            type: 'status',
            data: { phase: 'starting', has_secret: false },
          },
        },
      }),
    );
    expect(statusFrame).toEqual({
      kind: 'status_event',
      status: { phase: 'starting', has_secret: false },
    });

    const logFrame = parsePlayitIpcFrame(
      JSON.stringify({
        message_kind: 'event',
        data: {
          ipc_version: 3,
          event: {
            type: 'log',
            data: {
              timestamp: '2026-12-25T10:00:00Z',
              level: 'info',
              target: 'playit::agent',
              message: 'tunnel established',
            },
          },
        },
      }),
    );
    expect(logFrame).toEqual({
      kind: 'log_event',
      log: {
        timestamp: '2026-12-25T10:00:00Z',
        level: 'info',
        target: 'playit::agent',
        message: 'tunnel established',
      },
    });

    const stringLogFrame = parsePlayitIpcFrame(
      JSON.stringify({
        message_kind: 'event',
        data: {
          ipc_version: 3,
          event: {
            type: 'log',
            data: 'plain log line',
          },
        },
      }),
    );
    expect(stringLogFrame).toEqual({
      kind: 'log_event',
      log: { message: 'plain log line' },
    });

    const statsFrame = parsePlayitIpcFrame(
      JSON.stringify({
        message_kind: 'event',
        data: {
          ipc_version: 3,
          event: {
            type: 'stats',
            data: { bytes_in: 1024 },
          },
        },
      }),
    );
    expect(statsFrame).toEqual({
      kind: 'unknown',
      messageKind: 'event',
      eventType: 'stats',
    });
  });

  it('parses response error frames and top-level ServiceResponse::Error frames', () => {
    const responseError = parsePlayitIpcFrame(
      JSON.stringify({
        message_kind: 'response',
        data: {
          ipc_version: 3,
          request_id: 2,
          response: {
            type: 'error',
            data: {
              code: 'invalid_secret',
              message: 'Secret key rejected',
              retryable: false,
            },
          },
        },
      }),
    );
    expect(responseError).toEqual({
      kind: 'error_response',
      requestId: 2,
      error: {
        code: 'invalid_secret',
        message: 'Secret key rejected',
        retryable: false,
      },
    });

    const topLevelError = parsePlayitIpcFrame(
      JSON.stringify({
        type: 'error',
        data: {
          code: 'access_denied',
          message: 'Peer credentials rejected on /run/playit/playitd.sock',
        },
      }),
    );
    expect(topLevelError).toEqual({
      kind: 'error_response',
      requestId: null,
      error: {
        code: 'access_denied',
        message: 'Peer credentials rejected on /run/playit/playitd.sock',
      },
    });
  });

  it('returns null for blank, malformed, or non-object JSON lines', () => {
    expect(parsePlayitIpcFrame('')).toBeNull();
    expect(parsePlayitIpcFrame('   \r\n')).toBeNull();
    expect(parsePlayitIpcFrame('{not valid json')).toBeNull();
    expect(parsePlayitIpcFrame('[1, 2, 3]')).toBeNull();
    expect(parsePlayitIpcFrame('"just a string"')).toBeNull();
  });
});

describe('selectPrimaryTunnelAddress', () => {
  it('prefers an enabled tunnel targeting :25565', () => {
    const tunnels: PlayitV2TunnelState[] = [
      {
        id: 't-web',
        display_address: 'web.gl.at.ply.gg:8080',
        destination: '127.0.0.1:8080',
        is_disabled: false,
      },
      {
        id: 't-mc',
        display_address: '  play.gl.joinmc.link  ',
        destination: '127.0.0.1:25565',
        is_disabled: false,
      },
    ];
    expect(selectPrimaryTunnelAddress(tunnels)).toBe('play.gl.joinmc.link');
  });

  it('falls back to the first enabled tunnel when none target :25565', () => {
    const tunnels: PlayitV2TunnelState[] = [
      {
        id: 't-1',
        display_address: 'first.tun.ply.gg:25566',
        destination: '127.0.0.1:25566',
        is_disabled: false,
      },
      {
        id: 't-2',
        display_address: 'second.tun.ply.gg:25567',
        destination: '127.0.0.1:25567',
        is_disabled: false,
      },
    ];
    expect(selectPrimaryTunnelAddress(tunnels)).toBe('first.tun.ply.gg:25566');
  });

  it('skips disabled tunnels and blank display addresses', () => {
    const tunnels: PlayitV2TunnelState[] = [
      {
        id: 't-disabled-mc',
        display_address: 'disabled.gl.joinmc.link',
        destination: '127.0.0.1:25565',
        is_disabled: true,
        disabled_reason: 'user disabled',
      },
      {
        id: 't-blank',
        display_address: '   ',
        destination: '127.0.0.1:25565',
        is_disabled: false,
      },
      {
        id: 't-enabled',
        display_address: 'active.tun.ply.gg',
        destination: '127.0.0.1:19132',
        is_disabled: false,
      },
    ];
    expect(selectPrimaryTunnelAddress(tunnels)).toBe('active.tun.ply.gg');
  });

  it('returns null when tunnel list is empty or has no usable enabled tunnels', () => {
    expect(selectPrimaryTunnelAddress([])).toBeNull();
    expect(
      selectPrimaryTunnelAddress([
        {
          id: 't1',
          display_address: 'off.tun.ply.gg',
          destination: '127.0.0.1:25565',
          is_disabled: true,
        },
      ]),
    ).toBeNull();
  });
});

describe('deriveLifecycleUpdate', () => {
  it('maps running state to connected with primary tunnel address', () => {
    const update = deriveLifecycleUpdate({
      state: 'running',
      data: {
        tunnels: [
          {
            id: 't1',
            display_address: 'lotion-trickster.tun.ply.gg',
            destination: '127.0.0.1:25565',
            is_disabled: false,
          },
        ],
      },
    });
    expect(update).toEqual({
      status: 'connected',
      address: 'lotion-trickster.tun.ply.gg',
      errorMessage: null,
    });
  });

  it('maps starting and waiting_for_secret to starting', () => {
    expect(deriveLifecycleUpdate({ state: 'starting' })).toEqual({
      status: 'starting',
      address: null,
      errorMessage: null,
    });
    expect(deriveLifecycleUpdate({ state: 'waiting_for_secret' })).toEqual({
      status: 'starting',
      address: null,
      errorMessage: null,
    });
  });

  it('maps stopping to stopped', () => {
    expect(deriveLifecycleUpdate({ state: 'stopping' })).toEqual({
      status: 'stopped',
      address: null,
      errorMessage: null,
    });
  });

  it('maps error states to error with descriptive messages', () => {
    expect(deriveLifecycleUpdate({ state: 'has_invalid_secret' })).toEqual({
      status: 'error',
      address: null,
      errorMessage: 'playit daemon rejected the configured secret key.',
    });

    expect(deriveLifecycleUpdate({ state: 'disabled_over_limit' })).toEqual({
      status: 'error',
      address: null,
      errorMessage: 'playit tunnel is disabled because the account tunnel limit was exceeded.',
    });

    expect(
      deriveLifecycleUpdate({
        state: 'error',
        data: { code: 'network_down', message: 'Control server unreachable' },
      }),
    ).toEqual({
      status: 'error',
      address: null,
      errorMessage: 'Control server unreachable',
    });

    expect(deriveLifecycleUpdate({ state: 'error', data: 'Custom daemon failure' })).toEqual({
      status: 'error',
      address: null,
      errorMessage: 'Custom daemon failure',
    });
  });
});

describe('formatPlayitV2LogEvent', () => {
  it('formats log events with optional level and target', () => {
    expect(
      formatPlayitV2LogEvent({
        level: 'info',
        target: 'playit::agent',
        message: 'connected to control',
      }),
    ).toBe('[INFO] playit::agent: connected to control');

    expect(formatPlayitV2LogEvent({ level: 'warn', message: 'retrying' })).toBe('[WARN] retrying');
    expect(formatPlayitV2LogEvent({ target: 'daemon', message: 'ready' })).toBe('daemon: ready');
    expect(formatPlayitV2LogEvent({ message: 'plain message' })).toBe('plain message');
    expect(formatPlayitV2LogEvent({ message: '   ' })).toBeNull();
  });
});

describe('PlayitV2IpcClient', () => {
  it('validates constructor options', () => {
    expect(() => new PlayitV2IpcClient({ socketPath: '   ' })).toThrow(ValidationError);
    expect(
      () => new PlayitV2IpcClient({ socketPath: '/tmp/playitd.sock', handshakeTimeoutMs: 0 }),
    ).toThrow(ValidationError);
  });

  it('completes hello -> subscribe handshake, emits initial snapshot, and streams live updates', async () => {
    const socket = new MockIpcSocket();
    const lifecycles: PlayitV2Lifecycle[] = [];
    const logs: string[] = [];
    const secret = 'super-secret-playit-key-123';

    const client = new PlayitV2IpcClient({
      socketPath: '/tmp/playitd.sock',
      connectSocket: () => socket,
      secretKey: secret,
      onLifecycle: (lc) => lifecycles.push(lc),
      onLog: (line) => logs.push(line),
    });

    const connectPromise = client.connect();

    // Send hello split across two chunks
    const helloJson = `${JSON.stringify(makeHelloFrame(3))}\n`;
    socket.sendRaw(helloJson.slice(0, 15));
    socket.sendRaw(helloJson.slice(15));

    expect(socket.written).toHaveLength(1);
    expect(JSON.parse(socket.written[0] ?? '')).toEqual({
      ipc_version: 3,
      request_id: 1,
      request: { type: 'subscribe' },
    });

    // Send subscribe response with has_secret: true (must NOT send set_secret)
    socket.sendFrame(makeSubscribeResponseFrame({ hasSecret: true }));
    await connectPromise;

    expect(socket.written).toHaveLength(1);
    expect(lifecycles).toHaveLength(1);
    expect(lifecycles[0]?.state).toBe('running');

    // Stream a live lifecycle event
    socket.sendFrame({
      message_kind: 'event',
      data: {
        ipc_version: 3,
        event: {
          type: 'lifecycle',
          data: {
            state: 'running',
            data: {
              tunnels: [
                {
                  id: 'tun-2',
                  display_address: 'updated.gl.joinmc.link',
                  destination: '127.0.0.1:25565',
                  is_disabled: false,
                },
              ],
            },
          },
        },
      },
    });

    expect(lifecycles).toHaveLength(2);
    expect(deriveLifecycleUpdate(lifecycles[1]!).address).toBe('updated.gl.joinmc.link');

    // Stream a live log event containing the secret key -> must be redacted
    socket.sendFrame({
      message_kind: 'event',
      data: {
        ipc_version: 3,
        event: {
          type: 'log',
          data: {
            level: 'info',
            target: 'playit::agent',
            message: `using key ${secret} for tunnel`,
          },
        },
      },
    });

    expect(logs).toEqual(['[INFO] playit::agent: using key [REDACTED] for tunnel']);
    expect(logs[0]).not.toContain(secret);

    client.close();
  });

  it('provisions set_secret ONLY when has_secret is false', async () => {
    const socket = new MockIpcSocket();
    const secret = 'my-secret-key-xyz';

    const client = new PlayitV2IpcClient({
      socketPath: '/tmp/playitd.sock',
      connectSocket: () => socket,
      secretKey: secret,
    });

    const connectPromise = client.connect();
    socket.sendFrame(makeHelloFrame(3));
    socket.sendFrame(
      makeSubscribeResponseFrame({
        hasSecret: false,
        lifecycle: { state: 'waiting_for_secret' },
      }),
    );

    await connectPromise;

    expect(socket.written).toHaveLength(2);
    expect(JSON.parse(socket.written[1] ?? '')).toEqual({
      ipc_version: 3,
      request_id: 2,
      request: { type: 'set_secret', secret },
    });

    client.close();
  });

  it('never overwrites an existing secret when has_secret is true even if lifecycle is waiting_for_secret', async () => {
    const socket = new MockIpcSocket();
    const client = new PlayitV2IpcClient({
      socketPath: '/tmp/playitd.sock',
      connectSocket: () => socket,
      secretKey: 'do-not-overwrite-secret',
    });

    const connectPromise = client.connect();
    socket.sendFrame(makeHelloFrame(3));
    socket.sendFrame(
      makeSubscribeResponseFrame({
        hasSecret: true,
        lifecycle: { state: 'waiting_for_secret' },
      }),
    );

    await connectPromise;
    expect(socket.written).toHaveLength(1);
    client.close();
  });

  it('rejects connect() on handshake timeout and destroys socket', async () => {
    vi.useFakeTimers();
    const socket = new MockIpcSocket();
    const client = new PlayitV2IpcClient({
      socketPath: '/tmp/playitd.sock',
      connectSocket: () => socket,
      handshakeTimeoutMs: 250,
    });

    const connectPromise = client.connect();
    const assertion = expect(connectPromise).rejects.toThrow(/Timed out waiting for playit daemon/);

    await vi.advanceTimersByTimeAsync(250);
    await assertion;

    expect(socket.destroyed).toBe(true);
  });

  it('rejects connect() on socket error and preserves errno code on cause', async () => {
    const socket = new MockIpcSocket();
    const secret = 'top-secret-token';
    const client = new PlayitV2IpcClient({
      socketPath: '/tmp/playitd.sock',
      connectSocket: () => socket,
      secretKey: secret,
    });

    const connectPromise = client.connect();
    const enoent = new Error(`connect ENOENT /tmp/${secret}/playitd.sock`) as NodeJS.ErrnoException;
    enoent.code = 'ENOENT';
    socket.emit('error', enoent);

    let caught: unknown;
    try {
      await connectPromise;
    } catch (error) {
      caught = error;
    }

    expect(isWorldPassError(caught)).toBe(true);
    if (isWorldPassError(caught)) {
      expect(caught.code).toBe('PROCESS_START_FAILED');
      expect(caught.message).not.toContain(secret);
      expect((caught.cause as NodeJS.ErrnoException | undefined)?.code).toBe('ENOENT');
    }
  });

  it('rejects connect() on daemon error_response without leaking secretKey', async () => {
    const socket = new MockIpcSocket();
    const secret = 'secret-leak-check';
    const client = new PlayitV2IpcClient({
      socketPath: '/tmp/playitd.sock',
      connectSocket: () => socket,
      secretKey: secret,
    });

    const connectPromise = client.connect();
    socket.sendFrame(makeHelloFrame(3));
    socket.sendFrame({
      message_kind: 'response',
      data: {
        ipc_version: 3,
        request_id: 1,
        response: {
          type: 'error',
          data: {
            code: 'access_denied',
            message: `denied for ${secret}`,
          },
        },
      },
    });

    let caught: unknown;
    try {
      await connectPromise;
    } catch (error) {
      caught = error;
    }

    expect(isWorldPassError(caught)).toBe(true);
    if (isWorldPassError(caught)) {
      expect(caught.code).toBe('PROCESS_START_FAILED');
      expect(caught.message).toContain('access_denied');
      expect(caught.message).not.toContain(secret);
    }
  });

  it('fires onDisconnect once on unexpected socket close after handshake', async () => {
    const socket = new MockIpcSocket();
    const disconnects: string[] = [];
    const errors: Error[] = [];

    const client = new PlayitV2IpcClient({
      socketPath: '/tmp/playitd.sock',
      connectSocket: () => socket,
      onDisconnect: (reason) => disconnects.push(reason),
      onError: (err) => errors.push(err),
    });

    const connectPromise = client.connect();
    socket.sendFrame(makeHelloFrame(3));
    socket.sendFrame(makeSubscribeResponseFrame({}));
    await connectPromise;

    socket.emit('close', false);
    socket.emit('close', false);

    expect(errors).toHaveLength(0);
    expect(disconnects).toHaveLength(1);
    expect(disconnects[0]).toContain('closed unexpectedly');
  });

  it('does not fire onDisconnect or onError when close() is called cleanly', async () => {
    const socket = new MockIpcSocket();
    const disconnects: string[] = [];
    const errors: Error[] = [];

    const client = new PlayitV2IpcClient({
      socketPath: '/tmp/playitd.sock',
      connectSocket: () => socket,
      onDisconnect: (reason) => disconnects.push(reason),
      onError: (err) => errors.push(err),
    });

    const connectPromise = client.connect();
    socket.sendFrame(makeHelloFrame(3));
    socket.sendFrame(makeSubscribeResponseFrame({}));
    await connectPromise;

    client.close();
    // Subsequent socket close/error events after clean close must be ignored
    socket.emit('error', new Error('late error'));
    socket.emit('close', true);

    expect(socket.ended).toBe(true);
    expect(socket.destroyed).toBe(true);
    expect(disconnects).toHaveLength(0);
    expect(errors).toHaveLength(0);
  });

  it('drops oversized NDJSON lines exceeding MAX_LINE_BUFFER_CHARS and continues parsing subsequent lines', async () => {
    const socket = new MockIpcSocket();
    const logs: string[] = [];

    const client = new PlayitV2IpcClient({
      socketPath: '/tmp/playitd.sock',
      connectSocket: () => socket,
      onLog: (line) => logs.push(line),
    });

    const connectPromise = client.connect();
    socket.sendFrame(makeHelloFrame(3));
    socket.sendFrame(makeSubscribeResponseFrame({}));
    await connectPromise;

    // Send a huge line exceeding MAX_LINE_BUFFER_CHARS
    socket.sendRaw(`${'x'.repeat(MAX_LINE_BUFFER_CHARS + 512)}\n`);

    // Followed by a valid log event
    socket.sendFrame({
      message_kind: 'event',
      data: {
        ipc_version: 3,
        event: {
          type: 'log',
          data: { level: 'info', message: 'recovered after oversized frame' },
        },
      },
    });

    expect(logs).toEqual(['[INFO] recovered after oversized frame']);
    client.close();
  });
});
