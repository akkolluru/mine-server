import { describe, expect, it, vi } from 'vitest';
import { WorldPassError } from '../../src/shared/errors';
import {
  DEFAULT_GITHUB_OWNER,
  DEFAULT_GITHUB_REPO,
  checkForGitHubUpdate,
  compareSemver,
  isAllowedGitHubDownloadUrl,
  normalizeVersion,
  selectChecksumAsset,
  selectMacZipAsset,
  selectPlatformAsset,
  type GitHubReleaseAsset,
} from '../../src/main/updates';

function createJsonResponse(body: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
    ...init,
  });
}

describe('normalizeVersion', () => {
  it('trims whitespace and strips leading v/V prefix', () => {
    expect(normalizeVersion('v1.2.3')).toBe('1.2.3');
    expect(normalizeVersion('V1.2.3')).toBe('1.2.3');
    expect(normalizeVersion('  v0.1.0-beta.1  ')).toBe('0.1.0-beta.1');
    expect(normalizeVersion('2.0.0')).toBe('2.0.0');
  });
});

describe('compareSemver', () => {
  it('detects patch, minor, and major version bumps', () => {
    expect(compareSemver('0.1.0', '0.1.1')).toBe(-1);
    expect(compareSemver('0.1.9', '0.2.0')).toBe(-1);
    expect(compareSemver('0.9.9', '1.0.0')).toBe(-1);
  });

  it('handles leading v/V prefixes and equal versions', () => {
    expect(compareSemver('v1.2.3', '1.2.3')).toBe(0);
    expect(compareSemver('V1.2.3', 'v1.2.3')).toBe(0);
    expect(compareSemver('1.2.3', 'v1.2.4')).toBe(-1);
  });

  it('detects downgrades (current newer than latest)', () => {
    expect(compareSemver('1.2.4', '1.2.3')).toBe(1);
    expect(compareSemver('2.0.0', '1.9.9')).toBe(1);
  });

  it('ranks stable releases higher than prereleases for the same core version', () => {
    expect(compareSemver('1.0.0-beta.1', '1.0.0')).toBe(-1);
    expect(compareSemver('1.0.0', '1.0.0-rc.1')).toBe(1);
    expect(compareSemver('1.0.0-alpha.1', '1.0.0-alpha.2')).toBe(-1);
    expect(compareSemver('1.0.0-alpha.2', '1.0.0-alpha.10')).toBe(-1);
    expect(compareSemver('1.0.0-alpha.1', '1.0.0-beta.1')).toBe(-1);
    expect(compareSemver('1.0.0-beta.1', '1.0.0-beta.1')).toBe(0);
  });

  it('handles unparseable versions safely without throwing', () => {
    expect(compareSemver('invalid', 'invalid')).toBe(0);
    expect(compareSemver('vinvalid', 'invalid')).toBe(0);
    expect(compareSemver('alpha', 'beta')).toBe(-1);
    expect(compareSemver('beta', 'alpha')).toBe(1);
  });
});

describe('isAllowedGitHubDownloadUrl', () => {
  it('accepts HTTPS URLs on github.com and objects.githubusercontent.com', () => {
    expect(
      isAllowedGitHubDownloadUrl(
        'https://github.com/akkolluru/mine-server/releases/download/v1.0.0/WorldPass.dmg',
      ),
    ).toBe(true);
    expect(
      isAllowedGitHubDownloadUrl(
        'https://objects.githubusercontent.com/github-production-release-asset/12345',
      ),
    ).toBe(true);
  });

  it('rejects non-HTTPS schemes, embedded credentials, malformed URLs, and spoofed hosts', () => {
    expect(
      isAllowedGitHubDownloadUrl(
        'http://github.com/akkolluru/mine-server/releases/download/v1.0.0/WorldPass.dmg',
      ),
    ).toBe(false);
    expect(isAllowedGitHubDownloadUrl('file:///etc/passwd')).toBe(false);
    expect(isAllowedGitHubDownloadUrl('javascript:alert(1)')).toBe(false);
    expect(isAllowedGitHubDownloadUrl('https://user:pass@github.com/a/b')).toBe(false);
    expect(isAllowedGitHubDownloadUrl('https://token@github.com/a/b')).toBe(false);
    expect(isAllowedGitHubDownloadUrl('https://github.com.evil.com/a/b')).toBe(false);
    expect(isAllowedGitHubDownloadUrl('https://evilgithub.com/a/b')).toBe(false);
    expect(isAllowedGitHubDownloadUrl('not-a-url')).toBe(false);
  });
});

