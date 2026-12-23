import { describe, expect, it } from 'vitest';
import {
  assertValidSnapshotId,
  assertValidWorldId,
  getLockKey,
  getMetadataKey,
  getSnapshotArchiveKey,
  getSnapshotManifestKey,
  getSnapshotsPrefix,
  getWorldPrefix,
  isValidSnapshotId,
  isValidWorldId,
  ValidationError,
  WorldPassError,
} from '../../src/shared';

describe('worldId validation', () => {
  it('accepts valid lowercase alphanumeric slugs with hyphens', () => {
    const valid = ['a', '0', 'my-world', 'smp-2026', 'a'.repeat(63), 'a1-b2-c3'];
    for (const id of valid) {
      expect(isValidWorldId(id)).toBe(true);
      expect(assertValidWorldId(id)).toBe(id);
    }
  });

  it('rejects empty, uppercase, leading hyphen, invalid chars, and over-length slugs', () => {
    const invalid = [
      '',
      '-world',
      'MyWorld',
      'world_1',
      'world.1',
      'world/1',
      'world\\1',
      '../world',
      'world space',
      'a'.repeat(64),
    ];
    for (const id of invalid) {
      expect(isValidWorldId(id)).toBe(false);
      expect(() => assertValidWorldId(id)).toThrowError(ValidationError);
      try {
        assertValidWorldId(id);
      } catch (err) {
        expect(err).toBeInstanceOf(WorldPassError);
        expect((err as WorldPassError).code).toBe('VALIDATION_ERROR');
      }
    }
  });
});

describe('snapshotId validation', () => {
  it('accepts valid path-safe snapshot IDs', () => {
    const valid = ['a', 'snap-1', '2026-12-23T00_00_00Z.v1', 'A'.repeat(127), 'e1.2_3-4'];
    for (const id of valid) {
      expect(isValidSnapshotId(id)).toBe(true);
      expect(assertValidSnapshotId(id)).toBe(id);
    }
  });

  it('rejects slashes, backslashes, double dots, leading symbols, empty, and over-length IDs', () => {
    const invalid = [
      '',
      '.hidden',
      '-leading',
      '_leading',
      'a/b',
      'a\\b',
      '..',
      'a..b',
      'snap..1',
      '../escape',
      'a b',
      'a'.repeat(128),
    ];
    for (const id of invalid) {
      expect(isValidSnapshotId(id)).toBe(false);
      expect(() => assertValidSnapshotId(id)).toThrowError(ValidationError);
    }
  });
});

describe('R2 object key builders', () => {
  it('builds exact multi-world bucket keys', () => {
    expect(getWorldPrefix('smp-2026')).toBe('worlds/smp-2026/');
    expect(getSnapshotsPrefix('smp-2026')).toBe('worlds/smp-2026/snapshots/');
    expect(getLockKey('smp-2026')).toBe('worlds/smp-2026/lock.json');
    expect(getMetadataKey('smp-2026')).toBe('worlds/smp-2026/metadata.json');
    expect(getSnapshotManifestKey('smp-2026')).toBe('worlds/smp-2026/snapshots/manifest.json');
    expect(getSnapshotArchiveKey('smp-2026', 'snap-0001')).toBe(
      'worlds/smp-2026/snapshots/snap-0001.tar.gz',
    );
  });

  it('throws ValidationError instead of sanitizing invalid IDs', () => {
    expect(() => getWorldPrefix('../other')).toThrowError(ValidationError);
    expect(() => getSnapshotsPrefix('BAD')).toThrowError(ValidationError);
    expect(() => getLockKey('a/b')).toThrowError(ValidationError);
    expect(() => getMetadataKey('a\\b')).toThrowError(ValidationError);
    expect(() => getSnapshotManifestKey('')).toThrowError(ValidationError);
    expect(() => getSnapshotArchiveKey('smp-2026', 'bad..id')).toThrowError(ValidationError);
    expect(() => getSnapshotArchiveKey('smp-2026', 'dir/snap')).toThrowError(ValidationError);
    expect(() => getSnapshotArchiveKey('BAD', 'snap-1')).toThrowError(ValidationError);
  });
});
