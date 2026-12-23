import { EventEmitter } from 'node:events';
import type { SpawnOptions } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isWorldPassError, ValidationError } from '../../src/shared/errors';
import {
  detectPlayit,
  PlayitManager,
  redactSecret,
  type PlayitChildProcess,
  type PlayitLogStream,
  type PlayitSpawnFn,
  type PlayitStatus,
  type PlayitUnexpectedExitEvent,
} from '../../src/main/process/playit-manager';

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
});
