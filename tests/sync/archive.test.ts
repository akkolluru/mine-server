import { lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';

const fsHooks: {
  onRename?: ((oldPath: string, newPath: string) => void) | undefined;
  onRm?: ((targetPath: string) => void) | undefined;
} = {};

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    rename: async (
      oldPath: Parameters<typeof actual.rename>[0],
      newPath: Parameters<typeof actual.rename>[1],
    ) => {
      fsHooks.onRename?.(String(oldPath), String(newPath));
      return actual.rename(oldPath, newPath);
    },
    rm: async (
      targetPath: Parameters<typeof actual.rm>[0],
      options?: Parameters<typeof actual.rm>[1],
    ) => {
      fsHooks.onRm?.(String(targetPath));
      return actual.rm(targetPath, options);
    },
  };
});

import { isWorldPassError } from '../../src/shared/errors';
import {
  collectSnapshotPaths,
  createSnapshotArchive,
  extractSnapshotArchive,
  parseLevelName,
  validateArchiveSafety,
  validateEntryPath,
  validateLevelName,
} from '../../src/main/sync/archive';

const tempDirs: string[] = [];

async function makeTempDir(prefix = 'worldpass-archive-test-'): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeOctal(header: Buffer, offset: number, length: number, value: number): void {
  const str = value.toString(8).padStart(length - 1, '0') + '\0';
  header.write(str, offset, length, 'ascii');
}

type SyntheticEntryType =
  'File' | 'Directory' | 'SymbolicLink' | 'Link' | 'FIFO' | 'ContiguousFile';

function buildTarHeader(entry: {
  path: string;
  type: SyntheticEntryType;
  size: number;
  linkpath?: string;
}): Buffer {
  const header = Buffer.alloc(512, 0);
  header.write(entry.path, 0, Math.min(100, Buffer.byteLength(entry.path, 'utf8')), 'utf8');
  writeOctal(header, 100, 8, 0o644);
  writeOctal(header, 108, 8, 0);
  writeOctal(header, 116, 8, 0);
  writeOctal(header, 124, 12, entry.size);
  writeOctal(header, 136, 12, 0);
  header.fill(0x20, 148, 156); // checksum placeholder spaces

  const typeFlag =
    entry.type === 'Directory'
      ? '5'
      : entry.type === 'SymbolicLink'
        ? '2'
        : entry.type === 'Link'
          ? '1'
          : entry.type === 'FIFO'
            ? '6'
            : entry.type === 'ContiguousFile'
              ? '7'
              : '0';
  header.write(typeFlag, 156, 1, 'ascii');

  if (entry.linkpath !== undefined) {
    header.write(
      entry.linkpath,
      157,
      Math.min(100, Buffer.byteLength(entry.linkpath, 'utf8')),
      'utf8',
    );
  }

  header.write('ustar\0', 257, 6, 'ascii');
  header.write('00', 263, 2, 'ascii');

  let checksum = 0;
  for (let i = 0; i < 512; i += 1) {
    checksum += header[i] ?? 0;
  }
  const chksumStr = checksum.toString(8).padStart(6, '0') + '\0 ';
  header.write(chksumStr, 148, 8, 'ascii');

  return header;
}

async function writeSyntheticTarGz(
  outPath: string,
  entries: Array<{
    path: string;
    type?: SyntheticEntryType;
    body?: string;
    linkpath?: string;
  }>,
): Promise<void> {
  const chunks: Buffer[] = [];

  for (const entry of entries) {
    const type = entry.type ?? 'File';
    const bodyBuf = type === 'File' ? Buffer.from(entry.body ?? 'data', 'utf8') : Buffer.alloc(0);
    chunks.push(
      buildTarHeader({
        path: entry.path,
        type,
        size: bodyBuf.byteLength,
        ...(entry.linkpath !== undefined ? { linkpath: entry.linkpath } : {}),
      }),
    );
    if (bodyBuf.byteLength > 0) {
      chunks.push(bodyBuf);
      const remainder = bodyBuf.byteLength % 512;
      if (remainder !== 0) {
        chunks.push(Buffer.alloc(512 - remainder, 0));
      }
    }
  }

  // Two 512-byte zero blocks terminate a tar archive.
  chunks.push(Buffer.alloc(1024, 0));
  await writeFile(outPath, gzipSync(Buffer.concat(chunks)));
}