describe('selectPlatformAsset', () => {
  const sampleAssets: readonly GitHubReleaseAsset[] = [
    {
      name: 'WorldPass-1.0.0-x64.dmg',
      browser_download_url:
        'https://github.com/akkolluru/mine-server/releases/download/v1.0.0/WorldPass-1.0.0-x64.dmg',
    },
    {
      name: 'WorldPass-1.0.0-arm64.dmg',
      browser_download_url:
        'https://github.com/akkolluru/mine-server/releases/download/v1.0.0/WorldPass-1.0.0-arm64.dmg',
    },
    {
      name: 'WorldPass-1.0.0-arm64.dmg.blockmap',
      browser_download_url:
        'https://github.com/akkolluru/mine-server/releases/download/v1.0.0/WorldPass-1.0.0-arm64.dmg.blockmap',
    },
    {
      name: 'WorldPass-Setup-1.0.0.exe.blockmap',
      browser_download_url:
        'https://github.com/akkolluru/mine-server/releases/download/v1.0.0/WorldPass-Setup-1.0.0.exe.blockmap',
    },
    {
      name: 'WorldPass-Setup-1.0.0.exe',
      browser_download_url:
        'https://github.com/akkolluru/mine-server/releases/download/v1.0.0/WorldPass-Setup-1.0.0.exe',
    },
    {
      name: 'WorldPass-1.0.0.AppImage',
      browser_download_url:
        'https://github.com/akkolluru/mine-server/releases/download/v1.0.0/WorldPass-1.0.0.AppImage',
    },
    {
      name: 'WorldPass-1.0.0.deb',
      browser_download_url:
        'https://github.com/akkolluru/mine-server/releases/download/v1.0.0/WorldPass-1.0.0.deb',
    },
  ];

  it('prefers architecture-matching .dmg on macOS', () => {
    const asset = selectPlatformAsset(sampleAssets, 'darwin', 'arm64');
    expect(asset?.name).toBe('WorldPass-1.0.0-arm64.dmg');
  });

  it('falls back to any .dmg then .zip on macOS', () => {
    const dmgOnly: readonly GitHubReleaseAsset[] = [
      {
        name: 'WorldPass-1.0.0-universal.dmg',
        browser_download_url:
          'https://github.com/akkolluru/mine-server/releases/download/v1.0.0/WorldPass-1.0.0-universal.dmg',
      },
    ];
    expect(selectPlatformAsset(dmgOnly, 'darwin', 'arm64')?.name).toBe(
      'WorldPass-1.0.0-universal.dmg',
    );

    const zipOnly: readonly GitHubReleaseAsset[] = [
      {
        name: 'WorldPass-1.0.0-mac.zip',
        browser_download_url:
          'https://github.com/akkolluru/mine-server/releases/download/v1.0.0/WorldPass-1.0.0-mac.zip',
      },
    ];
    expect(selectPlatformAsset(zipOnly, 'darwin', 'arm64')?.name).toBe('WorldPass-1.0.0-mac.zip');
  });

  it('selects .exe on Windows while ignoring .exe.blockmap', () => {
    const asset = selectPlatformAsset(sampleAssets, 'win32', 'x64');
    expect(asset?.name).toBe('WorldPass-Setup-1.0.0.exe');
  });

  it('prefers .AppImage and falls back to .deb on Linux', () => {
    expect(selectPlatformAsset(sampleAssets, 'linux', 'x64')?.name).toBe(
      'WorldPass-1.0.0.AppImage',
    );

    const debOnly = sampleAssets.filter((asset) => !asset.name.endsWith('.AppImage'));
    expect(selectPlatformAsset(debOnly, 'linux', 'x64')?.name).toBe('WorldPass-1.0.0.deb');
  });

  it('filters out assets with unsafe download URLs', () => {
    const unsafeAssets: readonly GitHubReleaseAsset[] = [
      {
        name: 'WorldPass-1.0.0-arm64.dmg',
        browser_download_url: 'https://evil.example.com/WorldPass-1.0.0-arm64.dmg',
      },
      {
        name: 'WorldPass-1.0.0-x64.dmg',
        browser_download_url: 'http://github.com/akkolluru/mine-server/WorldPass-1.0.0-x64.dmg',
      },
    ];
    expect(selectPlatformAsset(unsafeAssets, 'darwin', 'arm64')).toBeNull();
  });

  it('returns null for unsupported platforms', () => {
    expect(selectPlatformAsset(sampleAssets, 'freebsd', 'x64')).toBeNull();
  });
});

