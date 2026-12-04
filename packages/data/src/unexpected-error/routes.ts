import { Elysia } from 'elysia';
import { guardedBody } from './tools/guarded-body.ts';
import { guardedStream, isGenerator } from './tools/guarded-stream.ts';
import { journalText, unreadableErrorText } from './tools/journal-text.ts';
import { ThrownNullish } from './tools/thrown-nullish.ts';
import { isUnexpected } from './tools/unexpected.ts';
import type {
  JournalWrite,
  UnexpectedErrorBody,
  UnexpectedFailure,
} from './types/unexpected-error.ts';

/**
 * Answers an error no route foresaw with a code only, and writes the error's text to the
 * backend's journal. Elysia's own answer sends the error's message to the window, and a failed
 * query's message carries its SQL and its parameters, a service key's cipher among them. A hook
 * covers only the routes added after it: the app uses this one before any route. It adds no
 * route: routes.ts is the place a part's shape has for a hook on requests. A part answers its own
 * failures with status(), not with an onError of its own: this hook runs first and answers every
 * error it does not know with 500.
 */
export function unexpectedErrorAnswer(write: JournalWrite) {
  return new Elysia({ name: 'unexpected-error' })
    .onRequest(({ request }) => {
      // The server arms a request's signal on its first read, and a signal first read after the
      // client has gone never aborts. Read here as the request comes, it tells the body guard
      // below when a client leaves before the first chunk. Nothing is returned: a value would
      // become the answer.
      void request.signal;
    })
    .onError({ as: 'global' }, ({ error, request, path, set }) => {
      if (!isUnexpected(error)) {
        return;
      }
      journal(write, { at: new Date(), method: request.method, path, error: thrownValueOf(error) });
      set.status = 500;
      // A route or a hook may have set another type before it failed; the body is JSON.
      set.headers['content-type'] = 'application/json';
      const body: UnexpectedErrorBody = { error: { code: 'server.unexpected' } };
      return body;
    })
    .onAfterHandle({ as: 'global' }, async ({ responseValue, request, path }) => {
      // Async, and reads a stream's first chunk itself: Elysia reads it outside its error handling
      // for a plain function that returns a generator and for a sync generator function, so a
      // failure before that chunk would escape onError.
      // Elysia awaits a handler only when its text looks asynchronous: a plain function that
      // returns a stored Promise hands this hook the Promise itself.
      try {
        const value = responseValue instanceof Promise ? await responseValue : responseValue;
        // Elysia sends a returned Error as JSON with its message: thrown, it goes to the hook
        // above.
        if (value instanceof Error) {
          throw value;
        }
        const onFail = (error: unknown): void => {
          journal(write, { at: new Date(), method: request.method, path, error });
        };
        // Elysia hands a stream's failure after its first chunk to console.warn with its whole
        // text.
        if (isGenerator(value)) {
          return await guardedStream(value, onFail);
        }
        // A body's failure before its first chunk would reset the connection with no record. A
        // later one breaks the connection on the server, and the client never sees its text;
        // Elysia's own stream handler gives the body's whole error to console.warn.
        if (value instanceof ReadableStream) {
          return await guardedBody(value, onFail, request.signal);
        }
        if (value instanceof Response && value.body !== null) {
          const { status, statusText, headers } = value;
          const body = await guardedBody(value.body, onFail, request.signal);
          return new Response(body, { status, statusText, headers });
        }
      } catch (error) {
        // Elysia reads a thrown value's code before the hook above sees it, and fails on null and
        // undefined: these go on in a stand-in, which the hook above journals as the value.
        throw error === null || error === undefined ? new ThrownNullish(error) : error;
      }
    });
}

/** For an error that left the app's own handling: writes its record and gives the answer of an
 * unexpected error. Every error gets it, Elysia's own classes too. Never throws. */
export function unexpectedErrorResponse(
  write: JournalWrite,
  request: Request,
  error: unknown,
): Response {
  journal(write, {
    at: new Date(),
    method: request.method,
    path: pathOf(request),
    error: thrownValueOf(error),
  });
  const body: UnexpectedErrorBody = { error: { code: 'server.unexpected' } };
  return Response.json(body, { status: 500 });
}

function pathOf(request: Request): string {
  try {
    return new URL(request.url).pathname;
  } catch {
    return '(address not read)';
  }
}

/** The value thrown, with a ThrownNullish taken back to the null or undefined it stands for. */
function thrownValueOf(error: unknown): unknown {
  return error instanceof ThrownNullish ? error.thrown : error;
}

// A hook that throws ends a listening server's process: nothing in writing the record may stop
// the answer.
function journal(write: JournalWrite, failure: UnexpectedFailure): void {
  try {
    write(recordOf(failure));
  } catch {
    // The answer still goes when the journal cannot take the record.
  }
}

function recordOf(failure: UnexpectedFailure): string {
  try {
    return journalText(failure);
  } catch {
    return unreadableErrorText(failure);
  }
}
