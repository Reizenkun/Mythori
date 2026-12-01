import type { AddressInfo, Server } from 'node:net';
import type { AnyElysia } from 'elysia';
import type { ListeningServer } from './types/launch.ts';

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
export function listenLoopback(app: AnyElysia): Promise<ListeningServer> {
  return new Promise((resolve, reject) => {
    app.listen({ port: 0, hostname: LOOPBACK_HOST }, (info) => {
      const { raw } = info as unknown as NodeAdapterInfo;
      raw.ready().then(() => {
        // A server listening on a TCP port always gives its address as an object.
        const { port } = raw.node.server.address() as AddressInfo;
        resolve({ port, close: () => raw.close(true) });
      }, reject);
    });
  });
}
