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

const FORBIDDEN_ENTRY_TYPES = new Set([
  'SymbolicLink',
  'Link',
  'BlockDevice',
  'CharacterDevice',
  'FIFO',
]);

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

function validateEntryPath(rawPath: string): string {
  if (rawPath.startsWith('/')) {
    throw new WorldPassError(
      'ARCHIVE_UNSAFE_ENTRY',
      `Archive contains absolute POSIX path: "${rawPath}"`,
    );
  }

  if (WINDOWS_DRIVE_PATTERN.test(rawPath) || rawPath.startsWith('\\\\')) {
    throw new WorldPassError(
      'ARCHIVE_UNSAFE_ENTRY',
      `Archive contains Windows drive or UNC path: "${rawPath}"`,
    );
  }

  const posixPath = rawPath.replaceAll('\\', '/');
  const segments = posixPath.split('/');
  if (segments.includes('..')) {
    throw new WorldPassError(
      'ARCHIVE_UNSAFE_ENTRY',
      `Archive contains path traversal segment: "${rawPath}"`,
    );
  }

  return normalizeEntryPathForCollision(rawPath);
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

    const value = line.slice(eqIndex + 1).trim();
    return value.length > 0 ? value : 'world';
  }

  return 'world';
}

export async function collectSnapshotPaths(serverDir: string): Promise<SnapshotPaths> {
  const levelName = await parseLevelName(serverDir);
  if (
    levelName === '.' ||
    levelName === '..' ||
    levelName.includes('/') ||
    levelName.includes('\\')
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
  const seenLower = new Map<string, string>();
  let unsafeError: WorldPassError | null = null;

  await tar.list({
    file: archivePath,
    onReadEntry(entry) {
      if (unsafeError !== null) {
        return;
      }

      if (FORBIDDEN_ENTRY_TYPES.has(entry.type)) {
        unsafeError = new WorldPassError(
          'ARCHIVE_UNSAFE_ENTRY',
          `Archive contains forbidden entry type "${entry.type}": "${entry.path}"`,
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

      const lowerKey = normalized.toLowerCase();
      const existing = seenLower.get(lowerKey);
      if (existing !== undefined && existing !== normalized) {
        unsafeError = new WorldPassError(
          'ARCHIVE_UNSAFE_ENTRY',
          `Archive contains case-insensitive filename collision: "${existing}" vs "${normalized}"`,
        );
        return;
      }
      seenLower.set(lowerKey, normalized);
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

  try {
    await tar.extract({
      file: archivePath,
      cwd: stagingDir,
      preserveOwner: false,
    });

    const stagedEntries = await readdir(stagingDir);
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

      if (targetExists) {
        if (backupExisting) {
          const backupPath = `${targetPath}.bak-${timestamp}`;
          await rename(targetPath, backupPath);
          backups.push(backupPath);
        } else {
          await rm(targetPath, { recursive: true, force: true });
        }
      }

      await rename(stagedPath, targetPath);
    }

    return { backups };
  } finally {
    await rm(stagingDir, { recursive: true, force: true });
  }
}
