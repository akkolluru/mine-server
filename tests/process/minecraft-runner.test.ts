import { EventEmitter } from 'node:events';
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  acceptEula,
  checkEula,
  detectJava,
  MinecraftRunner,
  parseJavaVersionOutput,
  type MinecraftExitEvent,
  type MinecraftLogLine,
  type SpawnFunction,
} from '../../src/main/process/minecraft-runner';
import { isWorldPassError, ValidationError } from '../../src/shared/errors';

interface MockChildProcess extends EventEmitter {
  pid: number;
  stdin: PassThrough;
  stdout: PassThrough;
  stderr: PassThrough;
  killed: boolean;
  kill: ReturnType<typeof vi.fn>;
  writtenCommands: string[];
  emitExit: (code: number | null, signal?: NodeJS.Signals | null) => void;
  emitClose: (code: number | null, signal?: NodeJS.Signals | null) => void;
}

function createMockChild(pid = 4242): MockChildProcess {
  const emitter = new EventEmitter() as MockChildProcess;
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const writtenCommands: string[] = [];

  stdin.on('data', (chunk: Buffer | string) => {
    writtenCommands.push(typeof chunk === 'string' ? chunk : chunk.toString('utf8'));
  });

  emitter.pid = pid;
  emitter.stdin = stdin;
  emitter.stdout = stdout;
  emitter.stderr = stderr;
  emitter.killed = false;
  emitter.writtenCommands = writtenCommands;
  emitter.kill = vi.fn((signal?: NodeJS.Signals | number) => {
    emitter.killed = true;
    if (signal === 'SIGKILL') {
      queueMicrotask(() => {
        emitter.emitExit(null, 'SIGKILL');
      });
    }
    return true;
  });

  emitter.emitExit = (code: number | null, signal: NodeJS.Signals | null = null) => {
    emitter.stdout.end();
    emitter.stderr.end();
    emitter.stdin.end();
    emitter.emit('exit', code, signal);
    emitter.emit('close', code, signal);
  };

  emitter.emitClose = (code: number | null, signal: NodeJS.Signals | null = null) => {
    emitter.stdout.end();
    emitter.stderr.end();
    emitter.emit('close', code, signal);
  };

  return emitter;
}

function createJavaVersionSpawn(
  responses: Record<
    string,
    { stdout?: string; stderr?: string; code?: number; error?: NodeJS.ErrnoException } | 'throw'
  >,
): {
  spawnFn: SpawnFunction;
  calls: Array<{ command: string; args: readonly string[]; options: SpawnOptions }>;
} {
  const calls: Array<{ command: string; args: readonly string[]; options: SpawnOptions }> = [];

  const spawnFn: SpawnFunction = (command, args, options) => {
    calls.push({ command, args, options });
    const spec = responses[command];
    if (spec === 'throw') {
      throw new Error(`spawn sync failure for ${command}`);
    }

    const child = createMockChild(1000 + calls.length);
    queueMicrotask(() => {
      if (spec === undefined) {
        const enoent = Object.assign(new Error(`spawn ${command} ENOENT`), { code: 'ENOENT' });
        child.emit('error', enoent);
        return;
      }
      if (spec.error !== undefined) {
        child.emit('error', spec.error);
        return;
      }
      if (spec.stdout !== undefined) {
        child.stdout.write(spec.stdout);
      }
      if (spec.stderr !== undefined) {
        child.stderr.write(spec.stderr);
      }
      child.emitClose(spec.code ?? 0, null);
    });

    return child as unknown as ChildProcess;
  };

  return { spawnFn, calls };
}

describe('parseJavaVersionOutput', () => {
  it('parses modern OpenJDK 21 version output', () => {
    const out = [
      'openjdk version "21.0.2" 2024-01-16',
      'OpenJDK Runtime Environment (build 21.0.2+13-58)',
    ].join('\n');

    expect(parseJavaVersionOutput(out)).toEqual({
      versionRaw: 'openjdk version "21.0.2" 2024-01-16',
      majorVersion: 21,
    });
  });

  it('parses Java 17 version output', () => {
    expect(parseJavaVersionOutput('java version "17.0.9" 2023-10-17 LTS')).toEqual({
      versionRaw: 'java version "17.0.9" 2023-10-17 LTS',
      majorVersion: 17,
    });
  });

  it('parses legacy Java 1.8 version output as majorVersion 8', () => {
    expect(parseJavaVersionOutput('java version "1.8.0_391"')).toEqual({
      versionRaw: 'java version "1.8.0_391"',
      majorVersion: 8,
    });
  });

  it('returns null majorVersion when version cannot be parsed', () => {
    expect(parseJavaVersionOutput('some custom runtime build')).toEqual({
      versionRaw: 'some custom runtime build',
      majorVersion: null,
    });
  });
});

