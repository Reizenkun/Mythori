import { validateHeaderName, validateHeaderValue } from 'node:http';
import type { AddressInfo, Server } from 'node:net';
import type { AnyElysia } from 'elysia';
import type { EscapedErrorAnswer, FetchMiddleware, ListeningServer } from '../types/launch.ts';

/** The only address the backend listens on: no other machine reaches it. */
export const LOOPBACK_HOST = '127.0.0.1';

// The Node adapter gives its own server as `raw`, which Elysia's types leave out. The port the
// system picked is known only from that server: Elysia reports the port it was asked for, 0.
interface NodeAdapterInfo {
  raw: {
    ready(): Promise<unknown>;
    close(closeActiveConnections: boolean): Promise<void>;
    node: { server: Server };
  };
}

/** Listens on a free port of the loopback address and resolves once connections are accepted. */
export function listenLoopback(
  app: AnyElysia,
  answerEscaped: EscapedErrorAnswer,
): Promise<ListeningServer> {
  // The adapter hands these to srvx, whose own SIGINT and SIGTERM handlers only stop listening:
  // measured, the process stayed alive after either signal, refusing every connection, and
  // nothing showed it. Without them a signal still ends the process at once, Node's default: the
  // orderly stop is asked over standard input. srvx calls the app's handler with no catch: an
  // error that escapes Elysia's own handling, a thrown null or a failing mapResponse, would leave
  // the request unanswered and reject with nothing to handle it, so the middleware answers it.
  const options = {
    port: 0,
    hostname: LOOPBACK_HOST,
    gracefulShutdown: false,
    middleware: [catchEscapes(answerEscaped)],
  };
  return new Promise((resolve, reject) => {
    app.listen(options, (info) => {
      const { raw } = info as unknown as NodeAdapterInfo;
      raw.ready().then(() => {
        // A server listening on a TCP port always gives its address as an object.
        const { port, address } = raw.node.server.address() as AddressInfo;
        resolve({ port, address, close: () => raw.close(true) });
      }, reject);
    });
  });
}

/**
 * Calls the handler; a throw or a rejection from it, or an answer whose head Node cannot send,
 * becomes answerEscaped(request, error).
 */
export function catchEscapes(answerEscaped: EscapedErrorAnswer): FetchMiddleware {
  return async (request, next) => {
    try {
      const response = await next();
      // The server writes the head after this returns, and answers its own failure there with a
      // bare 500 that nobody is told about.
      assertSendable(response);
      return response;
    } catch (error) {
      return answerEscaped(request, error);
    }
  };
}

/**
 * Throws when Node would refuse to send the answer's head: its status, a header's name or a
 * header's value.
 */
function assertSendable(response: Response): void {
  const { status } = response;
  if (!Number.isInteger(status) || status < 100 || status > 999) {
    throw new RangeError(`the answer's status cannot be sent: ${status}`);
  }
  // Reading the headers throws by itself for a value Headers refuses.
  for (const [name, value] of response.headers) {
    validateHeaderName(name);
    validateHeaderValue(name, value);
  }
}
