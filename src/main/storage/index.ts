/**
 * Barrel export for WorldPass storage adapters.
 */

export {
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

export { InMemoryStorageAdapter, type InMemoryStorageAdapterOptions } from './memory-adapter';

export { R2StorageAdapter, type R2StorageAdapterConfig, type S3ClientLike } from './r2-adapter';