describe('detectJava', () => {
  it('prefers configured javaPath when valid and invokes with shell: false', async () => {
    const { spawnFn, calls } = createJavaVersionSpawn({
      '/opt/jdk-21/bin/java': {
        stderr: 'openjdk version "21.0.2" 2024-01-16\n',
        code: 0,
      },
    });

    const result = await detectJava('/opt/jdk-21/bin/java', { spawnFn });

    expect(result).toEqual({
      executablePath: '/opt/jdk-21/bin/java',
      versionRaw: 'openjdk version "21.0.2" 2024-01-16',
      majorVersion: 21,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.args).toEqual(['-version']);
    expect(calls[0]?.options.shell).toBe(false);
  });

  it('falls back to "java" on PATH when configured javaPath is missing', async () => {
    const { spawnFn, calls } = createJavaVersionSpawn({
      java: {
        stdout: 'java version "17.0.9"\n',
        code: 0,
      },
    });

    const result = await detectJava('/missing/java', { spawnFn });

    expect(result).toEqual({
      executablePath: 'java',
      versionRaw: 'java version "17.0.9"',
      majorVersion: 17,
    });
    expect(calls.map((c) => c.command)).toEqual(['/missing/java', 'java']);
  });

  it('throws JAVA_NOT_FOUND with remediation message when all candidates fail', async () => {
    const { spawnFn } = createJavaVersionSpawn({
      '/bad/java': { code: 1, stderr: 'broken' },
      java: 'throw',
    });

    let caught: unknown;
    try {
      await detectJava('/bad/java', { spawnFn });
    } catch (error) {
      caught = error;
    }

    expect(isWorldPassError(caught)).toBe(true);
    if (isWorldPassError(caught)) {
      expect(caught.code).toBe('JAVA_NOT_FOUND');
      expect(caught.message).toContain('/bad/java');
      expect(caught.message).toContain('PATH');
    }
  });
});

describe('checkEula & acceptEula', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), 'worldpass-eula-'));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it('returns { accepted: false, exists: false } when eula.txt is missing without creating it', async () => {
    const status = await checkEula(tempDir);
    expect(status).toEqual({ accepted: false, exists: false });

    await expect(readFile(path.join(tempDir, 'eula.txt'), 'utf8')).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('returns { accepted: false, exists: true } for eula=false and commented eula=true without modifying file', async () => {
    const eulaPath = path.join(tempDir, 'eula.txt');
    const original = '# By changing the setting below to TRUE\n# eula=true\neula=false\n';
    await writeFile(eulaPath, original, 'utf8');

    const status = await checkEula(tempDir);
    expect(status).toEqual({ accepted: false, exists: true });
    expect(await readFile(eulaPath, 'utf8')).toBe(original);
  });

  it('parses eula=true case-insensitively with whitespace', async () => {
    const eulaPath = path.join(tempDir, 'eula.txt');
    await writeFile(eulaPath, '# comment\n  EULA = TRUE  \n', 'utf8');

    expect(await checkEula(tempDir)).toEqual({ accepted: true, exists: true });
  });

  it('creates a clean eula.txt when acceptEula is called on a missing file', async () => {
    await acceptEula(tempDir);

    const content = await readFile(path.join(tempDir, 'eula.txt'), 'utf8');
    expect(content).toBe('# Accepted via WorldPass\neula=true\n');
    expect(await checkEula(tempDir)).toEqual({ accepted: true, exists: true });
  });

  it('updates eula=false to eula=true while preserving comments and CRLF endings', async () => {
    const eulaPath = path.join(tempDir, 'eula.txt');
    await writeFile(eulaPath, '# Mojang EULA\r\n# Another comment\r\neula=false\r\n', 'utf8');

    await acceptEula(tempDir);

    const content = await readFile(eulaPath, 'utf8');
    expect(content).toBe('# Mojang EULA\r\n# Another comment\r\neula=true\r\n');
    expect(await checkEula(tempDir)).toEqual({ accepted: true, exists: true });
  });

  it('appends eula=true when existing file has only comments', async () => {
    const eulaPath = path.join(tempDir, 'eula.txt');
    await writeFile(eulaPath, '# Just a comment\n', 'utf8');

    await acceptEula(tempDir);

    const content = await readFile(eulaPath, 'utf8');
    expect(content).toBe('# Just a comment\neula=true\n');
    expect(await checkEula(tempDir)).toEqual({ accepted: true, exists: true });
  });
});

