/**
 * Cloudflare R2 / S3 StorageAdapter implementation backed by @aws-sdk/client-s3.
 */

import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
  type _Object,
} from '@aws-sdk/client-s3';
import { DEFAULT_STORAGE_TIMEOUT_MS } from '../../shared/constants';
import { isWorldPassError, ValidationError, WorldPassError } from '../../shared/errors';
import { R2AccountIdSchema, R2BucketSchema } from '../../shared/schemas';
import {
  normalizeEtag,
  type DeleteObjectResult,
  type GetObjectResult,
  type HeadObjectResult,
  type ListedObject,
  type ListObjectsResult,
  type PutObjectOptions,
  type PutObjectResult,
  type RequestOptions,
  type StorageAdapter,
} from './adapter';

export interface S3ClientLike {
  send(command: unknown, options?: { abortSignal?: AbortSignal }): Promise<unknown>;
}

export interface R2StorageAdapterConfig {
  readonly accountId: string;
  readonly bucket: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly defaultTimeoutMs?: number;
  readonly client?: S3Client | S3ClientLike;
}

interface HttpResponseLike {
  readonly headers?: Record<string, string | string[] | undefined>;
}

interface S3OutputMetadataLike {
  readonly $metadata?: {
    readonly httpStatusCode?: number;
    readonly httpHeaders?: Record<string, string | string[] | undefined>;
  };
  readonly $response?: HttpResponseLike;
}

interface S3GetObjectOutput extends S3OutputMetadataLike {
  readonly Body?: {
    transformToByteArray(): Promise<Uint8Array>;
    destroy?: (error?: Error) => void;
  };
  readonly ETag?: string;
  readonly ContentType?: string;
}

interface S3HeadObjectOutput extends S3OutputMetadataLike {
  readonly ETag?: string;
  readonly ContentLength?: number;
  readonly ContentType?: string;
}

interface S3PutObjectOutput extends S3OutputMetadataLike {
  readonly ETag?: string;
}

interface S3ListObjectsV2Output extends S3OutputMetadataLike {
  readonly Contents?: _Object[];
  readonly IsTruncated?: boolean;
  readonly NextContinuationToken?: string;
}

const MAX_LIST_PAGES = 1000;
const capturedHttpDates = new WeakMap<object, string>();

function findHeaderCaseInsensitive(
  headers: Record<string, string | string[] | undefined> | undefined,
  headerName: string,
): string | undefined {
  if (headers === undefined) return undefined;
  const target = headerName.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== target || value === undefined) continue;
    return Array.isArray(value) ? value[0] : value;
  }
  return undefined;
}

export function attachDateCaptureMiddleware(client: S3Client): void {
  client.middlewareStack.add(
    (next) => async (args) => {
      const result = await next(args);
      const response = (result as { response?: HttpResponseLike }).response;
      const output = (result as { output?: unknown }).output;
      const dateHeader = findHeaderCaseInsensitive(response?.headers, 'date');
      if (dateHeader !== undefined && typeof output === 'object' && output !== null) {
        capturedHttpDates.set(output, dateHeader);
      }
      return result;
    },
    {
      name: 'worldpassCaptureHttpDate',
      step: 'deserialize',
      priority: 'high',
      override: true,
    },
  );
}

function createDefaultR2Client(config: R2StorageAdapterConfig): S3Client {
  const endpoint = `https://${config.accountId}.r2.cloudflarestorage.com`;
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(endpoint);
  } catch (error) {
    throw new ValidationError(`Invalid R2 endpoint derived from accountId: ${config.accountId}`, {
      cause: error,
    });
  }

  const expectedHostname = `${config.accountId.toLowerCase()}.r2.cloudflarestorage.com`;
  if (parsedUrl.hostname !== expectedHostname) {
    throw new ValidationError(
      `R2 endpoint hostname mismatch: expected "${expectedHostname}", got "${parsedUrl.hostname}"`,
    );
  }

  const client = new S3Client({
    region: 'auto',
    endpoint,
    forcePathStyle: false,
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
    },
  });
  attachDateCaptureMiddleware(client);
  return client;
}

