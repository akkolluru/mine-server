import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
} from '@aws-sdk/client-s3';
import { ValidationError, WorldPassError } from '../../src/shared/errors';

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
import { attachDateCaptureMiddleware } from '../../src/main/storage/r2-adapter';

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

  it('captures HTTP Date header via attachDateCaptureMiddleware on a real S3Client', async () => {
    const actualSdk =
      await vi.importActual<typeof import('@aws-sdk/client-s3')>('@aws-sdk/client-s3');
    const realClient = new actualSdk.S3Client({
      region: 'auto',
      endpoint: 'https://acc123.r2.cloudflarestorage.com',
      forcePathStyle: false,
      credentials: {
        accessKeyId: 'AKIAEXAMPLE',
        secretAccessKey: 'SECRETEXAMPLE',
      },
      requestHandler: {
        handle: async () => ({
          response: {
            statusCode: 200,
            headers: {
              date: SERVER_DATE_RFC,
              'content-length': '0',
            },
            body: undefined,
          },
        }),
      },
    });
    attachDateCaptureMiddleware(realClient);

    const adapter = new R2StorageAdapter({
      accountId: 'acc123',
      bucket: 'my-bucket',
      accessKeyId: 'id',
      secretAccessKey: 'secret',
      client: realClient,
    });

    const serverDate = await adapter.getServerTime();
    expect(serverDate.getTime()).toBe(SERVER_DATE.getTime());
  });

  it('bounds stalled getObject body stream with timeout and maps stream errors', async () => {
    const stallingClient = createMockClient(async () => ({
      Body: {
        transformToByteArray: () => new Promise<Uint8Array>(() => {}),
      },
      ETag: '"etag-1"',
      $metadata: { httpHeaders: { date: SERVER_DATE_RFC } },
    }));

    const stallingAdapter = new R2StorageAdapter({
      accountId: 'acc123',
      bucket: 'my-bucket',
      accessKeyId: 'id',
      secretAccessKey: 'secret',
      defaultTimeoutMs: 25,
      client: stallingClient,
    });

    await expect(stallingAdapter.getObject('worlds/alpha/slow.bin')).rejects.toSatisfy(
      (err: unknown) => err instanceof WorldPassError && err.code === 'STORAGE_TIMEOUT',
    );

    const streamFailure = new Error('stream reset');
    const failingClient = createMockClient(async () => ({
      Body: {
        transformToByteArray: async () => {
          throw streamFailure;
        },
      },
      ETag: '"etag-2"',
      $metadata: { httpHeaders: { date: SERVER_DATE_RFC } },
    }));

    const failingAdapter = new R2StorageAdapter({
      accountId: 'acc123',
      bucket: 'my-bucket',
      accessKeyId: 'id',
      secretAccessKey: 'secret',
      client: failingClient,
    });

    await expect(failingAdapter.getObject('worlds/alpha/bad.bin')).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof WorldPassError &&
        err.code === 'STORAGE_ERROR' &&
        err.cause === streamFailure,
    );
  });

  it('does not misattribute slow caller abort as STORAGE_TIMEOUT', async () => {
    const caller = new AbortController();
    const client = createMockClient(
      async () =>
        new Promise((_resolve, reject) => {
          setTimeout(() => reject(new Error('slow teardown after abort')), 60);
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

    const promise = adapter.getServerTime({ signal: caller.signal });
    caller.abort(new Error('caller cancelled'));

    await expect(promise).rejects.toSatisfy(
      (err: unknown) => err instanceof WorldPassError && err.code === 'STORAGE_ERROR',
    );

    // Wait past defaultTimeoutMs to ensure the guarded timer never triggers STORAGE_TIMEOUT.
    await new Promise((resolve) => setTimeout(resolve, 40));
  });

  it('rejects invalid accountId and bucket in constructor with ValidationError', () => {
    const badAccountIds = [
      '',
      'evil.com/path',
      'acc@evil.com',
      '-leading',
      'trailing-',
      'a'.repeat(64),
    ];
    for (const accountId of badAccountIds) {
      expect(
        () =>
          new R2StorageAdapter({
            accountId,
            bucket: 'valid-bucket',
            accessKeyId: 'id',
            secretAccessKey: 'secret',
          }),
        `accountId=${accountId}`,
      ).toThrow(ValidationError);
    }

    const badBuckets = ['', 'ab', 'UPPERCASE', 'has_underscore', 'has.dot', '-bad', 'bad-'];
    for (const bucket of badBuckets) {
      expect(
        () =>
          new R2StorageAdapter({
            accountId: 'acc123',
            bucket,
            accessKeyId: 'id',
            secretAccessKey: 'secret',
          }),
        `bucket=${bucket}`,
      ).toThrow(ValidationError);
    }
  });

  it('maps NoSuchBucket to STORAGE_ERROR (not STORAGE_NOT_FOUND) even with HTTP 404', async () => {
    const cases = [
      { name: 'NoSuchBucket', $metadata: { httpStatusCode: 404 }, message: 'bucket missing' },
      { Code: 'NoSuchBucket', $metadata: { httpStatusCode: 404 }, message: 'bucket missing' },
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
      await expect(adapter.getObject('worlds/a/lock.json')).rejects.toMatchObject({
        code: 'STORAGE_ERROR',
      });
    }
  });

  it('maps HTTP 409 and ConditionalRequestConflict to STORAGE_PRECONDITION_FAILED', async () => {
    const cases = [
      { $metadata: { httpStatusCode: 409 }, message: 'conflict 409' },
      { name: 'ConditionalRequestConflict', message: 'conditional conflict' },
      { Code: 'ConditionalRequestConflict', message: 'conditional conflict code' },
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

  it('aborts immediately without invoking client.send when caller signal is already aborted', async () => {
    const send = vi.fn<S3ClientLike['send']>();
    const adapter = new R2StorageAdapter({
      accountId: 'acc123',
      bucket: 'my-bucket',
      accessKeyId: 'id',
      secretAccessKey: 'secret',
      client: { send },
    });

    const caller = new AbortController();
    caller.abort(new Error('already aborted'));

    await expect(adapter.getServerTime({ signal: caller.signal })).rejects.toMatchObject({
      code: 'STORAGE_ERROR',
    });
    expect(send).not.toHaveBeenCalled();
  });

  it('destroys getObject Body stream on timeout abort to prevent background leaks', async () => {
    const destroy = vi.fn();
    const client = createMockClient(async () => ({
      Body: {
        transformToByteArray: () => new Promise<Uint8Array>(() => {}),
        destroy,
      },
      ETag: '"etag-leak"',
      $metadata: { httpHeaders: { date: SERVER_DATE_RFC } },
    }));

    const adapter = new R2StorageAdapter({
      accountId: 'acc123',
      bucket: 'my-bucket',
      accessKeyId: 'id',
      secretAccessKey: 'secret',
      defaultTimeoutMs: 25,
      client,
    });

    await expect(adapter.getObject('worlds/alpha/slow.bin')).rejects.toMatchObject({
      code: 'STORAGE_TIMEOUT',
    });
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it('rejects truncated listObjects without NextContinuationToken or with duplicate tokens', async () => {
    const missingTokenAdapter = new R2StorageAdapter({
      accountId: 'acc123',
      bucket: 'my-bucket',
      accessKeyId: 'id',
      secretAccessKey: 'secret',
      client: createMockClient(async () => ({
        Contents: [],
        IsTruncated: true,
        $metadata: { httpHeaders: { date: SERVER_DATE_RFC } },
      })),
    });

    await expect(missingTokenAdapter.listObjects('worlds/')).rejects.toMatchObject({
      code: 'STORAGE_ERROR',
    });

    const loopSend = vi
      .fn()
      .mockResolvedValueOnce({
        Contents: [],
        IsTruncated: true,
        NextContinuationToken: 'same-token',
        $metadata: { httpHeaders: { date: SERVER_DATE_RFC } },
      })
      .mockResolvedValueOnce({
        Contents: [],
        IsTruncated: true,
        NextContinuationToken: 'same-token',
        $metadata: { httpHeaders: { date: SERVER_DATE_RFC } },
      });

    const loopingAdapter = new R2StorageAdapter({
      accountId: 'acc123',
      bucket: 'my-bucket',
      accessKeyId: 'id',
      secretAccessKey: 'secret',
      client: { send: loopSend },
    });

    await expect(loopingAdapter.listObjects('worlds/')).rejects.toMatchObject({
      code: 'STORAGE_ERROR',
    });
    expect(loopSend).toHaveBeenCalledTimes(2);
  });

  it('automatically attaches Date capture middleware to a custom S3Client with middlewareStack', async () => {
    const actualSdk =
      await vi.importActual<typeof import('@aws-sdk/client-s3')>('@aws-sdk/client-s3');
    const realClient = new actualSdk.S3Client({
      region: 'auto',
      endpoint: 'https://acc123.r2.cloudflarestorage.com',
      forcePathStyle: false,
      credentials: {
        accessKeyId: 'AKIAEXAMPLE',
        secretAccessKey: 'SECRETEXAMPLE',
      },
      requestHandler: {
        handle: async () => ({
          response: {
            statusCode: 200,
            headers: {
              date: SERVER_DATE_RFC,
              'content-length': '0',
            },
            body: undefined,
          },
        }),
      },
    });

    // Do NOT manually call attachDateCaptureMiddleware(realClient) here.
    const adapter = new R2StorageAdapter({
      accountId: 'acc123',
      bucket: 'my-bucket',
      accessKeyId: 'id',
      secretAccessKey: 'secret',
      client: realClient,
    });

    const serverDate = await adapter.getServerTime();
    expect(serverDate.getTime()).toBe(SERVER_DATE.getTime());
  });

  it('maps 404 from HeadBucketCommand in getServerTime() to STORAGE_ERROR (not STORAGE_NOT_FOUND)', async () => {
    const adapter = new R2StorageAdapter({
      accountId: 'acc123',
      bucket: 'my-bucket',
      accessKeyId: 'id',
      secretAccessKey: 'secret',
      client: createMockClient(async () => {
        throw { $metadata: { httpStatusCode: 404 }, name: 'NotFound', message: 'Bucket not found' };
      }),
    });

    await expect(adapter.getServerTime()).rejects.toMatchObject({
      code: 'STORAGE_ERROR',
    });
  });

  it('throws STORAGE_ERROR when ETag header is missing or empty in getObject, headObject, and putObject', async () => {
    for (const badEtag of [undefined, '', '""']) {
      const adapter = new R2StorageAdapter({
        accountId: 'acc123',
        bucket: 'my-bucket',
        accessKeyId: 'id',
        secretAccessKey: 'secret',
        client: createMockClient(async (command) => {
          if (command instanceof GetObjectCommand) {
            return {
              Body: { transformToByteArray: async () => new Uint8Array([1]) },
              ETag: badEtag,
              $metadata: { httpHeaders: { date: SERVER_DATE_RFC } },
            };
          }
          if (command instanceof HeadObjectCommand) {
            return {
              ETag: badEtag,
              ContentLength: 1,
              $metadata: { httpHeaders: { date: SERVER_DATE_RFC } },
            };
          }
          if (command instanceof PutObjectCommand) {
            return {
              ETag: badEtag,
              $metadata: { httpHeaders: { date: SERVER_DATE_RFC } },
            };
          }
          throw new Error('Unexpected command');
        }),
      });

      await expect(adapter.getObject('k')).rejects.toMatchObject({ code: 'STORAGE_ERROR' });
      await expect(adapter.headObject('k')).rejects.toMatchObject({ code: 'STORAGE_ERROR' });
      await expect(adapter.putObject('k', new Uint8Array([1]))).rejects.toMatchObject({
        code: 'STORAGE_ERROR',
      });
    }
  });
});
