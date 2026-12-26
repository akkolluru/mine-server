import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorldPassError } from '../../src/shared/errors';
import type { IpcUpdateProgress } from '../../src/shared/ipc';
import {
  buildMacUpdateScript,
  canSelfUpdateMacApp,
  downloadAndStageMacUpdate,
  parseSha256Sums,
  resolveCurrentMacAppBundlePath,
  shellQuote,
  spawnMacUpdateHelper,
  type ExecFileImpl,
} from '../../src/main/updates';

const tempDirsToCleanup: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirsToCleanup.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirsToCleanup.length > 0) {
    const dir = tempDirsToCleanup.pop();
    if (dir !== undefined) {
      await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
});

describe('resolveCurrentMacAppBundlePath', () => {
  it('resolves the enclosing .app bundle path from a standard macOS executable path', () => {
    expect(
      resolveCurrentMacAppBundlePath('/Applications/WorldPass.app/Contents/MacOS/WorldPass'),
    ).toBe('/Applications/WorldPass.app');
  });

  it('resolves the outermost .app bundle when given a nested helper path', () => {
    expect(
      resolveCurrentMacAppBundlePath(
        '/Applications/WorldPass.app/Contents/Frameworks/WorldPass Helper.app/Contents/MacOS/WorldPass Helper',
      ),
    ).toBe('/Applications/WorldPass.app');
  });

  it('returns null when running from /Volumes/ (e.g. a mounted DMG)', () => {
    expect(
      resolveCurrentMacAppBundlePath('/Volumes/WorldPass/WorldPass.app/Contents/MacOS/WorldPass'),
    ).toBeNull();
  });

  it('returns null when not inside a .app bundle or for empty/relative paths', () => {
    expect(resolveCurrentMacAppBundlePath('/usr/local/bin/electron')).toBeNull();
    expect(resolveCurrentMacAppBundlePath('')).toBeNull();
    expect(
      resolveCurrentMacAppBundlePath('Applications/WorldPass.app/Contents/MacOS/WorldPass'),
    ).toBeNull();
  });
});

describe('canSelfUpdateMacApp', () => {
  it('returns true when parent directory is writable', async () => {
    const accessMock = vi.fn().mockResolvedValue(undefined);
    await expect(canSelfUpdateMacApp('/Applications/WorldPass.app', accessMock)).resolves.toBe(
      true,
    );
    expect(accessMock).toHaveBeenCalledWith('/Applications', fs.constants.W_OK);
  });

  it('returns false when parent directory is not writable', async () => {
    const accessMock = vi.fn().mockRejectedValue(new Error('EACCES'));
    await expect(canSelfUpdateMacApp('/Applications/WorldPass.app', accessMock)).resolves.toBe(
      false,
    );
  });

  it('returns false for null, empty, or /Volumes/ paths without checking fs access', async () => {
    const accessMock = vi.fn().mockResolvedValue(undefined);
    await expect(canSelfUpdateMacApp(null, accessMock)).resolves.toBe(false);
    await expect(canSelfUpdateMacApp('', accessMock)).resolves.toBe(false);
    await expect(canSelfUpdateMacApp('/Volumes/WorldPass/WorldPass.app', accessMock)).resolves.toBe(
      false,
    );
    expect(accessMock).not.toHaveBeenCalled();
  });
});

describe('parseSha256Sums', () => {
  const sampleHash = 'A'.repeat(64);
  const otherHash = 'b'.repeat(64);

  it('parses standard two-space, asterisk binary, and ./ prefixed lines', () => {
    const content = [
      `${otherHash}  other-file.dmg`,
      `${sampleHash}  WorldPass-0.3.0-arm64-mac.zip`,
      `${otherHash} *./WorldPass-0.3.0-x64-mac.zip`,
    ].join('\n');

    expect(parseSha256Sums(content, 'WorldPass-0.3.0-arm64-mac.zip')).toBe(
      sampleHash.toLowerCase(),
    );
    expect(parseSha256Sums(content, 'WorldPass-0.3.0-x64-mac.zip')).toBe(otherHash);
  });

  it('returns null when file is missing or manifest is malformed', () => {
    expect(parseSha256Sums('not-a-valid-line', 'WorldPass.zip')).toBeNull();
    expect(parseSha256Sums(`${sampleHash}  other.zip`, 'WorldPass.zip')).toBeNull();
    expect(parseSha256Sums(`${sampleHash}  WorldPass.zip`, '')).toBeNull();
  });
});

