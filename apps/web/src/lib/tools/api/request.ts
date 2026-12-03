import type { z } from 'zod';
import type { ApiAnswer, ApiCall, ApiFailure } from '../../types/api.ts';
import type { Connection } from '../../types/connection.ts';
import { readConnection } from '../connection/index.ts';
import { toRefusal } from './refusal.ts';

/** The longest a call may wait for its answer, the whole body included. */
export const ANSWER_DEADLINE_MS = 30_000;

const JSON_HEADERS = { 'content-type': 'application/json' };

type StopCause = 'timeout' | 'aborted';

// The call's own abort: the first cause to stop it is the one the call reports.
interface CallWatch {
  signal: AbortSignal;
  cause: () => StopCause | null;
  release: () => void;
}

/**
 * Calls one route of the backend and never throws. The time limit starts once the connection is
 * known and covers the fetch and the whole body; a rejection after an abort is reported by what
 * aborted, any other one as unreachable. A redirect is not followed: it is unreachable too.
 */
export async function request<T>(call: ApiCall<T>): Promise<ApiAnswer<T>> {
  const connection = await readConnection();
  if (connection.status === 'failed') {
    return failed({ kind: 'no_backend', failure: connection.failure });
  }
  if (call.signal?.aborted) {
    return failed({ kind: 'aborted' });
  }
  const watch = watchCall(call.signal);
  try {
    const { baseUrl } = connection.connection;
    const init = initOf(call, connection.connection, watch.signal);
    const response = await fetch(baseUrl + call.path, init);
    const text = await response.text();
    return answerOf(call.answer, response, text);
  } catch {
    return failed({ kind: watch.cause() ?? 'unreachable' });
  } finally {
    watch.release();
  }
}

function initOf<T>(call: ApiCall<T>, connection: Connection, signal: AbortSignal): RequestInit {
  const hasBody = call.body !== undefined;
  return {
    method: call.method,
    headers: hasBody ? { ...connection.headers, ...JSON_HEADERS } : connection.headers,
    body: hasBody ? JSON.stringify(call.body) : undefined,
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
  if (!response.ok) {
    const refusal = toRefusal(response.status, text);
    if (refusal === null) {
      return failed({ kind: 'unreadable', httpStatus: response.status });
    }
    return { status: 'refused', refusal };
  }
  const body = bodyOf(text);
  const parsed = body === null ? null : schema.safeParse(body.value);
  if (parsed === null || !parsed.success) {
    return failed({ kind: 'unreadable', httpStatus: response.status });
  }
  return { status: 'ok', value: parsed.data };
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
