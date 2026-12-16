export type SessionErrorCode =
  | "INVALID_CONFIGURATION"
  | "PROTOCOL_VIOLATION"
  | "PROTOCOL_VERSION_MISMATCH"
  | "INITIALIZE_REJECTED"
  | "CAPABILITY_REQUIRED"
  | "AUTH_REQUIRED"
  | "SESSION_REJECTED"
  | "SESSION_LIMIT_REACHED"
  | "SESSION_NOT_FOUND"
  | "SESSION_BUSY"
  | "SESSION_CANCELLING"
  | "SESSION_WEDGED"
  | "TURN_INTERRUPTED"
  | "CONNECTION_CLOSED"
  | "RECONNECT_BLOCKED"
  | "STALE_INTERACTION"
  | "COMPOSER_LOCKED"
  | "QUEUE_LIMIT_REACHED"
  | "IMAGE_BUDGET_EXCEEDED"
  | "INVALID_ATTACHMENT"
  | "CONTROLLER_DESTROYED";

export interface SessionErrorOptions {
  readonly cause?: unknown;
  readonly phase?: string;
  readonly protocol?: 1 | 2;
  readonly retryable?: boolean;
  readonly accepted?: boolean;
  readonly completionUnknown?: boolean;
}

export class SessionError extends Error {
  readonly code: SessionErrorCode;
  readonly phase?: string;
  readonly protocol?: 1 | 2;
  readonly retryable: boolean;
  readonly accepted: boolean;
  readonly completionUnknown: boolean;

  constructor(
    code: SessionErrorCode,
    message: string,
    options: SessionErrorOptions = {},
  ) {
    super(
      message,
      options.cause !== undefined ? { cause: options.cause } : undefined,
    );
    this.name = "SessionError";
    this.code = code;
    if (options.phase !== undefined) this.phase = options.phase;
    if (options.protocol !== undefined) this.protocol = options.protocol;
    this.retryable = options.retryable ?? false;
    this.accepted = options.accepted ?? false;
    this.completionUnknown = options.completionUnknown ?? false;
  }
}
