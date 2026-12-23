/**
 * Barrel exports for the distributed lock manager.
 */

export {
  LockHeldByOtherError,
  LockManager,
  type AcquireLockOptions,
  type LockHeldByOtherDetails,
  type LockLease,
  type LockLostCallback,
  type LockManagerOptions,
} from './lock-manager';
