import type { z } from 'zod';
import type { ShellFailure } from './shell.ts';

/** One call of a backend route. */
export interface ApiCall<T> {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** Starts with one '/': a route of the backend. The query, if any, is the caller's to write. */
  path: string;
  /** Sent as JSON. A GET takes no body. */
  body?: unknown;
  /** Reads the body of a 2xx answer: a synchronous schema. */
  answer: z.ZodType<T>;
  signal?: AbortSignal;
}

/** One reason the backend refused a request: where in the request part it lies, and what. */
export interface RefusalIssue {
  path: string;
  message: string;
}

/** The backend's refusal: the answer's status with the code the body names for it. */
export interface Refusal {
  httpStatus: number;
  code: string;
  on?: string;
  issues?: RefusalIssue[];
  /** Every other property of the refusal, as the backend sent it: the caller reads it by the code. */
  details: Record<string, unknown>;
}

/** Why a call got no answer the page can read. */
export type ApiFailure =
  | { kind: 'no_backend'; failure: ShellFailure }
  | { kind: 'unreachable' }
  | { kind: 'timeout' }
  | { kind: 'aborted' }
  | { kind: 'unreadable'; httpStatus: number }
  | { kind: 'invalid_call'; part: 'path' | 'body' | 'answer' };

/** A call's outcome: the answer read by its schema, the backend's refusal, or a failure. */
export type ApiAnswer<T> =
  | { status: 'ok'; value: T }
  | { status: 'refused'; refusal: Refusal }
  | { status: 'failed'; failure: ApiFailure };
