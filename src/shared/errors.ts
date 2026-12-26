/**
 * Typed error hierarchy and error codes for WorldPass.
 */

export type WorldPassErrorCode =
  | 'VALIDATION_ERROR'
  | 'INVALID_INVITE_FORMAT'
  | 'UNSUPPORTED_VERSION'
  | 'PASSPHRASE_TOO_SHORT'
  | 'DECRYPTION_FAILED'
  | 'STORAGE_NOT_FOUND'
  | 'STORAGE_PRECONDITION_FAILED'
  | 'STORAGE_TIMEOUT'
  | 'STORAGE_ERROR'
  | 'LOCK_HELD_BY_OTHER'
  | 'LOCK_LOST'
  | 'SNAPSHOT_CHECKSUM_MISMATCH'
  | 'ARCHIVE_UNSAFE_ENTRY'
  | 'DRIFT_MISSING_SERVER_JAR'
  | 'DRIFT_DETECTED'
  | 'JAVA_NOT_FOUND'
  | 'EULA_NOT_ACCEPTED'
  | 'PROCESS_START_FAILED'
  | 'PROCESS_NOT_RUNNING'
  | 'SAVE_FLUSH_TIMEOUT'
  | 'STOP_TIMEOUT'
  | 'PLAYIT_NOT_FOUND'
  | 'KEYRING_UNAVAILABLE'
  | 'INVALID_STATE_TRANSITION'
  | 'CONFLICT_REQUIRED'
  | 'UPLOAD_FAILED'
  | 'WORLD_NOT_CONFIGURED'
  | 'UPDATE_CHECK_FAILED'
  | 'UPDATE_INSTALL_FAILED';

export interface WorldPassErrorOptions {
  readonly cause?: unknown;
}

export class WorldPassError extends Error {
  readonly code: WorldPassErrorCode;
  override readonly cause?: unknown;

  constructor(code: WorldPassErrorCode, message: string, options?: WorldPassErrorOptions) {
    if (options !== undefined && 'cause' in options) {
      super(message, { cause: options.cause });
      this.cause = options.cause;
    } else {
      super(message);
    }

    this.name = 'WorldPassError';
    this.code = code;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class ValidationError extends WorldPassError {
  constructor(message: string, options?: WorldPassErrorOptions) {
    super('VALIDATION_ERROR', message, options);
    this.name = 'ValidationError';
  }
}

export function isWorldPassError(error: unknown): error is WorldPassError {
  return error instanceof WorldPassError;
}
