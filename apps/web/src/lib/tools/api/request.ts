import type { z } from 'zod';
import type { ApiAnswer, ApiCall, ApiFailure } from '../../types/api.ts';
import type { Connection } from '../../types/connection.ts';
import { readConnection } from '../connection/index.ts';
import { toRefusal } from './refusal.ts';

/**
 * The longest wait for the backend once the connection is known, the whole body included. The
 * wait for the connection is the shell's, with its own limit.
 */
export const ANSWER_DEADLINE_MS = 30_000;

const JSON_HEADERS = { 'content-type': 'application/json' };

// The URL parser reads a second '/' or '\' after the first as the start of another host, and
// drops a tab, a line feed or a carriage return anywhere: a path with one could become either.
const PATH_START = '/';
const NOT_SECOND_IN_PATH = ['/', '\\'];
const DROPPED_BY_URL = ['\t', '\n', '\r'];

type StopCause = 'timeout' | 'aborted';

// The call's own abort: the first cause to stop it is the one the call reports.
interface CallWatch {
  signal: AbortSignal;
  cause: () => StopCause | null;
  release: () => void;
}

/**
 * Calls one route of the backend and never throws. A call whose path, body or schema cannot work
 * is invalid_call: the path and the body are checked before anything is asked. The time limit
 * starts once the connection is known and covers the fetch and the whole body; a rejection after
 * an abort is reported by what aborted, any other one as unreachable. A redirect is not followed:
 * it is unreachable too.
 */
export async function request<T>(call: ApiCall<T>): Promise<ApiAnswer<T>> {
  if (!isPath(call.path)) {
    return failed({ kind: 'invalid_call', part: 'path' });
  }
  const body = jsonOf(call.body);
  // fetch refuses a body on a GET, and the refusal would read as an unreachable backend.
  const isBodyOnGet = call.method === 'GET' && body !== undefined;
  if (body === null || isBodyOnGet) {
    return failed({ kind: 'invalid_call', part: 'body' });
  }
  const connection = await readConnection(call.signal);
  if (connection.status === 'stopped') {
    return failed({ kind: 'aborted' });
  }
  if (connection.status === 'failed') {
    return failed({ kind: 'no_backend', failure: connection.failure });
  }
  // The signal may abort in the one turn between the shell's answer and this line: no test can
  // aim at that gap, but no fetch may leave after an abort.
  if (call.signal?.aborted) {
    return failed({ kind: 'aborted' });
  }
  const watch = watchCall(call.signal);
  const init = initOf(call.method, body, connection.connection, watch.signal);
  let response: Response;
  let text: string;
  try {
    response = await fetch(connection.connection.baseUrl + call.path, init);
    text = await response.text();
  } catch {
    return failed({ kind: watch.cause() ?? 'unreachable' });
  } finally {
    watch.release();
  }
  return answerOf(call.answer, response, text);
}

function isPath(path: string): boolean {
  const startsWithSlash = path.startsWith(PATH_START);
  const startsAnotherHost = NOT_SECOND_IN_PATH.includes(path.charAt(1));
  const holdsDropped = DROPPED_BY_URL.some((character) => path.includes(character));
  return startsWithSlash && !startsAnotherHost && !holdsDropped;
}

// The body as JSON: undefined for a call without one, null for a body JSON has no form of. JSON
// throws on a BigInt or a cycle, and gives no text for a function or a symbol.
function jsonOf(body: unknown): string | undefined | null {
  if (body === undefined) {
    return undefined;
  }
  try {
    const text: unknown = JSON.stringify(body);
    return typeof text === 'string' ? text : null;
  } catch {
    return null;
  }
}

function initOf(
  method: ApiCall<unknown>['method'],
  body: string | undefined,
  connection: Connection,
  signal: AbortSignal,
): RequestInit {
  const hasBody = body !== undefined;
  return {
    method,
    headers: hasBody ? { ...connection.headers, ...JSON_HEADERS } : connection.headers,
    body,
    credentials: connection.credentials,
    redirect: 'error',
    signal,
  };
}

function watchCall(callerSignal: AbortSignal | undefined): CallWatch {
  const controller = new AbortController();
  let cause: StopCause | null = null;
  const stop = (reason: StopCause): void => {
    if (cause === null) {
      cause = reason;
      controller.abort();
    }
  };
  const onCallerAbort = (): void => {
    stop('aborted');
  };
  const timer = setTimeout(() => {
    stop('timeout');
  }, ANSWER_DEADLINE_MS);
  callerSignal?.addEventListener('abort', onCallerAbort, { once: true });
  return {
    signal: controller.signal,
    cause: () => cause,
    release: () => {
      clearTimeout(timer);
      callerSignal?.removeEventListener('abort', onCallerAbort);
    },
  };
}

function answerOf<T>(schema: z.ZodType<T>, response: Response, text: string): ApiAnswer<T> {
  const unreadable = failed({ kind: 'unreadable', httpStatus: response.status });
  if (!response.ok) {
    const refusal = toRefusal(response.status, text);
    return refusal === null ? unreadable : { status: 'refused', refusal };
  }
  const body = bodyOf(text);
  if (body === null) {
    return unreadable;
  }
  try {
    const parsed = schema.safeParse(body.value);
    return parsed.success ? { status: 'ok', value: parsed.data } : unreadable;
  } catch {
    // safeParse throws only for a schema no call should give: an asynchronous one, or one whose
    // transform throws.
    return failed({ kind: 'invalid_call', part: 'answer' });
  }
}

// An empty body is read as undefined; a body that is not JSON gives null.
function bodyOf(text: string): { value: unknown } | null {
  if (text === '') {
    return { value: undefined };
  }
  try {
    return { value: JSON.parse(text) };
  } catch {
    return null;
  }
}

function failed(failure: ApiFailure): ApiAnswer<never> {
  return { status: 'failed', failure };
}
