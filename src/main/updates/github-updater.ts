import { z } from 'zod';
import { WorldPassError } from '../../shared/errors';

export const DEFAULT_GITHUB_OWNER = 'akkolluru';
export const DEFAULT_GITHUB_REPO = 'mine-server';
export const DEFAULT_REQUEST_TIMEOUT_MS = 10_000;

const MAX_RELEASE_NOTES_LENGTH = 2_000;
const ALLOWED_GITHUB_HOSTS: ReadonlySet<string> = new Set([
  'github.com',
  'objects.githubusercontent.com',
]);

const SEMVER_REGEX = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;
const NUMERIC_IDENTIFIER_REGEX = /^\d+$/;

export interface GitHubReleaseAsset {
  readonly name: string;
  readonly browser_download_url: string;
}

export interface UpdateCheckResult {
  readonly currentVersion: string;
  readonly latestVersion: string;
  readonly updateAvailable: boolean;
  readonly noReleaseFound: boolean;
  readonly releaseUrl: string;
  readonly downloadUrl: string | null;
  readonly assetName: string | null;
  readonly autoInstallAssetUrl: string | null;
  readonly autoInstallAssetName: string | null;
  readonly checksumUrl: string | null;
  readonly releaseNotes: string | null;
  readonly publishedAt: string | null;
  readonly checkedAt: string;
}

export interface CheckForGitHubUpdateOptions {
  readonly currentVersion: string;
  readonly owner?: string;
  readonly repo?: string;
  readonly platform?: NodeJS.Platform;
  readonly arch?: string;
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => Date;
  readonly timeoutMs?: number;
}

const githubReleaseAssetSchema = z.object({
  name: z.string(),
  browser_download_url: z.string(),
});

const githubReleaseResponseSchema = z.object({
  tag_name: z.string().min(1),
  html_url: z.string().optional(),
  body: z.string().nullable().optional(),
  published_at: z.string().nullable().optional(),
  assets: z.array(githubReleaseAssetSchema).default([]),
});

interface ParsedSemver {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly prerelease: readonly string[];
}

function parseSemver(normalized: string): ParsedSemver | null {
  const match = SEMVER_REGEX.exec(normalized);
  if (!match) {
    return null;
  }

  const [, majorStr, minorStr, patchStr, prereleaseStr] = match;
  if (majorStr === undefined || minorStr === undefined || patchStr === undefined) {
    return null;
  }

  const major = Number.parseInt(majorStr, 10);
  const minor = Number.parseInt(minorStr, 10);
  const patch = Number.parseInt(patchStr, 10);

  if (
    !Number.isSafeInteger(major) ||
    !Number.isSafeInteger(minor) ||
    !Number.isSafeInteger(patch)
  ) {
    return null;
  }

  const prerelease =
    prereleaseStr !== undefined && prereleaseStr.length > 0 ? prereleaseStr.split('.') : [];

  return { major, minor, patch, prerelease };
}

function comparePrereleaseIdentifiers(left: readonly string[], right: readonly string[]): number {
  const leftIsStable = left.length === 0;
  const rightIsStable = right.length === 0;

  if (leftIsStable && rightIsStable) {
    return 0;
  }
  if (leftIsStable) {
    return 1;
  }
  if (rightIsStable) {
    return -1;
  }

  const minLength = Math.min(left.length, right.length);
  for (let index = 0; index < minLength; index += 1) {
    const a = left[index];
    const b = right[index];
    if (a === undefined || b === undefined || a === b) {
      continue;
    }

    const aIsNumeric = NUMERIC_IDENTIFIER_REGEX.test(a);
    const bIsNumeric = NUMERIC_IDENTIFIER_REGEX.test(b);

    if (aIsNumeric && bIsNumeric) {
      const aNum = Number.parseInt(a, 10);
      const bNum = Number.parseInt(b, 10);
      if (aNum !== bNum) {
        return aNum < bNum ? -1 : 1;
      }
      continue;
    }

    // Per SemVer 2.0.0: numeric identifiers always have lower precedence than non-numeric.
    if (aIsNumeric !== bIsNumeric) {
      return aIsNumeric ? -1 : 1;
    }

    return a < b ? -1 : 1;
  }

  if (left.length === right.length) {
    return 0;
  }
  return left.length < right.length ? -1 : 1;
}

/**
 * Trims surrounding whitespace and strips a leading `v` or `V` prefix.
 */
export function normalizeVersion(raw: string): string {
  return raw.trim().replace(/^[vV]/, '');
}

/**
 * Compares two SemVer strings (`major.minor.patch` with optional `-prerelease`).
 *
 * Returns:
 * - `-1` if `current < latest`
 * - `0` if equal
 * - `1` if `current > latest`
 *
 * Stable releases sort higher than prereleases for the same `major.minor.patch`.
 * If either input cannot be parsed as SemVer, returns `0` when the normalized
 * strings are equal, or falls back to deterministic lexicographical comparison.
 */