function extractServerDate(output: unknown): Date {
  let rawDate: string | undefined;

  if (typeof output === 'object' && output !== null) {
    rawDate = capturedHttpDates.get(output);

    const typed = output as S3OutputMetadataLike;
    if (rawDate === undefined) {
      rawDate = findHeaderCaseInsensitive(typed.$response?.headers, 'date');
    }
    if (rawDate === undefined) {
      rawDate = findHeaderCaseInsensitive(typed.$metadata?.httpHeaders, 'date');
    }
  }

  if (rawDate === undefined || rawDate.trim().length === 0) {
    throw new WorldPassError('STORAGE_ERROR', 'Missing HTTP Date header in R2 response');
  }

  const parsed = new Date(rawDate);
  if (Number.isNaN(parsed.getTime())) {
    throw new WorldPassError(
      'STORAGE_ERROR',
      `Invalid HTTP Date header in R2 response: ${rawDate}`,
    );
  }

  return parsed;
}

function extractRequiredEtag(rawEtag: string | undefined): string {
  const normalized = normalizeEtag(rawEtag ?? '');
  if (normalized.length === 0) {
    throw new WorldPassError('STORAGE_ERROR', 'Missing ETag header in R2 response');
  }
  return normalized;
}

function formatConditionalEtag(value: string): string {
  const trimmed = value.trim();
  if (trimmed === '*') return '*';
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed;
  }
  return `"${trimmed}"`;
}

function mapStorageError(error: unknown): WorldPassError {
  if (error instanceof WorldPassError) return error;

  const record =
    typeof error === 'object' && error !== null
      ? (error as {
          name?: unknown;
          Code?: unknown;
          code?: unknown;
          message?: unknown;
          $metadata?: { httpStatusCode?: unknown };
        })
      : undefined;

  const statusCode =
    typeof record?.$metadata?.httpStatusCode === 'number'
      ? record.$metadata.httpStatusCode
      : undefined;
  const name = typeof record?.name === 'string' ? record.name : undefined;
  const code =
    typeof record?.Code === 'string'
      ? record.Code
      : typeof record?.code === 'string'
        ? record.code
        : undefined;
  const message =
    typeof record?.message === 'string'
      ? record.message
      : error instanceof Error
        ? error.message
        : 'R2 storage request failed';

  if (name === 'NoSuchBucket' || code === 'NoSuchBucket') {
    return new WorldPassError('STORAGE_ERROR', message, { cause: error });
  }

  if (
    statusCode === 404 ||
    name === 'NoSuchKey' ||
    name === 'NotFound' ||
    code === 'NoSuchKey' ||
    code === 'NotFound'
  ) {
    return new WorldPassError('STORAGE_NOT_FOUND', message, { cause: error });
  }

  if (
    statusCode === 409 ||
    statusCode === 412 ||
    name === 'ConditionalRequestConflict' ||
    code === 'ConditionalRequestConflict' ||
    name === 'PreconditionFailed' ||
    code === 'PreconditionFailed'
  ) {
    return new WorldPassError('STORAGE_PRECONDITION_FAILED', message, { cause: error });
  }

  return new WorldPassError('STORAGE_ERROR', message, { cause: error });
}

function hasMiddlewareStack(client: S3Client | S3ClientLike): client is S3Client {
  return (
    typeof client === 'object' &&
    client !== null &&
    'middlewareStack' in client &&
    typeof (client as { middlewareStack?: { add?: unknown } }).middlewareStack?.add === 'function'
  );
}

export class R2StorageAdapter implements StorageAdapter {
  private readonly bucket: string;
  private readonly client: S3Client | S3ClientLike;
  private readonly defaultTimeoutMs: number;

  constructor(config: R2StorageAdapterConfig) {
    const accountIdResult = R2AccountIdSchema.safeParse(config.accountId);
    if (!accountIdResult.success) {
      throw new ValidationError(`Invalid R2 accountId: ${accountIdResult.error.message}`, {
        cause: accountIdResult.error,
      });
    }

    const bucketResult = R2BucketSchema.safeParse(config.bucket);
    if (!bucketResult.success) {
      throw new ValidationError(`Invalid R2 bucket: ${bucketResult.error.message}`, {
        cause: bucketResult.error,
      });
    }

    this.bucket = bucketResult.data;
    this.defaultTimeoutMs = config.defaultTimeoutMs ?? DEFAULT_STORAGE_TIMEOUT_MS;
    if (config.client !== undefined) {
      if (hasMiddlewareStack(config.client)) {
        attachDateCaptureMiddleware(config.client);
      }
      this.client = config.client;
    } else {
      this.client = createDefaultR2Client(config);
    }
  }

