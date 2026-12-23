import { get } from 'node:http';
import type { Socket } from 'node:net';
import { MACHINE_EVENTS_PATH } from '@mythori/shared/contract/machine-link.ts';
import { LAUNCH_TOKEN_HEADER } from '@mythori/shared/tools/launch-token.ts';

/** The machine's event stream as a client holds it: a request whose answer does not end by itself. */
interface EventStream {
  status: number | undefined;
  /** Whether the connection of the stream has closed. */
  isClosed: () => boolean;
  /** Resolves when the connection has closed, in order or by a reset; rejects at the limit. */
  closedWithin: (limitMs: number) => Promise<void>;
  /** Drops the connection from the client's side. */
  drop: () => void;
}

/** Opens the event stream and resolves once its status is read; rejects at the limit. */
export function openEventStream(
  port: number,
  token: string,
  limitMs: number,
): Promise<EventStream> {
  return new Promise((resolve, reject) => {
    const request = get({
      host: '127.0.0.1',
      port,
      path: MACHINE_EVENTS_PATH,
      headers: { [LAUNCH_TOKEN_HEADER]: token },
      // A connection of its own, which nothing keeps open after the request.
      agent: false,
    });
    const timer = setTimeout(() => {
      request.destroy(new Error(`the event stream gave no answer within ${limitMs} ms`));
    }, limitMs);
    // After the answer has come it changes nothing: a server that cuts the stream may show as a
    // reset, and the socket's close is what counts.
    request.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    request.once('response', (response) => {
      clearTimeout(timer);
      response.on('error', () => undefined);
      response.resume();
      const { socket } = response;
      resolve({
        status: response.statusCode,
        isClosed: () => socket.closed,
        closedWithin: (closeLimitMs) => closedWithin(socket, closeLimitMs),
        drop: () => request.destroy(),
      });
    });
  });
}

function closedWithin(socket: Socket, limitMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    if (socket.closed) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      reject(new Error(`the event stream's connection was still open after ${limitMs} ms`));
    }, limitMs);
    socket.once('close', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}