describe('MinecraftRunner', () => {
  let serverDir: string;

  beforeEach(async () => {
    serverDir = await mkdtemp(path.join(os.tmpdir(), 'worldpass-mc-'));
    await acceptEula(serverDir);
  });

  afterEach(async () => {
    vi.useRealTimers();
    await rm(serverDir, { recursive: true, force: true });
  });

  function createRunnerWithMockServer(
    runnerOpts: { saveFlushTimeoutMs?: number; stopTimeoutMs?: number } = {},
  ) {
    let serverChild: MockChildProcess | null = null;
    const spawnCalls: Array<{ command: string; args: readonly string[]; options: SpawnOptions }> =
      [];

    const spawnFn: SpawnFunction = (command, args, options) => {
      spawnCalls.push({ command, args, options });
      if (args.length === 1 && args[0] === '-version') {
        const versionChild = createMockChild(100);
        queueMicrotask(() => {
          versionChild.stderr.write('openjdk version "21.0.2" 2024-01-16\n');
          versionChild.emitClose(0, null);
        });
        return versionChild as unknown as ChildProcess;
      }

      serverChild = createMockChild(9876);
      return serverChild as unknown as ChildProcess;
    };

    const runner = new MinecraftRunner({
      spawnFn,
      ...runnerOpts,
    });

    return {
      runner,
      spawnCalls,
      getServerChild: () => {
        if (serverChild === null) {
          throw new Error('Server child was not spawned');
        }
        return serverChild;
      },
    };
  }

  it('validates constructor timeout options', () => {
    expect(() => new MinecraftRunner({ saveFlushTimeoutMs: 0 })).toThrow(ValidationError);
    expect(() => new MinecraftRunner({ stopTimeoutMs: -5 })).toThrow(ValidationError);
  });

  it('refuses to start if EULA is not accepted', async () => {
    await writeFile(path.join(serverDir, 'eula.txt'), 'eula=false\n', 'utf8');
    const { runner } = createRunnerWithMockServer();

    let caught: unknown;
    try {
      await runner.start({ serverDir });
    } catch (error) {
      caught = error;
    }

    expect(isWorldPassError(caught)).toBe(true);
    if (isWorldPassError(caught)) {
      expect(caught.code).toBe('EULA_NOT_ACCEPTED');
    }
    expect(runner.isRunning()).toBe(false);
  });

  it('spawns Java with configured heap, extra JVM args, jarName, nogui, cwd, and shell: false', async () => {
    const { runner, spawnCalls } = createRunnerWithMockServer();

    const javaInfo = await runner.start({
      serverDir,
      javaPath: '/usr/bin/java21',
      heapMinMb: 2048,
      heapMaxMb: 4096,
      extraJvmArgs: ['-XX:+UseG1GC'],
      jarName: 'paper.jar',
    });

    expect(javaInfo.majorVersion).toBe(21);
    expect(runner.isRunning()).toBe(true);
    expect(runner.getPid()).toBe(9876);
    expect(runner.isReady()).toBe(false);
    expect(runner.isStopTimedOut()).toBe(false);

    // Call 0 is java -version, call 1 is server launch
    expect(spawnCalls).toHaveLength(2);
    expect(spawnCalls[1]).toEqual({
      command: '/usr/bin/java21',
      args: ['-Xms2048M', '-Xmx4096M', '-XX:+UseG1GC', '-jar', 'paper.jar', 'nogui'],
      options: {
        cwd: serverDir,
        stdio: ['pipe', 'pipe', 'pipe'],
        shell: false,
      },
    });
  });

  it('throws INVALID_STATE_TRANSITION if start() is called while already running', async () => {
    const { runner } = createRunnerWithMockServer();
    await runner.start({ serverDir });

    let caught: unknown;
    try {
      await runner.start({ serverDir });
    } catch (error) {
      caught = error;
    }

    expect(isWorldPassError(caught)).toBe(true);
    if (isWorldPassError(caught)) {
      expect(caught.code).toBe('INVALID_STATE_TRANSITION');
    }
  });

  it('buffers stdout/stderr line-by-line across partial chunks, CRLF, and stream end, and detects readiness', async () => {
    const { runner, getServerChild } = createRunnerWithMockServer();
    const lines: MinecraftLogLine[] = [];
    const onReady = vi.fn();

    const unsubLine = runner.onLine((line) => lines.push(line));
    runner.onReady(onReady);

    await runner.start({ serverDir });
    const child = getServerChild();

    child.stdout.write('[10:00:00] Starting ');
    child.stdout.write('Minecraft server\r');
    child.stdout.write('\n[10:00:02] Done (1.234s)! For help, type "help"\n');
    child.stderr.write('warn line 1\npartial stderr without newline');
    child.stdout.write('[10:00:05] Done (ignored second marker)\n');

    expect(runner.isReady()).toBe(true);
    expect(onReady).toHaveBeenCalledTimes(1);

    // Trigger stream end to flush partial stderr buffer
    child.emitExit(0, null);

    expect(lines.map((l) => `${l.stream}:${l.line}`)).toEqual([
      'stdout:[10:00:00] Starting Minecraft server',
      'stdout:[10:00:02] Done (1.234s)! For help, type "help"',
      'stderr:warn line 1',
      'stdout:[10:00:05] Done (ignored second marker)',
      'stderr:partial stderr without newline',
    ]);

    unsubLine();
  });

  it('sends trimmed commands with trailing newline and rejects when not running', async () => {
    const { runner, getServerChild } = createRunnerWithMockServer();

    expect(() => runner.sendCommand('say hi')).toThrow(/not running/i);

    await runner.start({ serverDir });
    const child = getServerChild();

    runner.sendCommand('  say Hello World  ');
    expect(child.writtenCommands).toEqual(['say Hello World\n']);

    expect(() => runner.sendCommand('   ')).toThrow(ValidationError);
  });

  describe('runWithSaveFlush', () => {
    it('executes save-off -> save-all flush -> wait for Saved the game -> archiveFn -> save-on', async () => {
      const { runner, getServerChild } = createRunnerWithMockServer();
      await runner.start({ serverDir });
      const child = getServerChild();

      const steps: string[] = [];
      child.stdin.on('data', (chunk: Buffer | string) => {
        const cmd = (typeof chunk === 'string' ? chunk : chunk.toString('utf8')).trim();
        steps.push(`cmd:${cmd}`);
        if (cmd === 'save-all flush') {
          queueMicrotask(() => {
            child.stdout.write('[10:01:00 INFO]: Saved the game\n');
          });
        }
      });

      const result = await runner.runWithSaveFlush(async () => {
        steps.push('archive');
        return 'snapshot-123';
      });

      expect(result).toBe('snapshot-123');
      expect(steps).toEqual(['cmd:save-off', 'cmd:save-all flush', 'archive', 'cmd:save-on']);
    });

    it('always sends save-on in finally even when archiveFn throws', async () => {
      const { runner, getServerChild } = createRunnerWithMockServer();
      await runner.start({ serverDir });
      const child = getServerChild();

      child.stdin.on('data', (chunk: Buffer | string) => {
        const cmd = (typeof chunk === 'string' ? chunk : chunk.toString('utf8')).trim();
        if (cmd === 'save-all flush') {
          queueMicrotask(() => {
            child.stdout.write('[10:01:00 INFO]: Saved the game\n');
          });
        }
      });

      await expect(
        runner.runWithSaveFlush(async () => {
          throw new Error('disk full');
        }),
      ).rejects.toThrow('disk full');

      expect(child.writtenCommands).toEqual(['save-off\n', 'save-all flush\n', 'save-on\n']);
    });

    it('throws SAVE_FLUSH_TIMEOUT if "Saved the game" is not emitted within timeout and re-enables save-on', async () => {
      vi.useFakeTimers();
      const { runner, getServerChild } = createRunnerWithMockServer({ saveFlushTimeoutMs: 5000 });
      await runner.start({ serverDir });
      const child = getServerChild();

      const archiveFn = vi.fn(async () => 'never');
      const flushPromise = runner.runWithSaveFlush(archiveFn);
      const assertion = expect(flushPromise).rejects.toMatchObject({
        code: 'SAVE_FLUSH_TIMEOUT',
      });

      await vi.advanceTimersByTimeAsync(5000);
      await assertion;

      expect(archiveFn).not.toHaveBeenCalled();
      expect(child.writtenCommands).toEqual(['save-off\n', 'save-all flush\n', 'save-on\n']);
    });

    it('throws PROCESS_NOT_RUNNING if server exits before save completes and does not send save-on', async () => {
      const { runner, getServerChild } = createRunnerWithMockServer();
      await runner.start({ serverDir });
      const child = getServerChild();

      const flushPromise = runner.runWithSaveFlush(async () => 'never');
      queueMicrotask(() => {
        child.emitExit(1, null);
      });

      await expect(flushPromise).rejects.toMatchObject({
        code: 'PROCESS_NOT_RUNNING',
      });
      expect(child.writtenCommands).toEqual(['save-off\n', 'save-all flush\n']);
    });
  });

  describe('stop & forceKill', () => {
    it('returns immediately when stop() is called while not running', async () => {
      const { runner } = createRunnerWithMockServer();
      await expect(runner.stop()).resolves.toBeUndefined();
    });

    it('gracefully stops via stdin "stop\\n" without calling kill and emits expected exit', async () => {
      const { runner, getServerChild } = createRunnerWithMockServer();
      const exits: MinecraftExitEvent[] = [];
      runner.onExit((event) => exits.push(event));

      await runner.start({ serverDir });
      const child = getServerChild();

      child.stdin.on('data', (chunk: Buffer | string) => {
        const cmd = (typeof chunk === 'string' ? chunk : chunk.toString('utf8')).trim();
        if (cmd === 'stop') {
          queueMicrotask(() => {
            child.emitExit(0, null);
          });
        }
      });

      await runner.stop();

      expect(child.writtenCommands).toEqual(['stop\n']);
      expect(child.kill).not.toHaveBeenCalled();
      expect(runner.isRunning()).toBe(false);
      expect(runner.getPid()).toBeNull();
      expect(exits).toEqual([{ code: 0, signal: null, expected: true }]);
    });

    it('emits expected: false on unexpected server crash', async () => {
      const { runner, getServerChild } = createRunnerWithMockServer();
      const exits: MinecraftExitEvent[] = [];
      runner.onExit((event) => exits.push(event));

      await runner.start({ serverDir });
      getServerChild().emitExit(137, null);

      expect(exits).toEqual([{ code: 137, signal: null, expected: false }]);
      expect(runner.isRunning()).toBe(false);
    });

    it('emits onStopTimeout, sets stopTimedOut, throws STOP_TIMEOUT, and NEVER auto-kills', async () => {
      vi.useFakeTimers();
      const { runner, getServerChild } = createRunnerWithMockServer({ stopTimeoutMs: 60_000 });
      const onTimeout = vi.fn();
      runner.onStopTimeout(onTimeout);

      await runner.start({ serverDir });
      const child = getServerChild();

      const stopPromise = runner.stop();
      const assertion = expect(stopPromise).rejects.toMatchObject({
        code: 'STOP_TIMEOUT',
      });

      await vi.advanceTimersByTimeAsync(60_000);
      await assertion;

      expect(onTimeout).toHaveBeenCalledTimes(1);
      expect(runner.isStopTimedOut()).toBe(true);
      expect(runner.isRunning()).toBe(true);
      expect(child.kill).not.toHaveBeenCalled();

      // Explicit forceKill terminates the hung process cleanly
      await runner.forceKill();
      expect(child.kill).toHaveBeenCalledWith('SIGKILL');
      expect(runner.isRunning()).toBe(false);
    });

    it('forceKill() ignores ESRCH and resolves after bounded timeout if exit event stalls', async () => {
      vi.useFakeTimers();
      const { runner, getServerChild } = createRunnerWithMockServer();
      await runner.start({ serverDir });
      const child = getServerChild();

      // Simulate ESRCH on SIGKILL and a stalled OS exit event (never emits exit/close).
      child.kill.mockImplementation(() => {
        const esrch = Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' });
        throw esrch;
      });

      let resolved = false;
      const killPromise = runner.forceKill().then(() => {
        resolved = true;
      });

      await vi.advanceTimersByTimeAsync(4_999);
      expect(resolved).toBe(false);

      await vi.advanceTimersByTimeAsync(1);
      await killPromise;
      expect(resolved).toBe(true);
    });
  });

  describe('security and robustness hardening', () => {
    it('blocks player chat and stderr spoofing of READY_MARKER while accepting valid stdout markers', async () => {
      const { runner, getServerChild } = createRunnerWithMockServer();
      const onReady = vi.fn();
      runner.onReady(onReady);

      await runner.start({ serverDir });
      const child = getServerChild();

      // Spoofed via player chat (signed and unsigned) and stderr
      child.stdout.write(
        '[12:34:56] [Server thread/INFO]: <Player> Done (1.23s)! For help, type "help"\n',
      );
      child.stdout.write(
        '[12:34:56] [Server thread/INFO]: [Not Secure] <Player> Done (1.23s)! For help, type "help"\n',
      );
      child.stderr.write('[12:34:56] [Server thread/INFO]: Done (1.23s)! For help, type "help"\n');
      child.stderr.write('Done (1.23s)! For help, type "help"\n');

      expect(runner.isReady()).toBe(false);
      expect(onReady).not.toHaveBeenCalled();

      // Legitimate server-thread stdout line triggers ready
      child.stdout.write('[12:34:57] [Server thread/INFO]: Done (4.56s)! For help, type "help"\n');
      expect(runner.isReady()).toBe(true);
      expect(onReady).toHaveBeenCalledTimes(1);
    });

    it('blocks player chat, trailing text, and stderr spoofing of SAVE_COMPLETE_MARKER', async () => {
      const { runner, getServerChild } = createRunnerWithMockServer({ saveFlushTimeoutMs: 5_000 });
      await runner.start({ serverDir });
      const child = getServerChild();

      let archiveCalled = false;
      const flushPromise = runner.runWithSaveFlush(async () => {
        archiveCalled = true;
        return 'ok';
      });

      // Spoofed lines must not resolve the save waiter
      child.stdout.write('[12:34:56] [Server thread/INFO]: <Player> Saved the game\n');
      child.stdout.write('[12:34:56] [Server thread/INFO]: [Not Secure] <Player> Saved the game\n');
      child.stdout.write('[12:34:56] [Server thread/INFO]: Saved the game extra\n');
      child.stderr.write('[12:34:56] [Server thread/INFO]: Saved the game\n');

      await Promise.resolve();
      await Promise.resolve();
      expect(archiveCalled).toBe(false);

      // Genuine stdout marker resolves the save flush
      child.stdout.write('[12:34:57] [Server thread/INFO]: Saved the game\n');
      await expect(flushPromise).resolves.toBe('ok');
      expect(archiveCalled).toBe(true);
    });

    it('blocks newline and null-byte command injection in sendCommand()', async () => {
      const { runner, getServerChild } = createRunnerWithMockServer();
      await runner.start({ serverDir });
      const child = getServerChild();

      expect(() => runner.sendCommand('say hi\nop attacker')).toThrow(ValidationError);
      expect(() => runner.sendCommand('say hi\rop attacker')).toThrow(ValidationError);
      expect(() => runner.sendCommand('say hi\0op attacker')).toThrow(ValidationError);
      expect(() => runner.sendCommand('say hi\n')).toThrow(ValidationError);
      expect(() => runner.sendCommand('\nsay hi')).toThrow(ValidationError);

      expect(child.writtenCommands).toEqual([]);
    });

    it('swallows EPIPE errors on child.stdin and stdin.write without uncaught exceptions', async () => {
      const { runner, getServerChild } = createRunnerWithMockServer();
      await runner.start({ serverDir });
      const child = getServerChild();

      // Emitting error on stdin must not throw unhandled error event
      const epipe = Object.assign(new Error('write EPIPE'), { code: 'EPIPE' });
      expect(() => child.stdin.emit('error', epipe)).not.toThrow();

      // Simulate async write error callback
      vi.spyOn(child.stdin, 'write').mockImplementation(((_chunk: unknown, cb?: unknown) => {
        if (typeof cb === 'function') {
          (cb as (err?: Error | null) => void)(epipe);
        }
        return false;
      }) as typeof child.stdin.write);

      expect(() => runner.sendCommand('list')).not.toThrow();
    });

    it('decodes split multi-byte UTF-8 chunks cleanly and truncates oversized partial lines', async () => {
      const { runner, getServerChild } = createRunnerWithMockServer();
      const lines: MinecraftLogLine[] = [];
      runner.onLine((line) => lines.push(line));

      await runner.start({ serverDir });
      const child = getServerChild();

      // Split 4-byte UTF-8 emoji across two Buffer writes
      const emojiBuf = Buffer.from('hello 🎮 world\n', 'utf8');
      child.stdout.write(emojiBuf.subarray(0, 8));
      child.stdout.write(emojiBuf.subarray(8));

      expect(lines).toHaveLength(1);
      expect(lines[0]?.line).toBe('hello 🎮 world');

      // Oversized partial line without newline (> 65,536 chars)
      const hugeChunk = 'A'.repeat(70_000);
      child.stdout.write(hugeChunk);

      expect(lines).toHaveLength(2);
      expect(lines[1]?.line.endsWith(' [TRUNCATED]')).toBe(true);
      expect(lines[1]?.line.length).toBeLessThan(70_000);
    });

    it('caps oversized output in detectJava() without failing to parse version', async () => {
      const hugeNoise = 'x'.repeat(100_000);
      const { spawnFn } = createJavaVersionSpawn({
        java: {
          stderr: `openjdk version "21.0.2" 2024-01-16\n${hugeNoise}`,
          code: 0,
        },
      });

      const result = await detectJava(undefined, { spawnFn });
      expect(result.majorVersion).toBe(21);
      expect(result.versionRaw).toBe('openjdk version "21.0.2" 2024-01-16');
    });

    it('strips ANSI codes and recognizes Vanilla, Paper/Spigot, Fabric, and Forge/NeoForge ready & save lines while rejecting spoofed chat', async () => {
      const formats = [
        {
          name: 'Forge/NeoForge',
          ready:
            '[23Dec2026 12:34:56.789] [Server thread/INFO] [net.minecraft.server.dedicated.DedicatedServer/]: Done (2.345s)! For help, type "help"\n',
          save: '[23Dec2026 12:35:00.123] [Server thread/INFO] [net.minecraft.server.dedicated.DedicatedServer/]: Saved the game\n',
        },
        {
          name: 'Paper/Spigot with ANSI colors',
          ready: '\u001b[32m[12:34:56 INFO]: \u001b[0mDone (1.234s)! For help, type "help"\n',
          save: '\u001b[36m[12:35:00 INFO]: Saved the game\u001b[0m\n',
        },
        {
          name: 'PaperMC JLine prompt redraw with carriage returns',
          ready: '> \r  \r[15:35:22 INFO]: Done (7.759s)! For help, type "help"\n',
          save: '> \r  \r[15:35:25 INFO]: Saved the game\n',
        },
        {
          name: 'Vanilla/Fabric with ANSI codes',
          ready:
            '\u001b[1;34m[12:34:56] [Server thread/INFO]:\u001b[0m Done (0.987s)! For help, type "help"\n',
          save: '\u001b[33m[12:35:00] [Server thread/INFO]: Saved the game\u001b[0m\n',
        },
      ];

      for (const fmt of formats) {
        const { runner, getServerChild } = createRunnerWithMockServer({
          saveFlushTimeoutMs: 5_000,
        });
        const onReady = vi.fn();
        runner.onReady(onReady);
        await runner.start({ serverDir });
        const child = getServerChild();

        // ANSI-colored chat spoofing must still be rejected
        child.stdout.write(
          '\u001b[32m[12:34:56] [Server thread/INFO]: <Attacker> Done (1.0s)! For help, type "help"\u001b[0m\n',
        );
        child.stdout.write(
          '\u001b[32m[23Dec2026 12:34:56.789] [Server thread/INFO] [net.minecraft.server.dedicated.DedicatedServer/]: [Not Secure] <Attacker> Done (1.0s)! For help, type "help"\u001b[0m\n',
        );
        child.stderr.write(fmt.ready);
        expect(runner.isReady(), fmt.name).toBe(false);

        child.stdout.write(fmt.ready);
        expect(runner.isReady(), fmt.name).toBe(true);
        expect(onReady).toHaveBeenCalledTimes(1);

        const flushPromise = runner.runWithSaveFlush(async () => fmt.name);
        child.stdout.write(
          '\u001b[36m[12:35:00 INFO]: [Not Secure] <Attacker> Saved the game\u001b[0m\n',
        );
        child.stderr.write(fmt.save);
        child.stdout.write(fmt.save);
        await expect(flushPromise).resolves.toBe(fmt.name);

        const stopPromise = runner.stop();
        child.emitExit(0, null);
        await stopPromise;
      }
    });

    it('rejects symlinked, non-regular, and oversized eula.txt in checkEula() and acceptEula()', async () => {
      const outsideTarget = path.join(serverDir, 'outside-target.txt');
      await writeFile(outsideTarget, 'sensitive-data\n', 'utf8');

      // 1. Symlinked eula.txt
      const eulaPath = path.join(serverDir, 'eula.txt');
      await rm(eulaPath, { force: true });
      await symlink(outsideTarget, eulaPath);

      await expect(checkEula(serverDir)).rejects.toThrow(ValidationError);
      await expect(acceptEula(serverDir)).rejects.toThrow(ValidationError);
      // Symlink target must remain untouched
      expect(await readFile(outsideTarget, 'utf8')).toBe('sensitive-data\n');
      await rm(eulaPath, { force: true });

      // 2. Non-regular eula.txt (directory)
      await mkdir(eulaPath);
      await expect(checkEula(serverDir)).rejects.toThrow(ValidationError);
      await expect(acceptEula(serverDir)).rejects.toThrow(ValidationError);
      await rm(eulaPath, { recursive: true, force: true });

      // 3. Oversized eula.txt (> 65_536 bytes)
      await writeFile(eulaPath, 'eula=true\n' + 'A'.repeat(66_000), 'utf8');
      await expect(checkEula(serverDir)).rejects.toThrow(ValidationError);
      await expect(acceptEula(serverDir)).rejects.toThrow(ValidationError);
      await rm(eulaPath, { force: true });

      // 4. Atomic acceptEula writes cleanly with no leftover temp files
      await acceptEula(serverDir);
      expect(await checkEula(serverDir)).toEqual({ accepted: true, exists: true });
      const entries = await readdir(serverDir);
      expect(entries.filter((name) => name.startsWith('eula.txt.tmp-'))).toEqual([]);
    });

    it('retries transient Windows rename() errors (EPERM, EACCES, EBUSY) in acceptEula() and cleans up on failure', async () => {
      const eulaPath = path.join(serverDir, 'eula.txt');
      await writeFile(eulaPath, 'eula=false\n', 'utf8');

      // 1. Fails 3 times with EPERM, EACCES, EBUSY, then succeeds on 4th attempt
      const transientCodes = ['EPERM', 'EACCES', 'EBUSY'] as const;
      let attempts = 0;
      await acceptEula(serverDir, {
        renameFn: async (oldPath, newPath) => {
          const code = transientCodes[attempts];
          attempts += 1;
          if (code !== undefined) {
            throw Object.assign(new Error(`transient ${code}`), { code });
          }
          await rename(oldPath, newPath);
        },
      });
      expect(attempts).toBe(4);
      expect(await checkEula(serverDir)).toEqual({ accepted: true, exists: true });

      // 2. Exhausting retries throws the error and removes the temporary file
      let exhaustedAttempts = 0;
      await expect(
        acceptEula(serverDir, {
          renameFn: async () => {
            exhaustedAttempts += 1;
            throw Object.assign(new Error('persistent EBUSY'), { code: 'EBUSY' });
          },
        }),
      ).rejects.toMatchObject({ code: 'EBUSY' });
      expect(exhaustedAttempts).toBe(4);
      const entriesAfterFail = await readdir(serverDir);
      expect(entriesAfterFail.filter((name) => name.startsWith('eula.txt.tmp-'))).toEqual([]);

      // 3. Non-retryable error (e.g. ENOSPC) fails immediately on 1st attempt
      let nonRetryableAttempts = 0;
      await expect(
        acceptEula(serverDir, {
          renameFn: async () => {
            nonRetryableAttempts += 1;
            throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
          },
        }),
      ).rejects.toMatchObject({ code: 'ENOSPC' });
      expect(nonRetryableAttempts).toBe(1);
    });
  });
});