describe('selectMacZipAsset', () => {
  const zipAssets: readonly GitHubReleaseAsset[] = [
    {
      name: 'WorldPass-1.0.0-x64-mac.zip',
      browser_download_url:
        'https://github.com/akkolluru/mine-server/releases/download/v1.0.0/WorldPass-1.0.0-x64-mac.zip',
    },
    {
      name: 'WorldPass-1.0.0-arm64-mac.zip.blockmap',
      browser_download_url:
        'https://github.com/akkolluru/mine-server/releases/download/v1.0.0/WorldPass-1.0.0-arm64-mac.zip.blockmap',
    },
    {
      name: 'WorldPass-1.0.0-arm64-mac.zip',
      browser_download_url:
        'https://github.com/akkolluru/mine-server/releases/download/v1.0.0/WorldPass-1.0.0-arm64-mac.zip',
    },
    {
      name: 'WorldPass-1.0.0-arm64.dmg',
      browser_download_url:
        'https://github.com/akkolluru/mine-server/releases/download/v1.0.0/WorldPass-1.0.0-arm64.dmg',
    },
  ];

  it('selects architecture-matching .zip while ignoring .blockmap and .dmg', () => {
    expect(selectMacZipAsset(zipAssets, 'arm64')?.name).toBe('WorldPass-1.0.0-arm64-mac.zip');
    expect(selectMacZipAsset(zipAssets, 'x64')?.name).toBe('WorldPass-1.0.0-x64-mac.zip');
  });

  it('falls back to the first valid .zip when arch does not match', () => {
    expect(selectMacZipAsset(zipAssets, 'universal')?.name).toBe('WorldPass-1.0.0-x64-mac.zip');
  });

  it('filters out .zip assets with disallowed download URLs', () => {
    const unsafe: readonly GitHubReleaseAsset[] = [
      {
        name: 'WorldPass-1.0.0-arm64-mac.zip',
        browser_download_url: 'https://evil.example.com/WorldPass-1.0.0-arm64-mac.zip',
      },
    ];
    expect(selectMacZipAsset(unsafe, 'arm64')).toBeNull();
  });
});

describe('selectChecksumAsset', () => {
  it('finds SHA256SUMS.txt case-insensitively on allowed GitHub URLs', () => {
    const assets: readonly GitHubReleaseAsset[] = [
      {
        name: 'sha256sums.txt',
        browser_download_url:
          'https://github.com/akkolluru/mine-server/releases/download/v1.0.0/sha256sums.txt',
      },
    ];
    expect(selectChecksumAsset(assets)?.name).toBe('sha256sums.txt');
  });

  it('rejects SHA256SUMS.txt hosted on disallowed domains', () => {
    const assets: readonly GitHubReleaseAsset[] = [
      {
        name: 'SHA256SUMS.txt',
        browser_download_url: 'https://evil.example.com/SHA256SUMS.txt',
      },
    ];
    expect(selectChecksumAsset(assets)).toBeNull();
  });
});