async function buildMockServerDir(root: string, levelName = 'my_world'): Promise<void> {
  await mkdir(path.join(root, levelName, 'region'), { recursive: true });
  await mkdir(path.join(root, `${levelName}_nether`), { recursive: true });
  await mkdir(path.join(root, `${levelName}_the_end`), { recursive: true });
  await mkdir(path.join(root, 'mods'), { recursive: true });
  await mkdir(path.join(root, 'logs'), { recursive: true });
  await mkdir(path.join(root, 'cache'), { recursive: true });
  await mkdir(path.join(root, 'libraries'), { recursive: true });
  await mkdir(path.join(root, 'crash-reports'), { recursive: true });

  await writeFile(
    path.join(root, 'server.properties'),
    `server-port=25565\nlevel-name=${levelName}\n`,
  );
  await writeFile(path.join(root, levelName, 'level.dat'), 'cloud-level-data');
  await writeFile(path.join(root, levelName, 'region', 'r.0.0.mca'), 'chunk-data');
  await writeFile(path.join(root, `${levelName}_nether`, 'level.dat'), 'nether');
  await writeFile(path.join(root, `${levelName}_the_end`, 'level.dat'), 'end');
  await writeFile(path.join(root, 'whitelist.json'), '[]');
  await writeFile(path.join(root, 'ops.json'), '[]');
  await writeFile(path.join(root, 'banned-players.json'), '[]');
  await writeFile(path.join(root, 'banned-ips.json'), '[]');

  await writeFile(path.join(root, 'server.jar'), 'excluded-jar');
  await writeFile(path.join(root, 'mods', 'excluded.jar'), 'excluded-mod');
  await writeFile(path.join(root, 'logs', 'latest.log'), 'excluded-log');
  await writeFile(path.join(root, 'cache', 'temp.bin'), 'excluded-cache');
  await writeFile(path.join(root, 'libraries', 'lib.jar'), 'excluded-lib');
  await writeFile(path.join(root, 'crash-reports', 'crash.txt'), 'excluded-crash');
}

