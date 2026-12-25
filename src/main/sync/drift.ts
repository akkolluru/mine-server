/**
 * Drift fingerprint computation and comparison for WorldPass.
 *
 * Hashes server.jar and all *.jar files under mods/ using streaming SHA-256.
 * Explicitly ignores server.properties so host-local ports/settings never cause drift.
 */

import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { ValidationError, WorldPassError } from '../../shared/errors';
import { DriftFingerprintSchema, type DriftFingerprint } from '../../shared/schemas';

export interface DriftComparison {
  readonly matches: boolean;
  readonly jarChanged: boolean;
  readonly addedMods: string[];
  readonly removedMods: string[];
  readonly changedMods: string[];
}

function comparePosix(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function isErrnoCode(error: unknown, ...codes: string[]): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof (error as { code?: unknown }).code === 'string' &&
    codes.includes((error as { code: string }).code)
  );
}

function isEnoent(error: unknown): boolean {
  return isErrnoCode(error, 'ENOENT');
}

export async function sha256File(filePath: string): Promise<string> {
  return await new Promise<string>((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(filePath);
    stream.on('data', (chunk) => {
      hash.update(chunk);
    });
    stream.on('error', reject);
    stream.on('end', () => {
      resolve(hash.digest('hex'));
    });
  });
}

export async function computeDriftFingerprint(serverDir: string): Promise<DriftFingerprint> {
  const serverJarPath = path.join(serverDir, 'server.jar');

  try {
    const jarStat = await stat(serverJarPath);
    if (!jarStat.isFile()) {
      throw new WorldPassError(
        'DRIFT_MISSING_SERVER_JAR',
        `Expected server.jar to be a file: ${serverJarPath}`,
      );
    }
  } catch (error) {
    if (error instanceof WorldPassError) {
      throw error;
    }
    if (isEnoent(error)) {
      throw new WorldPassError(
        'DRIFT_MISSING_SERVER_JAR',
        `Missing server.jar in server directory: ${serverJarPath}`,
        { cause: error },
      );
    }
    if (isErrnoCode(error, 'ELOOP', 'ENOTDIR')) {
      throw new ValidationError(
        `Invalid server.jar path (symlink loop or non-directory component): ${serverJarPath}`,
        { cause: error },
      );
    }
    throw error;
  }

  let serverJarSha256: string;
  try {
    serverJarSha256 = await sha256File(serverJarPath);
  } catch (error) {
    if (isErrnoCode(error, 'ELOOP', 'ENOTDIR')) {
      throw new ValidationError(`Invalid server.jar path while hashing: ${serverJarPath}`, {
        cause: error,
      });
    }
    throw error;
  }

  const modsDir = path.join(serverDir, 'mods');
  const mods: Array<{ filename: string; sha256: string }> = [];

  let modEntries: string[];
  try {
    modEntries = await readdir(modsDir);
  } catch (error) {
    if (isEnoent(error)) {
      modEntries = [];
    } else if (isErrnoCode(error, 'ELOOP', 'ENOTDIR')) {
      throw new ValidationError(
        `Invalid mods directory (symlink loop or not a directory): ${modsDir}`,
        { cause: error },
      );
    } else {
      throw error;
    }
  }

  for (const name of modEntries) {
    if (!name.toLowerCase().endsWith('.jar')) {
      continue;
    }

    const modPath = path.join(modsDir, name);
    let modStat;
    try {
      // stat() follows symlinks (matching server.jar) so symlinked .jar mods are hashed.
      // Broken symlinks fail with a clear WorldPassError rather than being silently ignored.
      modStat = await stat(modPath);
    } catch (error) {
      if (isEnoent(error) || isErrnoCode(error, 'ELOOP', 'ENOTDIR')) {
        throw new ValidationError(
          `Broken symlink or unreadable mod file in mods directory: ${modPath}`,
          { cause: error },
        );
      }
      throw error;
    }

    if (!modStat.isFile()) {
      continue;
    }

    let sha256: string;
    try {
      sha256 = await sha256File(modPath);
    } catch (error) {
      if (isErrnoCode(error, 'ELOOP', 'ENOTDIR')) {
        throw new ValidationError(`Invalid mod file path while hashing: ${modPath}`, {
          cause: error,
        });
      }
      throw error;
    }
    mods.push({ filename: name, sha256 });
  }

  mods.sort((a, b) => comparePosix(a.filename, b.filename));

  return DriftFingerprintSchema.parse({
    serverJarSha256,
    mods,
  });
}

export function compareDrift(local: DriftFingerprint, remote: DriftFingerprint): DriftComparison {
  const jarChanged = local.serverJarSha256 !== remote.serverJarSha256;

  const localMods = new Map<string, string>();
  for (const mod of local.mods) {
    localMods.set(mod.filename, mod.sha256);
  }

  const remoteMods = new Map<string, string>();
  for (const mod of remote.mods) {
    remoteMods.set(mod.filename, mod.sha256);
  }

  const addedMods: string[] = [];
  const removedMods: string[] = [];
  const changedMods: string[] = [];

  for (const [filename, localSha] of localMods) {
    const remoteSha = remoteMods.get(filename);
    if (remoteSha === undefined) {
      addedMods.push(filename);
    } else if (remoteSha !== localSha) {
      changedMods.push(filename);
    }
  }

  for (const filename of remoteMods.keys()) {
    if (!localMods.has(filename)) {
      removedMods.push(filename);
    }
  }

  addedMods.sort(comparePosix);
  removedMods.sort(comparePosix);
  changedMods.sort(comparePosix);

  return {
    matches:
      !jarChanged && addedMods.length === 0 && removedMods.length === 0 && changedMods.length === 0,
    jarChanged,
    addedMods,
    removedMods,
    changedMods,
  };
}
