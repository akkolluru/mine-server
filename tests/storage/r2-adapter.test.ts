import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
} from '@aws-sdk/client-s3';
import { WorldPassError } from '../../src/shared/errors';

const s3ClientCtorSpy = vi.fn();
const middlewareAddSpy = vi.fn();

vi.mock('@aws-sdk/client-s3', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@aws-sdk/client-s3')>();
  class MockS3Client {
    middlewareStack = { add: middlewareAddSpy };
    constructor(config: unknown) {
      s3ClientCtorSpy(config);
    }
    send = vi.fn();
  }
  return {
    ...actual,
    S3Client: MockS3Client,
  };
});

import { R2StorageAdapter, type S3ClientLike } from '../../src/main/storage';

const SERVER_DATE_RFC = 'Wed, 23 Dec 2026 04:00:00 GMT';
const SERVER_DATE = new Date(SERVER_DATE_RFC);

function createMockClient(impl: S3ClientLike['send']): S3ClientLike {
  return { send: vi.fn(impl) };
}

describe('R2StorageAdapter', () => {
  beforeEach(() => {
    s3ClientCtorSpy.mockClear();
    middlewareAddSpy.mockClear();
  });

  it('configures default S3Client for Cloudflare R2 and attaches Date header middleware', () => {
    new R2StorageAdapter({
      accountId: 'acc123',
      bucket: 'worldpass-bucket',
      accessKeyId: 'AKIAEXAMPLE',
      secretAccessKey: 'SECRETEXAMPLE',
    });

    expect(s3ClientCtorSpy).toHaveBeenCalledTimes(1);
    expect(s3ClientCtorSpy).toHaveBeenCalledWith({
      region: 'auto',
      endpoint: 'https://acc123.r2.cloudflarestorage.com',
      forcePathStyle: false,
      credentials: {
        accessKeyId: 'AKIAEXAMPLE',
        secretAccessKey: 'SECRETEXAMPLE',
      },
    });
    expect(middlewareAddSpy).toHaveBeenCalledTimes(1);
    expect(middlewareAddSpy).toHaveBeenCalledWith(
      expect.any(Function),
      expect.objectContaining({
        name: 'worldpassCaptureHttpDate',
        step: 'deserialize',
      }),
    );
  });

  it('forwards conditional headers and normalizes quoted ETags on putObject', async () => {
    const send = vi.fn<S3ClientLike['send']>(async () => ({
      ETag: '"etag-v2"',
      $metadata: { httpHeaders: { Date: SERVER_DATE_RFC } },
    }));
    const adapter = new R2StorageAdapter({
      accountId: 'acc123',
      bucket: 'my-bucket',
      accessKeyId: 'id',
      secretAccessKey: 'secret',
      client: { send },
    });

    const body = new TextEncoder().encode('hello');
    const result = await adapter.putObject('worlds/alpha/lock.json', body, {
      contentType: 'application/json',
      ifMatch: 'etag-v1',
      ifNoneMatch: '*',
    });

    expect(result.etag).toBe('etag-v2');
    expect(result.serverDate.getTime()).toBe(SERVER_DATE.getTime());

    const sentCommand = send.mock.calls[0]?.[0] as PutObjectCommand;
    expect(sentCommand).toBeInstanceOf(PutObjectCommand);
    expect(sentCommand.input).toEqual({
      Bucket: 'my-bucket',
      Key: 'worlds/alpha/lock.json',
      Body: body,
      ContentType: 'application/json',
      IfMatch: '"etag-v1"',
      IfNoneMatch: '*',
    });
  });

  it('reads body, metadata, and normalized ETag on getObject and headObject', async () => {
    const bytes = new Uint8Array([10, 20, 30]);
    const client = createMockClient(async (command) => {
      if (command instanceof GetObjectCommand) {
        return {
          Body: { transformToByteArray: async () => bytes },
          ETag: '"abc123"',
          ContentType: 'application/octet-stream',
          $response: { headers: { date: SERVER_DATE_RFC } },
        };
      }
      if (command instanceof HeadObjectCommand) {
        return {
          ETag: '"abc123"',
          ContentLength: 3,
          ContentType: 'application/octet-stream',
          $metadata: { httpHeaders: { date: SERVER_DATE_RFC } },
        };
      }
      throw new Error('Unexpected command');
    });

    const adapter = new R2StorageAdapter({
      accountId: 'acc123',
      bucket: 'my-bucket',
      accessKeyId: 'id',
      secretAccessKey: 'secret',
      client,
    });

    const getResult = await adapter.getObject('worlds/alpha/file.bin');
    expect(getResult.body).toEqual(bytes);
    expect(getResult.etag).toBe('abc123');
    expect(getResult.contentType).toBe('application/octet-stream');
    expect(getResult.serverDate.getTime()).toBe(SERVER_DATE.getTime());

    const headResult = await adapter.headObject('worlds/alpha/file.bin');
    expect(headResult.etag).toBe('abc123');
    expect(headResult.contentLength).toBe(3);
    expect(headResult.contentType).toBe('application/octet-stream');
    expect(headResult.serverDate.getTime()).toBe(SERVER_DATE.getTime());
  });

  it('paginates listObjects via ContinuationToken', async () => {
    const lm1 = new Date('2026-12-23T01:00:00.000Z');
    const lm2 = new Date('2026-12-23T02:00:00.000Z');
    const send = vi
      .fn()
      .mockResolvedValueOnce({
        Contents: [{ Key: 'worlds/a/1.tar.gz', Size: 100, ETag: '"e1"', LastModified: lm1 }],
        IsTruncated: true,
        NextContinuationToken: 'page-2',
        $metadata: { httpHeaders: { date: SERVER_DATE_RFC } },
      })
      .mockResolvedValueOnce({
        Contents: [{ Key: 'worlds/a/2.tar.gz', Size: 200, ETag: '"e2"', LastModified: lm2 }],
        IsTruncated: false,
        $metadata: { httpHeaders: { date: 'Wed, 23 Dec 2026 04:00:05 GMT' } },
      });

    const adapter = new R2StorageAdapter({
      accountId: 'acc123',
      bucket: 'my-bucket',
      accessKeyId: 'id',
      secretAccessKey: 'secret',
      client: { send },
    });

    const result = await adapter.listObjects('worlds/a/');
    expect(send).toHaveBeenCalledTimes(2);
    expect(
      (send.mock.calls[0]?.[0] as ListObjectsV2Command).input.ContinuationToken,
    ).toBeUndefined();
    expect((send.mock.calls[1]?.[0] as ListObjectsV2Command).input.ContinuationToken).toBe(
      'page-2',
    );
    expect(result.keys).toEqual([
      { key: 'worlds/a/1.tar.gz', sizeBytes: 100, etag: 'e1', lastModified: lm1 },
      { key: 'worlds/a/2.tar.gz', sizeBytes: 200, etag: 'e2', lastModified: lm2 },
    ]);
    expect(result.serverDate.toISOString()).toBe('2026-12-23T04:00:05.000Z');
  });

  it('extracts serverDate from HeadBucketCommand on getServerTime and DeleteObjectCommand on deleteObject', async () => {
    const client = createMockClient(async (command) => {
      if (command instanceof HeadBucketCommand || command instanceof DeleteObjectCommand) {
        return { $metadata: { httpHeaders: { Date: SERVER_DATE_RFC } } };
      }
      throw new Error('Unexpected command');
    });

    const adapter = new R2StorageAdapter({
      accountId: 'acc123',
      bucket: 'my-bucket',
      accessKeyId: 'id',
      secretAccessKey: 'secret',
      client,
    });

    const time = await adapter.getServerTime();
    expect(time.getTime()).toBe(SERVER_DATE.getTime());

    const deleted = await adapter.deleteObject('worlds/a/old.tar.gz');
    expect(deleted.serverDate.getTime()).toBe(SERVER_DATE.getTime());
  });

  it('throws STORAGE_ERROR when HTTP Date header is missing (never falls back to local clock)', async () => {
    const client = createMockClient(async () => ({
      $metadata: { httpStatusCode: 200 },
    }));
    const adapter = new R2StorageAdapter({
      accountId: 'acc123',
      bucket: 'my-bucket',
      accessKeyId: 'id',
      secretAccessKey: 'secret',
      client,
    });

    await expect(adapter.getServerTime()).rejects.toSatisfy(
      (err: unknown) => err instanceof WorldPassError && err.code === 'STORAGE_ERROR',
    );
  });

  it('maps timeout aborts to STORAGE_TIMEOUT', async () => {
    const client = createMockClient(
      async (_command, options) =>
        new Promise((_resolve, reject) => {
          options?.abortSignal?.addEventListener('abort', () => {
            reject(options.abortSignal?.reason ?? new Error('aborted'));
          });
        }),
    );

    const adapter = new R2StorageAdapter({
      accountId: 'acc123',
      bucket: 'my-bucket',
      accessKeyId: 'id',
      secretAccessKey: 'secret',
      defaultTimeoutMs: 25,
      client,
    });

    await expect(adapter.getServerTime()).rejects.toSatisfy(
      (err: unknown) => err instanceof WorldPassError && err.code === 'STORAGE_TIMEOUT',
    );
  });

  it('propagates caller AbortSignal cancellation', async () => {
    const caller = new AbortController();
    const client = createMockClient(
      async (_command, options) =>
        new Promise((_resolve, reject) => {
          options?.abortSignal?.addEventListener('abort', () => {
            reject(options.abortSignal?.reason ?? new Error('caller aborted'));
          });
        }),
    );

    const adapter = new R2StorageAdapter({
      accountId: 'acc123',
      bucket: 'my-bucket',
      accessKeyId: 'id',
      secretAccessKey: 'secret',
      defaultTimeoutMs: 5_000,
      client,
    });

    const promise = adapter.getServerTime({ signal: caller.signal });
    caller.abort(new Error('cancelled by user'));

    await expect(promise).rejects.toSatisfy(
      (err: unknown) => err instanceof WorldPassError && err.code === 'STORAGE_ERROR',
    );
  });

  it('maps 404, NoSuchKey, NotFound to STORAGE_NOT_FOUND', async () => {
    const cases = [
      { $metadata: { httpStatusCode: 404 }, message: 'missing 404' },
      { name: 'NoSuchKey', message: 'missing key' },
      { name: 'NotFound', message: 'not found' },
    ];

    for (const err of cases) {
      const adapter = new R2StorageAdapter({
        accountId: 'acc123',
        bucket: 'my-bucket',
        accessKeyId: 'id',
        secretAccessKey: 'secret',
        client: createMockClient(async () => {
          throw err;
        }),
      });
      await expect(adapter.getObject('missing')).rejects.toMatchObject({
        code: 'STORAGE_NOT_FOUND',
      });
    }
  });

  it('maps 412 and PreconditionFailed to STORAGE_PRECONDITION_FAILED', async () => {
    const cases = [
      { $metadata: { httpStatusCode: 412 }, message: 'precondition 412' },
      { name: 'PreconditionFailed', message: 'etag mismatch' },
    ];

    for (const err of cases) {
      const adapter = new R2StorageAdapter({
        accountId: 'acc123',
        bucket: 'my-bucket',
        accessKeyId: 'id',
        secretAccessKey: 'secret',
        client: createMockClient(async () => {
          throw err;
        }),
      });
      await expect(adapter.putObject('k', new Uint8Array([1]))).rejects.toMatchObject({
        code: 'STORAGE_PRECONDITION_FAILED',
      });
    }
  });

  it('maps unexpected errors to STORAGE_ERROR preserving cause', async () => {
    const raw = new Error('network exploded');
    const adapter = new R2StorageAdapter({
      accountId: 'acc123',
      bucket: 'my-bucket',
      accessKeyId: 'id',
      secretAccessKey: 'secret',
      client: createMockClient(async () => {
        throw raw;
      }),
    });

    await expect(adapter.getServerTime()).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof WorldPassError && err.code === 'STORAGE_ERROR' && err.cause === raw,
    );
  });
});
