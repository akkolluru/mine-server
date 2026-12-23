import { access, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const SRC_DIR = path.join(REPO_ROOT, 'src');
const TESTS_DIR = path.join(REPO_ROOT, 'tests');
const SELF_TEST_PATH = path.resolve(fileURLToPath(import.meta.url));

const AWS_ACCESS_KEY_PATTERN = /\bAKIA[0-9A-Z]{16}\b/g;
const PRIVATE_KEY_PEM_PATTERN = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/g;
const REAL_R2_ENDPOINT_PATTERN = /https:\/\/[0-9a-f]{32}\.r2\.cloudflarestorage\.com/gi;
const EMBEDDED_INVITE_CODE_PATTERN = /\bWP1\.[A-Za-z0-9_-]{8,}/g;

const SYNTHETIC_TEST_AKIA_PREFIX = 'AKIAEXAMPLE';

const REQUIRED_TEST_LAYERS = [
  'shared',
  'crypto',
  'storage',
  'lock',
  'sync',
  'process',
  'config',
  'controller',
  'ipc',
  'renderer',
  'integration',
] as const;

async function collectFilesRecursively(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const files: string[] = [];

  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectFilesRecursively(fullPath)));
    } else if (entry.isFile()) {
      files.push(fullPath);
    }
  }

  return files.sort();
}

function toRepoRelative(filePath: string): string {
  return path.relative(REPO_ROOT, filePath).split(path.sep).join('/');
}

