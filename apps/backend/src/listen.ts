import type { AddressInfo, Server } from 'node:net';
import type { AnyElysia } from 'elysia';
import type { EscapedErrorAnswer, FetchMiddleware, ListeningServer } from './types/launch.ts';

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
  // nothing showed it. Without them a signal ends the process, Node's default, until the
  // backend has an orderly stop of its own. srvx calls the app's handler with no catch: an error
  // that escapes Elysia's own handling, a thrown null or a failing mapResponse, would leave the
  // request unanswered and reject with nothing to handle it, so the middleware answers it.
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

/** Calls the handler; a throw or a rejection from it becomes answerEscaped(request, error). */
export function catchEscapes(answerEscaped: EscapedErrorAnswer): FetchMiddleware {
  return async (request, next) => {
    try {
      return await next();
    } catch (error) {
      return answerEscaped(request, error);
    }
  };
}
