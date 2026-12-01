export type ErrorClass =
  | 'refusal'
  | 'truncated'
  | 'invalid_json'
  | 'schema_violation'
  | 'validation'
  | 'rate_limit'
  | 'transient'
  | 'fatal_config'
  /** No answer within the call's time limit (structured-call.ts). */
  | 'timeout';

export interface Classified {
  errorClass: ErrorClass;
  detail: string;
  retryAfterMs?: number;
  /** A `rate_limit` whose answer names the rate the service takes, per minute. */
  perMinute?: number;
  /** A `timeout`: how long the call waited. */
  waitedMs?: number;
}
