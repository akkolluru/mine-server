import { describe, expect, it } from 'vitest';
import { WorldPassError } from '../../src/shared/errors';
import { InMemoryStorageAdapter } from '../../src/main/storage';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

describe('InMemoryStorageAdapter', () => {
  it('supports put, get, head, and delete lifecycle', async () => {
    const adapter = new InMemoryStorageAdapter({
      now: () => new Date('2026-12-23T04:00:00.000Z'),
    });

    const payload = encoder.encode('{"epoch":1}');
    const putResult = await adapter.putObject('worlds/alpha/lock.json', payload, {
      contentType: 'application/json',
    });

    expect(putResult.etag).toMatch(/^[a-f0-9]{64}$/);
    expect(putResult.serverDate.toISOString()).toBe('2026-12-23T04:00:00.000Z');

    const headResult = await adapter.headObject('worlds/alpha/lock.json');
    expect(headResult.etag).toBe(putResult.etag);
    expect(headResult.contentLength).toBe(payload.byteLength);
    expect(headResult.contentType).toBe('application/json');

    const getResult = await adapter.getObject('worlds/alpha/lock.json');
    expect(getResult.etag).toBe(putResult.etag);
    expect(getResult.contentType).toBe('application/json');
    expect(decoder.decode(getResult.body)).toBe('{"epoch":1}');

    const deleteResult = await adapter.deleteObject('worlds/alpha/lock.json');
    expect(deleteResult.serverDate.toISOString()).toBe('2026-12-23T04:00:00.000Z');

    await expect(adapter.getObject('worlds/alpha/lock.json')).rejects.toMatchObject({
      code: 'STORAGE_NOT_FOUND',
    });
    await expect(adapter.headObject('worlds/alpha/lock.json')).rejects.toMatchObject({
      code: 'STORAGE_NOT_FOUND',
    });
  });

  it('copies bytes on write and read to prevent mutation aliasing', async () => {
    const adapter = new InMemoryStorageAdapter();
    const original = new Uint8Array([1, 2, 3, 4]);

    await adapter.putObject('worlds/alpha/data.bin', original);
    original[0] = 99;

    const firstRead = await adapter.getObject('worlds/alpha/data.bin');
    expect(Array.from(firstRead.body)).toEqual([1, 2, 3, 4]);

    firstRead.body[1] = 88;

    const secondRead = await adapter.getObject('worlds/alpha/data.bin');
    expect(Array.from(secondRead.body)).toEqual([1, 2, 3, 4]);
  });

  it('enforces ifNoneMatch: "*" semantics', async () => {
    const adapter = new InMemoryStorageAdapter();

    await adapter.putObject('worlds/alpha/lock.json', encoder.encode('first'), {
      ifNoneMatch: '*',
    });

    await expect(
      adapter.putObject('worlds/alpha/lock.json', encoder.encode('second'), {
        ifNoneMatch: '*',
      }),
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof WorldPassError && err.code === 'STORAGE_PRECONDITION_FAILED',
    );
  });

  it('enforces ifMatch with both unquoted and quoted ETags', async () => {
    const adapter = new InMemoryStorageAdapter();

    await expect(
      adapter.putObject('worlds/alpha/lock.json', encoder.encode('missing'), {
        ifMatch: 'abc123',
      }),
    ).rejects.toMatchObject({ code: 'STORAGE_PRECONDITION_FAILED' });

    const first = await adapter.putObject('worlds/alpha/lock.json', encoder.encode('v1'));

    const second = await adapter.putObject('worlds/alpha/lock.json', encoder.encode('v2'), {
      ifMatch: `"${first.etag}"`,
    });
    expect(second.etag).not.toBe(first.etag);

    const third = await adapter.putObject('worlds/alpha/lock.json', encoder.encode('v3'), {
      ifMatch: second.etag,
    });
    expect(third.etag).not.toBe(second.etag);

    await expect(
      adapter.putObject('worlds/alpha/lock.json', encoder.encode('stale'), {
        ifMatch: first.etag,
      }),
    ).rejects.toMatchObject({ code: 'STORAGE_PRECONDITION_FAILED' });
  });

  it('lists objects by prefix in deterministic sorted order with pagination simulation', async () => {
    const adapter = new InMemoryStorageAdapter({ pageSize: 2 });

    await adapter.putObject('worlds/alpha/snapshots/03.tar.gz', encoder.encode('ccc'));
    await adapter.putObject('worlds/beta/lock.json', encoder.encode('b'));
    await adapter.putObject('worlds/alpha/snapshots/01.tar.gz', encoder.encode('a'));
    await adapter.putObject('worlds/alpha/snapshots/04.tar.gz', encoder.encode('dddd'));
    await adapter.putObject('worlds/alpha/snapshots/02.tar.gz', encoder.encode('bb'));
    await adapter.putObject('worlds/alpha/lock.json', encoder.encode('l'));

    const listed = await adapter.listObjects('worlds/alpha/snapshots/');
    expect(listed.keys.map((k) => k.key)).toEqual([
      'worlds/alpha/snapshots/01.tar.gz',
      'worlds/alpha/snapshots/02.tar.gz',
      'worlds/alpha/snapshots/03.tar.gz',
      'worlds/alpha/snapshots/04.tar.gz',
    ]);
    expect(listed.keys.map((k) => k.sizeBytes)).toEqual([1, 2, 3, 4]);
    for (const item of listed.keys) {
      expect(item.etag).toMatch(/^[a-f0-9]{64}$/);
      expect(item.lastModified).toBeInstanceOf(Date);
    }

    const empty = await adapter.listObjects('worlds/gamma/');
    expect(empty.keys).toEqual([]);
  });

  it('treats deleteObject as idempotent', async () => {
    const adapter = new InMemoryStorageAdapter();
    await expect(adapter.deleteObject('worlds/alpha/does-not-exist')).resolves.toMatchObject({
      serverDate: expect.any(Date),
    });
  });

  it('uses injectable clock and returns fresh Date instances', async () => {
    let currentMs = Date.parse('2026-12-23T05:00:00.000Z');
    const adapter = new InMemoryStorageAdapter({ now: () => new Date(currentMs) });

    const t1 = await adapter.getServerTime();
    expect(t1.toISOString()).toBe('2026-12-23T05:00:00.000Z');
    t1.setUTCFullYear(1999);

    currentMs += 60_000;
    const t2 = await adapter.getServerTime();
    expect(t2.toISOString()).toBe('2026-12-23T05:01:00.000Z');
  });

  it('rejects non-positive pageSize', () => {
    expect(() => new InMemoryStorageAdapter({ pageSize: 0 })).toThrowError(WorldPassError);
    expect(() => new InMemoryStorageAdapter({ pageSize: -3 })).toThrowError(WorldPassError);
  });
});
