/**
 * Storage adapter interface and result types for WorldPass.
 */

export interface RequestOptions {
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}

export interface PutObjectOptions extends RequestOptions {
  readonly contentType?: string;
  readonly ifMatch?: string;
  readonly ifNoneMatch?: string;
}

export interface GetObjectResult {
  readonly body: Uint8Array;
  readonly etag: string;
  readonly serverDate: Date;
  readonly contentType?: string;
}

export interface HeadObjectResult {
  readonly etag: string;
  readonly contentLength: number;
  readonly serverDate: Date;
  readonly contentType?: string;
}

export interface PutObjectResult {
  readonly etag: string;
  readonly serverDate: Date;
}

export interface DeleteObjectResult {
  readonly serverDate: Date;
}

export interface ListedObject {
  readonly key: string;
  readonly sizeBytes: number;
  readonly etag: string;
  readonly lastModified?: Date;
}

export interface ListObjectsResult {
  readonly keys: ListedObject[];
  readonly serverDate: Date;
}

export interface StorageAdapter {
  getObject(key: string, options?: RequestOptions): Promise<GetObjectResult>;
  headObject(key: string, options?: RequestOptions): Promise<HeadObjectResult>;
  putObject(key: string, body: Uint8Array, options?: PutObjectOptions): Promise<PutObjectResult>;
  deleteObject(key: string, options?: RequestOptions): Promise<DeleteObjectResult>;
  listObjects(prefix: string, options?: RequestOptions): Promise<ListObjectsResult>;
  getServerTime(options?: RequestOptions): Promise<Date>;
}

/**
 * Strips surrounding double quotes from an ETag value if present.
 */
export function normalizeEtag(etag: string): string {
  const trimmed = etag.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}
