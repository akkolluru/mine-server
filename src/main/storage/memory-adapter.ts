/**
 * Deterministic offline in-memory StorageAdapter fake for tests.
 */

import { createHash } from 'node:crypto';
import { WorldPassError } from '../../shared/errors';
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

interface StoredObject {
  readonly body: Uint8Array;
  readonly etag: string;
  readonly contentType?: string;
  readonly lastModified: Date;
}

export interface InMemoryStorageAdapterOptions {
  readonly now?: () => Date;
  readonly pageSize?: number;
}

function computeEtag(body: Uint8Array): string {
  return createHash('sha256').update(body).digest('hex');
}

function compareKeys(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function assertNotAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new WorldPassError('STORAGE_ERROR', 'Storage request was aborted', {
      cause: signal.reason,
    });
  }
}

export class InMemoryStorageAdapter implements StorageAdapter {
  private readonly objects = new Map<string, StoredObject>();
  private readonly now: () => Date;
  private readonly pageSize: number | undefined;

  constructor(options: InMemoryStorageAdapterOptions = {}) {
    this.now = options.now ?? (() => new Date());
    if (options.pageSize !== undefined) {
      if (!Number.isInteger(options.pageSize) || options.pageSize < 1) {
        throw new WorldPassError('VALIDATION_ERROR', 'pageSize must be a positive integer');
      }
      this.pageSize = options.pageSize;
    }
  }

  private getCurrentServerDate(): Date {
    return new Date(this.now().getTime());
  }

  async getObject(key: string, options?: RequestOptions): Promise<GetObjectResult> {
    assertNotAborted(options?.signal);
    const serverDate = this.getCurrentServerDate();
    const entry = this.objects.get(key);
    if (entry === undefined) {
      throw new WorldPassError('STORAGE_NOT_FOUND', `Object not found: ${key}`);
    }

    const result: GetObjectResult = {
      body: entry.body.slice(),
      etag: entry.etag,
      serverDate,
      ...(entry.contentType !== undefined ? { contentType: entry.contentType } : {}),
    };
    return result;
  }

  async headObject(key: string, options?: RequestOptions): Promise<HeadObjectResult> {
    assertNotAborted(options?.signal);
    const serverDate = this.getCurrentServerDate();
    const entry = this.objects.get(key);
    if (entry === undefined) {
      throw new WorldPassError('STORAGE_NOT_FOUND', `Object not found: ${key}`);
    }

    const result: HeadObjectResult = {
      etag: entry.etag,
      contentLength: entry.body.byteLength,
      serverDate,
      ...(entry.contentType !== undefined ? { contentType: entry.contentType } : {}),
    };
    return result;
  }

  async putObject(
    key: string,
    body: Uint8Array,
    options?: PutObjectOptions,
  ): Promise<PutObjectResult> {
    assertNotAborted(options?.signal);
    const serverDate = this.getCurrentServerDate();
    const existing = this.objects.get(key);

    if (options?.ifNoneMatch !== undefined) {
      if (options.ifNoneMatch.trim() === '*') {
        if (existing !== undefined) {
          throw new WorldPassError(
            'STORAGE_PRECONDITION_FAILED',
            `Object already exists (If-None-Match: *): ${key}`,
          );
        }
      } else if (
        existing !== undefined &&
        normalizeEtag(existing.etag) === normalizeEtag(options.ifNoneMatch)
      ) {
        throw new WorldPassError(
          'STORAGE_PRECONDITION_FAILED',
          `If-None-Match precondition failed for key: ${key}`,
        );
      }
    }

    if (options?.ifMatch !== undefined) {
      if (
        existing === undefined ||
        normalizeEtag(existing.etag) !== normalizeEtag(options.ifMatch)
      ) {
        throw new WorldPassError(
          'STORAGE_PRECONDITION_FAILED',
          `If-Match precondition failed for key: ${key}`,
        );
      }
    }

    const bodyCopy = body.slice();
    const etag = computeEtag(bodyCopy);
    const stored: StoredObject = {
      body: bodyCopy,
      etag,
      lastModified: new Date(serverDate.getTime()),
      ...(options?.contentType !== undefined ? { contentType: options.contentType } : {}),
    };
    this.objects.set(key, stored);

    return { etag, serverDate };
  }

  async deleteObject(key: string, options?: RequestOptions): Promise<DeleteObjectResult> {
    assertNotAborted(options?.signal);
    const serverDate = this.getCurrentServerDate();
    this.objects.delete(key);
    return { serverDate };
  }

  async listObjects(prefix: string, options?: RequestOptions): Promise<ListObjectsResult> {
    assertNotAborted(options?.signal);
    const matchingKeys = [...this.objects.keys()]
      .filter((key) => key.startsWith(prefix))
      .sort(compareKeys);

    const collected: ListedObject[] = [];
    const step = this.pageSize ?? matchingKeys.length;
    let cursor = 0;

    do {
      const pageKeys = step === 0 ? [] : matchingKeys.slice(cursor, cursor + step);
      for (const key of pageKeys) {
        const entry = this.objects.get(key);
        if (entry === undefined) continue;
        collected.push({
          key,
          sizeBytes: entry.body.byteLength,
          etag: entry.etag,
          lastModified: new Date(entry.lastModified.getTime()),
        });
      }
      cursor += step;
    } while (cursor < matchingKeys.length);

    return {
      keys: collected,
      serverDate: this.getCurrentServerDate(),
    };
  }

  async getServerTime(options?: RequestOptions): Promise<Date> {
    assertNotAborted(options?.signal);
    return this.getCurrentServerDate();
  }
}