describe('downloadAndStageMacUpdate', () => {
  const zipUrl =
    'https://github.com/akkolluru/mine-server/releases/download/v0.3.0/WorldPass-0.3.0-arm64-mac.zip';
  const checksumUrl =
    'https://github.com/akkolluru/mine-server/releases/download/v0.3.0/SHA256SUMS.txt';
  const zipName = 'WorldPass-0.3.0-arm64-mac.zip';

  it('downloads, verifies SHA-256, extracts with ditto, verifies codesign, and reports progress', async () => {
    const tmpRoot = await makeTempDir('worldpass-mac-test-');
    const payload = Buffer.from('fake-zip-archive-bytes-for-testing');
    const expectedHash = crypto.createHash('sha256').update(payload).digest('hex');

    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === checksumUrl) {
        return new Response(`${expectedHash}  ${zipName}\n`, { status: 200 });
      }
      if (url === zipUrl) {
        return new Response(payload, {
          status: 200,
          headers: { 'content-length': String(payload.byteLength) },
        });
      }
      return new Response('Not Found', { status: 404 });
    });

    const execFileMock = vi.fn<ExecFileImpl>().mockImplementation(async (file, args) => {
      if (file === 'ditto') {
        const extractDir = args[2];
        if (extractDir !== undefined) {
          await fs.promises.mkdir(path.join(extractDir, 'WorldPass.app', 'Contents'), {
            recursive: true,
          });
        }
      }
      return { stdout: '', stderr: '' };
    });

    const progressEvents: IpcUpdateProgress[] = [];

    const staged = await downloadAndStageMacUpdate({
      zipUrl,
      zipName,
      checksumUrl,
      tmpDir: tmpRoot,
      fetchImpl: fetchMock,
      execFileImpl: execFileMock,
      onProgress: (event) => progressEvents.push(event),
    });

    expect(staged.stagedAppPath.endsWith(path.join('extracted', 'WorldPass.app'))).toBe(true);
    expect(fs.existsSync(staged.stagedAppPath)).toBe(true);

    expect(execFileMock).toHaveBeenNthCalledWith(1, 'ditto', [
      '-xk',
      path.join(staged.stagingDir, zipName),
      path.join(staged.stagingDir, 'extracted'),
    ]);
    expect(execFileMock).toHaveBeenNthCalledWith(2, 'codesign', [
      '--verify',
      '--deep',
      '--strict',
      staged.stagedAppPath,
    ]);

    const stages = progressEvents.map((e) => e.stage);
    expect(stages[0]).toBe('downloading');
    expect(stages).toContain('verifying');
    expect(stages).toContain('extracting');
    expect(stages[stages.length - 1]).toBe('ready');
  });

  it('rejects disallowed URLs without making network requests', async () => {
    const fetchMock = vi.fn<typeof fetch>();

    await expect(
      downloadAndStageMacUpdate({
        zipUrl: 'https://evil.example.com/WorldPass.zip',
        zipName,
        checksumUrl,
        fetchImpl: fetchMock,
      }),
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof WorldPassError && err.code === 'UPDATE_INSTALL_FAILED',
    );

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('throws UPDATE_INSTALL_FAILED and cleans up staging dir on SHA-256 mismatch', async () => {
    const tmpRoot = await makeTempDir('worldpass-mac-mismatch-');
    const payload = Buffer.from('corrupted-zip-bytes');
    const wrongHash = '0'.repeat(64);

    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === checksumUrl) {
        return new Response(`${wrongHash}  ${zipName}\n`, { status: 200 });
      }
      return new Response(payload, {
        status: 200,
        headers: { 'content-length': String(payload.byteLength) },
      });
    });

    const execFileMock = vi.fn<ExecFileImpl>();

    await expect(
      downloadAndStageMacUpdate({
        zipUrl,
        zipName,
        checksumUrl,
        tmpDir: tmpRoot,
        fetchImpl: fetchMock,
        execFileImpl: execFileMock,
      }),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof WorldPassError &&
        err.code === 'UPDATE_INSTALL_FAILED' &&
        /SHA-256 mismatch/i.test(err.message),
    );

    expect(execFileMock).not.toHaveBeenCalled();
    const remaining = await fs.promises.readdir(tmpRoot);
    expect(remaining).toHaveLength(0);
  });

  it('cleans up staging dir when codesign verification fails', async () => {
    const tmpRoot = await makeTempDir('worldpass-mac-codesign-');
    const payload = Buffer.from('valid-zip-bytes');
    const expectedHash = crypto.createHash('sha256').update(payload).digest('hex');

    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === checksumUrl) {
        return new Response(`${expectedHash}  ${zipName}\n`, { status: 200 });
      }
      return new Response(payload, { status: 200 });
    });

    const execFileMock = vi.fn<ExecFileImpl>().mockImplementation(async (file, args) => {
      if (file === 'ditto') {
        const extractDir = args[2];
        if (extractDir !== undefined) {
          await fs.promises.mkdir(path.join(extractDir, 'WorldPass.app'), { recursive: true });
        }
        return { stdout: '', stderr: '' };
      }
      throw new Error('code object is not signed at all');
    });

    await expect(
      downloadAndStageMacUpdate({
        zipUrl,
        zipName,
        checksumUrl,
        tmpDir: tmpRoot,
        fetchImpl: fetchMock,
        execFileImpl: execFileMock,
      }),
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof WorldPassError && err.code === 'UPDATE_INSTALL_FAILED',
    );

    const remaining = await fs.promises.readdir(tmpRoot);
    expect(remaining).toHaveLength(0);
  });
});

