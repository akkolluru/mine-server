import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { isWorldPassError, ValidationError } from '../../src/shared/errors';
import { compareDrift, computeDriftFingerprint, sha256File } from '../../src/main/sync/drift';

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'worldpass-drift-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('drift fingerprint', () => {
  it('throws DRIFT_MISSING_SERVER_JAR when server.jar is absent', async () => {
    const serverDir = await makeTempDir();

    await expect(computeDriftFingerprint(serverDir)).rejects.toSatisfy(
      (error: unknown) => isWorldPassError(error) && error.code === 'DRIFT_MISSING_SERVER_JAR',
    );
  });

  it('hashes server.jar and mods/*.jar in deterministic POSIX order while ignoring server.properties', async () => {
    const serverDir = await makeTempDir();
    const modsDir = path.join(serverDir, 'mods');
    await mkdir(modsDir, { recursive: true });

    await writeFile(path.join(serverDir, 'server.jar'), 'jar-v1');
    await writeFile(path.join(serverDir, 'server.properties'), 'server-port=25565\n');
    await writeFile(path.join(modsDir, 'zebra.jar'), 'mod-z');
    await writeFile(path.join(modsDir, 'Alpha.jar'), 'mod-A');
    await writeFile(path.join(modsDir, 'beta.jar'), 'mod-b');
    await writeFile(path.join(modsDir, 'readme.txt'), 'not a jar');

    const fp1 = await computeDriftFingerprint(serverDir);
    expect(fp1.serverJarSha256).toBe(await sha256File(path.join(serverDir, 'server.jar')));
    expect(fp1.mods.map((m) => m.filename)).toEqual(['Alpha.jar', 'beta.jar', 'zebra.jar']);

    await writeFile(path.join(serverDir, 'server.properties'), 'server-port=30000\nmotd=changed\n');
    const fp2 = await computeDriftFingerprint(serverDir);

    expect(fp2).toEqual(fp1);
    expect(compareDrift(fp1, fp2)).toEqual({
      matches: true,
      jarChanged: false,
      addedMods: [],
      removedMods: [],
      changedMods: [],
    });
  });

  it('hashes symlinked .jar files and uppercase .JAR files inside mods/', async () => {
    const serverDir = await makeTempDir();
    const externalDir = await makeTempDir();
    const modsDir = path.join(serverDir, 'mods');
    await mkdir(modsDir, { recursive: true });

    await writeFile(path.join(serverDir, 'server.jar'), 'jar-v1');
    await writeFile(path.join(modsDir, 'UPPER.JAR'), 'upper-mod');

    const externalModPath = path.join(externalDir, 'linked-target.jar');
    await writeFile(externalModPath, 'symlinked-mod-content');
    await symlink(externalModPath, path.join(modsDir, 'linked.jar'));

    const fp = await computeDriftFingerprint(serverDir);
    expect(fp.mods).toEqual([
      { filename: 'UPPER.JAR', sha256: await sha256File(path.join(modsDir, 'UPPER.JAR')) },
      { filename: 'linked.jar', sha256: await sha256File(externalModPath) },
    ]);
  });

  it('handles missing mods directory cleanly', async () => {
    const serverDir = await makeTempDir();
    await writeFile(path.join(serverDir, 'server.jar'), 'vanilla');

    const fp = await computeDriftFingerprint(serverDir);
    expect(fp.mods).toEqual([]);
  });

  it('reports jar, added, removed, and changed mods sorted in POSIX order', () => {
    const local = {
      serverJarSha256: 'a'.repeat(64),
      mods: [
        { filename: 'AddedB.jar', sha256: '1'.repeat(64) },
        { filename: 'Changed.jar', sha256: '2'.repeat(64) },
        { filename: 'Same.jar', sha256: '3'.repeat(64) },
        { filename: 'addedA.jar', sha256: '4'.repeat(64) },
      ],
    };

    const remote = {
      serverJarSha256: 'b'.repeat(64),
      mods: [
        { filename: 'Changed.jar', sha256: '9'.repeat(64) },
        { filename: 'RemovedZ.jar', sha256: '5'.repeat(64) },
        { filename: 'Same.jar', sha256: '3'.repeat(64) },
        { filename: 'removedA.jar', sha256: '6'.repeat(64) },
      ],
    };

    expect(compareDrift(local, remote)).toEqual({
      matches: false,
      jarChanged: true,
      addedMods: ['AddedB.jar', 'addedA.jar'],
      removedMods: ['RemovedZ.jar', 'removedA.jar'],
      changedMods: ['Changed.jar'],
    });
  });

  it('maps ELOOP symlink loops and ENOTDIR mods file to ValidationError', async () => {
    // ENOTDIR: mods is a regular file instead of a directory
    const enotdirDir = await makeTempDir();
    await writeFile(path.join(enotdirDir, 'server.jar'), 'jar');
    await writeFile(path.join(enotdirDir, 'mods'), 'not-a-directory');

    await expect(computeDriftFingerprint(enotdirDir)).rejects.toBeInstanceOf(ValidationError);

    // ELOOP: self-referential symlink for server.jar
    const eloopJarDir = await makeTempDir();
    await symlink(path.join(eloopJarDir, 'server.jar'), path.join(eloopJarDir, 'server.jar'));

    await expect(computeDriftFingerprint(eloopJarDir)).rejects.toBeInstanceOf(ValidationError);

    // ELOOP: self-referential symlink inside mods/
    const eloopModDir = await makeTempDir();
    await writeFile(path.join(eloopModDir, 'server.jar'), 'jar');
    await mkdir(path.join(eloopModDir, 'mods'), { recursive: true });
    await symlink(
      path.join(eloopModDir, 'mods', 'loop.jar'),
      path.join(eloopModDir, 'mods', 'loop.jar'),
    );

    await expect(computeDriftFingerprint(eloopModDir)).rejects.toBeInstanceOf(ValidationError);
  });
});
