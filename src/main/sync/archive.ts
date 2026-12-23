/**
 * Cross-platform safe tar.gz snapshot archive engine for WorldPass.
 *
 * Uses portable POSIX tar archives and performs strict pre-extraction safety
 * validation (no absolute/drive paths, no zip-slip `..`, no symlinks/hardlinks/
 * devices/FIFOs, and no case-insensitive filename collisions) before touching disk.
 */

import { randomUUID } from 'node:crypto';
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
} from 'node:fs/promises';
import path from 'node:path';
import * as tar from 'tar';
import { isWorldPassError, WorldPassError } from '../../shared/errors';
import { sha256File } from './drift';

const SNAPSHOT_JSON_FILES = [
  'whitelist.json',
  'ops.json',
  'banned-players.json',
  'banned-ips.json',
] as const;

const SNAPSHOT_JSON_FILES_SET = new Set<string>(SNAPSHOT_JSON_FILES);
const DISALLOWED_TOP_LEVEL_NAMES_LOWER = new Set(['server.jar', 'eula.txt', 'server.properties']);
const MAX_SERVER_PROPERTIES_BYTES = 256 * 1024;

const DISALLOWED_TOP_LEVEL_DIRS = new Set([
  'mods',
  'plugins',
  'config',
  'libraries',
  'versions',
  'logs',
  'crash-reports',
  'scripts',
  'kubejs',
  'bin',
  '.git',
  'cache',
  'bundler',
]);

const DISALLOWED_EXECUTABLE_EXTENSIONS = [
  '.jar',
  '.exe',
  '.dll',
  '.so',
  '.dylib',
  '.sh',
  '.bat',
  '.cmd',
  '.ps1',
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
] as const;

const ALLOWED_ENTRY_TYPES = new Set(['File', 'Directory']);

const WINDOWS_DRIVE_PATTERN = /^[a-zA-Z]:/;
const WINDOWS_ILLEGAL_CHARS_PATTERN = /[<>:"|?*]/;
const WINDOWS_RESERVED_NAME_PATTERN = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;

function hasAsciiControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    if (value.charCodeAt(i) <= 0x1f) {
      return true;
    }
  }
  return false;
}

export const DEFAULT_MAX_ARCHIVE_ENTRIES = 50_000;
export const DEFAULT_MAX_ARCHIVE_ENTRY_BYTES = 2 * 1024 * 1024 * 1024;
export const DEFAULT_MAX_ARCHIVE_TOTAL_BYTES = 10 * 1024 * 1024 * 1024;

export interface ArchiveSafetyLimits {
  readonly maxEntries?: number;
  readonly maxEntrySizeBytes?: number;
  readonly maxTotalSizeBytes?: number;
}

export interface ValidateArchiveSafetyOptions extends ArchiveSafetyLimits {
  readonly allowedTopLevelDirs?: readonly string[];
}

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

export interface ExtractSnapshotOptions extends ArchiveSafetyLimits {
  readonly backupExisting?: boolean;
  readonly now?: () => Date;
  readonly levelName?: string;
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

function isTarFormatError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  const withCode = error as { tarCode?: unknown; code?: unknown };
  if (typeof withCode.tarCode === 'string' && withCode.tarCode.startsWith('TAR_')) {
    return true;
  }
  if (typeof withCode.code === 'string' && withCode.code.startsWith('TAR_')) {
    return true;
  }
  return error.message.startsWith('TAR_');
}

function formatBackupTimestamp(date: Date): string {
  return date.toISOString().replace(/[:.]/g, '-');
}

function normalizeEntryPathForCollision(rawPath: string): string {
  let normalized = rawPath.replace(/\/+/g, '/');
  while (normalized.startsWith('./')) {
    normalized = normalized.slice(2);
  }
  while (normalized.endsWith('/')) {
    normalized = normalized.slice(0, -1);
  }
  return normalized;
}

function toCollisionKey(normalizedPath: string): string {
  return normalizedPath.normalize('NFC').toLowerCase();
}

