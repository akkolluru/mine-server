import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT_DIR = resolve(__dirname, '..', '..');
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const ICO_HEADER = Buffer.from([0x00, 0x00, 0x01, 0x00]);

interface PackageJsonShape {
  readonly main?: unknown;
  readonly scripts?: Readonly<Record<string, unknown>>;
  readonly devDependencies?: Readonly<Record<string, unknown>>;
}

interface PngDimensions {
  readonly width: number;
  readonly height: number;
}

function readPackageJson(): PackageJsonShape {
  const raw = readFileSync(resolve(ROOT_DIR, 'package.json'), 'utf8');
  return JSON.parse(raw) as PackageJsonShape;
}

function readPngDimensions(filePath: string): PngDimensions {
  const bytes = readFileSync(filePath);
  if (bytes.length < 24) {
    throw new Error(`PNG file too small (${bytes.length} bytes): ${filePath}`);
  }

  expect(bytes.subarray(0, 8).equals(PNG_SIGNATURE)).toBe(true);
  expect(bytes.subarray(12, 16).toString('ascii')).toBe('IHDR');

  return {
    width: bytes.readUInt32BE(16),
    height: bytes.readUInt32BE(20),
  };
}

function getYamlSection(yaml: string, sectionKey: string): string {
  const lines = yaml.split(/\r?\n/);
  const startIndex = lines.findIndex((line) => line === `${sectionKey}:`);
  if (startIndex === -1) {
    return '';
  }

  const sectionLines: string[] = [];
  for (let i = startIndex + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (line === undefined) {
      break;
    }
    if (line.length > 0 && !line.startsWith(' ') && !line.startsWith('#')) {
      break;
    }
    sectionLines.push(line);
  }
  return sectionLines.join('\n');
}

describe('packaging configuration in package.json', () => {
  it('declares electron-builder in devDependencies and main entry point', () => {
    const pkg = readPackageJson();

    expect(pkg.main).toBe('./out/main/index.js');
    expect(typeof pkg.devDependencies?.['electron-builder']).toBe('string');
  });

  it('defines dist:mac, dist:win, dist:linux, dist:dir, and dist:all scripts with --publish never', () => {
    const pkg = readPackageJson();
    const scripts = pkg.scripts;

    expect(scripts?.['dist:mac']).toBe('npm run build && electron-builder --mac --publish never');
    expect(scripts?.['dist:win']).toBe('npm run build && electron-builder --win --publish never');
    expect(scripts?.['dist:linux']).toBe(
      'npm run build && electron-builder --linux --publish never',
    );
    expect(scripts?.['dist:dir']).toBe('npm run build && electron-builder --dir --publish never');
    expect(scripts?.['dist:all']).toBe(
      'npm run build && electron-builder --mac --win --publish never',
    );
  });
});

describe('electron-builder.yml configuration', () => {
  const configPath = resolve(ROOT_DIR, 'electron-builder.yml');

  it('exists and enables asar while explicitly disabling auto-publish', () => {
    expect(existsSync(configPath)).toBe(true);
    const yaml = readFileSync(configPath, 'utf8');

    expect(yaml).toMatch(/^appId:\s*com\.worldpass\.app$/m);
    expect(yaml).toMatch(/^productName:\s*WorldPass$/m);
    expect(yaml).toMatch(/^asar:\s*true$/m);
    expect(yaml).toMatch(/^publish:\s*null$/m);
  });

  it('configures Windows NSIS, Linux AppImage/deb, and macOS dmg targets', () => {
    const yaml = readFileSync(configPath, 'utf8');

    const winSection = getYamlSection(yaml, 'win');
    expect(winSection).toContain('target: nsis');
    expect(winSection).toContain('- x64');
    expect(winSection).toContain('icon: build/icon.ico');
    expect(winSection).toContain('signAndEditExecutable: false');

    const nsisSection = getYamlSection(yaml, 'nsis');
    expect(nsisSection).toContain('oneClick: false');
    expect(nsisSection).toContain('allowToChangeInstallationDirectory: true');
    expect(nsisSection).toContain('createDesktopShortcut: true');
    expect(nsisSection).toContain('createStartMenuShortcut: true');

    const linuxSection = getYamlSection(yaml, 'linux');
    expect(linuxSection).toContain('target: AppImage');
    expect(linuxSection).toContain('target: deb');
    expect(linuxSection).toContain('- x64');
    expect(linuxSection).toContain('icon: build/icons');
    expect(linuxSection).toContain('category: Utility');

    const macSection = getYamlSection(yaml, 'mac');
    expect(macSection).toContain('identity: null');
    expect(macSection).toContain('icon: build/icon.png');
    expect(macSection).toContain('category: public.app-category.utilities');
    expect(macSection).toContain('target: dmg');
    expect(macSection).toContain('target: zip');
    expect(macSection).toContain('- arm64');

    const dmgSection = getYamlSection(yaml, 'dmg');
    expect(dmgSection).toContain('title: WorldPass');
    expect(dmgSection).toContain('type: link');
    expect(dmgSection).toContain('path: /Applications');
  });

  it('includes runtime build outputs and explicitly excludes docs, tests, git, and dev configs', () => {
    const yaml = readFileSync(configPath, 'utf8');
    const filesSection = getYamlSection(yaml, 'files');

    expect(filesSection).toContain('- out/**/*');
    expect(filesSection).toContain('- package.json');

    const requiredExclusions = [
      '!docs/**',
      '!tests/**',
      '!src/**',
      '!.git/**',
      '!*.config.*',
      '!tsconfig.json',
      '!.prettier*',
      '!eslint.config.mjs',
      '!vitest.config.ts',
      '!electron.vite.config.ts',
      '!electron-builder.yml',
      '!README.md',
      '!.env*',
      '!cloudflare.md',
      '!.github/**',
    ];

    for (const exclusion of requiredExclusions) {
      expect(filesSection).toContain(exclusion);
    }
  });

  it('ships tray-icon.png via extraResources for packaged builds', () => {
    const yaml = readFileSync(configPath, 'utf8');
    const extraResourcesSection = getYamlSection(yaml, 'extraResources');

    expect(extraResourcesSection).toContain('from: build/icon.png');
    expect(extraResourcesSection).toContain('to: tray-icon.png');
  });

  it('configures afterPack ad-hoc signing hook and ensures the script exists', () => {
    const yaml = readFileSync(configPath, 'utf8');
    const afterPackPath = resolve(ROOT_DIR, 'build/after-pack.cjs');

    expect(yaml).toMatch(/^afterPack:\s*build\/after-pack\.cjs$/m);
    expect(existsSync(afterPackPath)).toBe(true);
  });
});