export function compareSemver(current: string, latest: string): number {
  const normalizedCurrent = normalizeVersion(current);
  const normalizedLatest = normalizeVersion(latest);

  const parsedCurrent = parseSemver(normalizedCurrent);
  const parsedLatest = parseSemver(normalizedLatest);

  if (parsedCurrent === null || parsedLatest === null) {
    if (normalizedCurrent === normalizedLatest) {
      return 0;
    }
    return normalizedCurrent < normalizedLatest ? -1 : 1;
  }

  if (parsedCurrent.major !== parsedLatest.major) {
    return parsedCurrent.major < parsedLatest.major ? -1 : 1;
  }
  if (parsedCurrent.minor !== parsedLatest.minor) {
    return parsedCurrent.minor < parsedLatest.minor ? -1 : 1;
  }
  if (parsedCurrent.patch !== parsedLatest.patch) {
    return parsedCurrent.patch < parsedLatest.patch ? -1 : 1;
  }

  return comparePrereleaseIdentifiers(parsedCurrent.prerelease, parsedLatest.prerelease);
}

/**
 * Validates that a URL is an HTTPS URL pointing strictly to `github.com`
 * or `objects.githubusercontent.com` without embedded credentials.
 */
export function isAllowedGitHubDownloadUrl(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }

  if (parsed.protocol !== 'https:') {
    return false;
  }

  if (parsed.username !== '' || parsed.password !== '') {
    return false;
  }

  return ALLOWED_GITHUB_HOSTS.has(parsed.hostname.toLowerCase());
}

/**
 * Selects the best release installer asset for the given platform and architecture.
 * Filters out `.blockmap` files and any assets with disallowed download URLs.
 */
export function selectPlatformAsset(
  assets: readonly GitHubReleaseAsset[],
  platform: NodeJS.Platform,
  arch: string,
): GitHubReleaseAsset | null {
  const safeAssets = assets.filter(
    (asset) =>
      !asset.name.toLowerCase().endsWith('.blockmap') &&
      isAllowedGitHubDownloadUrl(asset.browser_download_url),
  );

  if (safeAssets.length === 0) {
    return null;
  }

  const normalizedArch = arch.trim().toLowerCase();

  switch (platform) {
    case 'darwin': {
      const dmgAssets = safeAssets.filter((asset) => asset.name.toLowerCase().endsWith('.dmg'));
      if (normalizedArch.length > 0) {
        const archMatch = dmgAssets.find((asset) =>
          asset.name.toLowerCase().includes(normalizedArch),
        );
        if (archMatch !== undefined) {
          return archMatch;
        }
      }
      if (dmgAssets[0] !== undefined) {
        return dmgAssets[0];
      }
      const zipAsset = safeAssets.find((asset) => asset.name.toLowerCase().endsWith('.zip'));
      return zipAsset ?? null;
    }

    case 'win32': {
      const exeAsset = safeAssets.find((asset) => asset.name.toLowerCase().endsWith('.exe'));
      return exeAsset ?? null;
    }

    case 'linux': {
      const appImageAsset = safeAssets.find((asset) =>
        asset.name.toLowerCase().endsWith('.appimage'),
      );
      if (appImageAsset !== undefined) {
        return appImageAsset;
      }
      const debAsset = safeAssets.find((asset) => asset.name.toLowerCase().endsWith('.deb'));
      return debAsset ?? null;
    }

    default:
      return null;
  }
}

/**
 * Selects the best macOS `.zip` release asset for in-app auto-installation.
 * Filters out `.blockmap` files and any assets with disallowed download URLs.
 */
export function selectMacZipAsset(
  assets: readonly GitHubReleaseAsset[],
  arch: string,
): GitHubReleaseAsset | null {
  const safeZipAssets = assets.filter(
    (asset) =>
      !asset.name.toLowerCase().endsWith('.blockmap') &&
      asset.name.toLowerCase().endsWith('.zip') &&
      isAllowedGitHubDownloadUrl(asset.browser_download_url),
  );

  if (safeZipAssets.length === 0) {
    return null;
  }

  const normalizedArch = arch.trim().toLowerCase();
  if (normalizedArch.length > 0) {
    const archMatch = safeZipAssets.find((asset) =>
      asset.name.toLowerCase().includes(normalizedArch),
    );
    if (archMatch !== undefined) {
      return archMatch;
    }
  }

  return safeZipAssets[0] ?? null;
}

/**
 * Selects the `SHA256SUMS.txt` checksum manifest asset (case-insensitive)
 * if present and hosted on an allowed GitHub download URL.
 */
