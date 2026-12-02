import { vi } from 'vitest';

interface FetchCall {
  url: string;
  method: string;
  headers: Headers;
  body: string | null;
  redirect: NonNullable<RequestInit['redirect']>;
  signal: AbortSignal;
}

interface StreamInit {
  status?: number;
  contentType?: string;
}

type Answer = (call: FetchCall) => Response | Promise<Response>;

const EVENT_STREAM_TYPE = 'text/event-stream';

function callOf(input: string | URL | Request, init: RequestInit): FetchCall {
  const hasBody = init.body !== undefined && init.body !== null;
  return {
    url: String(input),
    method: init.method ?? 'GET',
    headers: new Headers(init.headers),
    body: hasBody ? String(init.body) : null,
    redirect: init.redirect ?? 'follow',
    signal: init.signal ?? new AbortController().signal,
  };
}

// The real fetch rejects with the signal's reason when the signal aborts before the answer.
function answerUnlessAborted(call: FetchCall, answer: Answer): Promise<Response> {
  const { promise, resolve, reject } = Promise.withResolvers<Response>();
  const onAbort = (): void => {
    reject(call.signal.reason);
  };
  if (call.signal.aborted) {
    onAbort();
    return promise;
  }
  call.signal.addEventListener('abort', onAbort, { once: true });
  const answering = async (): Promise<void> => {
    try {
      resolve(await answer(call));
    } catch (error) {
      reject(error);
    } finally {
      call.signal.removeEventListener('abort', onAbort);
    }
  };
  answering();
  return promise;
}

/** Puts a stand-in in place of the global fetch; gives the calls it gets, in order. */
export function stubFetch(answer: Answer): FetchCall[] {
  const calls: FetchCall[] = [];
  vi.stubGlobal('fetch', (input: string | URL | Request, init: RequestInit = {}) => {
    const call = callOf(input, init);
    calls.push(call);
    return answerUnlessAborted(call, answer);
  });
  return calls;
}

/**
 * An answer whose body the test writes. Like the real fetch's body, it breaks with the signal's
 * reason when the call's signal aborts after the answer.
 */
export function fakeStream(call: FetchCall, init: StreamInit = {}) {
  const source: { controller: ReadableStreamDefaultController<Uint8Array> | null } = {
    controller: null,
  };
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      source.controller = controller;
    },
  });
  const { controller } = source;
  if (controller === null) {
    throw new Error('A readable stream starts its source as it is made.');
  }
  call.signal.addEventListener(
    'abort',
    () => {
      controller.error(call.signal.reason);
    },
    { once: true },
  );
  const encoder = new TextEncoder();
  const response = new Response(body, {
    status: init.status ?? 200,
    headers: { 'content-type': init.contentType ?? EVENT_STREAM_TYPE },
  });
  return {
    response,
    send: (text: string): void => {
      controller.enqueue(encoder.encode(text));
    },
    end: (): void => {
      controller.close();
    },
    fail: (error: Error): void => {
      controller.error(error);
    },
  };
}
