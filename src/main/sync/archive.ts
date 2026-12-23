/**
 * Cross-platform safe tar.gz snapshot archive engine for WorldPass.
 *
 * Uses portable POSIX tar archives and performs strict pre-extraction safety
 * validation (no absolute/drive paths, no zip-slip `..`, no symlinks/hardlinks/
 * devices/FIFOs, and no case-insensitive filename collisions) before touching disk.
 */

import { lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import * as tar from 'tar';
import { WorldPassError } from '../../shared/errors';
import { sha256File } from './drift';

const SNAPSHOT_JSON_FILES = [
  'whitelist.json',
  'ops.json',
  'banned-players.json',
  'banned-ips.json',
] as const;

const ALLOWED_ENTRY_TYPES = new Set(['File', 'Directory']);

const WINDOWS_DRIVE_PATTERN = /^[a-zA-Z]:/;

export interface SnapshotPaths {
  readonly levelName: string;
  readonly entries: string[];
}

export interface SnapshotArchiveInfo {
  readonly levelName: string;
  readonly entries: string[];
  readonly sha256: string;
  readonly sizeBytes: number;
}

export interface ExtractSnapshotOptions {
  readonly backupExisting?: boolean;
  readonly now?: () => Date;
}

export interface ExtractSnapshotResult {
  readonly backups: string[];
}

function isEnoent(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'ENOENT'
  );
}

function formatBackupTimestamp(date: Date): string {
  return date.toISOString().replace(/[:.]/g, '-');
}

function normalizeEntryPathForCollision(rawPath: string): string {
  let normalized = rawPath.replaceAll('\\', '/').replace(/\/+/g, '/');
  while (normalized.startsWith('./')) {
    normalized = normalized.slice(2);
  }
  while (normalized.endsWith('/')) {
    normalized = normalized.slice(0, -1);
  }
  return normalized;
}

export function validateEntryPath(rawPath: string): string {
  if (rawPath.includes('\0')) {
    throw new WorldPassError(
      'ARCHIVE_UNSAFE_ENTRY',
      `Archive contains null byte in entry path: "${rawPath}"`,
    );
  }

  if (rawPath.startsWith('/') || rawPath.startsWith('\\')) {
    throw new WorldPassError(
      'ARCHIVE_UNSAFE_ENTRY',
      `Archive contains absolute or root-relative path: "${rawPath}"`,
    );
  }

  if (WINDOWS_DRIVE_PATTERN.test(rawPath)) {
    throw new WorldPassError(
      'ARCHIVE_UNSAFE_ENTRY',
      `Archive contains Windows drive path: "${rawPath}"`,
    );
  }

  const posixPath = rawPath.replaceAll('\\', '/');
  if (posixPath.startsWith('/')) {
    throw new WorldPassError(
      'ARCHIVE_UNSAFE_ENTRY',
      `Archive contains root-relative path: "${rawPath}"`,
    );
  }

  const segments = posixPath.split('/');
  if (segments.includes('..')) {
    throw new WorldPassError(
      'ARCHIVE_UNSAFE_ENTRY',
      `Archive contains path traversal segment: "${rawPath}"`,
    );
  }

  const normalized = normalizeEntryPathForCollision(rawPath);
  if (normalized.startsWith('/')) {
    throw new WorldPassError(
      'ARCHIVE_UNSAFE_ENTRY',
      `Archive contains absolute normalized path: "${rawPath}"`,
    );
  }

  return normalized;
}

async function pathExistsAs(targetPath: string, kind: 'dir' | 'file'): Promise<boolean> {
  try {
    const info = await stat(targetPath);
    return kind === 'dir' ? info.isDirectory() : info.isFile();
  } catch (error) {
    if (isEnoent(error)) {
      return false;
    }
    throw error;
  }
}

export async function parseLevelName(serverDir: string): Promise<string> {
  const propertiesPath = path.join(serverDir, 'server.properties');
  let content: string;

  try {
    content = await readFile(propertiesPath, 'utf8');
  } catch (error) {
    if (isEnoent(error)) {
      return 'world';
    }
    throw error;
  }

  let levelName: string | undefined;

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith('#') || line.startsWith('!')) {
      continue;
    }

    const eqIndex = line.indexOf('=');
    if (eqIndex === -1) {
      continue;
    }

    const key = line.slice(0, eqIndex).trim();
    if (key !== 'level-name') {
      continue;
    }

    levelName = line.slice(eqIndex + 1).trim();
  }

  return levelName !== undefined && levelName.length > 0 ? levelName : 'world';
}

export async function collectSnapshotPaths(serverDir: string): Promise<SnapshotPaths> {
  const levelName = await parseLevelName(serverDir);
  if (
    levelName === '.' ||
    levelName === '..' ||
    levelName.includes('/') ||
    levelName.includes('\\') ||
    levelName.includes(':') ||
    levelName.includes('\0')
  ) {
    throw new WorldPassError(
      'ARCHIVE_UNSAFE_ENTRY',
      `Invalid level-name "${levelName}" in server.properties`,
    );
  }

  const entries: string[] = [];

  const candidateDirs = [levelName, `${levelName}_nether`, `${levelName}_the_end`];
  for (const dirName of candidateDirs) {
    if (await pathExistsAs(path.join(serverDir, dirName), 'dir')) {
      entries.push(dirName);
    }
  }

  for (const filename of SNAPSHOT_JSON_FILES) {
    if (await pathExistsAs(path.join(serverDir, filename), 'file')) {
      entries.push(filename);
    }
  }

  return { levelName, entries };
}