describe('checkForGitHubUpdate', () => {
  const fixedNow = (): Date => new Date('2026-05-01T12:00:00.000Z');

  it('returns updateAvailable=true when a newer release is found and sends expected headers', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      createJsonResponse({
        tag_name: 'v0.2.0',
        html_url: 'https://github.com/akkolluru/mine-server/releases/tag/v0.2.0',
        body: '  ## Highlights\n- Added automatic update checks.  ',
        published_at: '2026-05-01T10:00:00Z',
        assets: [
          {
            name: 'WorldPass-0.2.0-arm64.dmg',
            browser_download_url:
              'https://github.com/akkolluru/mine-server/releases/download/v0.2.0/WorldPass-0.2.0-arm64.dmg',
          },
          {
            name: 'WorldPass-0.2.0-arm64-mac.zip',
            browser_download_url:
              'https://github.com/akkolluru/mine-server/releases/download/v0.2.0/WorldPass-0.2.0-arm64-mac.zip',
          },
          {
            name: 'SHA256SUMS.txt',
            browser_download_url:
              'https://github.com/akkolluru/mine-server/releases/download/v0.2.0/SHA256SUMS.txt',
          },
        ],
      }),
    );

    const result = await checkForGitHubUpdate({
      currentVersion: 'v0.1.0',
      platform: 'darwin',
      arch: 'arm64',
      fetchImpl: fetchMock,
      now: fixedNow,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [calledUrl, calledInit] = fetchMock.mock.calls[0] ?? [];
    expect(calledUrl).toBe(
      `https://api.github.com/repos/${DEFAULT_GITHUB_OWNER}/${DEFAULT_GITHUB_REPO}/releases/latest`,
    );
    expect(calledInit?.headers).toEqual({
      Accept: 'application/vnd.github+json',
      'User-Agent': 'WorldPass/0.1.0',
    });
    expect(calledInit?.signal).toBeInstanceOf(AbortSignal);

    expect(result).toEqual({
      currentVersion: '0.1.0',
      latestVersion: '0.2.0',
      updateAvailable: true,
      noReleaseFound: false,
      releaseUrl: 'https://github.com/akkolluru/mine-server/releases/tag/v0.2.0',
      downloadUrl:
        'https://github.com/akkolluru/mine-server/releases/download/v0.2.0/WorldPass-0.2.0-arm64.dmg',
      assetName: 'WorldPass-0.2.0-arm64.dmg',
      autoInstallAssetUrl:
        'https://github.com/akkolluru/mine-server/releases/download/v0.2.0/WorldPass-0.2.0-arm64-mac.zip',
      autoInstallAssetName: 'WorldPass-0.2.0-arm64-mac.zip',
      checksumUrl:
        'https://github.com/akkolluru/mine-server/releases/download/v0.2.0/SHA256SUMS.txt',
      releaseNotes: '## Highlights\n- Added automatic update checks.',
      publishedAt: '2026-05-01T10:00:00Z',
      checkedAt: '2026-05-01T12:00:00.000Z',
    });
  });

  it('returns updateAvailable=false when already up to date and truncates long release notes', async () => {
    const longNotes = 'A'.repeat(2_500);
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      createJsonResponse({
        tag_name: 'v0.2.0',
        html_url: 'https://evil.example.com/phishing',
        body: longNotes,
        published_at: '2026-05-01T10:00:00Z',
        assets: [],
      }),
    );

    const result = await checkForGitHubUpdate({
      currentVersion: '0.2.0',
      platform: 'darwin',
      arch: 'arm64',
      fetchImpl: fetchMock,
      now: fixedNow,
    });

    expect(result.updateAvailable).toBe(false);
    expect(result.releaseUrl).toBe(
      `https://github.com/${DEFAULT_GITHUB_OWNER}/${DEFAULT_GITHUB_REPO}/releases`,
    );
    expect(result.releaseNotes).toHaveLength(2_000);
    expect(result.downloadUrl).toBeNull();
    expect(result.assetName).toBeNull();
    expect(result.autoInstallAssetUrl).toBeNull();
    expect(result.autoInstallAssetName).toBeNull();
    expect(result.checksumUrl).toBeNull();
  });

  it('sets autoInstallAsset fields to null on non-darwin platforms while preserving checksumUrl', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      createJsonResponse({
        tag_name: 'v0.2.0',
        html_url: 'https://github.com/akkolluru/mine-server/releases/tag/v0.2.0',
        body: 'Release notes',
        published_at: '2026-05-01T10:00:00Z',
        assets: [
          {
            name: 'WorldPass-0.2.0-arm64-mac.zip',
            browser_download_url:
              'https://github.com/akkolluru/mine-server/releases/download/v0.2.0/WorldPass-0.2.0-arm64-mac.zip',
          },
          {
            name: 'WorldPass-Setup-0.2.0.exe',
            browser_download_url:
              'https://github.com/akkolluru/mine-server/releases/download/v0.2.0/WorldPass-Setup-0.2.0.exe',
          },
          {
            name: 'SHA256SUMS.txt',
            browser_download_url:
              'https://github.com/akkolluru/mine-server/releases/download/v0.2.0/SHA256SUMS.txt',
          },
        ],
      }),
    );

    const result = await checkForGitHubUpdate({
      currentVersion: '0.1.0',
      platform: 'win32',
      arch: 'x64',
      fetchImpl: fetchMock,
      now: fixedNow,
    });

    expect(result.assetName).toBe('WorldPass-Setup-0.2.0.exe');
    expect(result.autoInstallAssetUrl).toBeNull();
    expect(result.autoInstallAssetName).toBeNull();
    expect(result.checksumUrl).toBe(
      'https://github.com/akkolluru/mine-server/releases/download/v0.2.0/SHA256SUMS.txt',
    );
  });

  it('handles 404 cleanly when no releases have been published yet', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response('Not Found', { status: 404, statusText: 'Not Found' }));

    const result = await checkForGitHubUpdate({
      currentVersion: '0.1.0',
      owner: 'custom-owner',
      repo: 'custom-repo',
      fetchImpl: fetchMock,
      now: fixedNow,
    });

    expect(result).toEqual({
      currentVersion: '0.1.0',
      latestVersion: '0.1.0',
      updateAvailable: false,
      noReleaseFound: true,
      releaseUrl: 'https://github.com/custom-owner/custom-repo/releases',
      downloadUrl: null,
      assetName: null,
      autoInstallAssetUrl: null,
      autoInstallAssetName: null,
      checksumUrl: null,
      releaseNotes: null,
      publishedAt: null,
      checkedAt: '2026-05-01T12:00:00.000Z',
    });
  });

  it('throws WorldPassError with UPDATE_CHECK_FAILED on 403 and 500 responses', async () => {
    for (const status of [403, 500]) {
      const fetchMock = vi
        .fn<typeof fetch>()
        .mockResolvedValue(new Response('Error', { status, statusText: 'Failed' }));

      await expect(
        checkForGitHubUpdate({
          currentVersion: '0.1.0',
          fetchImpl: fetchMock,
        }),
      ).rejects.toSatisfy((error: unknown) => {
        return (
          error instanceof WorldPassError &&
          (error.code as string) === 'UPDATE_CHECK_FAILED' &&
          error.message.includes(String(status))
        );
      });
    }
  });

  it('throws rate limit WorldPassError on 429 and 403 with x-ratelimit-remaining: 0', async () => {
    const cases: Array<{ status: number; statusText: string; headers: Record<string, string> }> = [
      { status: 429, statusText: 'Too Many Requests', headers: {} },
      {
        status: 403,
        statusText: 'Forbidden',
        headers: { 'x-ratelimit-remaining': '0' },
      },
    ];

    for (const testCase of cases) {
      const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
        new Response('Rate limit exceeded', {
          status: testCase.status,
          statusText: testCase.statusText,
          headers: testCase.headers,
        }),
      );

      await expect(
        checkForGitHubUpdate({
          currentVersion: '0.1.0',
          fetchImpl: fetchMock,
        }),
      ).rejects.toSatisfy((error: unknown) => {
        return (
          error instanceof WorldPassError &&
          (error.code as string) === 'UPDATE_CHECK_FAILED' &&
          /rate limit/i.test(error.message) &&
          error.message.includes(String(testCase.status))
        );
      });
    }
  });

  it('throws WorldPassError with UPDATE_CHECK_FAILED on network failure', async () => {
    const networkError = new TypeError('fetch failed');
    const fetchMock = vi.fn<typeof fetch>().mockRejectedValue(networkError);

    await expect(
      checkForGitHubUpdate({
        currentVersion: '0.1.0',
        fetchImpl: fetchMock,
      }),
    ).rejects.toSatisfy((error: unknown) => {
      return (
        error instanceof WorldPassError &&
        (error.code as string) === 'UPDATE_CHECK_FAILED' &&
        error.cause === networkError
      );
    });
  });
});