export function selectChecksumAsset(
  assets: readonly GitHubReleaseAsset[],
): GitHubReleaseAsset | null {
  const match = assets.find(
    (asset) =>
      asset.name.toLowerCase() === 'sha256sums.txt' &&
      isAllowedGitHubDownloadUrl(asset.browser_download_url),
  );
  return match ?? null;
}

function sanitizeReleaseNotes(body: string | null | undefined): string | null {
  if (body === null || body === undefined) {
    return null;
  }

  const trimmed = body.trim();
  if (trimmed.length === 0) {
    return null;
  }

  if (trimmed.length <= MAX_RELEASE_NOTES_LENGTH) {
    return trimmed;
  }

  return trimmed.slice(0, MAX_RELEASE_NOTES_LENGTH);
}

/**
 * Checks the GitHub Releases API for the latest release and determines whether
 * a newer version is available for the current platform and architecture.
 */
export async function checkForGitHubUpdate(
  options: CheckForGitHubUpdateOptions,
): Promise<UpdateCheckResult> {
  const owner = options.owner ?? DEFAULT_GITHUB_OWNER;
  const repo = options.repo ?? DEFAULT_GITHUB_REPO;
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const now = options.now ?? (() => new Date());
  const timeoutMs = options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;

  const normalizedCurrent = normalizeVersion(options.currentVersion);
  const fallbackReleaseUrl = `https://github.com/${owner}/${repo}/releases`;
  const apiUrl = `https://api.github.com/repos/${owner}/${repo}/releases/latest`;

  let response: Response;
  try {
    response = await fetchImpl(apiUrl, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': `WorldPass/${normalizedCurrent}`,
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new WorldPassError(
      'UPDATE_CHECK_FAILED',
      `Failed to contact GitHub Releases API: ${detail}`,
      { cause: error },
    );
  }

  if (response.status === 404) {
    return {
      currentVersion: normalizedCurrent,
      latestVersion: normalizedCurrent,
      updateAvailable: false,
      noReleaseFound: true,
      releaseUrl: fallbackReleaseUrl,
      downloadUrl: null,
      assetName: null,
      autoInstallAssetUrl: null,
      autoInstallAssetName: null,
      checksumUrl: null,
      releaseNotes: null,
      publishedAt: null,
      checkedAt: now().toISOString(),
    };
  }

  if (!response.ok) {
    const statusLabel = `${response.status} ${response.statusText}`.trim();
    if (
      response.status === 429 ||
      (response.status === 403 && response.headers.get('x-ratelimit-remaining') === '0')
    ) {
      throw new WorldPassError(
        'UPDATE_CHECK_FAILED',
        `GitHub API rate limit reached (HTTP ${statusLabel}). Try again later.`,
      );
    }
    throw new WorldPassError(
      'UPDATE_CHECK_FAILED',
      `GitHub Releases API request failed with HTTP ${statusLabel}`,
    );
  }

  let rawJson: unknown;
  try {
    rawJson = await response.json();
  } catch (error: unknown) {
    throw new WorldPassError(
      'UPDATE_CHECK_FAILED',
      'Failed to parse GitHub Releases API response as JSON',
      { cause: error },
    );
  }

  const parsed = githubReleaseResponseSchema.safeParse(rawJson);
  if (!parsed.success) {
    throw new WorldPassError(
      'UPDATE_CHECK_FAILED',
      `Invalid GitHub Releases API response payload: ${parsed.error.message}`,
      { cause: parsed.error },
    );
  }

  const release = parsed.data;
  const latestVersion = normalizeVersion(release.tag_name);
  const releaseUrl =
    release.html_url !== undefined && isAllowedGitHubDownloadUrl(release.html_url)
      ? release.html_url
      : fallbackReleaseUrl;

  const selectedAsset = selectPlatformAsset(release.assets, platform, arch);
  const autoInstallAsset = platform === 'darwin' ? selectMacZipAsset(release.assets, arch) : null;
  const checksumAsset = selectChecksumAsset(release.assets);
  const publishedAt =
    release.published_at !== null &&
    release.published_at !== undefined &&
    release.published_at.trim().length > 0
      ? release.published_at
      : null;

  return {
    currentVersion: normalizedCurrent,
    latestVersion,
    updateAvailable: compareSemver(normalizedCurrent, latestVersion) < 0,
    noReleaseFound: false,
    releaseUrl,
    downloadUrl: selectedAsset?.browser_download_url ?? null,
    assetName: selectedAsset?.name ?? null,
    autoInstallAssetUrl: autoInstallAsset?.browser_download_url ?? null,
    autoInstallAssetName: autoInstallAsset?.name ?? null,
    checksumUrl: checksumAsset?.browser_download_url ?? null,
    releaseNotes: sanitizeReleaseNotes(release.body),
    publishedAt,
    checkedAt: now().toISOString(),
  };
}