export function validateEntryPath(rawPath: string): string {
  if (rawPath.includes('\0') || hasAsciiControlChars(rawPath)) {
    throw new WorldPassError(
      'ARCHIVE_UNSAFE_ENTRY',
      `Archive contains control character in entry path: "${rawPath}"`,
    );
  }

  if (rawPath.includes('\\')) {
    throw new WorldPassError(
      'ARCHIVE_UNSAFE_ENTRY',
      `Archive contains literal backslash in entry path: "${rawPath}"`,
    );
  }

  if (rawPath.startsWith('/')) {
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

  const rawSegments = rawPath.split('/');
  if (rawSegments.includes('..')) {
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

  if (normalized.length === 0 || normalized === '.') {
    return normalized;
  }

  for (const segment of normalized.split('/')) {
    if (segment.length === 0 || segment === '.' || segment === '..') {
      throw new WorldPassError(
        'ARCHIVE_UNSAFE_ENTRY',
        `Archive contains invalid path segment "${segment}" in: "${rawPath}"`,
      );
    }

    if (segment.endsWith('.') || segment.endsWith(' ')) {
      throw new WorldPassError(
        'ARCHIVE_UNSAFE_ENTRY',
        `Archive contains trailing dot or space in path segment "${segment}": "${rawPath}"`,
      );
    }

    if (WINDOWS_ILLEGAL_CHARS_PATTERN.test(segment)) {
      throw new WorldPassError(
        'ARCHIVE_UNSAFE_ENTRY',
        `Archive contains illegal Windows filename character in "${segment}": "${rawPath}"`,
      );
    }

    if (WINDOWS_RESERVED_NAME_PATTERN.test(segment)) {
      throw new WorldPassError(
        'ARCHIVE_UNSAFE_ENTRY',
        `Archive contains Windows reserved device name "${segment}": "${rawPath}"`,
      );
    }
  }

  return normalized;
}

function validateTopLevelEntry(
  normalized: string,
  isDir: boolean,
  allowedTopLevelDirsSet: ReadonlySet<string> | null,
): void {
  const parts = normalized.split('/');
  const topLevel = parts[0];
  if (topLevel === undefined) {
    return;
  }

  const topLevelLower = topLevel.toLowerCase();
  if (parts.length === 1 && !isDir) {
    if (!SNAPSHOT_JSON_FILES_SET.has(topLevel)) {
      throw new WorldPassError(
        'ARCHIVE_UNSAFE_ENTRY',
        `Archive contains disallowed top-level file: "${normalized}"`,
      );
    }
    return;
  }

  if (
    DISALLOWED_TOP_LEVEL_DIRS.has(topLevelLower) ||
    SNAPSHOT_JSON_FILES_SET.has(topLevelLower) ||
    DISALLOWED_TOP_LEVEL_NAMES_LOWER.has(topLevelLower) ||
    topLevelLower.includes('.bak-') ||
    DISALLOWED_EXECUTABLE_EXTENSIONS.some((ext) => topLevelLower.endsWith(ext)) ||
    topLevelLower.startsWith('.worldpass-stage-') ||
    topLevel.startsWith('.')
  ) {
    throw new WorldPassError(
      'ARCHIVE_UNSAFE_ENTRY',
      `Archive contains disallowed top-level directory "${topLevel}": "${normalized}"`,
    );
  }

  if (allowedTopLevelDirsSet !== null && !allowedTopLevelDirsSet.has(topLevel)) {
    throw new WorldPassError(
      'ARCHIVE_UNSAFE_ENTRY',
      `Archive top-level directory "${topLevel}" is not in allowed world directories: "${normalized}"`,
    );
  }

  if (!isDir) {
    const fileLower = normalized.toLowerCase();
    for (const ext of DISALLOWED_EXECUTABLE_EXTENSIONS) {
      if (fileLower.endsWith(ext)) {
        throw new WorldPassError(
          'ARCHIVE_UNSAFE_ENTRY',
          `Archive contains disallowed executable/binary file: "${normalized}"`,
        );
      }
    }
  }
}

async function pathExistsAs(targetPath: string, kind: 'dir' | 'file'): Promise<boolean> {
  try {
    const info = await lstat(targetPath);
    if (info.isSymbolicLink()) {
      throw new WorldPassError(
        'ARCHIVE_UNSAFE_ENTRY',
        `Refusing to archive symbolic link: ${targetPath}`,
      );
    }
    return kind === 'dir' ? info.isDirectory() : info.isFile();
  } catch (error) {
    if (isEnoent(error)) {
      return false;
    }
    throw error;
  }
}

async function assertNoUnsafeLocalEntries(fullPath: string): Promise<void> {
  const info = await lstat(fullPath);
  if (info.isSymbolicLink()) {
    throw new WorldPassError(
      'ARCHIVE_UNSAFE_ENTRY',
      `Refusing to archive symbolic link: ${fullPath}`,
    );
  }
  if (!info.isFile() && !info.isDirectory()) {
    throw new WorldPassError(
      'ARCHIVE_UNSAFE_ENTRY',
      `Refusing to archive non-regular filesystem entry: ${fullPath}`,
    );
  }
  if (info.isDirectory()) {
    const children = await readdir(fullPath);
    for (const child of children) {
      await assertNoUnsafeLocalEntries(path.join(fullPath, child));
    }
  }
}

export function validateLevelName(levelName: string): string {
  const lower = levelName.toLowerCase();
  if (
    levelName.length === 0 ||
    levelName === '.' ||
    levelName === '..' ||
    levelName.startsWith('.') ||
    levelName.endsWith('.') ||
    levelName.endsWith(' ') ||
    levelName.includes('/') ||
    levelName.includes('\\') ||
    levelName.includes(':') ||
    levelName.includes('\0') ||
    hasAsciiControlChars(levelName) ||
    WINDOWS_ILLEGAL_CHARS_PATTERN.test(levelName) ||
    WINDOWS_RESERVED_NAME_PATTERN.test(levelName) ||
    DISALLOWED_TOP_LEVEL_DIRS.has(lower) ||
    SNAPSHOT_JSON_FILES_SET.has(lower) ||
    DISALLOWED_TOP_LEVEL_NAMES_LOWER.has(lower) ||
    lower.includes('.bak-') ||
    DISALLOWED_EXECUTABLE_EXTENSIONS.some((ext) => lower.endsWith(ext))
  ) {
    throw new WorldPassError(
      'ARCHIVE_UNSAFE_ENTRY',
      `Invalid level-name "${levelName}" in server.properties`,
    );
  }

  return levelName;
}

async function readSafeServerProperties(propertiesPath: string): Promise<string | null> {
  let info: Awaited<ReturnType<typeof lstat>>;
  try {
    info = await lstat(propertiesPath);
  } catch (error) {
    if (isEnoent(error)) {
      return null;
    }
    throw error;
  }

  if (info.isSymbolicLink()) {
    throw new WorldPassError(
      'ARCHIVE_UNSAFE_ENTRY',
      `Refusing to read symbolic link server.properties: ${propertiesPath}`,
    );
  }
  if (!info.isFile()) {
    throw new WorldPassError(
      'ARCHIVE_UNSAFE_ENTRY',
      `Refusing to read non-regular server.properties: ${propertiesPath}`,
    );
  }
  if (info.size > MAX_SERVER_PROPERTIES_BYTES) {
    throw new WorldPassError(
      'ARCHIVE_UNSAFE_ENTRY',
      `server.properties exceeds maximum allowed size (${MAX_SERVER_PROPERTIES_BYTES} bytes)`,
    );
  }

  const content = await readFile(propertiesPath, 'utf8');
  if (Buffer.byteLength(content, 'utf8') > MAX_SERVER_PROPERTIES_BYTES) {
    throw new WorldPassError(
      'ARCHIVE_UNSAFE_ENTRY',
      `server.properties exceeds maximum allowed size (${MAX_SERVER_PROPERTIES_BYTES} bytes)`,
    );
  }
  return content;
}

export async function parseLevelName(serverDir: string): Promise<string> {
  const propertiesPath = path.join(serverDir, 'server.properties');
  const content = await readSafeServerProperties(propertiesPath);
  if (content === null) {
    return 'world';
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
  const levelName = validateLevelName(await parseLevelName(serverDir));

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

  for (const entry of entries) {
    await assertNoUnsafeLocalEntries(path.join(serverDir, entry));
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

export async function validateArchiveSafety(
  archivePath: string,
  options: ValidateArchiveSafetyOptions = {},
): Promise<void> {
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_ARCHIVE_ENTRIES;
  const maxEntrySizeBytes = options.maxEntrySizeBytes ?? DEFAULT_MAX_ARCHIVE_ENTRY_BYTES;
  const maxTotalSizeBytes = options.maxTotalSizeBytes ?? DEFAULT_MAX_ARCHIVE_TOTAL_BYTES;
  const allowedTopLevelDirsSet =
    options.allowedTopLevelDirs !== undefined ? new Set(options.allowedTopLevelDirs) : null;

  const seenPaths = new Map<string, { originalPath: string; isDir: boolean }>();
  let entryCount = 0;
  let validEntryCount = 0;
  let totalBytes = 0;

  try {
    await tar.list({
      file: archivePath,
      strict: true,
      onReadEntry(entry) {
        entryCount += 1;
        if (entryCount > maxEntries) {
          throw new WorldPassError(
            'ARCHIVE_UNSAFE_ENTRY',
            `Archive exceeds maximum entry count (${maxEntries})`,
          );
        }

        const entrySize = entry.size ?? 0;
        if (entrySize < 0 || entrySize > maxEntrySizeBytes) {
          throw new WorldPassError(
            'ARCHIVE_UNSAFE_ENTRY',
            `Archive entry "${entry.path}" exceeds maximum single entry size (${maxEntrySizeBytes} bytes)`,
          );
        }

        totalBytes += entrySize;
        if (totalBytes > maxTotalSizeBytes) {
          throw new WorldPassError(
            'ARCHIVE_UNSAFE_ENTRY',
            `Archive exceeds maximum total uncompressed size (${maxTotalSizeBytes} bytes)`,
          );
        }

        if (!ALLOWED_ENTRY_TYPES.has(entry.type)) {
          throw new WorldPassError(
            'ARCHIVE_UNSAFE_ENTRY',
            `Archive contains disallowed entry type "${entry.type}": "${entry.path}"`,
          );
        }

        const normalized = validateEntryPath(entry.path);
        if (normalized.length === 0 || normalized === '.') {
          if (entry.type !== 'Directory') {
            throw new WorldPassError(
              'ARCHIVE_UNSAFE_ENTRY',
              `Archive contains non-directory root entry "${entry.path}" of type "${entry.type}"`,
            );
          }
          return;
        }

        const isDir = entry.type === 'Directory';
        validateTopLevelEntry(normalized, isDir, allowedTopLevelDirsSet);

        const parts = normalized.split('/');

        // Validate every ancestor directory prefix against case/Unicode & file-vs-dir collisions.
        for (let i = 1; i < parts.length; i += 1) {
          const prefix = parts.slice(0, i).join('/');
          const prefixKey = toCollisionKey(prefix);
          const existingPrefix = seenPaths.get(prefixKey);

          if (existingPrefix !== undefined) {
            if (existingPrefix.originalPath !== prefix || !existingPrefix.isDir) {
              throw new WorldPassError(
                'ARCHIVE_UNSAFE_ENTRY',
                `Archive contains directory-prefix collision: "${existingPrefix.originalPath}" vs "${prefix}"`,
              );
            }
          } else {
            seenPaths.set(prefixKey, { originalPath: prefix, isDir: true });
          }
        }

        const entryKey = toCollisionKey(normalized);
        const existing = seenPaths.get(entryKey);
        if (existing !== undefined) {
          const isMatchingExplicitDir =
            isDir && existing.isDir && existing.originalPath === normalized;
          if (!isMatchingExplicitDir) {
            throw new WorldPassError(
              'ARCHIVE_UNSAFE_ENTRY',
              `Archive contains path or case-insensitive collision: "${existing.originalPath}" vs "${normalized}"`,
            );
          }
        }

        seenPaths.set(entryKey, { originalPath: normalized, isDir });
        validEntryCount += 1;
      },
    });
  } catch (error) {
    if (isWorldPassError(error)) {
      throw error;
    }
    if (isTarFormatError(error)) {
      throw new WorldPassError(
        'ARCHIVE_UNSAFE_ENTRY',
        `Invalid or corrupt archive: ${(error as Error).message}`,
        { cause: error },
      );
    }
    throw error;
  }

  if (validEntryCount === 0) {
    throw new WorldPassError('ARCHIVE_UNSAFE_ENTRY', 'Archive contains no valid snapshot entries');
  }
}

async function resolveAllowedTopLevelDirs(
  resolvedTargetDir: string,
  explicitLevelName?: string,
): Promise<string[] | undefined> {
  if (explicitLevelName !== undefined) {
    const validLevelName = validateLevelName(explicitLevelName);
    return [validLevelName, `${validLevelName}_nether`, `${validLevelName}_the_end`];
  }

  const propertiesPath = path.join(resolvedTargetDir, 'server.properties');
  let info: Awaited<ReturnType<typeof lstat>>;
  try {
    info = await lstat(propertiesPath);
  } catch (error) {
    if (isEnoent(error)) {
      return undefined;
    }
    throw error;
  }

  if (info.isSymbolicLink()) {
    throw new WorldPassError(
      'ARCHIVE_UNSAFE_ENTRY',
      `Refusing to read symbolic link server.properties: ${propertiesPath}`,
    );
  }
  if (!info.isFile()) {
    throw new WorldPassError(
      'ARCHIVE_UNSAFE_ENTRY',
      `Refusing to read non-regular server.properties: ${propertiesPath}`,
    );
  }

  const levelName = validateLevelName(await parseLevelName(resolvedTargetDir));
  return [levelName, `${levelName}_nether`, `${levelName}_the_end`];
}

export async function extractSnapshotArchive(
  archivePath: string,
  targetServerDir: string,
  options: ExtractSnapshotOptions = {},
): Promise<ExtractSnapshotResult> {
  const initialTargetDir = path.resolve(targetServerDir);
  await mkdir(initialTargetDir, { recursive: true });
  const resolvedTargetDir = await realpath(initialTargetDir);

  const allowedTopLevelDirs = await resolveAllowedTopLevelDirs(
    resolvedTargetDir,
    options.levelName,
  );
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_ARCHIVE_ENTRIES;
  const maxEntrySizeBytes = options.maxEntrySizeBytes ?? DEFAULT_MAX_ARCHIVE_ENTRY_BYTES;
  const maxTotalSizeBytes = options.maxTotalSizeBytes ?? DEFAULT_MAX_ARCHIVE_TOTAL_BYTES;

  await validateArchiveSafety(archivePath, {
    maxEntries,
    maxEntrySizeBytes,
    maxTotalSizeBytes,
    ...(allowedTopLevelDirs !== undefined ? { allowedTopLevelDirs } : {}),
  });

  const allowedTopLevelDirsSet =
    allowedTopLevelDirs !== undefined ? new Set(allowedTopLevelDirs) : null;

  // Best-effort sweep of stale staging directories left behind by prior crashes.
  try {
    const existingDirEntries = await readdir(resolvedTargetDir);
    await Promise.all(
      existingDirEntries
        .filter((name) => name.startsWith('.worldpass-stage-'))
        .map((name) =>
          rm(path.join(resolvedTargetDir, name), { recursive: true, force: true }).catch(
            () => undefined,
          ),
        ),
    );
  } catch {
    // Ignore errors while sweeping stale staging directories.
  }

  const stagingDir = await mkdtemp(path.join(resolvedTargetDir, '.worldpass-stage-'));
  const backupExisting = options.backupExisting ?? true;
  const now = options.now ?? (() => new Date());
  const timestamp = formatBackupTimestamp(now());
  const backups: string[] = [];
  const tempBackups: string[] = [];
  const swapped: Array<{ destPath: string; backupPath?: string }> = [];

  try {
    let extractEntryCount = 0;
    let extractTotalBytes = 0;

    await tar.extract({
      file: archivePath,
      cwd: stagingDir,
      strict: true,
      preserveOwner: false,
      preservePaths: false,
      noChmod: true,
      onReadEntry(entry) {
        extractEntryCount += 1;
        if (extractEntryCount > maxEntries) {
          throw new WorldPassError(
            'ARCHIVE_UNSAFE_ENTRY',
            `Archive exceeds maximum entry count (${maxEntries}) during extraction`,
          );
        }

        const entryType = typeof entry.type === 'string' ? entry.type : '';
        if (!ALLOWED_ENTRY_TYPES.has(entryType)) {
          throw new WorldPassError(
            'ARCHIVE_UNSAFE_ENTRY',
            `Archive contains disallowed entry type "${entryType}": "${entry.path}"`,
          );
        }

        const entrySize = typeof entry.size === 'number' ? entry.size : 0;
        if (entrySize < 0 || entrySize > maxEntrySizeBytes) {
          throw new WorldPassError(
            'ARCHIVE_UNSAFE_ENTRY',
            `Archive entry "${entry.path}" exceeds maximum single entry size (${maxEntrySizeBytes} bytes)`,
          );
        }

        extractTotalBytes += entrySize;
        if (extractTotalBytes > maxTotalSizeBytes) {
          throw new WorldPassError(
            'ARCHIVE_UNSAFE_ENTRY',
            `Archive exceeds maximum total uncompressed size (${maxTotalSizeBytes} bytes)`,
          );
        }

        const normalized = validateEntryPath(entry.path);
        if (normalized.length === 0 || normalized === '.') {
          if (entryType !== 'Directory') {
            throw new WorldPassError(
              'ARCHIVE_UNSAFE_ENTRY',
              `Archive contains non-directory root entry "${entry.path}" of type "${entryType}"`,
            );
          }
          return;
        }

        validateTopLevelEntry(normalized, entryType === 'Directory', allowedTopLevelDirsSet);
      },
    });

    const stagedEntries = (await readdir(stagingDir))
      .filter((name) => !name.startsWith('.worldpass-stage-'))
      .sort();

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
          let backupName = backupExisting
            ? `${name}.bak-${timestamp}`
            : `${name}.bak-${timestamp}-${randomUUID().slice(0, 8)}`;
          let candidateBackupPath = path.join(resolvedTargetDir, backupName);

          if (backupExisting) {
            let backupCollision = false;
            try {
              await lstat(candidateBackupPath);
              backupCollision = true;
            } catch (error) {
              if (!isEnoent(error)) {
                throw error;
              }
            }
            if (backupCollision) {
              backupName = `${name}.bak-${timestamp}-${randomUUID().slice(0, 8)}`;
              candidateBackupPath = path.join(resolvedTargetDir, backupName);
            }
          }

          await rename(targetPath, candidateBackupPath);
          backupPath = candidateBackupPath;
          if (backupExisting) {
            backups.push(path.join(initialTargetDir, backupName));
          } else {
            tempBackups.push(backupPath);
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

    if (tempBackups.length > 0) {
      await Promise.all(
        tempBackups.map((tempPath) =>
          rm(tempPath, { recursive: true, force: true }).catch(() => undefined),
        ),
      );
    }

    return { backups };
  } finally {
    await rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
  }
}
