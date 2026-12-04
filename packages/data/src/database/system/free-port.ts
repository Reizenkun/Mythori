import { type AddressInfo, createServer } from 'node:net';

/** A port of 127.0.0.1 that no one listened on a moment ago. */
export function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const listener = createServer();
    listener.on('error', reject);
    listener.listen({ port: 0, host: '127.0.0.1', exclusive: true }, () => {
      // A listener on a TCP port always gives its address as an object.
      const { port } = listener.address() as AddressInfo;
      listener.close(() => {
        resolve(port);
      });
    });
  });
}
