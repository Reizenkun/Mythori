import { vi } from 'vitest';

// What the call passed, with no fetch default filled in: a test sees what the code left out.
interface FetchCall {
  url: string;
  method: string | undefined;
  headers: Headers;
  body: string | null;
  credentials: RequestCredentials | undefined;
  redirect: RequestRedirect | undefined;
  signal: AbortSignal;
}

type Answer = (call: FetchCall) => Response | Promise<Response>;

const BODILESS_METHODS = ['GET', 'HEAD'];

function callOf(input: string | URL | Request, init: RequestInit): FetchCall {
  const hasBody = init.body !== undefined && init.body !== null;
  return {
    url: String(input),
    method: init.method,
    headers: new Headers(init.headers),
    body: hasBody ? String(init.body) : null,
    credentials: init.credentials,
    redirect: init.redirect,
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
    // Like the real fetch, a GET or a HEAD with a body rejects before anything is sent.
    const method = (call.method ?? 'GET').toUpperCase();
    if (call.body !== null && BODILESS_METHODS.includes(method)) {
      return Promise.reject(new TypeError('Request with GET/HEAD method cannot have body.'));
    }
    return answerUnlessAborted(call, answer);
  });
  return calls;
}

/**
 * An answer whose body begins and never ends. Like the real fetch's body, it breaks with the
 * signal's reason when the call's signal aborts after the answer.
 */
export function stallingAnswer(call: FetchCall, status: number): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{"'));
      call.signal.addEventListener(
        'abort',
        () => {
          controller.error(call.signal.reason);
        },
        { once: true },
      );
    },
  });
  return new Response(body, { status, headers: { 'content-type': 'application/json' } });
}

/**
 * An event stream whose body the test writes as it goes. Like the real fetch's body, it breaks
 * with the signal's reason when the call's signal aborts after the answer.
 */
export function fakeStream(call: FetchCall) {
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
  return {
    response: new Response(body, { headers: { 'content-type': 'text/event-stream' } }),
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
