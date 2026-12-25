/**
 * Barrel exports for the distributed lock manager.
 */

export {
  inspectRemoteLock,
  LockHeldByOtherError,
  LockManager,
  type AcquireLockOptions,
  type LeaseRenewedCallback,
  type LockHeldByOtherDetails,
  type LockLease,
  type LockLostCallback,
  type LockManagerOptions,
  type RemoteLockInspection,
} from './lock-manager';