describe('buildMacUpdateScript & spawnMacUpdateHelper', () => {
  it('safely shell-quotes paths containing spaces and single quotes', () => {
    expect(shellQuote("/Users/o'reilly/My Apps/WorldPass.app")).toBe(
      "'/Users/o'\\''reilly/My Apps/WorldPass.app'",
    );

    const script = buildMacUpdateScript({
      currentAppPath: "/Users/o'reilly/My Apps/WorldPass.app",
      stagedAppPath: '/tmp/worldpass-update-1/extracted/WorldPass.app',
      stagingDir: '/tmp/worldpass-update-1',
      pid: 4242,
    });

    expect(script).toContain('#!/bin/sh');
    expect(script).toContain('PID=4242');
    expect(script).toContain("TARGET_APP='/Users/o'\\''reilly/My Apps/WorldPass.app'");
    expect(script).toContain('while kill -0 "$PID" 2>/dev/null; do');
    expect(script).toContain('if ! mv "$STAGED_APP" "$TARGET_APP"; then');
    expect(script).toContain('mv "$BACKUP_APP" "$TARGET_APP" 2>/dev/null || true');
    expect(script).toContain('rm -rf "$BACKUP_APP" "$STAGING_DIR" || true');
    expect(script).toContain('rm -f "$0" || true');
    expect(script).toContain('open "$TARGET_APP"');
  });

  it('writes script file and spawns /bin/sh detached with unref()', async () => {
    const tmpRoot = await makeTempDir('worldpass-mac-helper-');
    const unrefMock = vi.fn();
    const spawnMock = vi.fn().mockReturnValue({ unref: unrefMock });

    const scriptPath = await spawnMacUpdateHelper({
      currentAppPath: '/Applications/WorldPass.app',
      stagedAppPath: '/tmp/staged/WorldPass.app',
      stagingDir: '/tmp/staged',
      pid: 9999,
      tmpDir: tmpRoot,
      spawnImpl: spawnMock,
    });

    expect(fs.existsSync(scriptPath)).toBe(true);
    expect(spawnMock).toHaveBeenCalledWith('/bin/sh', [scriptPath], {
      detached: true,
      stdio: 'ignore',
    });
    expect(unrefMock).toHaveBeenCalledTimes(1);
  });
});