export async function createSnapshotArchive(
  serverDir: string,
  outPath: string,
): Promise<SnapshotArchiveInfo> {
  const { levelName, entries } = await collectSnapshotPaths(serverDir);
  if (entries.length === 0) {
    throw new WorldPassError(
      'VALIDATION_ERROR',
      `No snapshotable world directories or JSON files found in: ${serverDir}`,
    );
  }

  await mkdir(path.dirname(outPath), { recursive: true });

  await tar.create(
    {
      gzip: true,
      portable: true,
      cwd: serverDir,
      file: outPath,
    },
    entries,
  );

  const [sha256, archiveStat] = await Promise.all([sha256File(outPath), stat(outPath)]);

  return {
    levelName,
    entries,
    sha256,
    sizeBytes: archiveStat.size,
  };
}

export async function validateArchiveSafety(archivePath: string): Promise<void> {
  const seenPaths = new Map<string, { originalPath: string; isDir: boolean }>();
  let unsafeError: WorldPassError | null = null;

  await tar.list({
    file: archivePath,
    onReadEntry(entry) {
      if (unsafeError !== null) {
        return;
      }

      if (!ALLOWED_ENTRY_TYPES.has(entry.type)) {
        unsafeError = new WorldPassError(
          'ARCHIVE_UNSAFE_ENTRY',
          `Archive contains disallowed entry type "${entry.type}": "${entry.path}"`,
        );
        return;
      }

      let normalized: string;
      try {
        normalized = validateEntryPath(entry.path);
      } catch (error) {
        if (error instanceof WorldPassError) {
          unsafeError = error;
          return;
        }
        throw error;
      }

      if (normalized.length === 0 || normalized === '.') {
        return;
      }

      const isDir = entry.type === 'Directory';
      const parts = normalized.split('/');

      // Validate every ancestor directory prefix against case-insensitive & file-vs-dir collisions.
      for (let i = 1; i < parts.length; i += 1) {
        const prefix = parts.slice(0, i).join('/');
        const prefixLower = prefix.toLowerCase();
        const existingPrefix = seenPaths.get(prefixLower);

        if (existingPrefix !== undefined) {
          if (existingPrefix.originalPath !== prefix || !existingPrefix.isDir) {
            unsafeError = new WorldPassError(
              'ARCHIVE_UNSAFE_ENTRY',
              `Archive contains directory-prefix collision: "${existingPrefix.originalPath}" vs "${prefix}"`,
            );
            return;
          }
        } else {
          seenPaths.set(prefixLower, { originalPath: prefix, isDir: true });
        }
      }

      const lowerKey = normalized.toLowerCase();
      const existing = seenPaths.get(lowerKey);
      if (existing !== undefined) {
        const isMatchingExplicitDir =
          isDir && existing.isDir && existing.originalPath === normalized;
        if (!isMatchingExplicitDir) {
          unsafeError = new WorldPassError(
            'ARCHIVE_UNSAFE_ENTRY',
            `Archive contains path or case-insensitive collision: "${existing.originalPath}" vs "${normalized}"`,
          );
          return;
        }
      }

      seenPaths.set(lowerKey, { originalPath: normalized, isDir });
    },
  });

  if (unsafeError !== null) {
    throw unsafeError;
  }
}

export async function extractSnapshotArchive(
  archivePath: string,
  targetServerDir: string,
  options: ExtractSnapshotOptions = {},
): Promise<ExtractSnapshotResult> {
  await validateArchiveSafety(archivePath);

  const resolvedTargetDir = path.resolve(targetServerDir);
  await mkdir(resolvedTargetDir, { recursive: true });

  const stagingDir = await mkdtemp(path.join(path.dirname(resolvedTargetDir), '.worldpass-stage-'));
  const backupExisting = options.backupExisting ?? true;
  const now = options.now ?? (() => new Date());
  const timestamp = formatBackupTimestamp(now());
  const backups: string[] = [];
  const swapped: Array<{ destPath: string; backupPath?: string }> = [];

  try {
    await tar.extract({
      file: archivePath,
      cwd: stagingDir,
      preserveOwner: false,
    });

    const stagedEntries = (await readdir(stagingDir)).sort();
    try {
      for (const name of stagedEntries) {
        const stagedPath = path.join(stagingDir, name);
        const targetPath = path.join(resolvedTargetDir, name);

        let targetExists = false;
        try {
          await lstat(targetPath);
          targetExists = true;
        } catch (error) {
          if (!isEnoent(error)) {
            throw error;
          }
        }

        let backupPath: string | undefined;
        if (targetExists) {
          if (backupExisting) {
            const candidateBackupPath = `${targetPath}.bak-${timestamp}`;
            await rename(targetPath, candidateBackupPath);
            backupPath = candidateBackupPath;
            backups.push(backupPath);
          } else {
            await rm(targetPath, { recursive: true, force: true });
          }
        }

        try {
          await rename(stagedPath, targetPath);
        } catch (renameError) {
          if (backupPath !== undefined) {
            try {
              await rename(backupPath, targetPath);
            } catch {
              // Best-effort restore of the failed entry's backup before rolling back prior entries.
            }
          }
          throw renameError;
        }

        swapped.push(
          backupPath !== undefined
            ? { destPath: targetPath, backupPath }
            : { destPath: targetPath },
        );
      }
    } catch (swapError) {
      for (let i = swapped.length - 1; i >= 0; i -= 1) {
        const entry = swapped[i];
        if (entry === undefined) {
          continue;
        }
        try {
          await rm(entry.destPath, { recursive: true, force: true });
          if (entry.backupPath !== undefined) {
            await rename(entry.backupPath, entry.destPath);
          }
        } catch {
          // Best-effort rollback of remaining swapped entries.
        }
      }
      throw swapError;
    }

    return { backups };
  } finally {
    await rm(stagingDir, { recursive: true, force: true });
  }
}