function findPatternMatches(content: string, pattern: RegExp): string[] {
  const globalFlags = pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`;
  const regex = new RegExp(pattern.source, globalFlags);
  const matches: string[] = [];
  for (const match of content.matchAll(regex)) {
    const token = match[0];
    if (token !== undefined) {
      matches.push(token);
    }
  }
  return matches;
}

describe('Sprint 5 release hygiene', () => {
  it('contains no hardcoded credentials, PEM private keys, live R2 URLs, or embedded invites in src/ or tests/', async () => {
    const [srcFiles, testFiles] = await Promise.all([
      collectFilesRecursively(SRC_DIR),
      collectFilesRecursively(TESTS_DIR),
    ]);

    const filteredTestFiles = testFiles.filter(
      (filePath) => path.resolve(filePath) !== SELF_TEST_PATH,
    );

    const violations: string[] = [];

    for (const filePath of srcFiles) {
      const content = await readFile(filePath, 'utf8');
      const rel = toRepoRelative(filePath);

      for (const hit of findPatternMatches(content, AWS_ACCESS_KEY_PATTERN)) {
        violations.push(`${rel}: unexpected AWS/R2 access key pattern "${hit}"`);
      }
      for (const hit of findPatternMatches(content, PRIVATE_KEY_PEM_PATTERN)) {
        violations.push(`${rel}: unexpected private key PEM header "${hit}"`);
      }
      for (const hit of findPatternMatches(content, REAL_R2_ENDPOINT_PATTERN)) {
        violations.push(`${rel}: unexpected hardcoded R2 endpoint URL "${hit}"`);
      }
      for (const hit of findPatternMatches(content, EMBEDDED_INVITE_CODE_PATTERN)) {
        violations.push(`${rel}: unexpected embedded WP1 invite code "${hit}"`);
      }
    }

    for (const filePath of filteredTestFiles) {
      const content = await readFile(filePath, 'utf8');
      const rel = toRepoRelative(filePath);

      for (const hit of findPatternMatches(content, AWS_ACCESS_KEY_PATTERN)) {
        if (!hit.startsWith(SYNTHETIC_TEST_AKIA_PREFIX)) {
          violations.push(`${rel}: non-placeholder AWS/R2 access key pattern "${hit}"`);
        }
      }
      for (const hit of findPatternMatches(content, PRIVATE_KEY_PEM_PATTERN)) {
        violations.push(`${rel}: unexpected private key PEM header "${hit}"`);
      }
    }

    expect(violations).toEqual([]);
  });

  it('enforces hardened Electron BrowserWindow webPreferences in src/main/index.ts', async () => {
    const mainIndexPath = path.join(SRC_DIR, 'main', 'index.ts');
    const source = await readFile(mainIndexPath, 'utf8');

    expect(source).toMatch(/new\s+BrowserWindow\s*\(/);
    expect(source).toMatch(/webPreferences\s*:\s*\{/);
    expect(source).toMatch(/contextIsolation\s*:\s*true\b/);
    expect(source).toMatch(/nodeIntegration\s*:\s*false\b/);
    expect(source).toMatch(/sandbox\s*:\s*true\b/);
    expect(source).toMatch(/setWindowOpenHandler\s*\(/);
    expect(source).toMatch(/will-navigate/);

    const indexHtmlPath = path.join(SRC_DIR, 'renderer', 'index.html');
    const indexHtml = await readFile(indexHtmlPath, 'utf8');
    expect(indexHtml).toContain('Content-Security-Policy');
    expect(indexHtml).toContain("default-src 'self'");
  });

  it('exposes only typed worldpass API via contextBridge and never leaks raw ipcRenderer in src/preload/index.ts', async () => {
    const preloadPath = path.join(SRC_DIR, 'preload', 'index.ts');
    const source = await readFile(preloadPath, 'utf8');

    expect(source).toMatch(
      /contextBridge\.exposeInMainWorld\(\s*['"]worldpass['"]\s*,\s*worldpassApi\s*\)/,
    );
    expect(source).not.toMatch(/exposeInMainWorld\([^)]*ipcRenderer\b/);
    expect(source).not.toMatch(/:\s*ipcRenderer\b/);

    // Every reference to ipcRenderer must be an internal method call (invoke/on/removeListener) or type import.
    const ipcReferences = source.match(/\bipcRenderer(?:\.[A-Za-z0-9_]+)?/g) ?? [];
    expect(ipcReferences.length).toBeGreaterThan(0);
    for (const ref of ipcReferences) {
      expect([
        'ipcRenderer',
        'ipcRenderer.invoke',
        'ipcRenderer.on',
        'ipcRenderer.removeListener',
      ]).toContain(ref);
    }

    // Ensure raw ipcRenderer is not exported or returned directly.
    expect(source).not.toMatch(/export\s+[^;]*\bipcRenderer\b/);
    expect(source).not.toMatch(/return\s+ipcRenderer\s*(?!\.)/);
  });

  it('keeps sandboxed preload free of runtime shared/zod imports and bundled require("zod")', async () => {
    const preloadPath = path.join(SRC_DIR, 'preload', 'index.ts');
    const preloadSource = await readFile(preloadPath, 'utf8');

    // Preload must import IPC_CHANNELS from '../shared/channels' and never import runtime values from '../shared' or 'zod'.
    expect(preloadSource).toMatch(
      /import\s*\{\s*IPC_CHANNELS\s*\}\s*from\s*['"]\.\.\/shared\/channels['"]/,
    );
    expect(preloadSource).not.toMatch(/from\s*['"]zod['"]/);
    expect(preloadSource).not.toMatch(/import\s+(?!type\b)[^;]*?from\s*['"]\.\.\/shared['"]/);

    // src/shared/channels.ts must have zero runtime imports.
    const channelsPath = path.join(SRC_DIR, 'shared', 'channels.ts');
    const channelsSource = await readFile(channelsPath, 'utf8');
    expect(channelsSource).not.toMatch(/^\s*import\s+/m);
    expect(channelsSource).not.toMatch(/\brequire\s*\(/);

    // If out/preload/index.js has been built, verify it has no require("zod") and only requires 'electron'.
    const builtPreloadPath = path.join(REPO_ROOT, 'out', 'preload', 'index.js');
    let builtExists = false;
    try {
      await access(builtPreloadPath);
      builtExists = true;
    } catch {
      // Preload bundle not built yet in clean checkout.
    }

    if (builtExists) {
      const builtSource = await readFile(builtPreloadPath, 'utf8');
      expect(builtSource).not.toMatch(/require\(\s*['"]zod['"]\s*\)/);
      const requireMatches = [...builtSource.matchAll(/\brequire\(\s*['"]([^'"]+)['"]\s*\)/g)].map(
        (m) => m[1],
      );
      expect(requireMatches.length).toBeGreaterThan(0);
      for (const specifier of requireMatches) {
        expect(specifier).toBe('electron');
      }
    }
  });

  it('includes at least one test file for every required architecture layer', async () => {
    const missingLayers: string[] = [];

    for (const layer of REQUIRED_TEST_LAYERS) {
      const layerDir = path.join(TESTS_DIR, layer);
      let files: string[];
      try {
        files = await collectFilesRecursively(layerDir);
      } catch {
        missingLayers.push(`${layer} (directory missing)`);
        continue;
      }

      const testFiles = files.filter(
        (filePath) => filePath.endsWith('.test.ts') || filePath.endsWith('.test.tsx'),
      );
      if (testFiles.length === 0) {
        missingLayers.push(`${layer} (no .test.ts/.test.tsx files)`);
      }
    }

    expect(missingLayers).toEqual([]);
  });

  it('provides docs/release-checklist.md with required Windows, Linux, live R2, and playit.gg checks', async () => {
    const checklistPath = path.join(REPO_ROOT, 'docs', 'release-checklist.md');
    const checklist = await readFile(checklistPath, 'utf8');

    expect(checklist.trim().length).toBeGreaterThan(500);

    // 10-layer verification matrix & packaging gates
    for (const layer of REQUIRED_TEST_LAYERS) {
      expect(checklist).toContain(`tests/${layer}/`);
    }
    expect(checklist).toContain('dist:dir');
    expect(checklist).toContain('dist:win');
    expect(checklist).toContain('dist:linux');
    expect(checklist.toLowerCase()).toContain('auto-updater');
    expect(checklist.toLowerCase()).toContain('deferred');

    // Physical Windows & Linux host verification sections
    expect(checklist).toContain('Windows');
    expect(checklist).toContain('NSIS');
    expect(checklist).toContain('SmartScreen');
    expect(checklist).toContain('Linux');
    expect(checklist).toContain('AppImage');
    expect(checklist).toContain('.deb');
    expect(checklist).toContain('GNOME Keyring');
    expect(checklist).toContain('KWallet');

    // Live R2, playit.gg, handoff, conflict, recovery, close guard & tray checks
    expect(checklist).toContain('Cloudflare R2');
    expect(checklist).toContain('If-None-Match');
    expect(checklist).toContain('If-Match');
    expect(checklist).toContain('playit.gg');
    expect(checklist).toContain('Two-Host Handoff');
    expect(checklist).toContain('Force Takeover');
    expect(checklist).toContain('Retry Upload');
    expect(checklist).toContain('Close Guard');
    expect(checklist).toContain('System Tray');
  });
});