  private async runWithTimeout<T>(
    operation: (signal: AbortSignal) => Promise<T>,
    options?: RequestOptions,
  ): Promise<T> {
    const timeoutMs = options?.timeoutMs ?? this.defaultTimeoutMs;
    const controller = new AbortController();
    let timedOut = false;

    const callerSignal = options?.signal;
    const onCallerAbort = (): void => {
      controller.abort(callerSignal?.reason);
    };

    if (callerSignal !== undefined) {
      if (callerSignal.aborted) {
        controller.abort(callerSignal.reason);
      } else {
        callerSignal.addEventListener('abort', onCallerAbort, { once: true });
      }
    }

    if (controller.signal.aborted) {
      if (callerSignal !== undefined) {
        callerSignal.removeEventListener('abort', onCallerAbort);
      }
      throw mapStorageError(controller.signal.reason ?? new Error('Storage request aborted'));
    }

    let onInternalAbort: (() => void) | undefined;
    const abortPromise = new Promise<never>((_resolve, reject) => {
      onInternalAbort = (): void => {
        reject(controller.signal.reason ?? new Error('Storage request aborted'));
      };
      if (controller.signal.aborted) {
        onInternalAbort();
      } else {
        controller.signal.addEventListener('abort', onInternalAbort, { once: true });
      }
    });

    const timer = setTimeout(() => {
      if (controller.signal.aborted) return;
      timedOut = true;
      controller.abort(new Error(`Storage request timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    const operationPromise = operation(controller.signal);
    operationPromise.catch(() => {});
    abortPromise.catch(() => {});

    try {
      return await Promise.race([operationPromise, abortPromise]);
    } catch (error) {
      if (timedOut) {
        throw new WorldPassError(
          'STORAGE_TIMEOUT',
          `Storage request timed out after ${timeoutMs}ms`,
          { cause: error },
        );
      }
      throw mapStorageError(error);
    } finally {
      clearTimeout(timer);
      if (onInternalAbort !== undefined) {
        controller.signal.removeEventListener('abort', onInternalAbort);
      }
      if (callerSignal !== undefined) {
        callerSignal.removeEventListener('abort', onCallerAbort);
      }
    }
  }

  private async sendWithTimeout<T>(command: unknown, options?: RequestOptions): Promise<T> {
    return this.runWithTimeout(
      async (abortSignal) => (await this.client.send(command as never, { abortSignal })) as T,
      options,
    );
  }

  async getObject(key: string, options?: RequestOptions): Promise<GetObjectResult> {
    const command = new GetObjectCommand({ Bucket: this.bucket, Key: key });
    return this.runWithTimeout(async (abortSignal) => {
      const output = (await this.client.send(command as never, {
        abortSignal,
      })) as S3GetObjectOutput;
      const serverDate = extractServerDate(output);

      if (output.Body === undefined) {
        throw new WorldPassError('STORAGE_ERROR', `Empty response body for key: ${key}`);
      }

      const bodyStream = output.Body;
      const destroyBody = (): void => {
        if (typeof bodyStream.destroy === 'function') {
          try {
            bodyStream.destroy();
          } catch {
            // Ignore stream teardown errors during abort.
          }
        }
      };

      if (abortSignal.aborted) {
        destroyBody();
        throw abortSignal.reason ?? new Error('Storage request aborted');
      }

      abortSignal.addEventListener('abort', destroyBody, { once: true });
      let body: Uint8Array;
      try {
        body = await bodyStream.transformToByteArray();
      } finally {
        abortSignal.removeEventListener('abort', destroyBody);
      }

      const result: GetObjectResult = {
        body,
        etag: extractRequiredEtag(output.ETag),
        serverDate,
        ...(output.ContentType !== undefined ? { contentType: output.ContentType } : {}),
      };
      return result;
    }, options);
  }

  async headObject(key: string, options?: RequestOptions): Promise<HeadObjectResult> {
    const command = new HeadObjectCommand({ Bucket: this.bucket, Key: key });
    const output = await this.sendWithTimeout<S3HeadObjectOutput>(command, options);
    const serverDate = extractServerDate(output);

    const result: HeadObjectResult = {
      etag: extractRequiredEtag(output.ETag),
      contentLength: output.ContentLength ?? 0,
      serverDate,
      ...(output.ContentType !== undefined ? { contentType: output.ContentType } : {}),
    };
    return result;
  }

  async putObject(
    key: string,
    body: Uint8Array,
    options?: PutObjectOptions,
  ): Promise<PutObjectResult> {
    const command = new PutObjectCommand({
      Bucket: this.bucket,
      Key: key,
      Body: body,
      ...(options?.contentType !== undefined ? { ContentType: options.contentType } : {}),
      ...(options?.ifMatch !== undefined
        ? { IfMatch: formatConditionalEtag(options.ifMatch) }
        : {}),
      ...(options?.ifNoneMatch !== undefined
        ? { IfNoneMatch: formatConditionalEtag(options.ifNoneMatch) }
        : {}),
    });

    const output = await this.sendWithTimeout<S3PutObjectOutput>(command, options);
    const serverDate = extractServerDate(output);

    return {
      etag: extractRequiredEtag(output.ETag),
      serverDate,
    };
  }

  async deleteObject(key: string, options?: RequestOptions): Promise<DeleteObjectResult> {
    const command = new DeleteObjectCommand({ Bucket: this.bucket, Key: key });
    const output = await this.sendWithTimeout<S3OutputMetadataLike>(command, options);
    const serverDate = extractServerDate(output);
    return { serverDate };
  }

  async listObjects(prefix: string, options?: RequestOptions): Promise<ListObjectsResult> {
    const keys: ListedObject[] = [];
    const seenTokens = new Set<string>();
    let continuationToken: string | undefined;
    let serverDate: Date | undefined;
    let pageCount = 0;

    do {
      pageCount += 1;
      const command = new ListObjectsV2Command({
        Bucket: this.bucket,
        Prefix: prefix,
        ...(continuationToken !== undefined ? { ContinuationToken: continuationToken } : {}),
      });

      const output = await this.sendWithTimeout<S3ListObjectsV2Output>(command, options);
      serverDate = extractServerDate(output);

      for (const item of output.Contents ?? []) {
        if (item.Key === undefined) continue;
        keys.push({
          key: item.Key,
          sizeBytes: item.Size ?? 0,
          etag: normalizeEtag(item.ETag ?? ''),
          ...(item.LastModified !== undefined ? { lastModified: item.LastModified } : {}),
        });
      }

      if (output.IsTruncated === true) {
        const nextToken = output.NextContinuationToken;
        if (nextToken === undefined || nextToken.length === 0) {
          throw new WorldPassError(
            'STORAGE_ERROR',
            'R2 listObjects response was truncated without a NextContinuationToken',
          );
        }
        if (seenTokens.has(nextToken)) {
          throw new WorldPassError(
            'STORAGE_ERROR',
            `R2 listObjects returned a duplicate NextContinuationToken: ${nextToken}`,
          );
        }
        if (pageCount >= MAX_LIST_PAGES) {
          throw new WorldPassError(
            'STORAGE_ERROR',
            `R2 listObjects exceeded maximum page limit (${MAX_LIST_PAGES})`,
          );
        }
        seenTokens.add(nextToken);
        continuationToken = nextToken;
      } else {
        continuationToken = undefined;
      }
    } while (continuationToken !== undefined);

    if (serverDate === undefined) {
      throw new WorldPassError('STORAGE_ERROR', 'Missing HTTP Date header in R2 list response');
    }

    return { keys, serverDate };
  }

  async getServerTime(options?: RequestOptions): Promise<Date> {
    const command = new HeadBucketCommand({ Bucket: this.bucket });
    try {
      const output = await this.sendWithTimeout<S3OutputMetadataLike>(command, options);
      return extractServerDate(output);
    } catch (error) {
      if (isWorldPassError(error) && error.code === 'STORAGE_NOT_FOUND') {
        throw new WorldPassError('STORAGE_ERROR', error.message, { cause: error });
      }
      throw error;
    }
  }
}
