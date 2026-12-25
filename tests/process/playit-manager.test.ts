import { EventEmitter } from 'node:events';
import type { SpawnOptions } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isWorldPassError, ValidationError } from '../../src/shared/errors';
import {
  detectPlayit,
  getDefaultPlayitFallbackPaths,
  PlayitManager,
  redactSecret,
  type PlayitChildProcess,
  type PlayitLogStream,
  type PlayitSpawnFn,
  type PlayitStatus,
  type PlayitUnexpectedExitEvent,
} from '../../src/main/process/playit-manager';
import type { PlayitIpcSocket, PlayitSocketConnectFn } from '../../src/main/process/playit-v2-ipc';

class MockChildProcess extends EventEmitter implements PlayitChildProcess {
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  killed = false;
  readonly killSignals: Array<NodeJS.Signals | number | undefined> = [];

  kill(signal?: NodeJS.Signals | number): boolean {
    this.killed = true;
    this.killSignals.push(signal);
    return true;
  }

  emitClose(code: number | null, signal: NodeJS.Signals | null = null): void {
    this.exitCode = code;
    this.signalCode = signal;
    this.stdout.end();
    this.stderr.end();
    this.emit('close', code, signal);
  }
}

interface SpawnInvocation {
  readonly command: string;
  readonly args: readonly string[];
  readonly options: SpawnOptions;
  readonly proc: MockChildProcess;
}

function createEnoentError(command: string): NodeJS.ErrnoException {
  const err = new Error(`spawn ${command} ENOENT`) as NodeJS.ErrnoException;
  err.code = 'ENOENT';
  return err;
}

function createVersionSuccessProc(versionOutput = 'playit 0.15.26\n'): MockChildProcess {
  const proc = new MockChildProcess();
  queueMicrotask(() => {
    proc.stdout.write(versionOutput);
    proc.emitClose(0, null);
  });
  return proc;
}

function createVersionErrorProc(err: Error): MockChildProcess {
  const proc = new MockChildProcess();
  queueMicrotask(() => {
    proc.emit('error', err);
  });
  return proc;
}

describe('redactSecret', () => {
  it('returns original text when secretKey is missing or empty', () => {
    expect(redactSecret('hello world')).toBe('hello world');
    expect(redactSecret('hello world', null)).toBe('hello world');
    expect(redactSecret('hello world', '')).toBe('hello world');
  });

  it('replaces every occurrence of secretKey with [REDACTED]', () => {
    const secret = 'wp_secret_abc123';
    expect(redactSecret(`starting with ${secret}; retry token=${secret} failed`, secret)).toBe(
      'starting with [REDACTED]; retry token=[REDACTED] failed',
    );
  });

  it('treats regex metacharacters in secretKey as literal text', () => {
    const secret = 's3c.+$[key]*?(1)';
    expect(redactSecret(`key=${secret} and again ${secret}`, secret)).toBe(
      'key=[REDACTED] and again [REDACTED]',
    );
  });

  it('redacts secretKey case-insensitively, trims whitespace, and redacts URL-encoded variants', () => {
    const secret = '  MySecret/Key+1=2  ';
    const encodedUpper = encodeURIComponent(secret.trim());
    const encodedLower = encodedUpper.toLowerCase();

    expect(
      redactSecret(
        `raw=mysecret/key+1=2 upper=MYSECRET/KEY+1=2 url1=${encodedUpper} url2=${encodedLower}`,
        secret,
      ),
    ).toBe('raw=[REDACTED] upper=[REDACTED] url1=[REDACTED] url2=[REDACTED]');
  });
});