describe('application icon assets', () => {
  it('provides valid 512x512 and 256x256 PNG icon files', () => {
    const pngChecks: ReadonlyArray<{ readonly relativePath: string; readonly size: number }> = [
      { relativePath: 'build/icon.png', size: 512 },
      { relativePath: 'build/icons/512x512.png', size: 512 },
      { relativePath: 'build/icons/256x256.png', size: 256 },
    ];

    for (const check of pngChecks) {
      const fullPath = resolve(ROOT_DIR, check.relativePath);
      expect(existsSync(fullPath)).toBe(true);
      const dims = readPngDimensions(fullPath);
      expect(dims).toEqual({ width: check.size, height: check.size });
    }
  });

  it('provides a valid Windows ICO container with a 256x256 PNG image entry', () => {
    const icoPath = resolve(ROOT_DIR, 'build/icon.ico');
    expect(existsSync(icoPath)).toBe(true);

    const bytes = readFileSync(icoPath);
    expect(bytes.length).toBeGreaterThanOrEqual(22);
    expect(bytes.subarray(0, 4).equals(ICO_HEADER)).toBe(true);

    const imageCount = bytes.readUInt16LE(4);
    expect(imageCount).toBeGreaterThanOrEqual(1);

    let has256PngEntry = false;
    for (let i = 0; i < imageCount; i += 1) {
      const entryOffset = 6 + i * 16;
      const widthByte = bytes[entryOffset];
      const heightByte = bytes[entryOffset + 1];
      const imageSize = bytes.readUInt32LE(entryOffset + 8);
      const imageOffset = bytes.readUInt32LE(entryOffset + 12);

      expect(imageSize).toBeGreaterThan(0);
      expect(imageOffset + imageSize).toBeLessThanOrEqual(bytes.length);

      const payload = bytes.subarray(imageOffset, imageOffset + imageSize);
      if (widthByte === 0 && heightByte === 0 && payload.subarray(0, 8).equals(PNG_SIGNATURE)) {
        expect(payload.readUInt32BE(16)).toBe(256);
        expect(payload.readUInt32BE(20)).toBe(256);
        has256PngEntry = true;
      }
    }

    expect(has256PngEntry).toBe(true);
  });
});

describe('GitHub Actions release workflow', () => {
  const workflowPath = resolve(ROOT_DIR, '.github/workflows/release.yml');

  it('exists and defines macOS, Windows, and GitHub release jobs with auto-updater artifacts and checksums', () => {
    expect(existsSync(workflowPath)).toBe(true);
    const workflow = readFileSync(workflowPath, 'utf8');

    expect(workflow).toContain('build-mac:');
    expect(workflow).toContain('macos-latest');
    expect(workflow).toContain('npm run dist:mac');
    expect(workflow).toContain('dist/*.zip');

    expect(workflow).toContain('build-win:');
    expect(workflow).toContain('windows-latest');
    expect(workflow).toContain('signAndEditExecutable=true');
    expect(workflow).toContain('-c.publish.provider=github');
    expect(workflow).toContain('-c.publish.owner=akkolluru');
    expect(workflow).toContain('-c.publish.repo=mine-server');
    expect(workflow).toContain('dist/latest.yml');

    expect(workflow).toContain('release:');
    expect(workflow).toContain('SHA256SUMS.txt');
    expect(workflow).toContain('softprops/action-gh-release@v2');
  });
});