afterEach(async () => {
  fsHooks.onRename = undefined;
  fsHooks.onRm = undefined;
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('archive engine', () => {
  it('parses level-name with defaults, trimming, CRLF, and comments', async () => {
    const dir = await makeTempDir();
    expect(await parseLevelName(dir)).toBe('world');

    await writeFile(
      path.join(dir, 'server.properties'),
      '# level-name=ignored\r\nlevel-name=   \r\n',
    );
    expect(await parseLevelName(dir)).toBe('world');

    await writeFile(
      path.join(dir, 'server.properties'),
      '! comment\r\nserver-port=25565\r\nlevel-name =  realm_42  \r\n',
    );
    expect(await parseLevelName(dir)).toBe('realm_42');
  });

  it('collects only allowed world folders and JSON files', async () => {
    const serverDir = await makeTempDir();
    await buildMockServerDir(serverDir, 'smp');

    const collected = await collectSnapshotPaths(serverDir);
    expect(collected).toEqual({
      levelName: 'smp',
      entries: [
        'smp',
        'smp_nether',
        'smp_the_end',
        'whitelist.json',
        'ops.json',
        'banned-players.json',
        'banned-ips.json',
      ],
    });
  });

  it('round-trips snapshot archive and backs up existing local world before extract', async () => {
    const sourceDir = await makeTempDir();
    const targetDir = await makeTempDir();
    const archiveDir = await makeTempDir();
    const archivePath = path.join(archiveDir, 'snap.tar.gz');

    await buildMockServerDir(sourceDir, 'smp');
    const info = await createSnapshotArchive(sourceDir, archivePath);
    expect(info.levelName).toBe('smp');
    expect(info.sizeBytes).toBeGreaterThan(0);
    expect(info.sha256).toMatch(/^[a-f0-9]{64}$/);

    // Seed existing local world & file to verify .bak-<timestamp> recovery
    await mkdir(path.join(targetDir, 'smp'), { recursive: true });
    await writeFile(path.join(targetDir, 'smp', 'level.dat'), 'local-progress');
    await writeFile(path.join(targetDir, 'whitelist.json'), '[{"name":"local"}]');

    const fixedNow = () => new Date('2026-12-23T04:15:30.123Z');
    const result = await extractSnapshotArchive(archivePath, targetDir, { now: fixedNow });

    const expectedStamp = '2026-12-23T04-15-30-123Z';
    expect(result.backups).toContain(path.join(targetDir, `smp.bak-${expectedStamp}`));
    expect(result.backups).toContain(path.join(targetDir, `whitelist.json.bak-${expectedStamp}`));

    expect(await readFile(path.join(targetDir, 'smp', 'level.dat'), 'utf8')).toBe(
      'cloud-level-data',
    );
    expect(
      await readFile(path.join(targetDir, `smp.bak-${expectedStamp}`, 'level.dat'), 'utf8'),
    ).toBe('local-progress');
    expect(await readFile(path.join(targetDir, 'whitelist.json'), 'utf8')).toBe('[]');
    expect(
      await readFile(path.join(targetDir, `whitelist.json.bak-${expectedStamp}`), 'utf8'),
    ).toBe('[{"name":"local"}]');
  });

  it('rejects absolute POSIX path, Windows drive path, zip-slip, symlinks, hardlinks, and case collisions', async () => {
    const dir = await makeTempDir();

    const cases: Array<{
      name: string;
      entries: Parameters<typeof writeSyntheticTarGz>[1];
    }> = [
      {
        name: 'absolute POSIX path',
        entries: [{ path: '/etc/passwd', body: 'x' }],
      },
      {
        name: 'Windows drive path',
        entries: [{ path: 'C:/Windows/win.ini', body: 'x' }],
      },
      {
        name: 'Windows backslash traversal',
        entries: [{ path: 'world\\..\\..\\evil.txt', body: 'x' }],
      },
      {
        name: 'POSIX zip-slip traversal',
        entries: [{ path: '../escape.txt', body: 'x' }],
      },
      {
        name: 'symlink entry',
        entries: [{ path: 'world/link', type: 'SymbolicLink', linkpath: '/etc/passwd' }],
      },
      {
        name: 'hardlink entry',
        entries: [{ path: 'world/hard', type: 'Link', linkpath: 'world/level.dat' }],
      },
      {
        name: 'case-insensitive filename collision',
        entries: [
          { path: 'World/Foo.dat', body: 'a' },
          { path: 'world/foo.dat', body: 'b' },
        ],
      },
    ];

    for (const [index, testCase] of cases.entries()) {
      const archivePath = path.join(dir, `unsafe-${index}.tar.gz`);
      await writeSyntheticTarGz(archivePath, testCase.entries);
      await expect(validateArchiveSafety(archivePath), testCase.name).rejects.toSatisfy(
        (error: unknown) => isWorldPassError(error) && error.code === 'ARCHIVE_UNSAFE_ENTRY',
      );
    }
  });

  it('uses last-wins semantics for duplicate level-name and rejects colons in collectSnapshotPaths', async () => {
    const dir = await makeTempDir();

    await writeFile(
      path.join(dir, 'server.properties'),
      'level-name=first_world\nlevel-name=second_world\n# level-name=commented_out\n',
    );
    expect(await parseLevelName(dir)).toBe('second_world');

    await writeFile(
      path.join(dir, 'server.properties'),
      'level-name=first_world\nlevel-name=   \n',
    );
    expect(await parseLevelName(dir)).toBe('world');

    await writeFile(path.join(dir, 'server.properties'), 'level-name=bad:world\n');
    await expect(collectSnapshotPaths(dir)).rejects.toSatisfy(
      (error: unknown) => isWorldPassError(error) && error.code === 'ARCHIVE_UNSAFE_ENTRY',
    );
  });

  it('rejects null bytes and Windows root-relative paths in validateEntryPath', () => {
    for (const badPath of ['world/a\0b.dat', '\\Windows\\evil.dll', '\\\\server\\share\\x']) {
      expect(() => validateEntryPath(badPath), badPath).toThrowError();
      try {
        validateEntryPath(badPath);
      } catch (error) {
        expect(isWorldPassError(error) && error.code === 'ARCHIVE_UNSAFE_ENTRY').toBe(true);
      }
    }
  });

  it('rejects Windows root-relative paths, non-allowlisted types, and prefix/file-vs-dir collisions', async () => {
    const dir = await makeTempDir();

    const cases: Array<{
      name: string;
      entries: Parameters<typeof writeSyntheticTarGz>[1];
    }> = [
      {
        name: 'single-leading-backslash Windows root-relative path',
        entries: [{ path: '\\Windows\\evil.dll', body: 'x' }],
      },
      {
        name: 'FIFO non-allowlisted entry type',
        entries: [{ path: 'world/pipe', type: 'FIFO' }],
      },
      {
        name: 'ContiguousFile non-allowlisted entry type',
        entries: [{ path: 'world/contig.dat', type: 'ContiguousFile' }],
      },
      {
        name: 'directory-prefix case-insensitive collision without explicit directory entries',
        entries: [
          { path: 'World/a.dat', body: 'a' },
          { path: 'world/b.dat', body: 'b' },
        ],
      },
      {
        name: 'file-vs-directory case collision',
        entries: [
          { path: 'world/sub', body: 'file-data' },
          { path: 'World/sub/a.dat', body: 'nested-data' },
        ],
      },
    ];

    for (const [index, testCase] of cases.entries()) {
      const archivePath = path.join(dir, `unsafe-extra-${index}.tar.gz`);
      await writeSyntheticTarGz(archivePath, testCase.entries);
      await expect(validateArchiveSafety(archivePath), testCase.name).rejects.toSatisfy(
        (error: unknown) => isWorldPassError(error) && error.code === 'ARCHIVE_UNSAFE_ENTRY',
      );
    }
  });

  it('allows legitimate archives with explicit directory entries matching nested file casing', async () => {
    const dir = await makeTempDir();
    const archivePath = path.join(dir, 'legit.tar.gz');

    await writeSyntheticTarGz(archivePath, [
      { path: 'world/', type: 'Directory' },
      { path: 'world/region/', type: 'Directory' },
      { path: 'world/level.dat', body: 'level-bytes' },
      { path: 'world/region/r.0.0.mca', body: 'chunk-bytes' },
    ]);

    await expect(validateArchiveSafety(archivePath)).resolves.toBeUndefined();
  });

  it('rolls back already-swapped entries from their backups on mid-swap failure', async () => {
    const dir = await makeTempDir();
    const targetDir = await makeTempDir();
    const archivePath = path.join(dir, 'two-entries.tar.gz');

    await writeSyntheticTarGz(archivePath, [
      { path: 'ops.json', body: '[{"name":"new-op"}]' },
      { path: 'whitelist.json', body: '[{"name":"new-wl"}]' },
    ]);

    await writeFile(path.join(targetDir, 'ops.json'), '[{"name":"old-op"}]');
    await writeFile(path.join(targetDir, 'whitelist.json'), '[{"name":"old-wl"}]');

    const fixedNow = () => new Date('2026-12-23T05:00:00.000Z');
    const stamp = '2026-12-23T05-00-00-000Z';

    // Simulate an OS error (e.g., EBUSY) when swapping the second entry (whitelist.json).
    let injectedFailure = false;
    fsHooks.onRename = (oldPath, newPath) => {
      if (
        !injectedFailure &&
        oldPath.includes('.worldpass-stage-') &&
        path.basename(newPath) === 'whitelist.json'
      ) {
        injectedFailure = true;
        const err = new Error('EBUSY: simulated mid-swap failure') as NodeJS.ErrnoException;
        err.code = 'EBUSY';
        throw err;
      }
    };

    await expect(extractSnapshotArchive(archivePath, targetDir, { now: fixedNow })).rejects.toThrow(
      /EBUSY/,
    );

    // ops.json must be rolled back to its original pre-extract content and its backup removed.
    expect(await readFile(path.join(targetDir, 'ops.json'), 'utf8')).toBe('[{"name":"old-op"}]');
    expect(await readFile(path.join(targetDir, 'whitelist.json'), 'utf8')).toBe(
      '[{"name":"old-wl"}]',
    );
    await expect(lstat(path.join(targetDir, `ops.json.bak-${stamp}`))).rejects.toThrow();
  });

  it('avoids backup filename collisions on same-millisecond restores when backupExisting is true', async () => {
    const dir = await makeTempDir();
    const targetDir = await makeTempDir();
    const archivePath = path.join(dir, 'same-ms.tar.gz');

    await writeSyntheticTarGz(archivePath, [{ path: 'whitelist.json', body: '["v3"]' }]);
    await writeFile(path.join(targetDir, 'whitelist.json'), '["v2"]');

    const fixedNow = () => new Date('2026-12-23T05:00:00.000Z');
    const stamp = '2026-12-23T05-00-00-000Z';
    const existingBackup = path.join(targetDir, `whitelist.json.bak-${stamp}`);
    await writeFile(existingBackup, '["v1"]');

    const result = await extractSnapshotArchive(archivePath, targetDir, {
      now: fixedNow,
      backupExisting: true,
    });

    expect(result.backups).toHaveLength(1);
    const secondBackup = result.backups[0]!;
    expect(path.basename(secondBackup)).toMatch(
      /^whitelist\.json\.bak-2026-12-23T05-00-00-000Z-[0-9a-f]{8}$/,
    );
    expect(await readFile(existingBackup, 'utf8')).toBe('["v1"]');
    expect(await readFile(secondBackup, 'utf8')).toBe('["v2"]');
    expect(await readFile(path.join(targetDir, 'whitelist.json'), 'utf8')).toBe('["v3"]');
  });

  it('sweeps stale .worldpass-stage-* dirs and ignores post-commit temp cleanup failures when backupExisting is false', async () => {
    const dir = await makeTempDir();
    const targetDir = await makeTempDir();
    const archivePath = path.join(dir, 'sweep.tar.gz');

    await writeSyntheticTarGz(archivePath, [{ path: 'whitelist.json', body: '["new"]' }]);
    await writeFile(path.join(targetDir, 'whitelist.json'), '["old"]');

    const staleStage = path.join(targetDir, '.worldpass-stage-stale123');
    await mkdir(staleStage, { recursive: true });
    await writeFile(path.join(staleStage, 'orphan.dat'), 'stale');

    fsHooks.onRm = (targetPath) => {
      if (path.basename(targetPath).startsWith('whitelist.json.bak-')) {
        const err = new Error('EBUSY: simulated post-commit cleanup lock') as NodeJS.ErrnoException;
        err.code = 'EBUSY';
        throw err;
      }
    };

    const result = await extractSnapshotArchive(archivePath, targetDir, { backupExisting: false });
    expect(result.backups).toEqual([]);
    expect(await readFile(path.join(targetDir, 'whitelist.json'), 'utf8')).toBe('["new"]');

    const remaining = await readdir(targetDir);
    expect(remaining.some((name) => name.startsWith('.worldpass-stage-'))).toBe(false);
  });

  it('rejects empty archives, non-directory dot entries, and newly disallowed script/executable extensions', async () => {
    const dir = await makeTempDir();

    const emptyArchive = path.join(dir, 'empty.tar.gz');
    await writeSyntheticTarGz(emptyArchive, []);
    await expect(validateArchiveSafety(emptyArchive)).rejects.toSatisfy(
      (error: unknown) => isWorldPassError(error) && error.code === 'ARCHIVE_UNSAFE_ENTRY',
    );

    const onlyDotDir = path.join(dir, 'only-dot.tar.gz');
    await writeSyntheticTarGz(onlyDotDir, [{ path: '.', type: 'Directory' }]);
    await expect(validateArchiveSafety(onlyDotDir)).rejects.toSatisfy(
      (error: unknown) => isWorldPassError(error) && error.code === 'ARCHIVE_UNSAFE_ENTRY',
    );

    const dotFile = path.join(dir, 'dot-file.tar.gz');
    await writeSyntheticTarGz(dotFile, [{ path: '.', type: 'File', body: 'x' }]);
    await expect(validateArchiveSafety(dotFile)).rejects.toSatisfy(
      (error: unknown) => isWorldPassError(error) && error.code === 'ARCHIVE_UNSAFE_ENTRY',
    );

    const disallowedExts = [
      '.py',
      '.js',
      '.mjs',
      '.cjs',
      '.vbs',
      '.command',
      '.msi',
      '.lnk',
      '.scr',
      '.com',
      '.class',
    ];
    for (const [idx, ext] of disallowedExts.entries()) {
      const extArchive = path.join(dir, `ext-${idx}.tar.gz`);
      await writeSyntheticTarGz(extArchive, [{ path: `world/payload${ext}`, body: 'x' }]);
      await expect(validateArchiveSafety(extArchive), ext).rejects.toSatisfy(
        (error: unknown) => isWorldPassError(error) && error.code === 'ARCHIVE_UNSAFE_ENTRY',
      );
    }
  });

  it('does not modify target directory when archive validation fails', async () => {
    const dir = await makeTempDir();
    const targetDir = await makeTempDir();
    const markerPath = path.join(targetDir, 'keep.txt');
    await writeFile(markerPath, 'untouched');

    const badArchive = path.join(dir, 'bad.tar.gz');
    await writeSyntheticTarGz(badArchive, [{ path: '../escape.txt', body: 'boom' }]);

    await expect(extractSnapshotArchive(badArchive, targetDir)).rejects.toSatisfy(
      (error: unknown) => isWorldPassError(error) && error.code === 'ARCHIVE_UNSAFE_ENTRY',
    );
    expect(await readFile(markerPath, 'utf8')).toBe('untouched');
  });

  it('blocks R2-to-RCE arbitrary file overwrite (server.jar, mods, plugins, server.properties, eula.txt)', async () => {
    const dir = await makeTempDir();
    const targetDir = await makeTempDir();
    await writeFile(path.join(targetDir, 'server.properties'), 'level-name=world\n');

    const rceCases: Array<{ name: string; entries: Parameters<typeof writeSyntheticTarGz>[1] }> = [
      { name: 'top-level server.jar', entries: [{ path: 'server.jar', body: 'pwned' }] },
      {
        name: 'top-level server.properties',
        entries: [{ path: 'server.properties', body: 'pwned' }],
      },
      { name: 'top-level eula.txt', entries: [{ path: 'eula.txt', body: 'eula=true' }] },
      { name: 'top-level start.sh', entries: [{ path: 'start.sh', body: '#!/bin/sh' }] },
      { name: 'mods/evil.jar', entries: [{ path: 'mods/evil.jar', body: 'evil-mod' }] },
      { name: 'plugins/evil.jar', entries: [{ path: 'plugins/evil.jar', body: 'evil-plugin' }] },
      { name: 'config/evil.toml', entries: [{ path: 'config/evil.toml', body: 'x=1' }] },
      { name: '.git/config', entries: [{ path: '.git/config', body: 'x' }] },
      { name: 'executable inside world/', entries: [{ path: 'world/payload.jar', body: 'x' }] },
      {
        name: 'unexpected world dir name',
        entries: [{ path: 'other_world/level.dat', body: 'x' }],
      },
    ];

    for (const [index, testCase] of rceCases.entries()) {
      const archivePath = path.join(dir, `rce-${index}.tar.gz`);
      await writeSyntheticTarGz(archivePath, testCase.entries);
      await expect(extractSnapshotArchive(archivePath, targetDir), testCase.name).rejects.toSatisfy(
        (error: unknown) => isWorldPassError(error) && error.code === 'ARCHIVE_UNSAFE_ENTRY',
      );
    }
  });

  it('enforces decompression bomb limits (maxEntries, maxEntrySizeBytes, maxTotalSizeBytes)', async () => {
    const dir = await makeTempDir();
    const targetDir = await makeTempDir();
    const archivePath = path.join(dir, 'bomb.tar.gz');

    await writeSyntheticTarGz(archivePath, [
      { path: 'world/a.dat', body: '1234567890' },
      { path: 'world/b.dat', body: '1234567890' },
      { path: 'world/c.dat', body: '1234567890' },
    ]);

    await expect(validateArchiveSafety(archivePath, { maxEntries: 2 })).rejects.toSatisfy(
      (error: unknown) => isWorldPassError(error) && error.code === 'ARCHIVE_UNSAFE_ENTRY',
    );
    await expect(validateArchiveSafety(archivePath, { maxEntrySizeBytes: 5 })).rejects.toSatisfy(
      (error: unknown) => isWorldPassError(error) && error.code === 'ARCHIVE_UNSAFE_ENTRY',
    );
    await expect(validateArchiveSafety(archivePath, { maxTotalSizeBytes: 25 })).rejects.toSatisfy(
      (error: unknown) => isWorldPassError(error) && error.code === 'ARCHIVE_UNSAFE_ENTRY',
    );
    await expect(
      extractSnapshotArchive(archivePath, targetDir, { maxTotalSizeBytes: 25 }),
    ).rejects.toSatisfy(
      (error: unknown) => isWorldPassError(error) && error.code === 'ARCHIVE_UNSAFE_ENTRY',
    );
  });

  it('rejects Windows reserved names, trailing dots/spaces, control/illegal chars, and Unicode NFC/NFD collisions', async () => {
    const badPaths = [
      'world/CON',
      'world/nul.txt',
      'world/COM1/level.dat',
      'world/lpt9.dat',
      'world/trailing.',
      'world/trailing ',
      'world/ctrl\x07.dat',
      'world/bad<name>.dat',
      'world/bad:name.dat',
      'world/bad|name.dat',
      'world\\nested.dat',
    ];
    for (const badPath of badPaths) {
      expect(() => validateEntryPath(badPath), badPath).toThrowError();
    }

    const dir = await makeTempDir();
    const unicodeArchive = path.join(dir, 'unicode-collision.tar.gz');
    await writeSyntheticTarGz(unicodeArchive, [
      { path: 'world/caf\u00e9.dat', body: 'nfc' },
      { path: 'world/cafe\u0301.dat', body: 'nfd' },
    ]);
    await expect(validateArchiveSafety(unicodeArchive)).rejects.toSatisfy(
      (error: unknown) => isWorldPassError(error) && error.code === 'ARCHIVE_UNSAFE_ENTRY',
    );
  });

  it('cleans up temporary backups on success when backupExisting is false', async () => {
    const dir = await makeTempDir();
    const targetDir = await makeTempDir();
    const archivePath = path.join(dir, 'nobak.tar.gz');

    await writeSyntheticTarGz(archivePath, [{ path: 'whitelist.json', body: '["new"]' }]);
    await writeFile(path.join(targetDir, 'whitelist.json'), '["old"]');

    const result = await extractSnapshotArchive(archivePath, targetDir, { backupExisting: false });
    expect(result.backups).toEqual([]);
    expect(await readFile(path.join(targetDir, 'whitelist.json'), 'utf8')).toBe('["new"]');
  });

  it('refuses to archive symlinks inside world directories in createSnapshotArchive', async () => {
    const serverDir = await makeTempDir();
    const externalDir = await makeTempDir();
    const archiveDir = await makeTempDir();

    await mkdir(path.join(serverDir, 'world'), { recursive: true });
    await writeFile(path.join(serverDir, 'server.properties'), 'level-name=world\n');
    await writeFile(path.join(serverDir, 'world', 'level.dat'), 'data');
    const secretFile = path.join(externalDir, 'secret.txt');
    await writeFile(secretFile, 'top-secret');
    await symlink(secretFile, path.join(serverDir, 'world', 'leak.dat'));

    await expect(
      createSnapshotArchive(serverDir, path.join(archiveDir, 'out.tar.gz')),
    ).rejects.toSatisfy(
      (error: unknown) => isWorldPassError(error) && error.code === 'ARCHIVE_UNSAFE_ENTRY',
    );
  });

  it('tightens validateLevelName and rejects symlink, non-regular, or oversized server.properties', async () => {
    for (const badLevel of [
      '',
      '.',
      '..',
      '.hidden',
      'world.',
      'world ',
      'a/b',
      'a\\b',
      'bad:name',
      'bad\x07name',
      'CON',
      'nul.txt',
      'mods',
      'plugins',
      'whitelist.json',
      'ops.json',
      'server.jar',
      'eula.txt',
      'server.properties',
      'world.bak-2026',
      'evil.sh',
      'evil.jar',
    ]) {
      expect(() => validateLevelName(badLevel), badLevel).toThrowError();
    }

    const dir = await makeTempDir();
    const external = await makeTempDir();
    const externalProps = path.join(external, 'external.properties');
    await writeFile(externalProps, 'level-name=world\n');

    // Symlink server.properties must be rejected by parseLevelName and extractSnapshotArchive.
    await symlink(externalProps, path.join(dir, 'server.properties'));
    await expect(parseLevelName(dir)).rejects.toSatisfy(
      (error: unknown) => isWorldPassError(error) && error.code === 'ARCHIVE_UNSAFE_ENTRY',
    );

    const archivePath = path.join(external, 'valid.tar.gz');
    await writeSyntheticTarGz(archivePath, [{ path: 'world/level.dat', body: 'ok' }]);
    await expect(extractSnapshotArchive(archivePath, dir)).rejects.toSatisfy(
      (error: unknown) => isWorldPassError(error) && error.code === 'ARCHIVE_UNSAFE_ENTRY',
    );

    // Non-regular (directory) server.properties must be rejected.
    await rm(path.join(dir, 'server.properties'), { force: true });
    await mkdir(path.join(dir, 'server.properties'));
    await expect(parseLevelName(dir)).rejects.toSatisfy(
      (error: unknown) => isWorldPassError(error) && error.code === 'ARCHIVE_UNSAFE_ENTRY',
    );

    // Oversized (>256 KiB) server.properties must be rejected.
    await rm(path.join(dir, 'server.properties'), { recursive: true, force: true });
    await writeFile(path.join(dir, 'server.properties'), 'a'.repeat(256 * 1024 + 1));
    await expect(parseLevelName(dir)).rejects.toSatisfy(
      (error: unknown) => isWorldPassError(error) && error.code === 'ARCHIVE_UNSAFE_ENTRY',
    );
  });

  it('blocks top-level directory clobbering even when server.properties is absent', async () => {
    const dir = await makeTempDir();
    const emptyTargetDir = await makeTempDir();

    const badTopLevelDirs = [
      'server.jar/evil.dat',
      'eula.txt/evil.dat',
      'server.properties/evil.dat',
      'whitelist.json/evil.dat',
      'ops.json/evil.dat',
      'world.bak-2026-01-01/level.dat',
      'payload.sh/run.dat',
      'payload.jar/run.dat',
    ];

    for (const [index, entryPath] of badTopLevelDirs.entries()) {
      const archivePath = path.join(dir, `clobber-${index}.tar.gz`);
      await writeSyntheticTarGz(archivePath, [{ path: entryPath, body: 'x' }]);
      await expect(
        extractSnapshotArchive(archivePath, emptyTargetDir),
        entryPath,
      ).rejects.toSatisfy(
        (error: unknown) => isWorldPassError(error) && error.code === 'ARCHIVE_UNSAFE_ENTRY',
      );
    }
  });

  it('enforces strict: true on tar.list and tar.extract to reject corrupt archives', async () => {
    const dir = await makeTempDir();
    const targetDir = await makeTempDir();
    const corruptArchive = path.join(dir, 'corrupt.tar.gz');

    await writeFile(corruptArchive, Buffer.from('not-a-valid-gzip-or-tar-stream', 'utf8'));

    await expect(validateArchiveSafety(corruptArchive)).rejects.toThrow();
    await expect(extractSnapshotArchive(corruptArchive, targetDir)).rejects.toThrow();
  });
});