describe('detectPlayit', () => {
  it('prefers configured playitPath when valid and runs with shell: false', async () => {
    const calls: SpawnInvocation[] = [];
    const spawnFn: PlayitSpawnFn = (command, args, options) => {
      const proc = createVersionSuccessProc('playit-cli 0.15.26\r\n');
      calls.push({ command, args, options, proc });
      return proc;
    };

    const result = await detectPlayit('/opt/bin/playit', spawnFn);

    expect(result).toEqual({
      binaryPath: '/opt/bin/playit',
      version: 'playit-cli 0.15.26',
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.command).toBe('/opt/bin/playit');
    expect(calls[0]?.args).toEqual(['--version']);
    expect(calls[0]?.options.shell).toBe(false);
    expect(calls[0]?.options.stdio).toEqual(['ignore', 'pipe', 'pipe']);
  });

  it('falls back to "playit" on PATH if configured playitPath fails', async () => {
    const calls: string[] = [];
    const spawnFn: PlayitSpawnFn = (command) => {
      calls.push(command);
      if (command === '/missing/playit') {
        return createVersionErrorProc(createEnoentError(command));
      }
      return createVersionSuccessProc('0.15.27\n');
    };

    const result = await detectPlayit('/missing/playit', spawnFn);

    expect(calls).toEqual(['/missing/playit', 'playit']);
    expect(result).toEqual({
      binaryPath: 'playit',
      version: '0.15.27',
    });
  });

  it('falls back to "playit version" when --version is rejected by playit v2.x', async () => {
    const calls: Array<{ command: string; args: readonly string[] }> = [];
    const spawnFn: PlayitSpawnFn = (command, args) => {
      calls.push({ command, args });
      if (args[0] === '--version') {
        const proc = new MockChildProcess();
        queueMicrotask(() => {
          proc.stderr.write("error: unexpected argument '--version' found\n");
          proc.emitClose(2, null);
        });
        return proc;
      }
      return createVersionSuccessProc('2.1.1\n');
    };

    const result = await detectPlayit('/usr/local/bin/playit', spawnFn);

    expect(result).toEqual({
      binaryPath: '/usr/local/bin/playit',
      version: '2.1.1',
    });
    expect(calls).toEqual([
      { command: '/usr/local/bin/playit', args: ['--version'] },
      { command: '/usr/local/bin/playit', args: ['version'] },
    ]);
  });

  it('throws PLAYIT_NOT_FOUND with actionable remediation when binary is missing or fails', async () => {
    const spawnFn: PlayitSpawnFn = (command) => {
      if (command === '/custom/playit') {
        return createVersionErrorProc(createEnoentError(command));
      }
      const proc = new MockChildProcess();
      queueMicrotask(() => {
        proc.stderr.write('command failed');
        proc.emitClose(127, null);
      });
      return proc;
    };

    let caught: unknown;
    try {
      await detectPlayit('/custom/playit', spawnFn);
    } catch (error) {
      caught = error;
    }

    expect(isWorldPassError(caught)).toBe(true);
    if (isWorldPassError(caught)) {
      expect(caught.code).toBe('PLAYIT_NOT_FOUND');
      expect(caught.message).toMatch(/install.*playit\.gg/i);
      expect(caught.message).toMatch(/playitPath/i);
      expect(caught.message).toMatch(/Settings/i);
    }
  });

  it('rejects non-positive timeoutMs with ValidationError', async () => {
    await expect(detectPlayit(undefined, { timeoutMs: 0 })).rejects.toBeInstanceOf(ValidationError);
  });

  it('fails with PLAYIT_NOT_FOUND if version probe times out', async () => {
    vi.useFakeTimers();
    const procs: MockChildProcess[] = [];
    const spawnFn: PlayitSpawnFn = () => {
      const proc = new MockChildProcess();
      procs.push(proc);
      return proc;
    };

    const promise = detectPlayit(undefined, { spawn: spawnFn, timeoutMs: 500 });
    const expectation = expect(promise).rejects.toMatchObject({ code: 'PLAYIT_NOT_FOUND' });

    await vi.advanceTimersByTimeAsync(500);
    await expectation;
    expect(procs[0]?.killSignals).toContain('SIGKILL');
    vi.useRealTimers();
  });

  it('falls back to platform install locations when "playit" is missing from PATH (e.g. macOS GUI launch)', async () => {
    const calls: Array<{ command: string; args: readonly string[] }> = [];
    const spawnFn: PlayitSpawnFn = (command, args) => {
      calls.push({ command, args });
      if (command === '/usr/local/bin/playit') {
        if (args[0] === '--version') {
          const proc = new MockChildProcess();
          queueMicrotask(() => {
            proc.stderr.write("error: unexpected argument '--version' found\n");
            proc.emitClose(2, null);
          });
          return proc;
        }
        return createVersionSuccessProc('2.1.1\n');
      }
      return createVersionErrorProc(createEnoentError(command));
    };

    const result = await detectPlayit(undefined, {
      spawn: spawnFn,
      platform: 'darwin',
      homeDir: '/Users/alice',
    });

    expect(result).toEqual({
      binaryPath: '/usr/local/bin/playit',
      version: '2.1.1',
    });
    expect(calls).toEqual([
      { command: 'playit', args: ['--version'] },
      { command: '/opt/homebrew/bin/playit', args: ['--version'] },
      { command: '/usr/local/bin/playit', args: ['--version'] },
      { command: '/usr/local/bin/playit', args: ['version'] },
    ]);
  });

  it('deduplicates configured playitPath against fallback paths when probing', async () => {
    const calls: string[] = [];
    const spawnFn: PlayitSpawnFn = (command) => {
      calls.push(command);
      return createVersionErrorProc(createEnoentError(command));
    };

    await expect(
      detectPlayit('/opt/homebrew/bin/playit', {
        spawn: spawnFn,
        platform: 'darwin',
        homeDir: '/Users/alice',
      }),
    ).rejects.toMatchObject({ code: 'PLAYIT_NOT_FOUND' });

    expect(calls).toEqual([
      '/opt/homebrew/bin/playit',
      'playit',
      '/usr/local/bin/playit',
      '/Users/alice/.local/bin/playit',
      '/Users/alice/bin/playit',
    ]);
  });

  it('returns standard platform fallback paths for darwin, linux, and win32', () => {
    expect(getDefaultPlayitFallbackPaths('darwin', {}, '/Users/alice')).toEqual([
      '/opt/homebrew/bin/playit',
      '/usr/local/bin/playit',
      '/Users/alice/.local/bin/playit',
      '/Users/alice/bin/playit',
    ]);

    expect(getDefaultPlayitFallbackPaths('linux', {}, '/home/alice')).toEqual([
      '/usr/local/bin/playit',
      '/usr/bin/playit',
      '/snap/bin/playit',
      '/home/alice/.local/bin/playit',
      '/home/alice/bin/playit',
    ]);

    expect(
      getDefaultPlayitFallbackPaths(
        'win32',
        {
          LOCALAPPDATA: 'C:\\Users\\alice\\AppData\\Local',
          ProgramFiles: 'C:\\Program Files',
          'ProgramFiles(x86)': 'C:\\Program Files (x86)',
          ProgramData: 'C:\\ProgramData',
          USERPROFILE: 'C:\\Users\\alice',
        },
        'C:\\Users\\alice',
      ),
    ).toEqual([
      'C:\\Users\\alice\\AppData\\Local\\Programs\\playit_gg\\bin\\playit.exe',
      'C:\\Program Files\\playit_gg\\bin\\playit.exe',
      'C:\\Program Files\\playit_gg\\playit.exe',
      'C:\\Program Files (x86)\\playit_gg\\bin\\playit.exe',
      'C:\\ProgramData\\chocolatey\\bin\\playit.exe',
      'C:\\Users\\alice\\scoop\\shims\\playit.exe',
    ]);
  });
});

describe('PlayitManager', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('validates constructor stopTimeoutMs', () => {
    expect(() => new PlayitManager({ stopTimeoutMs: 0 })).toThrow(ValidationError);
    expect(() => new PlayitManager({ stopTimeoutMs: -5 })).toThrow(ValidationError);
    expect(() => new PlayitManager({ stopTimeoutMs: Number.NaN })).toThrow(ValidationError);
  });

  it('starts playit with --secret and extraArgs, shell: false, and rejects concurrent start()', async () => {
    const invocations: SpawnInvocation[] = [];
    const spawnFn: PlayitSpawnFn = (command, args, options) => {
      if (args[0] === '--version') {
        const proc = createVersionSuccessProc('playit 0.15.26\n');
        invocations.push({ command, args, options, proc });
        return proc;
      }
      const proc = new MockChildProcess();
      invocations.push({ command, args, options, proc });
      return proc;
    };

    const manager = new PlayitManager({ spawn: spawnFn });
    expect(manager.isRunning()).toBe(false);
    expect(manager.getStatus()).toBe('stopped');
    expect(manager.getTunnelAddress()).toBeNull();

    const statuses: PlayitStatus[] = [];
    manager.onStatusChange((status) => statuses.push(status));

    await manager.start({
      playitPath: '/usr/local/bin/playit',
      secretKey: 'super-secret-token',
      extraArgs: ['--stdout'],
    });

    expect(manager.isRunning()).toBe(true);
    expect(manager.getStatus()).toBe('starting');
    expect(statuses).toEqual(['starting']);

    const runCall = invocations[1];
    expect(runCall?.command).toBe('/usr/local/bin/playit');
    expect(runCall?.args).toEqual(['--secret', 'super-secret-token', '--stdout']);
    expect(runCall?.options.shell).toBe(false);
    expect(runCall?.options.stdio).toEqual(['ignore', 'pipe', 'pipe']);

    await expect(manager.start()).rejects.toMatchObject({
      code: 'INVALID_STATE_TRANSITION',
    });

    runCall?.proc.emitClose(0, 'SIGTERM');
  });

  it('omits --secret when secretKey is null, undefined, or blank', async () => {
    const runArgs: Array<readonly string[]> = [];
    const procs: MockChildProcess[] = [];
    const spawnFn: PlayitSpawnFn = (_command, args) => {
      if (args[0] === '--version') {
        return createVersionSuccessProc();
      }
      const proc = new MockChildProcess();
      runArgs.push(args);
      procs.push(proc);
      return proc;
    };

    const manager = new PlayitManager({ spawn: spawnFn });
    await manager.start({ secretKey: null, extraArgs: ['--log', 'debug'] });
    expect(runArgs[0]).toEqual(['--log', 'debug']);

    const stopPromise = manager.stop();
    procs[0]?.emitClose(0, 'SIGTERM');
    await stopPromise;

    await manager.start({ secretKey: '   ' });
    expect(runArgs[1]).toEqual([]);

    const stopPromise2 = manager.stop();
    procs[1]?.emitClose(0, 'SIGTERM');
    await stopPromise2;
  });

  it('streams stdout and stderr line-by-line across CRLF, LF, partial chunks and redacts secrets', async () => {
    let runProc: MockChildProcess | undefined;
    const spawnFn: PlayitSpawnFn = (_command, args) => {
      if (args[0] === '--version') {
        return createVersionSuccessProc();
      }
      runProc = new MockChildProcess();
      return runProc;
    };

    const manager = new PlayitManager({ spawn: spawnFn });
    const received: Array<{ line: string; stream: PlayitLogStream }> = [];
    const unsubscribeLine = manager.onLine((line, stream) => {
      received.push({ line, stream });
    });

    const secret = 'secret_key_XYZ_987';
    await manager.start({ secretKey: secret });

    // Split CRLF and secret across chunks.
    runProc?.stdout.write(`booting with ${secret.slice(0, 8)}`);
    runProc?.stdout.write(`${secret.slice(8)}\r`);
    runProc?.stdout.write(`\nsecond line ${secret} and ${secret}\n`);
    runProc?.stderr.write(`warn: token=${secret} rejected\r\npartial tail`);

    expect(received).toEqual([
      { line: 'booting with [REDACTED]', stream: 'stdout' },
      { line: 'second line [REDACTED] and [REDACTED]', stream: 'stdout' },
      { line: 'warn: token=[REDACTED] rejected', stream: 'stderr' },
    ]);

    // Stop cleanly and ensure trailing partial line is flushed before unsubscribe.
    const stopPromise = manager.stop();
    runProc?.emitClose(0, 'SIGTERM');
    await stopPromise;

    expect(received).toEqual([
      { line: 'booting with [REDACTED]', stream: 'stdout' },
      { line: 'second line [REDACTED] and [REDACTED]', stream: 'stdout' },
      { line: 'warn: token=[REDACTED] rejected', stream: 'stderr' },
      { line: 'partial tail', stream: 'stderr' },
    ]);

    // Unsubscribe stops further delivery on subsequent start.
    unsubscribeLine();
    await manager.start({ secretKey: 'another-secret' });
    runProc?.stdout.write('should not arrive\n');
    expect(received).toHaveLength(4);

    const stop2 = manager.stop();
    runProc?.emitClose(0, 'SIGTERM');
    await stop2;
  });

  it('extracts tunnel addresses from stdout/stderr and transitions to connected', async () => {
    let runProc: MockChildProcess | undefined;
    const spawnFn: PlayitSpawnFn = (_command, args) => {
      if (args[0] === '--version') {
        return createVersionSuccessProc();
      }
      runProc = new MockChildProcess();
      return runProc;
    };

    const manager = new PlayitManager({ spawn: spawnFn });
    const statuses: PlayitStatus[] = [];
    const unsubscribeStatus = manager.onStatusChange((status) => statuses.push(status));

    await manager.start();

    // Non-tunnel playit.gg claim URLs must not prematurely mark connected or capture as tunnel address.
    runProc?.stdout.write('Visit https://playit.gg/claim/abcd1234 to claim agent\n');
    runProc?.stdout.write('Fetching https://api.playit.gg/v1/tunnels\n');
    expect(manager.getStatus()).toBe('starting');
    expect(manager.getTunnelAddress()).toBeNull();

    // ANSI-colored tunnel address on stdout.
    runProc?.stdout.write(
      '\u001b[32mMinecraft Java: cool-fox.gl.joinmc.link:25565 => 127.0.0.1:25565\u001b[0m\n',
    );
    expect(manager.getStatus()).toBe('connected');
    expect(manager.getTunnelAddress()).toBe('cool-fox.gl.joinmc.link:25565');

    // Also supports *.playit.gg tunnel addresses.
    runProc?.stderr.write('Updated address: [my-realm.at.playit.gg]\n');
    expect(manager.getTunnelAddress()).toBe('my-realm.at.playit.gg');
    expect(statuses).toEqual(['starting', 'connected']);

    unsubscribeStatus();
    const stopPromise = manager.stop();
    runProc?.emitClose(0, 'SIGTERM');
    await stopPromise;
    expect(manager.getStatus()).toBe('stopped');
    expect(manager.getTunnelAddress()).toBeNull();
    expect(statuses).toEqual(['starting', 'connected']);
  });

  it('transitions to connected on readiness marker even without domain', async () => {
    let runProc: MockChildProcess | undefined;
    const spawnFn: PlayitSpawnFn = (_command, args) => {
      if (args[0] === '--version') {
        return createVersionSuccessProc();
      }
      runProc = new MockChildProcess();
      return runProc;
    };

    const manager = new PlayitManager({ spawn: spawnFn });
    await manager.start();

    runProc?.stdout.write('connecting to control server...\n');
    expect(manager.getStatus()).toBe('starting');

    runProc?.stdout.write('tunnels running\n');
    expect(manager.getStatus()).toBe('connected');
    expect(manager.getTunnelAddress()).toBeNull();

    const stopPromise = manager.stop();
    runProc?.emitClose(0, 'SIGTERM');
    await stopPromise;
  });

  it('detects unexpected exit, sets status to error, redacts secret in message, and allows restart', async () => {
    let runProc: MockChildProcess | undefined;
    const spawnFn: PlayitSpawnFn = (_command, args) => {
      if (args[0] === '--version') {
        return createVersionSuccessProc();
      }
      runProc = new MockChildProcess();
      return runProc;
    };

    const manager = new PlayitManager({ spawn: spawnFn });
    const unexpectedExits: PlayitUnexpectedExitEvent[] = [];
    const unsubscribeExit = manager.onUnexpectedExit((event) => unexpectedExits.push(event));

    const secret = 'very-secret-key-42';
    await manager.start({ secretKey: secret });
    runProc?.stdout.write('dragon-hill.gl.joinmc.link\n');
    expect(manager.getStatus()).toBe('connected');

    runProc?.stderr.write(`fatal: invalid secret ${secret}\n`);
    runProc?.emitClose(1, null);

    expect(manager.isRunning()).toBe(false);
    expect(manager.getStatus()).toBe('error');
    expect(manager.getTunnelAddress()).toBeNull();
    expect(unexpectedExits).toHaveLength(1);
    expect(unexpectedExits[0]?.code).toBe(1);
    expect(unexpectedExits[0]?.signal).toBeNull();
    expect(unexpectedExits[0]?.message).not.toContain(secret);
    expect(unexpectedExits[0]?.message).toContain('[REDACTED]');

    // Restarting after unexpected error works and no longer redacts the previous secret.
    unsubscribeExit();
    const lines: string[] = [];
    manager.onLine((line) => lines.push(line));
    await manager.start({ secretKey: null });
    runProc?.stdout.write(`normal text ${secret}\n`);
    expect(lines).toContain(`normal text ${secret}`);

    const stopPromise = manager.stop();
    runProc?.emitClose(0, 'SIGTERM');
    await stopPromise;
  });

  it('handles child process error event as unexpected exit with redacted message', async () => {
    let runProc: MockChildProcess | undefined;
    const spawnFn: PlayitSpawnFn = (_command, args) => {
      if (args[0] === '--version') {
        return createVersionSuccessProc();
      }
      runProc = new MockChildProcess();
      return runProc;
    };

    const manager = new PlayitManager({ spawn: spawnFn });
    const unexpectedExits: PlayitUnexpectedExitEvent[] = [];
    manager.onUnexpectedExit((event) => unexpectedExits.push(event));

    const secret = 'leak-in-error-99';
    await manager.start({ secretKey: secret });
    runProc?.emit('error', new Error(`child failure with ${secret}`));

    expect(manager.getStatus()).toBe('error');
    expect(manager.isRunning()).toBe(false);
    expect(unexpectedExits).toHaveLength(1);
    expect(unexpectedExits[0]?.message).toBe('playit process error: child failure with [REDACTED]');
  });

  it('redacts secret and does not leak it via Error.cause if spawn throws synchronously during start()', async () => {
    const secret = 'sync-throw-secret';
    const spawnFn: PlayitSpawnFn = (_command, args) => {
      if (args[0] === '--version') {
        return createVersionSuccessProc();
      }
      const err = new Error(`bad args --secret ${secret}`) as Error & { spawnargs?: string[] };
      err.spawnargs = ['playit', '--secret', secret];
      throw err;
    };

    const manager = new PlayitManager({ spawn: spawnFn });
    await expect(manager.start({ secretKey: secret })).rejects.toSatisfy((err: unknown) => {
      expect(isWorldPassError(err)).toBe(true);
      if (isWorldPassError(err)) {
        expect(err.code).toBe('PROCESS_START_FAILED');
        expect(err.message).not.toContain(secret);
        expect(err.message).toContain('[REDACTED]');
        expect(err.cause).toBeUndefined();
        expect(err.stack ?? '').not.toContain(secret);
      }
      return true;
    });
    expect(manager.getStatus()).toBe('error');
    expect(manager.isRunning()).toBe(false);
  });

  it('stop() awaits in-flight start() during detectPlayit(), resets state, and allows clean restart', async () => {
    let versionProc: MockChildProcess | undefined;
    let runProc: MockChildProcess | undefined;
    let runSpawnCount = 0;

    const spawnFn: PlayitSpawnFn = (_command, args) => {
      if (args[0] === '--version') {
        versionProc = new MockChildProcess();
        return versionProc;
      }
      runSpawnCount += 1;
      runProc = new MockChildProcess();
      return runProc;
    };

    const manager = new PlayitManager({ spawn: spawnFn });
    const statuses: PlayitStatus[] = [];
    manager.onStatusChange((status) => statuses.push(status));

    const cancelledSecret = 'mid-detect-secret';
    const startPromise = manager.start({ secretKey: cancelledSecret });
    expect(manager.isRunning()).toBe(true);
    expect(manager.getStatus()).toBe('starting');

    let stopResolved = false;
    const stopPromise = manager.stop().then(() => {
      stopResolved = true;
    });

    // stop() must wait while detectPlayit() is still pending.
    await Promise.resolve();
    await Promise.resolve();
    expect(stopResolved).toBe(false);

    // Complete detectPlayit(); start() must abort before spawning the tunnel process.
    versionProc?.stdout.write('playit 0.15.26\n');
    versionProc?.emitClose(0, null);

    await Promise.all([startPromise, stopPromise]);

    expect(stopResolved).toBe(true);
    expect(runSpawnCount).toBe(0);
    expect(manager.isRunning()).toBe(false);
    expect(manager.getStatus()).toBe('stopped');
    expect(manager.getTunnelAddress()).toBeNull();
    expect(statuses).toEqual(['starting', 'stopped']);

    // Subsequent start() works cleanly and does not retain the cancelled secret.
    const lines: string[] = [];
    manager.onLine((line) => lines.push(line));
    const restartPromise = manager.start({ secretKey: null });
    queueMicrotask(() => {
      versionProc?.stdout.write('playit 0.15.26\n');
      versionProc?.emitClose(0, null);
    });
    await restartPromise;

    expect(runSpawnCount).toBe(1);
    expect(manager.isRunning()).toBe(true);
    runProc?.stdout.write(`clean restart ${cancelledSecret}\n`);
    expect(lines).toContain(`clean restart ${cancelledSecret}`);

    const finalStop = manager.stop();
    runProc?.emitClose(0, 'SIGTERM');
    await finalStop;
  });

  it('stop() resolves cleanly when in-flight detectPlayit() fails', async () => {
    const versionProcs: MockChildProcess[] = [];
    const spawnFn: PlayitSpawnFn = () => {
      const proc = new MockChildProcess();
      versionProcs.push(proc);
      return proc;
    };

    const manager = new PlayitManager({ spawn: spawnFn });
    const startPromise = manager.start({ secretKey: 'secret-during-fail' });
    const stopPromise = manager.stop();

    // Fail the only candidate ('playit' on PATH).
    versionProcs[0]?.emit('error', createEnoentError('playit'));

    await expect(startPromise).rejects.toMatchObject({ code: 'PLAYIT_NOT_FOUND' });
    await expect(stopPromise).resolves.toBeUndefined();
    expect(manager.isRunning()).toBe(false);
    expect(manager.getStatus()).toBe('stopped');
  });

  it('stop() sends SIGTERM and falls back to SIGKILL after stopTimeoutMs when hung', async () => {
    vi.useFakeTimers();
    let runProc: MockChildProcess | undefined;
    const spawnFn: PlayitSpawnFn = (_command, args) => {
      if (args[0] === '--version') {
        return createVersionSuccessProc();
      }
      runProc = new MockChildProcess();
      return runProc;
    };

    const manager = new PlayitManager({ spawn: spawnFn, stopTimeoutMs: 2_500 });
    const unexpectedExits: PlayitUnexpectedExitEvent[] = [];
    manager.onUnexpectedExit((event) => unexpectedExits.push(event));

    // Flush microtasks for detectPlayit under fake timers.
    await manager.start({ secretKey: 'my-secret' });

    const stopPromise = manager.stop();
    // Concurrent stop() coalesces onto the same promise.
    const secondStopPromise = manager.stop();

    expect(runProc?.killSignals).toEqual(['SIGTERM']);

    // Still running before timeout: SIGKILL must not have been sent yet.
    await vi.advanceTimersByTimeAsync(2_499);
    expect(runProc?.killSignals).toEqual(['SIGTERM']);

    // Timeout expires -> SIGKILL sent.
    await vi.advanceTimersByTimeAsync(1);
    expect(runProc?.killSignals).toEqual(['SIGTERM', 'SIGKILL']);

    // Simulate OS killing process after SIGKILL.
    runProc?.emitClose(null, 'SIGKILL');
    await Promise.all([stopPromise, secondStopPromise]);

    expect(manager.isRunning()).toBe(false);
    expect(manager.getStatus()).toBe('stopped');
    expect(unexpectedExits).toEqual([]);

    // Calling stop() again while already stopped is a clean no-op.
    await expect(manager.stop()).resolves.toBeUndefined();
  });

  describe('security and robustness hardening', () => {
    it('trims secretKey before passing --secret and redacts trimmed secret in logs', async () => {
      const runArgs: Array<readonly string[]> = [];
      let runProc: MockChildProcess | undefined;
      const spawnFn: PlayitSpawnFn = (_command, args) => {
        if (args[0] === '--version') {
          return createVersionSuccessProc();
        }
        runArgs.push(args);
        runProc = new MockChildProcess();
        return runProc;
      };

      const manager = new PlayitManager({ spawn: spawnFn });
      const lines: string[] = [];
      manager.onLine((line) => lines.push(line));

      await manager.start({ secretKey: '  padded-secret-123  ' });
      expect(runArgs[0]).toEqual(['--secret', 'padded-secret-123']);

      runProc?.stdout.write('auth failed for PADDED-SECRET-123\n');
      expect(lines).toEqual(['auth failed for [REDACTED]']);

      const stopPromise = manager.stop();
      runProc?.emitClose(0, 'SIGTERM');
      await stopPromise;
    });

    it('redacts secretKey from non-WorldPassError instances thrown during start()', async () => {
      const secret = 'non-wpe-secret-777';
      const spawnFn: PlayitSpawnFn = () => {
        return createVersionSuccessProc();
      };

      const manager = new PlayitManager({ spawn: spawnFn });
      // Throw a plain Error containing the secret from a status listener during start()
      manager.onStatusChange(() => {
        const innerCause = new Error(`inner cause ${secret}`);
        throw new Error(`outer failure with ${secret}`, { cause: innerCause });
      });

      let caught: unknown;
      try {
        await manager.start({ secretKey: secret });
      } catch (error) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(Error);
      if (caught instanceof Error) {
        expect(caught.message).not.toContain(secret);
        expect(caught.message).toContain('[REDACTED]');
        expect(caught.stack ?? '').not.toContain(secret);
        expect(caught.cause).toBeInstanceOf(Error);
        if (caught.cause instanceof Error) {
          expect(caught.cause.message).not.toContain(secret);
          expect(caught.cause.message).toContain('[REDACTED]');
        }
      }
    });

    it('rejects playit infrastructure subdomains and matches *.gl.at.ply.gg tunnel addresses', async () => {
      let runProc: MockChildProcess | undefined;
      const spawnFn: PlayitSpawnFn = (_command, args) => {
        if (args[0] === '--version') {
          return createVersionSuccessProc();
        }
        runProc = new MockChildProcess();
        return runProc;
      };

      const manager = new PlayitManager({ spawn: spawnFn });
      await manager.start();

      // Known infrastructure subdomains must never trigger connected or set tunnelAddress
      const infraLines = [
        'connecting to control.playit.gg:5525',
        'calling api.playit.gg:443',
        'agent.playit.gg handshake',
        'visit www.playit.gg',
        'claim.playit.gg/abc',
        'docs.playit.gg',
        'status.playit.gg',
        'auth.playit.gg',
        'ping.playit.gg:5525',
        'relay.playit.gg:5525',
        'us.relay.playit.gg:5525',
      ];
      for (const line of infraLines) {
        runProc?.stdout.write(`${line}\n`);
      }

      expect(manager.getStatus()).toBe('starting');
      expect(manager.getTunnelAddress()).toBeNull();

      // Line containing infra domain followed by real *.gl.at.ply.gg tunnel address
      runProc?.stdout.write(
        'control.playit.gg:5525 assigned happy-wolf.gl.at.ply.gg:19132 => 127.0.0.1:25565\n',
      );
      expect(manager.getStatus()).toBe('connected');
      expect(manager.getTunnelAddress()).toBe('happy-wolf.gl.at.ply.gg:19132');

      const stopPromise = manager.stop();
      runProc?.emitClose(0, 'SIGTERM');
      await stopPromise;
    });

    it('splits \\r-only TUI updates and truncates oversized partial lines to prevent OOM', async () => {
      let runProc: MockChildProcess | undefined;
      const spawnFn: PlayitSpawnFn = (_command, args) => {
        if (args[0] === '--version') {
          return createVersionSuccessProc();
        }
        runProc = new MockChildProcess();
        return runProc;
      };

      const manager = new PlayitManager({ spawn: spawnFn });
      const received: string[] = [];
      manager.onLine((line) => received.push(line));

      const secret = 'tui-secret-999';
      await manager.start({ secretKey: secret });

      // \r-only TUI progress updates should flush immediately without waiting for \n
      runProc?.stdout.write(`connecting ${secret}\rretrying ${secret}\rready\r`);
      expect(received).toEqual(['connecting [REDACTED]', 'retrying [REDACTED]', 'ready']);

      // Oversized partial line with no \r or \n (> 65,536 chars)
      runProc?.stdout.write('B'.repeat(70_000));
      expect(received).toHaveLength(4);
      expect(received[3]?.endsWith(' [TRUNCATED]')).toBe(true);
      expect(received[3]?.length).toBeLessThan(70_000);

      const stopPromise = manager.stop();
      runProc?.emitClose(0, 'SIGTERM');
      await stopPromise;
    });

    it('notifies onTunnelAddressChange on initial detection, updates while connected, and clearing on stop/exit', async () => {
      let runProc: MockChildProcess | undefined;
      const spawnFn: PlayitSpawnFn = (_command, args) => {
        if (args[0] === '--version') {
          return createVersionSuccessProc();
        }
        runProc = new MockChildProcess();
        return runProc;
      };

      const manager = new PlayitManager({ spawn: spawnFn });
      const addresses: Array<string | null> = [];
      const unsubscribe = manager.onTunnelAddressChange((addr) => addresses.push(addr));

      await manager.start();
      runProc?.stdout.write('tunnels running\n');
      expect(manager.getStatus()).toBe('connected');
      expect(addresses).toEqual([]);

      // Delayed address arrives after already connected
      runProc?.stdout.write('assigned: first-host.gl.joinmc.link => 127.0.0.1:25565\n');
      // Updated address while still connected
      runProc?.stdout.write('assigned: second-host.gl.at.ply.gg:19132 => 127.0.0.1:25565\n');
      // Duplicate address should not re-emit
      runProc?.stdout.write('assigned: second-host.gl.at.ply.gg:19132 => 127.0.0.1:25565\n');

      const stopPromise = manager.stop();
      runProc?.emitClose(0, 'SIGTERM');
      await stopPromise;

      expect(addresses).toEqual([
        'first-host.gl.joinmc.link',
        'second-host.gl.at.ply.gg:19132',
        null,
      ]);
      unsubscribe();
    });

    it('resolves stop() via post-SIGKILL fallback timer when child never closes stdio', async () => {
      vi.useFakeTimers();
      expect(() => new PlayitManager({ forceKillTimeoutMs: 0 })).toThrow(ValidationError);

      let runProc: MockChildProcess | undefined;
      const spawnFn: PlayitSpawnFn = (_command, args) => {
        if (args[0] === '--version') {
          return createVersionSuccessProc();
        }
        runProc = new MockChildProcess();
        return runProc;
      };

      const manager = new PlayitManager({
        spawn: spawnFn,
        stopTimeoutMs: 1_000,
        forceKillTimeoutMs: 2_000,
      });

      const startPromise = manager.start();
      await vi.advanceTimersByTimeAsync(0);
      await startPromise;

      let stopResolved = false;
      const stopPromise = manager.stop().then(() => {
        stopResolved = true;
      });

      expect(runProc?.killSignals).toEqual(['SIGTERM']);

      // Advance past stopTimeoutMs -> SIGKILL sent, but child never emits close/exit
      await vi.advanceTimersByTimeAsync(1_000);
      expect(runProc?.killSignals).toEqual(['SIGTERM', 'SIGKILL']);
      expect(stopResolved).toBe(false);

      // Advance past forceKillTimeoutMs -> fallback timer resolves stop()
      await vi.advanceTimersByTimeAsync(2_000);
      await stopPromise;
      expect(stopResolved).toBe(true);
      expect(manager.isRunning()).toBe(false);
      expect(manager.getStatus()).toBe('stopped');
      vi.useRealTimers();
    });

    it('rejects playit secretKey with leading dash, whitespace, or control chars before spawning', async () => {
      const spawnFn = vi.fn<PlayitSpawnFn>(() => createVersionSuccessProc());
      const manager = new PlayitManager({ spawn: spawnFn });

      const invalidKeys = [
        '--claim',
        '-secret',
        'has space',
        'has\ttab',
        'has\nnewline',
        'has\rreturn',
        'has\0null',
        'has\x1bescape',
      ];

      for (const secretKey of invalidKeys) {
        await expect(manager.start({ secretKey })).rejects.toThrow(ValidationError);
      }

      expect(spawnFn).not.toHaveBeenCalled();
      expect(manager.isRunning()).toBe(false);
      expect(manager.getStatus()).toBe('stopped');
    });

    it('extracts *.tun.ply.gg tunnel addresses in legacy stdout parser', async () => {
      let runProc: MockChildProcess | undefined;
      const spawnFn: PlayitSpawnFn = (_command, args) => {
        if (args[0] === '--version') {
          return createVersionSuccessProc('playit 0.15.26\n');
        }
        runProc = new MockChildProcess();
        return runProc;
      };

      const manager = new PlayitManager({ spawn: spawnFn });
      await manager.start();

      runProc?.stdout.write('tunnel ready: lotion-trickster.tun.ply.gg => 127.0.0.1:25565\n');
      expect(manager.getStatus()).toBe('connected');
      expect(manager.getTunnelAddress()).toBe('lotion-trickster.tun.ply.gg');

      const stopPromise = manager.stop();
      runProc?.emitClose(0, 'SIGTERM');
      await stopPromise;
    });
  });
});

class MockIpcSocket extends EventEmitter implements PlayitIpcSocket {
  destroyed = false;
  ended = false;
  readonly written: string[] = [];

  write(data: string | Uint8Array): boolean {
    const text = typeof data === 'string' ? data : Buffer.from(data).toString('utf8');
    this.written.push(text);
    this.emit('mock:write', text);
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

  sendFrame(frame: Record<string, unknown>): void {
    this.emit('data', `${JSON.stringify(frame)}\n`);
  }
}

function createV2DetectSpawnFn(
  onExtraSpawn?: (
    command: string,
    args: readonly string[],
    options: SpawnOptions,
  ) => PlayitChildProcess,
): PlayitSpawnFn {
  return (command, args, options) => {
    if (args[0] === '--version') {
      const proc = new MockChildProcess();
      queueMicrotask(() => {
        proc.stderr.write("error: unexpected argument '--version' found\n");
        proc.emitClose(2, null);
      });
      return proc;
    }
    if (args[0] === 'version') {
      return createVersionSuccessProc('2.1.1\n');
    }
    if (onExtraSpawn !== undefined) {
      return onExtraSpawn(command, args, options);
    }
    throw new Error(`Unexpected spawn in v2 test: ${command} ${args.join(' ')}`);
  };
}

function wireStandardHandshake(socket: MockIpcSocket, snapshot: Record<string, unknown>): void {
  socket.on('mock:write', (payload: string) => {
    const parsed = JSON.parse(payload.trim()) as {
      request_id?: number;
      request?: { type?: string };
    };
    if (parsed.request?.type === 'subscribe') {
      queueMicrotask(() => {
        socket.sendFrame({
          message_kind: 'response',
          data: {
            request_id: parsed.request_id ?? 1,
            response: {
              type: 'subscribe',
              data: { snapshot },
            },
          },
        });
      });
    }
  });

  queueMicrotask(() => {
    socket.sendFrame({
      message_kind: 'hello',
      data: {
        protocol: { ipc_version: 3 },
        version: '2.1.1',
      },
    });
  });
}

describe('PlayitManager (playit v2.x IPC v3)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('validates ipcHandshakeTimeoutMs in constructor', () => {
    expect(() => new PlayitManager({ ipcHandshakeTimeoutMs: 0 })).toThrow(ValidationError);
    expect(() => new PlayitManager({ ipcHandshakeTimeoutMs: -10 })).toThrow(ValidationError);
    expect(() => new PlayitManager({ ipcHandshakeTimeoutMs: Number.NaN })).toThrow(ValidationError);
  });

  it('transitions starting -> connected and extracts display_address from subscribe snapshot', async () => {
    const connectedPaths: string[] = [];
    let activeSocket: MockIpcSocket | undefined;
    const connectSocket: PlayitSocketConnectFn = (socketPath) => {
      connectedPaths.push(socketPath);
      activeSocket = new MockIpcSocket();
      wireStandardHandshake(activeSocket, {
        status: { phase: 'running', has_secret: true, version: '2.1.1' },
        lifecycle: {
          state: 'running',
          data: {
            tunnels: [
              {
                id: 'tun-1',
                display_address: 'lotion-trickster.tun.ply.gg',
                destination: '127.0.0.1:25565',
                is_disabled: false,
              },
            ],
          },
        },
      });
      return activeSocket;
    };

    const manager = new PlayitManager({
      spawn: createV2DetectSpawnFn(),
      connectSocket,
    });
    const statuses: PlayitStatus[] = [];
    const addresses: Array<string | null> = [];
    manager.onStatusChange((status) => statuses.push(status));
    manager.onTunnelAddressChange((address) => addresses.push(address));

    const detection = await manager.start({
      playitPath: '/opt/homebrew/bin/playit',
      socketPath: '/tmp/test-playitd.sock',
    });

    expect(detection).toEqual({
      binaryPath: '/opt/homebrew/bin/playit',
      version: '2.1.1',
    });
    expect(connectedPaths).toEqual(['/tmp/test-playitd.sock']);
    expect(manager.isRunning()).toBe(true);
    expect(manager.getStatus()).toBe('connected');
    expect(manager.getTunnelAddress()).toBe('lotion-trickster.tun.ply.gg');
    expect(statuses).toEqual(['starting', 'connected']);
    expect(addresses).toEqual(['lotion-trickster.tun.ply.gg']);

    await manager.stop();
    expect(activeSocket?.destroyed).toBe(true);
  });

  it('updates tunnelAddress and fires onTunnelAddressChange on live lifecycle events', async () => {
    let activeSocket: MockIpcSocket | undefined;
    const connectSocket: PlayitSocketConnectFn = () => {
      activeSocket = new MockIpcSocket();
      wireStandardHandshake(activeSocket, {
        status: { phase: 'starting', has_secret: true },
        lifecycle: { state: 'starting' },
      });
      return activeSocket;
    };

    const manager = new PlayitManager({
      spawn: createV2DetectSpawnFn(),
      connectSocket,
    });
    const addresses: Array<string | null> = [];
    const statuses: PlayitStatus[] = [];
    manager.onTunnelAddressChange((address) => addresses.push(address));
    manager.onStatusChange((status) => statuses.push(status));

    await manager.start({ extraArgs: ['--socket-path', '/tmp/custom-arg.sock'] });
    expect(manager.getStatus()).toBe('starting');
    expect(manager.getTunnelAddress()).toBeNull();

    activeSocket?.sendFrame({
      message_kind: 'event',
      data: {
        event: {
          type: 'lifecycle',
          data: {
            state: 'running',
            data: {
              tunnels: [
                {
                  id: 'tun-1',
                  display_address: 'lotion-trickster.tun.ply.gg',
                  destination: '127.0.0.1:25565',
                  is_disabled: false,
                },
              ],
            },
          },
        },
      },
    });

    expect(manager.getStatus()).toBe('connected');
    expect(manager.getTunnelAddress()).toBe('lotion-trickster.tun.ply.gg');

    activeSocket?.sendFrame({
      message_kind: 'event',
      data: {
        event: {
          type: 'lifecycle',
          data: {
            state: 'running',
            data: {
              tunnels: [
                {
                  id: 'tun-2',
                  display_address: 'new-realm.tun.ply.gg',
                  destination: '127.0.0.1:25565',
                  is_disabled: false,
                },
              ],
            },
          },
        },
      },
    });

    expect(manager.getTunnelAddress()).toBe('new-realm.tun.ply.gg');
    expect(addresses).toEqual(['lotion-trickster.tun.ply.gg', 'new-realm.tun.ply.gg']);
    expect(statuses).toEqual(['starting', 'connected']);

    await manager.stop();
  });

  it('relays log events via onLine with secret redaction', async () => {
    let activeSocket: MockIpcSocket | undefined;
    const connectSocket: PlayitSocketConnectFn = () => {
      activeSocket = new MockIpcSocket();
      wireStandardHandshake(activeSocket, {
        status: { phase: 'running', has_secret: true },
        lifecycle: {
          state: 'running',
          data: { tunnels: [] },
        },
      });
      return activeSocket;
    };

    const manager = new PlayitManager({
      spawn: createV2DetectSpawnFn(),
      connectSocket,
    });
    const received: Array<{ line: string; stream: PlayitLogStream }> = [];
    manager.onLine((line, stream) => received.push({ line, stream }));

    const secret = 'v2-super-secret-token';
    await manager.start({ secretKey: secret, socketPath: '/tmp/playitd.sock' });

    activeSocket?.sendFrame({
      message_kind: 'event',
      data: {
        event: {
          type: 'log',
          data: {
            level: 'info',
            target: 'playit_agent',
            message: `authenticated with key=${secret}`,
          },
        },
      },
    });

    expect(received).toEqual([
      { line: '[INFO] playit_agent: authenticated with key=[REDACTED]', stream: 'stdout' },
    ]);

    await manager.stop();
  });

  it('stop() cleanly closes IPC client, clears tunnelAddress, sets stopped, and does not emit onUnexpectedExit', async () => {
    let activeSocket: MockIpcSocket | undefined;
    const connectSocket: PlayitSocketConnectFn = () => {
      activeSocket = new MockIpcSocket();
      wireStandardHandshake(activeSocket, {
        status: { phase: 'running', has_secret: true },
        lifecycle: {
          state: 'running',
          data: {
            tunnels: [
              {
                id: 'tun-1',
                display_address: 'lotion-trickster.tun.ply.gg',
                destination: '127.0.0.1:25565',
                is_disabled: false,
              },
            ],
          },
        },
      });
      return activeSocket;
    };

    const manager = new PlayitManager({
      spawn: createV2DetectSpawnFn(),
      connectSocket,
    });
    const unexpectedExits: PlayitUnexpectedExitEvent[] = [];
    const addresses: Array<string | null> = [];
    manager.onUnexpectedExit((event) => unexpectedExits.push(event));
    manager.onTunnelAddressChange((address) => addresses.push(address));

    await manager.start({ socketPath: '/tmp/playitd.sock' });
    expect(manager.isRunning()).toBe(true);
    expect(manager.getTunnelAddress()).toBe('lotion-trickster.tun.ply.gg');

    await manager.stop();
    // Even if socket emits close after client.close(), no unexpected exit should fire.
    activeSocket?.emit('close', false);

    expect(activeSocket?.ended).toBe(true);
    expect(activeSocket?.destroyed).toBe(true);
    expect(manager.isRunning()).toBe(false);
    expect(manager.getStatus()).toBe('stopped');
    expect(manager.getTunnelAddress()).toBeNull();
    expect(addresses).toEqual(['lotion-trickster.tun.ply.gg', null]);
    expect(unexpectedExits).toEqual([]);
  });

  it('transitions to error and fires redacted onUnexpectedExit on daemon error lifecycle (initial snapshot and live)', async () => {
    const secret = 'invalid-secret-xyz';

    // Case 1: Initial snapshot already in has_invalid_secret state
    let initialSocket: MockIpcSocket | undefined;
    const manager1 = new PlayitManager({
      spawn: createV2DetectSpawnFn(),
      connectSocket: () => {
        initialSocket = new MockIpcSocket();
        wireStandardHandshake(initialSocket, {
          status: { phase: 'error', has_secret: true },
          lifecycle: {
            state: 'has_invalid_secret',
            data: { code: 'invalid_secret', message: `rejected secret ${secret}` },
          },
        });
        return initialSocket;
      },
    });
    const exits1: PlayitUnexpectedExitEvent[] = [];
    manager1.onUnexpectedExit((event) => exits1.push(event));

    await manager1.start({ secretKey: secret, socketPath: '/tmp/playitd.sock' });
    expect(manager1.isRunning()).toBe(false);
    expect(manager1.getStatus()).toBe('error');
    expect(manager1.getTunnelAddress()).toBeNull();
    expect(initialSocket?.destroyed).toBe(true);
    expect(exits1).toHaveLength(1);
    expect(exits1[0]?.code).toBeNull();
    expect(exits1[0]?.signal).toBeNull();
    expect(exits1[0]?.message).toContain('[REDACTED]');
    expect(exits1[0]?.message).not.toContain(secret);

    // Case 2: Live error lifecycle event after connected
    let liveSocket: MockIpcSocket | undefined;
    const manager2 = new PlayitManager({
      spawn: createV2DetectSpawnFn(),
      connectSocket: () => {
        liveSocket = new MockIpcSocket();
        wireStandardHandshake(liveSocket, {
          status: { phase: 'running', has_secret: true },
          lifecycle: {
            state: 'running',
            data: {
              tunnels: [
                {
                  id: 'tun-1',
                  display_address: 'lotion-trickster.tun.ply.gg',
                  destination: '127.0.0.1:25565',
                  is_disabled: false,
                },
              ],
            },
          },
        });
        return liveSocket;
      },
    });
    const exits2: PlayitUnexpectedExitEvent[] = [];
    manager2.onUnexpectedExit((event) => exits2.push(event));

    await manager2.start({ secretKey: secret, socketPath: '/tmp/playitd.sock' });
    expect(manager2.getStatus()).toBe('connected');

    liveSocket?.sendFrame({
      message_kind: 'event',
      data: {
        event: {
          type: 'lifecycle',
          data: {
            state: 'error',
            data: { code: 'fatal', message: `daemon crashed with ${secret}` },
          },
        },
      },
    });

    expect(manager2.isRunning()).toBe(false);
    expect(manager2.getStatus()).toBe('error');
    expect(manager2.getTunnelAddress()).toBeNull();
    expect(liveSocket?.destroyed).toBe(true);
    expect(exits2).toHaveLength(1);
    expect(exits2[0]?.message).toBe('daemon crashed with [REDACTED]');
  });

  it('transitions to error and fires onUnexpectedExit on unexpected socket disconnect', async () => {
    let activeSocket: MockIpcSocket | undefined;
    const manager = new PlayitManager({
      spawn: createV2DetectSpawnFn(),
      connectSocket: () => {
        activeSocket = new MockIpcSocket();
        wireStandardHandshake(activeSocket, {
          status: { phase: 'running', has_secret: true },
          lifecycle: {
            state: 'running',
            data: {
              tunnels: [
                {
                  id: 'tun-1',
                  display_address: 'lotion-trickster.tun.ply.gg',
                  destination: '127.0.0.1:25565',
                  is_disabled: false,
                },
              ],
            },
          },
        });
        return activeSocket;
      },
    });
    const unexpectedExits: PlayitUnexpectedExitEvent[] = [];
    manager.onUnexpectedExit((event) => unexpectedExits.push(event));

    await manager.start({ socketPath: '/tmp/playitd.sock' });
    expect(manager.getStatus()).toBe('connected');

    activeSocket?.emit('close', false);

    expect(manager.isRunning()).toBe(false);
    expect(manager.getStatus()).toBe('error');
    expect(manager.getTunnelAddress()).toBeNull();
    expect(unexpectedExits).toHaveLength(1);
    expect(unexpectedExits[0]?.code).toBeNull();
    expect(unexpectedExits[0]?.signal).toBeNull();
    expect(unexpectedExits[0]?.message).toMatch(/closed unexpectedly/i);
  });

  it('auto-starts daemon via "playit start" on ENOENT and retries socket connection', async () => {
    const startCalls: Array<{ command: string; args: readonly string[]; options: SpawnOptions }> =
      [];
    let connectAttempts = 0;

    const spawnFn = createV2DetectSpawnFn((command, args, options) => {
      startCalls.push({ command, args, options });
      const proc = new MockChildProcess();
      queueMicrotask(() => {
        proc.stdout.write('playit daemon started\n');
        proc.emitClose(0, null);
      });
      return proc;
    });

    const connectSocket: PlayitSocketConnectFn = () => {
      connectAttempts += 1;
      const socket = new MockIpcSocket();
      if (connectAttempts === 1) {
        queueMicrotask(() => {
          const err = new Error('connect ENOENT /tmp/playitd.sock') as NodeJS.ErrnoException;
          err.code = 'ENOENT';
          socket.emit('error', err);
        });
        return socket;
      }

      wireStandardHandshake(socket, {
        status: { phase: 'running', has_secret: true },
        lifecycle: {
          state: 'running',
          data: {
            tunnels: [
              {
                id: 'tun-1',
                display_address: 'lotion-trickster.tun.ply.gg',
                destination: '127.0.0.1:25565',
                is_disabled: false,
              },
            ],
          },
        },
      });
      return socket;
    };

    const manager = new PlayitManager({ spawn: spawnFn, connectSocket });
    await manager.start({
      playitPath: '/opt/homebrew/bin/playit',
      socketPath: '/tmp/playitd.sock',
    });

    expect(connectAttempts).toBe(2);
    expect(startCalls).toHaveLength(1);
    expect(startCalls[0]?.command).toBe('/opt/homebrew/bin/playit');
    expect(startCalls[0]?.args).toEqual(['start']);
    expect(startCalls[0]?.options.shell).toBe(false);
    expect(startCalls[0]?.options.stdio).toEqual(['ignore', 'pipe', 'pipe']);
    expect(manager.isRunning()).toBe(true);
    expect(manager.getStatus()).toBe('connected');
    expect(manager.getTunnelAddress()).toBe('lotion-trickster.tun.ply.gg');

    await manager.stop();
  });
});
